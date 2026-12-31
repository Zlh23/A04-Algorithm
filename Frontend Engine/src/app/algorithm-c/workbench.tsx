"use client";

import { useEffect, useMemo, useState } from "react";
import { FreePortGraphCanvas } from "@a04/algorithm/free-port-graph-canvas";
import { freePortLayoutSnapshotKey, type FreePortGraph, type FreePortLayout, type FreePortLayoutResult } from "@a04/algorithm/algorithms";
import type { ResearchGraph } from "@/AlgorithmResearch/model";
import { toComparisonGraph } from "@/AlgorithmResearch/comparison-adapter";
import styles from "./workbench.module.css";

type Frame = {
  operation: string;
  reason: string;
  accepted?: boolean;
  acceptanceReason?: string;
  changedIds: string[];
  elapsedMs: number;
  beforeLoss: number | null;
  afterLoss: number | null;
  before: FreePortLayout;
  after: FreePortLayout;
  beforeFingerprint: string;
  afterFingerprint: string;
};
type Run = {
  id: string;
  graphId: string;
  graphTitle: string;
  experiment: "b-seed" | "cold-start";
  budgetMs: number;
  elapsedMs: number;
  firstLegalMs: number | null;
  baselineLoss: number | null;
  finalLoss: number | null;
  seedFingerprint?: string;
  finalFingerprint?: string;
  initialLayout: FreePortLayout | null;
  finalLayout: FreePortLayout | null;
  frames: Frame[];
  status: string;
  notes?: string[];
  acceptanceCounts?: { totalSteps: number; retainedDiverseStates: number; incumbentImprovements: number; duplicates: number; hardInvalid: number };
  comparison?: { device?: string; totalPipelineElapsedMs?: number; b?: { elapsedMs: number; firstLegalMs: number | null; loss: number | null; hardValid: boolean; gpuDevice?: string; gpuCandidates?: number; matchesSavedFormalCache?: boolean }; c?: { elapsedMs: number; firstLegalMs: number; initialLoss: number; finalLoss: number; hardValid: boolean } };
};
type Cache = { schemaVersion: 1; createdAt: string; runs: Run[]; note?: string };

function result(layout: FreePortLayout): FreePortLayoutResult {
  return { initial: layout, optimized: layout };
}

function pairLayouts(graph: FreePortGraph, before: FreePortLayout, after: FreePortLayout, spacing: number, captions: readonly [string, string] = ["操作前", "操作后"]) {
  const prefixPort = (prefix: string, id: string) => `${prefix}${id}`;
  const duplicateGraph = (prefix: string, caption: string): FreePortGraph => ({
    nodes: graph.nodes.map(node => ({
      ...node, id: `${prefix}${node.id}`, label: `${caption} · ${node.label ?? node.id}`,
      groups: node.groups.map(group => ({
        ...group, id: `${prefix}${group.id}`, portIds: group.portIds.map(id => prefixPort(prefix, id)),
        ...(group.portLabels ? { portLabels: Object.fromEntries(Object.entries(group.portLabels).map(([id, label]) => [prefixPort(prefix, id), label])) } : {}),
      })),
      ...(node.containerGroupId ? { containerGroupId: `${prefix}${node.containerGroupId}` } : {}),
    })),
    edges: graph.edges.map(edge => {
      const common = { ...edge, id: `${prefix}${edge.id}` };
      return "sourcePortId" in edge ? {
        ...common, sourcePortId: prefixPort(prefix, edge.sourcePortId),
        ...(edge.targetPortId ? { targetPortId: prefixPort(prefix, edge.targetPortId) } : {}),
        ...(edge.targetPortIds ? { targetPortIds: edge.targetPortIds.map(id => prefixPort(prefix, id)) } : {}),
      } : {
        ...common, sourceNodeId: `${prefix}${edge.sourceNodeId}`,
        ...(edge.targetNodeId ? { targetNodeId: `${prefix}${edge.targetNodeId}` } : {}),
        ...(edge.targetNodeIds ? { targetNodeIds: edge.targetNodeIds.map(id => `${prefix}${id}`) } : {}),
      };
    }),
    ...(graph.containerGroups ? { containerGroups: graph.containerGroups.map(group => ({ ...group, id: `${prefix}${group.id}`, label: `${caption} · ${group.label}` })) } : {}),
  });
  const leftDx = 0;
  const rightDx = before.graphBounds.x + before.graphBounds.width + spacing * 10 - after.graphBounds.x;
  const state = (layout: FreePortLayout, prefix: string, dx: number) => ({
    positions: Object.fromEntries(Object.entries(layout.positions).map(([id, p]) => [`${prefix}${id}`, { x: p.x + dx, y: p.y }])),
    bounds: Object.fromEntries(Object.entries(layout.bounds).map(([id, box]) => [`${prefix}${id}`, { ...box, x: box.x + dx }])),
    groups: Object.fromEntries(Object.entries(layout.containerGroupBounds).map(([id, box]) => [`${prefix}${id}`, { ...box, x: box.x + dx }])),
    ports: Object.fromEntries(Object.entries(layout.ports).map(([id, p]) => [prefixPort(prefix, id), { x: p.x + dx, y: p.y }])),
    sides: Object.fromEntries(Object.entries(layout.portSides).map(([id, side]) => [prefixPort(prefix, id), side])),
    orders: Object.fromEntries(Object.entries(layout.portOrders).map(([id, ids]) => [`${prefix}${id}`, ids.map(portId => prefixPort(prefix, portId))])),
    routes: layout.routes.map(route => ({
      ...route, id: `${prefix}${route.id}`, points: route.points.map(p => ({ x: p.x + dx, y: p.y })),
      sections: route.sections?.map(section => ({
        ...section, id: `${prefix}${section.id}`,
        ...(section.targetPortId ? { targetPortId: prefixPort(prefix, section.targetPortId) } : {}),
        points: section.points.map(p => ({ x: p.x + dx, y: p.y })),
      })), junctions: route.junctions?.map(p => ({ x: p.x + dx, y: p.y })),
    })),
  });
  const a = state(before, "before:", leftDx), b = state(after, "after:", rightDx);
  const graphLeft = before.graphBounds.x;
  const graphRight = rightDx + after.graphBounds.x + after.graphBounds.width;
  const graphTop = Math.min(before.graphBounds.y, after.graphBounds.y);
  const graphBottom = Math.max(before.graphBounds.y + before.graphBounds.height, after.graphBounds.y + after.graphBounds.height);
  const combined: FreePortLayout = {
    ...before,
    positions: { ...a.positions, ...b.positions },
    portOrders: { ...a.orders, ...b.orders },
    bounds: { ...a.bounds, ...b.bounds },
    containerGroupBounds: { ...a.groups, ...b.groups },
    graphBounds: { x: graphLeft, y: graphTop, width: graphRight - graphLeft, height: graphBottom - graphTop },
    ports: { ...a.ports, ...b.ports },
    portSides: { ...a.sides, ...b.sides },
    routes: [...a.routes, ...b.routes],
    crossings: before.crossings + after.crossings,
    quality: before.quality ? {
      ...before.quality, crossings: before.crossings + after.crossings,
      bends: (before.quality.bends ?? 0) + (after.quality?.bends ?? 0),
      totalLength: (before.quality.totalLength ?? 0) + (after.quality?.totalLength ?? 0),
    } : undefined,
  };
  const leftGraph = duplicateGraph("before:", captions[0]), rightGraph = duplicateGraph("after:", captions[1]);
  const combinedGraph: FreePortGraph = {
    nodes: [...leftGraph.nodes, ...rightGraph.nodes], edges: [...leftGraph.edges, ...rightGraph.edges],
    ...(leftGraph.containerGroups ? { containerGroups: [...leftGraph.containerGroups, ...(rightGraph.containerGroups ?? [])] } : {}),
  };
  return { graph: combinedGraph, layout: combined };
}

export default function AlgorithmCWorkbench({ graphs }: { graphs: ResearchGraph[] }) {
  const [cache, setCache] = useState<Cache>();
  const [message, setMessage] = useState("读取独立的 C 实验缓存…");
  const [graphIndex, setGraphIndex] = useState(0);
  const [experiment, setExperiment] = useState<"b-seed" | "cold-start">("b-seed");
  const [budget, setBudget] = useState(1);
  const [runId, setRunId] = useState("");
  const [step, setStep] = useState(0);
  const [showFinal, setShowFinal] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const response = await fetch("/api/algorithm-c/cache", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (response.ok && data.schemaVersion === 1 && Array.isArray(data.runs)) {
          setCache(data as Cache); setMessage(""); return;
        }
        setMessage(data.error ?? "缓存数据无效");
      } catch {
        if (controller.signal.aborted) return;
        setMessage("读取失败，正在重试…");
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 2500);
    };
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  const source = graphs[graphIndex];
  const graph = useMemo(() => toComparisonGraph(source).graph, [source]);
  const available = (cache?.runs ?? []).filter(run => run.graphId === source.id && run.experiment === experiment && run.budgetMs === budget * 1000);
  const run = available.find(item => item.id === runId) ?? available[0];
  const frames = run?.frames.length ? run.frames : run?.initialLayout ? [{
    operation: "初始化合法状态", reason: "C 初始化完成并通过正式 B 硬几何复核", changedIds: [], elapsedMs: run.comparison?.c?.firstLegalMs ?? 0,
    beforeLoss: run.comparison?.c?.initialLoss ?? null, afterLoss: run.comparison?.c?.initialLoss ?? null,
    before: run.initialLayout, after: run.initialLayout, beforeFingerprint: run.seedFingerprint ?? "", afterFingerprint: run.finalFingerprint ?? "",
  }] : [];
  const frame = frames[Math.min(step, Math.max(0, frames.length - 1))];
  const before = showFinal ? run?.initialLayout ?? undefined : frame?.before ?? run?.initialLayout ?? undefined;
  const after = showFinal ? run?.finalLayout ?? undefined : frame?.after ?? run?.finalLayout ?? undefined;
  const paired = before && after ? pairLayouts(graph, before, after, source.spacing, showFinal ? ["合法起点", "最终最优"] : ["操作前", "操作后"]) : undefined;
  const displayGraph = paired?.graph ?? graph;
  const layout = paired?.layout;
  const key = layout ? freePortLayoutSnapshotKey(displayGraph, source.spacing, layout.quality?.targetBounds ?? source.targetBounds) : "";
  useEffect(() => { setRunId(""); setStep(0); setShowFinal(false); }, [source.id, experiment, budget]);
  const targetBounds = layout?.quality?.targetBounds ?? source.targetBounds;
  const layoutResult = layout ? result(layout) : undefined;
  return <>
    <header className={styles.header}>
      <h1>Algorithm C <small>B/C 实验回看</small></h1>
      <p>独立后端预计算 · 正式 B 损失与完整几何 · 浏览器只读呈现{cache ? ` · ${new Date(cache.createdAt).toLocaleString()}` : ""}</p>
    </header>
    <section className={styles.controls} aria-label="实验选择">
      <label>图 <select value={graphIndex} onChange={event => setGraphIndex(Number(event.target.value))}>{graphs.map((item, index) => <option key={item.id} value={index}>{item.title ?? item.id}</option>)}</select></label>
      <label>起步方式 <select value={experiment} onChange={event => setExperiment(event.target.value as typeof experiment)}><option value="b-seed">同一完整 B 布局继续改进</option><option value="cold-start">从原始图独立冷启动</option></select></label>
      <label>预算 <select value={budget} onChange={event => setBudget(Number(event.target.value))}>{[1, 5, 10, 30, 100, 500].map(value => <option key={value} value={value}>{value} 秒</option>)}</select></label>
      {available.length > 1 && <label>运行 <select value={run?.id ?? ""} onChange={event => setRunId(event.target.value)}>{available.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}</select></label>}
    </section>
    {run && layout && layoutResult ? <>
      <section className={styles.summary}>
        <span>{run.experiment === "b-seed" ? "B-seed 改进" : "独立冷启动"}</span><span>{run.status}</span>
        <span>首次合法 {run.firstLegalMs === null ? "未找到" : `${(run.firstLegalMs / 1000).toFixed(3)} s`}</span>
        <span>基线 {run.baselineLoss?.toFixed(3) ?? "—"}</span><span>最终 {run.finalLoss?.toFixed(3) ?? "—"}</span>
        <span>耗时 {(run.elapsedMs / 1000).toFixed(3)} s / {run.budgetMs / 1000} s</span>
      </section>
      {run.comparison?.b && <section className={styles.summary}><strong>独立 B 对照</strong><span>{run.comparison.b.hardValid ? "合法" : "无合法布局"}</span><span>loss {run.comparison.b.loss?.toFixed(3) ?? "—"}</span><span>首次合法 {run.comparison.b.firstLegalMs === null ? "未找到" : `${(run.comparison.b.firstLegalMs / 1000).toFixed(3)} s`}</span><span>耗时 {(run.comparison.b.elapsedMs / 1000).toFixed(3)} s</span><span>{run.comparison.b.gpuDevice ?? run.comparison.device}</span><span>与旧正式缓存指纹{run.comparison.b.matchesSavedFormalCache ? "一致" : "不同"}</span></section>}
      {experiment === "b-seed" && run.comparison?.totalPipelineElapsedMs && <p className={styles.note}>B 布局生成 + C 改进总耗时 {(run.comparison.totalPipelineElapsedMs / 1000).toFixed(3)} s；此热启动结果不与单次同预算冷启动结果混作比较。</p>}
      {run.acceptanceCounts && <p className={styles.note}>C steps {run.acceptanceCounts.totalSteps} · 多样探索状态 {run.acceptanceCounts.retainedDiverseStates} · 历史最优改进 {run.acceptanceCounts.incumbentImprovements} · 重复状态 {run.acceptanceCounts.duplicates} · B硬几何拒绝 {run.acceptanceCounts.hardInvalid}</p>}
      {frame && !showFinal && <section className={styles.summary}><strong>步骤 {step + 1} / {frames.length}</strong><span>{frame.operation}</span><span>{frame.reason}</span><span>loss {frame.beforeLoss?.toFixed(3) ?? "—"} → {frame.afterLoss?.toFixed(3) ?? "—"}</span><span>{frame.elapsedMs.toFixed(1)} ms</span><span>{frame.acceptanceReason === "hard-valid and lower B final loss" ? "历史最优更新" : frame.acceptanceReason === "hard-valid diverse state retained in exploration pool" || frame.acceptanceReason === "hard-valid diverse structural seed retained" ? "合法状态进入探索池" : frame.acceptanceReason === "hard-valid duplicate state" ? "合法重复状态" : `B硬几何拒绝：${frame.acceptanceReason ?? "—"}`}</span></section>}
      {showFinal && <section className={styles.summary}><strong>最终最优布局</strong><span>C final loss {run.finalLoss?.toFixed(3) ?? "—"}</span><span>完整硬几何 {run.finalLayout?.geometryChecks?.ok ? "通过" : "未通过"}</span><span>{run.finalLayout?.crossings ?? "—"} crossings</span><span>线路 {run.finalLayout?.totalLength ?? "—"} px</span></section>}
      {frame && <><p className={styles.ids}>变化对象：{showFinal ? "完整 B 合法起点 → C 历史最优" : frame.changedIds.length ? frame.changedIds.join(" · ") : "无"}</p>
      <p className={styles.fingerprint}>前指纹 {showFinal ? run.seedFingerprint ?? "—" : frame.beforeFingerprint}<br />后指纹 {showFinal ? run.finalFingerprint ?? "—" : frame.afterFingerprint}</p></>}
      {showFinal && <p className={styles.note}>画布角标汇总并排起点与最终图的交叉；最终布局单独指标见上方。</p>}
      <div className={styles.canvas}>
        <FreePortGraphCanvas key={`${source.id}:${run.id}:${step}`} graph={displayGraph} spacing={source.spacing} targetBounds={targetBounds}
          layoutAlgorithmLabel="Algorithm C replay" ariaLabel={`${source.id} Algorithm C replay`}
          layoutSnapshot={{ key, result: layoutResult }} />
      </div>
      <footer className={styles.footer}>
        <button disabled={showFinal || step <= 0} onClick={() => { setShowFinal(false); setStep(value => value - 1); }}>上一步</button>
        <input type="range" aria-label="回放步骤" min={0} max={frames.length - 1} value={step} onChange={event => { setShowFinal(false); setStep(Number(event.target.value)); }} />
        <span>{step + 1} / {frames.length}</span>
        <button disabled={showFinal || step >= frames.length - 1} onClick={() => { setShowFinal(false); setStep(value => value + 1); }}>下一步</button>
        <button aria-pressed={showFinal} onClick={() => setShowFinal(true)}>最终布局</button>
      </footer>
      {run.notes?.map(note => <p key={note} className={styles.note}>{note}</p>)}
    </> : run ? <section className={styles.empty} role="status"><strong>{run.status}</strong>{run.comparison?.b && <p>B：{run.comparison.b.hardValid ? `loss ${run.comparison.b.loss?.toFixed(3)}，耗时 ${(run.comparison.b.elapsedMs / 1000).toFixed(3)}s` : "此预算未得到硬合法布局"}</p>}{run.notes?.map(note => <p key={note}>{note}</p>)}</section> : <p className={styles.empty} role="status">{message || "当前图、模式与预算没有缓存运行。请先运行后端预计算脚本。"}</p>}
  </>;
}
