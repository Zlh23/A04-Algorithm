"use client";

import { useEffect, useMemo, useState } from "react";
import { FreePortGraphCanvas } from "@a04/algorithm/free-port-graph-canvas";
import { FREE_PORT_LAYOUT_TARGET_PRESETS, freePortLayoutSnapshotKey, type FreePortTargetBounds } from "@a04/algorithm/algorithms";
import type { Replay } from "@/AlgorithmResearch/cache-contract";
import type { ResearchGraph } from "@/AlgorithmResearch/model";
import { toComparisonGraph } from "@/AlgorithmResearch/comparison-adapter";
import styles from "./research.module.css";

export default function ResearchWorkbench({ graphs }: { graphs: ResearchGraph[] }) {
  const [cache, setCache] = useState<Replay>();
  const [message, setMessage] = useState("正在读取后端缓存…");
  const [selected, select] = useState(0);
  const [step, seek] = useState<number>();
  const [targetWidth, setTargetWidth] = useState(700);
  const [targetHeight, setTargetHeight] = useState(700);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await fetch("/api/algorithm-research/cache", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (response.ok && Array.isArray(data.runs) && data.runs.length === graphs.length * FREE_PORT_LAYOUT_TARGET_PRESETS.length) { setCache(data); return; }
        setMessage(response.ok ? "后端缓存与当前图集不匹配，等待重算…" : data.error);
      } catch {
        if (controller.signal.aborted) return;
        setMessage("读取失败，正在重试…");
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 3000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  const source = graphs[selected];
  const graph = useMemo(() => toComparisonGraph(source).graph, [source]);
  const targetBounds = useMemo<FreePortTargetBounds>(() => ({ width: targetWidth, height: targetHeight }), [targetWidth, targetHeight]);
  const profileId = targetWidth === 700 && targetHeight === 700 ? "square-700" : targetWidth === 500 && targetHeight === 250 ? "landscape-500x250" : `custom-${targetWidth}x${targetHeight}`;
  const run = cache?.runs.find(item => item.id === `${source.id}@${profileId}`);
  const frames = run?.frames ?? [];
  const index = step ?? frames.length - 1;
  const frame = frames[index];
  const layout = frame?.result.optimized;
  return <>
    <header><h1>Algorithm B <small>布局回看</small></h1>
      <small>{run ? <>后端预计算 · CUDA GPU 候选评分 · CPU 精确布线验收 {cache && " · " + new Date(cache.createdAt).toLocaleString()}</> : "当前尺寸没有后端预计算结果；此页面只回看缓存，不在浏览器启动搜索。"}</small>
    </header>
    <section className={styles.targetControls} aria-label="布局评分目标尺寸">
      <span>评分目标</span>
      {FREE_PORT_LAYOUT_TARGET_PRESETS.map(preset => <button key={preset.id} aria-pressed={targetWidth === preset.targetBounds.width && targetHeight === preset.targetBounds.height}
        onClick={() => { setTargetWidth(preset.targetBounds.width); setTargetHeight(preset.targetBounds.height); seek(undefined); }}>{preset.label}</button>)}
      <label>宽 <input aria-label="目标宽度" type="number" min={1} value={targetWidth} onChange={event => { setTargetWidth(Math.max(1, Number(event.target.value) || 1)); seek(undefined); }} /></label>
      <label>高 <input aria-label="目标高度" type="number" min={1} value={targetHeight} onChange={event => { setTargetHeight(Math.max(1, Number(event.target.value) || 1)); seek(undefined); }} /></label>
    </section>
    <nav>{graphs.map((item, i) => <button key={item.id} aria-pressed={selected === i}
      onClick={() => { select(i); seek(undefined); }}>{item.title ?? item.id}</button>)}</nav>
    {frame && layout ? <>
      <section><strong>{layout.crossings} 处交叉</strong><span>{layout.quality?.bends} 次折弯</span>
        <span>线长 {Math.round(layout.totalLength)} px</span>{frame && <span>{frame.stage} · {(frame.elapsedMs / 1000).toFixed(2)} 秒</span>}</section>
      <p>数据来源：{source.source}</p>
      <div className={styles.canvas}><FreePortGraphCanvas key={source.id} graph={graph} spacing={source.spacing}
        targetBounds={targetBounds}
        layoutSnapshot={frame ? { key: freePortLayoutSnapshotKey(graph, source.spacing, targetBounds), result: frame.result } : null}
        ariaLabel={source.id + " Algorithm B"} /></div>
      {frame && <footer><button disabled={!index} onClick={() => seek(index - 1)}>上一步</button>
        <input type="range" aria-label="布局步骤" min={0} max={frames.length - 1} value={index}
          onChange={event => seek(Number(event.target.value))} />
        <span>{index + 1} / {frames.length}</span>
        <button disabled={index === frames.length - 1} onClick={() => seek(index + 1)}>下一步</button>
        <button onClick={() => seek(undefined)}>最终布局</button></footer>}
    </> : <p role="status">{run ? "该预计算结果尚无可回看帧。" : profileId.startsWith("custom-") ? "自定义尺寸没有后端缓存，请先由后端预计算后再回看。" : message}</p>}
  </>;
}
