import assert from "node:assert/strict";
import test from "node:test";
import { generateCOperations } from "../src/Algorithms/graph/algorithmC/operations/index.ts";
import { evaluateCProposal, scoreCCandidate } from "../src/Algorithms/graph/algorithmC/evaluate.ts";
import { routeGpuCandidateWithPortSides } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { evaluateCSlotProposal, generateCSlotProposals } from "../src/Algorithms/graph/algorithmC/operations/slotAllocator.ts";

const node = (id, x, direction, order = "fixed") => ({
  id, width: 120, height: 64,
  groups: [{ id: `${id}-ports`, portIds: [`${id}-port`], direction, order }],
  x,
});
const fixture = () => {
  const nodes = [
    { id: "source", width: 120, height: 72, groups: [{ id: "source-ports", portIds: ["source-port-a", "source-port-b"], direction: "output", order: "variable" }] },
    node("target-a", 320, "input"), node("target-b", 340, "input"),
  ];
  const graph = {
    nodes: nodes.map(({ x, ...item }) => item),
    edges: [
      { id: "edge-a", sourcePortId: "source-port-a", targetPortId: "target-a-port" },
      { id: "edge-b", sourcePortId: "source-port-b", targetPortId: "target-b-port" },
    ],
  };
  const positions = { source: { x: 0, y: 0 }, "target-a": { x: 500, y: -100 }, "target-b": { x: 500, y: 140 } };
  const portOrders = initialPortOrders(graph);
  const sides = { "source-port-a": "east", "source-port-b": "east", "target-a-port": "west", "target-b-port": "north" };
  const candidate = routeGpuCandidateWithPortSides(graph, positions, 18, portOrders, sides);
  assert.ok(candidate?.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups);
  const context = { iteration: 0, spacing: 18, targetBounds: { width: 700, height: 700 }, previouslyUsedOperationIds: new Set() };
  return { graph, candidate, context };
};

test("generates geometry-derived alignment, snap, side and topology-compression proposals", () => {
  const { graph, candidate, context } = fixture();
  const operations = generateCOperations(graph, candidate, context);
  assert.ok(operations.some(operation => operation.id.startsWith("align-neighbors:source:")));
  assert.ok(operations.some(operation => operation.id.startsWith("snap-neighbor:")));
  assert.ok(operations.some(operation => operation.id.startsWith("joint-port-sides:")));
  assert.ok(operations.some(operation => operation.id.startsWith("compress-topology:")));
  for (const operation of operations) {
    const proposal = operation.apply(candidate, graph, context);
    assert.ok(proposal && Object.keys(proposal).every(key => ["positions", "portOrders", "sides", "routes"].includes(key)));
  }
  assert.deepEqual(candidate.positions.source, { x: 0, y: 0 }, "operation generation and application leave the incumbent unchanged");
});

test("routes simplification proposal preserves route terminals and is accepted by B exact validation", () => {
  const { graph: fullGraph, context } = fixture();
  const graph = { nodes: fullGraph.nodes.slice(0, 2), edges: [fullGraph.edges[0]] };
  const positions = { source: { x: 0, y: 0 }, "target-a": { x: 500, y: -100 } };
  const portOrders = initialPortOrders(graph);
  const sides = { "source-port-a": "east", "target-a-port": "west" };
  const candidate = routeGpuCandidateWithPortSides(graph, positions, context.spacing, portOrders, sides);
  assert.ok(candidate?.hard.ok);
  const route = candidate.routes[0];
  const points = route.points;
  assert.ok(points.length >= 2);
  const first = points[0], second = points[1];
  const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  const redundant = [...points.slice(0, 1), middle, { ...middle }, ...points.slice(1)];
  const withRedundancy = { ...candidate, routes: [{ ...route, sections: undefined, points: redundant }] };
  const operations = generateCOperations(graph, withRedundancy, context);
  const simplify = operations.find(operation => operation.id === "route-simplify-collinear");
  assert.ok(simplify);
  const proposal = simplify.apply(withRedundancy, graph, context);
  assert.ok(proposal?.routes);
  const simplified = proposal.routes.find(item => item.id === route.id);
  assert.deepEqual(simplified.points[0], points[0]);
  assert.deepEqual(simplified.points.at(-1), points.at(-1));
  const evaluated = evaluateCProposal(graph, candidate, proposal, context.spacing);
  assert.ok(evaluated.candidate?.hard.ok && evaluated.candidate.routesClearOfNodes, evaluated.reason);
});

test("operations can be revisited on a new candidate state", () => {
  const { graph, candidate, context } = fixture();
  context.previouslyUsedOperationIds = new Set(["compress-topology:source:target-a:x"]);
  const operations = generateCOperations(graph, candidate, context);
  assert.ok(operations.some(operation => operation.id === "compress-topology:source:target-a:x"));
  assert.ok(operations.some(operation => operation.id.startsWith("compress-topology:")));
});

test("single-neighbor snap improves the complete B loss on a real exact route", () => {
  const { graph, candidate, context } = fixture();
  const snap = generateCOperations(graph, candidate, context).find(operation => operation.id === "snap-neighbor:target-a:y");
  assert.ok(snap);
  const proposal = snap.apply(candidate, graph, context);
  const evaluated = evaluateCProposal(graph, candidate, proposal, context.spacing);
  assert.ok(evaluated.candidate?.hard.ok && evaluated.candidate.routesClearOfNodes);
  assert.ok(evaluated.loss < scoreCCandidate(candidate, context.spacing));
  assert.deepEqual(proposal.positions["target-a"], { x: 500, y: 0 });
});

test("right-side receiving and sending ports are moved to separate legal sides together", () => {
  const graph = {
    nodes: [
      { id: "receiver", width: 140, height: 72, groups: [
        { id: "receiver-input", portIds: ["receiver-in"], direction: "input", order: "fixed" },
        { id: "receiver-output", portIds: ["receiver-out"], direction: "output", order: "fixed" },
      ] },
      node("sender", 0, "output"), node("target", 0, "input"),
    ],
    edges: [
      { id: "incoming", sourcePortId: "sender-port", targetPortId: "receiver-in" },
      { id: "outgoing", sourcePortId: "receiver-out", targetPortId: "target-port" },
    ],
  };
  const positions = { receiver: { x: 0, y: 0 }, sender: { x: 400, y: 0 }, target: { x: 700, y: 130 } };
  const sides = { "receiver-in": "west", "receiver-out": "east", "sender-port": "west", "target-port": "west" };
  const candidate = routeGpuCandidateWithPortSides(graph, positions, 18, initialPortOrders(graph), sides);
  assert.ok(candidate?.hard.ok);
  const context = { iteration: 0, spacing: 18, targetBounds: { width: 700, height: 700 }, previouslyUsedOperationIds: new Set() };
  const operation = generateCOperations(graph, candidate, context).find(item => item.id === "joint-port-sides:receiver");
  assert.ok(operation);
  const proposal = operation.apply(candidate, graph, context);
  assert.deepEqual(proposal.sides, { "receiver-in": "east", "receiver-out": "west" });
  const evaluated = evaluateCProposal(graph, candidate, proposal, context.spacing);
  assert.ok(evaluated.candidate?.hard.ok && evaluated.candidate.routesClearOfNodes);
  assert.notDeepEqual(evaluated.candidate.geometry.ports["receiver-in"], candidate.geometry.ports["receiver-in"]);
  assert.notDeepEqual(evaluated.candidate.geometry.ports["receiver-out"], candidate.geometry.ports["receiver-out"]);
});

test("crossing-aware endpoint redraw removes a real crossing under full B validation", () => {
  const graph = {
    nodes: [node("left", 0, "output"), node("right", 0, "input"), node("upper", 0, "output"), node("lower", 0, "input")],
    edges: [
      { id: "horizontal", sourcePortId: "left-port", targetPortId: "right-port" },
      { id: "vertical", sourcePortId: "upper-port", targetPortId: "lower-port" },
    ],
  };
  const positions = { left: { x: -300, y: 100 }, right: { x: 700, y: 100 }, upper: { x: 200, y: -300 }, lower: { x: 200, y: 300 } };
  const orders = initialPortOrders(graph), sides = { "left-port": "east", "right-port": "west", "upper-port": "east", "lower-port": "east" };
  const seed = routeGpuCandidateWithPortSides(graph, positions, 18, orders, sides);
  assert.ok(seed?.hard.ok);
  const horizontalSource = seed.geometry.ports["left-port"], horizontalTarget = seed.geometry.ports["right-port"];
  const verticalSource = seed.geometry.ports["upper-port"], verticalTarget = seed.geometry.ports["lower-port"];
  const crossingRoutes = [
    { id: "horizontal", points: [horizontalSource, { x: horizontalSource.x + 18, y: horizontalSource.y }, { x: horizontalTarget.x - 18, y: horizontalSource.y }, horizontalTarget] },
    { id: "vertical", points: [verticalSource, { x: verticalSource.x + 18, y: verticalSource.y }, { x: verticalSource.x + 18, y: verticalTarget.y }, { x: verticalTarget.x + 18, y: verticalTarget.y }, verticalTarget] },
  ];
  const crossing = evaluateCProposal(graph, seed, { routes: crossingRoutes }, 18);
  assert.ok(crossing.candidate?.hard.ok && crossing.candidate.crossings === 1);
  const context = { iteration: 0, spacing: 18, targetBounds: { width: 700, height: 700 }, previouslyUsedOperationIds: new Set() };
  const redraw = generateCOperations(graph, crossing.candidate, context).find(operation => operation.id === "crossing-redraw:horizontal:vertical");
  assert.ok(redraw);
  const evaluated = evaluateCProposal(graph, crossing.candidate, redraw.apply(crossing.candidate, graph, context), 18);
  assert.ok(evaluated.candidate?.hard.ok && evaluated.candidate.crossings === 0);
  assert.ok(evaluated.loss < crossing.loss);
});

test("obstacle-channel release proposes only non-endpoint moves and passes exact revalidation", () => {
  const graph = {
    nodes: [node("source", 0, "output"), node("target", 0, "input"), node("obstacle", 0, "input")],
    edges: [{ id: "route", sourcePortId: "source-port", targetPortId: "target-port" }],
  };
  const positions = { source: { x: 0, y: 0 }, target: { x: 500, y: 0 }, obstacle: { x: 250, y: 58 } };
  const candidate = routeGpuCandidateWithPortSides(graph, positions, 18, initialPortOrders(graph), { "source-port": "east", "target-port": "west" });
  assert.ok(candidate?.hard.ok);
  const context = { iteration: 0, spacing: 18, targetBounds: { width: 700, height: 700 }, previouslyUsedOperationIds: new Set() };
  const operation = generateCOperations(graph, candidate, context).find(item => item.id === "release-obstacle-channel:obstacle:route");
  assert.ok(operation);
  const proposal = operation.apply(candidate, graph, context);
  assert.notEqual(proposal.positions.obstacle.y, candidate.positions.obstacle.y);
  const evaluated = evaluateCProposal(graph, candidate, proposal, context.spacing);
  assert.ok(evaluated.candidate?.hard.ok && evaluated.candidate.routesClearOfNodes);
});

test("isolated C slot mode packs two send rows around a right-side receiver and expands the node", () => {
  const graph = {
    nodes: [
      { id: "receiver", width: 160, height: 70, groups: [
        { id: "receive-group", portIds: ["receive"], direction: "input", order: "fixed" },
        { id: "send-group", portIds: ["send-one", "send-two"], direction: "output", order: "variable", portLabels: { "send-one": "first send", "send-two": "second send" } },
      ] },
      { id: "sender", width: 120, height: 64, groups: [{ id: "sender-group", portIds: ["sender-out"], direction: "output", order: "fixed" }] },
      { id: "target-one", width: 120, height: 64, groups: [{ id: "target-one-group", portIds: ["target-one-in"], direction: "input", order: "fixed" }] },
      { id: "target-two", width: 120, height: 64, groups: [{ id: "target-two-group", portIds: ["target-two-in"], direction: "input", order: "fixed" }] },
    ],
    edges: [
      { id: "receiving-edge", sourcePortId: "sender-out", targetPortId: "receive" },
      { id: "first-send-edge", sourcePortId: "send-one", targetPortId: "target-one-in" },
      { id: "second-send-edge", sourcePortId: "send-two", targetPortId: "target-two-in" },
    ],
  };
  const positions = { receiver: { x: 0, y: 0 }, sender: { x: 400, y: -11 }, "target-one": { x: 700, y: 33 }, "target-two": { x: 900, y: 55 } };
  const sides = { receive: "east", "send-one": "east", "send-two": "east", "sender-out": "west", "target-one-in": "west", "target-two-in": "west" };
  const baseline = routeGpuCandidateWithPortSides(graph, positions, 18, initialPortOrders(graph), sides);
  assert.ok(baseline && !baseline.hard.ok, "B's shared row seed exposes the input/output lane collision");
  const proposal = generateCSlotProposals(graph, baseline, 18).find(item => item.nodeId === "receiver");
  assert.ok(proposal);
  assert.equal(proposal.mode, "c-port-slots");
  assert.ok(proposal.nodeSizes.receiver.height > graph.nodes[0].height);
  assert.ok(proposal.allocatedRows.receive.row < proposal.allocatedRows["send-one"].row);
  assert.ok(proposal.allocatedRows.receive.row < proposal.allocatedRows["send-two"].row);
  assert.notEqual(proposal.allocatedRows["send-one"].row, proposal.allocatedRows["send-two"].row);
  const evaluated = evaluateCSlotProposal(graph, baseline, proposal, 18);
  assert.equal(evaluated.mode, "c-port-slots", "C slot semantics stay separate from B loss comparisons");
  assert.ok(evaluated.accepted, evaluated.reason);
  assert.ok(evaluated.candidate.hard.ok && evaluated.candidate.routesClearOfNodes && evaluated.candidate.nodesOutsideGroups);
  assert.equal(evaluated.candidate.routes.length, graph.edges.length, "all three relationships are rebound to the new anchors");
  for (const portId of ["receive", "send-one", "send-two"]) {
    const point = evaluated.candidate.geometry.ports[portId], bounds = evaluated.candidate.geometry.bounds.receiver;
    assert.equal(point.x, bounds.x + bounds.width, `${portId} remains attached to the selected East side`);
  }
  assert.ok(Math.abs(evaluated.candidate.geometry.ports["send-one"].y - evaluated.candidate.geometry.ports["send-two"].y) >= 18);
});

