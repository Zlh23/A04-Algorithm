import type { ResearchGraph } from "./model.ts";
import type { FreePortGraph } from "../Algorithms/graph/freePortCore/freePortTypes.ts";

export type ComparisonGraph = {
  graph: FreePortGraph;
  targetPortIds: Record<string, string>;
};

export function relationTargetKey(relationId: string, nodeId: string) {
  return `${relationId}\u0000${nodeId}`;
}

/** Build the exact Port/Node input contract used by B01's FreePortGraphCanvas. */
export function toComparisonGraph(graph: ResearchGraph): ComparisonGraph {
  if (graph.inputGraph) return { graph: graph.inputGraph, targetPortIds: {} };
  const targetsByNode = new Map(graph.nodes.map(node => [node.id, [] as Array<{ relationId: string; portId: string }> ]));
  const targetPortIds: Record<string, string> = {};
  for (const relation of graph.relations) if (relation.sourcePortId) for (const targetNodeId of relation.targetNodeIds) {
    const portId = `research-input:${encodeURIComponent(relation.id)}:${encodeURIComponent(targetNodeId)}`;
    targetPortIds[relationTargetKey(relation.id, targetNodeId)] = portId;
    targetsByNode.get(targetNodeId)?.push({ relationId: relation.id, portId });
  }

  const nodes = graph.nodes.map(node => {
    const groups = [];
    if (node.outputs.length) groups.push({
      id: `research-outputs:${encodeURIComponent(node.id)}`,
      portIds: node.outputs.map(port => port.id),
      portLabels: Object.fromEntries(node.outputs.map(port => [port.id, port.label])),
      order: "variable" as const,
      direction: "output" as const,
    });
    const inputs = targetsByNode.get(node.id) ?? [];
    if (inputs.length) groups.push({
      id: `research-inputs:${encodeURIComponent(node.id)}`,
      portIds: inputs.map(port => port.portId),
      portLabels: Object.fromEntries(inputs.map(port => [port.portId, "接收"])),
      order: "variable" as const,
      direction: "input" as const,
    });
    return {
      id: node.id,
      label: node.label ?? node.id,
      width: node.width,
      height: node.height,
      groups,
      ...(node.groupId ? { containerGroupId: node.groupId } : {}),
    };
  });

  const edges = graph.relations.map(relation => {
    const targetPortIdsForRelation = relation.targetNodeIds.map(nodeId => targetPortIds[relationTargetKey(relation.id, nodeId)]!);
    if (relation.sourcePortId) return {
      id: relation.id,
      ...(relation.label ? { label: relation.label } : {}),
      ...(relation.bidirectional ? { bidirectional: true } : {}),
      sourcePortId: relation.sourcePortId,
      ...(targetPortIdsForRelation.length > 1 ? { targetPortIds: targetPortIdsForRelation } : { targetPortId: targetPortIdsForRelation[0] }),
    };
    return {
      id: relation.id,
      ...(relation.label ? { label: relation.label } : {}),
      ...(relation.bidirectional ? { bidirectional: true } : {}),
      sourceNodeId: relation.sourceNodeId,
      ...(relation.targetNodeIds.length > 1 ? { targetNodeIds: relation.targetNodeIds } : { targetNodeId: relation.targetNodeIds[0] }),
    };
  });

  return {
    graph: {
      nodes,
      edges,
      ...(graph.group ? { containerGroups: [{ id: graph.group.id, label: "后端" }] } : {}),
    },
    targetPortIds,
  };
}

