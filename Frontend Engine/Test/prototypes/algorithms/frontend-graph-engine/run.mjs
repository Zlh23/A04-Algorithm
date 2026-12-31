import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildPrototypeInput } from "../../../../scripts/grid-gpu-prototype-input.mjs";
import { auditRouteContacts } from "../../../../scripts/grid-gpu-route-audit.mjs";
import { evaluatePlacement } from "../../../../scripts/grid-gpu-prototype-oracle.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const tAudit=auditRouteContacts([{id:"a",sourcePortId:"a-out",targetPortId:"a-in",points:[{x:0,y:0},{x:16,y:0}]},{id:"b",sourcePortId:"b-out",targetPortId:"b-in",points:[{x:8,y:0},{x:8,y:8}]}]);
assert.equal(tAudit.contactCount,1,"an unrelated endpoint/T contact must count");
const overlapAudit=auditRouteContacts([{id:"a",sourcePortId:"a-out",targetPortId:"a-in",points:[{x:0,y:0},{x:16,y:0}]},{id:"b",sourcePortId:"b-out",targetPortId:"b-in",points:[{x:4,y:0},{x:12,y:0}]}]);
assert.equal(overlapAudit.overlapCount,1,"collinear route overlap must count");
const input = await buildPrototypeInput();
assert.equal(input.grid.stepX, 8, "Node placement must use the 8px grid");
assert.equal(input.grid.stepY, 8, "Node placement must use the 8px grid");
assert.equal(input.grid.routePitch, 8, "Orthogonal route lattice must use the 8px grid");
assert.equal(input.inputContract, "native-free-port-graph-v1");
assert.equal(input.nodes.length, 8);
assert.equal(input.edges.length, 10);
assert.equal(input.groups.length, 1);
assert.equal(input.groups[0].id, "backend");
assert.equal(input.groups[0].memberNodeIndices.length, 2);
assert.equal(input.nodes.reduce((sum,node)=>sum+node.groups.reduce((count,group)=>count+group.portIds.length,0),0),20);
for (const edge of input.edges) {
  assert.equal(edge.sourceSide, "east", `${edge.id}: output side must be East`);
  assert.equal(edge.targetSide, "west", `${edge.id}: input side must be West`);
}

const result = JSON.parse(execFileSync("node", ["scripts/grid-gpu-prototype.mjs"], { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }));
assert.match(result.device, /NVIDIA GeForce RTX 3070 Laptop GPU/);
assert.equal(result.checks.endpointErrors, 0);
assert.equal(result.checks.diagonalSegments, 0);
assert.equal(result.checks.offGridPoints, 0);
assert.equal(result.checks.nodeOverlaps, 0);
assert.equal(result.checks.blockedSegments, 0);
assert.equal(result.checks.groupBoundaryClean, true);
assert.deepEqual(result.checks.groupViolations, []);
assert.equal(result.checks.metricErrors, 0);
assert.equal(result.checks.exactRouteContacts + result.checks.overlapConflicts, result.quality.crossings);
assert.equal(result.checks.measuredBends, result.quality.bends);
assert.equal(result.checks.measuredLength, result.quality.length);
assert.equal(result.inputContract, "native-free-port-graph-v1");
assert.equal(result.routes.length, 10);
assert.equal(result.routes.every(route => Number.isInteger(route.chosenOption)), true, "the returned GPU incumbent must include its route-choice state");
const resultCells=result.nodes.flatMap(node=>[(node.center.x-input.grid.originX)/input.grid.stepX,(node.center.y-input.grid.originY)/input.grid.stepY]);
const exactChoiceScore=evaluatePlacement(input,resultCells,undefined,result.routes.map(route=>route.chosenOption));
assert.equal(exactChoiceScore.valid,true);
assert.equal(exactChoiceScore.score,result.quality.score,"the whole incumbent route assignment must reproduce the GPU objective");
assert.ok(result.quality.crossings > 0, "native route contact audit must report actual crossings/contacts, never synthetic zero");
for (const point of result.routes.flatMap(route => route.points)) {
  assert.equal(Math.abs(point.x % 8), 0);
  assert.equal(Math.abs(point.y % 8), 0);
}

const cuda = await readFile(resolve(root, "Backend Engine/Node Backend/grid_gpu_prototype.cu"), "utf8");
const host = await readFile(resolve(root, "Backend Engine/Node Backend/grid_gpu_prototype.py"), "utf8");
assert.match(cuda, /__global__ void search/);
assert.match(cuda, /proposal=evaluate\(dims,edge,groupMembers,cell,nodes,edges,groupCount/);
assert.match(cuda, /Trace\* activeTrace/);
assert.match(cuda, /expf\(-delta\/temp\)/);
assert.match(cuda, /__global__ void reduceBest/);
assert.doesNotMatch(host, /for\s*\(\s*step\s+in\s+range/);
assert.match(host, /run\(kernel,values/);

const diagnosis = JSON.parse(execFileSync("node", ["--experimental-strip-types", "scripts/grid-gpu-prototype-diagnose.mjs"], { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }));
assert.equal(diagnosis.state, "passed", diagnosis.reason);
assert.equal(diagnosis.replayErrors, 0, "every winner-chain proposal and route option must match the independent oracle");
assert.equal(diagnosis.proposals, 2048);
assert.equal(diagnosis.routeMenuSearchComplete, true, "fixed-placement route-menu diagnostic must finish within its explicit state cap");
assert.ok(diagnosis.routeMenuBestCrossings < diagnosis.routeMenuGreedyCrossings, "the exact fixed-placement menu comparison must reveal whether sequential greedy leaves a better menu combination unused");
assert.equal(diagnosis.routeMoveProbe.baseline.crossings,17,"the known fixed-node greedy state must be reproduced on GPU");
assert.equal(diagnosis.routeMoveProbe.proposal.crossings,10,"the GPU route-choice proposal must reach the diagnosed lower-conflict assignment");
assert.equal(diagnosis.routeMoveProbe.proposal.accepted,true,"the full GPU objective must accept the downhill route proposal");
assert.equal(diagnosis.routeMoveProbe.proposal.score,10_006_368);
assert.ok(diagnosis.routeAccepted>0,"full search must accept single-edge route changes");
assert.ok(diagnosis.groupAccepted>0,"full search must accept conflict-component rip-up/reroute changes");
assert.ok(diagnosis.tracePath && diagnosis.summaryPath, "proposal trace and diagnosis summary must be persisted outside the formal Algorithm B cache");

console.log(JSON.stringify({ state: "passed", reason: "native 019 Port IDs/groups/labels, 8px grid, E/W contract, GPU-resident search, endpoint/group constraints, independent contact audit, reproducible SA replay and fixed-placement route-menu diagnostics passed", evidence: `${result.device}; crossings=${result.quality.crossings} (${result.checks.exactRouteContacts} contacts + ${result.checks.overlapConflicts} overlaps), bends=${result.quality.bends}, length=${result.quality.length}; diagnostic=${diagnosis.runId}, proposals=${diagnosis.proposals}, oracle mismatches=${diagnosis.replayErrors}, fixed-node greedy/menu=${diagnosis.routeMenuGreedyCrossings}/${diagnosis.routeMenuBestCrossings}` }));
