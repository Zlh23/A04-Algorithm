import { freePortEdgeTargets } from "../../freePortCore/freePortGraph.ts";
import { isFreePortNodeEdgeAnchorGroup } from "../../freePortCore/freePortGraph.ts";
import { nodePortOrderKey } from "../../freePortCore/freePortGeometry.ts";
import type { PortPoint, PortRoute, PortRouteSection } from "../../freePortCore/routeGeometry.ts";
import type { FreePortRoutedGraph, FreePortSide } from "../../freePortCore/freePortTypes.ts";
import type { CandidateGeometry } from "../../algorithmGpu/gpuFinalRouter.ts";
import type { CContext, COperation, CProposal } from "../types.ts";

const EPS = 0.01;
const close = (a: number, b: number) => Math.abs(a - b) < EPS;
const same = (a: PortPoint, b: PortPoint) => close(a.x, b.x) && close(a.y, b.y);
const dist = (a: PortPoint, b: PortPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const center = (state: CandidateGeometry, id: string): PortPoint => {
  const box = state.geometry.bounds[id];
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const med = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};
const simplifyPoints = (points: PortPoint[]) => {
  const out: PortPoint[] = [];
  for (const point of points) {
    if (out.length && same(out.at(-1)!, point)) continue;
    while (out.length >= 2) {
      const a = out.at(-2)!, b = out.at(-1)!;
      if ((close(a.x, b.x) && close(b.x, point.x)) || (close(a.y, b.y) && close(b.y, point.y))) out.pop();
      else break;
    }
    out.push({ ...point });
  }
  return out;
};
const routeSections = (route: PortRoute): PortRouteSection[] => route.sections ?? [{ id: route.id, role: "trunk", points: route.points }];
const copyRoute = (route: PortRoute, sections: PortRouteSection[]): PortRoute => ({
  ...route,
  points: (() => {
    const trunk = sections.find(section => section.role === "trunk")?.points ?? sections[0]?.points ?? [];
    const firstBranch = sections.find(section => section.role === "branch");
    return firstBranch ? [...trunk, ...firstBranch.points.slice(1)] : [...trunk];
  })(),
  ...(route.sections ? { sections } : {}),
});
const linkedNodeIds = (graph: FreePortRoutedGraph, nodeId: string) => {
  const owners = new Map<string, string>();
  for (const node of graph.nodes) for (const group of node.groups) for (const port of group.portIds) owners.set(port, node.id);
  const peers: Array<{ edgeId: string; nodeId: string; ownPort: string; peerPort: string }> = [];
  for (const edge of graph.edges) {
    const targets = freePortEdgeTargets(edge);
    const sourceNode = owners.get(edge.sourcePortId);
    for (const targetPort of targets) {
      const targetNode = owners.get(targetPort);
      if (sourceNode === nodeId && targetNode) peers.push({ edgeId: edge.id, nodeId: targetNode, ownPort: edge.sourcePortId, peerPort: targetPort });
      if (targetNode === nodeId && sourceNode) peers.push({ edgeId: edge.id, nodeId: sourceNode, ownPort: targetPort, peerPort: edge.sourcePortId });
    }
  }
  return peers;
};
const proposalOperation = (id: string, reason: string, apply: COperation["apply"]): COperation => ({ id, reason, apply });

function routeCrossings(a: PortRoute, b: PortRoute): Array<{ a: PortPoint; b: PortPoint; c: PortPoint; d: PortPoint }> {
  const hits: Array<{ a: PortPoint; b: PortPoint; c: PortPoint; d: PortPoint }> = [];
  for (const as of routeSections(a)) for (let ai = 1; ai < as.points.length; ai++) {
    const p = as.points[ai - 1], q = as.points[ai];
    for (const bs of routeSections(b)) for (let bi = 1; bi < bs.points.length; bi++) {
      const r = bs.points[bi - 1], s = bs.points[bi];
      const ah = close(p.y, q.y), bh = close(r.y, s.y);
      if (ah === bh) continue;
      const h1 = ah ? p : r, h2 = ah ? q : s, v1 = ah ? r : p, v2 = ah ? s : q;
      const x = v1.x, y = h1.y;
      if (x > Math.min(h1.x, h2.x) + EPS && x < Math.max(h1.x, h2.x) - EPS && y > Math.min(v1.y, v2.y) + EPS && y < Math.max(v1.y, v2.y) - EPS) hits.push({ a: p, b: q, c: r, d: s });
    }
  }
  return hits;
}

function detourOneCrossing(route: PortRoute, other: PortRoute, spacing: number): PortRoute | null {
  const sections = routeSections(route).map(section => ({ ...section, points: section.points.map(point => ({ ...point })) }));
  const obstacles = routeSections(other);
  for (const section of sections) for (let i = 1; i < section.points.length; i++) {
    const p = section.points[i - 1], q = section.points[i];
    const horizontal = close(p.y, q.y);
    for (const blocked of obstacles) for (let j = 1; j < blocked.points.length; j++) {
      const a = blocked.points[j - 1], b = blocked.points[j];
      if (horizontal === close(a.y, b.y)) continue;
      const xCross = horizontal ? a.x : p.x;
      const yCross = horizontal ? p.y : a.y;
      const along = horizontal
        ? xCross > Math.min(p.x, q.x) + EPS && xCross < Math.max(p.x, q.x) - EPS
        : yCross > Math.min(p.y, q.y) + EPS && yCross < Math.max(p.y, q.y) - EPS;
      const otherAlong = horizontal
        ? yCross > Math.min(a.y, b.y) + EPS && yCross < Math.max(a.y, b.y) - EPS
        : xCross > Math.min(a.x, b.x) + EPS && xCross < Math.max(a.x, b.x) - EPS;
      if (!along || !otherAlong) continue;
      const detour = horizontal
        ? (yCross <= (a.y + b.y) / 2 ? Math.min(a.y, b.y) - spacing : Math.max(a.y, b.y) + spacing)
        : (xCross <= (a.x + b.x) / 2 ? Math.min(a.x, b.x) - spacing : Math.max(a.x, b.x) + spacing);
      const x1 = horizontal ? Math.max(Math.min(p.x, q.x), xCross - spacing) : detour;
      const x2 = horizontal ? Math.min(Math.max(p.x, q.x), xCross + spacing) : detour;
      const y1 = horizontal ? detour : Math.max(Math.min(p.y, q.y), yCross - spacing);
      const y2 = horizontal ? detour : Math.min(Math.max(p.y, q.y), yCross + spacing);
      const replacement: PortPoint[] = horizontal
        ? [{ x: x1, y: p.y }, { x: x1, y: detour }, { x: x2, y: detour }, { x: x2, y: p.y }]
        : [{ x: p.x, y: y1 }, { x: detour, y: y1 }, { x: detour, y: y2 }, { x: p.x, y: y2 }];
      if (dist(replacement[0], p) < EPS || dist(replacement.at(-1)!, q) < EPS) continue;
      section.points.splice(i, 1, ...replacement);
      section.points = simplifyPoints(section.points);
      return copyRoute(route, sections);
    }
  }
  return null;
}

/** Return local proposals. The C core rebuilds and hard-validates every full candidate. */
export function generateCOperations(graph: FreePortRoutedGraph, state: CandidateGeometry, context: CContext): COperation[] {
  const operations: COperation[] = [];
  const add = (operation: COperation) => { operations.push(operation); };

  // Remove duplicate vertices and straight-through elbows from the complete route tree.
  if (state.routes.some(route => routeSections(route).some(section => simplifyPoints(section.points).length < section.points.length))) {
    add(proposalOperation("route-simplify-collinear", "Remove redundant vertices and collinear bends while preserving every terminal and tree branch.", current => {
      const routes = current.routes.map(route => {
        const sections = routeSections(route).map(section => ({ ...section, points: simplifyPoints(section.points) }));
        return copyRoute(route, sections);
      });
      return { routes };
    }));
  }

  // Vote among multiple neighbors for a shared horizontal or vertical channel.
  for (const node of graph.nodes) {
    const peers = linkedNodeIds(graph, node.id);
    if (peers.length < 2) continue;
    const at = center(state, node.id);
    const neighborPoints = peers.map(peer => center(state, peer.nodeId));
    const horizontalVotes = neighborPoints.filter(point => Math.abs(point.x - at.x) >= Math.abs(point.y - at.y)).length;
    const axis: "x" | "y" = horizontalVotes >= neighborPoints.length / 2 ? "y" : "x";
    const target = med(neighborPoints.map(point => point[axis]));
    const next = { ...at, [axis]: target };
    if (dist(at, next) < context.spacing * 0.2) continue;
    add(proposalOperation(`align-neighbors:${node.id}:${axis}`, `Align the node to the median ${axis === "y" ? "horizontal" : "vertical"} channel voted by ${peers.length} linked neighbors.`, current => ({ positions: { [node.id]: next } })));
    const vote = { x: med(neighborPoints.map(point => point.x)), y: med(neighborPoints.map(point => point.y)) };
    const common = { x: at.x + Math.max(-context.spacing, Math.min(context.spacing, (vote.x - at.x) * 0.35)), y: at.y + Math.max(-context.spacing, Math.min(context.spacing, (vote.y - at.y) * 0.35)) };
    if (dist(at, common) >= context.spacing * 0.2) {
      add(proposalOperation(`align-voted-displacement:${node.id}`, `Apply the common two-axis displacement voted by ${peers.length} linked neighbors, capped to one local spacing step.`, () => ({ positions: { [node.id]: common } })));
    }
  }

  // Pair the receiving side and sending side for each logical relation. B recomputes
  // anchors, labels and all affected routes as one complete candidate.
  for (const edge of graph.edges) {
    const sourceNode = graph.nodes.find(node => node.groups.some(group => group.portIds.includes(edge.sourcePortId)));
    if (!sourceNode) continue;
    const sides: Record<string, FreePortSide> = {};
    const sourceAt = center(state, sourceNode.id);
    for (const targetPort of freePortEdgeTargets(edge)) {
      const targetNode = graph.nodes.find(node => node.groups.some(group => group.portIds.includes(targetPort)));
      if (!targetNode) continue;
      const targetAt = center(state, targetNode.id), dx = targetAt.x - sourceAt.x, dy = targetAt.y - sourceAt.y;
      const output = sourceNode.groups.find(group => group.portIds.includes(edge.sourcePortId));
      const input = targetNode.groups.find(group => group.portIds.includes(targetPort));
      if (output) sides[edge.sourcePortId] = dx >= 0 ? "east" : "west";
      if (input) sides[targetPort] = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "west" : "east") : (dy >= 0 ? "north" : "south");
    }
    if (Object.keys(sides).some(portId => sides[portId] !== state.sides[portId])) {
      add(proposalOperation(`joint-edge-ports:${edge.id}`, "Place the sending and receiving ports together from their actual endpoint geometry; exact evaluation rechecks labels, anchors and routes.", () => ({ sides })));
    }
  }

  // A lone neighbor offers an unambiguous channel to snap to.
  for (const node of graph.nodes) {
    const peers = linkedNodeIds(graph, node.id);
    if (peers.length !== 1) continue;
    const at = center(state, node.id), peer = center(state, peers[0].nodeId);
    const axis: "x" | "y" = Math.abs(peer.x - at.x) >= Math.abs(peer.y - at.y) ? "y" : "x";
    const next = { ...at, [axis]: peer[axis] };
    if (dist(at, next) < context.spacing * 0.35) continue;
    add(proposalOperation(`snap-neighbor:${node.id}:${axis}`, `Snap a single-neighbor node onto its dominant orthogonal channel.`, () => ({ positions: { [node.id]: next } })));
  }

  // Side assignment is joint per node: receiving ports face their sources; outputs use their legal horizontal side.
  for (const node of graph.nodes) {
    const peers = linkedNodeIds(graph, node.id);
    if (!peers.length) continue;
    const sides: Record<string, FreePortSide> = {};
    const at = center(state, node.id);
    for (const peer of peers) {
      const toward = center(state, peer.nodeId);
      const dx = toward.x - at.x, dy = toward.y - at.y;
      const group = node.groups.find(item => item.portIds.includes(peer.ownPort));
      if (!group) continue;
      const side: FreePortSide = group.direction === "output"
        ? (dx >= 0 ? "east" : "west")
        : (Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "east" : "west") : (dy >= 0 ? "south" : "north"));
      sides[peer.ownPort] = side;
    }
    const receivingSides = new Set(peers.filter(peer => node.groups.find(group => group.portIds.includes(peer.ownPort))?.direction === "input").map(peer => sides[peer.ownPort]));
    // A receiving Port on a side already used by the Node's output row can share
    // the same vertical slot. Move those senders to the other legal horizontal side.
    for (const peer of peers) {
      const group = node.groups.find(item => item.portIds.includes(peer.ownPort));
      if (group?.direction === "output" && receivingSides.has(sides[peer.ownPort])) {
        sides[peer.ownPort] = sides[peer.ownPort] === "east" ? "west" : "east";
      }
    }
    if (Object.keys(sides).some(portId => sides[portId] !== state.sides[portId])) {
      add(proposalOperation(`joint-port-sides:${node.id}`, "Reassign connected input and output sides together from the actual neighbor directions.", () => ({ sides })));
    }
  }

  // Release a route's narrow obstacle channel by moving a non-endpoint Node away
  // from a nearby parallel run. The full router rebuild decides if this is useful.
  const ownerByPort = new Map<string, string>();
  for (const node of graph.nodes) for (const group of node.groups) for (const portId of group.portIds) ownerByPort.set(portId, node.id);
  for (const node of graph.nodes) {
    const box = state.geometry.bounds[node.id];
    for (const route of state.routes) {
      const edge = graph.edges.find(item => item.id === route.id);
      if (!edge || [edge.sourcePortId, ...freePortEdgeTargets(edge)].some(portId => ownerByPort.get(portId) === node.id)) continue;
      let shift: PortPoint | undefined;
      for (const section of routeSections(route)) for (let i = 1; i < section.points.length && !shift; i++) {
        const a = section.points[i - 1], b = section.points[i];
        if (close(a.y, b.y) && Math.max(Math.min(a.x, b.x), box.x) < Math.min(Math.max(a.x, b.x), box.x + box.width)) {
          const gapTop = box.y - a.y, gapBottom = a.y - (box.y + box.height);
          const gap = Math.min(gapTop > 0 ? gapTop : Infinity, gapBottom > 0 ? gapBottom : Infinity);
          if (gap < context.spacing * 1.6) shift = { x: center(state, node.id).x, y: center(state, node.id).y + (gapTop > 0 ? 1 : -1) * context.spacing };
        } else if (close(a.x, b.x) && Math.max(Math.min(a.y, b.y), box.y) < Math.min(Math.max(a.y, b.y), box.y + box.height)) {
          const gapLeft = box.x - a.x, gapRight = a.x - (box.x + box.width);
          const gap = Math.min(gapLeft > 0 ? gapLeft : Infinity, gapRight > 0 ? gapRight : Infinity);
          if (gap < context.spacing * 1.6) shift = { x: center(state, node.id).x + (gapLeft > 0 ? 1 : -1) * context.spacing, y: center(state, node.id).y };
        }
      }
      if (shift) add(proposalOperation(`release-obstacle-channel:${node.id}:${route.id}`, `Shift a non-endpoint obstacle away from a nearby shared route corridor; exact routing rechecks every affected relationship.`, () => ({ positions: { [node.id]: shift! } })));
    }
  }

  // Reorder variable ports by their connected peers along the selected side's travel axis.
  for (const node of graph.nodes) for (const group of node.groups) {
    if (group.order !== "variable" || group.portIds.length < 2 || isFreePortNodeEdgeAnchorGroup(group)) continue;
    const at = center(state, node.id);
    const portPeer = new Map(linkedNodeIds(graph, node.id).map(peer => [peer.ownPort, center(state, peer.nodeId)]));
    const side = group.portIds.map(port => state.sides[port]).find(Boolean) ?? "east";
    const axis = side === "east" || side === "west" ? "y" : "x";
    const ordered = [...group.portIds].sort((a, b) => (portPeer.get(a)?.[axis] ?? at[axis]) - (portPeer.get(b)?.[axis] ?? at[axis]));
    if (ordered.some((port, i) => port !== group.portIds[i])) {
      add(proposalOperation(`port-order:${group.id}`, "Order variable ports by the actual coordinates of their connected peers.", current => ({ portOrders: { ...current.portOrders, [group.id]: ordered, ...(node.groups.length > 1 && node.groups.every(item => item.order === "variable") ? { [nodePortOrderKey(node.id)]: node.groups.flatMap(item => item.id === group.id ? ordered : current.portOrders[item.id] ?? item.portIds) } : {}) } })));
    }
  }

  // Fixed-topology compression makes small coordinate moves toward an adjacent node.
  const seenPairs = new Set<string>();
  for (const node of graph.nodes) for (const peer of linkedNodeIds(graph, node.id)) {
    const key = [node.id, peer.nodeId].sort().join("|");
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    const a = center(state, node.id), b = center(state, peer.nodeId);
    const axis: "x" | "y" = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? "x" : "y";
    const direction = Math.sign(b[axis] - a[axis]);
    if (!direction) continue;
    const delta = Math.min(context.spacing * 0.4, Math.abs(b[axis] - a[axis]) * 0.18) * direction;
    const next = { ...a, [axis]: a[axis] + delta };
    add(proposalOperation(`compress-topology:${node.id}:${peer.nodeId}:${axis}`, "Move one endpoint a small step toward its linked neighbor without changing topology.", () => ({ positions: { [node.id]: next } })));
  }

  // Crossing-aware paired side changes. Full routes are recalculated by C after each proposal.
  for (let i = 0; i < state.routes.length; i++) for (let j = i + 1; j < state.routes.length; j++) {
    const first = state.routes[i], second = state.routes[j];
    if (!routeCrossings(first, second).length) continue;
    const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
    const crossingEdges = [edgeById.get(first.id), edgeById.get(second.id)].filter((edge): edge is NonNullable<typeof edge> => Boolean(edge));
    const overrides: Record<string, FreePortSide> = {};
    for (const edge of crossingEdges) {
      const sourceNode = graph.nodes.find(node => node.groups.some(group => group.portIds.includes(edge.sourcePortId)));
      if (!sourceNode) continue;
      const targets = freePortEdgeTargets(edge);
      for (const targetPort of targets) {
        const targetNode = graph.nodes.find(node => node.groups.some(group => group.portIds.includes(targetPort)));
        if (!targetNode) continue;
        const a = center(state, sourceNode.id), b = center(state, targetNode.id);
        const dx = b.x - a.x, dy = b.y - a.y;
        const out = sourceNode.groups.find(group => group.portIds.includes(edge.sourcePortId));
        const incoming = targetNode.groups.find(group => group.portIds.includes(targetPort));
        if (out) overrides[edge.sourcePortId] = dx >= 0 ? "east" : "west";
        if (incoming) overrides[targetPort] = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "west" : "east") : (dy >= 0 ? "north" : "south");
      }
    }
    if (Object.keys(overrides).some(portId => overrides[portId] !== state.sides[portId])) {
      add(proposalOperation(`crossing-redraw:${first.id}:${second.id}`, "Redraw both crossing relations from facing endpoint sides, then let exact routing select clean paths.", () => ({ sides: overrides })));
    }
    for (const [moving, obstacle] of [[first, second], [second, first]] as const) {
      const detoured = detourOneCrossing(moving, obstacle, context.spacing);
      if (detoured) add(proposalOperation(`crossing-detour:${moving.id}:${obstacle.id}`, "Move one crossing segment around the other route's occupied channel; retain all route terminals and validate the complete tree.", () => ({ routes: state.routes.map(route => route.id === moving.id ? detoured : route) })));
    }
  }

  return operations;
}

