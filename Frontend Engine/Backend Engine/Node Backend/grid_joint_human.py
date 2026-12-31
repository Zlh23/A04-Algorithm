#!/usr/bin/env python3
"""Geometry-driven, replayable six-stage layout research runner.

Candidate geometry is produced from coordinates and route incidence only. Candidate
scoring and legal winner reduction use the real CUDA/NVRTC scorer in grid_joint_gpu.
"""
import argparse, copy, hashlib, importlib.util, json, sys, time
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
SCORER_PATH=HERE/'grid_joint_gpu.py'
spec=importlib.util.spec_from_file_location('grid_joint_gpu',SCORER_PATH)
gpu=importlib.util.module_from_spec(spec);spec.loader.exec_module(gpu)


def load_case(path,case_id):
    obj=json.loads(Path(path).read_text())
    if obj.get('kind')=='grid-joint-oracle/v1':
        found=[x for x in obj.get('cases',[]) if case_id is None or x.get('caseId')==case_id]
        if len(found)!=1:raise ValueError('oracle wrapper needs a case-id selecting exactly one case')
        case=copy.deepcopy(found[0]);case['sourceGraph']=obj.get('sourceGraph',{});return case
    if obj.get('layout') and obj.get('kind') in ('grid-joint-oracle-case','grid-joint-human-case/v1'):return obj
    raise ValueError('input must be an oracle wrapper or a complete case')


def normalize_points(points):
    out=[]
    for p in points:
        p={'x':float(p['x']),'y':float(p['y'])}
        if out and abs(out[-1]['x']-p['x'])<.01 and abs(out[-1]['y']-p['y'])<.01:continue
        out.append(p)
        changed=True
        while changed and len(out)>=3:
            changed=False;a,b,c=out[-3:]
            same_x=abs(a['x']-b['x'])<.01 and abs(b['x']-c['x'])<.01
            same_y=abs(a['y']-b['y'])<.01 and abs(b['y']-c['y'])<.01
            if same_x or same_y:
                out.pop(-2);changed=True
    return out


def route_normalize_candidates(case):
    base=case['layout'];out=[]
    # Global cleanup, then one relation at a time so the trace shows local cause.
    variants=[('all-routes-collinear-cleanup',None)]
    variants.extend((f'route-{i}-collinear-cleanup',i) for i in range(len(base.get('routes',[]))))
    for name,only in variants:
        q=copy.deepcopy(base);changed=[]
        for i,r in enumerate(q.get('routes',[])):
            if only is not None and i!=only:continue
            old=r.get('sections') or [{'id':r.get('relationId'),'role':'trunk','points':r.get('points',[])}]
            new=[]
            for sec in old:
                pts=normalize_points(sec.get('points',[]));new.append({**sec,'points':pts})
            if r.get('sections'):r['sections']=new
            r['points']=copy.deepcopy(next((s['points'] for s in new if s.get('role','trunk')=='trunk'),new[0]['points'] if new else []))
            before=sum(len(s.get('points',[])) for s in old);after=sum(len(s['points']) for s in new)
            if after<before:changed.append({'relationId':r['relationId'],'pointsBefore':before,'pointsAfter':after})
        if changed:out.append(({'kind':'collinear-and-backtrack-cleanup','scope':name,'routes':changed},q,{}))
    # Remove a two-bend L/Z excursion if the replacement is a single orthogonal segment.
    for ri,r0 in enumerate(base.get('routes',[])):
        sections=r0.get('sections') or [{'id':r0.get('relationId'),'role':'trunk','points':r0.get('points',[])}]
        for si,sec in enumerate(sections):
            pts=sec.get('points',[])
            for i in range(len(pts)-2):
                a,b,c=pts[i:i+3]
                if abs(float(a['x'])-float(c['x']))>.01 and abs(float(a['y'])-float(c['y']))>.01:continue
                q=copy.deepcopy(base);rr=q['routes'][ri];ss=rr.get('sections') or [{'id':rr.get('relationId'),'role':'trunk','points':rr.get('points',[])}];pp=ss[si]['points'];ss[si]['points']=pp[:i+1]+pp[i+2:]
                if rr.get('sections'):rr['sections']=ss
                rr['points']=copy.deepcopy(next((s['points'] for s in ss if s.get('role','trunk')=='trunk'),ss[0]['points']))
                out.append(({'kind':'one-bend-straightening','relationId':r0['relationId'],'sectionIndex':si,'pointIndex':i+1},q,{}))
            for i in range(len(pts)-3):
                a,d=pts[i],pts[i+3]
                if abs(float(a['x'])-float(d['x']))>.01 and abs(float(a['y'])-float(d['y']))>.01:continue
                q=copy.deepcopy(base);rr=q['routes'][ri];ss=rr.get('sections') or [{'id':rr.get('relationId'),'role':'trunk','points':rr.get('points',[])}];pp=ss[si]['points'];ss[si]['points']=pp[:i+1]+pp[i+3:]
                if rr.get('sections'):rr['sections']=ss
                rr['points']=copy.deepcopy(next((s['points'] for s in ss if s.get('role','trunk')=='trunk'),ss[0]['points']))
                out.append(({'kind':'two-bend-LZ-straightening','relationId':r0['relationId'],'sectionIndex':si,'pointIndex':i+1,'removedInteriorPoints':2},q,{}))
    return out


def anchor_violations(layout):
    nodes={n['id']:n for n in layout.get('nodes',[])};ports={p['id']:p for p in layout.get('ports',[])};bad=[]
    for p in layout.get('ports',[]):
        n=nodes.get(p.get('nodeId'))
        if not n:bad.append({'code':'port-owner-missing','entityIds':[p.get('id'),p.get('nodeId')]});continue
        b=n.get('bounds') or {'x':float(n['x'])-float(n['width'])/2,'y':float(n['y'])-float(n['height'])/2,'width':float(n['width']),'height':float(n['height'])}
        side=str(p.get('side','')).lower();x=float(p['x']);y=float(p['y']);eps=.02
        if side=='west':ok=abs(x-float(b['x']))<=eps and float(b['y'])-eps<=y<=float(b['y'])+float(b['height'])+eps
        elif side=='east':ok=abs(x-(float(b['x'])+float(b['width'])))<=eps and float(b['y'])-eps<=y<=float(b['y'])+float(b['height'])+eps
        elif side=='north':ok=abs(y-float(b['y']))<=eps and float(b['x'])-eps<=x<=float(b['x'])+float(b['width'])+eps
        elif side=='south':ok=abs(y-(float(b['y'])+float(b['height'])))<=eps and float(b['x'])-eps<=x<=float(b['x'])+float(b['width'])+eps
        else:ok=False
        if not ok:bad.append({'code':'port-anchor-mismatch','entityIds':[p.get('id'),n['id']],'details':{'side':side,'x':x,'y':y}})
    for r in layout.get('routes',[]):
        secs=r.get('sections') or [{'role':'trunk','points':r.get('points',[]),'targetPortId':(r.get('targetPortIds') or [None])[0]}]
        trunk=next((s for s in secs if s.get('role','trunk')=='trunk'),None)
        if trunk and trunk.get('points'):
            src=ports.get(r.get('sourcePortId'));p=trunk['points'][0]
            if src and (abs(float(p['x'])-float(src['x']))>.02 or abs(float(p['y'])-float(src['y']))>.02):bad.append({'code':'route-source-anchor-mismatch','entityIds':[r['relationId'],src['id']]})
        for sec in secs:
            pp=sec.get('points',[]);target=ports.get(sec.get('targetPortId'))
            if target and pp and (abs(float(pp[-1]['x'])-float(target['x']))>.02 or abs(float(pp[-1]['y'])-float(target['y']))>.02):bad.append({'code':'route-target-anchor-mismatch','entityIds':[r['relationId'],target['id']]})
    return bad


def evaluate_batch(parent,proposals,cut_specs=None):
    """GPU score every full geometry; GPU reduceWinner chooses the legal minimum."""
    evals=[];scored=[];device=''
    if cut_specs is not None:
        d,ev,vals,best,ms,device,driver,dev,d2h,alloc,launchfn,prop=gpu.run_cuda(parent,'solve',cut_specs=cut_specs)
        evals=list(ev)
        for addr in dev.values():
            try:gpu.bind(driver,'cuMemFree_v2',gpu.I,[gpu.DP])(addr)
            except Exception:pass
    else:
        for move,layout,meta in proposals:
            c=copy.deepcopy(parent);c['layout']=layout;c.pop('search',None)
            d,ev,vals,best,ms,device,driver,dev,d2h,alloc,launchfn,prop=gpu.run_cuda(c,'score')
            evals.append(ev[0])
            for addr in dev.values():
                try:gpu.bind(driver,'cuMemFree_v2',gpu.I,[gpu.DP])(addr)
                except Exception:pass
        best=gpu.gpu_reduce_scores(evals)
    for i,(move,layout,meta) in enumerate(proposals):
        e=evals[i];score=gpu.score_object(e);extra=anchor_violations(layout)
        if extra:
            score['hardAudit']={'anchorEndpointsPassed':False,'violations':extra};score['legal']['passed']=False;score['legal']['violations']+=extra
        else:score['hardAudit']={'anchorEndpointsPassed':True,'violations':[]}
        if extra and e.flags==0:e.flags|=1024
        scored.append({'move':move,'layout':layout,'meta':meta,'eval':e,'score':score,'legal':e.flags==0})
    if cut_specs is not None:best=gpu.gpu_reduce_scores([r['eval'] for r in scored])
    return scored,best,device


def choose_stage(parent,stage_key,title,proposals,cut_specs=None):
    base_score=parent.get('score',{}).get('formalB') or gpu.run_cuda(parent,'score')[1][0]
    if not isinstance(base_score,dict) or 'value' not in base_score:
        base_eval=gpu.run_cuda(parent,'score')[1][0];base_score=gpu.score_object(base_eval)['formalB']
    scored,best,device=evaluate_batch(parent,proposals,cut_specs)
    attempts=[]
    for i,r in enumerate(scored):
        e=r['eval'];attempts.append({'attemptId':f'{stage_key}-{i:04d}','move':r['move'],'derivation':r['meta'],'generatedCount':1,'scoredCount':1,'legalCount':int(r['legal']),'score':r['score'],'reasonCode':'hard-geometry-rejection' if not r['legal'] else 'legal-candidate-not-selected','layout':r['layout']})
    winner=None;changed=False
    if best>=0 and best<len(scored) and scored[best]['legal'] and scored[best]['score']['formalB']['value']<float(base_score.get('value',float('inf')))-1e-8:
        r=scored[best];winner={'attemptId':attempts[best]['attemptId'],'layout':r['layout'],'score':r['score']};changed=True;attempts[best]['reasonCode']='selected-gpu-global-winner'
    else:
        baseline_layout=parent['layout'];baseline={'formalB':base_score}
        winner={'attemptId':None,'layout':baseline_layout,'score':parent.get('score') or {'formalB':base_score},'unchanged':True}
    return {'stageKey':stage_key,'title':title,'parentStage':parent.get('_parentStage','raw'),'device':device,'baselineLayout':parent['layout'],'baselineScore':base_score,'attempts':attempts,'winner':winner,'changed':changed,'reasonCode':'improved' if changed else ('no-candidates' if not attempts else 'no-legal-improvement')}


def geometry_hash(layout):
    blob=json.dumps(layout,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
    return hashlib.sha256(blob).hexdigest()

def proposals_from_pool(parent,path):
    if not path:return [],None
    pool=json.loads(Path(path).read_text());out=[]
    expected=pool.get('parentLayoutSha256') or pool.get('baselineLayoutSha256')
    actual=geometry_hash(parent['layout'])
    if expected and expected!=actual:return [],{'reasonCode':'parent-geometry-mismatch','expected':expected,'actual':actual}
    if not expected:
        pool_base=pool.get('baselineLayout')
        if not pool_base or geometry_hash(pool_base)!=actual:return [],{'reasonCode':'parent-geometry-mismatch','expected':None if not pool_base else geometry_hash(pool_base),'actual':actual}
    for c in pool.get('candidates',[]):out.append((c.get('move',{'candidateId':c.get('candidateId')}),c['layout'],{k:v for k,v in c.items() if k not in ('layout',)}))
    return out,None


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--input',required=True);ap.add_argument('--case-id');ap.add_argument('--node-candidates');ap.add_argument('--port-candidates');ap.add_argument('--output');ap.add_argument('--iterations',type=int,default=2);args=ap.parse_args()
    t0=time.perf_counter();raw=load_case(args.input,args.case_id);base=copy.deepcopy(raw);be=gpu.run_cuda(base,'score')[1][0];base['score']=gpu.score_object(be);base['_parentStage']='raw'
    stages=[];files=[];outdir=Path(args.output).parent if args.output else ROOT/'artifacts/grid-joint-human/v1';outdir.mkdir(parents=True,exist_ok=True)
    # Stage 1: generic route-coordinate normalization and L/Z straightening.
    prop=route_normalize_candidates(base);s1=choose_stage(base,'route-straighten','Route straighten',prop);stages.append(s1);cur=copy.deepcopy(base);cur['layout']=s1['winner']['layout'];cur['score']=s1['winner']['score'];cur['_parentStage']='route-straighten'
    # Stages 2 and 3 consume externally generated, geometry-only candidate pools.
    for key,title,pool_path in [('node-align','Node alignment',args.node_candidates),('receiver-allocation','Receiver allocation',args.port_candidates)]:
        props,pool_error=proposals_from_pool(cur,pool_path);stage=choose_stage(cur,key,title,props)
        if pool_error:stage['reasonCode']=pool_error['reasonCode'];stage['poolDiagnostic']=pool_error
        stages.append(stage);cur=copy.deepcopy(cur);cur['layout']=stage['winner']['layout'];cur['score']=stage['winner']['score'];cur['_parentStage']=key
    # Stage 4: propose local detours around crossings observed in the current geometry.
    route_props=[(move,q['layout'],{'candidateIndex':i}) for i,(move,q) in enumerate(gpu.reroute_candidates(cur))]
    s4=choose_stage(cur,'reroute','Crossing reroute',route_props);stages.append(s4);cur=copy.deepcopy(cur);cur['layout']=s4['winner']['layout'];cur['score']=s4['winner']['score'];cur['_parentStage']='reroute'
    # Stage 5: GPU-materialized cut candidates, full-graph score, GPU reduction.
    cuts=gpu.compression_candidates(cur);cut_specs=[move for move,q in cuts];cut_props=[(move,q['layout'],{'candidateIndex':i}) for i,(move,q) in enumerate(cuts)]
    s5=choose_stage(cur,'compress','Gap compression',cut_props,cut_specs if cut_specs else None);stages.append(s5);cur=copy.deepcopy(cur);cur['layout']=s5['winner']['layout'];cur['score']=s5['winner']['score'];cur['_parentStage']='compress'
    # Stage 6: bounded joint polishing alternates route detours and gap cuts until no improvement.
    joint_attempts=[];joint_base=copy.deepcopy(cur);joint_winner=None
    for iteration in range(max(1,args.iterations)):
        rp=[(m,q['layout'],{'iteration':iteration+1,'candidateIndex':i}) for i,(m,q) in enumerate(gpu.reroute_candidates(cur))]
        rs=choose_stage(cur,'joint-reroute','Joint reroute',rp)
        joint_attempts.extend(rs['attempts'])
        if rs['changed']:cur['layout']=rs['winner']['layout'];cur['score']=rs['winner']['score'];joint_winner=rs['winner'];continue
        cuts=gpu.compression_candidates(cur);cp=[(m,q['layout'],{'iteration':iteration+1,'candidateIndex':i}) for i,(m,q) in enumerate(cuts)]
        cs=choose_stage(cur,'joint-compress','Joint compression',cp,[m for m,q in cuts] if cuts else None)
        joint_attempts.extend(cs['attempts'])
        if not cs['changed']:break
        cur['layout']=cs['winner']['layout'];cur['score']=cs['winner']['score'];joint_winner=cs['winner']
    if joint_winner is None:joint_winner={'attemptId':None,'layout':cur['layout'],'score':cur['score'],'unchanged':True}
    s6={'stageKey':'joint','title':'Joint polish','parentStage':'compress','baselineLayout':joint_base['layout'],'baselineScore':joint_base['score']['formalB'],'attempts':joint_attempts,'winner':joint_winner,'changed':not joint_winner.get('unchanged',False),'reasonCode':'improved' if not joint_winner.get('unchanged',False) else 'no-joint-improvement'};stages.append(s6)
    for stage in stages:
        p=outdir/f"{raw.get('caseId','case')}-{stage['stageKey']}.json";p.write_text(json.dumps(stage,ensure_ascii=False,indent=2,allow_nan=False)+'\n');files.append(str(p))
    journey={'schemaVersion':1,'kind':'grid-joint-human-journey/v1','sourceCaseId':raw.get('caseId'),'sourceGraph':raw.get('sourceGraph',{}),'rawCase':raw,'stages':stages,'finalLayout':s6['winner']['layout'],'finalScore':s6['winner']['score'],'stageFiles':files,'timing':{'endToEndMs':(time.perf_counter()-t0)*1000}}
    text=json.dumps(journey,ensure_ascii=False,indent=2,allow_nan=False);dest=Path(args.output) if args.output else outdir/f"{raw.get('caseId','case')}-human-journey.json";dest.parent.mkdir(parents=True,exist_ok=True);dest.write_text(text+'\n');print(json.dumps({'output':str(dest),'stageFiles':files,'stageKeys':[s['stageKey'] for s in stages],'winnerScore':journey['finalScore']['formalB']['value'] if 'formalB' in journey['finalScore'] else journey['finalScore'].get('value')},ensure_ascii=False))

if __name__=='__main__':
    try:main()
    except Exception as exc:print(json.dumps({'error':str(exc)},ensure_ascii=False),file=sys.stderr);sys.exit(1)
