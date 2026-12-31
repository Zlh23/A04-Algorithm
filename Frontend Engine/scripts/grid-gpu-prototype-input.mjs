import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { geometryFor, indexGraph, initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = resolve(root, "Test/fixtures/superwork-backend-019.json");
const initialCenters = {
  "domain:project-data": [-256, 0],
  "domain:project-validation": [0, 0],
  "peer-external-environment:external-agent": [256, -256],
  "peer-external-environment:project-test-runner": [256, -128],
  "peer-environment:frontend": [256, 0],
  "peer-external-environment:github-history-provider": [-512, 128],
  "peer-external-environment:project-embedding-provider": [-512, 256],
  "peer-external-environment:021-fae": [-512, -128],
};
const grid = { width: 256, height: 256, originX: -1024, originY: -512, stepX: 8, stepY: 8, routePitch: 8, stub: 8, groupPadding: 16, groupHeaderHeight: 24 };

export async function buildPrototypeInput() {
  const source = JSON.parse(await readFile(fixturePath, "utf8"));
  if (source.nodes.length !== 8 || source.edges.length !== 10 || source.containerGroups?.length !== 1) throw new Error("Expected the native 019 FreePortGraph with 8 Nodes, 10 relations and one container Group.");
  if (source.edges.some(edge => edge.targetPortIds)) throw new Error("Native 019 fixture unexpectedly contains fanout; this prototype only supports single-target edges.");
  const graph = resolveFreePortGraph(source, 8);
  const positions = Object.fromEntries(graph.nodes.map(node => [node.id, { x: initialCenters[node.id][0], y: initialCenters[node.id][1] }]));
  const orders = initialPortOrders(graph);
  const sides = Object.fromEntries(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(id => [id, group.direction === "output" ? "east" : "west"]))));
  const geometry = geometryFor(graph, indexGraph(graph, 8), positions, orders, sides, {}, 8);
  const nodeIndex = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const owner = new Map(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(id => [id, node.id]))));
  const nodes = graph.nodes.map(node => {
    const bounds = geometry.bounds[node.id], center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const cell = [(center.x - grid.originX) / grid.stepX, (center.y - grid.originY) / grid.stepY];
    if (cell.some(value => !Number.isInteger(value))) throw new Error(`${node.id}: initial center is off the 8px grid`);
    return { id: node.id, label: node.label ?? node.id, width: bounds.width, height: bounds.height, center, cell, containerGroupId: node.containerGroupId ?? null, groups: node.groups.map(group => ({ id: group.id, direction: group.direction ?? "input", order: group.order, portIds: [...group.portIds], portLabels: group.portLabels ?? {} })) };
  });
  const edges = graph.edges.map(edge => {
    const targetId = edge.targetPortId;
    if (!targetId) throw new Error(`${edge.id}: only single-target native 019 edges are supported`);
    const sourceId = owner.get(edge.sourcePortId), targetNodeId = owner.get(targetId), sourceNode = nodes[nodeIndex.get(sourceId)], targetNode = nodes[nodeIndex.get(targetNodeId)];
    const a = geometry.ports[edge.sourcePortId], b = geometry.ports[targetId];
    return { id: edge.id, label: edge.label ?? edge.id, sourcePortId: edge.sourcePortId, targetPortId: targetId, sourceNode: nodeIndex.get(sourceId), targetNode: nodeIndex.get(targetNodeId), sourceLocalX: a.x - sourceNode.center.x, sourceLocalY: a.y - sourceNode.center.y, targetLocalX: b.x - targetNode.center.x, targetLocalY: b.y - targetNode.center.y, sourceSide: sides[edge.sourcePortId], targetSide: sides[targetId] };
  });
  const groups = graph.containerGroups.map(group => ({ ...group, memberNodeIndices: graph.nodes.flatMap((node, index) => node.containerGroupId === group.id ? [index] : []) }));
  return { inputContract: "native-free-port-graph-v1", source: "Test/fixtures/superwork-backend-019.json", sourceScope: "native FreePortGraph: 8 Nodes, 10 single-target Port relations, declared Port IDs/groups/labels/order and backend container Group retained", portContract: "source Port IDs, labels, group ownership, order and geometryFor-derived exact boundary anchors are preserved; outputs East, inputs West", grid, nodes, edges, groups, search: { chains: 64, iterations: 2048, seed: 90210, temperatureStart: 2000000, temperatureEnd: 1 } };
}
