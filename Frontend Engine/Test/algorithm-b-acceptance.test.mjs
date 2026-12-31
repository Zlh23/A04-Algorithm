import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inputs } from "../src/AlgorithmResearch/cache-contract.ts";
import { FREE_PORT_OUTPUT_LABEL_HEIGHT, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, isFreePortNodeEdgeAnchorGroup, measureFreePortTextWidth } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { routeIdsWithSubSpacingClearance } from "../src/Algorithms/graph/freePortCore/freePortRouteQuality.ts";
import { compactnessCost } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";

const cachePath = process.argv[2] ?? new URL("../artifacts/layout-experiments/current.json", import.meta.url);
const baselinePath = process.argv[3];
if (!baselinePath) throw new Error("Usage: node --experimental-strip-types Test/algorithm-b-acceptance.test.mjs <candidate-current.json> <protected-baseline.json>");
const current = JSON.parse(await readFile(cachePath, "utf8"));
const baseline = JSON.parse(await readFile(baselinePath, "utf8"));
const budgetFailures = [];
const objectiveFailures = [];
assert.deepEqual(current.runs.map(run => run.id), inputs.map(input => input.id), "cache contains every graph/target profile in canonical order");
assert.equal(current.baselineFingerprint, "none", "replacement dataset was recomputed without an unrelated legacy baseline");

for (const { id, graphId, targetBounds, graph } of inputs) {
  const baselineLayout = baseline.runs.find(run => run.id === graphId)?.frames.at(-1)?.result?.optimized;
  const before = baselineLayout?.quality?.targetBounds?.width === targetBounds.width && baselineLayout?.quality?.targetBounds?.height === targetBounds.height ? baselineLayout : undefined;
  const afterRun = current.runs.find(run => run.id === id);
  const after = afterRun?.frames.at(-1)?.result?.optimized;
  assert.ok(after, `${id}: candidate layout exists`);
  const layouts = before ? [["baseline", before], ["candidate", after]] : [["candidate", after]];
  for (const [name, layout] of layouts) {
    assert.equal(layout.geometryChecks?.ok, true, `${id}: ${name} hard geometry checks pass`);
    assert.equal(layout.geometryChecks?.pairwiseClear, true, `${id}: ${name} nodes and routes are clear`);
    assert.equal(layout.geometryChecks?.orthogonal, true, `${id}: ${name} routes are orthogonal`);
    if (name === "candidate") assert.equal(layout.geometryChecks?.routeEndpointsClean, true, `${id}: candidate route trees attach to current Port anchors`);
    assert.equal(layout.geometryChecks?.portLabelsClean, true, `${id}: ${name} port labels are clean`);
    assert.equal(layout.geometryChecks?.outputSidesClean, true, `${id}: ${name} visible output Ports use east/west sides`);
    assert.deepEqual(layout.geometryChecks?.portLabelCollisions, [], `${id}: ${name} has no label collisions`);
    const boxes = graph.nodes.flatMap(node => {
      const bounds = layout.bounds[node.id];
      return node.groups.filter(group => group.direction === "output" && !isFreePortNodeEdgeAnchorGroup(group))
        .flatMap(group => group.portIds.map(portId => {
          const point = layout.ports[portId];
          if (!point) return null;
          const label = group.portLabels?.[portId] || portId;
          const width = Math.min(bounds.width - 20, Math.max(40, measureFreePortTextWidth(label, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18));
          return { id: portId, x: bounds.x + bounds.width / 2 - width / 2, y: point.y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2, width, height: FREE_PORT_OUTPUT_LABEL_HEIGHT };
        })).filter(Boolean);
    });
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(Math.max(a.x, b.x) >= Math.min(a.x + a.width, b.x + b.width) - 0.01
        || Math.max(a.y, b.y) >= Math.min(a.y + a.height, b.y + b.height) - 0.01,
      `${id}: ${name} output label rectangles do not overlap (${a.id}, ${b.id})`);
    }
    assert.equal(layout.geometryChecks?.groupBoundaryClean, true, `${id}: ${name} group boundaries are clean`);
    assert.equal(layout.geometryChecks?.routesClearOfNodes, true, `${id}: ${name} routes avoid nodes`);
    assert.equal(layout.geometryChecks?.nodesOutsideGroups, true, `${id}: ${name} nodes respect group bounds`);
    assert.deepEqual(Object.keys(layout.positions).sort(), graph.nodes.map(node => node.id).sort(), `${id}: ${name} labels/IDs remain attached to expected nodes`);
    assert.deepEqual(Object.keys(layout.bounds).sort(), graph.nodes.map(node => node.id).sort(), `${id}: ${name} has bounds for every labeled node`);
    assert.deepEqual(layout.routes.map(route => route.id).sort(), graph.edges.map(edge => edge.id).sort(), `${id}: ${name} has exactly one route per source relation`);
    for (const route of layout.routes.filter(item => item.sections?.some(section => section.role === "branch"))) {
      const trunkEnd = route.sections.find(section => section.role === "trunk").points.at(-1);
      for (const branch of route.sections.filter(section => section.role === "branch")) {
        assert.deepEqual(branch.points[0], trunkEnd, `${id}: ${name} fan-out ${route.id} branch ${branch.targetPortId} starts at its shared trunk junction`);
      }
    }
  }
  if (afterRun.timing.actualElapsedMs > 500_000) budgetFailures.push(`${id}: ${afterRun.timing.actualElapsedMs.toFixed(1)} ms > 500000 ms`);
  assert.equal(afterRun.hardValid, true, `${id}: cached layout is hard-valid`);
  assert.ok(afterRun.gpuExecution.calls > 0 && afterRun.gpuExecution.gpuCandidates > 0 && afterRun.gpuExecution.cpuCandidates === 0,
    `${id}: real GPU candidate scoring is recorded`);
  if (before) {
    for (const field of ["laneViolations", "nodeOverlaps"]) {
      assert.ok(Number.isFinite(after.quality?.[field]), `${id}: candidate ${field} is recorded`);
      assert.ok(after.quality[field] <= before.quality[field], `${id}: candidate ${field} does not regress (${after.quality[field]} > ${before.quality[field]})`);
    }
    assert.ok(after.quality.crossings <= before.quality.crossings, `${id}: crossings do not regress`);
  }
  if (before && after.quality.crossings === before.quality.crossings) {
    const objective = layout => layout.crossings * 1_000_000
      + compactnessCost(layout.graphBounds.width, layout.graphBounds.height, layout.graphBounds.width * layout.graphBounds.height, targetBounds)
      + (layout.quality.totalLength + 52 * layout.quality.bends) / 100_000;
    if (objective(after) > objective(before)) objectiveFailures.push(`${id}: equal crossing objective ${objective(after).toFixed(5)} > ${objective(before).toFixed(5)}`);
  }
  const closeSegments = distance => routeIdsWithSubSpacingClearance([
    { id: "same-relation-a", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }] },
    { id: "same-relation-b", points: [{ x: 0, y: distance }, { x: 20, y: distance }] },
  ], 4);
  assert.deepEqual(closeSegments(4), [], `${id}: distinct sections in one relation may retain exactly 4 px clearance`);
  assert.deepEqual(closeSegments(3.99).sort(), ["same-relation-a", "same-relation-b"], `${id}: distinct sections in one relation below 4 px clearance are rejected`);
  console.log(`${id}: ${before ? `crossings ${before.quality.crossings} -> ${after.quality.crossings}; cost ${before.quality.routeCost} -> ${after.quality.routeCost}` : `crossings ${after.quality.crossings}; cost ${after.quality.routeCost}`}; bends ${after.quality.bends}; length ${after.quality.totalLength}; GPU batches ${afterRun.gpuExecution.calls}; elapsed ${afterRun.timing.actualElapsedMs.toFixed(1)} ms`);
}
assert.deepEqual(budgetFailures, [], `candidate serial runs must stay within 500 seconds: ${budgetFailures.join(", ")}`);
assert.deepEqual(objectiveFailures, [], `equal-crossing candidate must not worsen the B objective: ${objectiveFailures.join(", ")}`);
