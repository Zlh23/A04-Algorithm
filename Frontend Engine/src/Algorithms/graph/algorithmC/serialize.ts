import type { CandidateGeometry } from "../algorithmGpu/gpuFinalRouter.ts";
import type { FreePortLayout, FreePortLayoutResult } from "../freePortCore/freePortTypes.ts";
import type { PortPoint } from "../freePortCore/routeGeometry.ts";

const round = (value: number) => Math.round(value * 1000) / 1000;
const roundedBounds = (bounds: CandidateGeometry["geometry"]["bounds"]) => Object.fromEntries(
  Object.entries(bounds).map(([id, box]) => [id, { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) }]),
);
const roundedPoints = (points: PortPoint[]) => points.map(point => ({ x: round(point.x), y: round(point.y) }));

/** Serialize the exact validated C candidate into the existing FreePort layout contract. */
export function serializeCCandidate(candidate: CandidateGeometry, spacing: number): FreePortLayout {
  const bounds = roundedBounds(candidate.geometry.bounds);
  const containerGroupBounds = roundedBounds(candidate.groupBounds);
  const routes = candidate.routes.map(route => ({
    id: route.id,
    points: roundedPoints(route.points),
    sections: route.sections?.map(section => ({ ...section, points: roundedPoints(section.points) })),
    junctions: route.junctions?.map(point => ({ ...point })),
  }));
  const points = [
    ...Object.values(bounds).flatMap(box => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }]),
    ...Object.values(containerGroupBounds).flatMap(box => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }]),
    ...routes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points),
  ];
  const left = Math.min(...points.map(point => point.x)) - spacing;
  const top = Math.min(...points.map(point => point.y)) - spacing;
  const right = Math.max(...points.map(point => point.x)) + spacing;
  const bottom = Math.max(...points.map(point => point.y)) + spacing;
  const target = candidate.targetBounds;
  const width = right - left, height = bottom - top;
  const area = width * height;
  const shapeCost = Math.max(1, width / target.width, height / target.height) - 1 + 0.8 * area / (target.width * target.height) + 0.08 * height / target.height;
  return {
    positions: candidate.positions,
    portOrders: candidate.portOrders,
    bounds,
    containerGroupBounds,
    graphBounds: { x: round(left), y: round(top), width: round(width), height: round(height) },
    ports: Object.fromEntries(Object.entries(candidate.geometry.ports).map(([id, point]) => [id, { x: round(point.x), y: round(point.y) }])),
    portSides: candidate.geometry.sides,
    routes,
    crossings: candidate.crossings,
    improvingNodeSwaps: 0,
    improvingPortReorders: 0,
    quality: {
      crossings: candidate.crossings,
      laneViolations: candidate.hard.laneClean ? 0 : 1,
      bends: candidate.bends,
      nodeOverlaps: candidate.nodeOverlaps,
      totalLength: Math.round(candidate.length),
      routeCost: Math.round(candidate.length + candidate.bends * 52),
      shapeCost: round(shapeCost),
      aspectRatioError: round(Math.abs(width / Math.max(1, height) - target.width / target.height)),
      sideConflictPenalty: 0,
      directionPreferencePenalty: candidate.directionPreferencePenalty,
      spacingPreference: 0,
      compactGapPenalty: 0,
      targetBounds: target,
      flowDirection: candidate.flowDirection,
    },
    geometryChecks: {
      ok: candidate.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups,
      pairwiseClear: candidate.hard.pairwiseClear,
      laneClean: candidate.hard.laneClean,
      portLabelsClean: candidate.hard.portLabelsClean,
      portLabelCollisions: candidate.hard.portLabelCollisions,
      outputSidesClean: candidate.hard.outputSidesClean,
      orthogonal: candidate.hard.orthogonal,
      routeEndpointsClean: candidate.hard.routeEndpointsClean,
      groupBoundaryClean: candidate.hard.groupBoundaryClean,
      groupBoundaryViolations: candidate.hard.groupBoundaryViolations,
      routesClearOfNodes: candidate.routesClearOfNodes,
      nodesOutsideGroups: candidate.nodesOutsideGroups,
    },
    geometryFailureIds: {
      lane: candidate.laneViolationRoutes,
      orthogonal: candidate.nonOrthogonalRoutes,
      node: candidate.nodeViolationRoutes,
      endpoint: candidate.hard.routeEndpointViolations,
    },
    totalLength: Math.round(candidate.length),
  };
}

export function serializeCRun(initial: CandidateGeometry, best: CandidateGeometry, spacing: number): FreePortLayoutResult {
  return { initial: serializeCCandidate(initial, spacing), optimized: serializeCCandidate(best, spacing) };
}

