import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(root, "artifacts/grid-joint-oracle/v1/native-019.json");
const outputArg = process.argv.find((arg, index) => arg === "--output" || arg.startsWith("--output="));
const outputPath = outputArg
  ? resolve(root, outputArg.includes("=") ? outputArg.slice(outputArg.indexOf("=") + 1) : process.argv[process.argv.indexOf(outputArg) + 1])
  : resolve(root, "artifacts/grid-joint-rebuild/v1/native-019-pair.json");
const oracle = JSON.parse(await readFile(sourcePath, "utf8"));
if (oracle.kind !== "grid-joint-oracle/v1") throw new Error("expected a grid-joint-oracle/v1 wrapper");
const base = oracle.cases.find(testCase => testCase.caseId === "native-019-formal-b-legal");
if (!base?.score?.formalB?.legal?.passed) throw new Error("native-019 source case must pass the formal B legality oracle");
if (base.metadata.seed !== 90210 || base.metadata.gridPx !== 8) throw new Error("rebuild pair requires the frozen native-019 seed and 8px grid");

const EPS = 0.01;
const routeById = new Map(base.layout.routes.map(route => [route.relationId, route]));
const portById = new Map(base.layout.ports.map(port => [port.id, port]));
const nodeById = new Map(base.layout.nodes.map(node => [node.id, node]));
const routeAudits = auditRouteContacts(base.layout.routes.map(route => ({
  id: route.relationId,
  sourcePortId: route.sourcePortId,
  targetPortId: route.targetPortIds[0],
  points: route.points,
})));

function segmentsFor(route) {
  const sections = route.sections ?? [{ id: route.relationId, role: "trunk", points: route.points }];
  return sections.flatMap(section => section.points.slice(1).map((point, index) => ({
    relationId: route.relationId,
    sectionId: section.id ?? route.relationId,
    sectionRole: section.role ?? "trunk",
    pointIndex: index,
    a: section.points[index],
    b: point,
  })));
}
const segmentsByRoute = new Map(base.layout.routes.map(route => [route.relationId, segmentsFor(route)]));
const incidentNodeIds = relationId => {
  const route = routeById.get(relationId);
  return [...new Set([route.sourcePortId, ...route.targetPortIds]
    .map(portId => portById.get(portId)?.nodeId).filter(Boolean))].sort();
};
const eventList = [];
const lineSupport = new Map();

function dsuKey(relationId, sectionId, axis, pointIndex) { return `${relationId}\u0000${sectionId}\u0000${axis}\u0000${pointIndex}`; }
class DisjointSet {
  parent = new Map();
  add(key) { if (!this.parent.has(key)) this.parent.set(key, key); }
  find(key) { this.add(key); const parent = this.parent.get(key); if (parent === key) return key; const root = this.find(parent); this.parent.set(key, root); return root; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra); }
}
const dsu = { x: new DisjointSet(), y: new DisjointSet() };
const pointRecords = new Map();
for (const route of base.layout.routes) for (const segment of segmentsByRoute.get(route.relationId)) {
  const sections = route.sections ?? [{ id: route.relationId, role: "trunk", points: route.points }];
  const section = sections.find(item => (item.id ?? route.relationId) === segment.sectionId);
  const i = segment.pointIndex;
  for (const [axis, valueA, valueB] of [["x", segment.a.x, segment.b.x], ["y", segment.a.y, segment.b.y]]) {
    const left = dsuKey(route.relationId, segment.sectionId, axis, i);
    const right = dsuKey(route.relationId, segment.sectionId, axis, i + 1);
    dsu[axis].add(left); dsu[axis].add(right);
    pointRecords.set(left, { relationId: route.relationId, sectionId: segment.sectionId, pointIndex: i, axis, value: valueA });
    pointRecords.set(right, { relationId: route.relationId, sectionId: segment.sectionId, pointIndex: i + 1, axis, value: valueB });
    if (Math.abs(valueA - valueB) < EPS) dsu[axis].union(left, right);
  }
  void section;
}

function pointOnSegment(point, segment) {
  const horizontal = Math.abs(segment.a.y - segment.b.y) < EPS;
  if (horizontal) return Math.abs(point.y - segment.a.y) < EPS
    && point.x >= Math.min(segment.a.x, segment.b.x) - EPS && point.x <= Math.max(segment.a.x, segment.b.x) + EPS;
  return Math.abs(point.x - segment.a.x) < EPS
    && point.y >= Math.min(segment.a.y, segment.b.y) - EPS && point.y <= Math.max(segment.a.y, segment.b.y) + EPS;
}

function groupKeyForSegment(route, segment) {
  const horizontal = Math.abs(segment.a.y - segment.b.y) < EPS;
  const axis = horizontal ? "y" : "x";
  const rootKey = dsu[axis].find(dsuKey(route.relationId, segment.sectionId, axis, segment.pointIndex));
  return { axis, rootKey };
}

function addLineSupport(rootKey, axis, eventId, values = []) {
  const key = `${axis}\u0000${rootKey}`;
  const entry = lineSupport.get(key) ?? { key, axis, rootKey, eventIds: new Set(), channelValues: new Set(), pointBindings: [] };
  entry.eventIds.add(eventId);
  for (const value of values) if (Number.isFinite(value)) entry.channelValues.add(value);
  lineSupport.set(key, entry);
}

function floorGrid(value, gridPx) { return Math.floor(value / gridPx) * gridPx; }
function ceilGrid(value, gridPx) { return Math.ceil(value / gridPx) * gridPx; }

function alternativeChannels(segmentA, segmentB, spacing, gridPx) {
  const aHorizontal = Math.abs(segmentA.a.y - segmentA.b.y) < EPS;
  const bHorizontal = Math.abs(segmentB.a.y - segmentB.b.y) < EPS;
  if (aHorizontal === bHorizontal) return [];
  const horizontal = aHorizontal ? segmentA : segmentB;
  const vertical = aHorizontal ? segmentB : segmentA;
  const horizontalY = horizontal.a.y;
  const verticalX = vertical.a.x;
  const verticalMinY = Math.min(vertical.a.y, vertical.b.y);
  const verticalMaxY = Math.max(vertical.a.y, vertical.b.y);
  const horizontalMinX = Math.min(horizontal.a.x, horizontal.b.x);
  const horizontalMaxX = Math.max(horizontal.a.x, horizontal.b.x);
  return [
    { segment: horizontal, axis: "y", value: floorGrid(verticalMinY - spacing, gridPx), reason: "pass-below-perpendicular-segment-end" },
    { segment: horizontal, axis: "y", value: ceilGrid(verticalMaxY + spacing, gridPx), reason: "pass-above-perpendicular-segment-end" },
    { segment: vertical, axis: "x", value: floorGrid(horizontalMinX - spacing, gridPx), reason: "pass-left-of-perpendicular-segment-end" },
    { segment: vertical, axis: "x", value: ceilGrid(horizontalMaxX + spacing, gridPx), reason: "pass-right-of-perpendicular-segment-end" },
  ].filter(item => Math.abs(item.value - (item.axis === "x" ? item.segment.a.x : item.segment.a.y)) > EPS).map(item => ({
    ...item,
    baseValue: item.axis === "x" ? item.segment.a.x : item.segment.a.y,
    crossesEndpoint: true,
    horizontalY,
    verticalX,
  }));
}

for (const pair of routeAudits.pairs) {
  const routeA = routeById.get(pair.routeA), routeB = routeById.get(pair.routeB);
  const segmentsA = segmentsByRoute.get(pair.routeA), segmentsB = segmentsByRoute.get(pair.routeB);
  for (const point of pair.contacts) {
    const eventId = `contact:${pair.routeA}|${pair.routeB}@${point.x},${point.y}`;
    const hitsA = segmentsA.filter(segment => pointOnSegment(point, segment));
    const hitsB = segmentsB.filter(segment => pointOnSegment(point, segment));
    const candidateChannels = [];
    for (const a of hitsA) for (const b of hitsB) {
      for (const alternative of alternativeChannels(a, b, base.layout.spacing, base.metadata.gridPx)) {
        const route = alternative.segment.relationId === pair.routeA ? routeA : routeB;
        const segment = alternative.segment;
        const { axis, rootKey } = groupKeyForSegment(route, segment);
        addLineSupport(rootKey, axis, eventId, [alternative.value]);
        candidateChannels.push({ routeId: route.relationId, sectionId: segment.sectionId, axis, baseValue: alternative.baseValue, value: alternative.value, reason: alternative.reason });
      }
      for (const segment of [a, b]) {
        const route = segment.relationId === pair.routeA ? routeA : routeB;
        const { axis, rootKey } = groupKeyForSegment(route, segment);
        addLineSupport(rootKey, axis, eventId);
      }
    }
    eventList.push({ eventId, kind: "route-contact", routeIds: [pair.routeA, pair.routeB], point, segmentIndices: { [pair.routeA]: hitsA.map(segment => segment.pointIndex), [pair.routeB]: hitsB.map(segment => segment.pointIndex) }, nodeIds: [...new Set([...incidentNodeIds(pair.routeA), ...incidentNodeIds(pair.routeB)])].sort(), channelAlternatives: candidateChannels });
  }
  for (const overlap of pair.overlaps) {
    const eventId = `overlap:${pair.routeA}|${pair.routeB}:${JSON.stringify(overlap)}`;
    const participants = [...segmentsA, ...segmentsB].filter(segment => {
      const horizontal = Math.abs(segment.a.y - segment.b.y) < EPS;
      const segmentAxis = horizontal ? "horizontal" : "vertical";
      return segmentAxis === overlap.axis && (horizontal ? Math.abs(segment.a.y - overlap.fixed) < EPS : Math.abs(segment.a.x - overlap.fixed) < EPS)
        && Math.max(Math.min(segment.a.x, segment.b.x), overlap.lo) <= Math.min(Math.max(segment.a.x, segment.b.x), overlap.hi) + EPS;
    });
    for (const segment of participants) {
      const route = segment.relationId === pair.routeA ? routeA : routeB;
      const { axis, rootKey } = groupKeyForSegment(route, segment);
      addLineSupport(rootKey, axis, eventId, [overlap.axis === "horizontal" ? overlap.fixed : overlap.fixed]);
    }
    eventList.push({ eventId, kind: "route-overlap", routeIds: [pair.routeA, pair.routeB], overlap, nodeIds: [...new Set([...incidentNodeIds(pair.routeA), ...incidentNodeIds(pair.routeB)])].sort(), channelAlternatives: [] });
  }
}

function routeNodeObstructions() {
  const blockers = [];
  for (const route of base.layout.routes) {
    const terminalNodes = new Set(incidentNodeIds(route.relationId));
    for (const segment of segmentsByRoute.get(route.relationId)) for (const node of base.layout.nodes) {
      if (terminalNodes.has(node.id)) continue;
      const bounds = node.bounds, pad = base.layout.spacing;
      const left = bounds.x - pad, right = bounds.x + bounds.width + pad, top = bounds.y - pad, bottom = bounds.y + bounds.height + pad;
      const horizontal = Math.abs(segment.a.y - segment.b.y) < EPS;
      const intersects = horizontal
        ? segment.a.y > top + EPS && segment.a.y < bottom - EPS && Math.max(Math.min(segment.a.x, segment.b.x), left + EPS) < Math.min(Math.max(segment.a.x, segment.b.x), right - EPS)
        : segment.a.x > left + EPS && segment.a.x < right - EPS && Math.max(Math.min(segment.a.y, segment.b.y), top + EPS) < Math.min(Math.max(segment.a.y, segment.b.y), bottom - EPS);
      if (intersects) blockers.push({ relationId: route.relationId, nodeId: node.id, sectionId: segment.sectionId, pointIndex: segment.pointIndex, paddedBounds: { x: left, y: top, width: right - left, height: bottom - top } });
    }
  }
  return blockers;
}
const obstructionEvents = routeNodeObstructions();
for (const blocker of obstructionEvents) {
  const eventId = `node-obstruction:${blocker.relationId}|${blocker.nodeId}:${blocker.pointIndex}`;
  const route = routeById.get(blocker.relationId), segment = segmentsByRoute.get(blocker.relationId).find(item => item.sectionId === blocker.sectionId && item.pointIndex === blocker.pointIndex);
  const { axis, rootKey } = groupKeyForSegment(route, segment);
  addLineSupport(rootKey, axis, eventId);
  eventList.push({ eventId, kind: "route-node-obstruction", routeIds: [blocker.relationId], nodeIds: [blocker.nodeId], blocker });
}

const lines = [...lineSupport.values()].map(entry => {
  const records = [...dsu[entry.axis].parent.keys()].filter(key => dsu[entry.axis].find(key) === entry.rootKey).map(key => pointRecords.get(key)).filter(Boolean);
  const baseValue = records.reduce((sum, record) => sum + record.value, 0) / records.length;
  const routeIds = [...new Set(records.map(record => record.relationId))].sort();
  const endpointLocked = records.some(record => {
    const route = routeById.get(record.relationId);
    const section = route.sections?.find(item => (item.id ?? route.relationId) === record.sectionId) ?? { points: route.points };
    return record.pointIndex === 0 || record.pointIndex === section.points.length - 1;
  });
  const pointBindings = records.map(record => ({ variableId: "", target: "points", ownerId: record.relationId, sectionId: record.sectionId, pointIndex: record.pointIndex, field: record.axis }));
  const alternativeValues = [...entry.channelValues].filter(value => Math.abs(value - baseValue) > EPS).sort((a, b) => a - b);
  return { id: `line:${entry.axis}:${createHash("sha1").update(entry.rootKey).digest("hex").slice(0, 12)}`, kind: "shared-route-line", axis: entry.axis, baseValue, routeIds, eventIds: [...entry.eventIds].sort(), endpointLocked, alternativeValues, pointBindings };
});

const eventIdsForNodes = new Map(base.layout.nodes.map(node => [node.id, new Set()]));
for (const event of eventList) for (const nodeId of event.nodeIds ?? []) eventIdsForNodes.get(nodeId)?.add(event.eventId);
const nodeVariables = base.layout.nodes.flatMap(node => ["x", "y"].map(axis => {
  const id = `node:${createHash("sha1").update(node.id).digest("hex").slice(0, 12)}:${axis}`;
  return {
  id,
  kind: "node-coordinate",
  axis,
  baseValue: node[axis],
  nodeId: node.id,
  eventIds: [...eventIdsForNodes.get(node.id)].sort(),
  linkedPortIds: base.layout.ports.filter(port => port.nodeId === node.id).map(port => port.id),
  bindings: [{ variableId: id, target: "nodes", ownerId: node.id, field: axis }],
  candidateValues: [node[axis] - base.metadata.gridPx, node[axis], node[axis] + base.metadata.gridPx],
  };
}));

const lineVariables = lines.map(line => ({
  id: line.id,
  kind: line.kind,
  axis: line.axis,
  baseValue: line.baseValue,
  routeIds: line.routeIds,
  eventIds: line.eventIds,
  endpointLocked: line.endpointLocked,
  linkedPointCount: line.pointBindings.length,
  bindings: line.pointBindings.map(binding => ({ ...binding, variableId: line.id })),
  candidateValues: line.endpointLocked ? [line.baseValue] : [line.baseValue, ...line.alternativeValues],
}));

// Keep every Node coordinate as a singleton-capable variable so separation
// constraints can reference fixed neighbors as well as conflict-supported Nodes.
const candidates = [...nodeVariables, ...lineVariables].filter(variable => (variable.kind === "node-coordinate" || variable.eventIds.length > 0) && (!variable.endpointLocked || variable.kind === "node-coordinate"));
const maxVariables = 64, maxCandidateCount = 200_000;
const allCandidates = candidates.slice(0, maxVariables);
const eventSet = new Set(eventList.map(event => event.eventId));
const selected = [];
const selectedIds = new Set();
let candidateCount = 1;
let uncovered = new Set(eventSet);
function activeDomainSize(variable) { return Math.max(1, new Set(variable.candidateValues).size); }
function selectVariable(variable, reason) {
  if (selectedIds.has(variable.id)) return false;
  const domainSize = activeDomainSize(variable);
  if (candidateCount * domainSize > maxCandidateCount) return false;
  selected.push({ variableId: variable.id, domainSize, reason });
  selectedIds.add(variable.id);
  candidateCount *= domainSize;
  for (const eventId of variable.eventIds) uncovered.delete(eventId);
  return true;
}
for (const kind of ["node-coordinate", "shared-route-line"]) {
  const best = allCandidates.filter(variable => variable.kind === kind && variable.eventIds.length && activeDomainSize(variable) > 1)
    .sort((a, b) => b.eventIds.length / activeDomainSize(b) - a.eventIds.length / activeDomainSize(a) || a.id.localeCompare(b.id))[0];
  if (best) selectVariable(best, `ensure-${kind}-domain`);
}
while (uncovered.size) {
  const best = allCandidates.filter(variable => !selectedIds.has(variable.id) && activeDomainSize(variable) > 1)
    .map(variable => ({ variable, coverage: variable.eventIds.filter(eventId => uncovered.has(eventId)).length }))
    .filter(item => item.coverage > 0 && candidateCount * activeDomainSize(item.variable) <= maxCandidateCount)
    .sort((a, b) => b.coverage / activeDomainSize(b.variable) - a.coverage / activeDomainSize(a.variable) || b.coverage - a.coverage || a.variable.id.localeCompare(b.variable.id))[0];
  if (!best || !selectVariable(best.variable, "greedy-conflict-event-cover")) break;
}
const selectedVariableIds = new Set(selected.map(item => item.variableId));

const pairCase = (rebuildEnabled) => {
  const mode = rebuildEnabled ? "local-channel-and-node-rebuild-on" : "local-channel-and-node-rebuild-off";
  const variables = allCandidates.map(variable => {
    const canMove = rebuildEnabled && selectedVariableIds.has(variable.id);
    return { id: variable.id, values: canMove ? [...new Set(variable.candidateValues)] : [variable.baseValue], kind: variable.kind, axis: variable.axis, baseValue: variable.baseValue, eventIds: variable.eventIds };
  });
  const bindings = allCandidates.flatMap(variable => variable.bindings);
  const constraints = [];
  const nodeVariablesById = new Map(nodeVariables.map(variable => [variable.id, variable]));
  const nodeVar = (nodeId, axis) => nodeVariables.find(variable => variable.nodeId === nodeId && variable.axis === axis);
  for (let first = 0; first < base.layout.nodes.length; first += 1) for (let second = first + 1; second < base.layout.nodes.length; second += 1) {
    const a = base.layout.nodes[first], b = base.layout.nodes[second];
    const minX = (a.width + b.width) / 2 + 2 * base.layout.spacing;
    const minY = (a.height + b.height) / 2 + 2 * base.layout.spacing;
    const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
    const xSlack = dx - minX, ySlack = dy - minY;
    const axis = Math.max(xSlack, ySlack) === xSlack ? "x" : "y";
    const distance = axis === "x" ? dx : dy, minimum = axis === "x" ? minX : minY;
    if (distance + EPS < minimum) continue;
    const fromNode = (axis === "x" ? a[axis] : a[axis]) < (axis === "x" ? b[axis] : b[axis]) ? a : b;
    const toNode = fromNode === a ? b : a;
    const from = nodeVar(fromNode.id, axis), to = nodeVar(toNode.id, axis);
    if (from && to) constraints.push({ from: from.id, to: to.id, minDelta: minimum, reason: "preserve-baseline-node-separation-order" });
  }
  const search = {
    seed: base.metadata.seed,
    rebuildEnabled,
    mode,
    objective: "formal-Algorithm-B-loss-with-hard-legality",
    variables,
    bindings,
    constraints,
    localRebuild: {
      sourceCaseId: base.caseId,
      sameInitialState: true,
      fixedGraphTopology: true,
      fixedRoutePointCount: true,
      fixedNodeDimensions: true,
      nodeAndPortCoordinatesMayMove: rebuildEnabled,
      portAnchorsMoveWithTheirNode: true,
      lineChannelOrderMayChangeByMovingPastCrossingSegmentEnds: rebuildEnabled,
      sourceContacts: routeAudits.contactCount,
      sourceOverlaps: routeAudits.overlapCount,
      sourceOfficialCrossings: base.score.formalB.diagnostics.crossings,
      contactEvents: eventList,
      actualNodeObstructions: obstructionEvents,
      selectedVariables: selected,
      uncoveredConflictEventIds: [...uncovered].sort(),
      candidateCount,
      candidateLimit: maxCandidateCount,
      domainConstruction: "node coordinate alternatives are one native 8px cell either way; a shared route line uses the base channel and outward 8px-rounded channels beyond perpendicular conflict segment endpoints plus full route spacing; no conflict score or candidate winner is computed on CPU",
      topologyLimit: "this paired phase keeps relation graph and route-point count fixed; it can change the relative ordering of existing route channels but cannot add/remove relation edges or create new bend/branch points",
    },
  };
  return { ...structuredClone(base), caseId: `native-019-rebuild-${rebuildEnabled ? "on" : "off"}`, search };
};

const cases = [pairCase(false), pairCase(true)];
const pair = {
  schemaVersion: 1,
  kind: "grid-joint-rebuild-pair/v1",
  sourceGraph: oracle.sourceGraph,
  experiment: {
    sourceOracle: "artifacts/grid-joint-oracle/v1/native-019.json",
    sourceHash: base.source.sha256,
    sourceCaseId: base.caseId,
    seed: base.metadata.seed,
    device: base.metadata.device,
    gridPx: base.metadata.gridPx,
    spacing: base.metadata.spacing,
    targetBounds: base.metadata.targetBounds,
    protocol: "offline fixed-geometry conflict diagnostic; not a cold-start ALNS run",
    pairControls: "same native graph, initial node/Port/route geometry, seed, loss, hard checks, bindings and constraints; only conflict-supported domains expand when rebuildEnabled=true",
    noCpuWinnerSelection: true,
  },
  cases,
};
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(pair, null, 2)}\n`);
const report = {
  state: "prepared",
  outputPath,
  caseIds: cases.map(testCase => testCase.caseId),
  sameInitialLayout: JSON.stringify(cases[0].layout) === JSON.stringify(cases[1].layout),
  contactEvents: eventList.length,
  actualNodeObstructions: obstructionEvents.length,
  candidateVariables: allCandidates.length,
  activeVariables: selected,
  candidateCount,
  uncoveredConflictEventIds: [...uncovered].sort(),
  routePointCounts: Object.fromEntries(base.layout.routes.map(route => [route.relationId, route.points.length])),
  control: pair.experiment,
};
console.log(JSON.stringify(report));
