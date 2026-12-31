import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultFixture = resolve(root, "Test/fixtures/superwork-backend-019.json");

export async function buildGridStructuralInput(fixturePath = defaultFixture) {
  const rawBytes = await readFile(fixturePath);
  const source = JSON.parse(rawBytes.toString("utf8"));
  const portOwner = new Map();
  const portLocal = new Map();
  const nodes = source.nodes.map((node, index) => {
    let outputCount = 0;
    let inputCount = 0;
    let outputOrdinal = 0;
    let inputOrdinal = 0;
    const ports = [];
    for (const group of node.groups) {
      for (const portId of group.portIds) {
        const directionOrdinal = group.direction === "output" ? outputOrdinal++ : inputOrdinal++;
        const record = { id: portId, groupId: group.id, direction: group.direction, ordinal: ports.length, directionOrdinal, label: group.portLabels?.[portId] ?? "" };
        ports.push(record);
        portOwner.set(portId, index);
        portLocal.set(portId, record);
        if (group.direction === "output") outputCount++;
        else inputCount++;
      }
    }
    return { id: node.id, label: node.label ?? node.id, width: node.width, height: node.height, containerGroupId: node.containerGroupId ?? null, outputCount, inputCount, ports };
  });
  const edges = [];
  for (const relation of source.edges) {
    if (relation.targetPortIds) throw new Error(`Grid structural input requires single-target edges; ${relation.id} is fanout.`);
    const target = relation.targetPortId;
    const sourceNode = portOwner.get(relation.sourcePortId);
    const targetNode = portOwner.get(target);
    if (sourceNode === undefined || targetNode === undefined) throw new Error(`Unbound Port in relation ${relation.id}.`);
    const sourcePort = portLocal.get(relation.sourcePortId);
    const targetPort = portLocal.get(target);
    edges.push({ id: relation.id, label: relation.label ?? relation.id, sourcePortId: relation.sourcePortId, targetPortId: target, sourceNode, targetNode, sourcePortOrdinal: sourcePort.directionOrdinal, sourcePortCount: nodes[sourceNode].outputCount, targetPortOrdinal: targetPort.directionOrdinal, targetPortCount: nodes[targetNode].inputCount, sourcePortDirection: sourcePort.direction, targetPortDirection: targetPort.direction });
  }
  const groups = (source.containerGroups ?? []).map(group => ({ id: group.id, label: group.label ?? group.id, memberNodeIndices: nodes.flatMap((node, index) => node.containerGroupId === group.id ? [index] : []) }));
  return {
    contract: "grid-structural-v1",
    fixture: resolve(fixturePath).startsWith(root) ? resolve(fixturePath).slice(root.length + 1) : resolve(fixturePath),
    fixtureSha256: createHash("sha256").update(rawBytes).digest("hex"),
    grid: { pitch: 8, softTargetWidth: 700, softTargetHeight: 700, routeStub: 8, groupPadding: 16, groupHeader: 26 },
    nodes,
    edges,
    groups,
  };
}
