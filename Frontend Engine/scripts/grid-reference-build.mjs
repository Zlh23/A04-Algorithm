import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveFreePortGraph, DEFAULT_FREE_PORT_SPACING } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { containerGroupBounds, geometryFor, indexGraph, initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { layoutSatisfiesHardGeometry, scoreRouteSet } from "../src/Algorithms/graph/freePortCore/freePortRouteQuality.ts";
import { routeGpuCandidate } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/reference");
const fixturePath = resolve(root, "Test/fixtures/superwork-backend-019.json");
const bSnapshotPath = resolve(root, "artifacts/grid-gpu-prototype/reference/formal-b-native-019.json");
const gpuSnapshotPath = resolve(root, "artifacts/grid-gpu-prototype/current.json");
const sourceBytes = await readFile(fixturePath);
const source = JSON.parse(sourceBytes);
const bCache = JSON.parse(await readFile(bSnapshotPath, "utf8"));
const gpuSnapshot = JSON.parse(await readFile(gpuSnapshotPath, "utf8"));
const b = bCache.layout;
if (!b || source.nodes.length !== 8 || source.edges.length !== 10) throw new Error("native-019 or current formal B layout missing");
const graph = resolveFreePortGraph(source, DEFAULT_FREE_PORT_SPACING);
const orders = structuredClone(b.portOrders);
const sides = structuredClone(b.portSides);

// Hand-authored structural sketch: two Backend members form a vertical core;
// shared Agent and Frontend/Test Runner sit to the east; one-neighbor providers
// sit to the west. Official B exact routing and hard geometry checks judge it.
const handAttempts = [
  { id: "vertical-backend-core", positions: {
    "domain:project-data": { x: 0, y: -64 }, "domain:project-validation": { x: 0, y: 96 },
    "peer-external-environment:external-agent": { x: 264, y: 16 }, "peer-external-environment:project-test-runner": { x: 520, y: 160 },
    "peer-environment:frontend": { x: 520, y: -128 }, "peer-external-environment:github-history-provider": { x: -296, y: -128 },
    "peer-external-environment:project-embedding-provider": { x: -296, y: 16 }, "peer-external-environment:021-fae": { x: -296, y: 160 },
  } },
  { id: "horizontal-backend-core", positions: {
    "domain:project-data": { x: -96, y: 0 }, "domain:project-validation": { x: 96, y: 0 },
    "peer-external-environment:external-agent": { x: 320, y: -80 }, "peer-external-environment:project-test-runner": { x: 520, y: 80 },
    "peer-environment:frontend": { x: 520, y: -224 }, "peer-external-environment:github-history-provider": { x: -400, y: -128 },
    "peer-external-environment:project-embedding-provider": { x: -400, y: 0 }, "peer-external-environment:021-fae": { x: -400, y: 128 },
  } },
  { id: "staggered-backend-core", positions: {
    "domain:project-data": { x: -48, y: -64 }, "domain:project-validation": { x: 48, y: 96 },
    "peer-external-environment:external-agent": { x: 296, y: 16 }, "peer-external-environment:project-test-runner": { x: 536, y: 160 },
    "peer-environment:frontend": { x: 536, y: -128 }, "peer-external-environment:github-history-provider": { x: -352, y: -128 },
    "peer-external-environment:project-embedding-provider": { x: -352, y: 16 }, "peer-external-environment:021-fae": { x: -352, y: 160 },
  } },
];
const outputOnlySides = Object.fromEntries(graph.nodes.flatMap(node => node.groups.filter(group => group.direction === "output").flatMap(group => group.portIds.map(portId => [portId, "east"]))));
const handTried = handAttempts.map(attempt => ({ attempt, candidate: routeGpuCandidate(graph, attempt.positions, DEFAULT_FREE_PORT_SPACING, orders, undefined, outputOnlySides) }));
const acceptedHand = handTried.find(item => item.candidate && item.candidate.hard.ok && item.candidate.routesClearOfNodes && item.candidate.nodesOutsideGroups);
const handCandidate = acceptedHand?.candidate;

function assess(layout) {
  const routed = resolveFreePortGraph(source, DEFAULT_FREE_PORT_SPACING);
  const exact = layoutSatisfiesHardGeometry(routed, layout.positions, layout.routes, DEFAULT_FREE_PORT_SPACING, layout.bounds, layout.portOrders, layout.portSides);
  const nodesOutsideGroups = layout.geometryChecks?.nodesOutsideGroups ?? layout.nodesOutsideGroups ?? true;
  const audit = auditRouteContacts(layout.routes.map(route => ({ id: route.id, sourcePortId: route.sourcePortId, targetPortId: route.targetPortId ?? route.sections?.find(section => section.targetPortId)?.targetPortId, points: route.points })));
  return { hardChecks: { ...exact, nodesOutsideGroups, ok: exact.ok && nodesOutsideGroups }, routeAudit: audit, metrics: scoreRouteSet(layout.routes, DEFAULT_FREE_PORT_SPACING) };
}
const bAssessment = assess(b);
const handAssessment = handCandidate ? assess({ ...handCandidate, bounds: handCandidate.geometry.bounds, portSides: handCandidate.sides }) : null;
const hand = handCandidate ? {
  origin: "manual Node arrangement, official Algorithm B exact router",
  positions: handCandidate.positions,
  portOrders: handCandidate.portOrders,
  bounds: handCandidate.geometry.bounds,
  containerGroupBounds: handCandidate.groupBounds,
  ports: handCandidate.geometry.ports,
  portSides: handCandidate.sides,
  routes: handCandidate.routes,
  graphBounds: (() => { const boxes = Object.values(handCandidate.geometry.bounds); const left = Math.min(...boxes.map(box => box.x)); const top = Math.min(...boxes.map(box => box.y)); const right = Math.max(...boxes.map(box => box.x + box.width)); const bottom = Math.max(...boxes.map(box => box.y + box.height)); return { x:left, y:top, width:right-left, height:bottom-top }; })(),
  quality: { crossings: handCandidate.crossings, bends: handCandidate.bends, totalLength: handCandidate.length },
  assessment: handAssessment,
} : { origin: "manual Node arrangements, official Algorithm B exact router", attempts: handTried.map(({ attempt, candidate }) => ({ id: attempt.id, positions: attempt.positions, accepted: Boolean(candidate?.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups), hard: candidate?.hard, routeCount: candidate?.routes.length ?? 0 })), result: "no accepted exact route candidate in these three hand-authored arrangements", assessment: null };

const result = {
  schema: "a04-native-019-reference/v1",
  createdAt: new Date().toISOString(),
  source: "Test/fixtures/superwork-backend-019.json",
  sourceSha256: createHash("sha256").update(sourceBytes).digest("hex"),
  sourceScope: { nodes: graph.nodes.length, relations: graph.edges.length, ports: graph.nodes.reduce((sum, node) => sum + node.groups.reduce((inner, group) => inner + group.portIds.length, 0), 0), containerGroups: graph.containerGroups.length },
  bReference: {
    origin: "direct formal Algorithm B run on raw Test/fixtures/superwork-backend-019.json",
    elapsedMs: bCache.execution.elapsedMs,
    positions: b.positions,
    portOrders: b.portOrders,
    bounds: b.bounds,
    containerGroupBounds: b.containerGroupBounds,
    ports: b.ports,
    portSides: b.portSides,
    routes: b.routes,
    graphBounds: b.graphBounds,
    quality: b.quality,
    algorithmBGeometryChecks: b.geometryChecks,
    assessment: bAssessment,
  },
  handConstructed: hand,
  currentGpuPrototype: {
    runId: gpuSnapshot.runId,
    positions: Object.fromEntries(gpuSnapshot.nodes.map(node => [node.id, node.center])),
    nodeBounds: Object.fromEntries(gpuSnapshot.nodes.map(node => [node.id, { x: node.center.x-node.width/2, y: node.center.y-node.height/2, width: node.width, height: node.height }])),
    groupFrame: { id: gpuSnapshot.groups[0].id, label: gpuSnapshot.groups[0].label },
    routes: gpuSnapshot.routes,
    quality: gpuSnapshot.quality,
    checks: gpuSnapshot.checks,
    routeAudit: gpuSnapshot.exactAudit,
  },
  scopeNote: "All positions in this artifact are offline references only. Do not feed them into prototype or production Algorithm B cold starts.",
};
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, "native-019-reference.json"), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ path: "artifacts/grid-gpu-prototype/reference/native-019-reference.json", sha256: createHash("sha256").update(JSON.stringify(result)).digest("hex"), sourceSha256: result.sourceSha256, b: { ...bAssessment.metrics, hard: bAssessment.hardChecks, independentAudit: bAssessment.routeAudit }, hand: handCandidate ? { ...handAssessment.metrics, hard: handAssessment.hardChecks, independentAudit: handAssessment.routeAudit } : hand }, null, 2));
