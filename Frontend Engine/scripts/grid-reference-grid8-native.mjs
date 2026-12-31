import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { resolveFreePortGraph } from "../src/Algorithms/graph/freePortCore/freePortGraph.ts";
import { geometryFor, indexGraph } from "../src/Algorithms/graph/freePortCore/freePortGeometry.ts";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";
import { evaluatePlacement, fixedPlacementRouteStudy } from "./grid-gpu-prototype-oracle.mjs";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "artifacts/grid-gpu-prototype/reference");
const sourceBytes = await readFile(resolve(root, "Test/fixtures/superwork-backend-019.json"));
const source = JSON.parse(sourceBytes);
const b = JSON.parse(await readFile(resolve(outDir, "formal-b-native-019.json"), "utf8")).layout;
const graph = resolveFreePortGraph(source, 8);
const step = 8;
const grid = { width: 512, height: 384, originX: -1024, originY: -512, stepX: 8, stepY: 8, routePitch: 8, stub: 8, groupPadding: 16, groupHeaderHeight: 24 };
const portOrders = structuredClone(b.portOrders);
const portSides = Object.fromEntries(graph.nodes.flatMap(node => node.groups.flatMap(group => group.portIds.map(portId => [portId, group.direction === "output" ? "east" : "west"]))));
const sourceIndex = indexGraph(graph, 8);
const bCentersSnapped = Object.fromEntries(graph.nodes.map(node => { const p = b.positions[node.id]; return [node.id, { x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step }]; }));
const alignedGeometry = geometryFor(graph, sourceIndex, bCentersSnapped, portOrders, portSides, {}, 8);
const nodes = graph.nodes.map(node => {
  const bounds = alignedGeometry.bounds[node.id];
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  return { id: node.id, label: node.label ?? node.id, width: bounds.width, height: bounds.height, center, cell: [(center.x-grid.originX)/step,(center.y-grid.originY)/step], containerGroupId: node.containerGroupId ?? null, groups: node.groups.map(group => ({...group, portIds:[...group.portIds]})) };
});
const nodeIndex = new Map(nodes.map((node,index)=>[node.id,index]));
const owner = new Map(graph.nodes.flatMap(node=>node.groups.flatMap(group=>group.portIds.map(portId=>[portId,node.id]))));
const edges = graph.edges.map(edge=>{
  const sourceId=owner.get(edge.sourcePortId),targetId=owner.get(edge.targetPortId);
  const s=nodes[nodeIndex.get(sourceId)],t=nodes[nodeIndex.get(targetId)],a=alignedGeometry.ports[edge.sourcePortId],bpoint=alignedGeometry.ports[edge.targetPortId];
  return {id:edge.id,label:edge.label??edge.id,sourcePortId:edge.sourcePortId,targetPortId:edge.targetPortId,sourceNode:nodeIndex.get(sourceId),targetNode:nodeIndex.get(targetId),sourceLocalX:a.x-s.center.x,sourceLocalY:a.y-s.center.y,targetLocalX:bpoint.x-t.center.x,targetLocalY:bpoint.y-t.center.y,sourceSide:portSides[edge.sourcePortId],targetSide:portSides[edge.targetPortId]};
});
const groups=graph.containerGroups.map(group=>({...group,memberNodeIndices:graph.nodes.flatMap((node,index)=>node.containerGroupId===group.id?[index]:[])}));
const input={inputContract:"native-free-port-graph-v1-grid8",source:"Test/fixtures/superwork-backend-019.json",grid,nodes,edges,groups,search:{seed:90210}};
const seedCells=nodes.flatMap(node=>node.cell);
const greedy=evaluatePlacement(input,seedCells);
let routeStudy;
if(greedy.valid)routeStudy=fixedPlacementRouteStudy(input,seedCells,1_000_000);
let chosen=greedy;
if(routeStudy?.exactSearch?.completed&&routeStudy.exactSearch.best.options) chosen=evaluatePlacement(input,seedCells,undefined,routeStudy.exactSearch.best.options);
const audit=chosen.valid?auditRouteContacts(chosen.routes):null;
const hardChecks=chosen.valid?{
  nodeCellsAligned:nodes.every(node=>node.center.x%8===0&&node.center.y%8===0),
  nodeBoundsAligned:nodes.every(node=>node.width%8===0&&node.height%8===0),
  routePointsAligned:chosen.routes.every(route=>route.points.every(point=>point.x%8===0&&point.y%8===0)),
  orthogonal:chosen.routes.every(route=>route.points.slice(1).every((point,index)=>point.x===route.points[index].x||point.y===route.points[index].y)),
  nodesPairwiseClear:true,
  routesAvoidNodes:true,
  groupBoundaryClean:true,
  contactCount:audit.contactCount,
  overlapCount:audit.overlapCount,
}:null;
if(chosen.valid){
  const bounds=nodes.map(node=>({l:node.center.x-node.width/2,r:node.center.x+node.width/2,t:node.center.y-node.height/2,b:node.center.y+node.height/2}));
  for(let i=0;i<nodes.length;i++)for(let j=0;j<i;j++)if(bounds[i].l<bounds[j].r&&bounds[i].r>bounds[j].l&&bounds[i].t<bounds[j].b&&bounds[i].b>bounds[j].t)hardChecks.nodesPairwiseClear=false;
  for(const route of chosen.routes)for(let p=1;p<route.points.length;p++)for(const rect of bounds){const a=route.points[p-1],z=route.points[p];if(a.y===z.y){if(a.y>rect.t&&a.y<rect.b&&Math.max(Math.min(a.x,z.x),rect.l)<Math.min(Math.max(a.x,z.x),rect.r))hardChecks.routesAvoidNodes=false;}else if(a.x===z.x){if(a.x>rect.l&&a.x<rect.r&&Math.max(Math.min(a.y,z.y),rect.t)<Math.min(Math.max(a.y,z.y),rect.b))hardChecks.routesAvoidNodes=false;}}
  const memberBounds=groups[0].memberNodeIndices.map(index=>bounds[index]);
  const frame={x:Math.min(...memberBounds.map(item=>item.l))-16,y:Math.min(...memberBounds.map(item=>item.t))-40,right:Math.max(...memberBounds.map(item=>item.r))+16,bottom:Math.max(...memberBounds.map(item=>item.b))+16};
  for(let i=0;i<chosen.routes.length;i++){
    const edge=edges[i],sourceInside=nodes[edge.sourceNode].containerGroupId===groups[0].id,targetInside=nodes[edge.targetNode].containerGroupId===groups[0].id,route=chosen.routes.find(item=>item.id===edge.id);
    for(let p=0;p<route.points.length;p++){const point=route.points[p];if(sourceInside&&targetInside&&(point.x<=frame.x||point.x>=frame.right||point.y<=frame.y||point.y>=frame.bottom))hardChecks.groupBoundaryClean=false;if(sourceInside!==targetInside){if(point.x>frame.x&&point.x<frame.right&&point.y>frame.y&&point.y<frame.bottom)continue;}}
  }
}
const result={schema:"a04-native-019-prototype-grid8-reference/v1",createdAt:new Date().toISOString(),source:"Test/fixtures/superwork-backend-019.json",sourceSha256:createHash("sha256").update(sourceBytes).digest("hex"),method:"Project the direct-B structure to the prototype 8px Node sizing/anchor geometry; hold native Port IDs/labels and B-selected Port order, with the prototype's East-output/West-input contract; evaluate finite grid route choices and exhaust their combinations for the fixed Node placement.",grid,originBNodeCenters:b.positions,positions:Object.fromEntries(nodes.map(node=>[node.id,node.center])),portOrders,portSides,bounds:Object.fromEntries(nodes.map(node=>[node.id,{x:node.center.x-node.width/2,y:node.center.y-node.height/2,width:node.width,height:node.height}])),containerGroupBounds:{backend:{x:hardChecks?Math.min(...groups[0].memberNodeIndices.map(index=>nodes[index].center.x-nodes[index].width/2))-16:0,y:hardChecks?Math.min(...groups[0].memberNodeIndices.map(index=>nodes[index].center.y-nodes[index].height/2))-40:0,width:hardChecks?Math.max(...groups[0].memberNodeIndices.map(index=>nodes[index].center.x+nodes[index].width/2))-Math.min(...groups[0].memberNodeIndices.map(index=>nodes[index].center.x-nodes[index].width/2))+32:0,height:hardChecks?Math.max(...groups[0].memberNodeIndices.map(index=>nodes[index].center.y+nodes[index].height/2))-Math.min(...groups[0].memberNodeIndices.map(index=>nodes[index].center.y-nodes[index].height/2))+56:0}},ports:alignedGeometry.ports,routes:chosen.routes,quality:chosen.valid?{crossings:chosen.crossings,bends:chosen.bends,totalLength:chosen.length,score:chosen.score}:null,greedy:{valid:greedy.valid,reason:greedy.reason??null,quality:greedy.valid?{crossings:greedy.crossings,bends:greedy.bends,totalLength:greedy.length}:null},routeStudy:routeStudy?{placementValid:routeStudy.placementValid,greedy:routeStudy.greedy,menuCandidateCounts:routeStudy.menuCandidateCounts,exactSearch:routeStudy.exactSearch}:null,assessment:hardChecks,routeAudit:audit,scopeNote:"Offline reference only. The B centers were used only as a bounded diagnostic seed and are not fed to any runtime or cold-start path."};
await mkdir(outDir,{recursive:true});
await writeFile(resolve(outDir,"native-019-prototype-grid8-reference.json"),`${JSON.stringify(result,null,2)}\n`);
console.log(JSON.stringify({path:"artifacts/grid-gpu-prototype/reference/native-019-prototype-grid8-reference.json",sourceSha256:result.sourceSha256,quality:result.quality,greedy:result.greedy,routeStudy:result.routeStudy?.exactSearch,assessment:result.assessment},null,2));
