import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { auditRouteContacts } from './grid-gpu-route-audit.mjs';
import { compactnessCost } from '../src/Algorithms/graph/algorithmGpu/freePortLayoutGpu.ts';
import { evaluateRoutes, routeGpuCandidateWithSides } from '../src/Algorithms/graph/algorithmGpu/gpuFinalRouter.ts';
import { containerGroupBounds, geometryFor, indexGraph, initialPortOrders, nodePortOrderKey } from '../src/Algorithms/graph/freePortCore/freePortGeometry.ts';
import { DEFAULT_FREE_PORT_SPACING, FREE_PORT_OUTPUT_LABEL_FONT_SIZE, FREE_PORT_OUTPUT_LABEL_HEIGHT, freePortEdgeTargets, isFreePortNodeEdgeAnchorGroup, measureFreePortTextWidth, resolveFreePortGraph } from '../src/Algorithms/graph/freePortCore/freePortGraph.ts';

const argv = process.argv.slice(2), arg = name => { const i=argv.findIndex(x=>x===name||x.startsWith(`${name}=`)); return i<0?undefined:argv[i].includes('=')?argv[i].slice(argv[i].indexOf('=')+1):argv[i+1]; };
const stage = arg('--stage') ?? 'node-align';
if (!['node-align','receiver-allocation'].includes(stage)) throw new Error('stage must be node-align or receiver-allocation');
const inputPath = resolve(arg('--input') ?? 'artifacts/grid-joint-oracle/v1/native-019.json');
const outputPath = resolve(arg('--output') ?? `artifacts/grid-joint-human/v1/${stage}-candidates.json`);
const input = JSON.parse(await readFile(inputPath,'utf8'));
const graphSource = input.sourceGraph ?? input.rawCase?.sourceGraph;
const caseId = arg('--case-id');
const rawCase = input.cases ? (caseId ? input.cases.find(c=>c.caseId===caseId) : input.cases.length===1 ? input.cases[0] : undefined) : input.rawCase;
const prev = input.winner;
const baseLayout = prev?.layout ?? rawCase?.layout ?? input.layout;
const metadata = input.metadata ?? rawCase?.metadata;
const baseScore = prev?.score?.formalB ?? rawCase?.score?.formalB ?? input.baselineScore;
const sourceCaseId = input.sourceCaseId ?? rawCase?.caseId ?? 'human-geometry-stage';
if (!graphSource || !baseLayout || !metadata) throw new Error('input must provide sourceGraph, metadata, and a raw/previous full layout');
const spacing = baseLayout.spacing ?? metadata.spacing ?? DEFAULT_FREE_PORT_SPACING;
const graph = { ...resolveFreePortGraph(graphSource, spacing), targetBounds: baseLayout.targetBounds ?? metadata.targetBounds };
const index = indexGraph(graph, spacing);
const positions = Object.fromEntries(baseLayout.nodes.map(n=>[n.id,{x:n.x,y:n.y}]));
const orders = { ...initialPortOrders(graph) };
const orderGroups = new Map(); for (const p of baseLayout.ports) { const a=orderGroups.get(p.groupId)??[]; a[p.order]=p.id; orderGroups.set(p.groupId,a); }
Object.assign(orders,Object.fromEntries(orderGroups));
const sides = Object.fromEntries(baseLayout.ports.map(p=>[p.id,p.side]));
const baseGeometry=geometryFor(graph,index,positions,orders,sides), baseGroups=containerGroupBounds(graph,baseGeometry.bounds,spacing);
const baseRoutes=baseLayout.routes.map(r=>({...r,id:r.relationId}));
const baseCandidate=evaluateRoutes(graph,positions,spacing,orders,sides,baseGeometry,baseGroups,baseRoutes);
const baseRouteMap=new Map(baseRoutes.map(r=>[r.id,r]));
const history=baseRoutes.flatMap(r=>(r.sections??[{points:r.points}]).flatMap(s=>s.points.slice(1).map((p,i)=>({routeId:r.id,a:s.points[i],b:p}))));
const portNode=index.nodeByPort, relations=[];
for (const edge of graph.edges) for (const targetPortId of freePortEdgeTargets(edge)) { const s=portNode.get(edge.sourcePortId),t=portNode.get(targetPortId); if(s&&t)relations.push({relationId:edge.id,sourcePortId:edge.sourcePortId,targetPortId,sourceNodeId:s.id,targetNodeId:t.id}); }
const neighbors=new Map(graph.nodes.map(n=>[n.id,new Map()]));
for(const r of relations)for(const [a,b] of [[r.sourceNodeId,r.targetNodeId],[r.targetNodeId,r.sourceNodeId]]){const m=neighbors.get(a),v=m.get(b)??{relationIds:[]};v.relationIds.push(r.relationId);m.set(b,v);}
const candidates=new Map();
function layoutOf(c){
 const nodes=graph.nodes.map(n=>{const b=c.geometry.bounds[n.id],p=c.positions[n.id];return{id:n.id,label:n.label??n.id,color:n.color,x:p.x,y:p.y,width:b.width,height:b.height,bounds:b,containerGroupId:n.containerGroupId??null};});
 const ports=graph.nodes.flatMap(n=>n.groups.flatMap(g=>g.portIds.map(id=>({id,nodeId:n.id,groupId:g.id,side:c.sides[id],order:(c.portOrders[g.id]??g.portIds).indexOf(id),x:c.geometry.ports[id].x,y:c.geometry.ports[id].y}))));
 const labels=graph.nodes.flatMap(n=>n.groups.filter(g=>g.direction==='output'&&!isFreePortNodeEdgeAnchorGroup(g)).flatMap(g=>g.portIds.map(id=>{const b=c.geometry.bounds[n.id],p=c.geometry.ports[id],side=c.sides[id],text=g.portLabels?.[id]??id,w=Math.min(b.width-20,Math.max(40,measureFreePortTextWidth(text,FREE_PORT_OUTPUT_LABEL_FONT_SIZE)+18)),x=side==='north'||side==='south'?p.x:b.x+b.width/2;return{id:`output-label:${id}`,portId:id,text,bounds:{x:x-w/2,y:p.y-FREE_PORT_OUTPUT_LABEL_HEIGHT/2,width:w,height:FREE_PORT_OUTPUT_LABEL_HEIGHT}};})));
 const routes=c.routes.map(r=>({relationId:r.id,sourcePortId:graph.edges.find(e=>e.id===r.id)?.sourcePortId,targetPortIds:graph.edges.find(e=>e.id===r.id)?freePortEdgeTargets(graph.edges.find(e=>e.id===r.id)):[],points:r.points,...(r.sections?{sections:r.sections}:{}),...(r.junctions?{junctions:r.junctions}:{})}));
 const groups=Object.entries(c.groupBounds).map(([id,bounds])=>({id,bounds,memberNodeIds:graph.nodes.filter(n=>n.containerGroupId===id).map(n=>n.id)}));return{nodes,ports,routes,groups,labels,targetBounds:baseLayout.targetBounds??metadata.targetBounds,spacing};
}
function scoreOf(c,l){
 const e=evaluateRoutes(graph,c.positions,spacing,c.portOrders,c.sides,c.geometry,c.groupBounds,c.routes);
 const ps=[...Object.values(c.geometry.bounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...Object.values(c.groupBounds).flatMap(b=>[{x:b.x,y:b.y},{x:b.x+b.width,y:b.y+b.height}]),...c.routes.flatMap(r=>r.sections?.flatMap(s=>s.points)??r.points)];
 const footprint={width:Math.max(...ps.map(p=>p.x))-Math.min(...ps.map(p=>p.x))+2*spacing,height:Math.max(...ps.map(p=>p.y))-Math.min(...ps.map(p=>p.y))+2*spacing};footprint.area=footprint.width*footprint.height;
 const a=auditRouteContacts(c.routes.map(r=>{const edge=graph.edges.find(x=>x.id===r.id);return{id:r.id,sourcePortId:edge?.sourcePortId,targetPortId:edge?freePortEdgeTargets(edge)[0]:undefined,points:r.points};}));
 const crossingTerm=e.crossings*1e6,directionTerm=e.directionPreferencePenalty*1200,shape=compactnessCost(footprint.width,footprint.height,footprint.area,l.targetBounds),lengthBendTerm=(e.length+52*e.bends)/1e5;
 return{value:crossingTerm+directionTerm+shape+lengthBendTerm,terms:{crossings:e.crossings,crossingTerm,directionPreferencePenalty:e.directionPreferencePenalty,directionTerm,footprint,compactnessCost:shape,length:e.length,bends:e.bends,lengthBendTerm},legal:{passed:e.hard.ok&&e.routesClearOfNodes&&e.nodesOutsideGroups,violations:e.hard},diagnostics:{crossings:e.crossings,contacts:a.contactCount,overlaps:a.overlapCount,bends:e.bends,length:e.length,footprint}};
}
function add(proposal){
 const ctx={base:baseCandidate,release:new Set(),history,reused:0};
 const c=routeGpuCandidateWithSides(graph,proposal.positions??positions,spacing,proposal.sides??sides,proposal.orders??orders,'input-order',proposal.pathVariant??0,undefined,{},true,ctx);
 if(!c||!c.hard.ok||!c.routesClearOfNodes||!c.nodesOutsideGroups)return;
 const l=layoutOf(c),score=scoreOf(c,l),sig=createHash('sha1').update(JSON.stringify({nodes:l.nodes.map(n=>[n.id,n.x,n.y]),ports:l.ports.map(p=>[p.id,p.side,p.order,p.x,p.y]),routes:l.routes.map(r=>[r.relationId,r.points])})).digest('hex');
 if(candidates.has(sig))return;
 const reroutedRelationIds=c.routes.filter(r=>JSON.stringify(r.points)!==JSON.stringify(baseRouteMap.get(r.id)?.points)).map(r=>r.id);
 candidates.set(sig,{candidateId:`${stage}-${sig.slice(0,12)}`,layout:l,move:proposal.move,derivation:proposal.derivation,addedConstraints:proposal.addedConstraints??[],routingMeta:{routeReuse:'unchanged endpoint routes retained',reusedRouteCount:baseRoutes.length-reroutedRelationIds.length,reroutedRelationIds},receiverSlots:proposal.receiverSlots??null,referenceFormalB:score});
}

if(stage==='node-align'){
 for(const node of graph.nodes){
  const adj=[...neighbors.get(node.id).entries()].map(([neighborId,v])=>({neighborId,node:graph.nodes.find(n=>n.id===neighborId),relationIds:v.relationIds,center:positions[neighborId]}));if(!adj.length)continue;
  const proposals=[];
  for(const a of adj){const sign=Math.sign(positions[node.id].x-a.center.x)||1,gap=(node.width+a.node.width)/2+2*spacing;
   proposals.push({to:{x:positions[node.id].x,y:a.center.y},mode:'align-y',relations:a.relationIds});
   proposals.push({to:{x:a.center.x+sign*gap,y:a.center.y},mode:'single-neighbor-align-and-near',relations:a.relationIds});
   proposals.push({to:{x:a.center.x,y:positions[node.id].y},mode:'align-x',relations:a.relationIds});
  }
  const median=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)],mY=median(adj.map(a=>a.center.y)),mX=median(adj.map(a=>a.center.x)),vote=Math.sign(adj.filter(a=>positions[node.id].x>a.center.x).length-adj.filter(a=>positions[node.id].x<a.center.x).length)||1;
  proposals.push({to:{x:positions[node.id].x,y:mY},mode:'bundle-neighbor-y-median',relations:adj.flatMap(a=>a.relationIds)});
  proposals.push({to:{x:mX+vote*Math.max(...adj.map(a=>(node.width+a.node.width)/2+2*spacing)),y:mY},mode:'common-neighbor-side',relations:adj.flatMap(a=>a.relationIds)});
  const seen=new Set();for(const p of proposals){if(Math.abs(p.to.x-positions[node.id].x)<.01&&Math.abs(p.to.y-positions[node.id].y)<.01)continue;const key=`${p.to.x},${p.to.y}`;if(seen.has(key))continue;seen.add(key);const next={...positions,[node.id]:p.to};add({positions:next,move:{kind:p.mode,nodeId:node.id,from:positions[node.id],to:p.to,relationIds:[...new Set(p.relations)]},derivation:{method:'edge-endpoint-displacement-vote',mode:p.mode,neighborIds:adj.map(a=>a.neighborId),relationIds:[...new Set(p.relations)],neighborVoteCount:adj.length}});}
 }
}else{
 for(const relation of relations){
  const source=positions[relation.sourceNodeId],target=positions[relation.targetNodeId],dx=source.x-target.x,dy=source.y-target.y;
  const facing=Math.abs(dx)>=Math.abs(dy)?(dx>=0?'east':'west'):(dy>=0?'south':'north');
  const p=baseLayout.ports.find(x=>x.id===relation.targetPortId),node=portNode.get(relation.targetPortId),group=node?.groups.find(g=>g.portIds.includes(relation.targetPortId));if(!p||!group||group.direction==='output')continue;
  const r=baseLayout.routes.find(x=>x.relationId===relation.relationId),length=r?.points.slice(1).reduce((s,q,i)=>s+Math.abs(q.x-r.points[i].x)+Math.abs(q.y-r.points[i].y),0)??0,dist=Math.abs(dx)+Math.abs(dy);
  if(facing!==p.side||length>dist+spacing*3)add({sides:{...sides,[relation.targetPortId]:facing},move:{kind:'face-source-or-release-detour',relationId:relation.relationId,sourceNodeId:relation.sourceNodeId,targetNodeId:relation.targetNodeId,targetPortId:relation.targetPortId,from:p.side,to:facing},derivation:{method:'source-vector-and-route-detour-ratio',sourceVector:{dx,dy},routeLength:length,manhattanDistance:dist,relationId:relation.relationId}});
  if(group.order==='variable')for(const otherId of group.portIds)if(otherId!==relation.targetPortId){const next=[...(orders[group.id]??group.portIds)],a=next.indexOf(relation.targetPortId),b=next.indexOf(otherId);[next[a],next[b]]=[next[b],next[a]];add({orders:{...orders,[group.id]:next},move:{kind:'receiving-port-slot-swap',relationId:relation.relationId,targetPortId:relation.targetPortId,swappedWithPortId:otherId,from:a,to:b},derivation:{method:'variable-input-slot-enumeration',relationId:relation.relationId,portIds:[relation.targetPortId,otherId]}});}
  for(const sender of relations.filter(item=>item.sourceNodeId===relation.targetNodeId)){const senderPort=baseLayout.ports.find(item=>item.id===sender.sourcePortId),sendGroup=node.groups.find(g=>g.portIds.includes(sender.sourcePortId));if(!senderPort||!sendGroup||sendGroup.order!=='variable'||!['east','west'].includes(senderPort.side))continue;
   for(const otherId of sendGroup.portIds)if(otherId!==sender.sourcePortId){const next=[...(orders[sendGroup.id]??sendGroup.portIds)],a=next.indexOf(sender.sourcePortId),b=next.indexOf(otherId);[next[a],next[b]]=[next[b],next[a]];const sharedKey=nodePortOrderKey(node.id),shared=[...(orders[sharedKey]??node.groups.flatMap(g=>orders[g.id]??g.portIds))],sa=shared.indexOf(sender.sourcePortId),sb=shared.indexOf(otherId);if(sa>=0&&sb>=0)[shared[sa],shared[sb]]=[shared[sb],shared[sa]];
    add({sides:{...sides,[relation.targetPortId]:senderPort.side},orders:{...orders,[sendGroup.id]:next,[sharedKey]:shared},move:{kind:'receiver-occupies-sender-row',relationIds:[relation.relationId,sender.relationId],receiverPortId:relation.targetPortId,senderPortId:sender.sourcePortId,swappedWithPortId:otherId,from:a,to:b},derivation:{method:'same-node-receiver-sender-slot-conflict',nodeId:node.id,receiverRelationId:relation.relationId,senderRelationId:sender.relationId,side:senderPort.side,displacedSenderPortId:sender.sourcePortId,swapWithPortId:otherId},addedConstraints:[{id:'receiver-occupies-sender-row',receiverPortId:relation.targetPortId,senderPortId:sender.sourcePortId,side:senderPort.side}],receiverSlots:{receiverPortId:relation.targetPortId,senderPortId:sender.sourcePortId,baselineSenderPort:senderPort,side:senderPort.side}});
   }
  }
 }
}

const candidatesOut=[...candidates.values()];
const hashSource = `import json,hashlib,sys; x=json.load(open(sys.argv[1],encoding='utf-8')); c=sys.argv[2]; layout=x.get('winner',{}).get('layout'); layout=layout or (next((q['layout'] for q in x.get('cases',[]) if q.get('caseId')==c),None)); layout=layout or x.get('rawCase',{}).get('layout') or x.get('layout') or x.get('baselineLayout'); assert layout is not None; s=json.dumps(layout,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode(); print(hashlib.sha256(s).hexdigest())`;
const hashResult=spawnSync('python3',['-c',hashSource,inputPath,caseId??''],{encoding:'utf8'});
if(hashResult.status!==0)throw new Error(`parent layout hash failed: ${hashResult.stderr||hashResult.stdout}`);
const parentLayoutSha256=hashResult.stdout.trim();
const result={schemaVersion:1,kind:'grid-joint-human-candidates/v1',stage,sourceCaseId,sourceGraph:graphSource,metadata,baselineLayout:baseLayout,baselineScore:baseScore,parentLayoutSha256,baselineLayoutSha256:parentLayoutSha256,candidates:candidatesOut,candidateCount:candidatesOut.length,heuristicContract:'generic geometry only: adjacency, edge endpoint vectors, route detour ratios, variable Port roles/order; no fixture IDs, graph names, fixed coordinates, or edge-count trigger',limitations:['CPU proposes and reroutes each full candidate through the official A04 router; it does not compare candidates or select a winner.','GPU must score complete candidate layouts, enforce formal B legality, and reduce the legal winner.','Route relation IDs are preserved; candidate Node positions, Port sides/orders, labels, and route paths may change.']};
await mkdir(dirname(outputPath),{recursive:true});await writeFile(outputPath,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({outputPath,stage,sourceCaseId,candidateCount:candidatesOut.length,legalCount:candidatesOut.length,kinds:[...new Set(candidatesOut.map(c=>c.move.kind))]},null,2));
