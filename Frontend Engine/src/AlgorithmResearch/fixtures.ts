import type { ResearchGraph, ResearchNode, ResearchRelation } from "./model.ts";
import moducutFixture from "../../Test/fixtures/moducut-windows-backend.json" with { type: "json" };
import superworkBackendFixture from "../../Test/fixtures/superwork-backend-019.json" with { type: "json" };
import cursorBridgeFixture from "../../Test/fixtures/cursor-bridge-group-boundary.json" with { type: "json" };
import runtimeServiceFixture from "../../Test/fixtures/runtime-service-fanout.json" with { type: "json" };
import type { FreePortGraph } from "../Algorithms/graph/freePortCore/freePortTypes.ts";

const SPACING = 8;
const TARGET_BOUNDS = { width: 700, height: 700 };

function graph(id: string, nodes: ResearchNode[], relations: ResearchRelation[], group?: ResearchGraph["group"]): ResearchGraph {
  return {
    id,
    nodes,
    relations,
    ...(group ? { group } : {}),
    spacing: SPACING,
    targetBounds: { ...TARGET_BOUNDS },
  };
}

type ExistingFixture = {
  nodes: Array<{ id: string; width: number; height: number; label?: string; groups?: Array<{ direction: string; portIds: string[]; portLabels?: Record<string, string> }>; containerGroupId?: string }>;
  edges: Array<{ id: string; label?: string; bidirectional?: boolean; sourcePortId?: string; targetPortId?: string; targetPortIds?: string[]; sourceNodeId?: string; targetNodeId?: string }>;
  containerGroups: Array<{ id: string }>;
};

const nodeLabels: Record<string, string> = {
  "domain:application-logging": "日志",
  "domain:media-library": "媒体库",
  "domain:playback-session": "播放",
  "domain:project-core": "项目",
  "domain:timeline-engine": "时间线",
  "peer-environment:linux-frontend": "前端",
  "peer-environment:windows-effects": "效果",
  "environment:agent": "Agent",
  "environment:backend": "Backend",
  "external-environment:external-agent": "Agent 服务",
  "external-environment:project-test-runner": "测试服务",
  "environment:frontend": "Frontend",
  "external-environment:github-history-provider": "GitHub",
  "external-environment:project-embedding-provider": "Embedding",
  "external-environment:021-fae": "FAE",
  "domain:project-data": "项目数据",
  "domain:project-validation": "项目校验",
  "peer-external-environment:external-agent": "外部代理",
  "peer-external-environment:project-test-runner": "测试服务",
  "peer-environment:frontend": "前端",
  "peer-external-environment:github-history-provider": "GitHub 历史",
  "peer-external-environment:project-embedding-provider": "Embedding",
  "peer-external-environment:021-fae": "FAE",
  "domain:cursor-chat-control": "对话控制",
  "domain:diagnostics-and-viewer": "诊断与日志",
  "domain:task-lifecycle": "任务生命周期",
  "peer-external-environment:mcp-client": "MCP 客户端",
  "peer-external-environment:viewer-browser": "浏览器",
  "peer-external-environment:cursor-desktop": "Cursor",
};

const portLabels: Array<[string, string]> = [
  ["application-log-http-api", "日志 API"],
  ["application-log-write", "日志写入"],
  ["subtitle-document-operations", "字幕"],
  ["media-library-http-api", "媒体 API"],
  ["media-catalog-operations", "媒体目录"],
  ["playback-session-http-api", "播放 API"],
  ["project-http-api", "项目 API"],
  ["media-engine-operations", "媒体引擎"],
  ["effect-provider-operations", "效果"],
];

function shortPortLabel(portId: string): string {
  return portLabels.find(([suffix]) => portId.endsWith(suffix))?.[1] ?? "发送";
}

function convertExistingFixture(id: string, input: ExistingFixture, source: string): ResearchGraph {
  const nodes: ResearchNode[] = input.nodes.map(node => ({
    id: node.id,
    label: nodeLabels[node.id] ?? node.id,
    width: node.width,
    height: node.height,
    minWidth: node.width,
    minHeight: node.height,
    ...(node.containerGroupId ? { groupId: node.containerGroupId } : {}),
    outputs: (node.groups ?? []).filter(group => group.direction === "output").flatMap(group => group.portIds.map(portId => ({ id: portId, label: group.portLabels?.[portId] ?? shortPortLabel(portId) }))),
  }));
  const relations: ResearchRelation[] = input.edges.map(edge => {
    const targetNodeIds = edge.targetPortIds?.map(portId => input.nodes.find(node => node.groups?.some(group => group.portIds.includes(portId)))?.id)
      ?? (edge.targetPortId ? [input.nodes.find(node => node.groups?.some(group => group.portIds.includes(edge.targetPortId!)))?.id] : [edge.targetNodeId]);
    if (targetNodeIds.some(target => !target)) throw new Error(`Fixture ${id} edge ${edge.id} references an unknown target.`);
    return {
      id: edge.id,
      ...(edge.label ? { label: edge.label } : {}),
      sourceNodeId: edge.sourcePortId ? input.nodes.find(node => node.groups?.some(group => group.portIds.includes(edge.sourcePortId!)))!.id : edge.sourceNodeId!,
      ...(edge.sourcePortId ? { sourcePortId: edge.sourcePortId } : {}),
      targetNodeIds: targetNodeIds as string[],
      ...(edge.bidirectional ? { bidirectional: true } : {}),
    };
  });
  const title = ({
    "moducut-windows-backend": "ModuCut",
    "superwork-backend-019": "Superwork Backend",
    "cursor-bridge-group-boundary": "Cursor Bridge",
  } as Record<string, string>)[id] ?? id;
  return { ...graph(id, nodes, relations, input.containerGroups[0] ? { id: input.containerGroups[0].id, padding: 16 } : undefined), title, source };
}

export const realResearchGraphs = [
  convertExistingFixture("moducut-windows-backend", moducutFixture as ExistingFixture, "Test/fixtures/moducut-windows-backend.json · 024 ModuCut Windows Backend"),
  convertExistingFixture("superwork-backend-019", superworkBackendFixture as ExistingFixture, "Test/fixtures/superwork-backend-019.json · 019 Superwork Backend"),
  convertExistingFixture("cursor-bridge-group-boundary", cursorBridgeFixture as ExistingFixture, "Test/fixtures/cursor-bridge-group-boundary.json · Cursor Bridge project graph"),
] as const;

const runtimeGraph = runtimeServiceFixture as FreePortGraph;
const runtimeNodeByPort = new Map(runtimeGraph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, node.id] as const))));
const runtimeServiceResearchGraph: ResearchGraph = {
  id: "runtime-service-fanout",
  title: "Application Runtime",
  nodes: runtimeGraph.nodes.map(node => ({
    id: node.id,
    label: node.label ?? node.id,
    width: node.width,
    height: node.height,
    minWidth: node.width,
    minHeight: node.height,
    ...(node.containerGroupId ? { groupId: node.containerGroupId } : {}),
    outputs: node.groups.filter(group => group.direction === "output").flatMap(group => group.portIds.map(portId => ({
      id: portId,
      label: group.portLabels?.[portId] ?? portId,
    }))),
  })),
  relations: runtimeGraph.edges.map(edge => {
    const sourcePortId = "sourcePortId" in edge ? edge.sourcePortId : undefined;
    const targetPortIds = ("targetPortIds" in edge ? edge.targetPortIds : undefined)
      ?? ("targetPortId" in edge && edge.targetPortId ? [edge.targetPortId] : []);
    const sourceNodeId = sourcePortId ? runtimeNodeByPort.get(sourcePortId) : "sourceNodeId" in edge ? edge.sourceNodeId : undefined;
    return {
      id: edge.id,
      ...(edge.label ? { label: edge.label } : {}),
      sourceNodeId: sourceNodeId ?? "",
      ...(sourcePortId ? { sourcePortId } : {}),
      targetNodeIds: targetPortIds.map(portId => runtimeNodeByPort.get(portId) ?? ""),
      ...(edge.bidirectional ? { bidirectional: true } : {}),
    };
  }),
  group: runtimeGraph.containerGroups?.[0] ? { id: runtimeGraph.containerGroups[0].id, padding: 16 } : undefined,
  inputGraph: runtimeGraph,
  source: "Test/fixtures/runtime-service-fanout.json · user attachment 已粘贴的文本.txt, free-port-graph-debug/v1 input (11 Nodes, 8 Relations, Runtime Group); attached v11 layout is not reused",
  spacing: SPACING,
  targetBounds: { width: 700, height: 700 },
};

/** Four graph fixtures: three project graphs and one exact user-provided Runtime graph input. */
export const researchGraphs = [...realResearchGraphs, runtimeServiceResearchGraph];
