import assert from "node:assert/strict";
import {
  realResearchGraphs,
  researchGraphs,
} from "../src/AlgorithmResearch/fixtures.ts";
import runtimeFixture from "./fixtures/runtime-service-fanout.json" with { type: "json" };
import { toComparisonGraph } from "../src/AlgorithmResearch/comparison-adapter.ts";

function stronglyConnectedComponents(graph) {
  const adjacency = new Map(graph.nodes.map(node => [node.id, []]));
  for (const relation of graph.relations) {
    if (relation.bidirectional) continue;
    for (const target of relation.targetNodeIds) adjacency.get(relation.sourceNodeId).push(target);
  }
  let nextIndex = 0;
  const index = new Map(), low = new Map(), stack = [], onStack = new Set(), components = [];
  function visit(nodeId) {
    index.set(nodeId, nextIndex);
    low.set(nodeId, nextIndex++);
    stack.push(nodeId);
    onStack.add(nodeId);
    for (const target of adjacency.get(nodeId)) {
      if (!index.has(target)) {
        visit(target);
        low.set(nodeId, Math.min(low.get(nodeId), low.get(target)));
      } else if (onStack.has(target)) low.set(nodeId, Math.min(low.get(nodeId), index.get(target)));
    }
    if (low.get(nodeId) === index.get(nodeId)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== nodeId);
      components.push(component);
    }
  }
  for (const node of graph.nodes) if (!index.has(node.id)) visit(node.id);
  return components;
}

function assertGraphInputIntegrity(graph) {
  const nodeIds = graph.nodes.map(node => node.id);
  const relationIds = graph.relations.map(relation => relation.id);
  assert.equal(new Set(nodeIds).size, nodeIds.length, `${graph.id}: node IDs unique`);
  assert.equal(new Set(relationIds).size, relationIds.length, `${graph.id}: relation IDs unique`);
  assert.equal(graph.spacing, 8);
  assert.deepEqual(graph.targetBounds, { width: 700, height: 700 });
  assert.ok(graph.nodes.every(node => node.width >= node.minWidth && node.height >= node.minHeight));
  assert.ok(graph.nodes.every(node => new Set(node.outputs.map(output => output.id)).size === node.outputs.length));

  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  const outputIds = new Set(graph.nodes.flatMap(node => node.outputs.map(output => output.id)));
  const usedSourcePorts = graph.relations.flatMap(relation => relation.sourcePortId ? [relation.sourcePortId] : []);
  assert.equal(new Set(usedSourcePorts).size, usedSourcePorts.length, `${graph.id}: one relation per source Port`);
  for (const relation of graph.relations) {
    assert.ok(nodeById.has(relation.sourceNodeId), `${graph.id}: known relation source`);
    assert.ok(relation.targetNodeIds.length > 0, `${graph.id}: nonempty targets`);
    assert.equal(new Set(relation.targetNodeIds).size, relation.targetNodeIds.length, `${graph.id}: unique targets`);
    assert.ok(relation.targetNodeIds.every(target => nodeById.has(target)), `${graph.id}: known targets`);
    if (relation.sourcePortId) {
      assert.ok(outputIds.has(relation.sourcePortId), `${graph.id}: declared output Port`);
      assert.ok(nodeById.get(relation.sourceNodeId).outputs.some(output => output.id === relation.sourcePortId), `${graph.id}: Port belongs to source`);
    }
  }
  assert.ok((graph.nodes.filter(node => node.groupId).length === 0 && !graph.group)
    || (graph.group && graph.nodes.filter(node => node.groupId === graph.group.id).length > 0
      && graph.nodes.every(node => !node.groupId || node.groupId === graph.group.id)));
}

assert.deepEqual(realResearchGraphs.map(graph => graph.id), ["moducut-windows-backend", "superwork-backend-019", "cursor-bridge-group-boundary"]);
assert.equal(realResearchGraphs[0].nodes.length, 7);
assert.equal(realResearchGraphs[0].relations.length, 9);
assert.equal(realResearchGraphs[0].group?.id, "windows-backend");
assert.equal(realResearchGraphs[1].nodes.length, 8);
assert.equal(realResearchGraphs[1].relations.length, 10);
assert.equal(realResearchGraphs[1].group?.id, "backend");
assert.equal(realResearchGraphs[2].nodes.length, 6);
assert.equal(realResearchGraphs[2].relations.length, 7);
assert.equal(realResearchGraphs[2].group?.id, "cursor-bridge-env");
assert.equal(researchGraphs.length, 4, "the fourth experiment entry is the exact user-provided Runtime graph");
assert.ok(researchGraphs.slice(0, 3).every(graph => graph.nodes.every(node => (node.label ?? node.id).length <= 12)), "the original three graph labels stay short");
assert.ok(researchGraphs.every(graph => graph.nodes.every(node => node.outputs.every(output => output.label.length <= 12))), "visible Port labels stay concise while keeping source meaning");
assert.ok(realResearchGraphs[0].nodes.some(node => node.id === "domain:application-logging" && node.label === "日志"), "stable IDs stay separate from display labels");
assert.deepEqual(researchGraphs.map(graph => graph.id), [
  "moducut-windows-backend",
  "superwork-backend-019",
  "cursor-bridge-group-boundary",
  "runtime-service-fanout",
]);
assert.ok(researchGraphs.every(graph => graph.source?.startsWith("Test/fixtures/")), "each input records its actual project fixture source");
assert.ok(researchGraphs.slice(1).every(graph => graph.relations.every(relation => relation.label)), "replacement fixtures preserve all source relation labels");
assert.equal(realResearchGraphs[1].nodes.reduce((sum, node) => sum + node.outputs.length, 0), 10, "Superwork retains ten actual output Ports");
assert.equal(realResearchGraphs[2].nodes.reduce((sum, node) => sum + node.outputs.length, 0), 7, "Cursor Bridge retains seven actual output Ports");
const runtime = researchGraphs[3];
assert.equal(runtime.title, "Application Runtime");
assert.equal(runtime.nodes.length, 11);
assert.equal(runtime.relations.length, 8);
assert.equal(runtime.group?.id, "runtime");
assert.equal(runtime.relations.filter(relation => relation.targetNodeIds.length > 1).length, 4, "four original fan-out relationships remain intact");
assert.equal(runtime.inputGraph.nodes.reduce((count, node) => count + node.groups.length, 0), 13, "all declared input and output Port groups remain intact");
assert.equal(new Set(runtime.inputGraph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds))).size, 28, "all 28 original Port IDs remain unique");
assert.deepEqual(runtime.inputGraph.edges.filter(edge => "targetPortIds" in edge).map(edge => edge.targetPortIds.length), [4, 4, 4, 4], "each of the four source fan-outs keeps all four explicit target Ports");
assert.deepEqual(runtime.inputGraph, runtimeFixture, "the cached graph input exactly preserves the complete attached nodes, edges, groups, and Ports");
assert.deepEqual(toComparisonGraph(runtime).graph, runtimeFixture, "the layout cache and visible canvas consume the exact input graph without remapping IDs or groups");
assert.equal(runtime.nodes.find(node => node.id === "component:runtime-component")?.label, "Application Runtime");
assert.ok(runtime.source?.includes("a04-algorithm-b-v11") === false && runtime.source?.includes("layout is not reused"), "the attached v11 result is explicitly excluded from current input/cache provenance");
researchGraphs.forEach(assertGraphInputIntegrity);
