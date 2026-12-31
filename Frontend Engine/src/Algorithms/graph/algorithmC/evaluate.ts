import {
  containerGroupBounds,
  geometryFor,
  indexGraph,
} from "../freePortCore/freePortGeometry.ts";
import { DEFAULT_FREE_PORT_SPACING, resolveFreePortGraph } from "../freePortCore/freePortGraph.ts";
import { compactnessCost } from "../algorithmGpu/freePortLayoutGpu.ts";
import {
  evaluateRoutes,
  routeGpuCandidate,
  type CandidateGeometry,
  type GpuRouteDiagnostics,
} from "../algorithmGpu/gpuFinalRouter.ts";
import type { FreePortLayout, FreePortRoutedGraph } from "../freePortCore/freePortTypes.ts";
import type { CProposal } from "./types.ts";

export type CEvaluation = { candidate: CandidateGeometry | null; loss: number | null; reason: string };

export function cCandidateIsHardValid(candidate: CandidateGeometry | null): candidate is CandidateGeometry {
  return Boolean(candidate && candidate.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups);
}

function routeSetComplete(graph: FreePortRoutedGraph, routes: CandidateGeometry["routes"]): boolean {
  const expected = new Set(graph.edges.map(edge => edge.id));
  return routes.length === expected.size && routes.every(route => expected.delete(route.id)) && expected.size === 0;
}

/** Reproduces Algorithm B's final feasible-layout objective using its exact candidate metrics. */
export function scoreCCandidate(candidate: CandidateGeometry, spacing = DEFAULT_FREE_PORT_SPACING): number {
  if (!cCandidateIsHardValid(candidate)) return Number.POSITIVE_INFINITY;
  const points = [
    ...Object.values(candidate.geometry.bounds).flatMap(box => [
      { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height },
    ]),
    ...Object.values(candidate.groupBounds).flatMap(box => [
      { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height },
    ]),
    ...candidate.routes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points),
  ];
  const width = Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x)) + 2 * spacing;
  const height = Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y)) + 2 * spacing;
  const target = candidate.targetBounds;
  const shapeCost = compactnessCost(width, height, width * height, target);
  return candidate.crossings * 1_000_000
    + candidate.directionPreferencePenalty * 1200
    + shapeCost
    + (candidate.length + candidate.bends * 52) / 100_000;
}

export function exactCandidateFromLayout(graph: FreePortRoutedGraph, layout: FreePortLayout, spacing = DEFAULT_FREE_PORT_SPACING): CEvaluation {
  if (!layout.geometryChecks?.ok || !layout.geometryChecks.pairwiseClear || !layout.geometryChecks.laneClean
      || !layout.geometryChecks.portLabelsClean || !layout.geometryChecks.orthogonal
      || layout.geometryChecks.groupBoundaryClean === false || layout.geometryChecks.routesClearOfNodes === false
      || layout.geometryChecks.nodesOutsideGroups === false) {
    return { candidate: null, loss: null, reason: "B seed lacks complete hard-validity evidence" };
  }
  const resolved = resolveFreePortGraph({ nodes: graph.nodes, edges: graph.edges, containerGroups: graph.containerGroups }, spacing);
  if (!routeSetComplete(resolved, layout.routes)
      || Object.keys(layout.positions).length !== resolved.nodes.length
      || resolved.nodes.some(node => !layout.positions[node.id])) {
    return { candidate: null, loss: null, reason: "B seed is missing Nodes or complete routes" };
  }
  const index = indexGraph(resolved, spacing);
  const geometry = geometryFor(resolved, index, layout.positions, layout.portOrders, layout.portSides);
  const groupBounds = containerGroupBounds(resolved, geometry.bounds, spacing);
  const candidate = evaluateRoutes(resolved, layout.positions, spacing, layout.portOrders, layout.portSides, geometry, groupBounds, layout.routes);
  if (!cCandidateIsHardValid(candidate) || !routeSetComplete(resolved, candidate.routes)) {
    const hard = candidate.hard;
    return { candidate: null, loss: null, reason: `B seed failed exact C baseline validation: pairwise=${hard.pairwiseClear}, lanes=${hard.laneClean}, labels=${hard.portLabelsClean}, orthogonal=${hard.orthogonal}, endpoints=${hard.routeEndpointsClean}, groups=${hard.groupBoundaryClean}, nodeRoutes=${candidate.routesClearOfNodes}, outsideGroups=${candidate.nodesOutsideGroups}` };
  }
  return { candidate, loss: scoreCCandidate(candidate, spacing), reason: "complete B layout revalidated with B exact geometry" };
}

export function evaluateCProposal(graph: FreePortRoutedGraph, base: Pick<CandidateGeometry, "positions" | "portOrders" | "sides">, proposal: CProposal, spacing = DEFAULT_FREE_PORT_SPACING): CEvaluation {
  const positions = proposal.positions ? { ...base.positions, ...proposal.positions } : base.positions;
  const portOrders = proposal.portOrders ? { ...base.portOrders, ...proposal.portOrders } : base.portOrders;
  const sides = proposal.sides ? { ...base.sides, ...proposal.sides } : base.sides;
  const resolved = resolveFreePortGraph({ nodes: graph.nodes, edges: graph.edges, containerGroups: graph.containerGroups }, spacing);
  resolved.targetBounds = graph.targetBounds;
  if (resolved.nodes.some(node => !positions[node.id])) return { candidate: null, loss: null, reason: "proposal is missing a Node position" };
  const index = indexGraph(resolved, spacing);
  const geometry = geometryFor(resolved, index, positions, portOrders, sides);
  const groupBounds = containerGroupBounds(resolved, geometry.bounds, spacing);
  let candidate: CandidateGeometry | null;
  if (proposal.routes) {
    if (!routeSetComplete(resolved, proposal.routes)) return { candidate: null, loss: null, reason: "route proposal is incomplete or has duplicate IDs" };
    candidate = evaluateRoutes(resolved, positions, spacing, portOrders, sides, geometry, groupBounds, proposal.routes);
  } else {
    const diagnostics: GpuRouteDiagnostics = { rejections: {}, examples: {} };
    candidate = routeGpuCandidate(resolved, positions, spacing, portOrders, diagnostics, sides);
    if (!candidate) {
      const top = Object.entries(diagnostics.rejections).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, count]) => `${reason} (${count})`);
      return { candidate: null, loss: null, reason: top.length ? `B exact router found no valid route: ${top.join(", ")}` : "B exact router found no route" };
    }
  }
  if (!cCandidateIsHardValid(candidate) || !routeSetComplete(resolved, candidate.routes)) {
    if (candidate) {
      const hard = candidate.hard;
      return { candidate: null, loss: null, reason: `B exact geometry rejected proposal: pairwise=${hard.pairwiseClear}, lanes=${hard.laneClean}, labels=${hard.portLabelsClean}, orthogonal=${hard.orthogonal}, endpoints=${hard.routeEndpointsClean}, groups=${hard.groupBoundaryClean}, nodeRoutes=${candidate.routesClearOfNodes}, outsideGroups=${candidate.nodesOutsideGroups}` };
    }
    return { candidate: null, loss: null, reason: "B exact geometry or orthogonal route validation rejected proposal" };
  }
  return { candidate, loss: scoreCCandidate(candidate, spacing), reason: "B exact geometry and canonical final objective" };
}

