import assert from "node:assert/strict";
import test from "node:test";
import { layoutFreePortGraphGpu } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { scoreFreePortCandidatesOnNode } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutNodeScorer.ts";

test("warm-start placements rebuild stale route trunks from the current source and target Ports", async () => {
  const graph = {
    nodes: [
      { id: "source", width: 100, height: 80, groups: [{ id: "source-ports", direction: "output", order: "fixed", portIds: ["out"], portLabels: { out: "发送" } }] },
      { id: "target", width: 100, height: 80, groups: [{ id: "target-ports", direction: "input", order: "fixed", portIds: ["in"] }] },
    ],
    edges: [{ id: "source-to-target", sourcePortId: "out", targetPortId: "in" }],
  };
  const options = { seed: 4, population: 8, generations: 1, finalists: 2, maxRuntimeMs: 5000, candidateScorer: scoreFreePortCandidatesOnNode };
  const first = await layoutFreePortGraphGpu(graph, options);
  assert.ok(first.hardValid);
  const stale = structuredClone(first.result.optimized);
  const cachedRoute = stale.routes[0];
  cachedRoute.points[0] = { x: cachedRoute.points[0].x - 11, y: cachedRoute.points[0].y + 12 };
  if (cachedRoute.sections) cachedRoute.sections.find(section => section.role === "trunk").points[0] = cachedRoute.points[0];

  const warmed = await layoutFreePortGraphGpu(graph, { ...options, initialLayout: stale });
  const layout = warmed.result.optimized;
  const route = layout.routes.find(item => item.id === "source-to-target");
  assert.ok(warmed.hardValid);
  assert.deepEqual(route.points[0], layout.ports.out, "the route tree begins at the current output Port anchor");
  assert.deepEqual(route.points.at(-1), layout.ports.in, "the route ends at the current target Port anchor");
  assert.equal(layout.geometryChecks.routeEndpointsClean, true);
  assert.equal(layout.geometryFailureIds.endpoint.length, 0);
});
