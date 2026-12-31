"use client";

import { useEffect, useMemo, useState } from "react";
import { FreePortGraphCanvas } from "@a04/algorithm/free-port-graph-canvas";
import { freePortLayoutSnapshotKey, type FreePortGraph, type FreePortLayout, type FreePortTargetBounds } from "@a04/algorithm/algorithms";

type FormalScore = { value: number; terms: Record<string, unknown>; legal: { passed: boolean; violations: unknown[] }; diagnostics: { crossings: number; contacts: number; overlaps: number; bends: number; length: number; footprint: { width: number; height: number; area: number } } };
type LayoutData = { nodes: Array<{ id: string; x: number; y: number; bounds: FreePortLayout["bounds"][string] }>; ports: Array<{ id: string; side: FreePortLayout["portSides"][string]; order: number; x: number; y: number; groupId: string }>; routes: FreePortLayout["routes"]; groups: Array<{ id: string; bounds: FreePortLayout["containerGroupBounds"][string] }>; targetBounds: FreePortTargetBounds; spacing: number };
type ResearchCase = { caseId: string; source: { fixturePath: string; sha256: string; variant: string }; metadata: { seed: number; device: string; gridPx: number; spacing: number; targetBounds: FreePortTargetBounds }; layout: LayoutData; score: { formalB: FormalScore } };
type Attempt = { move?: unknown; score?: unknown; legal?: unknown; reason?: string; reasonCode?: string; changed?: boolean };
type Stage = { stageKey: string; title: string; parentStage?: string | null; baselineLayout: LayoutData; baselineScore: FormalScore | { formalB?: Partial<FormalScore>; legal?: FormalScore["legal"]; diagnostics?: FormalScore["diagnostics"] }; attempts: Attempt[]; winner?: { layout: LayoutData; score: FormalScore | { formalB?: Partial<FormalScore>; legal?: FormalScore["legal"]; diagnostics?: FormalScore["diagnostics"] }; changed?: boolean; reasonCode?: string; changeSummary?: unknown; receiverSlots?: unknown }; changed: boolean; reasonCode?: string; reason?: string; receiverSlots?: unknown; limitations?: string[] };
type Artifact = { sourceGraph: FreePortGraph; rawCase: ResearchCase; stages: Stage[] };

const titles: Record<string, string> = {
  raw: "原始 native-019", "route-straighten": "折返规整与线路拉直", "node-align": "关联节点对齐", "receiver-allocation": "接收位置与 Port 排布", reroute: "逐交叉换路", compress: "空白压缩", joint: "联合迭代",
};

function normalizeScore(value: unknown, fallback: FormalScore): FormalScore {
  const score = value as FormalScore | { formalB?: Partial<FormalScore>; legal?: FormalScore["legal"]; diagnostics?: FormalScore["diagnostics"] } | undefined;
  if (score && "value" in score) return score;
  if (score?.formalB) return { ...score.formalB, legal: score.legal ?? score.formalB.legal!, diagnostics: score.diagnostics ?? score.formalB.diagnostics! } as FormalScore;
  return fallback;
}

function layoutFromData(data: LayoutData, score: FormalScore): FreePortLayout {
  const points = [...data.nodes.flatMap(node => [{ x: node.bounds.x, y: node.bounds.y }, { x: node.bounds.x + node.bounds.width, y: node.bounds.y + node.bounds.height }]), ...data.routes.flatMap(route => route.points)];
  const minX = Math.min(...points.map(point => point.x)), minY = Math.min(...points.map(point => point.y));
  const maxX = Math.max(...points.map(point => point.x)), maxY = Math.max(...points.map(point => point.y));
  const failures = score.legal.violations as Array<{ code?: string }>;
  const fails = (code: string) => failures.some(value => value.code === code);
  const orderGroups = new Map<string, string[]>();
  for (const port of data.ports) { const ids = orderGroups.get(port.groupId) ?? []; ids[port.order] = port.id; orderGroups.set(port.groupId, ids); }
  return {
    positions: Object.fromEntries(data.nodes.map(node => [node.id, { x: node.x, y: node.y }])),
    portOrders: Object.fromEntries(orderGroups),
    bounds: Object.fromEntries(data.nodes.map(node => [node.id, node.bounds])),
    containerGroupBounds: Object.fromEntries(data.groups.map(group => [group.id, group.bounds])),
    graphBounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    ports: Object.fromEntries(data.ports.map(port => [port.id, { x: port.x, y: port.y }])),
    portSides: Object.fromEntries(data.ports.map(port => [port.id, port.side])),
    routes: data.routes.map(route => ({ ...route, id: (route as unknown as { relationId?: string }).relationId ?? route.id })),
    crossings: score.diagnostics.crossings,
    quality: { crossings: score.diagnostics.crossings, laneViolations: fails("route-lane-clearance") ? 1 : 0, bends: score.diagnostics.bends, nodeOverlaps: fails("node-spacing") ? 1 : 0, totalLength: score.diagnostics.length, routeCost: score.value, shapeCost: score.diagnostics.footprint.area, aspectRatioError: 0, sideConflictPenalty: 0, directionPreferencePenalty: Number(score.terms.directionPreferencePenalty ?? 0), spacingPreference: 0, compactGapPenalty: 0, targetBounds: data.targetBounds, flowDirection: "horizontal" },
    geometryChecks: { ok: score.legal.passed, pairwiseClear: !fails("node-spacing"), laneClean: !fails("route-lane-clearance"), portLabelsClean: !fails("port-label-overlap"), portLabelCollisions: [], orthogonal: !fails("non-orthogonal-route"), routeEndpointsClean: !fails("route-endpoint-mismatch"), groupBoundaryClean: !fails("group-boundary"), groupBoundaryViolations: [], routesClearOfNodes: !fails("route-through-node"), nodesOutsideGroups: !fails("external-node-group-clearance") },
    improvingNodeSwaps: 0, improvingPortReorders: 0, totalLength: score.diagnostics.length,
  };
}

function graphBounds(data: LayoutData) {
  const points = [...data.nodes.flatMap(node => [{ x: node.bounds.x, y: node.bounds.y }, { x: node.bounds.x + node.bounds.width, y: node.bounds.y + node.bounds.height }]), ...data.routes.flatMap(route => route.points)];
  const x = Math.min(...points.map(point => point.x)), y = Math.min(...points.map(point => point.y));
  const right = Math.max(...points.map(point => point.x)), bottom = Math.max(...points.map(point => point.y));
  return { x, y, width: right - x, height: bottom - y };
}

function geometryChanges(before: LayoutData, after: LayoutData) {
  const compare = <T extends { id: string }>(left: T[], right: T[], fields: (item: T) => unknown) => {
    const a = new Map(left.map(item => [item.id, fields(item)])), b = new Map(right.map(item => [item.id, fields(item)]));
    return [...new Set([...a.keys(), ...b.keys()])].flatMap(id => JSON.stringify(a.get(id)) === JSON.stringify(b.get(id)) ? [] : [{ id, before: a.get(id) ?? null, after: b.get(id) ?? null }]);
  };
  return {
    nodes: compare(before.nodes, after.nodes, value => ({ x: value.x, y: value.y, bounds: value.bounds })),
    ports: compare(before.ports, after.ports, value => ({ x: value.x, y: value.y, side: value.side, order: value.order })),
    routes: compare(before.routes as unknown as Array<{ id: string; points: unknown; sections?: unknown; junctions?: unknown }>, after.routes as unknown as Array<{ id: string; points: unknown; sections?: unknown; junctions?: unknown }>, value => ({ points: value.points, sections: value.sections, junctions: value.junctions })),
    groups: compare(before.groups, after.groups, value => value.bounds),
  };
}

function summarizeAttempt(attempt: Attempt, index: number) {
  const score = attempt.score as { value?: number; formalB?: { value?: number; terms?: Record<string, unknown> }; terms?: Record<string, unknown>; legal?: { passed?: boolean }; diagnostics?: Record<string, unknown> } | undefined;
  return { attempt: index + 1, move: attempt.move, changed: attempt.changed, legal: attempt.legal ?? score?.legal?.passed, reason: attempt.reason, reasonCode: attempt.reasonCode, value: score?.formalB?.value ?? score?.value, terms: score?.formalB?.terms ?? score?.terms, diagnostics: score?.diagnostics };
}

export default function GridJointResearchView() {
  const [artifact, setArtifact] = useState<Artifact>();
  const [error, setError] = useState("");
  const [stageKey, setStageKey] = useState("raw");
  const [showAfter, setShowAfter] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/grid-joint-research", { cache: "no-store", signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || "读取 human stage 缓存失败"); setArtifact(data); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => controller.abort();
  }, []);
  const item = artifact?.rawCase;
  const stages = useMemo(() => {
    if (!artifact?.rawCase) return [];
    const raw = artifact.rawCase;
    const rawStage: Stage = { stageKey: "raw", title: titles.raw, parentStage: null, baselineLayout: raw.layout, baselineScore: raw.score.formalB, attempts: [], changed: false, reasonCode: "source-case", winner: { layout: raw.layout, score: raw.score.formalB, changed: false, reasonCode: "source-case" } };
    return [rawStage, ...artifact.stages];
  }, [artifact]);
  const stageMap = useMemo(() => new Map(stages.map(stage => [stage.stageKey, stage])), [stages]);
  useEffect(() => { if (stages.length && !stageMap.has(stageKey)) setStageKey(stages[0].stageKey); }, [stages, stageKey, stageMap]);
  const stage = stageMap.get(stageKey);
  const baselineScore = item ? normalizeScore(stage?.baselineScore, item.score.formalB) : undefined;
  const winnerScore = item ? normalizeScore(stage?.winner?.score, baselineScore ?? item.score.formalB) : undefined;
  const baselineLayout = stage?.baselineLayout ?? item?.layout;
  const winnerLayout = stage?.winner?.layout ?? baselineLayout;
  const selectedScore = showAfter ? winnerScore : baselineScore;
  const selectedLayout = showAfter ? winnerLayout : baselineLayout;
  const stableBounds = useMemo(() => {
    const layouts = stages.flatMap(value => [value.baselineLayout, value.winner?.layout].filter((x): x is LayoutData => Boolean(x)));
    if (!layouts.length) return undefined;
    const bounds = layouts.map(graphBounds);
    const x = Math.min(...bounds.map(value => value.x)), y = Math.min(...bounds.map(value => value.y));
    const right = Math.max(...bounds.map(value => value.x + value.width)), bottom = Math.max(...bounds.map(value => value.y + value.height));
    return { x, y, width: right - x, height: bottom - y };
  }, [stages]);
  const displayedLayout = useMemo(() => {
    if (!selectedLayout || !selectedScore) return null;
    const layout = layoutFromData(selectedLayout, selectedScore);
    if (stableBounds) layout.graphBounds = stableBounds;
    return layout;
  }, [selectedLayout, selectedScore, stableBounds]);
  const snapshot = useMemo(() => artifact && item && displayedLayout ? { key: freePortLayoutSnapshotKey(artifact.sourceGraph, item.metadata.spacing, item.metadata.targetBounds), result: { initial: displayedLayout, optimized: displayedLayout } } : null, [artifact, item, displayedLayout]);
  const attempts = stage?.attempts ?? [];
  const scorePayload = stage?.winner?.score as { hardAudit?: unknown; receiverSlots?: unknown } | undefined;
  const receiverSlots = stage?.winner?.receiverSlots ?? scorePayload?.receiverSlots ?? stage?.receiverSlots ?? scorePayload?.hardAudit;
  const changed = stage?.winner?.changeSummary ?? (baselineLayout && winnerLayout ? geometryChanges(baselineLayout, winnerLayout) : null);
  const reasonCode = stage?.winner?.reasonCode ?? stage?.reasonCode;

  return <main style={{ display: "grid", gap: 14, padding: "12px 16px 24px", maxWidth: 1680, margin: "0 auto" }}>
    <header><h1 style={{ marginBottom: 4 }}>GPU 联合几何研究回看</h1><p style={{ marginTop: 0 }}>native-019 真实开发图 · 后端预计算阶段缓存 · 各阶段沿实际父图顺序回看。画布缩放固定，前后切换不重排。</p></header>
    {artifact && item && snapshot && displayedLayout && selectedScore ? <>
      <nav aria-label="布局研究阶段" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{stages.map(value => <button key={value.stageKey} aria-pressed={stageKey === value.stageKey} onClick={() => { setStageKey(value.stageKey); setShowAfter(true); }}>{titles[value.stageKey] || value.title || value.stageKey}</button>)}</nav>
      <section style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }} aria-label="前后几何切换">
        <span><strong>输入几何：{stage?.parentStage ? titles[stage.parentStage] ?? stageMap.get(stage.parentStage)?.title ?? stage.parentStage : "原始 native-019"}</strong> → <strong>{titles[stageKey] || stage?.title || stageKey}</strong></span>
        <button aria-pressed={!showAfter} onClick={() => setShowAfter(false)}>看前</button>
        <button aria-pressed={showAfter} onClick={() => setShowAfter(true)}>看后</button>
        <span>目标尺度 {item.metadata.targetBounds.width} × {item.metadata.targetBounds.height} px；画布内可缩放与拖动。</span>
      </section>
      <section aria-label="正式 B 指标" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(135px,1fr))", gap: 8 }}>
        <Metric label="足迹" value={`${selectedScore.diagnostics.footprint.width} × ${selectedScore.diagnostics.footprint.height} px`} />
        <Metric label="正式 B 损失" value={selectedScore.value.toFixed(3)} />
        <Metric label="交叉" value={selectedScore.diagnostics.crossings} />
        <Metric label="接触 / 重叠" value={`${selectedScore.diagnostics.contacts} / ${selectedScore.diagnostics.overlaps}`} />
        <Metric label="总长度" value={`${selectedScore.diagnostics.length.toFixed(1)} px`} />
        <Metric label="折弯" value={selectedScore.diagnostics.bends} />
        <Metric label="正式 B 合法" value={selectedScore.legal.passed ? "是" : "否"} good={selectedScore.legal.passed} />
      </section>
      <div style={{ minHeight: 720, height: "min(82vh, 1100px)" }}><FreePortGraphCanvas graph={artifact.sourceGraph} spacing={item.metadata.spacing} targetBounds={item.metadata.targetBounds} layoutSnapshot={snapshot} layoutAlgorithmId="grid-joint-human/v1" layoutAlgorithmLabel="联合几何研究" ariaLabel={`${stage?.title ?? stageKey} ${showAfter ? "结果" : "前态"}`} style={{ width: "100%", height: "100%" }} /></div>
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 12 }}>
        <article><h2>本步实际改变</h2><pre style={preStyle}>{JSON.stringify({ changed: stage?.winner?.changed ?? stage?.changed ?? false, reasonCode, detail: changed ?? null }, null, 2)}</pre></article>
        <article><h2>尝试与无变化原因</h2><pre style={preStyle}>{attempts.length ? JSON.stringify(attempts.map(summarizeAttempt), null, 2) : stage?.reason ?? stage?.limitations?.join("\n") ?? "没有候选尝试"}</pre></article>
        <article><h2>接收槽与 Port 约束</h2><pre style={preStyle}>{receiverSlots ? JSON.stringify(receiverSlots, null, 2) : "本阶段没有接收槽专项结果"}</pre></article>
      </section>
      <details><summary>当前正式 B 分项与合法性 violations</summary><pre style={preStyle}>{JSON.stringify(selectedScore, null, 2)}</pre></details>
      <p style={{ color: "#596579" }}>来源：{item.source.fixturePath} · SHA256 {item.source.sha256} · seed {item.metadata.seed} · {item.metadata.device} · 网格 {item.metadata.gridPx}px。仅回看后端缓存几何。</p>
    </> : <p role="status">{error || "正在读取后端阶段缓存…"}</p>}
  </main>;
}

function Metric({ label, value, good }: { label: string; value: string | number; good?: boolean }) {
  return <div style={{ border: "1px solid #d7dce4", borderRadius: 8, padding: "9px 11px", background: "#fff", color: "#18212f" }}><div style={{ fontSize: 12, color: "#596579" }}>{label}</div><strong style={{ color: good ? "#147d4b" : "#18212f" }}>{value}</strong></div>;
}
const preStyle = { whiteSpace: "pre-wrap" as const, overflowWrap: "anywhere" as const, maxHeight: 320, overflow: "auto" as const, margin: 0, padding: 10, border: "1px solid #d7dce4", borderRadius: 8, background: "#f7f8fa", color: "#18212f", fontSize: 12 };
