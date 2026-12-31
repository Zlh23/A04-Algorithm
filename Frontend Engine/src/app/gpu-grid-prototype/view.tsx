"use client";

import { useEffect, useMemo, useState } from "react";
import styles from "./view.module.css";

type Point = { x: number; y: number };
type NodeSnapshot = { id: string; label: string; width: number; height: number; center: Point; containerGroupId: string | null; groups: { id: string; direction: string; portIds: string[]; portLabels: Record<string,string> }[] };
type RouteSnapshot = { id: string; label: string; sourcePortId: string; targetPortId: string; points: Point[] };
type GroupSnapshot = { id: string; label: string; memberNodeIndices: number[] };
type AuditSnapshot = { pairs: { routeA: string; routeB: string; contacts: Point[]; overlaps: { axis: "horizontal" | "vertical"; fixed: number; lo: number; hi: number }[] }[] };
type Snapshot = {
  prototype: string; inputContract: string; runId: string; createdAt: string; source: string; sourceScope: string; portContract: string;
  grid: { stepX: number; stepY: number; routePitch: number; groupPadding: number; groupHeaderHeight: number }; search: { chains: number; iterations: number; seed: number };
  device: string; quality: { crossings: number; bends: number; length: number; score: number };
  checks: { exactRouteContacts: number; overlapConflicts: number; groupBoundaryClean: boolean; metricErrors: number };
  exactAudit: AuditSnapshot;
  transfer: { h2dBytes: number; d2hBytes: number; h2dMs: number; d2hMs: number };
  timing: { gpuKernelMs: number; hostWallMs: number }; nodes: NodeSnapshot[]; groups: GroupSnapshot[]; routes: RouteSnapshot[];
};
const colors = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#0891b2"];

export default function GpuGridPrototypeView() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("正在读取后端保存的 CUDA prototype snapshot…");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/gpu-grid-prototype", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        setSnapshot(data); setError("");
      })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => controller.abort();
  }, []);
  const view = useMemo(() => {
    if (!snapshot) return null;
    const xs = [...snapshot.nodes.flatMap(node => [node.center.x - node.width / 2, node.center.x + node.width / 2]), ...snapshot.routes.flatMap(route => route.points.map(point => point.x))];
    const ys = [...snapshot.nodes.flatMap(node => [node.center.y - node.height / 2, node.center.y + node.height / 2]), ...snapshot.routes.flatMap(route => route.points.map(point => point.y))];
    const margin = 40, left = Math.floor((Math.min(...xs) - margin) / 8) * 8, top = Math.floor((Math.min(...ys) - margin) / 8) * 8;
    const right = Math.ceil((Math.max(...xs) + margin) / 8) * 8, bottom = Math.ceil((Math.max(...ys) + margin) / 8) * 8;
    return { left, top, width: right - left, height: bottom - top };
  }, [snapshot]);
  const visiblePortLabel = (portId: string) => {
    const owner=snapshot?.nodes.find(node=>node.groups.some(group=>group.portIds.includes(portId)));
    const group=owner?.groups.find(item=>item.portIds.includes(portId));
    return group?.portLabels[portId] || portId;
  };
  if (!snapshot || !view) return <section className={styles.empty}><h1>All-GPU Grid Prototype</h1><p role="status">{error}</p><p>页面只读后端生成的原生 FreePortGraph snapshot；当前旧 Node-only 实验已停用，页面不会启动计算。</p></section>;
  return <>
    <header className={styles.header}><div><h1>All-GPU Grid Prototype</h1><p>真实 CUDA 运行结果 · 只读回看 · 与 Algorithm B 正式缓存隔离</p></div><span className={styles.run}>Run ID <code>{snapshot.runId}</code><br />{new Date(snapshot.createdAt).toLocaleString()}</span></header>
    <section className={styles.summary} aria-label="CUDA 运行指标">
      <div><b>{snapshot.quality.crossings}</b><span>audited route contacts</span></div><div><b>{snapshot.checks.exactRouteContacts}</b><span>T/endpoint contacts</span></div><div><b>{snapshot.checks.overlapConflicts}</b><span>collinear overlaps</span></div>
      <div><b>{snapshot.quality.bends}</b><span>bends</span></div><div><b>{Math.round(snapshot.quality.length)}</b><span>route length px</span></div>
      <div><b>{snapshot.search.chains} × {snapshot.search.iterations.toLocaleString()}</b><span>SA chains × iterations</span></div><div><b>{snapshot.timing.gpuKernelMs.toFixed(1)} ms</b><span>GPU kernel</span></div><div><b>{snapshot.timing.hostWallMs.toFixed(1)} ms</b><span>host wall</span></div>
    </section>
    <section className={styles.detail}><span>Device: <b>{snapshot.device}</b></span><span>H2D: {snapshot.transfer.h2dBytes} B / {snapshot.transfer.h2dMs.toFixed(3)} ms</span><span>D2H: {snapshot.transfer.d2hBytes} B / {snapshot.transfer.d2hMs.toFixed(3)} ms</span><span>score: {snapshot.quality.score}</span></section>
    <p className={styles.source}>Source: {snapshot.source} · {snapshot.sourceScope}</p>
    <div className={styles.canvas}><svg viewBox={`${view.left} ${view.top} ${view.width} ${view.height}`} role="img" aria-label="Native 019 FreePortGraph 8px grid CUDA prototype layout">
      <defs><pattern id="gpu-grid-8" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M 8 0 L 0 0 0 8" fill="none" stroke="#e4e9f0" strokeWidth="0.55" /></pattern></defs>
      <rect x={view.left} y={view.top} width={view.width} height={view.height} fill="url(#gpu-grid-8)" />
      {snapshot.groups.map(group => { const members=group.memberNodeIndices.map(i=>snapshot.nodes[i]),left=Math.min(...members.map(n=>n.center.x-n.width/2))-snapshot.grid.groupPadding,right=Math.max(...members.map(n=>n.center.x+n.width/2))+snapshot.grid.groupPadding,top=Math.min(...members.map(n=>n.center.y-n.height/2))-snapshot.grid.groupPadding-snapshot.grid.groupHeaderHeight,bottom=Math.max(...members.map(n=>n.center.y+n.height/2))+snapshot.grid.groupPadding;return <g key={group.id} data-group-id={group.id}><rect x={left} y={top} width={right-left} height={bottom-top} rx="8" fill="#eef5ff" fillOpacity=".42" stroke="#7195c4" strokeWidth="1.5" strokeDasharray="6 4"/><text x={left+8} y={top+18} className={styles.groupLabel}>{group.label}</text><title>{group.id} · native container Group</title></g>;})}
      {snapshot.routes.map((route, i) => <g key={route.id} data-route-id={route.id}>
        <polyline points={route.points.map(point => `${point.x},${point.y}`).join(" ")} fill="none" stroke={colors[i % colors.length]} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        <circle data-port-id={route.sourcePortId} cx={route.points[0].x} cy={route.points[0].y} r="4" fill={colors[i % colors.length]} stroke="white" strokeWidth="1.4"><title>Native output anchor · {route.sourcePortId}</title></circle>
        <circle data-port-id={route.targetPortId} cx={route.points.at(-1)?.x} cy={route.points.at(-1)?.y} r="4" fill="white" stroke={colors[i % colors.length]} strokeWidth="2"><title>Native input anchor · {route.targetPortId}</title></circle>
        <title>{route.label} · {route.points.length} orthogonal points</title>
      </g>)}
      {snapshot.exactAudit.pairs.flatMap((pair, i) => <g key={`audit-${i}`} data-audit-pair={`${pair.routeA}|${pair.routeB}`}>
        {pair.contacts.map((point,j)=><circle key={`point-${j}`} cx={point.x} cy={point.y} r="3.2" fill="#dc2626" stroke="white" strokeWidth="1"><title>Audited route contact: {pair.routeA} × {pair.routeB} at ({point.x}, {point.y})</title></circle>)}
        {pair.overlaps.map((overlap,j)=><line key={`overlap-${j}`} x1={overlap.axis==="horizontal"?overlap.lo:overlap.fixed} y1={overlap.axis==="horizontal"?overlap.fixed:overlap.lo} x2={overlap.axis==="horizontal"?overlap.hi:overlap.fixed} y2={overlap.axis==="horizontal"?overlap.fixed:overlap.hi} stroke="#dc2626" strokeWidth="5" strokeDasharray="3 3" opacity=".9"><title>Audited collinear overlap: {pair.routeA} × {pair.routeB}</title></line>)}
      </g>)}
      {snapshot.nodes.map(node => <g key={node.id} data-node-id={node.id}>
        <rect x={node.center.x - node.width / 2} y={node.center.y - node.height / 2} width={node.width} height={node.height} rx="8" fill="#fff" stroke="#1f2937" strokeWidth="2" />
        <text x={node.center.x} y={node.center.y + 5} textAnchor="middle" className={styles.nodeLabel}>{node.label}</text>
        <title>{node.id} · {node.width} × {node.height} px · center ({node.center.x}, {node.center.y})</title>
      </g>)}
    </svg></div>
    <details className={styles.portLedger}><summary>Native Port and route audit ({snapshot.routes.length} relations)</summary><ul>{snapshot.routes.map(route=><li key={`ports-${route.id}`}><b>{route.label}</b><span>{visiblePortLabel(route.sourcePortId)} → {visiblePortLabel(route.targetPortId)}</span><code>{route.sourcePortId} → {route.targetPortId}</code></li>)}</ul><p>Red dots mark {snapshot.checks.exactRouteContacts} independently audited contacts. Dashed red spans mark {snapshot.checks.overlapConflicts} collinear overlaps; group-boundary audit: {snapshot.checks.groupBoundaryClean ? "passed" : "failed"}.</p></details>
    <section className={styles.explanation}><h2>GPU residency</h2><p>Each CUDA thread runs one simulated-annealing chain. Every proposal moves a Node by one 8px cell; the GPU builds orthogonal routes, enforces Node and backend Group boundary checks, counts route-pair contacts and collinear overlaps, scores bends and length, and applies the acceptance rule. A GPU reduction selects the best chain. The host uploads input once, launches kernels, then reads back the final result.</p><p>This uses the native <code>superwork-backend-019.json</code> FreePortGraph contract: original Port IDs, groups, labels, order, source/target Port mapping and container Group are retained. Outputs stay East and inputs West; exact geometryFor anchors are held fixed. Contact and overlap metrics are independently audited before this snapshot is served.</p></section>
  </>;
}
