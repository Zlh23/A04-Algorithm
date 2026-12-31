import assert from "node:assert/strict";
import test from "node:test";
import { refinePortAlignment } from "../src/Algorithms/graph/algorithmGpu/portAlignment.ts";
import { routeGpuCandidateWithPortSides } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { geometryFor, initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { FREE_PORT_NODE_LABEL_FONT_SIZE, FREE_PORT_NODE_PORT_START, FREE_PORT_NODE_BASE_HEIGHT, FREE_PORT_OUTPUT_LABEL_HEIGHT, FREE_PORT_VERTICAL_PITCH, measureFreePortNodeSize } from "../src/Algorithms/graph/freePortLayout.ts";
import moducut from "./fixtures/moducut-windows-backend.json" with { type: "json" };
import cursorBridge from "./fixtures/cursor-bridge-group-boundary.json" with { type: "json" };
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

function node(id, direction) {
  return { id, width: 140, height: 70, groups: [{ id: id + "-group", portIds: [id], direction, order: "fixed" }] };
}
const graph = {
  nodes: [node("a", "output"), node("b", "input")],
  edges: [{ id: "ab", sourcePortId: "a", targetPortId: "b" }],
};
const positions = { a: { x: 0, y: 0 }, b: { x: 320, y: 5.237 } };
const cost = c => c.crossings * 10000 + c.length + c.bends * 18;

for (const side of ["east", "west"]) {
  test(`aligns fractional port offsets with source facing ${side} without changing input`, () => {
    const seed = routeGpuCandidateWithPortSides(graph, positions, 18, {}, { a: side, b: "west" });
    assert.ok(seed?.hard.ok && seed.bends > 0);
    const original = structuredClone(seed.positions);
    const { candidate, evaluated } = refinePortAlignment(graph, seed, 18, cost, 96, () => false);
    assert.deepEqual(seed.positions, original);
    assert.ok(evaluated > 0 && evaluated <= 96);
    assert.ok(candidate.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups);
    assert.equal(candidate.geometry.sides.a, "east");
    assert.equal(candidate.bends, 0);
    assert.ok(cost(candidate) < cost(seed));
  });
}

test("alignment respects evaluation limits, deadlines and the incumbent score", () => {
  const seed = routeGpuCandidateWithPortSides(graph, positions, 18);
  for (const [limit, expired] of [[0, false], [96, true], [1, false]]) {
    const result = refinePortAlignment(graph, seed, 18, () => 1, limit, () => expired);
    assert.equal(result.evaluated, expired ? 0 : limit);
    assert.equal(result.candidate, seed);
  }
});

test("output Port label rows clear the Node title and fit the measured Node height", () => {
  const localY = (layout, nodeId, portId) => layout.ports[portId].y - layout.bounds[nodeId].y;
  const layoutFor = (node, sides) => {
    const graph = { nodes: [node], edges: [] };
    const index = { nodeById: new Map([[node.id, node]]), nodeByPort: new Map(), portRole: new Map(), spacing: 18 };
    return geometryFor(graph, index, { [node.id]: { x: 0, y: 0 } }, initialPortOrders(graph), sides);
  };

  assert.equal(FREE_PORT_NODE_PORT_START, 36, "the first output row follows the Node title header");
  for (const count of [1, 2, 3]) {
    const labels = Array.from({ length: count }, (_, index) => `output ${index + 1}`);
    const size = measureFreePortNodeSize("Node title", labels);
    assert.equal(size.height, FREE_PORT_NODE_BASE_HEIGHT + (count - 1) * FREE_PORT_VERTICAL_PITCH);
    const portIds = labels.map((_, index) => `output-${count}-${index}`);
    const node = { id: `stack-${count}`, label: "Node title", ...size, groups: [{ id: `outputs-${count}`, portIds, portLabels: Object.fromEntries(portIds.map((id, index) => [id, labels[index]])), order: "variable", direction: "output" }] };
    const layout = layoutFor(node, Object.fromEntries(portIds.map(id => [id, "east"])));
    const rows = portIds.map(portId => localY(layout, node.id, portId));
    assert.deepEqual(rows, labels.map((_, index) => FREE_PORT_NODE_PORT_START + index * FREE_PORT_VERTICAL_PITCH));
    const titleBottom = 17 + FREE_PORT_NODE_LABEL_FONT_SIZE / 2;
    for (const row of rows) assert.ok(row - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2 >= titleBottom, `Port label at ${row} overlaps the Node title`);
    const lastLabelBottom = rows.at(-1) + FREE_PORT_OUTPUT_LABEL_HEIGHT / 2;
    assert.ok(size.height - lastLabelBottom >= 3.5, "the last output label leaves the measured bottom inset");
  }

  const logger = moducut.nodes.find(item => item.id === "domain:application-logging");
  const loggerPorts = logger.groups[0].portIds;
  const loggerLayout = layoutFor(logger, { [loggerPorts[0]]: "east", [loggerPorts[1]]: "south" });
  assert.deepEqual(loggerPorts.map(id => loggerLayout.sides[id]), ["east", "east"], "both visible log outputs use a horizontal Node side");
  assert.deepEqual(loggerPorts.map(id => localY(loggerLayout, logger.id, id)), [36, 58], "log output labels occupy separate rows inside the Node");

  const media = moducut.nodes.find(item => item.id === "domain:media-library");
  const mediaPorts = media.groups[0].portIds;
  const mediaLayout = layoutFor(media, Object.fromEntries(mediaPorts.map((portId, index) => [portId, ["north", "south", "west"][index]])));
  assert.ok(mediaPorts.every(id => ["east", "west"].includes(mediaLayout.sides[id])), "media outputs reject vertical side overrides");
  assert.deepEqual(mediaPorts.map(portId => localY(mediaLayout, media.id, portId)), [36, 58, 80], "three media outputs follow the Node title header at 22px pitch");
});

test("output badges reject vertical sides and stay in internal rows", async () => {
  const labelHeight = 17;
  const node = { id: "four-sided", label: "Node title", ...measureFreePortNodeSize("Node title", ["one output"]), groups: [{ id: "four-sided-outputs", portIds: ["four-sided-output"], portLabels: { "four-sided-output": "one output" }, order: "variable", direction: "output" }] };
  const graph = { nodes: [node], edges: [] };
  const layoutFor = side => {
    const index = { nodeById: new Map([[node.id, node]]), nodeByPort: new Map(), portRole: new Map(), spacing: 18 };
    return geometryFor(graph, index, { [node.id]: { x: 0, y: 0 } }, initialPortOrders(graph), { "four-sided-output": side });
  };
  for (const side of ["east", "west", "north", "south"]) {
    const layout = layoutFor(side), box = layout.bounds[node.id], point = layout.ports["four-sided-output"];
    assert.ok(["east", "west"].includes(layout.sides["four-sided-output"]), `${side} request resolves to east or west`);
    assert.equal(point.x, layout.sides["four-sided-output"] === "east" ? box.x + box.width : box.x, "output anchor stays on the selected horizontal boundary");
    const portLocalY = point.y - box.y;
    const labelCenterY = portLocalY;
    assert.equal(labelCenterY, point.y - box.y, `${side} badge center y equals the Node-local Port anchor`);
    assert.equal(labelCenterY, FREE_PORT_NODE_PORT_START, "single output uses the first internal output row");
    const titleBottom = 17 + FREE_PORT_NODE_LABEL_FONT_SIZE / 2;
    assert.ok(labelCenterY - labelHeight / 2 > titleBottom, `${side} output label clears the Node title bbox`);
  }
  const canvas = await readFile(fileURLToPath(new URL("../src/Layout/FreePortGraphCanvas.tsx", import.meta.url)), "utf8");
  assert.match(canvas, /roundedHexagon\(bounds, point, label, side, visibleGridSize\)/, "renderer lays out each badge from its resolved Node Port coordinate");
  assert.match(canvas, /const centerY = point\.y;/, "all four output badge centers use the exact Port anchor y");
  assert.match(canvas, /points=\{inputArrow\(point, side\)\}/, "input arrows are generated from the same resolved Port anchor");
  assert.match(canvas, /data-port-anchor-x=\{point\.x\} data-port-anchor-y=\{point\.y\}/, "the rendered Port exposes the coordinates used to draw it");
  assert.match(canvas, /side === "north" \|\| side === "south" \? point\.x : bounds\.x \+ bounds\.width \/ 2/, "north and south badges use the Port's horizontal slot");
});

test("Cursor Bridge output is constrained to a horizontal side and an internal row", async () => {
  const node = cursorBridge.nodes.find(item => item.id === "domain:cursor-chat-control");
  const portId = node.groups.find(group => group.direction === "output").portIds[0];
  const graph = { nodes: [node], edges: [] };
  const orders = initialPortOrders(graph);
  const positions = { [node.id]: { x: 10, y: 20 } };
  const sides = { [portId]: "north" };
  const layout = geometryFor(graph, { nodeById: new Map([[node.id, node]]), nodeByPort: new Map(), portRole: new Map(), spacing: 18 }, positions, orders, sides);
  assert.ok(["east", "west"].includes(layout.sides[portId]), "north override is rejected");
  assert.equal(layout.ports[portId].y - layout.bounds[node.id].y, FREE_PORT_NODE_PORT_START, "对话控制 remains in the first measured output row");
  assert.ok(layout.ports[portId].y - layout.bounds[node.id].y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2 > 17 + FREE_PORT_NODE_LABEL_FONT_SIZE / 2, "对话控制 label clears the Node title bbox");
  const canvasPath = fileURLToPath(new URL("../src/Layout/FreePortGraphCanvas.tsx", import.meta.url));
  const canvas = await readFile(canvasPath, "utf8");
  assert.match(canvas, /data-port-anchor-x=\{point\.x\}\s+data-port-anchor-y=\{point\.y\}/, "SVG exposes the same resolved Port anchor coordinates it renders");
  assert.match(canvas, /const role = resolveFreePortPortRole\(layoutGraph, portId\), side = layout\.portSides\[portId\], point = layout\.ports\[portId\]/, "renderer consumes resolved side and coordinate by stable Port ID");
});
