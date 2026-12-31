import { initialPortOrders } from "../freePortCore/freePortGeometry.ts";
import { freePortEdgeTargets, resolveFreePortGraph } from "../freePortCore/freePortGraph.ts";
import { layoutNodeHeight } from "../freePortCore/freePortNodeMetrics.ts";
import { externalNodeFlowSidePreference } from "../algorithmGpu/freePortLayoutGpu.ts";
import { sequenceSeeds } from "../algorithmGpu/adaptiveLayout.ts";
import { topologyPlacements } from "../algorithmGpu/topologySearch.ts";
import { inferFreePortSides } from "../algorithmGpu/gpuFinalRouter.ts";
import type { FreePortGraph, FreePortLayout, FreePortRoutedGraph, FreePortSide, FreePortTargetBounds } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";
import { exactCandidateFromLayout, evaluateCProposal, type CEvaluation } from "./evaluate.ts";
import type { CInitialAttempt } from "./types.ts";
import type { CProposal } from "./types.ts";

export type CInitialState = { graph: FreePortRoutedGraph; candidate: NonNullable<CEvaluation["candidate"]>; loss: number; source: "b-result" | "cold-start" };
export type CQueuedSeed = { seedId: string; proposal: CProposal };

function structuralPositions(graph: FreePortRoutedGraph, spacing: number, orientation: "horizontal" | "vertical", variant: number): Record<string, PortPoint> {
  const owner = new Map<string, string>();
  for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) owner.set(portId, node.id);
  const ranks = new Map(graph.nodes.map(node => [node.id, 0]));
  for (let pass = 0; pass < graph.nodes.length; pass += 1) {
    let changed = false;
    for (const edge of graph.edges) for (const target of freePortEdgeTargets(edge)) {
      const sourceId = owner.get(edge.sourcePortId), targetId = owner.get(target);
      if (!sourceId || !targetId || sourceId === targetId) continue;
      const next = (ranks.get(sourceId) ?? 0) + 1;
      if ((ranks.get(targetId) ?? 0) < next && pass < graph.nodes.length - 1) { ranks.set(targetId, next); changed = true; }
    }
    if (!changed) break;
  }
  const layers = new Map<number, typeof graph.nodes>();
  graph.nodes.forEach((node, index) => {
    const level = ranks.get(node.id) ?? 0;
    const layer = layers.get(level) ?? [];
    layer.push(node); layers.set(level, layer);
    if (variant % 2 && index % 2) layer.unshift(layer.pop()!);
  });
  const maxWidth = Math.max(...graph.nodes.map(node => node.width));
  const maxHeight = Math.max(...graph.nodes.map(layoutNodeHeight));
  const stride = (orientation === "horizontal" ? maxWidth : maxHeight) + spacing * (3 + (variant % 3));
  const positions: Record<string, PortPoint> = {};
  for (const [layerIndex, nodes] of [...layers.entries()].sort(([a], [b]) => a - b)) {
    const otherStride = (orientation === "horizontal" ? maxHeight : maxWidth) + spacing * (2 + ((variant + layerIndex) % 2));
    nodes.forEach((node, index) => {
      const offset = (index - (nodes.length - 1) / 2) * otherStride;
      const main = (layerIndex - ([...layers.keys()].length - 1) / 2) * stride;
      positions[node.id] = orientation === "horizontal" ? { x: main, y: offset } : { x: offset, y: main };
    });
  }
  const members = graph.nodes.filter(node => node.containerGroupId);
  const outside = graph.nodes.filter(node => !node.containerGroupId);
  if (members.length && outside.length) {
    const left = Math.min(...members.map(node => positions[node.id].x - node.width / 2));
    const right = Math.max(...members.map(node => positions[node.id].x + node.width / 2));
    const top = Math.min(...members.map(node => positions[node.id].y - layoutNodeHeight(node) / 2));
    const bottom = Math.max(...members.map(node => positions[node.id].y + layoutNodeHeight(node) / 2));
    const stacks: Record<"left" | "right", typeof outside> = { left: [], right: [] };
    for (const node of outside) {
      const preference = externalNodeFlowSidePreference(graph, node.id);
      stacks[preference ?? ((node.id.length + variant) % 2 ? "left" : "right")].push(node);
    }
    for (const side of ["left", "right"] as const) {
      const stack = stacks[side].sort((a, b) => positions[a.id].y - positions[b.id].y || a.id.localeCompare(b.id));
      const heights = stack.map(layoutNodeHeight);
      const totalHeight = heights.reduce((sum, height) => sum + height, 0) + spacing * 2 * Math.max(0, stack.length - 1);
      let y = (top + bottom - totalHeight) / 2;
      stack.forEach((node, index) => {
        const height = heights[index];
        positions[node.id] = {
          x: side === "left" ? left - spacing * 3 - node.width / 2 : right + spacing * 3 + node.width / 2,
          y: y + height / 2,
        };
        y += height + spacing * 2;
      });
    }
  }
  const scale = 1 + variant * 0.5;
  if (scale !== 1) for (const point of Object.values(positions)) { point.x *= scale; point.y *= scale; }
  return positions;
}

function structuralSideHints(graph: FreePortRoutedGraph, positions: Record<string, PortPoint>, orientation: "horizontal" | "vertical"): Record<string, FreePortSide> {
  const owner = new Map<string, string>();
  for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) owner.set(portId, node.id);
  const result: Record<string, FreePortSide> = {};
  for (const edge of graph.edges) {
    const source = positions[owner.get(edge.sourcePortId) ?? ""];
    if (!source) continue;
    for (const targetId of freePortEdgeTargets(edge)) {
      const target = positions[owner.get(targetId) ?? ""];
      if (!target) continue;
      const side: FreePortSide = orientation === "horizontal" ? (target.x >= source.x ? "east" : "west") : (target.y >= source.y ? "south" : "north");
      result[edge.sourcePortId] = side;
    }
  }
  return result;
}

function sequenceSideHints(graph: FreePortRoutedGraph, positions: Record<string, PortPoint>): Record<string, FreePortSide> {
  const sides = inferFreePortSides(graph, positions);
  const owner = new Map<string, string>();
  for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) owner.set(portId, node.id);
  for (const edge of graph.edges) {
    const source = positions[owner.get(edge.sourcePortId) ?? ""];
    const group = graph.nodes.flatMap(node => node.groups).find(item => item.portIds.includes(edge.sourcePortId));
    if (!source || group?.direction !== "output") continue;
    for (const target of freePortEdgeTargets(edge)) {
      const targetPosition = positions[owner.get(target) ?? ""];
      if (targetPosition && Math.abs(targetPosition.x - source.x) > 0.01) sides[edge.sourcePortId] = targetPosition.x > source.x ? "east" : "west";
    }
  }
  return sides;
}

export function createCColdStartCandidates(input: FreePortGraph | FreePortRoutedGraph, spacing: number, targetBounds: FreePortTargetBounds, shouldStop: () => boolean = () => false, maxValidSeeds = 3) {
  const graph = resolveFreePortGraph(input, spacing);
  graph.targetBounds = targetBounds;
  const orders = initialPortOrders(graph);
  const candidates: CInitialState[] = [];
  const reasons: string[] = [];
  const attempts: CInitialAttempt[] = [];
  const proposals: Array<{ seedId: string; positions: Record<string, PortPoint>; portOrders: Record<string, string[]>; sides: Record<string, FreePortSide> }> = [];
  const sequence = sequenceSeeds(graph, spacing);
  const topology = topologyPlacements(graph, spacing);
  const sequenceOrders = initialPortOrders(graph);
  for (let index = 0; index < 4; index += 1) {
    const nextSequence = sequence.next();
    if (nextSequence.done) break;
    proposals.push({ seedId: `b-sequence-horizontal/${index}`, positions: nextSequence.value, portOrders: sequenceOrders, sides: sequenceSideHints(graph, nextSequence.value) });
    const vertical = Object.fromEntries(Object.entries(nextSequence.value).map(([id, point]) => [id, { x: -point.y, y: point.x }]));
    proposals.push({ seedId: `b-sequence-vertical/${index}`, positions: vertical, portOrders: sequenceOrders, sides: sequenceSideHints(graph, vertical) });
    if (index === 0) {
      const spacedPositions = structuralPositions(graph, spacing, "horizontal", 1);
      proposals.push({ seedId: "c-structural-horizontal/1", positions: spacedPositions, portOrders: sequenceOrders, sides: structuralSideHints(graph, spacedPositions, "horizontal") });
    }
    const nextTopology = topology.next();
    if (!nextTopology.done) proposals.push({ seedId: `b-topology/${index}`, positions: nextTopology.value.positions, portOrders: nextTopology.value.orders, sides: nextTopology.value.sides });
  }
  for (const orientation of ["horizontal", "vertical"] as const) for (let variant = 0; variant < 3; variant += 1) {
    if (orientation === "horizontal" && variant === 1) continue;
    const positions = structuralPositions(graph, spacing, orientation, variant);
    proposals.push({ seedId: `c-structural-${orientation}/${variant}`, positions, portOrders: sequenceOrders, sides: structuralSideHints(graph, positions, orientation) });
  }
  for (let proposalIndex = 0; proposalIndex < proposals.length; proposalIndex += 1) {
    const proposal = proposals[proposalIndex];
    const seedId = proposal.seedId;
    if (shouldStop()) return {
      graph, candidates, attempts,
      rejectedReasons: [...reasons, "cold-start candidate generation interrupted by budget or pause"],
      remainingProposals: proposals.slice(proposalIndex).map(item => ({ seedId: item.seedId, proposal: item })),
    };
    const started = performance.now();
    const evaluated = evaluateCProposal(graph, { positions: proposal.positions, portOrders: proposal.portOrders, sides: proposal.sides }, proposal, spacing);
    const attempt: CInitialAttempt = {
      seedId,
      accepted: Boolean(evaluated.candidate && evaluated.loss !== null),
      loss: evaluated.loss,
      elapsedMs: performance.now() - started,
      reason: evaluated.reason,
    };
    attempts.push(attempt);
    if (evaluated.candidate && evaluated.loss !== null) {
      candidates.push({ graph, candidate: evaluated.candidate, loss: evaluated.loss, source: "cold-start" });
      if (candidates.length >= Math.max(1, maxValidSeeds)) {
        return { graph, candidates, attempts, rejectedReasons: reasons, remainingProposals: proposals.slice(proposalIndex + 1).map(item => ({ seedId: item.seedId, proposal: item })) };
      }
    } else reasons.push(`${seedId}: ${evaluated.reason}`);
  }
  return { graph, candidates, attempts, rejectedReasons: reasons, remainingProposals: [] as CQueuedSeed[] };
}

export function createCInitialState(input: FreePortGraph | FreePortRoutedGraph, spacing: number, targetBounds: FreePortTargetBounds, initialLayout?: FreePortLayout, shouldStop: () => boolean = () => false): { state: CInitialState | null; coldStartCandidates: CInitialState[]; initialAttempts: CInitialAttempt[]; rejectedReasons: string[]; remainingProposals: CQueuedSeed[] } {
  const graph = resolveFreePortGraph(input, spacing);
  graph.targetBounds = targetBounds;
  if (initialLayout) {
    const baseline = exactCandidateFromLayout(graph, initialLayout, spacing);
    if (baseline.candidate && baseline.loss !== null) return {
      state: { graph, candidate: baseline.candidate, loss: baseline.loss, source: "b-result" }, coldStartCandidates: [],
      initialAttempts: [{ seedId: "complete-b-layout", accepted: true, loss: baseline.loss, elapsedMs: 0, reason: baseline.reason }], rejectedReasons: [], remainingProposals: [],
    };
    return { state: null, coldStartCandidates: [], initialAttempts: [{ seedId: "complete-b-layout", accepted: false, loss: null, elapsedMs: 0, reason: baseline.reason }], rejectedReasons: [baseline.reason], remainingProposals: [] };
  }
  const cold = createCColdStartCandidates(graph, spacing, targetBounds, shouldStop, 1);
  const state = [...cold.candidates].sort((a, b) => a.loss - b.loss)[0] ?? null;
  return { state, coldStartCandidates: cold.candidates, initialAttempts: cold.attempts, rejectedReasons: cold.rejectedReasons, remainingProposals: cold.remainingProposals };
}

