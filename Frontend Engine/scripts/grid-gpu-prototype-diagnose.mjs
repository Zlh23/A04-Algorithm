import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildPrototypeInput } from "./grid-gpu-prototype-input.mjs";
import { compareGpuRouteTraceToOracle, evaluatePlacement, fixedPlacementRouteStudy } from "./grid-gpu-prototype-oracle.mjs";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const runId=`019-diagnostic-${Date.now()}-${randomUUID().slice(0,8)}`;
const input=await buildPrototypeInput();
const fixturePath=resolve(root,"Test/fixtures/superwork-backend-019.json");
const fixtureSha256=createHash("sha256").update(await readFile(fixturePath)).digest("hex");
const sourceRevision=execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8"}).trim();
const worker=resolve(root,"Backend Engine/Node Backend/grid_gpu_prototype.py");
const routeProbe={cells:[96,53,133,64,160,26,161,48,160,54,71,80,64,86,76,48],baselineOptions:[1,1,13,0,0,13,1,6,1,1],proposedOptions:[1,7,13,0,9,12,1,0,6,1],source:"fixed-node exact route-menu assignment from prior diagnostic oracle; GPU re-evaluates and accepts downhill proposal"};
const run=spawnSync(process.env.PYTHON||"python3",[worker],{cwd:root,input:JSON.stringify({...input,diagnostic:true,routeProbe}),encoding:"utf8",maxBuffer:256*1024*1024});
if(run.error)throw run.error;
if(run.status!==0)throw new Error(run.stderr||run.stdout||`GPU worker exited ${run.status}`);
const gpu=JSON.parse(run.stdout);if(gpu.error)throw new Error(gpu.error);
const traceOracle=compareGpuRouteTraceToOracle(input,gpu.diagnostic);
const cells=gpu.nodeCenters.flatMap(p=>[(p.x-input.grid.originX)/input.grid.stepX,(p.y-input.grid.originY)/input.grid.stepY]);
const finalPlacement=evaluatePlacement(input,cells,undefined,gpu.routeChoices);
const routeMenuStudy=fixedPlacementRouteStudy(input,cells,1_000_000);
const initialCells=input.nodes.flatMap(node=>node.cell);
const initialPlacement=evaluatePlacement(input,initialCells);
const initialMenuStudy=fixedPlacementRouteStudy(input,initialCells,1_000_000);
const minChainScore=Math.min(...gpu.chainSummary.map(chain=>chain.best.score));
const errors=[];
if(!gpu.diagnostic?.replayMatchesWinner)errors.push("winner-chain replay differs from population winner");
if(traceOracle.errors.length)errors.push(`trace/oracle mismatches: ${traceOracle.errors.length}`);
if(!finalPlacement.valid||Math.abs(finalPlacement.score-gpu.quality.score)>.51)errors.push("final positions do not reproduce GPU greedy score");
if(Math.abs(minChainScore-gpu.quality.score)>.51)errors.push("chain summary does not reduce to population winner");
if(gpu.chainSummary.length!==input.search.chains||gpu.diagnostic.trace.length!==input.search.iterations)errors.push("trace did not cover full configured chain population and winner replay");
if(!gpu.routeProbe?.proposal?.accepted||gpu.routeProbe.baseline.crossings!==17||gpu.routeProbe.proposal.crossings!==10||Math.abs(gpu.routeProbe.proposal.score-(gpu.routeProbe.proposal.crossings*1_000_000+gpu.routeProbe.proposal.bends*100+gpu.routeProbe.proposal.length))>.5)errors.push("GPU fixed-node route-choice probe did not accept the known 17-to-10 improvement with a consistent score");
if(JSON.stringify(gpu.routeProbe?.proposal?.options)!==JSON.stringify(routeProbe.proposedOptions))errors.push("GPU route-choice probe did not preserve the diagnosed target assignment");

const outDir=resolve(root,"artifacts/grid-gpu-prototype/diagnostics");
await mkdir(outDir,{recursive:true});
const tracePath=resolve(outDir,`${runId}.ndjson`),summaryPath=resolve(outDir,`${runId}.json`);
const traceLines=gpu.diagnostic.trace.map((step,index)=>JSON.stringify({
 runId,step:index,chain:step.meta[1],moveType:["node","single-edge","conflict-group"][step.meta[2]],proposal:step.oracle?.moveType,
 hardValid:step.oracle?.candidate?.valid??false,hardReason:step.oracle?.candidate?.reason??null,
 beforeCells:step.oracle?.beforeCells,proposedCells:step.oracle?.candidateCells,afterCells:step.oracle?.afterCells,
 beforeChoices:step.oracle?.beforeChoices,proposedChoices:step.oracle?.proposedChoices,afterChoices:step.oracle?.afterChoices,
 edgeRoutes:step.edges,edgeCandidates:step.oracle?.edgeCandidates,routePairContacts:step.oracle?.routePairAudit?.pairs??[],candidate:step.oracle?.candidate,
 temperature:step.scores[0],scoreBefore:step.scores[1],proposalScore:step.scores[2],scoreAfter:step.scores[3],bestAfter:step.scores[4],acceptanceDraw:step.scores[5],
 accepted:Boolean(step.meta[8]),invalid:Boolean(step.meta[9]),rollback:Boolean(step.meta[10]),incumbentUpdated:Boolean(step.meta[11]),rngBefore:step.meta[12]>>>0,rngAfter:step.meta[13]>>>0,
 oracleAfter:{current:step.oracle?.currentAfter,best:step.oracle?.bestAfter},
}));
await writeFile(tracePath,`${traceLines.join("\n")}\n`);
const summary={
 runId,sourceRevision,sourceDirty:true,fixture:input.source,fixtureSha256,inputContract:input.inputContract,
 sourceShape:{nodes:input.nodes.length,ports:input.nodes.reduce((sum,n)=>sum+n.groups.reduce((v,g)=>v+g.portIds.length,0),0),edges:input.edges.length,groups:input.groups.length},
 seed:input.search.seed,gpu:gpu.device,grid:input.grid,search:input.search,
 population:{winnerChain:gpu.diagnostic.winnerChain,bestScore:gpu.quality.score,crossings:gpu.quality.crossings,bends:gpu.quality.bends,length:gpu.quality.length,replayScore:gpu.diagnostic.replayWinnerScore,replayMatchesWinner:gpu.diagnostic.replayMatchesWinner,chainSummary:gpu.chainSummary},
 traceOracle:{steps:traceOracle.steps,errors:traceOracle.errors,accepted:traceOracle.accepted,rejected:traceOracle.rejected,invalid:traceOracle.invalid,outside:traceOracle.outside,bestUpdates:traceOracle.bestUpdates,routeAccepted:traceOracle.routeAccepted,groupAccepted:traceOracle.groupAccepted,uniqueAcceptedPlacements:traceOracle.uniqueAcceptedPlacements,finalCurrentScore:traceOracle.finalCurrent.score,bestScore:traceOracle.best.score},
 routeMenuAtInitial:{valid:initialPlacement.valid,score:initialPlacement.score,crossings:initialPlacement.crossings,bends:initialPlacement.bends,length:initialPlacement.length,study:initialMenuStudy},
 routeMenuAtGpuIncumbent:{gpuChoiceAwareMatches:finalPlacement.valid&&Math.abs(finalPlacement.score-gpu.quality.score)<=.51,selectedOptions:gpu.routeChoices,score:finalPlacement.score,crossings:finalPlacement.crossings,bends:finalPlacement.bends,length:finalPlacement.length,study:routeMenuStudy},
 gpuRouteMoveProbe:gpu.routeProbe,
 gpuTiming:gpu.timing,transfer:gpu.transfer,evidence:{tracePath,traceLineCount:traceLines.length,traceBytes:gpu.diagnostic.traceBytes},errors,state:errors.length?"failed":"passed",
 reason:errors.length?errors.join("; "):"native 019 full GPU search, winner-chain replay and fixed-position route-menu diagnostics completed with oracle agreement",
};
await writeFile(summaryPath,`${JSON.stringify(summary,null,2)}\n`);
console.log(JSON.stringify({state:summary.state,reason:summary.reason,runId,fixtureSha256,gpu:gpu.device,winnerChain:gpu.diagnostic.winnerChain,proposals:traceOracle.steps,replayErrors:traceOracle.errors.length,accepted:traceOracle.accepted,routeAccepted:traceOracle.routeAccepted,groupAccepted:traceOracle.groupAccepted,invalid:traceOracle.invalid,finalCrossings:gpu.quality.crossings,gpuChoiceAwareMatch:finalPlacement.valid&&Math.abs(finalPlacement.score-gpu.quality.score)<=.51,routeMoveProbe:gpu.routeProbe,routeMenuGreedyCrossings:routeMenuStudy.greedy.crossings,routeMenuBestCrossings:routeMenuStudy.exactSearch.best.crossings,routeMenuSearchComplete:routeMenuStudy.exactSearch.completed,routeMenuStates:routeMenuStudy.exactSearch.states,tracePath,summaryPath,gpuTiming:gpu.timing,transfer:gpu.transfer}));
