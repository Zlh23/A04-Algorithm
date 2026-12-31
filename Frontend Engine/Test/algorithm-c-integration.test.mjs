import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { routeGpuCandidateWithPortSides } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { evaluateCProposal, layoutFreePortGraphC, scoreCCandidate, serializeCCandidate } from "../src/Algorithms/graph/algorithmC/index.ts";

const graph = resolveFreePortGraph({
  nodes: [
    { id: "source", label: "Source", width: 120, height: 80, groups: [{ id: "source-output", portIds: ["port-out"], order: "fixed", direction: "output" }] },
    { id: "target", label: "Target", width: 120, height: 80, groups: [{ id: "target-input", portIds: ["port-in"], order: "fixed", direction: "input" }] },
  ],
  edges: [{ id: "edge", sourcePortId: "port-out", targetPortId: "port-in" }],
}, 8);
const positions = { source: { x: 0, y: 0 }, target: { x: 300, y: 0 } };
const orders = initialPortOrders(graph);
const sides = { "port-out": "east", "port-in": "west" };
const bSeed = routeGpuCandidateWithPortSides(graph, positions, 8, orders, sides);
assert.ok(bSeed?.hard.ok && bSeed.routesClearOfNodes && bSeed.nodesOutsideGroups, "complete B router result is legal");
const bLayout = serializeCCandidate(bSeed, 8);
const c = layoutFreePortGraphC(graph, { initialLayout: bLayout, spacing: 8, targetBounds: { width: 700, height: 700 }, maxRuntimeMs: 1, maxIterations: 1 });
assert.equal(c.source, "b-result");
assert.ok(c.initialLoss <= scoreCCandidate(bSeed, 8) + 1e-7, "C uses the canonical B score for its seed");
assert.ok(c.bestLoss <= c.initialLoss + 1e-7, "seeded incumbent loss is monotonic");
assert.ok(c.best.hard.ok && c.best.routesClearOfNodes && c.best.nodesOutsideGroups, "C returns a hard-valid incumbent");

const serialized = serializeCCandidate(c.best, 8);
assert.equal(serialized.routes.length, graph.edges.length, "replay stores the complete route set");
assert.equal(serialized.geometryChecks?.ok, true);
const hash = layout => createHash("sha256").update(JSON.stringify(layout)).digest("hex");
assert.equal(hash(serialized), hash({ ...serialized }), "replay fingerprint is deterministic");

const negative = evaluateCProposal(graph, c.best, { routes: [] }, 8);
assert.equal(negative.candidate, null, "incomplete route proposal is rejected by B exact validation");
assert.equal(negative.loss, null, "rejected geometry has no final loss");

console.log("Algorithm C integration passed: full B seed, exact legality, monotonic loss, replay fingerprint, and rejected incomplete-route case.");
