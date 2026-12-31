import { DEFAULT_FREE_PORT_SPACING, resolveFreePortGraph } from "../freePortCore/freePortGraph.ts";
import type { FreePortGraph, FreePortLayout, FreePortRoutedGraph, FreePortTargetBounds } from "../freePortCore/freePortTypes.ts";
import type { CandidateGeometry } from "../algorithmGpu/gpuFinalRouter.ts";
import { createCInitialState } from "./initialize.ts";
import { cCandidateIsHardValid, evaluateCProposal, scoreCCandidate } from "./evaluate.ts";
import { generateCOperations } from "./operations/index.ts";
import { serializeCRun } from "./serialize.ts";
import type { CContext, CLayoutOptions, COperation, CProposal, CRunResult, CStep } from "./types.ts";

function candidateKey(candidate: CandidateGeometry): string {
  const nodes = Object.keys(candidate.positions).sort().map(id => [id, candidate.positions[id].x, candidate.positions[id].y]);
  const orders = Object.keys(candidate.portOrders).sort().map(id => [id, candidate.portOrders[id]]);
  const sides = Object.keys(candidate.sides).sort().map(id => [id, candidate.sides[id]]);
  const routes = candidate.routes.map(route => [route.id, route.points.map(point => [point.x, point.y])]);
  return JSON.stringify([nodes, orders, sides, routes]);
}

function proposalChangedIds(before: CandidateGeometry, proposal: CProposal): string[] {
  const changed = new Set<string>();
  if (proposal.positions) for (const id of new Set([...Object.keys(before.positions), ...Object.keys(proposal.positions)])) {
    const a = before.positions[id], b = proposal.positions[id];
    if (!a || !b || Math.abs(a.x - b.x) > 0.001 || Math.abs(a.y - b.y) > 0.001) changed.add(id);
  }
  if (proposal.portOrders) for (const id of new Set([...Object.keys(before.portOrders), ...Object.keys(proposal.portOrders)])) {
    if (JSON.stringify(before.portOrders[id]) !== JSON.stringify(proposal.portOrders[id])) changed.add(id);
  }
  if (proposal.sides) for (const id of new Set([...Object.keys(before.sides), ...Object.keys(proposal.sides)])) if (before.sides[id] !== proposal.sides[id]) changed.add(id);
  if (proposal.routes) for (const route of proposal.routes) {
    const prior = before.routes.find(item => item.id === route.id);
    if (!prior || JSON.stringify(prior) !== JSON.stringify(route)) changed.add(route.id);
  }
  return [...changed].sort();
}

function chooseOperation(operations: COperation[], used: ReadonlyMap<string, number>, iteration: number): COperation | undefined {
  if (!operations.length) return undefined;
  const leastUsed = Math.min(...operations.map(operation => used.get(operation.id) ?? 0));
  const tied = operations.filter(operation => (used.get(operation.id) ?? 0) === leastUsed).sort((a, b) => a.id.localeCompare(b.id));
  return tied[iteration % tied.length];
}

function addPoolState(pool: CandidateGeometry[], candidate: CandidateGeometry, max = 12): boolean {
  const key = candidateKey(candidate);
  if (pool.some(state => candidateKey(state) === key)) return false;
  pool.push(candidate);
  if (pool.length > max) {
    const sorted = [...pool].sort((a, b) => scoreCCandidate(a) - scoreCCandidate(b));
    const keep = [sorted[0], ...sorted.slice(1).filter((item, index) => index % 2 === 0)].slice(0, max);
    pool.splice(0, pool.length, ...keep);
  }
  return true;
}

export type CLayoutRun = CRunResult & { result: ReturnType<typeof serializeCRun> };

/** Independent C search loop. Candidate evaluation and hard legality are delegated to B's exact geometry code. */
export function layoutFreePortGraphC(input: FreePortGraph | FreePortRoutedGraph, options: CLayoutOptions = {}): CLayoutRun {
  const started = performance.now();
  const spacing = options.spacing ?? DEFAULT_FREE_PORT_SPACING;
  const targetBounds = options.targetBounds ?? { width: 700, height: 700 };
  if (!Number.isFinite(targetBounds.width) || targetBounds.width <= 0 || !Number.isFinite(targetBounds.height) || targetBounds.height <= 0) {
    throw new Error("Algorithm C targetBounds must contain finite positive width and height.");
  }
  const maxRuntimeMs = Math.max(1, options.maxRuntimeMs ?? 30_000);
  const shouldStop = () => Boolean(options.shouldPause?.()) || performance.now() - started >= maxRuntimeMs;
  const graph: FreePortRoutedGraph = { ...resolveFreePortGraph(input, spacing), targetBounds };
  const initial = createCInitialState(graph, spacing, targetBounds, options.initialLayout, shouldStop);
  const initialElapsedMs = performance.now() - started;
  if (!initial.state) throw new Error(`Algorithm C could not establish a hard-valid initial layout: ${initial.rejectedReasons.join("; ")}`);
  const pool = initial.coldStartCandidates.map(item => item.candidate);
  if (!pool.some(item => candidateKey(item) === candidateKey(initial.state!.candidate))) pool.unshift(initial.state.candidate);
  let best = initial.state.candidate;
  let bestLoss = initial.state.loss;
  const initialCandidate = structuredClone(best);
  const steps: CStep[] = [];
  const uses = new Map<string, number>();
  const queuedSeeds = [...initial.remainingProposals];
  const maxIterations = Math.max(0, options.maxIterations ?? 10_000);
  let stopReason: CRunResult["stopReason"] = "operations-exhausted";
  let exitedEarly = false;

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    if (options.shouldPause?.()) { stopReason = "paused"; exitedEarly = true; break; }
    if (performance.now() - started >= maxRuntimeMs) { stopReason = "budget"; exitedEarly = true; break; }
    const state = pool[iteration % pool.length] ?? best;
    if (queuedSeeds.length && iteration % 2 === 1) {
      const queued = queuedSeeds.shift()!;
      const eventStarted = performance.now();
      const beforeLoss = scoreCCandidate(state, spacing);
      const evaluated = evaluateCProposal(graph, state, queued.proposal, spacing);
      const after = evaluated.candidate;
      const afterLoss = evaluated.loss;
      const improvesIncumbent = after && afterLoss !== null && afterLoss < bestLoss - 1e-9;
      const novel = Boolean(after && addPoolState(pool, after));
      const accepted = Boolean(after && afterLoss !== null && (improvesIncumbent || novel));
      if (improvesIncumbent && after) { best = after; bestLoss = afterLoss!; }
      const step: CStep = {
        iteration,
        operationId: `cold-seed:${queued.seedId}`,
        reason: `Evaluate independent structural cold-start proposal ${queued.seedId}.`,
        accepted,
        acceptanceReason: !after ? evaluated.reason : improvesIncumbent ? "hard-valid and lower B final loss" : novel ? "hard-valid diverse structural seed retained" : "hard-valid duplicate state",
        changedIds: proposalChangedIds(state, queued.proposal),
        beforeLoss,
        afterLoss,
        proposalGenerationMs: 0,
        elapsedMs: performance.now() - eventStarted,
        before: structuredClone(state),
        proposed: structuredClone(queued.proposal),
        after: after ? structuredClone(after) : null,
      };
      steps.push(step);
      options.onStep?.(step);
      continue;
    }
    const context: CContext = {
      iteration,
      spacing,
      targetBounds,
      previouslyUsedOperationIds: new Set(uses.keys()),
    };
    const operationStarted = performance.now();
    const operations = generateCOperations(graph, state, context);
    const operation = chooseOperation(operations, uses, iteration);
    if (!operation) { stopReason = "operations-exhausted"; exitedEarly = true; break; }
    uses.set(operation.id, (uses.get(operation.id) ?? 0) + 1);
    const proposal = operation.apply(state, graph, context);
    if (!proposal) continue;
    const proposalGenerationMs = performance.now() - operationStarted;
    const eventStarted = operationStarted;
    const beforeLoss = scoreCCandidate(state, spacing);
    const evaluation = evaluateCProposal(graph, state, proposal, spacing);
    const after = evaluation.candidate;
    const afterLoss = evaluation.loss;
    const improvesIncumbent = after && afterLoss !== null && afterLoss < bestLoss - 1e-9;
    const novel = Boolean(after && addPoolState(pool, after));
    const accepted = Boolean(after && afterLoss !== null && (improvesIncumbent || novel));
    if (improvesIncumbent && after) { best = after; bestLoss = afterLoss!; }
    const step: CStep = {
      iteration,
      operationId: operation.id,
      reason: operation.reason,
      accepted,
      acceptanceReason: !after ? evaluation.reason : improvesIncumbent ? "hard-valid and lower B final loss" : novel ? "hard-valid diverse state retained in exploration pool" : "hard-valid duplicate state",
      changedIds: proposalChangedIds(state, proposal),
      beforeLoss,
      afterLoss,
      proposalGenerationMs,
      elapsedMs: performance.now() - eventStarted,
      before: structuredClone(state),
      proposed: structuredClone(proposal),
      after: after ? structuredClone(after) : null,
    };
    steps.push(step);
    options.onStep?.(step);
  }
  if (!exitedEarly) stopReason = "iteration-limit";
  const result: CRunResult = {
    initial: initialCandidate,
    best,
    initialLoss: scoreCCandidate(initialCandidate, spacing),
    bestLoss,
    initialElapsedMs,
    initialAttempts: initial.initialAttempts,
    steps,
    elapsedMs: performance.now() - started,
    stopReason,
    source: initial.state.source,
  };
  return { ...result, result: serializeCRun(result.initial, result.best, spacing) };
}

