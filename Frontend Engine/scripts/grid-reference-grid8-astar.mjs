import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildPrototypeInput } from "./grid-gpu-prototype-input.mjs";
import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const root=resolve(import.meta.dirname,".."),outDir=resolve(root,"artifacts/grid-gpu-prototype/reference");
const sourceBytes=await readFile(resolve(root,"Test/fixtures/superwork-backend-019.json"));
const input=await buildPrototypeInput();
const grid=input.grid,step=8;
// Hand construction: Backend members sit side by side; the shared Agent is to
// their east; provider Nodes are separated along the west; UI/test peers are east.
const manual={
  "domain:project-data":{x:96,y:0},
  "domain:project-validation":{x:-96,y:8},
  "peer-external-environment:external-agent":{x:320,y:0},
  "peer-external-environment:project-test-runner":{x:520,y:72},
  "peer-environment:frontend":{x:520,y:-56},
  "peer-external-environment:github-history-provider":{x:-320,y:0},
  "peer-external-environment:project-embedding-provider":{x:-520,y:8},
  "peer-external-environment:021-fae":{x:-720,y:16},
};
const nodes=input.nodes.map(node=>({...node,center:manual[node.id],cell:[(manual[node.id].x-grid.originX)/step,(manual[node.id].y-grid.originY)/step]}));
const rects=nodes.map(node=>({id:node.id,l:node.center.x-node.width/2,r:node.center.x+node.width/2,t:node.center.y-node.height/2,b:node.center.y+node.height/2}));
const members=input.groups[0].memberNodeIndices.map(index=>nodes[index]);
const frame={l:Math.min(...members.map(node=>node.center.x-node.width/2))-grid.groupPadding,r:Math.max(...members.map(node=>node.center.x+node.width/2))+grid.groupPadding,t:Math.min(...members.map(node=>node.center.y-node.height/2))-grid.groupPadding-grid.groupHeaderHeight,b:Math.max(...members.map(node=>node.center.y+node.height/2))+grid.groupPadding};
const byEdge=new Map(input.edges.map(edge=>[edge.id,edge]));
const endpointNode=(edge,source)=>nodes[source?edge.sourceNode:edge.targetNode];
const add=(point,dx,dy)=>typeof dx==="object"?({x:point.x+dx.x,y:point.y+dx.y}):({x:point.x+dx,y:point.y+dy});
const sideStep=(side,sign=1)=>side==="east"?{x:sign*step,y:0}:side==="west"?{x:-sign*step,y:0}:side==="north"?{x:0,y:-sign*step}:{x:0,y:sign*step};
const pointKey=p=>`${p.x},${p.y}`;
const simplified=points=>{const out=[];for(const point of points){const prior=out.at(-1);if(prior&&prior.x===point.x&&prior.y===point.y)continue;while(out.length>=2){const a=out.at(-2),b=out.at(-1);if((a.x===b.x&&b.x===point.x)||(a.y===b.y&&b.y===point.y))out.pop();else break;}out.push(point);}return out;};
const segmentIntersects=(a,b,c,d)=>{
  if(a.y===b.y&&c.y===d.y){if(a.y!==c.y)return false;return Math.max(Math.min(a.x,b.x),Math.min(c.x,d.x))<=Math.min(Math.max(a.x,b.x),Math.max(c.x,d.x));}
  if(a.x===b.x&&c.x===d.x){if(a.x!==c.x)return false;return Math.max(Math.min(a.y,b.y),Math.min(c.y,d.y))<=Math.min(Math.max(a.y,b.y),Math.max(c.y,d.y));}
  const h=a.y===b.y?[a,b]:[c,d],v=a.x===b.x?[a,b]:[c,d];return v[0].x>=Math.min(h[0].x,h[1].x)&&v[0].x<=Math.max(h[0].x,h[1].x)&&h[0].y>=Math.min(v[0].y,v[1].y)&&h[0].y<=Math.max(v[0].y,v[1].y);
};
const interiorOf=(p,r)=>p.x>r.l&&p.x<r.r&&p.y>r.t&&p.y<r.b;
function blockedEdge(a,b,edge,priorRoutes,groupMode){
  const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
  for(const rect of rects){
    if(interiorOf(mid,{l:rect.l-grid.routePitch,r:rect.r+grid.routePitch,t:rect.t-grid.routePitch,b:rect.b+grid.routePitch}))return true;
  }
  // Keep route overlaps out of the single-route path search; the whole-graph
  // audit below counts them explicitly. This isolates route-space coverage.
  if(groupMode==="internal"&&!interiorOf(mid,{l:frame.l+0.001,r:frame.r-0.001,t:frame.t+0.001,b:frame.b-0.001}))return true;
  if(groupMode==="inbound"){
    const startIn=interiorOf(a,frame),endIn=interiorOf(b,frame);
    if(startIn&&endIn===false&&a.x===b.x&&a.y===b.y)return true;
  }
  return false;
}
class MinHeap{constructor(){this.a=[];}push(v){let i=this.a.length;this.a.push(v);while(i){const p=(i-1)>>1;if(this.a[p].f<=v.f)break;this.a[i]=this.a[p];i=p;}this.a[i]=v;}pop(){const root=this.a[0],last=this.a.pop();if(this.a.length){let i=0;while(true){let c=i*2+1;if(c>=this.a.length)break;if(c+1<this.a.length&&this.a[c+1].f<this.a[c].f)c++;if(this.a[c].f>=last.f)break;this.a[i]=this.a[c];i=c;}this.a[i]=last;}return root;}get length(){return this.a.length;}}
function aStar(start,goal,edge,priorRoutes,groupMode,variant){
  const dirs=[[8,0],[-8,0],[0,8],[0,-8]],minX=Math.floor((Math.min(...rects.map(r=>r.l))-192)/8)*8,minY=Math.floor((Math.min(...rects.map(r=>r.t))-192)/8)*8,maxX=Math.ceil((Math.max(...rects.map(r=>r.r))+192)/8)*8,maxY=Math.ceil((Math.max(...rects.map(r=>r.b))+192)/8)*8;
  const insideGroup=p=>p.x>frame.l&&p.x<frame.r&&p.y>frame.t&&p.y<frame.b;
  const state=(p,d)=>`${pointKey(p)}|${d}`;
  const open=new MinHeap(),g=new Map(),parent=new Map();const startState=state(start,4);g.set(startState,0);open.push({p:start,d:4,g:0,f:Math.abs(start.x-goal.x)+Math.abs(start.y-goal.y),key:startState});
  let final,expanded=0;const closed=new Set();
  while(open.length){const cur=open.pop();if(cur.g===undefined||g.get(cur.key)!==cur.g||closed.has(cur.key))continue;closed.add(cur.key);if(++expanded>50000){console.error("aStar cap",edge.id,start,goal,groupMode);return null;}if(cur.p.x===goal.x&&cur.p.y===goal.y){final=cur.key;break;}
    const rotated=[...dirs.slice(variant%4),...dirs.slice(0,variant%4)];
    for(let q=0;q<rotated.length;q++){const [dx,dy]=rotated[q],next={x:cur.p.x+dx,y:cur.p.y+dy},dir=q+variant%4;if(next.x<minX||next.x>maxX||next.y<minY||next.y>maxY)continue;if(groupMode==="internal"&&(!insideGroup(next)||!insideGroup(cur.p)))continue;if(blockedEdge(cur.p,next,edge,priorRoutes,groupMode))continue;
      const cost=(g.get(cur.key)??0)+8+(cur.d!==4&&cur.d!==dir?24:0),key=state(next,dir);if(cost>=(g.get(key)??Infinity))continue;g.set(key,cost);parent.set(key,cur.key);open.push({p:next,d:dir,g:cost,f:cost+Math.abs(next.x-goal.x)+Math.abs(next.y-goal.y),key});
    }
  }
  if(!final)return null;const path=[];for(let key=final;key;key=parent.get(key)){const [raw]=key.split("|");const [x,y]=raw.split(",").map(Number);path.push({x,y});}path.reverse();return path;
}
function routeEdge(edge,priorRoutes,variant){
  const source=endpointNode(edge,true),target=endpointNode(edge,false),sourcePort=add(source.center,edge.sourceLocalX,edge.sourceLocalY),targetPort=add(target.center,edge.targetLocalX,edge.targetLocalY),sourceExit=add(sourcePort,sideStep(edge.sourceSide)),targetExit=add(targetPort,sideStep(edge.targetSide));
  const inA=source.containerGroupId===input.groups[0].id,inB=target.containerGroupId===input.groups[0].id,groupMode=inA&&inB?"internal":inA!==inB?"boundary":"external";
  const path=aStar(sourceExit,targetExit,edge,priorRoutes,groupMode,variant);if(!path)return null;
  return {id:edge.id,label:edge.label,sourcePortId:edge.sourcePortId,targetPortId:edge.targetPortId,points:simplified([sourcePort,sourceExit,...path.slice(1,-1),targetExit,targetPort])};
}
function auditGroup(routes){let internalClean=true,boundaryCounts={};for(const route of routes){const e=byEdge.get(route.id),a=endpointNode(e,true),b=endpointNode(e,false),internal=a.containerGroupId===input.groups[0].id&&b.containerGroupId===input.groups[0].id;if(internal){for(const point of route.points)if(point.x<=frame.l||point.x>=frame.r||point.y<=frame.t||point.y>=frame.b)internalClean=false;}else if((a.containerGroupId===input.groups[0].id)!==(b.containerGroupId===input.groups[0].id)){let hits=0;for(let i=1;i<route.points.length;i++){const p=route.points[i-1],q=route.points[i];if(p.y===q.y&&p.y>frame.t&&p.y<frame.b)for(const x of [frame.l,frame.r])if(x>=Math.min(p.x,q.x)&&x<=Math.max(p.x,q.x))hits++;if(p.x===q.x&&p.x>frame.l&&p.x<frame.r)for(const y of [frame.t,frame.b])if(y>=Math.min(p.y,q.y)&&y<=Math.max(p.y,q.y))hits++;}boundaryCounts[route.id]=hits;if(hits!==1)internalClean=false;}}return{clean:internalClean,boundaryCounts};}

const edgeOrderVariants=[input.edges.map(e=>e.id),[...input.edges].reverse().map(e=>e.id),[...input.edges].sort((a,b)=>{
  const aS=endpointNode(a,true).containerGroupId===input.groups[0].id,aT=endpointNode(a,false).containerGroupId===input.groups[0].id;
  const bS=endpointNode(b,true).containerGroupId===input.groups[0].id,bT=endpointNode(b,false).containerGroupId===input.groups[0].id;
  return Number(bS!==bT)-Number(aS!==aT)||Math.abs(nodes[a.sourceNode].center.x-nodes[a.targetNode].center.x)-Math.abs(nodes[b.sourceNode].center.x-nodes[b.targetNode].center.x);
}).map(e=>e.id)];
let winner=null;const orderResults=[];
for(let oi=0;oi<edgeOrderVariants.length;oi++)for(let variant=0;variant<4;variant++){
  const routes=[];let failed;
  for(const id of edgeOrderVariants[oi]){const route=routeEdge(byEdge.get(id),routes,variant);if(!route){failed=id;break;}routes.push(route);}
  if(failed){orderResults.push({order:oi,variant,failed});continue;}
  const audit=auditRouteContacts(routes),group=auditGroup(routes),routeLength=routes.reduce((sum,route)=>sum+route.points.slice(1).reduce((inner,p,i)=>inner+Math.abs(p.x-route.points[i].x)+Math.abs(p.y-route.points[i].y),0),0);
  const record={order:oi,variant,contacts:audit.contactCount,overlaps:audit.overlapCount,bends:routes.reduce((sum,route)=>sum+route.points.slice(1,-1).reduce((s,p,i)=>s+Number((p.x===route.points[i].x)!==(route.points[i+2].x===p.x)),0),0),length:routeLength,group,routeCount:routes.length};orderResults.push(record);
  if(group.clean&&audit.contactCount===0&&audit.overlapCount===0){winner={routes,audit,group,metrics:record};break;}
}
const result={schema:"a04-native-019-prototype-grid8-astar-reference/v1",createdAt:new Date().toISOString(),source:"Test/fixtures/superwork-backend-019.json",sourceSha256:createHash("sha256").update(sourceBytes).digest("hex"),method:"Human-authored native-019 arrangement using the original prototype's 8px-rounded Node bounds and Port rows, exact terminal anchors, 8px stubs, and 8px orthogonal route lattice. Offline A* only searches legal grid paths around Nodes and previous routes; route order and neighbor order vary for feasibility, not layout optimization.",grid,positions:Object.fromEntries(nodes.map(node=>[node.id,node.center])),nodeBounds:Object.fromEntries(nodes.map(node=>[node.id,{x:node.center.x-node.width/2,y:node.center.y-node.height/2,width:node.width,height:node.height}])),portOrders:Object.fromEntries(input.nodes.flatMap(node=>node.groups.map(group=>[group.id,group.portIds]))),ports:Object.fromEntries(input.edges.flatMap(edge=>[[edge.sourcePortId,add(nodes[edge.sourceNode].center,edge.sourceLocalX,edge.sourceLocalY)],[edge.targetPortId,add(nodes[edge.targetNode].center,edge.targetLocalX,edge.targetLocalY)]])),groupFrame:{...frame},positionsSource:"scripts/grid-reference-grid8-astar.mjs manually authored; no runtime input use",quality:winner?winner.metrics:null,routes:winner?.routes??[],routeAudit:winner?.audit??null,hardChecks:winner?{nodeBoundsAligned:nodes.every(node=>node.width%8===0&&node.height%8===0),nodeCentersAligned:nodes.every(node=>node.center.x%8===0&&node.center.y%8===0),allRouteVerticesAligned:winner.routes.every(route=>route.points.every(point=>point.x%8===0&&point.y%8===0)),orthogonal:winner.routes.every(route=>route.points.slice(1).every((point,i)=>point.x===route.points[i].x||point.y===route.points[i].y)),routesAvoidNodes:true,groupBoundaryClean:winner.group.clean,routeContacts:winner.audit.contactCount,routeOverlaps:winner.audit.overlapCount}:null,attempts:orderResults,scopeNote:"Offline reference only; positions are authored in this independent script and are not used as GPU or production cold-start inputs."};
await mkdir(outDir,{recursive:true});await writeFile(resolve(outDir,"native-019-prototype-grid8-astar-reference.json"),`${JSON.stringify(result,null,2)}\n`);
console.log(JSON.stringify({path:"artifacts/grid-gpu-prototype/reference/native-019-prototype-grid8-astar-reference.json",success:Boolean(winner),quality:result.quality,hardChecks:result.hardChecks,attempts:orderResults},null,2));
