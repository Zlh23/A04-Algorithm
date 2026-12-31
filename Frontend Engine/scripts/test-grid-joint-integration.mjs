import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compactnessCost } from "../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts";
import { evaluateRoutes } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { DEFAULT_FREE_PORT_SPACING, freePortEdgeTargets, resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { containerGroupBounds, geometryFor, indexGraph, initialPortOrders } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const oraclePath = resolve(root, "artifacts/grid-joint-oracle/v1/native-019.json");
const nativePath = resolve(root, "Test/fixtures/superwork-backend-019.json");
const fixedPath = resolve(root, "Test/fixtures/grid-joint-fixed-topology.json");
const solver = resolve(root, "Backend Engine/Node Backend/grid_joint_gpu.py");
const temp = await mkdtemp(resolve(tmpdir(), "a04-grid-joint-"));
const checks = [];

function command(file, args) {
  const result = spawnSync(file, args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${file} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
}
async function gpu(input, caseId, mode) {
  const output = resolve(temp, `${checks.length}-${mode}.json`);
  const args = [solver, "--input", input, "--mode", mode, "--output", output];
  if (caseId) args.push("--case-id", caseId);
  command("python3", args);
  return JSON.parse(await readFile(output, "utf8"));
}
function near(actual, expected, label, eps = 1e-4) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= eps, `${label}: ${actual} != ${expected}`);
}
function violationCodes(e) {
  const out = [];
  if (!e.hard.pairwiseClear) out.push("node-spacing");
  if (!e.hard.laneClean) out.push("route-lane-clearance");
  if (!e.hard.portLabelsClean) out.push("port-label-overlap");
  if (!e.hard.outputSidesClean) out.push("output-port-side");
  if (!e.hard.orthogonal) out.push("non-orthogonal-route");
  if (!e.hard.routeEndpointsClean) out.push("route-endpoint-mismatch");
  if (!e.hard.groupBoundaryClean) out.push("group-boundary");
  if (!e.routesClearOfNodes) out.push("route-through-node");
  if (!e.nodesOutsideGroups) out.push("external-node-group-clearance");
  return out.sort();
}
function cpuScore(graphSource, layout) {
  const spacing = layout.spacing ?? DEFAULT_FREE_PORT_SPACING, target = layout.targetBounds ?? { width: 700, height: 700 };
  const graph = { ...resolveFreePortGraph(graphSource, spacing), targetBounds: target };
  const positions = Object.fromEntries(layout.nodes.map(n => [n.id, { x: n.x, y: n.y }]));
  const orderGroups = new Map();
  for (const p of layout.ports) { const ids = orderGroups.get(p.groupId) ?? []; ids[p.order] = p.id; orderGroups.set(p.groupId, ids); }
  const orders = Object.fromEntries(orderGroups), sides = Object.fromEntries(layout.ports.map(p => [p.id, p.side]));
  const geometry = geometryFor(graph, indexGraph(graph, spacing), positions, orders, sides), groups = containerGroupBounds(graph, geometry.bounds, spacing);
  const routes = layout.routes.map(r => ({ id: r.relationId, points: r.points, ...(r.sections ? { sections: r.sections } : {}) }));
  const e = evaluateRoutes(graph, positions, spacing, orders, sides, geometry, groups, routes);
  const all = [
    ...Object.values(geometry.bounds).flatMap(b => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height }]),
    ...Object.values(groups).flatMap(b => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height }]),
    ...routes.flatMap(r => r.sections?.flatMap(s => s.points) ?? r.points),
  ];
  const footprint = { width: Math.max(...all.map(p => p.x)) - Math.min(...all.map(p => p.x)) + 2 * spacing, height: Math.max(...all.map(p => p.y)) - Math.min(...all.map(p => p.y)) + 2 * spacing };
  footprint.area = footprint.width * footprint.height;
  const contacts = auditRouteContacts(routes.map(r => ({ id: r.id, sourcePortId: graph.edges.find(e => e.id === r.id)?.sourcePortId, targetPortId: freePortEdgeTargets(graph.edges.find(e => e.id === r.id))[0], points: r.points })));
  const crossingTerm = e.crossings * 1_000_000, directionTerm = e.directionPreferencePenalty * 1_200;
  const compact = compactnessCost(footprint.width, footprint.height, footprint.area, target), lengthBend = (e.length + 52 * e.bends) / 100_000;
  const violations = violationCodes(e);
  return { formalB: { value: crossingTerm + directionTerm + compact + lengthBend, terms: { crossings: e.crossings, crossingTerm, directionPreferencePenalty: e.directionPreferencePenalty, directionTerm, footprint, compactnessCost: compact, length: e.length, bends: e.bends, lengthBendTerm: lengthBend } }, legal: { passed: !violations.length, violations }, diagnostics: { crossings: e.crossings, contacts: contacts.contactCount, overlaps: contacts.overlapCount, bends: e.bends, length: e.length, footprint } };
}
function compareScore(actual, expected, label) {
  near(actual.formalB.value, expected.formalB.value, `${label}.value`);
  for (const k of ["crossings", "crossingTerm", "directionPreferencePenalty", "directionTerm", "compactnessCost", "length", "bends", "lengthBendTerm"]) near(actual.formalB.terms[k], expected.formalB.terms[k], `${label}.terms.${k}`);
  for (const k of ["width", "height", "area"]) near(actual.formalB.terms.footprint[k], expected.formalB.terms.footprint[k], `${label}.footprint.${k}`);
  assert.equal(actual.legal.passed, expected.legal.passed, `${label}.legal`);
  assert.deepEqual(actual.legal.violations.map(v => v.code).sort(), expected.legal.violations, `${label}.violations`);
  for (const k of ["crossings", "contacts", "overlaps", "bends", "length"]) near(actual.diagnostics[k], expected.diagnostics[k], `${label}.diagnostics.${k}`);
}
function apply(layout, binding, value) {
  if (binding.target === "nodes") {
    const n = layout.nodes.find(x => x.id === binding.ownerId), delta = value - n[binding.field];
    const oldPorts = new Set(layout.ports.filter(p => p.nodeId === n.id).map(p => `${p.x},${p.y}`));
    n[binding.field] = value; if (n.bounds) n.bounds[binding.field] += delta;
    for (const p of layout.ports.filter(x => x.nodeId === n.id)) p[binding.field] += delta;
    for (const r of layout.routes) for (const p of r.points) if (oldPorts.has(`${p.x},${p.y}`)) p[binding.field] += delta;
  } else if (binding.target === "ports") {
    const port = layout.ports.find(x => x.id === binding.ownerId), ox = port.x, oy = port.y; port[binding.field] = value;
    for (const r of layout.routes) if (r.sourcePortId === port.id || r.targetPortIds.includes(port.id)) for (const p of r.points) if (Math.abs(p.x - ox) < 1e-4 && Math.abs(p.y - oy) < 1e-4) p[binding.field] = value;
  } else {
    assert.equal(binding.target, "points");
    const r = layout.routes.find(x => x.relationId === binding.ownerId); r.points[binding.pointIndex][binding.field] = value;
  }
}
function enumerate(caseData) {
  const vars = caseData.search.variables, out = [];
  function visit(i, values) {
    if (i < vars.length) { for (const x of vars[i].values) visit(i + 1, [...values, x]); return; }
    const byId = Object.fromEntries(vars.map((v, j) => [v.id, values[j]]));
    const constraintsPassed = caseData.search.constraints.every(c => byId[c.to] - byId[c.from] >= c.minDelta - 1e-6);
    const layout = structuredClone(caseData.layout);
    if (constraintsPassed) for (const b of caseData.search.bindings) apply(layout, b, byId[b.variableId]);
    out.push({ signature: JSON.stringify(values), constraintsPassed, layout, score: constraintsPassed ? cpuScore(caseData.sourceGraph, layout) : null });
  }
  visit(0, []); return out;
}
function compareLayout(actual, expected, label) {
  assert.equal(actual.nodes.length, expected.nodes.length); assert.equal(actual.ports.length, expected.ports.length); assert.equal(actual.routes.length, expected.routes.length);
  for (let i = 0; i < expected.nodes.length; i++) { const a = actual.nodes[i], e = expected.nodes[i]; assert.equal(a.id, e.id); near(a.x, e.x, `${label} node ${i}.x`); near(a.y, e.y, `${label} node ${i}.y`); near(a.bounds.x, e.bounds.x, `${label} node ${i}.bounds.x`); near(a.bounds.y, e.bounds.y, `${label} node ${i}.bounds.y`); }
  for (let i = 0; i < expected.ports.length; i++) { const a = actual.ports[i], e = expected.ports[i]; assert.equal(a.id, e.id); near(a.x, e.x, `${label} port ${i}.x`); near(a.y, e.y, `${label} port ${i}.y`); }
  for (let i = 0; i < expected.routes[0].points.length; i++) { near(actual.routes[0].points[i].x, expected.routes[0].points[i].x, `${label} route ${i}.x`); near(actual.routes[0].points[i].y, expected.routes[0].points[i].y, `${label} route ${i}.y`); }
}

try {
  command(process.execPath, ["--experimental-strip-types", "scripts/grid-joint-oracle.mjs", "--output", "artifacts/grid-joint-oracle/v1/native-019.json"]);
  const oracle = JSON.parse(await readFile(oraclePath, "utf8")), nativeBytes = await readFile(nativePath), nativeGraph = JSON.parse(nativeBytes), fixedFixture = JSON.parse(await readFile(fixedPath, "utf8"));
  const hash = createHash("sha256").update(nativeBytes).digest("hex");
  assert.equal(oracle.kind, "grid-joint-oracle/v1"); assert.deepEqual(oracle.sourceGraph, nativeGraph); assert.equal(oracle.cases.length, 6);
  for (const c of oracle.cases) { assert.equal(c.source.fixturePath, "Test/fixtures/superwork-backend-019.json"); assert.equal(c.source.sha256, hash); assert.ok(c.layout.nodes.length && c.layout.ports.length && c.layout.routes.length); }
  const expectedViolation = new Map([["native-019-formal-b-legal", []], ["native-019-illegal-diagonal-route", ["non-orthogonal-route"]], ["native-019-illegal-endpoint-mismatch", ["route-endpoint-mismatch"]], ["native-019-illegal-group-boundary", ["group-boundary"]], ["native-019-illegal-node-overlap", ["node-spacing"]], ["native-019-illegal-collinear-overlap", ["route-lane-clearance"]]]);
  for (const c of oracle.cases) {
    const out = await gpu(oraclePath, c.caseId, "score"), actual = out.candidates[0].score, expected = c.score.formalB;
    assert.equal(out.device, c.metadata.device); near(actual.formalB.value, expected.value, `${c.caseId} total`);
    for (const k of ["crossings", "directionPreferencePenalty", "compactnessCost", "length", "bends"]) near(actual.formalB.terms[k], expected.terms[k], `${c.caseId} term ${k}`);
    assert.equal(actual.legal.passed, expected.legal.passed, `${c.caseId} legal`);
    assert.deepEqual(actual.legal.violations.map(v => v.code).sort(), expected.legal.violations.map(v => v.code).sort(), `${c.caseId} violation codes`);
    for (const k of ["crossings", "contacts", "overlaps", "bends", "length"]) near(actual.diagnostics[k], expected.diagnostics[k], `${c.caseId} diagnostic ${k}`);
    for (const code of expectedViolation.get(c.caseId)) assert.ok(actual.legal.violations.some(v => v.code === code), `${c.caseId} missing ${code}`);
    checks.push({ check: `native-score:${c.caseId}`, state: "passed", legal: actual.legal.passed });
  }
  const metricExpected = new Map([["clear", [0, 0, 0]], ["crossing", [1, 1, 0]], ["endpointContact", [1, 1, 0]], ["overlap", [0, 0, 1]]]);
  assert.equal(oracle.routeMetricFixtures.length, metricExpected.size);
  for (const f of oracle.routeMetricFixtures) {
    assert.deepEqual([f.observed.crossings, f.observed.contacts, f.observed.overlaps], metricExpected.get(f.caseId), `${f.caseId} route metric separation`);
    checks.push({ check: `route-metrics:${f.caseId}`, state: "passed", observed: f.observed });
  }

  const poisoned = structuredClone(oracle), poisonedCase = poisoned.cases.find(c => c.caseId === "native-019-formal-b-legal");
  poisonedCase.score.formalB.value = -123456789;
  for (const key of Object.keys(poisonedCase.score.formalB.terms)) poisonedCase.score.formalB.terms[key] = 987654321;
  poisonedCase.score.formalB.legal = { passed: false, violations: [{ code: "poisoned-oracle-answer" }] };
  poisonedCase.score.formalB.diagnostics = { crossings: 999, contacts: 999, overlaps: 999, bends: 999, length: 999 };
  const poisonedPath = resolve(temp, "poisoned.json"); await writeFile(poisonedPath, JSON.stringify(poisoned));
  const poisonedResult = await gpu(poisonedPath, poisonedCase.caseId, "score");
  compareScore(poisonedResult.candidates[0].score, cpuScore(poisoned.sourceGraph, poisonedCase.layout), "poisoned stored score");
  assert.ok(!JSON.stringify(poisonedResult).includes("poisoned-oracle-answer"));
  checks.push({ check: "score-ignores-precomputed-answer", state: "passed" });

  assert.equal(fixedFixture.kind, "grid-joint-fixed-topology-test/v1");
  const fixed = structuredClone(fixedFixture.case); fixed.kind = "grid-joint-oracle-case"; fixed.source = fixedFixture.source;
  assert.equal(fixed.source.sha256, hash); assert.equal(fixed.layout.nodes.length, 2); assert.equal(fixed.layout.routes.length, 1);
  assert.deepEqual([...new Set(fixed.search.bindings.map(b => b.target))].sort(), ["nodes", "points", "ports"]);
  const cpuAll = enumerate(fixed), cpuLegal = cpuAll.filter(x => x.constraintsPassed && x.score.legal.passed);
  assert.equal(cpuAll.length, 16, "tiny finite domain size"); assert.ok(cpuLegal.length > 0 && cpuLegal.length < cpuAll.length);
  const fixedInput = resolve(temp, "fixed.json"); await writeFile(fixedInput, JSON.stringify(fixed));
  const gpuAll = await gpu(fixedInput, null, "enumerate");
  assert.equal(gpuAll.attemptedCount, cpuAll.length); assert.equal(gpuAll.legalCount, cpuLegal.length, `GPU legal ${gpuAll.legalCount} != CPU legal ${cpuLegal.length}; GPU signatures ${gpuAll.candidates.map(c=>c.signature).join("|")}; CPU signatures ${cpuLegal.map(c=>c.signature).join("|")}`);
  const expected = new Map(cpuLegal.map(x => [x.signature, x])), actual = new Map(gpuAll.candidates.map(x => [x.signature, x]));
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), "GPU feasible states must equal CPU exhaustive enumeration");
  for (const [sig, e] of expected) { const a = actual.get(sig); assert.ok(a, `missing candidate ${sig}`); compareLayout(a.layout, e.layout, `candidate ${sig}`); compareScore(a.score, e.score, `candidate ${sig}`); }
  checks.push({ check: "fixed-topology-cpu-gpu-exhaustive", state: "passed", attemptedCount: gpuAll.attemptedCount, legalCount: gpuAll.legalCount, signatures: [...actual.keys()].sort() });

  const cycle = structuredClone(fixed); cycle.caseId = "grid-joint-positive-cycle";
  cycle.search.constraints = [
    { from: "target-port-x", to: "target-node-x", minDelta: 8 },
    { from: "target-node-x", to: "channel-start-x", minDelta: 8 },
    { from: "channel-start-x", to: "channel-end-x", minDelta: 8 },
    { from: "channel-end-x", to: "target-port-x", minDelta: 8 },
  ];
  const cycleCpu = enumerate(cycle); assert.equal(cycleCpu.length, 16); assert.ok(cycleCpu.every(x => !x.constraintsPassed));
  const cycleInput = resolve(temp, "cycle.json"); await writeFile(cycleInput, JSON.stringify(cycle));
  const cycleGpu = await gpu(cycleInput, null, "enumerate");
  assert.equal(cycleGpu.attemptedCount, 16, "attemptedCount is the theoretical domain cardinality");
  assert.equal(cycleGpu.expandedCount, 0, "positive-cycle propagation must reject before candidate expansion");
  assert.equal(cycleGpu.constraintPassingCount, 0); assert.equal(cycleGpu.scoredCount, 0);
  assert.equal(cycleGpu.legalCount, 0); assert.equal(cycleGpu.candidates.length, 0);
  checks.push({ check: "positive-cycle-rejected-before-expansion-or-scoring", state: "passed", theoreticalCount: cycleGpu.attemptedCount, expandedCount: cycleGpu.expandedCount, constraintPassingCount: cycleGpu.constraintPassingCount, scoredCount: cycleGpu.scoredCount, legalCount: cycleGpu.legalCount });

  const nativeCase = oracle.cases.find(c => c.caseId === "native-019-formal-b-legal");
  for (const stageName of ["compress", "reroute", "joint"]) {
    const stagePath = resolve(root, `artifacts/grid-joint-gpu/native-019-${stageName}-v1.json`);
    const stage = JSON.parse(await readFile(stagePath, "utf8"));
    assert.equal(stage.kind, "grid-joint-stage/v1"); assert.equal(stage.stage, stageName); assert.equal(stage.sourceCaseId, nativeCase.caseId);
    assert.equal(stage.winner.score.legal.passed, true, `${stageName} winner must pass B legality`);
    compareScore(stage.winner.score, cpuScore(oracle.sourceGraph, stage.winner.layout), `${stageName} winner CPU/GPU B`);
    const baselineLayout = stage.baselineLayout ?? nativeCase.layout;
    const baselineScore = { formalB: stage.baselineScore, legal: stage.baselineScore.legal, diagnostics: stage.baselineScore.diagnostics };
    compareScore(baselineScore, cpuScore(oracle.sourceGraph, baselineLayout), `${stageName} baseline CPU/GPU B`);
    let expanded = 0, scored = 0, legal = 0;
    for (const attempt of stage.attempts) {
      assert.ok(attempt.move && attempt.reasonCode, `${stageName} attempt must include move and disposition`);
      expanded += attempt.expandedCount; scored += attempt.scoredCount; legal += attempt.legalCount;
      if (attempt.legalCount) compareScore(attempt.score, cpuScore(oracle.sourceGraph, attempt.layout), `${stageName} accepted attempt ${attempt.stageId} CPU/GPU B`);
    }
    assert.equal(expanded, stage.attempts.length, `${stageName} expanded counters`);
    assert.equal(scored, stage.attempts.length, `${stageName} scored counters`);
    assert.equal(legal, stage.attempts.filter(a => a.score.legal.passed).length, `${stageName} legal counters`);
    checks.push({ check: `stage-cpu-gpu-geometry:${stageName}`, state: "passed", attempts: stage.attempts.length, expanded, scored, legal, winnerValue: stage.winner.score.formalB.value, winnerCrossings: stage.winner.score.diagnostics.crossings });
    for (const phase of stage.phaseResults ?? []) {
      assert.ok(phase.attemptCount > 0);
      compareScore(phase.winner.score, cpuScore(oracle.sourceGraph, phase.winner.layout), `${stageName}/${phase.stage} phase winner CPU/GPU B`);
    }
  }
  const stageCache = JSON.parse(await readFile(resolve(root, "artifacts/grid-joint-stages/v1/native-019-stages.json"), "utf8"));
  const cached = new Map(stageCache.stages.map(s => [s.stage, s]));
  assert.deepEqual(stageCache.stages.map(s => s.stage), ["raw", "compress", "port-receiver", "reroute", "joint"]);
  assert.equal(cached.get("compress").parentStage, "raw");
  assert.equal(cached.get("reroute").parentStage, "raw");
  assert.equal(cached.get("joint").parentStage, "raw");
  assert.equal(cached.get("port-receiver").parentStage, "joint");
  assert.deepEqual(cached.get("raw").winner.layout, nativeCase.layout);
  for (const key of ["compress", "reroute", "joint"]) {
    const producer = JSON.parse(await readFile(resolve(root, `artifacts/grid-joint-gpu/native-019-${key}-v1.json`), "utf8"));
    assert.deepEqual(cached.get(key).winner.layout, producer.winner.layout, `${key} cached winner geometry`);
    assert.deepEqual(cached.get(key).winner.score, producer.winner.score, `${key} cached winner score`);
  }
  assert.equal(cached.get("port-receiver").winner, undefined, "candidate pool is not a stage winner");
  assert.equal(cached.get("port-receiver").portReceiver.status, "candidate-pool-only");
  assert.deepEqual(cached.get("port-receiver").baselineLayout, JSON.parse(await readFile(resolve(root, "artifacts/grid-joint-gpu/native-019-joint-v1.json"), "utf8")).winner.layout, "Port candidate pool parent geometry");
  checks.push({ check: "stage-cache-lineage-and-winner-provenance", state: "passed", stages: stageCache.stages.map(s => ({ stage: s.stage, parentStage: s.parentStage ?? null, hasWinner: Boolean(s.winner) })) });

  const report = { schemaVersion: 1, kind: "grid-joint-independent-test-report/v1", fixtureSha256: hash, device: gpuAll.device, checks };
  const reportPath = resolve(root, "artifacts/grid-gpu-prototype/grid-joint-independent-test-report.json");
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ state: "passed", reportPath, device: report.device, checkCount: checks.length, checks }, null, 2));
} finally {
  await rm(temp, { recursive: true, force: true });
}
