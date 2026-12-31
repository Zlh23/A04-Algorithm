export type ResearchNode = {
  id: string;
  /** Short user-facing name. The stable ID remains the relationship key. */
  label?: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  groupId?: string;
  /** Visible output Ports. */
  outputs: Array<{ id: string; label: string }>;
};

export type ResearchRelation = {
  id: string;
  label?: string;
  sourceNodeId: string;
  /** Port ID for a visible sender, absent for Node→Node relations. */
  sourcePortId?: string;
  targetNodeIds: string[];
  bidirectional?: boolean;
};

export type ResearchGraph = {
  id: string;
  title?: string;
  nodes: ResearchNode[];
  relations: ResearchRelation[];
  group?: { id: string; padding: number };
  /** Exact FreePortGraph input for source fixtures that must retain declared Port IDs and groups. */
  inputGraph?: import("../Algorithms/graph/freePortCore/freePortTypes.ts").FreePortGraph;
  source?: string;
  spacing: number;
  targetBounds: { width: number; height: number };
};

