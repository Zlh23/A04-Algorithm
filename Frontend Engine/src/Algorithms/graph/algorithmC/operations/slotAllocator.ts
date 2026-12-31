import { containerGroupBounds, geometryFor, indexGraph } from "../../freePortCore/freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_NODE_PORT_START, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_HEIGHT, FREE_PORT_VERTICAL_PITCH, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, measureFreePortTextWidth } from "../../freePortCore/freePortGraph.ts";
import { layoutSatisfiesHardGeometry } from "../../freePortCore/freePortRouteQuality.ts";
import type { PortPoint, PortRoute, PortRouteSection } from "../../freePortCore/routeGeometry.ts";
import type { FreePortBounds, FreePortRoutedGraph, FreePortSide } from "../../freePortCore/freePortTypes.ts";
import { evaluateRoutes, type CandidateGeometry } from "../../algorithmGpu/gpuFinalRouter.ts";

export type CSlotProposal = {
  mode: "c-port-slots";
  nodeId: string;
  reason: string;
  portPositions: Record<string, PortPoint>;
  nodeSizes: Record<string, { height: number }>;
  positions: Record<string, PortPoint>;
  allocatedRows: Record<string, { side: "east" | "west"; row: number; y: number }>;
  changedPortIds: string[];
};

export type CSlotEvaluation = {
  mode: "c-port-slots";
  accepted: boolean;
  reason: string;
  candidate: CandidateGeometry | null;
  changedPortIds: string[];
  allocatedRows: CSlotProposal["allocatedRows"];
};

type SlotPort = { id: string; side: "east" | "west"; y: number; kind: "input" | "output" | "anchor"; order: "fixed" | "variable" };
const EPS = 0.01;
const samePoint = (a: PortPoint, b: PortPoint) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
const close = (a: number, b: number) => Math.abs(a - b) < EPS;
const sectionList = (route: PortRoute): PortRouteSection[] => route.sections ?? [{ id: route.id, role: "trunk", points: route.points }];
const dedupePoints = (points: PortPoint[]) => points.filter((point, index) => index === 0 || !samePoint(point, points[index - 1]));
const escape = (point: PortPoint, side: FreePortSide, spacing: number): PortPoint => side === "east" ? { x: point.x + spacing, y: point.y }
  : side === "west" ? { x: point.x - spacing, y: point.y }
    : side === "north" ? { x: point.x, y: point.y - spacing } : { x: point.x, y: point.y + spacing };

function customEndpointsMatch(graph: FreePortRoutedGraph, routes: PortRoute[], geometry: CandidateGeometry["geometry"]): boolean {
  const routesById = new Map(routes.map(route => [route.id, route]));
  for (const edge of graph.edges) {
    const route = routesById.get(edge.id), sections = route ? sectionList(route) : [];
    const trunk = sections?.find(section => section.role === "trunk");
    const source = geometry.ports[edge.sourcePortId];
    if (!trunk || !source || !trunk.points.length || !samePoint(trunk.points[0], source)) return false;
    const targets = freePortEdgeTargets(edge);
    const branches = sections.filter(section => section.role === "branch");
    if (branches.length) {
      if (branches.length !== targets.length || !samePoint(trunk.points.at(-1)!, branches[0].points[0])) return false;
      if (branches.some(section => {
        const terminal = section.points.at(-1), target = section.targetPortId && geometry.ports[section.targetPortId];
        return !target || !terminal || !section.points.length || !samePoint(section.points[0], trunk.points.at(-1)!) || !samePoint(terminal, target);
      })) return false;
      if (branches.map(section => section.targetPortId).sort().join("\u0000") !== [...targets].sort().join("\u0000")) return false;
    } else {
      const target = targets.length === 1 && geometry.ports[targets[0]], terminal = trunk.points.at(-1);
      if (!target || !terminal || !samePoint(terminal, target)) return false;
    }
  }
  return routes.length === graph.edges.length;
}

function customOutputLabelsClean(graph: FreePortRoutedGraph, geometry: CandidateGeometry["geometry"]): boolean {
  const boxes = graph.nodes.flatMap(node => {
    const bounds = geometry.bounds[node.id], centerX = bounds.x + bounds.width / 2;
    return node.groups.filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group)).flatMap(group => group.portIds.map(portId => {
      const label = group.portLabels?.[portId] || portId;
      const width = Math.min(bounds.width - 20, Math.max(40, measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18));
      const point = geometry.ports[portId];
      return { id: portId, x: centerX - width / 2, y: point.y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2, width, height: FREE_PORT_OUTPUT_LABEL_HEIGHT };
    }));
  });
  for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
    if (Math.max(boxes[a].x, boxes[b].x) < Math.min(boxes[a].x + boxes[a].width, boxes[b].x + boxes[b].width) - EPS
      && Math.max(boxes[a].y, boxes[b].y) < Math.min(boxes[a].y + boxes[a].height, boxes[b].y + boxes[b].height) - EPS) return false;
  }
  return true;
}

function closestAvailable(available: number[], preferred: number, after: number): number | undefined {
  const eligible = available.filter(index => index >= after);
  return eligible.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred) || a - b)[0];
}

function slotY(centerY: number, nodeHeight: number, capacity: number, row: number): number {
  const offset = Math.max(0, nodeHeight - FREE_PORT_NODE_BASE_HEIGHT - (capacity - 1) * FREE_PORT_VERTICAL_PITCH) / 2;
  return centerY - nodeHeight / 2 + FREE_PORT_NODE_PORT_START + offset + row * FREE_PORT_VERTICAL_PITCH;
}

/** Allocate all East/West anchors together, preserving receiver slots first and moving sender rows next. */
export function createCSlotProposal(graph: FreePortRoutedGraph, state: CandidateGeometry, nodeId: string, spacing = DEFAULT_FREE_PORT_SPACING): CSlotProposal | null {
  const node = graph.nodes.find(item => item.id === nodeId);
  const box = state.geometry.bounds[nodeId];
  const center = state.positions[nodeId];
  if (!node || !box || !center) return null;

  const ports: SlotPort[] = node.groups.flatMap(group => group.portIds.flatMap(id => {
    const side = state.geometry.sides[id];
    if ((side !== "east" && side !== "west") || !state.geometry.ports[id]) return [];
    const kind = isFreePortNodeEdgeAnchorGroup(group) ? "anchor" : group.direction ?? "anchor";
    return [{ id, side, y: state.geometry.ports[id].y, kind, order: group.order } as SlotPort];
  }));
  if (ports.length < 2) return null;

  const outputPorts = ports.filter(port => port.kind === "output").sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
  const sidePorts = {
    east: ports.filter(port => port.side === "east"),
    west: ports.filter(port => port.side === "west"),
  };
  const minimumRows = Math.max(outputPorts.length, sidePorts.east.length, sidePorts.west.length, 1);
  let allocated: CSlotProposal["allocatedRows"] | undefined;
  let height = Math.max(node.height, box.height, FREE_PORT_NODE_BASE_HEIGHT + (minimumRows - 1) * FREE_PORT_VERTICAL_PITCH);

  // Existing blank rows are considered first. Grow the node only when the
  // combined input/output occupancy on one side cannot fit in its current rows.
  for (let attempt = 0; attempt < 32 && !allocated; attempt += 1) {
    const capacity = Math.max(1, Math.floor((height - FREE_PORT_NODE_BASE_HEIGHT) / FREE_PORT_VERTICAL_PITCH) + 1);
    const shiftedCenterY = center.y + (height - box.height) / 2;
    const outputTaken = new Set<number>();
    const occupied = { east: new Set<number>(), west: new Set<number>() };
    const rows: CSlotProposal["allocatedRows"] = {};

    // Receiver and invisible Node Edge anchors keep their closest available
    // slot; source labels and anchors are moved around those protected rows.
    for (const side of ["east", "west"] as const) {
      const receivers = sidePorts[side].filter(port => port.kind !== "output").sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
      let after = 0;
      for (const port of receivers) {
        const preferred = Math.max(0, Math.min(capacity - 1, Math.floor((port.y - slotY(shiftedCenterY, height, capacity, 0)) / FREE_PORT_VERTICAL_PITCH + 0.5 - EPS)));
        const row = closestAvailable(Array.from({ length: capacity }, (_, index) => index).filter(index => !occupied[side].has(index)), preferred, after);
        if (row === undefined) break;
        occupied[side].add(row); rows[port.id] = { side, row, y: slotY(shiftedCenterY, height, capacity, row) }; after = row + 1;
      }
      if (receivers.some(port => !rows[port.id])) break;
    }
    if (sidePorts.east.filter(port => port.kind !== "output").some(port => !rows[port.id]) || sidePorts.west.filter(port => port.kind !== "output").some(port => !rows[port.id])) {
      height = Math.max(height + FREE_PORT_VERTICAL_PITCH, FREE_PORT_NODE_BASE_HEIGHT + capacity * FREE_PORT_VERTICAL_PITCH);
      continue;
    }

    let after = 0;
    for (const port of outputPorts) {
      const side = port.side;
      const preferred = Math.max(0, Math.min(capacity - 1, Math.floor((port.y - slotY(shiftedCenterY, height, capacity, 0)) / FREE_PORT_VERTICAL_PITCH + 0.5 - EPS)));
      const hasReceiversOnSide = sidePorts[side].some(item => item.kind !== "output");
      const available = Array.from({ length: capacity }, (_, index) => index).filter(index => !outputTaken.has(index) && !occupied[side].has(index)
        // A route can leave the receiver row vertically at the side escape
        // channel. Keep one empty slot between a same-side receiving row and
        // sending row so those short endpoint stubs retain full line spacing.
        && (!hasReceiversOnSide || [...occupied[side]].every(receiverRow => Math.abs(index - receiverRow) >= 2)));
      const row = closestAvailable(available, preferred, after);
      if (row === undefined) break;
      outputTaken.add(row); occupied[side].add(row); rows[port.id] = { side, row, y: slotY(shiftedCenterY, height, capacity, row) }; after = row + 1;
    }
    if (outputPorts.some(port => !rows[port.id])) {
      height = Math.max(height + FREE_PORT_VERTICAL_PITCH, FREE_PORT_NODE_BASE_HEIGHT + capacity * FREE_PORT_VERTICAL_PITCH);
      continue;
    }
    allocated = rows;
  }
  if (!allocated) return null;

  const portPositions: Record<string, PortPoint> = {};
  for (const [portId, row] of Object.entries(allocated)) {
    const nodeSide = row.side;
    portPositions[portId] = { x: nodeSide === "east" ? box.x + box.width : box.x, y: row.y };
  }
  const changedPortIds = Object.entries(portPositions).filter(([id, point]) => !samePoint(point, state.geometry.ports[id])).map(([id]) => id);
  const nextHeight = Math.max(height, box.height);
  if (!changedPortIds.length && nextHeight <= node.height + EPS) return null;
  const nodeSizes = nextHeight > node.height + EPS ? { [nodeId]: { height: nextHeight } } : {};
  const positions = nextHeight > box.height + EPS ? { [nodeId]: { x: center.x, y: center.y + (nextHeight - box.height) / 2 } } : {};
  return {
    mode: "c-port-slots",
    nodeId,
    reason: `Allocate ${ports.length} East/West Ports to distinct per-side slots, keep receiver rows first, move output anchors and labels as needed${nodeSizes[nodeId] ? `, and expand Node height to ${nextHeight}px` : ""}.`,
    portPositions,
    nodeSizes,
    positions,
    allocatedRows: allocated,
    changedPortIds,
  };
}

function rebindEndpoint(pointsIn: PortPoint[], point: PortPoint, side: FreePortSide, spacing: number, atStart: boolean): PortPoint[] | null {
  const points = [...pointsIn];
  if (points.length < 2) return null;
  const nextEscape = escape(point, side, spacing);
  if (atStart) {
    const interior = points[2] ?? points[1];
    const bridge = side === "east" || side === "west" ? { x: nextEscape.x, y: interior.y } : { x: interior.x, y: nextEscape.y };
    return dedupePoints([point, nextEscape, bridge, ...points.slice(2)]);
  }
  const interior = points.at(-3) ?? points.at(-2)!;
  const bridge = side === "east" || side === "west" ? { x: nextEscape.x, y: interior.y } : { x: interior.x, y: nextEscape.y };
  return dedupePoints([...points.slice(0, -2), bridge, nextEscape, point]);
}

function rebindRoutes(graph: FreePortRoutedGraph, base: CandidateGeometry, geometry: CandidateGeometry["geometry"], spacing: number): PortRoute[] | null {
  const result: PortRoute[] = [];
  for (const route of base.routes) {
    const edge = graph.edges.find(item => item.id === route.id);
    if (!edge) return null;
    const sections = sectionList(route).map(section => ({ ...section, points: section.points.map(point => ({ ...point })) }));
    const trunk = sections.find(section => section.role === "trunk");
    if (!trunk) return null;
    const sourcePoint = geometry.ports[edge.sourcePortId], sourceSide = geometry.sides[edge.sourcePortId];
    if (!sourcePoint || !sourceSide) return null;
    const sourcePoints = rebindEndpoint(trunk.points, sourcePoint, sourceSide, spacing, true);
    if (!sourcePoints) return null;
    trunk.points = sourcePoints;
    for (const targetPortId of freePortEdgeTargets(edge)) {
      const section = sections.find(item => item.role === "branch" && item.targetPortId === targetPortId)
        ?? (freePortEdgeTargets(edge).length === 1 ? trunk : undefined);
      const targetPoint = geometry.ports[targetPortId], targetSide = geometry.sides[targetPortId];
      if (!section || !targetPoint || !targetSide) return null;
      const targetPoints = rebindEndpoint(section.points, targetPoint, targetSide, spacing, false);
      if (!targetPoints) return null;
      section.points = targetPoints;
    }
    const firstBranch = sections.find(section => section.role === "branch");
    result.push({
      ...route,
      points: firstBranch ? [...trunk.points, ...firstBranch.points.slice(1)] : [...trunk.points],
      ...(route.sections ? { sections } : {}),
    });
  }
  return result;
}

/** Rebuild node bounds, anchors, label checks and routes. This C-only mode is not a B-loss comparator. */
export function evaluateCSlotProposal(graph: FreePortRoutedGraph, base: CandidateGeometry, proposal: CSlotProposal, spacing = DEFAULT_FREE_PORT_SPACING): CSlotEvaluation {
  if (proposal.mode !== "c-port-slots") return { mode: "c-port-slots", accepted: false, reason: "unsupported proposal mode", candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
  const positions = proposal.positions ? { ...base.positions, ...proposal.positions } : base.positions;
  const effectiveGraph: FreePortRoutedGraph = {
    ...graph,
    nodes: graph.nodes.map(node => ({ ...node, ...(proposal.nodeSizes[node.id] ?? {}) })),
  };
  const index = indexGraph(effectiveGraph, spacing);
  const geometry = geometryFor(effectiveGraph, index, positions, base.portOrders, base.sides, proposal.portPositions);
  const nodeByPort = index.nodeByPort;
  for (const portId of proposal.changedPortIds) {
    const owner = nodeByPort.get(portId), point = geometry.ports[portId], side = geometry.sides[portId], bounds = owner && geometry.bounds[owner.id];
    if (!owner || !point || !side || !bounds) return { mode: proposal.mode, accepted: false, reason: `missing owner geometry for ${portId}`, candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
    const onSide = side === "east" ? close(point.x, bounds.x + bounds.width)
      : side === "west" ? close(point.x, bounds.x)
        : side === "north" ? close(point.y, bounds.y) : close(point.y, bounds.y + bounds.height);
    if (!onSide) return { mode: proposal.mode, accepted: false, reason: `Port ${portId} is not on its selected Node side`, candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
  }
  for (const node of effectiveGraph.nodes) for (const side of ["east", "west"] as const) {
    const sameSide = node.groups.flatMap(group => group.portIds).filter(portId => geometry.sides[portId] === side).map(portId => geometry.ports[portId]).filter((point): point is PortPoint => Boolean(point));
    for (let a = 0; a < sameSide.length; a++) for (let b = a + 1; b < sameSide.length; b++) {
      if (Math.abs(sameSide[a].y - sameSide[b].y) < spacing - EPS) return { mode: proposal.mode, accepted: false, reason: `same-side Port slots are closer than ${spacing}px on ${node.id}`, candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
    }
  }
  const groupBounds = containerGroupBounds(effectiveGraph, geometry.bounds, spacing);
  const routes = rebindRoutes(effectiveGraph, base, geometry, spacing);
  if (!routes) return { mode: proposal.mode, accepted: false, reason: "could not reconnect every route endpoint", candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
  const rawCandidate = evaluateRoutes(effectiveGraph, positions, spacing, base.portOrders, base.sides, geometry, groupBounds, routes);
  const rawHard = layoutSatisfiesHardGeometry(effectiveGraph, positions, rawCandidate.routes, spacing, geometry.bounds, base.portOrders, geometry.sides);
  const routeEndpointsClean = customEndpointsMatch(effectiveGraph, rawCandidate.routes, geometry);
  const portLabelsClean = customOutputLabelsClean(effectiveGraph, geometry);
  const hard = {
    ...rawHard,
    ok: rawHard.pairwiseClear && rawHard.laneClean && portLabelsClean && rawHard.outputSidesClean && rawHard.orthogonal && routeEndpointsClean && rawHard.groupBoundaryClean && rawCandidate.nodesOutsideGroups,
    portLabelsClean,
    routeEndpointsClean,
    routeEndpointViolations: routeEndpointsClean ? [] : rawHard.routeEndpointViolations,
  };
  const candidate: CandidateGeometry = { ...rawCandidate, hard };
  if (!hard.ok || !candidate.routesClearOfNodes || !candidate.nodesOutsideGroups) return {
    mode: proposal.mode, accepted: false,
    reason: `C slot full-geometry rejection: pairwise=${hard.pairwiseClear}, lanes=${hard.laneClean}, labels=${hard.portLabelsClean}, endpoints=${hard.routeEndpointsClean}(${hard.routeEndpointViolations.join(",")}), groups=${hard.groupBoundaryClean}, nodeRoutes=${candidate.routesClearOfNodes}, outsideGroups=${candidate.nodesOutsideGroups}`,
    candidate: null, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows,
  };
  return { mode: proposal.mode, accepted: true, reason: "C slot allocation passed side, spacing, label, complete-route and group-boundary checks", candidate, changedPortIds: proposal.changedPortIds, allocatedRows: proposal.allocatedRows };
}

export function generateCSlotProposals(graph: FreePortRoutedGraph, state: CandidateGeometry, spacing = DEFAULT_FREE_PORT_SPACING): CSlotProposal[] {
  return graph.nodes.flatMap(node => {
    const proposal = createCSlotProposal(graph, state, node.id, spacing);
    return proposal ? [proposal] : [];
  });
}
