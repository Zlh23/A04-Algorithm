import assert from "node:assert/strict";
import test from "node:test";
import { FREE_PORT_LAYOUT_ENGINE_VERSION, freePortLayoutCacheKey } from "../src/Algorithms/graph/freePortLayoutCacheIdentity.ts";
import { DEFAULT_FREE_PORT_TARGET_BOUNDS, FREE_PORT_LAYOUT_ALGORITHM, freePortLayoutSnapshotKey } from "../src/Algorithms/graph/freePortLayout.ts";

test("FreePort cache identity is public and uses the backend engine namespace", () => {
  const graph = {
    nodes: [{ id: "node-a", label: "Node A", width: 120, height: 64, groups: [] }],
    edges: [],
  };
  assert.equal(FREE_PORT_LAYOUT_ENGINE_VERSION, "algorithm-b-node-typescript-v40");
  assert.equal(FREE_PORT_LAYOUT_ALGORITHM, "a04-algorithm-b-gpu-v22");
  assert.deepEqual(DEFAULT_FREE_PORT_TARGET_BOUNDS, { width: 700, height: 700 });
  assert.ok(freePortLayoutSnapshotKey(graph).startsWith(`${FREE_PORT_LAYOUT_ALGORITHM}:`), "even an edge-free graph uses the v22 geometry identity");
  assert.notEqual(freePortLayoutSnapshotKey(graph), freePortLayoutSnapshotKey(graph, undefined, { width: 500, height: 250 }));
  assert.notEqual(freePortLayoutSnapshotKey(graph, undefined, { width: 500, height: 250 }), freePortLayoutSnapshotKey(graph, undefined, { width: 500, height: 251 }));
  assert.equal(freePortLayoutCacheKey(graph), `${FREE_PORT_LAYOUT_ENGINE_VERSION}:${freePortLayoutSnapshotKey(graph)}`);
  assert.equal(freePortLayoutCacheKey(graph), freePortLayoutCacheKey(graph));
});

test("targetBounds rejects non-positive or non-finite values", () => {
  const graph = { nodes: [], edges: [] };
  assert.throws(() => freePortLayoutSnapshotKey(graph, undefined, { width: 0, height: 700 }), /finite positive/);
  assert.throws(() => freePortLayoutSnapshotKey(graph, undefined, { width: 700, height: Infinity }), /finite positive/);
});
