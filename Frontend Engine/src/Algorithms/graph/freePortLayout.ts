/** FreePort graph contract and versioned cache identity for Algorithm B. */
export * from "./freePortCore/freePortGraph.ts";
export * from "./freePortCore/freePortTypes.ts";
export { countOrthogonalRouteCrossings } from "./freePortCore/routeGeometry.ts";
export type { PortPoint, PortRoute, PortRouteSection } from "./freePortCore/routeGeometry.ts";

import {
  DEFAULT_FREE_PORT_SPACING,
  resolveFreePortGraph,
} from "./freePortCore/freePortGraph.ts";
import type { FreePortGraph, FreePortTargetBounds } from "./freePortCore/freePortTypes.ts";

export const FREE_PORT_LAYOUT_ALGORITHM = "a04-algorithm-b-gpu-v22" as const;
export const DEFAULT_FREE_PORT_TARGET_BOUNDS: FreePortTargetBounds = Object.freeze({ width: 700, height: 700 });
export const FREE_PORT_LAYOUT_TARGET_PRESETS = Object.freeze([
  { id: "square-700", label: "700 × 700", targetBounds: DEFAULT_FREE_PORT_TARGET_BOUNDS },
  { id: "landscape-500x250", label: "500 × 250", targetBounds: Object.freeze({ width: 500, height: 250 }) },
]);
export type FreePortLayoutSnapshot = {
  key: string;
  result: import("./freePortCore/freePortTypes.ts").FreePortLayoutResult;
};

function stableLayoutJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableLayoutJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableLayoutJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Cache identity changes whenever Algorithm B's fixed search contract changes. */
export function freePortLayoutSnapshotKey(graph: FreePortGraph, spacing = DEFAULT_FREE_PORT_SPACING, targetBounds: FreePortTargetBounds = DEFAULT_FREE_PORT_TARGET_BOUNDS): string {
  const routedGraph = resolveFreePortGraph(graph, spacing);
  if (!Number.isFinite(targetBounds.width) || targetBounds.width <= 0 || !Number.isFinite(targetBounds.height) || targetBounds.height <= 0) {
    throw new Error("Algorithm B targetBounds must contain finite positive width and height.");
  }
  // Output badge side placement and Node-title spacing affect every graph,
  // not only graphs with fan-out branches, so all keys share this version.
  const algorithm = FREE_PORT_LAYOUT_ALGORITHM;
  const source = stableLayoutJson({ algorithm, graph: routedGraph, spacing, targetBounds, mainFlowPolicy: "auto-horizontal-vertical-soft-v2", axisSampling: "alternating-quarter-turn-plus-12-generation-sigma-restart", seed: 90210, population: 512, generations: 16384, finalists: 8 });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${algorithm}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
