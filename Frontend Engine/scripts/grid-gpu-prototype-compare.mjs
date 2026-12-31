import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { buildPrototypeInput } from "./grid-gpu-prototype-input.mjs";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { routeGpuCandidate } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backend = resolve(root, "Backend Engine/Node Backend");
const input = await buildPrototypeInput();
const centers = input.nodes.map(node => ({ x: input.grid.originX + node.cell[0] * input.grid.stepX, y: input.grid.originY + node.cell[1] * input.grid.stepY }));
const request = {
  nodeData: input.nodes.flatMap((node, i) => [centers[i].x, centers[i].y, node.width, node.height]),
  groupMembers: input.nodes.map(() => 0),
  edgePairs: input.edges.flatMap(edge => [edge.sourceNode, edge.targetNode]),
  nodeCount: input.nodes.length, seed: 90210, sigma: 32, spacing: 18, population: 64,
  center: { x: 0, y: 0 }, targetBounds: { width: 700, height: 700 },
};
const gpu = spawnSync(process.env.PYTHON || "python3", [resolve(backend, "grid_gpu_hybrid_measure.py")], { input: JSON.stringify(request), encoding: "utf8", maxBuffer: 1024 * 1024 });
if (gpu.status !== 0) throw new Error(gpu.stderr || gpu.stdout || `hybrid scorer exited ${gpu.status}`);
const hybrid = JSON.parse(gpu.stdout);
if (hybrid.error) throw new Error(hybrid.error);

const fixture = JSON.parse(await readFile(resolve(root, "Test/fixtures/019-project-graph-failure.json"), "utf8"));
const selected = new Set(input.nodes.map(node => node.id));
const graph = resolveFreePortGraph({ nodes: fixture.nodes.filter(node => selected.has(node.id)), edges: fixture.edges.filter(edge => selected.has(edge.sourceNodeId) && selected.has(edge.targetNodeId)) }, 18);
const specByPort = new Map();
for (const edge of input.edges) {
  specByPort.set(edge.sourcePortId, { node: edge.sourceNode, x: edge.sourceLocalX, y: edge.sourceLocalY, side: "east" });
  specByPort.set(edge.targetPortId, { node: edge.targetNode, x: edge.targetLocalX, y: edge.targetLocalY, side: "west" });
}
const positions = Object.fromEntries(graph.nodes.map(node => [node.id, centers[input.nodes.findIndex(value => value.id === node.id)]])), sides = {};
for (const node of graph.nodes) for (const group of node.groups) for (const id of group.portIds) {
  const spec = specByPort.get(id), nodeIndex = input.nodes.findIndex(value => value.id === node.id);
  const side = spec?.side ?? (group.direction === "output" ? "east" : "west");
  sides[id] = side;
}
graph.nodes.forEach(node => {
  const spec = input.nodes.find(value => value.id === node.id);
  node.width = spec.width; node.height = spec.height;
});
const diagnostics = { rejections: {}, examples: {} };
const start = performance.now();
const exact = routeGpuCandidate(graph, positions, 18, {}, diagnostics, sides);
const exactMs = performance.now() - start;
console.log(JSON.stringify({
  comparison: "separate current hybrid CUDA proxy batch vs CPU exact fixed-position orthogonal route",
  sameTopology: "019 induced 6 Node / 6 single-target edge subgraph",
  hybridProxy: hybrid,
  cpuExactRoute: exact ? { elapsedMs: exactMs, crossings: exact.crossings, bends: exact.bends, length: exact.length, hardValid: exact.hard.ok && exact.routesClearOfNodes, hard: exact.hard, routesClearOfNodes: exact.routesClearOfNodes, rejected: diagnostics.rejections } : { elapsedMs: exactMs, noAcceptedCandidate: true, diagnostics },
  caveat: "The hybrid batch is the production CUDA proxy scorer, not exact route scoring. This comparison measures transfer/scorer versus exact CPU route cost; it does not feed or rank the isolated GPU prototype.",
}, null, 2));
