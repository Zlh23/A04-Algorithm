import { auditRouteContacts } from "./grid-gpu-route-audit.mjs";

const EPS = 1e-4;
const near = (a,b) => Math.abs(a-b) <= EPS;
const pathLength = p => p.slice(1).reduce((s,q,i)=>s+Math.abs(q.x-p[i].x)+Math.abs(q.y-p[i].y),0);
const pathBends = p => p.slice(1,-1).reduce((s,q,i)=>s+((Math.abs(q.x-p[i].x)<EPS)!==(Math.abs(p[i+2].x-q.x)<EPS)?1:0),0);
const push = (p,x,y) => { const q=p.at(-1); if(!q||!near(q.x,x)||!near(q.y,y))p.push({x,y}); };
const pairConflicts = (a,b) => { const r=auditRouteContacts([a,b]); return r.contactCount+r.overlapCount; };

function routeOption(option,ax,ay,bx,by,ol,orr,ot,ob,gl,gr,gt,gb){
 const p=[];push(p,ax,ay);
 if(option===0){push(p,bx,ay);push(p,bx,by)}
 else if(option===1){push(p,ax,by);push(p,bx,by)}
 else if(option===2){push(p,ax,ot);push(p,bx,ot);push(p,bx,by)}
 else if(option===3){push(p,ax,ob);push(p,bx,ob);push(p,bx,by)}
 else if(option===4){push(p,ol,ay);push(p,ol,by);push(p,bx,by)}
 else if(option===5){push(p,orr,ay);push(p,orr,by);push(p,bx,by)}
 else if(option===6){const x=gl-8;push(p,x,ay);push(p,x,by);push(p,bx,by)}
 else if(option===7){const x=gr+8;push(p,x,ay);push(p,x,by);push(p,bx,by)}
 else if(option===8){const y=gt-8;push(p,ax,y);push(p,bx,y);push(p,bx,by)}
 else if(option===9){const y=gb+8;push(p,ax,y);push(p,bx,y);push(p,bx,by)}
 else if(option===10){const x=gl+8;push(p,x,ay);push(p,x,by);push(p,bx,by)}
 else if(option===11){const x=gr-8;push(p,x,ay);push(p,x,by);push(p,bx,by)}
 else if(option===12){const y=gt+8;push(p,ax,y);push(p,bx,y);push(p,bx,by)}
 else {const y=gb-8;push(p,ax,y);push(p,bx,y);push(p,bx,by)}
 return p;
}

function makeContext(input,cells){
 const g=input.grid,nodes=input.nodes.map((node,i)=>({...node,center:{x:g.originX+cells[i*2]*g.stepX,y:g.originY+cells[i*2+1]*g.stepY}}));
 const rects=nodes.map(n=>({l:n.center.x-n.width/2,r:n.center.x+n.width/2,t:n.center.y-n.height/2,b:n.center.y+n.height/2}));
 let hasGroup=input.groups.length>0,gl=Infinity,gr=-Infinity,gt=Infinity,gb=-Infinity;
 if(hasGroup)for(const i of input.groups[0].memberNodeIndices){const x=rects[i];gl=Math.min(gl,x.l);gr=Math.max(gr,x.r);gt=Math.min(gt,x.t);gb=Math.max(gb,x.b)}
 if(hasGroup){gl-=g.groupPadding;gr+=g.groupPadding;gt-=g.groupPadding+g.groupHeaderHeight;gb+=g.groupPadding}
 const all=rects,ol=Math.floor((Math.min(...all.map(x=>x.l))-g.routePitch)/g.routePitch)*g.routePitch,
   orr=Math.ceil((Math.max(...all.map(x=>x.r))+g.routePitch)/g.routePitch)*g.routePitch,
   ot=Math.floor((Math.min(...all.map(x=>x.t))-g.routePitch)/g.routePitch)*g.routePitch,
   ob=Math.ceil((Math.max(...all.map(x=>x.b))+g.routePitch)/g.routePitch)*g.routePitch;
 let hardReason="";
 for(let i=0;i<nodes.length;i++)for(let j=0;j<i;j++)if(Math.abs(nodes[i].center.x-nodes[j].center.x)<(nodes[i].width+nodes[j].width)/2&&Math.abs(nodes[i].center.y-nodes[j].center.y)<(nodes[i].height+nodes[j].height)/2)hardReason="node-overlap";
 if(!hardReason&&hasGroup)for(let i=0;i<nodes.length;i++)if(!input.groups[0].memberNodeIndices.includes(i)){const x=rects[i];if(x.l<gr+8&&x.r>gl-8&&x.t<gb+8&&x.b>gt-8)hardReason="external-node-group-clearance"}
 return {nodes,rects,hasGroup,gl,gr,gt,gb,ol,orr,ot,ob,hardReason};
}

function blockedByNode(path,ctx){
 for(let p=1;p<path.length;p++)for(const r of ctx.rects){const a=path[p-1],b=path[p];if(near(a.y,b.y)){if(a.y>r.t+EPS&&a.y<r.b-EPS&&Math.min(Math.max(a.x,b.x),r.r)-Math.max(Math.min(a.x,b.x),r.l)>EPS)return true;}else if(near(a.x,b.x)){if(a.x>r.l+EPS&&a.x<r.r-EPS&&Math.min(Math.max(a.y,b.y),r.b)-Math.max(Math.min(a.y,b.y),r.t)>EPS)return true}else return true}
 return false;
}
function boundaryContacts(path,ctx){
 const seen=new Set();for(let i=1;i<path.length;i++){const a=path[i-1],b=path[i];if(near(a.y,b.y)&&a.y>ctx.gt+EPS&&a.y<ctx.gb-EPS){for(const x of [ctx.gl,ctx.gr])if(x>=Math.min(a.x,b.x)-EPS&&x<=Math.max(a.x,b.x)+EPS)seen.add(`${x},${a.y}`)}else if(near(a.x,b.x)&&a.x>ctx.gl+EPS&&a.x<ctx.gr-EPS){for(const y of [ctx.gt,ctx.gb])if(y>=Math.min(a.y,b.y)-EPS&&y<=Math.max(a.y,b.y)+EPS)seen.add(`${a.x},${y}`)}}return seen.size;
}

function routeCandidates(input,ctx,edgeIndex,priorRoutes){
 const edge=input.edges[edgeIndex],g=input.grid,a=ctx.nodes[edge.sourceNode].center,b=ctx.nodes[edge.targetNode].center,
  x1=a.x+edge.sourceLocalX,y1=a.y+edge.sourceLocalY,x2=b.x+edge.targetLocalX,y2=b.y+edge.targetLocalY,
  aExit=x1+(edge.sourceSide==="east"?1:-1)*g.stub,bExit=x2+(edge.targetSide==="east"?1:-1)*g.stub,
  agx=edge.sourceSide==="east"?Math.ceil(aExit/g.routePitch)*g.routePitch:Math.floor(aExit/g.routePitch)*g.routePitch,
  bgx=edge.targetSide==="east"?Math.ceil(bExit/g.routePitch)*g.routePitch:Math.floor(bExit/g.routePitch)*g.routePitch,
  agy=Math.round(y1/g.routePitch)*g.routePitch,bgy=Math.round(y2/g.routePitch)*g.routePitch;
 const candidates=[];
 for(let option=0;option<(ctx.hasGroup?14:6);option++){
  const aIn=ctx.hasGroup&&input.groups[0].memberNodeIndices.includes(edge.sourceNode),bIn=ctx.hasGroup&&input.groups[0].memberNodeIndices.includes(edge.targetNode);
  if(aIn&&bIn&&option<10)continue;if(!aIn&&!bIn&&option>=10)continue;
  const core=routeOption(option,agx,agy,bgx,bgy,ctx.ol,ctx.orr,ctx.ot,ctx.ob,ctx.gl,ctx.gr,ctx.gt,ctx.gb),p=[];
  push(p,x1,y1);push(p,aExit,y1);push(p,agx,y1);push(p,agx,agy);for(let k=1;k<core.length;k++)push(p,core[k].x,core[k].y);push(p,bgx,y2);push(p,bExit,y2);push(p,x2,y2);
  if(blockedByNode(p,ctx))continue;
  if(ctx.hasGroup){const expected=Number(aIn!==bIn);if(boundaryContacts(p,ctx)!==expected)continue}
  const route={id:edge.id,sourcePortId:edge.sourcePortId,targetPortId:edge.targetPortId,points:p},conflicts=priorRoutes.reduce((s,r)=>s+pairConflicts(route,r),0),bends=pathBends(p),length=pathLength(p);
  candidates.push({option,route,conflicts,bends,length,cost:conflicts*1_000_000+bends*100+length});
 }
 return candidates;
}

export function evaluatePlacement(input,cells,order=[...input.edges.keys()],routeChoices=null){
 const ctx=makeContext(input,cells);if(ctx.hardReason)return {valid:false,reason:ctx.hardReason,score:1e20,options:[],routes:[],chosenOptions:[],crossings:0,bends:0,length:0};
 const routes=[],options=Array(input.edges.length),chosenOptions=Array(input.edges.length).fill(-1);let crossings=0,bends=0,length=0;
 for(const e of order){const candidates=routeCandidates(input,ctx,e,routes);options[e]=candidates;if(!candidates.length)return {valid:false,reason:`no-route:${input.edges[e].id}`,score:1e19,options,routes,chosenOptions,crossings,bends,length};candidates.sort((a,b)=>a.cost-b.cost||a.option-b.option);const requested=routeChoices?.[e]??-1,chosen=requested>=0?candidates.find(item=>item.option===requested):candidates[0];if(!chosen)return {valid:false,reason:`route-choice-invalid:${input.edges[e].id}:${requested}`,score:1e19,options,routes,chosenOptions,crossings,bends,length};chosenOptions[e]=chosen.option;routes.push(chosen.route);crossings+=chosen.conflicts;bends+=chosen.bends;length+=chosen.length;}
 return {valid:true,score:crossings*1_000_000+bends*100+length,crossings,bends,length,routes,options,chosenOptions};
}

export function compareGpuTraceToOracle(input,diagnostic){
 const trace=diagnostic?.trace??[],winnerChain=diagnostic?.winnerChain??0;let cells=input.nodes.flatMap(n=>n.cell),current=evaluatePlacement(input,cells),best=current,errors=[],accepted=0,rejected=0,invalid=0,outside=0,improvements=0,unique=new Set([cells.join(",")]),state=(input.search.seed^Math.imul(winnerChain+1,0x9e3779b9))>>>0;
 const fail=(step,field,expected,actual)=>errors.push({step,field,expected,actual});
 for(let step=0;step<trace.length;step++){
  const row=trace[step],m=row.meta,s=row.scores;let a=(state*1664525+1013904223)>>>0;const node=a%input.nodes.length;a=(a*1664525+1013904223)>>>0;const axis=a&1;a=(a*1664525+1013904223)>>>0;const dir=(a&1)?1:-1;
  if((m[11]>>>0)!==state||m[2]!==node||m[3]!==axis||m[4]!==dir)fail(step,"rng-proposal",{state,node,axis,dir},m.slice(2,13));
  const beforeState=[...cells],beforeValid=current.valid,candidateCells=[...cells],slot=node*2+axis,old=cells[slot],next=old+dir,outOfGrid=next<0||next>=(axis===0?input.grid.width:input.grid.height);candidateCells[slot]=next;
  const candidate=outOfGrid?{valid:false,reason:"outside-grid",score:1e20,options:[],routes:[],crossings:0,bends:0,length:0}:evaluatePlacement(input,candidateCells),gpuCandidateScore=s[2];
  if(Math.abs(s[1]-current.score)>.51)fail(step,"before-score",current.score,s[1]);
  if(candidate.valid){if(Math.abs(gpuCandidateScore-candidate.score)>.51)fail(step,"proposal-score",candidate.score,gpuCandidateScore);for(let e=0;e<input.edges.length;e++){const gt=row.edges[e],oracle=candidate.options[e]??[],chosen=oracle[0];const validCount=gt.validOptionCount;if(validCount!==oracle.length)fail(step,`edge-${e}-valid-options`,oracle.length,validCount);if(!chosen||gt.chosenOption!==chosen.option)fail(step,`edge-${e}-chosen-option`,chosen?.option,gt.chosenOption);if(chosen&&JSON.stringify(gt.points)!==JSON.stringify(chosen.route.points))fail(step,`edge-${e}-chosen-points`,chosen.route.points,gt.points);const gpuByOption=new Map(gt.options.map(o=>[o.option,o]));for(const option of oracle){const g=gpuByOption.get(option.option);if(!g||g.contactsWithPrior!==option.conflicts||g.bends!==option.bends||Math.abs(g.length-option.length)>.01)fail(step,`edge-${e}-option-${option.option}`,{contacts:option.conflicts,bends:option.bends,length:option.length},g??null)}}}
  else if(gpuCandidateScore<1e18)fail(step,"invalid-proposal-score",">=1e18 hard-rejected sentinel",gpuCandidateScore);
  const temp=2_000_000*(1-step/trace.length)+1,delta=gpuCandidateScore-s[1],u=s[5];let shouldAccept=false,expectedDraw=-1;
  if(!outOfGrid&&candidate.valid){if(delta<=0)shouldAccept=true;else{let rv=(a*1664525+1013904223)>>>0;expectedDraw=(rv>>>8)/16777215;shouldAccept=expectedDraw<Math.exp(-delta/temp);state=rv}}
  else if(!outOfGrid){/* Invalid proposals consume only the three move draws. */}
  if(Math.abs(s[0]-temp)>.1)fail(step,"temperature",temp,s[0]);
  if(expectedDraw>=0&&Math.abs(u-expectedDraw)>1e-6)fail(step,"acceptance-rng",expectedDraw,u);if(expectedDraw<0&&u!==-1)fail(step,"unexpected-acceptance-draw",-1,u);
  if(Boolean(m[7])!==shouldAccept)fail(step,"acceptance",shouldAccept,m[7]);
  const expectedRollback=!shouldAccept&&!outOfGrid;
  if(Boolean(m[9])!==expectedRollback)fail(step,"rollback",expectedRollback,m[9]);
  if(shouldAccept){cells=candidateCells;current=candidate;accepted++;unique.add(cells.join(","))}else{rejected++;if(!outOfGrid&&!candidate.valid)invalid++;if(outOfGrid)outside++}
  const bestUpdated=current.score<best.score;if(bestUpdated){best=current;improvements++}
  if(Boolean(m[10])!==bestUpdated)fail(step,"incumbent-update",bestUpdated,m[10]);if(Math.abs(s[3]-current.score)>.51)fail(step,"after-score",current.score,s[3]);if(Math.abs(s[4]-best.score)>.51)fail(step,"best-score",best.score,s[4]);
  if(!(expectedDraw>=0))state=a;
  if((m[12]>>>0)!==state)fail(step,"rng-after",state>>>0,m[12]>>>0);
  row.oracle={nodeProposal:{nodeId:input.nodes[node].id,axis:axis===0?"x":"y",direction:dir,fromCell:old,toCell:next,fromPixel:(axis===0?input.grid.originX:input.grid.originY)+old*(axis===0?input.grid.stepX:input.grid.stepY),toPixel:(axis===0?input.grid.originX:input.grid.originY)+next*(axis===0?input.grid.stepX:input.grid.stepY)},beforeCells:beforeState,proposedCells:candidateCells,afterCells:[...cells],hardBefore:{valid:beforeValid},hardAfter:{valid:current.valid},candidate:{valid:candidate.valid,reason:candidate.reason??null,score:candidate.score,crossings:candidate.crossings,bends:candidate.bends,length:candidate.length},edgeCandidates:candidate.valid?candidate.options.map(items=>items.map(item=>({option:item.option,contactsWithPrior:item.conflicts,bends:item.bends,length:item.length,cost:item.cost,points:item.route.points}))):null,routePairAudit:candidate.valid?auditRouteContacts(candidate.routes):null,currentAfter:current.score,bestAfter:best.score};
 }
 return {steps:trace.length,errors,accepted,rejected,invalid,outside,bestUpdates:improvements,uniqueAcceptedPlacements:unique.size,finalCurrent:current,best,winnerReplayScore:diagnostic?.replayWinnerScore};
}

export function compareGpuRouteTraceToOracle(input,diagnostic){
 const trace=diagnostic?.trace??[],winnerChain=diagnostic?.winnerChain??0;let cells=input.nodes.flatMap(n=>n.cell),current=evaluatePlacement(input,cells),choices=[...current.chosenOptions],best=current,errors=[],accepted=0,rejected=0,invalid=0,outside=0,bestUpdates=0,routeAccepted=0,groupAccepted=0,unique=new Set([cells.join(",")]),state=(input.search.seed^Math.imul(winnerChain+1,0x9e3779b9))>>>0;
 const fail=(step,field,expected,actual)=>errors.push({step,field,expected,actual});
 for(let step=0;step<trace.length;step++){
  const row=trace[step],m=row.meta,s=row.scores,moveType=step%3;let ra=(state*1664525+1013904223)>>>0,rb=(ra*1664525+1013904223)>>>0,rc=(rb*1664525+1013904223)>>>0;
  const node=ra%input.nodes.length,axis=rb&1,dir=(rc&1)?1:-1,edgeIndex=ra%input.edges.length,option=rb%14;
  if((m[12]>>>0)!==state||m[2]!==moveType||m[3]!== (moveType===0?node:edgeIndex))fail(step,"proposal-rng",{state,moveType,node,edgeIndex},m.slice(2,14));
  if(JSON.stringify(row.stateChoice)!==JSON.stringify(choices))fail(step,"state-choice",choices,row.stateChoice);
  const beforeCells=[...cells],candidateCells=[...cells],candidateChoices=[...choices];let old,next,outOfGrid=false;
  if(moveType===0){const slot=node*2+axis;old=cells[slot];next=old+dir;candidateCells[slot]=next;outOfGrid=next<0||next>=(axis===0?input.grid.width:input.grid.height)}
  else if(moveType===1){old=choices[edgeIndex];next=option;candidateChoices[edgeIndex]=option}
  else {old=choices[edgeIndex];next=-1;for(let e=0;e<input.edges.length;e++)if(m[15]&(1<<e))candidateChoices[e]=-1}
  if(moveType===0&&(m[4]!==axis||m[5]!==dir)||m[6]!==old||m[7]!==next)fail(step,"proposal-values",{axis,dir,old,next},m.slice(4,8));
  const candidate=outOfGrid?{valid:false,reason:"outside-grid",score:1e20,options:[],routes:[],chosenOptions:[],crossings:0,bends:0,length:0}:evaluatePlacement(input,candidateCells,undefined,candidateChoices);
  if(Math.abs(s[1]-current.score)>.51)fail(step,"score-before",current.score,s[1]);if(candidate.valid){if(Math.abs(s[2]-candidate.score)>.51)fail(step,"score-proposal",candidate.score,s[2]);if(JSON.stringify(row.proposedChoice)!==JSON.stringify(candidate.chosenOptions))fail(step,"choice-proposal",candidate.chosenOptions,row.proposedChoice);for(let e=0;e<input.edges.length;e++){const gpu=row.edges[e],items=candidate.options[e]??[],chosen=items.find(item=>item.option===candidate.chosenOptions[e]);if(gpu.validOptionCount!==items.length)fail(step,`edge-${e}-option-count`,items.length,gpu.validOptionCount);if(gpu.chosenOption!==chosen?.option)fail(step,`edge-${e}-choice`,chosen?.option,gpu.chosenOption);if(chosen&&JSON.stringify(gpu.points)!==JSON.stringify(chosen.route.points))fail(step,`edge-${e}-route`,chosen.route.points,gpu.points);const map=new Map(gpu.options.map(item=>[item.option,item]));for(const item of items){const got=map.get(item.option);if(!got||got.contactsWithPrior!==item.conflicts||got.bends!==item.bends||Math.abs(got.length-item.length)>.01)fail(step,`edge-${e}-option-${item.option}`,{conflicts:item.conflicts,bends:item.bends,length:item.length},got??null)}}}else if(s[2]<1e18)fail(step,"invalid-score",">=1e18",s[2]);
  const temp=2_000_000*(1-step/trace.length)+1,delta=s[2]-s[1];let draw=-1,shouldAccept=false;state=rc;if(!outOfGrid&&candidate.valid){if(delta<=0)shouldAccept=true;else{state=(rc*1664525+1013904223)>>>0;draw=(state>>>8)/16777215;shouldAccept=draw<Math.exp(-delta/temp)}}
  if(Math.abs(s[0]-temp)>.1)fail(step,"temperature",temp,s[0]);if(draw<0&&s[5]!==-1)fail(step,"draw-unused",-1,s[5]);if(draw>=0&&Math.abs(draw-s[5])>1e-6)fail(step,"draw",draw,s[5]);if(Boolean(m[8])!==shouldAccept)fail(step,"accept",shouldAccept,m[8]);if(Boolean(m[9])!==(!candidate.valid||outOfGrid))fail(step,"invalid",!candidate.valid||outOfGrid,m[9]);if(Boolean(m[10])!==(!shouldAccept&&!outOfGrid))fail(step,"rollback",!shouldAccept&&!outOfGrid,m[10]);
  if(shouldAccept){cells=candidateCells;current=candidate;choices=[...candidate.chosenOptions];accepted++;if(moveType===1)routeAccepted++;if(moveType===2)groupAccepted++;unique.add(cells.join(","))}else{rejected++;if(!candidate.valid&&!outOfGrid)invalid++;if(outOfGrid)outside++}
  const improved=current.score<best.score;if(improved){best=current;bestUpdates++}if(Boolean(m[11])!==improved)fail(step,"best-update",improved,m[11]);if(Math.abs(s[3]-current.score)>.51)fail(step,"score-after",current.score,s[3]);if(Math.abs(s[4]-best.score)>.51)fail(step,"score-best",best.score,s[4]);if((m[13]>>>0)!==state)fail(step,"rng-after",state>>>0,m[13]>>>0);
  row.oracle={moveType:["node","single-edge","conflict-group"][moveType],beforeCells,candidateCells,afterCells:[...cells],candidate:{valid:candidate.valid,reason:candidate.reason??null,score:candidate.score,crossings:candidate.crossings,bends:candidate.bends,length:candidate.length},beforeChoices:row.stateChoice,proposedChoices:row.proposedChoice,afterChoices:[...choices],routePairAudit:candidate.valid?auditRouteContacts(candidate.routes):null};
 }
 return {steps:trace.length,errors,accepted,rejected,invalid,outside,bestUpdates,routeAccepted,groupAccepted,uniqueAcceptedPlacements:unique.size,finalCurrent:current,best,winnerReplayScore:diagnostic?.replayWinnerScore};
}

export function fixedPlacementRouteStudy(input,cells,maxStates=1_000_000){
 const inputOrder=[...input.edges.keys()],reverse=[...inputOrder].reverse(),greedy=evaluatePlacement(input,cells,inputOrder),orders=[{name:"input",order:inputOrder},{name:"reverse",order:reverse}];
 for(let a=0;a<inputOrder.length;a++)for(let b=a+1;b<inputOrder.length;b++){const order=[...inputOrder];[order[a],order[b]]=[order[b],order[a]];orders.push({name:`swap:${input.edges[a].id}|${input.edges[b].id}`,order})}
 const orderResults=orders.map(item=>{const r=evaluatePlacement(input,cells,item.order);return {name:item.name,valid:r.valid,score:r.score,crossings:r.crossings,bends:r.bends,length:r.length}}).sort((a,b)=>a.score-b.score);
 const ctx=makeContext(input,cells),menus=input.edges.map((_,i)=>routeCandidates(input,ctx,i,[]).map(c=>({option:c.option,route:c.route,bends:c.bends,length:c.length}))),pairCost=(i,a,j,b)=>pairConflicts(a.route,b.route),bestGreedy=greedy;
 let states=0,complete=true,best={score:bestGreedy.score,crossings:bestGreedy.crossings,bends:bestGreedy.bends,length:bestGreedy.length,options:null},chosen=[];
 function dfs(i,crossings,bends,length){if(states++>=maxStates){complete=false;return}if(crossings*1_000_000+bends*100+length>=best.score)return;if(i===menus.length){best={score:crossings*1_000_000+bends*100+length,crossings,bends,length,options:chosen.map(x=>x.option)};return}const menu=menus[i].slice().sort((a,b)=>a.bends*100+a.length-b.bends*100-b.length);for(const item of menu){let add=0;for(let j=0;j<chosen.length;j++)add+=pairCost(i,item,j,chosen[j]);if((crossings+add)*1_000_000>=best.score)continue;chosen.push(item);dfs(i+1,crossings+add,bends+item.bends,length+item.length);chosen.pop();if(!complete)return}}
 dfs(0,0,0,0);
 return {placementValid:greedy.valid,greedy:{score:greedy.score,crossings:greedy.crossings,bends:greedy.bends,length:greedy.length,chosenOptions:greedy.routes.map(route=>menus.find((_,i)=>input.edges[i].id===route.id)?.find(c=>JSON.stringify(c.route.points)===JSON.stringify(route.points))?.option)},menuCandidateCounts:menus.map((m,i)=>({edge:input.edges[i].id,count:m.length,options:m.map(x=>x.option)})),orderResults,exactSearch:{completed:complete,states,maxStates,best},interpretation:complete?(best.crossings<greedy.crossings?"route-menu contains a lower-contact combination; greedy order/choice misses it":"no lower-contact combination exists in the current route menu for this fixed placement"):"bounded route-menu search hit its state limit; menu completeness is unproven"};
}
