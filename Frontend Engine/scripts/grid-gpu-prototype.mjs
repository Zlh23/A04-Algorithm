import { spawnSync } from "node:child_process";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { buildPrototypeInput } from "./grid-gpu-prototype-input.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const input = await buildPrototypeInput();
const iterationArg = process.argv.find((arg, index) => arg === "--iterations" || arg.startsWith("--iterations="));
if (iterationArg) {
  const raw = iterationArg.includes("=") ? iterationArg.slice(iterationArg.indexOf("=") + 1) : process.argv[process.argv.indexOf(iterationArg) + 1];
  const iterations = Number(raw);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 200_000) throw new Error("--iterations must be an integer in [1, 200000]");
  input.search.iterations = iterations;
}
input.summary = true;
const worker = resolve(root, "Backend Engine/Node Backend/grid_gpu_prototype.py");
const run = spawnSync(process.env.PYTHON || "python3", [worker], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
if (run.error) throw run.error;
if (run.status !== 0) throw new Error(run.stderr || run.stdout || `worker exited ${run.status}`);
const gpu = JSON.parse(run.stdout);
if (gpu.error) throw new Error(gpu.error);
let endpointErrors = 0, diagonalSegments = 0, offGridPoints = 0, nodeOverlaps = 0, blockedSegments = 0;
const close = (a, b) => Math.abs(a - b) < 1e-4;
for (let i = 0; i < input.nodes.length; i++) for (let j = i + 1; j < input.nodes.length; j++) {
  const a=input.nodes[i],b=input.nodes[j],pa=gpu.nodeCenters[i],pb=gpu.nodeCenters[j];
  if ((a.width+b.width)/2-Math.abs(pa.x-pb.x)>0 && (a.height+b.height)/2-Math.abs(pa.y-pb.y)>0) nodeOverlaps++;
}
for (let i=0;i<input.edges.length;i++) {
  const edge=input.edges[i],route=gpu.routes[i],a=gpu.nodeCenters[edge.sourceNode],b=gpu.nodeCenters[edge.targetNode];
  if (!close(route.points[0].x,a.x+edge.sourceLocalX)||!close(route.points[0].y,a.y+edge.sourceLocalY)||!close(route.points.at(-1).x,b.x+edge.targetLocalX)||!close(route.points.at(-1).y,b.y+edge.targetLocalY)) endpointErrors++;
  for(let p=0;p<route.points.length;p++){
    const point=route.points[p];
    if(!close(point.x/8,Math.round(point.x/8))||!close(point.y/8,Math.round(point.y/8)))offGridPoints++;
    if(!p)continue;
    const prev=route.points[p-1];
    if(!close(point.x,prev.x)&&!close(point.y,prev.y))diagonalSegments++;
    for(let n=0;n<input.nodes.length;n++){
      const node=input.nodes[n],center=gpu.nodeCenters[n],l=center.x-node.width/2,r=center.x+node.width/2,t=center.y-node.height/2,b=center.y+node.height/2;
      const hit=close(point.y,prev.y)?point.y>t+1e-4&&point.y<b-1e-4&&Math.min(Math.max(point.x,prev.x),r)-Math.max(Math.min(point.x,prev.x),l)>1e-4
        :close(point.x,prev.x)?point.x>l+1e-4&&point.x<r-1e-4&&Math.min(Math.max(point.y,prev.y),b)-Math.max(Math.min(point.y,prev.y),t)>1e-4:true;
      if(hit)blockedSegments++;
    }
  }
}
const groupViolations=[];
for(const group of input.groups){
  const members=new Set(group.memberNodeIndices),memberNodes=[...members].map(i=>input.nodes[i]);
  const bounds={left:Math.min(...memberNodes.map(n=>gpu.nodeCenters[input.nodes.indexOf(n)].x-n.width/2))-input.grid.groupPadding,right:Math.max(...memberNodes.map(n=>gpu.nodeCenters[input.nodes.indexOf(n)].x+n.width/2))+input.grid.groupPadding,top:Math.min(...memberNodes.map(n=>gpu.nodeCenters[input.nodes.indexOf(n)].y-n.height/2))-input.grid.groupPadding-input.grid.groupHeaderHeight,bottom:Math.max(...memberNodes.map(n=>gpu.nodeCenters[input.nodes.indexOf(n)].y+n.height/2))+input.grid.groupPadding};
  for(let n=0;n<input.nodes.length;n++)if(!members.has(n)){const node=input.nodes[n],c=gpu.nodeCenters[n],gap=8;if(c.x-node.width/2<bounds.right+gap&&c.x+node.width/2>bounds.left-gap&&c.y-node.height/2<bounds.bottom+gap&&c.y+node.height/2>bounds.top-gap)groupViolations.push(`external-node:${node.id}`);}
  for(let i=0;i<input.edges.length;i++){
    const edge=input.edges[i],route=gpu.routes[i],seen=new Set();
    for(let p=1;p<route.points.length;p++){const a=route.points[p-1],b=route.points[p];
      if(close(a.y,b.y)){for(const x of [bounds.left,bounds.right])if(x>=Math.min(a.x,b.x)-1e-4&&x<=Math.max(a.x,b.x)+1e-4&&a.y>bounds.top+1e-4&&a.y<bounds.bottom-1e-4)seen.add(`${x},${a.y}`);}
      else if(close(a.x,b.x)){for(const y of [bounds.top,bounds.bottom])if(y>=Math.min(a.y,b.y)-1e-4&&y<=Math.max(a.y,b.y)+1e-4&&a.x>bounds.left+1e-4&&a.x<bounds.right-1e-4)seen.add(`${a.x},${y}`);}
    }
    const expected=members.has(edge.sourceNode)!==members.has(edge.targetNode)?1:0;
    if(seen.size!==expected)groupViolations.push(`route:${edge.id}:contacts=${seen.size}:expected=${expected}`);
  }
}
const exactAudit=auditRouteContacts(gpu.routes);
let measuredBends=0,measuredLength=0;
for(let e=0;e<gpu.routes.length;e++){
  const points=gpu.routes[e].points;let lastAxis=-1;
  for(let p=1;p<points.length;p++){
    const axis=close(points[p].y,points[p-1].y)?0:1;
    if(lastAxis>=0&&lastAxis!==axis)measuredBends++;
    lastAxis=axis;measuredLength+=Math.abs(points[p].x-points[p-1].x)+Math.abs(points[p].y-points[p-1].y);
  }
}
const metricErrors=Number(exactAudit.contactCount+exactAudit.overlapCount!==gpu.quality.crossings)+Number(measuredBends!==gpu.quality.bends)+Number(!close(measuredLength,gpu.quality.length));
const checks={endpointErrors,diagonalSegments,offGridPoints,nodeOverlaps,blockedSegments,groupBoundaryClean:groupViolations.length===0,groupViolations,exactRouteContacts:exactAudit.contactCount,overlapConflicts:exactAudit.overlapCount,contactPairs:exactAudit.routePairCount,measuredBends,measuredLength,metricErrors};
if([endpointErrors,diagonalSegments,offGridPoints,nodeOverlaps,blockedSegments,metricErrors].some(value=>value)||groupViolations.length)throw new Error(`prototype hard checks failed: ${JSON.stringify({checks,gpuQuality:gpu.quality})}`);
const snapshot={prototype:"isolated-all-gpu-grid-orthogonal-v2",inputContract:input.inputContract,runId:`gridgpu-${Date.now()}-${randomUUID().slice(0,8)}`,createdAt:new Date().toISOString(),source:input.source,sourceScope:input.sourceScope,portContract:input.portContract,grid:input.grid,search:input.search,device:gpu.device,quality:gpu.quality,chainSummary:gpu.chainSummary,checks,exactAudit,transfer:gpu.transfer,timing:gpu.timing,nodes:input.nodes.map((node,index)=>({...node,center:gpu.nodeCenters[index]})),edges:input.edges,groups:input.groups,routes:gpu.routes.map((route,index)=>({...route,label:input.edges[index].label}))};
const snapshotPath=resolve(root,"artifacts/grid-gpu-prototype/current.json");
const runsDir=resolve(root,"artifacts/grid-gpu-prototype/runs");
await mkdir(runsDir,{recursive:true});
await writeFile(resolve(runsDir,`${snapshot.runId}.json`),JSON.stringify(snapshot,null,2));
let published=snapshot,publication="new-run";
try {
  const previous=JSON.parse(await (await import("node:fs/promises")).readFile(snapshotPath,"utf8"));
  const sameProfile=previous.inputContract===snapshot.inputContract&&previous.source===snapshot.source&&JSON.stringify(previous.grid)===JSON.stringify(snapshot.grid);
  if(sameProfile&&Number(previous.quality?.score)<=Number(snapshot.quality.score)){published=previous;publication="retained-better-current";}
} catch {}
if(publication==="new-run") {
  const temporary=`${snapshotPath}.${process.pid}.tmp`;
  await writeFile(temporary,JSON.stringify(snapshot,null,2));
  await rename(temporary,snapshotPath);
}
console.log(JSON.stringify({publication,runId:snapshot.runId,runPath:resolve(runsDir,`${snapshot.runId}.json`),currentRunId:published.runId,inputContract:snapshot.inputContract,device:snapshot.device,nodes:snapshot.nodes,routes:snapshot.routes,quality:snapshot.quality,currentQuality:published.quality,checks:snapshot.checks,timing:snapshot.timing,transfer:snapshot.transfer,search:snapshot.search}));
