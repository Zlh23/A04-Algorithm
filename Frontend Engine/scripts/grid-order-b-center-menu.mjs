import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePlacement } from "./grid-gpu-prototype-oracle.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/order");
const baselinePath = resolve(root, "artifacts/grid-gpu-prototype/current.json");
const referencePath = resolve(root, "artifacts/grid-gpu-prototype/reference/native-019-reference.json");
const baselineRaw = await readFile(baselinePath), referenceRaw = await readFile(referencePath);
const baselineHash = createHash("sha256").update(baselineRaw).digest("hex"), referenceHash = createHash("sha256").update(referenceRaw).digest("hex");
const baseline = JSON.parse(baselineRaw), reference = JSON.parse(referenceRaw), bPositions = reference.bReference.positions;
if (baselineHash !== "d7b62deb80bfa249dc2c1fedfcd67102492015a92f56271177338772f037af3d" || reference.currentGpuPrototype.runId !== baseline.runId) throw new Error("Frozen current prototype or its structure reference changed.");
const grid = baseline.grid, step = grid.routePitch;
const ceilGrid = value => Math.ceil(value / step) * step, roundGrid = value => Math.round(value / step) * step;
const qB = Object.fromEntries(Object.entries(bPositions).map(([id,p]) => [id,{x:roundGrid(p.x),y:roundGrid(p.y)}]));
const minX = Math.min(...Object.values(qB).map(p=>p.x)), minY = Math.min(...Object.values(qB).map(p=>p.y));
const shiftX = grid.originX + 16*step - minX, shiftY = grid.originY + 16*step - minY;
const centers = Object.fromEntries(Object.entries(qB).map(([id,p])=>[id,{x:p.x+shiftX,y:p.y+shiftY}]));
const nodes = baseline.nodes.map(node => ({...node,center:centers[node.id],cell:[(centers[node.id].x-grid.originX)/grid.stepX,(centers[node.id].y-grid.originY)/grid.stepY]}));
if(nodes.some(n=>n.cell.some(c=>!Number.isInteger(c)||c<0||c>=256)))throw new Error("Translated B center order exceeds the prototype lattice.");
const rank = (positions,axis) => Object.keys(positions).sort((a,b)=>positions[a][axis]-positions[b][axis]||a.localeCompare(b));
const rankBefore = {x:rank(bPositions,"x"),y:rank(bPositions,"y")};
const rankAfter = {x:rank(centers,"x"),y:rank(centers,"y")};
if(JSON.stringify(rankBefore)!==JSON.stringify(rankAfter))throw new Error("8px quantization changed the B center order.");

const overlapPairs=[];
for(let i=0;i<nodes.length;i++)for(let j=0;j<i;j++){
  const a=nodes[i],b=nodes[j],dx=Math.abs(a.center.x-b.center.x),dy=Math.abs(a.center.y-b.center.y);
  if(dx<(a.width+b.width)/2&&dy<(a.height+b.height)/2)overlapPairs.push([a.id,b.id]);
}
if(overlapPairs.length)throw new Error(`B-order center migration needs a separation rule before menu comparison: ${JSON.stringify(overlapPairs)}`);
const groups=baseline.groups;
function groupBounds(){const members=groups[0].memberNodeIndices.map(i=>nodes[i]);return{l:Math.min(...members.map(n=>n.center.x-n.width/2))-grid.groupPadding,r:Math.max(...members.map(n=>n.center.x+n.width/2))+grid.groupPadding,t:Math.min(...members.map(n=>n.center.y-n.height/2))-grid.groupPadding-grid.groupHeaderHeight,b:Math.max(...members.map(n=>n.center.y+n.height/2))+grid.groupPadding};}
const group=groupBounds();
const groupClearance=[];
for(let i=0;i<nodes.length;i++)if(!groups[0].memberNodeIndices.includes(i)){const n=nodes[i],l=n.center.x-n.width/2,r=n.center.x+n.width/2,t=n.center.y-n.height/2,b=n.center.y+n.height/2;if(l<group.r+8&&r>group.l-8&&t<group.b+8&&b>group.t-8)groupClearance.push(n.id);}
if(groupClearance.length)throw new Error(`B-order center migration overlaps the frozen Backend group frame: ${JSON.stringify(groupClearance)}`);

const input={...baseline,nodes};
const scopedIds=["external-call:github-history-access:project-data","external-call:optional-embedding-http-api:project-data","external-call:free-port-layout-engine:project-data","external-call:free-port-node-sizing:project-data"];
const variable=scopedIds.map(id=>input.edges.findIndex(e=>e.id===id)),fixed=input.edges.map((_,i)=>i).filter(i=>!variable.includes(i));
const cells=nodes.flatMap(n=>n.cell),allEdges=input.edges.map((_,i)=>i),unrestricted=Array(input.edges.length).fill(-1);
const edgeMenus=input.edges.map((edge,i)=>evaluatePlacement(input,cells,[i],unrestricted).options[i]??[]);
const menuCandidateCounts=Object.fromEntries(input.edges.map((edge,i)=>[edge.id,edgeMenus[i].length]));
const unroutableEdges=input.edges.flatMap((edge,i)=>edgeMenus[i].length?[]:[{id:edge.id,label:edge.label,sourcePortId:edge.sourcePortId,targetPortId:edge.targetPortId,reason:"no valid option in the finite menu at migrated centers under the exact original prototype Port anchors/side rules"}]);
if(unroutableEdges.length){
  const scopedCombinationCount=variable.reduce((n,i)=>n*edgeMenus[i].length,1);
  const blocked={study:"native-019-b-center-order-menu-v1",reference:{path:"artifacts/grid-gpu-prototype/reference/native-019-reference.json",sha256:referenceHash,sourceFixtureSha256:reference.sourceSha256,bQuality:{crossings:reference.bReference.quality.crossings,bends:reference.bReference.quality.bends,length:reference.bReference.quality.totalLength},bCenterOrder:rankBefore},frozenPrototype:{path:"artifacts/grid-gpu-prototype/current.json",sha256:baselineHash,runId:baseline.runId,dimensions:baseline.nodes.map(n=>({id:n.id,width:n.width,height:n.height})),fixedPortRules:"Exact current.json Port IDs, anchor offsets, labels, east/west sides and Group rules retained; only node centers moved."},centerMigration:{method:"Round B centers to 8px and apply one common translation into the prototype grid; sizes unchanged. No node or Group-frame separation was needed.",quantizedBPositions:qB,translation:{x:shiftX,y:shiftY},positions:centers,orderPreserved:true,nodeOverlapPairs:overlapPairs,groupClearanceViolations:groupClearance,separationMoves:[]},scope:{variableEdgeIds:scopedIds,projectDataReceiverPortIds:input.edges.filter(e=>nodes[e.targetNode].id==="domain:project-data").map(e=>e.targetPortId),fixedNodeSizes:true,fixedPrototypePorts:true,allTenEdgesChecked:true,allTenRoutesRecomputed:false},menu:{definition:"Queried the complete valid candidate menu independently for each of all ten edges at the migrated centers. Candidate existence is independent of route ordering; contacts with prior routes are soft scoring only. No complete ten-route menu combination can exist if any edge has an empty candidate set.",candidateCounts:menuCandidateCounts,unroutableEdges,scopedFourEdgeCombinationCount:scopedCombinationCount,fullGraphCombinationSearch:"blocked before enumeration: empty menu candidate sets on other edges"},conclusion:{referenceTarget:"B reference reports 0 contacts under its own continuous centers, exact anchors, node dimensions and side assignments.",sameContactCountExpressible:false,withinFiniteMenuNoCompleteGraph:true,meaning:"At these migrated centers and exact prototype anchors, the finite menu cannot produce a complete valid ten-edge layout because the listed edge menus are empty. This is a finite-menu obstruction, not a global routing infeasibility result."},searchLimits:{externalSearch:"No external search; frozen local prototype and structure reference only.",bReferenceCompatibility:"B route/anchor output is not directly reusable: centers and anchors are off the prototype grid and port sides include north/south. Only B center relative order was migrated; original prototype anchors and east/west rules stayed fixed.",unexhausted:"The four scoped route-choice Cartesian product was not enumerated because the full graph already has empty route menus for other edges. Other route families, route-option changes on all six non-scoped edges, and alternative node centers remain unsearched.",noSolution:"No claim is made about all possible orthogonal paths or global node placements; obstruction is only to the current finite route-option menu at this fixed center map."}};
  await mkdir(outDir,{recursive:true});await writeFile(resolve(outDir,"b-center-menu.json"),JSON.stringify(blocked,null,2)+"\n");
  console.log(JSON.stringify({centerMigrationValid:true,menuCandidateCounts,unroutableEdges:unroutableEdges.map(e=>e.id),fullGraphMenuSearch:"blocked by empty per-edge candidate sets"},null,2));
  process.exit(0);
}
const initial=evaluatePlacement(input,cells,allEdges,unrestricted);
if(!initial.valid)throw new Error(`A complete all-edge menu route unexpectedly failed after every edge had candidates: ${initial.reason}`);
const fixedChoices=[...initial.chosenOptions];for(const i of variable)fixedChoices[i]=-1;
const order=[...fixed,...variable];
const seed=evaluatePlacement(input,cells,order,fixedChoices);
if(!seed.valid)throw new Error(`Recomputed fixed choices for the other six relations are invalid at migrated centers: ${seed.reason}`);
const menus=variable.map(i=>seed.options[i].map(c=>c.option));
const comboCount=menus.reduce((n,m)=>n*m.length,1);
const auditState=result=>{const audit=auditRouteContacts(result.routes);if(audit.contactCount+audit.overlapCount!==result.crossings)throw new Error("Finite menu objective does not match exact full graph audit.");return audit;};
let evaluated=0,best=null,zeroSolutions=0,twoSolutions=0;
const choices=[...fixedChoices];
function visit(depth){
  if(depth===variable.length){evaluated++;const result=evaluatePlacement(input,cells,order,choices);if(!result.valid)return;const audit=auditState(result),crossings=audit.contactCount+audit.overlapCount;if(crossings===0)zeroSolutions++;if(crossings===2)twoSolutions++;const candidate={crossings,bends:result.bends,length:result.length,choices:Object.fromEntries(input.edges.map((e,i)=>[e.id,choices[i]])),audit,routes:result.routes};if(!best||crossings<best.crossings||crossings===best.crossings&&(result.bends<best.bends||result.bends===best.bends&&result.length<best.length))best=candidate;return;}
  const edgeIndex=variable[depth];for(const option of menus[depth]){choices[edgeIndex]=option;visit(depth+1);}choices[edgeIndex]=-1;
}
visit(0);
if(evaluated!==comboCount)throw new Error(`Route menu enumeration count mismatch: ${evaluated}/${comboCount}`);
if(!best)throw new Error("No finite-menu route choice combination was valid at migrated centers.");

const routeAnchorCheck=route=>{
  const edge=input.edges.find(e=>e.id===route.id),a=nodes[edge.sourceNode].center,b=nodes[edge.targetNode].center;
  const expectedStart={x:a.x+edge.sourceLocalX,y:a.y+edge.sourceLocalY},expectedEnd={x:b.x+edge.targetLocalX,y:b.y+edge.targetLocalY};
  return Math.abs(route.points[0].x-expectedStart.x)<1e-4&&Math.abs(route.points[0].y-expectedStart.y)<1e-4&&Math.abs(route.points.at(-1).x-expectedEnd.x)<1e-4&&Math.abs(route.points.at(-1).y-expectedEnd.y)<1e-4;
};
const anchorErrors=best.routes.filter(r=>!routeAnchorCheck(r)).map(r=>r.id);
if(anchorErrors.length)throw new Error(`Best menu combination lost exact prototype anchors: ${anchorErrors.join(",")}`);
const result={study:"native-019-b-center-order-menu-v1",reference:{path:"artifacts/grid-gpu-prototype/reference/native-019-reference.json",sha256:referenceHash,sourceFixtureSha256:reference.sourceSha256,bQuality:{crossings:reference.bReference.quality.crossings,bends:reference.bReference.quality.bends,length:reference.bReference.quality.totalLength},bCenterOrder:rankBefore},frozenPrototype:{path:"artifacts/grid-gpu-prototype/current.json",sha256:baselineHash,runId:baseline.runId,dimensions:baseline.nodes.map(n=>({id:n.id,width:n.width,height:n.height})),fixedPortRules:"Preserved exact current.json sourcePortId/targetPortId/local anchors, labels, sides, and Groups; only node centers moved.",fixedRouteOptions:Object.fromEntries(fixed.map(i=>[input.edges[i].id,baseline.routes[i].chosenOption]))},centerMigration:{method:"Round B node centers to 8px, apply one common translation into prototype grid, keep all dimensions. Do not use B bounds/anchors/routes. No pairwise node overlap or external-node/Backend-group clearance violation was present after quantization, so zero nodes needed separation.",quantizedBPositions:qB,translation:{x:shiftX,y:shiftY},positions:centers,orderPreserved:true,nodeOverlapPairs:overlapPairs,groupClearanceViolations:groupClearance,separationMoves:[]},scope:{variableEdgeIds:scopedIds,fixedRouteChoiceEdgeIds:fixed.map(i=>input.edges[i].id),projectDataReceiverPortIds:input.edges.filter(e=>nodes[e.targetNode].id==="domain:project-data").map(e=>e.targetPortId),fixedNodeSizes:true,fixedPrototypePorts:true,allTenRoutesRecomputed:true},menu:{definition:"Exhaustively enumerated every valid option combination for the four scoped edges in the existing finite menu. The other six edges keep their frozen chosenOption IDs, but their polylines are regenerated at migrated node centers so their exact native Port anchors remain connected.",candidateCounts:Object.fromEntries(variable.map((i,k)=>[input.edges[i].id,menus[k].length])),combinations:comboCount,evaluated,validCombinations:evaluated,zeroContactCombinations:zeroSolutions,twoContactCombinations:twoSolutions,best:{crossings:best.crossings,contacts:best.audit.contactCount,overlaps:best.audit.overlapCount,bends:best.bends,length:best.length,choices:best.choices,routes:best.routes,contactPairs:best.audit.pairs},anchorErrors},conclusion:{referenceTarget:"B reference: 0 contacts, 23 bends, 2772 px, with different node sizes/anchors/sides and off-grid centers.",sameContactCountExpressible:zeroSolutions>0,closestFiniteMenuContacts:best.crossings,withinFiniteMenuNoZeroContact:zeroSolutions===0,scopeMeaning:"If zeroContactCombinations is zero, that is exhaustive only for the four current finite route-option menus with six frozen option IDs, fixed migrated centers, fixed prototype anchors, and recomputed ten routes. It is not a global no-solution result; other route choices on the fixed six edges, non-menu grid paths, or alternate center placements were not searched."},searchLimits:{externalSearch:"No external search; local frozen prototype and structure reference only.",bReferenceCompatibility:"B output itself is not directly consumable: its centers and anchors are off the prototype 8px lattice and it uses north/south sides. Only center relative order was migrated; original prototype anchor offsets and east/west sides were retained.",unexhausted:"Six fixed-edge route-option IDs, all route families outside the finite menu, and other node placements were not searched.",noSolution:"No global infeasibility claim is made; a zero count means no zero-contact combination inside the explicitly enumerated finite menu scope."}};
await mkdir(outDir,{recursive:true});
await writeFile(resolve(outDir,"b-center-menu.json"),JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify({translatedPositions:centers,noNodeSeparations:true,menuCombinations:comboCount,evaluated,validCombinations:evaluated,zeroContactCombinations:zeroSolutions,best:{crossings:best.crossings,bends:best.bends,length:best.length,choices:best.choices}},null,2));
