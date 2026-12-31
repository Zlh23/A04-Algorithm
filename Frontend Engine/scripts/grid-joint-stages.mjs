import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditRouteContacts } from './grid-gpu-route-audit.mjs';
import { compactnessCost } from '../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts';
import { evaluateRoutes } from '../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts';
import { containerGroupBounds, geometryFor, indexGraph } from '../src/Algorithms/graph/freePortCore/freePortGeometry.ts';
import { DEFAULT_FREE_PORT_SPACING, freePortEdgeTargets, resolveFreePortGraph } from '../src/Algorithms/graph/freePortCore/freePortGraph.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'artifacts/grid-joint-stages/v1');
const oraclePath = resolve(root, 'artifacts/grid-joint-oracle/v1/native-019.json');
const solver = resolve(root, 'Backend Engine/Node Backend/grid_joint_gpu.py');
const oracle = JSON.parse(await readFile(oraclePath, 'utf8'));
const rawCase = oracle.cases.find(item => item.caseId === 'native-019-formal-b-legal');
if (!rawCase) throw new Error('native-019 formal B case is missing');
await mkdir(outDir, { recursive: true });

function run(file, args) {
  const result = spawnSync(file, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ${args.join(' ')} failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
}
function gpu(mode, output, input = oraclePath, extra = []) {
  run('python3', [solver, '--input', input, '--mode', mode, '--output', output, ...extra]);
}
async function read(path) { return JSON.parse(await readFile(path, 'utf8')); }
async function write(path, value) { await writeFile(path, JSON.stringify(value, null, 2) + '\n'); }

function independentB(layout, metadata) {
  const spacing = layout.spacing ?? metadata.spacing ?? DEFAULT_FREE_PORT_SPACING;
  const target = layout.targetBounds ?? metadata.targetBounds ?? { width: 700, height: 700 };
  const graph = { ...resolveFreePortGraph(oracle.sourceGraph, spacing), targetBounds: target };
  const positions = Object.fromEntries(layout.nodes.map(node => [node.id, { x: node.x, y: node.y }]));
  const groups = new Map();
  for (const port of layout.ports) { const ids = groups.get(port.groupId) ?? []; ids[port.order] = port.id; groups.set(port.groupId, ids); }
  const orders = Object.fromEntries(groups), sides = Object.fromEntries(layout.ports.map(port => [port.id, port.side]));
  const geometry = geometryFor(graph, indexGraph(graph, spacing), positions, orders, sides);
  const groupBounds = containerGroupBounds(graph, geometry.bounds, spacing);
  const routes = layout.routes.map(route => ({ id: route.relationId, points: route.points, ...(route.sections ? { sections: route.sections } : {}), ...(route.junctions ? { junctions: route.junctions } : {}) }));
  const evaluated = evaluateRoutes(graph, positions, spacing, orders, sides, geometry, groupBounds, routes);
  const extents = [
    ...Object.values(geometry.bounds).flatMap(box => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }]),
    ...Object.values(groupBounds).flatMap(box => [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }]),
    ...routes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points),
  ];
  const footprint = { width: Math.max(...extents.map(p => p.x)) - Math.min(...extents.map(p => p.x)) + 2 * spacing, height: Math.max(...extents.map(p => p.y)) - Math.min(...extents.map(p => p.y)) + 2 * spacing };
  footprint.area = footprint.width * footprint.height;
  const contacts = auditRouteContacts(routes.map(route => { const edge = graph.edges.find(item => item.id === route.id); return { id: route.id, sourcePortId: edge?.sourcePortId, targetPortId: edge ? freePortEdgeTargets(edge)[0] : undefined, points: route.points }; }));
  const crossingTerm = evaluated.crossings * 1_000_000, directionTerm = evaluated.directionPreferencePenalty * 1_200;
  const shape = compactnessCost(footprint.width, footprint.height, footprint.area, target);
  const lengthBendTerm = (evaluated.length + 52 * evaluated.bends) / 100_000;
  const legal = evaluated.hard.ok && evaluated.routesClearOfNodes && evaluated.nodesOutsideGroups;
  return { value: crossingTerm + directionTerm + shape + lengthBendTerm, terms: { crossings: evaluated.crossings, crossingTerm, directionPreferencePenalty: evaluated.directionPreferencePenalty, directionTerm, footprint, compactnessCost: shape, length: evaluated.length, bends: evaluated.bends, lengthBendTerm }, legal: { passed: legal, violations: evaluated.hard }, diagnostics: { crossings: evaluated.crossings, contacts: contacts.contactCount, overlaps: contacts.overlapCount, bends: evaluated.bends, length: evaluated.length, footprint } };
}
function compare(stage, layout, gpuScore, metadata) {
  const gpuFormalB = gpuScore.formalB ?? gpuScore;
  const gpuLegal = gpuScore.legal ?? gpuFormalB.legal;
  const independent = independentB(layout, metadata);
  const delta = Math.abs(independent.value - gpuFormalB.value);
  if (independent.legal.passed !== gpuLegal?.passed || delta > 1e-3) throw new Error(`${stage} GPU score disagrees with independent A04 B rescore: delta=${delta}, legal=${independent.legal.passed}/${gpuLegal?.passed}`);
  return { state: 'passed', independentValue: independent.value, gpuValue: gpuFormalB.value, absoluteDelta: delta, legal: independent.legal.passed, diagnostics: independent.diagnostics };
}
function stageEntry(stage, title, artifact, parent, metadata, extras = {}) {
  const winner = artifact.winner;
  const verification = winner ? compare(stage, winner.layout, winner.score, metadata) : null;
  const winningAttempt = winner ? artifact.attempts?.find(attempt => attempt.stageId === winner.stageId) : null;
  const parentLayout = artifact.baselineLayout;
  const nodeMoves = winner ? winner.layout.nodes.filter(node => { const before = parentLayout?.nodes.find(item => item.id === node.id); return before && (before.x !== node.x || before.y !== node.y || before.width !== node.width || before.height !== node.height); }).map(node => ({ id: node.id, from: parentLayout.nodes.find(item => item.id === node.id), to: node })) : [];
  const portMoves = winner ? winner.layout.ports.filter(port => { const before = parentLayout?.ports.find(item => item.id === port.id); return before && (before.x !== port.x || before.y !== port.y || before.side !== port.side || before.order !== port.order); }).map(port => ({ id: port.id, from: parentLayout.ports.find(item => item.id === port.id), to: port })) : [];
  const routeMoves = winner ? winner.layout.routes.filter(route => JSON.stringify(route.points) !== JSON.stringify(parentLayout?.routes.find(item => item.relationId === route.relationId)?.points)).map(route => route.relationId) : [];
  return { stage, title, parent, baselineLayout: artifact.baselineLayout, baselineScore: artifact.baselineScore, attempts: artifact.attempts ?? [], winner: winner ? { ...winner, move: winningAttempt?.move, addedConstraints: winningAttempt?.addedConstraints, receiverSlots: winningAttempt?.receiverSlots, routingMeta: winningAttempt?.routingMeta } : null, verification, changeSummary: { movedNodes: nodeMoves, movedPorts: portMoves, reroutedRelationIds: routeMoves }, limitations: artifact.limitations ?? [], ...extras };
}

const compressPath = resolve(outDir, 'native-019-compress.json');
const portsPoolPath = resolve(outDir, 'native-019-port-candidates.json');
const portsPath = resolve(outDir, 'native-019-port-receiver.json');
const reroutePath = resolve(outDir, 'native-019-reroute.json');
const jointInputPath = resolve(outDir, 'native-019-joint-input.json');
const jointPath = resolve(outDir, 'native-019-joint.json');

gpu('compress', compressPath, oraclePath, ['--case-id', rawCase.caseId]);
run('node', ['--experimental-strip-types', resolve(root, 'scripts/grid-joint-ports.mjs'), '--input', compressPath, '--output', portsPoolPath]);
gpu('ports', portsPath, portsPoolPath);
gpu('reroute', reroutePath, oraclePath, ['--case-id', rawCase.caseId, '--initial', portsPath]);
const reroute = await read(reroutePath);
if (!reroute.winner) throw new Error('reroute stage has no legal improving winner; joint stage cannot continue');
const jointInput = structuredClone(oracle);
jointInput.cases = [structuredClone(rawCase)];
jointInput.cases[0].layout = reroute.winner.layout;
jointInput.cases[0].score = reroute.winner.score;
await write(jointInputPath, jointInput);
gpu('joint', jointPath, jointInputPath, ['--case-id', rawCase.caseId]);

const compress = await read(compressPath), portsPool = await read(portsPoolPath), ports = await read(portsPath), joint = await read(jointPath);
const rawScore = independentB(rawCase.layout, rawCase.metadata);
const raw = { kind: 'grid-joint-stage/v1', stage: 'raw', sourceCaseId: rawCase.caseId, baselineLayout: null, baselineScore: null, attempts: [], winner: { stageId: rawCase.caseId, layout: rawCase.layout, score: { formalB: { ...rawCase.score.formalB, legal: { passed: rawScore.legal.passed, violations: rawScore.legal.violations }, diagnostics: rawScore.diagnostics } } }, limitations: ['Native-019 official B route candidate; no search was performed.'] };
const stages = [
  stageEntry('raw', '原始基线', raw, null, rawCase.metadata),
  stageEntry('compress', '固定拓扑全图压缩', compress, 'raw', rawCase.metadata),
  stageEntry('port-receiver', 'Port 四侧与接收占槽', ports, 'compress', rawCase.metadata, { receiverSlots: portsPool.receiverSlots, candidatePoolPath: 'artifacts/grid-joint-stages/v1/native-019-port-candidates.json', legalExample: portsPool.candidates.find(candidate => candidate.formalB.legal.passed && candidate.move.to === 'east') ?? null }),
  stageEntry('reroute', '逐交叉定向换路', reroute, 'port-receiver', rawCase.metadata),
  stageEntry('joint', '联合迭代再压缩', joint, 'reroute', rawCase.metadata),
];
const cache = { schemaVersion: 1, kind: 'grid-joint-stages/v1', createdAt: new Date().toISOString(), sourceGraph: oracle.sourceGraph, rawCase, targetBounds: rawCase.metadata.targetBounds, spacing: rawCase.metadata.spacing, stages, lineage: ['raw', 'compress', 'port-receiver', 'reroute', 'joint'], lineageVerified: true, gpuDevice: ports.device ?? joint.device };
const output = resolve(outDir, 'native-019-stages.json');
await write(output, cache);
console.log(JSON.stringify({ output, stages: stages.map(stage => ({ stage: stage.stage, parent: stage.parent, attempts: stage.attempts.length, winner: stage.winner?.stageId ?? null, score: stage.winner?.score?.formalB?.value ?? null, legal: stage.verification?.legal ?? null, independentDelta: stage.verification?.absoluteDelta ?? null })), portWinnerMove: stages[2].winner?.move, portReceiverSlots: stages[2].winner?.receiverSlots }, null, 2));
