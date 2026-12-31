import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { layoutSatisfiesHardGeometry, scoreRouteSet } from "../src/Algorithms/graph/freePortCore/freePortRouteQuality.ts";
import { routeGpuCandidate } from "../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/reference");
const sourceBytes = await readFile(resolve(root, "Test/fixtures/superwork-backend-019.json"));
const source = JSON.parse(sourceBytes);
const graph = resolveFreePortGraph(source, 8);
const b = JSON.parse(await readFile(resolve(outDir, "formal-b-native-019.json"), "utf8")).layout;
const step = 8;
const seedPositions = Object.fromEntries(graph.nodes.map(node => {
  const point = b.positions[node.id];
  return [node.id, { x: Math.round(point.x / step) * step, y: Math.round(point.y / step) * step }];
}));
const outputSides = Object.fromEntries(graph.nodes.flatMap(node => node.groups.filter(group => group.direction === "output").flatMap(group => group.portIds.map(portId => [portId, b.portSides[portId] ?? "east"]))));
let positions = seedPositions;
let winner = routeGpuCandidate(graph, positions, 8, b.portOrders, undefined, outputSides);
const trace = [];
const rank = candidate => candidate ? [candidate.crossings, candidate.bends, candidate.length] : [1e9, 1e9, 1e9];
const better = (a, c) => { const x = rank(a), y = rank(c); for (let i=0;i<x.length;i++) if (x[i]!==y[i]) return x[i]<y[i]; return false; };
trace.push({ step: "nearest-node-grid-snap", accepted: Boolean(winner?.hard.ok && winner.routesClearOfNodes && winner.nodesOutsideGroups), positions, quality: winner ? rank(winner) : null });
// Deterministic local repair of the snapped positions. Only valid full layouts
// can become incumbents; every node moves in 8 px increments.
for (let pass=0;pass<4;pass++) {
  let changed=false;
  for (const node of graph.nodes) {
    let localBest=winner, localPositions=positions;
    for (const [dx,dy] of [[8,0],[-8,0],[0,8],[0,-8]]) {
      const proposal={...positions,[node.id]:{x:positions[node.id].x+dx,y:positions[node.id].y+dy}};
      const candidate=routeGpuCandidate(graph,proposal,8,b.portOrders,undefined,outputSides);
      trace.push({step:`pass-${pass+1}:${node.id}:${dx},${dy}`,accepted:Boolean(candidate?.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups),quality:candidate?rank(candidate):null});
      if(candidate?.hard.ok&&candidate.routesClearOfNodes&&candidate.nodesOutsideGroups&&better(candidate,localBest)){localBest=candidate;localPositions=proposal;}
    }
    if(localBest!==winner){winner=localBest;positions=localPositions;changed=true;}
  }
  if(!changed)break;
}
if(!winner?.hard.ok||!winner.routesClearOfNodes||!winner.nodesOutsideGroups) throw new Error("No hard-valid 8 px-grid layout was found from the snapped B seed and bounded ±8 px node moves.");
const routeAudit=auditRouteContacts(winner.routes.map(route=>({id:route.id,points:route.points})));
const gridValues=[...Object.values(winner.positions).flatMap(point=>[point.x,point.y]),...winner.routes.flatMap(route=>route.points.slice(1,-1).flatMap(point=>[point.x,point.y]))];
const offGrid=gridValues.filter(value=>Math.abs(value/step-Math.round(value/step))>1e-6);
const assessment={hardChecks:winner.hard,routeAudit,metrics:scoreRouteSet(winner.routes,8),nodeCentersOnGrid:Object.values(winner.positions).every(point=>point.x%step===0&&point.y%step===0),offGridIntermediateCoordinateCount:offGrid.length,offGridIntermediateCoordinates:offGrid.slice(0,40)};
const result={schema:"a04-native-019-grid8-reference/v1",createdAt:new Date().toISOString(),source:"Test/fixtures/superwork-backend-019.json",sourceSha256:createHash("sha256").update(sourceBytes).digest("hex"),method:"Snap the direct formal B native-019 Node centers to an 8 px lattice, then run only bounded ±8 px exact-routing repairs. Keep native Ports, current B Port order and directions; official B exact router makes every route.",grid:{step,spacing:8,coordinateRule:"Node centers and route interior vertices are multiples of 8; exact terminal anchors remain geometryFor-derived."},seedPositions,positions:winner.positions,portOrders:winner.portOrders,bounds:winner.geometry.bounds,containerGroupBounds:winner.groupBounds,ports:winner.geometry.ports,portSides:winner.sides,routes:winner.routes,quality:{crossings:winner.crossings,bends:winner.bends,totalLength:winner.length},assessment,searchTrace:trace,sourceArtifact:"artifacts/grid-gpu-prototype/reference/formal-b-native-019.json",scopeNote:"Offline reference only; never feed these coordinates into a cold-start or runtime path."};
await mkdir(outDir,{recursive:true});
await writeFile(resolve(outDir,"native-019-grid8-reference.json"),`${JSON.stringify(result,null,2)}\n`);
console.log(JSON.stringify({path:"artifacts/grid-gpu-prototype/reference/native-019-grid8-reference.json",sha256:createHash("sha256").update(JSON.stringify(result)).digest("hex"),quality:result.quality,assessment:result.assessment,attemptCount:trace.length,sourceSha256:result.sourceSha256},null,2));
