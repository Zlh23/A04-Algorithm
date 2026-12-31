import type { CandidateGeometry } from "../algorithmGpu/gpuFinalRouter.ts";
import type { PortPoint, PortRoute } from "../freePortCore/routeGeometry.ts";
import type { FreePortLayout, FreePortRoutedGraph, FreePortSide, FreePortTargetBounds } from "../freePortCore/freePortTypes.ts";

export type CProposal = {
  positions?: Record<string, PortPoint>;
  portOrders?: Record<string, string[]>;
  sides?: Record<string, FreePortSide>;
  /** Complete route set proposal; B's exact geometry validator must approve it. */
  routes?: PortRoute[];
};

export type CContext = {
  iteration: number;
  spacing: number;
  targetBounds: FreePortTargetBounds;
  previouslyUsedOperationIds: ReadonlySet<string>;
};

export type COperation = {
  id: string;
  reason: string;
  apply: (state: CandidateGeometry, graph: FreePortRoutedGraph, context: CContext) => CProposal | null;
};

export type CStep = {
  iteration: number;
  operationId: string;
  reason: string;
  accepted: boolean;
  acceptanceReason: string;
  changedIds: string[];
  beforeLoss: number;
  afterLoss: number | null;
  proposalGenerationMs: number;
  elapsedMs: number;
  before: CandidateGeometry;
  proposed: CProposal;
  after: CandidateGeometry | null;
};

export type CRunResult = {
  initial: CandidateGeometry;
  best: CandidateGeometry;
  initialLoss: number;
  bestLoss: number;
  initialElapsedMs: number;
  initialAttempts: CInitialAttempt[];
  steps: CStep[];
  elapsedMs: number;
  stopReason: "budget" | "paused" | "operations-exhausted" | "iteration-limit";
  source: "b-result" | "cold-start";
};

export type CInitialAttempt = {
  seedId: string;
  accepted: boolean;
  loss: number | null;
  elapsedMs: number;
  reason: string;
};

export type CLayoutOptions = {
  initialLayout?: FreePortLayout;
  spacing?: number;
  targetBounds?: FreePortTargetBounds;
  maxRuntimeMs?: number;
  maxIterations?: number;
  shouldPause?: () => boolean;
  onStep?: (step: CStep) => void;
};

export type CRunInput = { graph: FreePortRoutedGraph; options?: CLayoutOptions };
