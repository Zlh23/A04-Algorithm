import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPrototypeInput } from "./grid-gpu-prototype-input.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";
import { compactnessCost } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { evaluateRoutes, inferFreePortSides, routeGpuCandidate } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { containerGroupBounds, geometryFor, indexGraph, initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import {
  DEFAULT_FREE_PORT_SPACING,
  FREE_PORT_OUTPUT_LABEL_FONT_SIZE,
  FREE_PORT_OUTPUT_LABEL_HEIGHT,
  freePortEdgeTargets,
  isFreePortNodeEdgeAnchorGroup,
  measureFreePortTextWidth,
  resolveFreePortGraph,
} from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { countOrthogonalRouteCrossings } from "../src/Algorithms/graph/freePortCore/routeGeometry.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRelative = "Test/fixtures/superwork-backend-019.json";
const sourcePath = resolve(root, sourceRelative);
const outputArg = process.argv.find((arg, index) => arg === "--output" || arg.startsWith("--output="));
const outputPath = outputArg
  ? resolve(root, outputArg.includes("=") ? outputArg.slice(outputArg.indexOf("=") + 1) : process.argv[process.argv.indexOf(outputArg) + 1])
  : resolve(root, "artifacts/grid-joint-oracle/v1/native-019.json");
const targetBounds = { width: 700, height: 700 };
const spacing = DEFAULT_FREE_PORT_SPACING;
const seed = 90210;
const smi = spawnSync("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], { encoding: "utf8" });
if (smi.status !== 0 || !smi.stdout.trim()) throw new Error(`nvidia-smi device check failed: ${smi.stderr || smi.stdout}`);
const device = smi.stdout.trim().split(/\r?\n/)[0];
const sourceBytes = await readFile(sourcePath);
const sourceHash = createHash("sha256").update(sourceBytes).digest("hex");
const sourceGraph = JSON.parse(sourceBytes.toString("utf8"));
const prototypeInput = await buildPrototypeInput();
if (prototypeInput.source !== sourceRelative || prototypeInput.search.seed !== seed || prototypeInput.grid.stepX !== 8 || prototypeInput.grid.stepY !== 8) {
  throw new Error("native-019 prototype input provenance or grid contract changed");
}
const graph = { ...resolveFreePortGraph(sourceGraph, spacing), targetBounds };
const positions = Object.fromEntries(prototypeInput.nodes.map(node => [node.id, node.center]));
if (Object.keys(positions).length !== sourceGraph.nodes.length) throw new Error("native-019 position map is incomplete");
const portOrders = initialPortOrders(graph);
const initialSides = inferFreePortSides(graph, positions);
const generated = routeGpuCandidate(graph, positions, spacing, portOrders, undefined, initialSides);
if (!generated) throw new Error("formal Algorithm B router did not return a native-019 route candidate");
const candidatePortOrders = generated.portOrders;
const candidateSides = generated.sides;

function boundsFromPositions(candidatePositions, orders = candidatePortOrders, sideChoices = candidateSides) {
  const index = indexGraph(graph, spacing);
  const geometry = geometryFor(graph, index, candidatePositions, orders, sideChoices);
  return { geometry, groupBounds: containerGroupBounds(graph, geometry.bounds, spacing) };
}

function copyRouteWithPoints(route, points) {
  const sections = route.sections?.map((section, index) => index === 0 ? { ...section, points } : structuredClone(section));
  return { ...structuredClone(route), points, ...(sections ? { sections } : {}) };
}

function labelsFor(geometry) {
  return graph.nodes.flatMap(node => {
    const bounds = geometry.bounds[node.id];
    const centerX = bounds.x + bounds.width / 2;
    return node.groups.filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group))
      .flatMap(group => group.portIds.map(portId => {
        const text = group.portLabels?.[portId] || portId;
        const width = Math.min(bounds.width - 20, Math.max(40, measureFreePortTextWidth(text, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18));
        const point = geometry.ports[portId], side = geometry.sides[portId];
        const centerXForLabel = side === "north" || side === "south" ? point.x : centerX;
        return {
          id: `output-label:${portId}`,
          portId,
          text,
          bounds: { x: centerXForLabel - width / 2, y: point.y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2, width, height: FREE_PORT_OUTPUT_LABEL_HEIGHT },
        };
      }));
  });
}

function nodeOverlapPairs(geometry) {
  const pairs = [];
  for (let first = 0; first < graph.nodes.length; first += 1) for (let second = first + 1; second < graph.nodes.length; second += 1) {
    const a = geometry.bounds[graph.nodes[first].id], b = geometry.bounds[graph.nodes[second].id];
    if (a.x < b.x + b.width - 0.01 && a.x + a.width > b.x + 0.01 && a.y < b.y + b.height - 0.01 && a.y + a.height > b.y + 0.01) {
      pairs.push([graph.nodes[first].id, graph.nodes[second].id]);
    }
  }
  return pairs;
}

function footprintOf(geometry, groupBounds, routes) {
  const points = [
    ...Object.values(geometry.bounds).flatMap(bounds => [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height }]),
    ...Object.values(groupBounds).flatMap(bounds => [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.width, y: bounds.y + bounds.height }]),
    ...routes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points),
  ];
  const width = Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x)) + 2 * spacing;
  const height = Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y)) + 2 * spacing;
  return { width, height, area: width * height };
}

function violationsOf(result, positions, geometry, routes) {
  const violations = [];
  const add = (code, entityIds, details) => violations.push({ code, entityIds: [...new Set(entityIds)].sort(), details });
  if (!result.hard.pairwiseClear) add("node-spacing", nodeOverlapPairs(geometry).flat(), "Formal B pairwise Node clearance failed.");
  if (!result.hard.laneClean) add("route-lane-clearance", result.laneViolationRoutes, "Formal B minimum route-lane clearance failed.");
  if (!result.hard.portLabelsClean) add("port-label-overlap", result.hard.portLabelCollisions, "Formal B output label rectangles overlap; each entity is the scorer's original colliding Port-ID pair token.");
  if (!result.hard.outputSidesClean) {
    const ids = graph.nodes.flatMap(node => node.groups.filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group))
      .flatMap(group => group.portIds.filter(portId => result.sides[portId] !== "east" && result.sides[portId] !== "west")));
    add("output-port-side", ids, "Formal B output Ports must use East or West unless they are Node-edge anchors.");
  }
  if (!result.hard.orthogonal) add("non-orthogonal-route", result.nonOrthogonalRoutes, "At least one route segment is diagonal.");
  if (!result.hard.routeEndpointsClean) add("route-endpoint-mismatch", result.hard.routeEndpointViolations, "Route terminal geometry does not meet its source/target Port anchors.");
  if (!result.hard.groupBoundaryClean) add("group-boundary", result.hard.groupBoundaryViolations, "A route violates the linked or unlinked Group frame rule.");
  if (!result.routesClearOfNodes) add("route-through-node", result.nodeViolationRoutes, "A route crosses a Node other than its permitted terminal stubs.");
  if (!result.nodesOutsideGroups) {
    const memberIds = new Set(graph.nodes.filter(node => node.containerGroupId).map(node => node.id));
    add("external-node-group-clearance", graph.nodes.filter(node => !memberIds.has(node.id)).map(node => node.id), "An external Node intersects a container Group clearance frame.");
  }
  return violations;
}

function makeCase({ caseId, variant, candidatePositions = positions, routes = generated.routes }) {
  const { geometry, groupBounds } = boundsFromPositions(candidatePositions);
  const evaluated = evaluateRoutes(graph, candidatePositions, spacing, candidatePortOrders, candidateSides, geometry, groupBounds, routes);
  const footprint = footprintOf(geometry, groupBounds, routes);
  const crossingTerm = evaluated.crossings * 1_000_000;
  const directionTerm = evaluated.directionPreferencePenalty * 1_200;
  const shape = compactnessCost(footprint.width, footprint.height, footprint.area, targetBounds);
  const lengthBendTerm = (evaluated.length + 52 * evaluated.bends) / 100_000;
  const legalViolations = violationsOf(evaluated, candidatePositions, geometry, routes);
  const legal = legalViolations.length === 0 && evaluated.hard.ok && evaluated.routesClearOfNodes && evaluated.nodesOutsideGroups;
  const simplifiedRoutes = routes.map(route => ({
    relationId: route.id,
    sourcePortId: graph.edges.find(edge => edge.id === route.id)?.sourcePortId ?? null,
    targetPortIds: graph.edges.find(edge => edge.id === route.id) ? freePortEdgeTargets(graph.edges.find(edge => edge.id === route.id)) : [],
    points: route.points,
    ...(route.sections ? { sections: route.sections } : {}),
    ...(route.junctions ? { junctions: route.junctions } : {}),
  }));
  const diagnostics = auditRouteContacts(routes.map(route => ({ id: route.id, sourcePortId: graph.edges.find(edge => edge.id === route.id)?.sourcePortId, targetPortId: graph.edges.find(edge => edge.id === route.id) ? freePortEdgeTargets(graph.edges.find(edge => edge.id === route.id))[0] : undefined, points: route.points })));
  const nodes = graph.nodes.map(node => {
    const bounds = geometry.bounds[node.id], center = candidatePositions[node.id];
    return { id: node.id, label: node.label ?? node.id, x: center.x, y: center.y, width: bounds.width, height: bounds.height, bounds, containerGroupId: node.containerGroupId ?? null };
  });
  const ports = graph.nodes.flatMap(node => node.groups.flatMap(group => {
    const effectiveOrder = candidatePortOrders[group.id] ?? group.portIds;
    return group.portIds.map(id => ({
      id, nodeId: node.id, groupId: group.id, side: geometry.sides[id], order: effectiveOrder.indexOf(id), x: geometry.ports[id].x, y: geometry.ports[id].y,
    }));
  }));
  return {
    caseId,
    source: { fixturePath: sourceRelative, sha256: sourceHash, variant },
    metadata: { seed, device, gridPx: 8, spacing, targetBounds },
    layout: {
      nodes,
      ports,
      routes: simplifiedRoutes,
      groups: Object.entries(groupBounds).map(([id, bounds]) => ({
        id,
        bounds,
        memberNodeIds: graph.nodes.filter(node => node.containerGroupId === id).map(node => node.id),
      })),
      labels: labelsFor(geometry),
      targetBounds,
      spacing,
    },
    score: {
      formalB: {
        source: "freePortLayoutGpu.ts objective + gpuFinalRouter.ts evaluateRoutes/CandidateGeometry",
        value: crossingTerm + directionTerm + shape + lengthBendTerm,
        terms: {
          crossings: evaluated.crossings,
          crossingTerm,
          directionPreferencePenalty: evaluated.directionPreferencePenalty,
          directionTerm,
          footprint,
          compactnessCost: shape,
          length: evaluated.length,
          bends: evaluated.bends,
          lengthBendTerm,
        },
        legal: { passed: legal, violations: legalViolations },
        diagnostics: { crossings: evaluated.crossings, contacts: diagnostics.contactCount, overlaps: diagnostics.overlapCount, bends: evaluated.bends, length: evaluated.length, footprint },
      },
    },
  };
}

function modifyRoute(route, points) {
  return copyRouteWithPoints(route, points);
}

function applyToRoutes(routes, edgeId, points) {
  return routes.map(route => route.id === edgeId ? modifyRoute(route, points) : structuredClone(route));
}

const cases = [makeCase({ caseId: "native-019-formal-b-legal", variant: "native-019-formal-b-router" })];
const routeWithInterior = generated.routes.find(route => route.points.length >= 2);
const diagonalPoints = structuredClone(routeWithInterior.points);
diagonalPoints.splice(1, 0, { x: diagonalPoints[0].x + 1, y: diagonalPoints[0].y + 1 });
cases.push(makeCase({ caseId: "native-019-illegal-diagonal-route", variant: "illegal-diagonal-route", routes: applyToRoutes(generated.routes, routeWithInterior.id, diagonalPoints) }));

const endpointRoute = generated.routes[0];
const endpointPoints = structuredClone(endpointRoute.points);
endpointPoints[endpointPoints.length - 1] = { ...endpointPoints.at(-1), x: endpointPoints.at(-1).x + 1 };
cases.push(makeCase({ caseId: "native-019-illegal-endpoint-mismatch", variant: "illegal-endpoint-mismatch", routes: applyToRoutes(generated.routes, endpointRoute.id, endpointPoints) }));

const internalEdge = graph.edges.find(edge => graph.nodes.find(node => node.id === indexGraph(graph, spacing).nodeByPort.get(edge.sourcePortId)?.id)?.containerGroupId === "backend"
  && graph.nodes.find(node => node.id === indexGraph(graph, spacing).nodeByPort.get(freePortEdgeTargets(edge)[0])?.id)?.containerGroupId === "backend");
if (internalEdge) {
  const internalRoute = generated.routes.find(route => route.id === internalEdge.id);
  const frame = generated.groupBounds.backend;
  const start = internalRoute.points[0], end = internalRoute.points.at(-1), outsideX = frame.x + frame.width + spacing * 2, outsideY = frame.y - spacing * 2;
  const detour = [start, { x: start.x, y: outsideY }, { x: outsideX, y: outsideY }, { x: outsideX, y: end.y }, end];
  cases.push(makeCase({ caseId: "native-019-illegal-group-boundary", variant: "illegal-group-boundary", routes: applyToRoutes(generated.routes, internalRoute.id, detour) }));
}

const overlapPositions = { ...positions };
const firstNode = graph.nodes[0], secondNode = graph.nodes[1];
overlapPositions[secondNode.id] = { ...overlapPositions[firstNode.id] };
cases.push(makeCase({ caseId: "native-019-illegal-node-overlap", variant: "illegal-node-overlap", candidatePositions: overlapPositions }));

const horizontal = generated.routes.flatMap(route => route.points.slice(1).map((point, index) => ({ route, a: route.points[index], b: point })))
  .find(segment => Math.abs(segment.a.y - segment.b.y) < 0.01 && Math.abs(segment.a.x - segment.b.x) > 1);
const overlapTarget = horizontal && generated.routes.find(route => route.id !== horizontal.route.id && route.points.length >= 2);
if (horizontal && overlapTarget) {
  const start = overlapTarget.points[0], end = overlapTarget.points.at(-1);
  const lo = Math.min(horizontal.a.x, horizontal.b.x), hi = Math.max(horizontal.a.x, horizontal.b.x);
  const y = horizontal.a.y, x1 = lo + (hi - lo) * 0.25, x2 = lo + (hi - lo) * 0.75;
  const overlapPoints = [start, { x: start.x, y }, { x: x1, y }, { x: x2, y }, { x: end.x, y }, end];
  cases.push(makeCase({ caseId: "native-019-illegal-collinear-overlap", variant: "illegal-collinear-overlap", routes: applyToRoutes(generated.routes, overlapTarget.id, overlapPoints) }));
}

const metricFixtureRoutes = {
  clear: [
    { id: "clear-a", sourcePortId: "a-out", targetPortId: "a-in", points: [{ x: 0, y: 0 }, { x: 16, y: 0 }] },
    { id: "clear-b", sourcePortId: "b-out", targetPortId: "b-in", points: [{ x: 0, y: 16 }, { x: 16, y: 16 }] },
  ],
  crossing: [
    { id: "cross-a", sourcePortId: "a-out", targetPortId: "a-in", points: [{ x: 0, y: 8 }, { x: 16, y: 8 }] },
    { id: "cross-b", sourcePortId: "b-out", targetPortId: "b-in", points: [{ x: 8, y: 0 }, { x: 8, y: 16 }] },
  ],
  endpointContact: [
    { id: "contact-a", sourcePortId: "a-out", targetPortId: "a-in", points: [{ x: 0, y: 8 }, { x: 16, y: 8 }] },
    { id: "contact-b", sourcePortId: "b-out", targetPortId: "b-in", points: [{ x: 8, y: 8 }, { x: 8, y: 16 }] },
  ],
  overlap: [
    { id: "overlap-a", sourcePortId: "a-out", targetPortId: "a-in", points: [{ x: 0, y: 8 }, { x: 16, y: 8 }] },
    { id: "overlap-b", sourcePortId: "b-out", targetPortId: "b-in", points: [{ x: 4, y: 8 }, { x: 12, y: 8 }] },
  ],
};
const routeMetricFixtures = Object.entries(metricFixtureRoutes).map(([caseId, routes]) => {
  const formalCrossings = countOrthogonalRouteCrossings(routes);
  const contacts = auditRouteContacts(routes);
  return {
    caseId,
    scope: "route-metric-contract-only; not a feasible FreePortGraph layout",
    source: { fixturePath: sourceRelative, sha256: sourceHash, variant: `metric-${caseId}` },
    routes,
    observed: { crossings: formalCrossings, contacts: contacts.contactCount, overlaps: contacts.overlapCount },
  };
});

const document = {
  schemaVersion: 1,
  kind: "grid-joint-oracle/v1",
  sourceGraph,
  cases,
  routeMetricFixtures,
};

const python = String.raw`import json,sys,math
d=json.load(sys.stdin)
tol=1e-10
checked=[]
for c in d['cases']:
 t=c['score']['formalB']['terms']
 value=t['crossingTerm']+t['directionTerm']+t['compactnessCost']+t['lengthBendTerm']
 if abs(value-c['score']['formalB']['value'])>tol: raise SystemExit('formal B score mismatch: '+c['caseId'])
 if t['crossingTerm']!=t['crossings']*1000000: raise SystemExit('crossing term mismatch: '+c['caseId'])
 if t['directionTerm']!=t['directionPreferencePenalty']*1200: raise SystemExit('direction term mismatch: '+c['caseId'])
 if abs(t['lengthBendTerm']-(t['length']+52*t['bends'])/100000)>tol: raise SystemExit('length/bend term mismatch: '+c['caseId'])
 checked.append(c['caseId'])
print(json.dumps({'state':'passed','caseIds':checked,'tolerance':tol}))`;
const pythonRun = spawnSync("python3", ["-c", python], { input: JSON.stringify(document), encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
if (pythonRun.error) throw pythonRun.error;
if (pythonRun.status !== 0) throw new Error(pythonRun.stderr || "cross-language score reconciliation failed");
document.crossLanguageScoreReconciliation = JSON.parse(pythonRun.stdout);

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`);
console.log(JSON.stringify({ state: "passed", outputPath, sourceSha256: sourceHash, device, cases: cases.map(testCase => ({ caseId: testCase.caseId, legal: testCase.score.formalB.legal.passed, violations: testCase.score.formalB.legal.violations.map(item => item.code), crossings: testCase.score.formalB.diagnostics.crossings, contacts: testCase.score.formalB.diagnostics.contacts, overlaps: testCase.score.formalB.diagnostics.overlaps })), routeMetricFixtures: routeMetricFixtures.map(testCase => ({ caseId: testCase.caseId, ...testCase.observed })), crossLanguageScoreReconciliation: document.crossLanguageScoreReconciliation }));
