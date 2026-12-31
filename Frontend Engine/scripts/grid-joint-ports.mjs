import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { auditRouteContacts } from './grid-gpu-route-audit.mjs';
import { compactnessCost } from '../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts';
import { evaluateRoutes, routeGpuCandidateWithSides } from '../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts';
import { containerGroupBounds, geometryFor, indexGraph, nodePortOrderKey } from '../src/Algorithms/graph/freePortCore/freePortGeometry.ts';
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_HEIGHT, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, measureFreePortTextWidth, resolveFreePortGraph } from '../src/Algorithms/graph/freePortCore/freePortGraph.ts';

const basePath = resolve('artifacts/grid-joint-oracle/v1/native-019.json');
const inputOption = process.argv.find((arg, index) => arg === '--input' || arg.startsWith('--input='));
const inputPath = inputOption ? resolve(inputOption.includes('=') ? inputOption.slice(inputOption.indexOf('=') + 1) : process.argv[process.argv.indexOf(inputOption) + 1]) : null;
const outputOption = process.argv.find((arg, index) => arg === '--output' || arg.startsWith('--output='));
const outputPath = outputOption ? resolve(outputOption.includes('=') ? outputOption.slice(outputOption.indexOf('=') + 1) : process.argv[process.argv.indexOf(outputOption) + 1]) : resolve('artifacts/grid-joint-stages/v1/native-019-port-candidates.json');
const oracle = JSON.parse(await readFile(basePath, 'utf8'));
const rawCase = oracle.cases.find(item => item.caseId === 'native-019-formal-b-legal');
let base = rawCase;
let upstream = null;
if (inputPath) {
  upstream = JSON.parse(await readFile(inputPath, 'utf8'));
  const compressed = upstream.phaseResults?.find(item => item.stage === 'compress')?.winner ?? (upstream.stage === 'compress' ? upstream.winner : null);
  if (!compressed?.layout) throw new Error('Port stage input has no complete compress winner layout');
  base = { ...rawCase, layout: compressed.layout, score: compressed.score ?? upstream.baselineScore };
}
const graph = { ...resolveFreePortGraph(oracle.sourceGraph, DEFAULT_FREE_PORT_SPACING), targetBounds: base.metadata.targetBounds };
const spacing = base.metadata.spacing;
const positions = Object.fromEntries(base.layout.nodes.map(node => [node.id, { x: node.x, y: node.y }]));
const orders = Object.fromEntries(base.layout.ports.reduce((map, port) => { const list = map.get(port.groupId) ?? []; list[port.order] = port.id; map.set(port.groupId, list); return map; }, new Map()));
const sides = Object.fromEntries(base.layout.ports.map(port => [port.id, port.side]));
const index = indexGraph(graph, spacing);
const baseGeometry = geometryFor(graph, index, positions, orders, sides);
const baseGroupBounds = containerGroupBounds(graph, baseGeometry.bounds, spacing);
const baseRoutes = base.layout.routes.map(route => ({ ...route, id: route.relationId }));
const baseCandidate = evaluateRoutes(graph, positions, spacing, orders, sides, baseGeometry, baseGroupBounds, baseRoutes);
const baseRouteMap = new Map(baseRoutes.map(route => [route.id, route]));
const history = baseRoutes.flatMap(route => (route.sections ?? [{ points: route.points }]).flatMap(section => section.points.slice(1).map((point, index) => ({ routeId: route.id, a: section.points[index], b: point }))));
const receiverIds = [...new Set(graph.edges.flatMap(edge => freePortEdgeTargets(edge)))];
const receiverPort = receiverIds.find(id => index.nodeByPort.get(id)?.id === 'peer-environment:frontend');
const pool = new Map();

function create(candidate, move, addedRule, routingMeta) {
  const evaluated = evaluateRoutes(graph, candidate.positions, spacing, candidate.portOrders, candidate.sides, candidate.geometry, candidate.groupBounds, candidate.routes);
  const extents = [
    ...Object.values(candidate.geometry.bounds).flatMap(b => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height }]),
    ...Object.values(candidate.groupBounds).flatMap(b => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height }]),
    ...candidate.routes.flatMap(route => route.sections?.flatMap(section => section.points) ?? route.points),
  ];
  const footprint = { width: Math.max(...extents.map(p => p.x)) - Math.min(...extents.map(p => p.x)) + 2 * spacing, height: Math.max(...extents.map(p => p.y)) - Math.min(...extents.map(p => p.y)) + 2 * spacing };
  footprint.area = footprint.width * footprint.height;
  const compact = compactnessCost(footprint.width, footprint.height, footprint.area, base.metadata.targetBounds);
  const audits = auditRouteContacts(candidate.routes.map(route => { const edge = graph.edges.find(item => item.id === route.id); return { id: route.id, sourcePortId: edge?.sourcePortId, targetPortId: edge ? freePortEdgeTargets(edge)[0] : undefined, points: route.points }; }));
  const violations = [];
  const add = (code, entityIds = []) => violations.push({ code, entityIds });
  if (!evaluated.hard.pairwiseClear) add('node-spacing');
  if (!evaluated.hard.laneClean) add('route-lane-clearance', evaluated.laneViolationRoutes);
  if (!evaluated.hard.portLabelsClean) add('port-label-overlap', evaluated.hard.portLabelCollisions);
  if (!evaluated.hard.outputSidesClean) add('output-port-side');
  if (!evaluated.hard.orthogonal) add('non-orthogonal-route', evaluated.nonOrthogonalRoutes);
  if (!evaluated.hard.routeEndpointsClean) add('route-endpoint-mismatch', evaluated.hard.routeEndpointViolations);
  if (!evaluated.hard.groupBoundaryClean) add('group-boundary', evaluated.hard.groupBoundaryViolations);
  if (!evaluated.routesClearOfNodes) add('route-through-node', evaluated.nodeViolationRoutes);
  if (!evaluated.nodesOutsideGroups) add('external-node-group-clearance');
  const crossingTerm = evaluated.crossings * 1000000, directionTerm = evaluated.directionPreferencePenalty * 1200, lengthBendTerm = (evaluated.length + 52 * evaluated.bends) / 100000;
  const formalB = { source: 'A04 evaluateRoutes + compactnessCost (CPU reference; GPU winner not selected yet)', value: crossingTerm + directionTerm + compact + lengthBendTerm, terms: { crossings: evaluated.crossings, crossingTerm, directionPreferencePenalty: evaluated.directionPreferencePenalty, directionTerm, footprint, compactnessCost: compact, length: evaluated.length, bends: evaluated.bends, lengthBendTerm }, legal: { passed: !violations.length && evaluated.hard.ok && evaluated.routesClearOfNodes && evaluated.nodesOutsideGroups, violations }, diagnostics: { crossings: evaluated.crossings, contacts: audits.contactCount, overlaps: audits.overlapCount, bends: evaluated.bends, length: evaluated.length, footprint } };
  const nodes = graph.nodes.map(node => { const bounds = candidate.geometry.bounds[node.id], center = candidate.positions[node.id]; return { id: node.id, label: node.label ?? node.id, color: node.color, x: center.x, y: center.y, width: bounds.width, height: bounds.height, bounds, containerGroupId: node.containerGroupId ?? null }; });
  const ports = graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(id => ({ id, nodeId: node.id, groupId: group.id, side: candidate.sides[id], order: (candidate.portOrders[group.id] ?? group.portIds).indexOf(id), x: candidate.geometry.ports[id].x, y: candidate.geometry.ports[id].y }))));
  const labels = graph.nodes.flatMap(node => node.groups.filter(group => group.direction === 'output' && !isFreePortNodeEdgeAnchorGroup(group)).flatMap(group => group.portIds.map(portId => { const b = candidate.geometry.bounds[node.id], point = candidate.geometry.ports[portId], side = candidate.sides[portId], text = group.portLabels?.[portId] ?? portId, width = Math.min(b.width - 20, Math.max(40, measureFreePortTextWidth(text, FREE_PORT_OUTPUT_LABEL_FONT_SIZE) + 18)), x = side === 'north' || side === 'south' ? point.x : b.x + b.width / 2; return { id: `output-label:${portId}`, portId, text, bounds: { x: x - width / 2, y: point.y - FREE_PORT_OUTPUT_LABEL_HEIGHT / 2, width, height: FREE_PORT_OUTPUT_LABEL_HEIGHT } }; })));
  const layout = { nodes, ports, routes: candidate.routes.map(route => ({ relationId: route.id, sourcePortId: graph.edges.find(edge => edge.id === route.id)?.sourcePortId, targetPortIds: graph.edges.find(edge => edge.id === route.id) ? freePortEdgeTargets(graph.edges.find(edge => edge.id === route.id)) : [], points: route.points, ...(route.sections ? { sections: route.sections } : {}), ...(route.junctions ? { junctions: route.junctions } : {}) })), groups: Object.entries(candidate.groupBounds).map(([id, bounds]) => ({ id, bounds, memberNodeIds: graph.nodes.filter(node => node.containerGroupId === id).map(node => node.id) })), labels, targetBounds: base.metadata.targetBounds, spacing };
  const identity = createHash('sha1').update(JSON.stringify({ ports: layout.ports.map(p => [p.id, p.side, p.order, p.x, p.y]), routes: layout.routes.map(r => [r.relationId, r.points]) })).digest('hex');
  const slotPortId = move.slotPortId;
  const assignment = slotPortId ? { portId: slotPortId, nodeId: index.nodeByPort.get(slotPortId)?.id, side: candidate.sides[slotPortId], x: candidate.geometry.ports[slotPortId].x, y: candidate.geometry.ports[slotPortId].y, order: ports.find(port => port.id === slotPortId)?.order } : null;
  if (!pool.has(identity)) pool.set(identity, { candidateId: `port-${identity.slice(0, 12)}`, layout, formalB, move, addedConstraints: [addedRule], routingMeta, receiverSlots: { legal: formalB.legal.passed, violations: formalB.legal.violations, assignments: assignment ? [assignment] : [] } });
}

function tryCase(sideOverrides, orderOverrides, move, rule, candidatePositions = positions) {
  const context = { base: baseCandidate, release: new Set(), history, reused: 0 };
  const candidate = routeGpuCandidateWithSides(graph, candidatePositions, spacing, sideOverrides, orderOverrides, 'input-order', 0, undefined, {}, true, context);
  if (candidate?.hard.ok && candidate.routesClearOfNodes && candidate.nodesOutsideGroups) {
    const reroutedRouteIds = candidate.routes.filter(route => JSON.stringify(route.points) !== JSON.stringify(baseRouteMap.get(route.id)?.points)).map(route => route.id);
    create(candidate, move, rule, { strategy: 'reuse all routes with unchanged Port endpoints; reroute only relations whose endpoints moved', reusedRouteCount: context.reused, reroutedRouteIds });
  }
}

for (const portId of receiverIds) {
  const node = index.nodeByPort.get(portId), group = node?.groups.find(item => item.portIds.includes(portId));
  if (!group) continue;
  const allowed = group.direction === 'output' && !isFreePortNodeEdgeAnchorGroup(group) ? ['east', 'west'] : ['north', 'east', 'south', 'west'];
  for (const side of allowed) tryCase({ ...sides, [portId]: side }, orders, { kind: 'receiver-side', entityIds: [portId], from: sides[portId], to: side, slotPortId: portId }, { id: 'receiver-port-side-assignment', portId, allowedSides: allowed });
  if (group.order === 'variable') for (const otherId of group.portIds) if (otherId !== portId) {
    const order = [...(orders[group.id] ?? group.portIds)], a = order.indexOf(portId), b = order.indexOf(otherId);
    if (a < 0 || b < 0) continue;
    [order[a], order[b]] = [order[b], order[a]];
    tryCase(sides, { ...orders, [group.id]: order }, { kind: 'receiver-port-slot-swap', entityIds: [portId, otherId], from: a, to: b, slotPortId: portId }, { id: 'receiver-port-slot', portId, swappedWith: otherId, order });
  }
  if (group.direction === 'input') for (const sendGroup of node.groups.filter(item => item.direction === 'output' && item.order === 'variable')) {
    const sharedKey = nodePortOrderKey(node.id);
    const baseShared = node.groups.flatMap(item => orders[item.id] ?? item.portIds);
    for (const senderPortId of sendGroup.portIds) for (const otherId of sendGroup.portIds) if (otherId !== senderPortId) {
      const local = [...(orders[sendGroup.id] ?? sendGroup.portIds)], a = local.indexOf(senderPortId), b = local.indexOf(otherId);
      const shared = [...baseShared], sa = shared.indexOf(senderPortId), sb = shared.indexOf(otherId);
      if (a < 0 || b < 0 || sa < 0 || sb < 0) continue;
      [local[a], local[b]] = [local[b], local[a]];
      [shared[sa], shared[sb]] = [shared[sb], shared[sa]];
      const orderOverrides = { ...orders, [sendGroup.id]: local, [sharedKey]: shared };
      for (const senderSide of ['east', 'west']) {
        const sideOverrides = { ...sides, [portId]: 'east', [senderPortId]: senderSide };
        tryCase(sideOverrides, orderOverrides, { kind: 'receiver-east-sender-row-reorder', entityIds: [portId, senderPortId, otherId], slotPortId: portId, senderPortId, from: { receiver: sides[portId], senderSide: sides[senderPortId], senderOrder: a }, to: { receiver: 'east', senderSide, senderOrder: b } }, { id: 'receiver-east-occupies-sender-row', receiverPortId: portId, senderPortId, senderRowSwapWith: otherId, receiverSide: 'east', senderSide, sharedPortOrder: shared });
      }
    }
  }
}

// A concrete occupancy experiment: a receiver on East takes the first East
// row that a sending Port occupied in the base layout. Reorder that sender to
// the last existing row; its Port anchor, output label, and only its relations
// are regenerated by the local router context above.
for (const receiverId of receiverIds) {
  const node = index.nodeByPort.get(receiverId), receiverGroup = node?.groups.find(group => group.portIds.includes(receiverId));
  if (!node || receiverGroup?.direction !== 'input') continue;
  for (const sendGroup of node.groups.filter(group => group.direction === 'output' && group.order === 'variable')) {
    const baseOrder = [...(orders[sendGroup.id] ?? sendGroup.portIds)];
    for (const senderPortId of baseOrder) {
      const from = baseOrder.indexOf(senderPortId), to = baseOrder.length - 1;
      if (from < 0 || from === to) continue;
      const movedOrder = [...baseOrder]; movedOrder.splice(from, 1); movedOrder.splice(to, 0, senderPortId);
      const shared = node.groups.flatMap(group => group.id === sendGroup.id ? movedOrder : (orders[group.id] ?? group.portIds));
      const oldShared = node.groups.flatMap(group => orders[group.id] ?? group.portIds);
      const outputOrders = { ...orders, [sendGroup.id]: movedOrder, [nodePortOrderKey(node.id)]: shared };
      const targetRow = geometryFor(graph, index, positions, orders, sides).ports[senderPortId].y;
      const sideOverrides = { ...sides, [receiverId]: 'east' };
      const candidateProbe = (() => {
        const context = { base: baseCandidate, release: new Set(), history, reused: 0 };
        const value = routeGpuCandidateWithSides(graph, positions, spacing, sideOverrides, outputOrders, 'input-order', 0, undefined, {}, true, context);
        return value ? { value, context } : null;
      })();
      if (!candidateProbe) continue;
      const { value, context } = candidateProbe;
      if (!value.hard.ok || !value.routesClearOfNodes || !value.nodesOutsideGroups) continue;
      const movedFrom = baseCandidate.geometry.ports[senderPortId], movedTo = value.geometry.ports[senderPortId];
      const senderLabel = value.geometry.bounds[node.id];
      const move = { kind: 'receiver-east-occupies-sender-row', entityIds: [receiverId, senderPortId], slotPortId: receiverId, senderPortId, occupiedRow: { y: targetRow, originalSenderPortId: senderPortId }, senderPortBefore: movedFrom, senderPortAfter: movedTo, senderLabelAfterCenter: { x: senderLabel.x + senderLabel.width / 2, y: movedTo.y } };
      const reroutedRouteIds = value.routes.filter(route => JSON.stringify(route.points) !== JSON.stringify(baseRouteMap.get(route.id)?.points)).map(route => route.id);
      create(value, move, { id: 'receiver-east-occupies-sender-row', receiverPortId: receiverId, senderPortId, senderOrderFrom: from, senderOrderTo: to, receiverSide: 'east' }, { strategy: 'reuse all routes with unchanged Port endpoints; reroute only relations whose endpoints moved', reusedRouteCount: context.reused, reroutedRouteIds });
    }
  }
}

// Move the two backend Nodes together across their existing Group to test the
// strongest sender-row occupancy case without moving unrelated Nodes. The
// receiving task-status Port becomes East row 0; an existing sending Port on
// the same Node is reordered from row 0 to the final row.
const domainNode = graph.nodes.find(node => node.id === 'domain:project-data');
const validationNode = graph.nodes.find(node => node.id === 'domain:project-validation');
const taskStatusPort = domainNode?.groups.flatMap(group => group.portIds).find(id => id.includes('call%3Atask-test-status%3Aproject-data'));
if (domainNode && validationNode && taskStatusPort) {
  const movedPositions = { ...positions, [domainNode.id]: { ...positions[domainNode.id], x: positions[validationNode.id].x }, [validationNode.id]: { ...positions[validationNode.id], x: positions[domainNode.id].x } };
  const outputGroup = domainNode.groups.find(group => group.direction === 'output' && group.order === 'variable');
  if (outputGroup) for (const senderPortId of outputGroup.portIds) {
    const order = [...(orders[outputGroup.id] ?? outputGroup.portIds)], from = order.indexOf(senderPortId), to = order.length - 1;
    if (from < 0 || from === to) continue;
    order.splice(from, 1); order.splice(to, 0, senderPortId);
    const shared = domainNode.groups.flatMap(group => group.id === outputGroup.id ? order : (orders[group.id] ?? group.portIds));
    const movedOrders = { ...orders, [outputGroup.id]: order, [nodePortOrderKey(domainNode.id)]: shared };
    tryCase({ ...sides, [taskStatusPort]: 'east' }, movedOrders, { kind: 'right-receiver-occupies-sender-row-with-local-node-swap', entityIds: [taskStatusPort, senderPortId, domainNode.id, validationNode.id], slotPortId: taskStatusPort, senderPortId, nodePositionsBefore: { [domainNode.id]: positions[domainNode.id], [validationNode.id]: positions[validationNode.id] }, nodePositionsAfter: { [domainNode.id]: movedPositions[domainNode.id], [validationNode.id]: movedPositions[validationNode.id] }, senderOrderFrom: from, senderOrderTo: to }, { id: 'receiver-east-occupies-sender-row', receiverPortId: taskStatusPort, senderPortId, receiverSide: 'east', senderOrderFrom: from, senderOrderTo: to, changedNodeIds: [domainNode.id, validationNode.id] }, movedPositions);
  }
}

for (const receiverId of receiverIds) {
  const node = index.nodeByPort.get(receiverId), inputGroup = node?.groups.find(group => group.portIds.includes(receiverId));
  if (!node || inputGroup?.direction !== 'input') continue;
  for (const sendGroup of node.groups.filter(group => group.direction === 'output' && group.order === 'variable')) for (const senderPortId of sendGroup.portIds) {
    const order = [...(orders[sendGroup.id] ?? sendGroup.portIds)], from = order.indexOf(senderPortId), to = order.length - 1;
    if (from < 0 || from === to) continue;
    order.splice(from, 1); order.splice(to, 0, senderPortId);
    const shared = node.groups.flatMap(group => group.id === sendGroup.id ? order : (orders[group.id] ?? group.portIds));
    const orderOverrides = { ...orders, [sendGroup.id]: order, [nodePortOrderKey(node.id)]: shared };
    tryCase({ ...sides, [receiverId]: 'east' }, orderOverrides, { kind: 'receiver-east-occupies-sender-row', entityIds: [receiverId, senderPortId], slotPortId: receiverId, senderPortId, senderOrderFrom: from, senderOrderTo: to }, { id: 'receiver-east-occupies-sender-row', receiverPortId: receiverId, senderPortId, receiverSide: 'east', senderOrderFrom: from, senderOrderTo: to });
  }
}

const candidates = [...pool.values()];
const frontEast = candidates.find(item => item.move.slotPortId === receiverPort && item.formalB.legal.passed && item.receiverSlots.assignments.some(value => value.side === 'east'));
const result = { schemaVersion: 1, kind: 'grid-joint-port-candidates/v1', sourceGraph: oracle.sourceGraph, sourceCaseId: base.caseId, source: base.source, upstream: inputPath ? { path: inputPath, kind: upstream.kind, stage: upstream.stage ?? 'compress-phase' } : null, metadata: base.metadata, baselineLayout: base.layout, baselineScore: base.score.formalB, candidateCount: candidates.length, candidates, receiverSlots: { ruleId: 'receiver-port-side-assignment', description: 'Receiving Port may occupy any allowed boundary side and participates in actual port-order slot geometry, labels, anchors, and rerouted relations.', frontendEastPortId: receiverPort ?? null, frontendEastLegalCandidate: frontEast?.candidateId ?? null, cpuReferencesOnly: true, gpuWinnerSelectionPending: true }, limitations: ['Candidates are routed and checked by the official A04 CPU router; CPU does not select a winner.', 'GPU batch scoring and winner reduction are required before a candidate becomes the stage winner.', 'Graph relation IDs are preserved; candidate route geometry and Port slot assignments may change.'] };
await writeFile(outputPath, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ outputPath, candidateCount: candidates.length, legalCount: candidates.filter(item => item.formalB.legal.passed).length, receiverPort, frontendEastLegalCandidate: result.receiverSlots.frontendEastLegalCandidate }, null, 2));
