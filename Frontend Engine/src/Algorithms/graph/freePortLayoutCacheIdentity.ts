import { DEFAULT_FREE_PORT_TARGET_BOUNDS, freePortLayoutSnapshotKey } from "./freePortLayout.ts";
import type { FreePortGraph, FreePortTargetBounds } from "./freePortCore/freePortTypes.ts";

/** Version of the Node.js Algorithm B implementation used for persisted snapshots. */
export const FREE_PORT_LAYOUT_ENGINE_VERSION = "algorithm-b-node-typescript-v40";

/** Shared identity used by browser requests and backend persisted caches. */
export function freePortLayoutCacheKey(graph: FreePortGraph, spacing?: number, targetBounds: FreePortTargetBounds = DEFAULT_FREE_PORT_TARGET_BOUNDS): string {
  return `${FREE_PORT_LAYOUT_ENGINE_VERSION}:${freePortLayoutSnapshotKey(graph, spacing, targetBounds)}`;
}
