#!/usr/bin/env python3
"""CUDA/NVRTC scoring and finite fixed-topology difference-state enumerator."""
import argparse, copy, ctypes as C, json, math, os, sys, time
from pathlib import Path
P=C.c_void_p; I=C.c_int; U=C.c_uint; SZ=C.c_size_t; DP=C.c_ulonglong
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
NVRTC=ROOT/'vendor/cuda-nvrtc/nvidia/cuda_nvrtc/lib/libnvrtc.so.12'
CUDA_CONTEXT=None

class Eval(C.Structure):
    _fields_=[('objective',C.c_double),('crossings',C.c_double),('contacts',C.c_double),('overlaps',C.c_double),('bends',C.c_double),('length',C.c_double),('width',C.c_double),('height',C.c_double),('area',C.c_double),('compactness',C.c_double),('directionPenalty',C.c_double),('flags',I),('diffOk',I)]

def bind(lib,name,result,args):
    f=getattr(lib,name); f.restype=result; f.argtypes=args; return f

def compile_ptx():
    nv=C.CDLL(str(NVRTC)); program=P()
    create=bind(nv,'nvrtcCreateProgram',I,[C.POINTER(P),C.c_char_p,C.c_char_p,I,C.POINTER(C.c_char_p),C.POINTER(C.c_char_p)])
    compile_=bind(nv,'nvrtcCompileProgram',I,[P,I,C.POINTER(C.c_char_p)])
    get_size=bind(nv,'nvrtcGetProgramLogSize',I,[P,C.POINTER(SZ)]); get_log=bind(nv,'nvrtcGetProgramLog',I,[P,C.c_char_p])
    ptx_size=bind(nv,'nvrtcGetPTXSize',I,[P,C.POINTER(SZ)]); ptx_get=bind(nv,'nvrtcGetPTX',I,[P,C.c_char_p])
    source=(HERE/'grid_joint_gpu.cu').read_bytes()
    if create(C.byref(program),source,b'grid_joint_gpu.cu',0,None,None): raise RuntimeError('NVRTC create failed')
    if compile_(program,0,None):
        n=SZ();get_size(program,C.byref(n));log=C.create_string_buffer(n.value or 1);get_log(program,log);raise RuntimeError(log.value.decode(errors='replace'))
    n=SZ();ptx_size(program,C.byref(n));ptx=C.create_string_buffer(n.value);ptx_get(program,ptx);return nv,ptx

def load_case(path,case_id):
    obj=json.loads(Path(path).read_text())
    if obj.get('kind')=='grid-joint-oracle/v1' and isinstance(obj.get('cases'),list):
        matches=[c for c in obj['cases'] if case_id is None or c.get('caseId')==case_id]
        if len(matches)!=1: raise ValueError('wrapper input requires --case-id unless it has exactly one case')
        picked=json.loads(json.dumps(matches[0])); picked['sourceGraph']=obj.get('sourceGraph',{})
        return picked
    if obj.get('kind')=='grid-joint-oracle-case': return obj
    raise ValueError('input must be one grid-joint-oracle/v1 case or wrapper')

def enum_side(v): return {'east':1,'west':2,'north':3,'south':4}.get(str(v).lower(),0)
def rect(v):
    b=v.get('bounds',v)
    if all(k in b for k in ('x','y','width','height')): return [float(b['x']),float(b['y']),float(b['width']),float(b['height'])]
    x=float(v['x']);y=float(v['y']);w=float(v['width']);h=float(v['height']);return [x-w/2,y-h/2,w,h]
def arr(typ,values): return (typ*len(values))(*values) if values else (typ*1)(0)

def build_input(case):
    layout=case['layout']; nodes=layout.get('nodes',[]); ports=layout.get('ports',[]); groups=layout.get('groups',[]); routes=layout.get('routes',[]); labels=layout.get('labels',[])
    if len(nodes)>64 or len(ports)>256 or len(groups)>16 or len(routes)>128: raise ValueError('geometry exceeds GPU kernel limits')
    ni={v['id']:i for i,v in enumerate(nodes)}; pi={v['id']:i for i,v in enumerate(ports)}; gi={v['id']:i for i,v in enumerate(groups)}; ri={v['relationId']:i for i,v in enumerate(routes)}
    node_xy=[]; node_dims=[]; node_group=[]
    srcgraph=case.get('sourceGraph',{}); srcnodes={n.get('id'):n for n in srcgraph.get('nodes',[]) } if isinstance(srcgraph,dict) else {}
    port_group={}
    port_outer_group={}
    for p in ports:
        if p.get('groupId') is not None: port_group[p['id']]=p['groupId']
        owner_node=next((x for x in nodes if x.get('id')==p.get('nodeId')), {})
        port_outer_group[p['id']]=owner_node.get('containerGroupId',owner_node.get('groupId'))
    group_direction={}
    for n in nodes:
        raw=srcnodes.get(n['id'],{})
        for g in raw.get('groups',[]):
            group_direction[g.get('id')]=g.get('direction')
            for pid in g.get('portIds',[]): port_group.setdefault(pid,g.get('id'))
    for n in nodes:
        if 'bounds' in n:
            b=rect(n);cx=b[0]+b[2]/2;cy=b[1]+b[3]/2
        else:
            b=[float(n['x'])-float(n['width'])/2,float(n['y'])-float(n['height'])/2,float(n['width']),float(n['height'])];cx=float(n['x']);cy=float(n['y'])
        node_xy.extend([cx,cy]);node_dims.extend([b[2],b[3]])
        gid=n.get('groupId',n.get('containerGroupId'));node_group.append(gi.get(gid,-1))
    port_xy=[]; port_side=[]; port_output=[]; port_node=[]
    for p in ports:
        port_xy.extend([float(p['x']),float(p['y'])]);port_side.append(enum_side(p.get('side')));port_node.append(ni.get(p.get('nodeId'),-1))
        role=p.get('role'); port_output.append(1 if role=='output' or group_direction.get(port_group.get(p['id']))=='output' else 0)
    group_boxes=[]
    for g in groups: group_boxes.extend(rect(g))
    labels_flat=[]
    for label in labels: labels_flat.extend(rect(label))
    point_xy=[]; sections=[]; route_first=[]; route_ns=[]; route_src=[]; route_dst=[]; route_bid=[]; logical_start=[]; logical_len=[]; group_links=[[] for _ in groups]
    for rix,r in enumerate(routes):
        route_first.append(len(sections)); source=pi.get(r.get('sourcePortId'),-1); route_src.append(source)
        targets=[pi.get(x,-1) for x in r.get('targetPortIds',[])]; route_dst.append(targets[0] if len(targets)==1 else -1)
        route_bid.append(1 if r.get('bidirectional') else 0)
        for gid in {port_outer_group.get(r.get('sourcePortId')),*[port_outer_group.get(x) for x in r.get('targetPortIds',[])]}:
            if gid in gi: group_links[gi[gid]].append(rix)
        rawsecs=r.get('sections') or [{'id':r.get('relationId'),'role':'trunk','points':r.get('points',[]),'targetPortId':r.get('targetPortIds',[None])[0] if len(r.get('targetPortIds',[]))==1 else None}]
        startLogical=-1; logicalN=0
        for sec in rawsecs:
            pts=sec.get('points',[]); st=len(point_xy)//2
            if sec.get('role','trunk')=='trunk' and startLogical<0: startLogical=st;logicalN=len(pts)
            point_xy.extend([float(v) for p in pts for v in (p['x'],p['y'])])
            sections.append((rix,0 if sec.get('role','trunk')=='trunk' else 1,st,len(pts),pi.get(sec.get('targetPortId'),-1)))
        route_ns.append(len(rawsecs));logical_start.append(max(0,startLogical));logical_len.append(logicalN)
    # Flatten optional channel membership per Group for the unlinked-frame guard.
    link_counts=[len(v) for v in group_links]; flat_links=[r for sub in group_links for r in sub]
    offsets=[];base=0
    for sub in group_links: offsets.append(base);base+=len(sub)
    # Kernel uses fixed routeCount stride; compact links into that stride.
    link_stride=len(routes); link_array=[-1]*(len(groups)*link_stride)
    for g,sub in enumerate(group_links):
        for j,r in enumerate(sub[:link_stride]): link_array[g*link_stride+j]=r
    sec_route=[];sec_role=[];sec_start=[];sec_len=[];sec_target=[]
    for x in sections: sec_route.append(x[0]);sec_role.append(x[1]);sec_start.append(x[2]);sec_len.append(x[3]);sec_target.append(x[4])
    search=case.get('search',{}); variables=search.get('variables',[]); constraints=search.get('constraints',[])
    if len(variables)>64 or len(constraints)>256: raise ValueError('difference constraint input exceeds GPU kernel limits')
    var_i={v['id']:i for i,v in enumerate(variables)}; dom=[]; doff=[]; dcount=[]; radix=1
    for v in variables:
        values=v.get('values',[])
        if not values: raise ValueError(f"variable {v['id']} has empty domain")
        doff.append(len(dom));dcount.append(len(values));dom.extend(float(x) for x in values);radix*=len(values)
    if radix>200000: raise ValueError(f'candidate product {radix} exceeds 200000; split domains')
    bt=[];bo=[];bf=[];bv=[]
    for b in search.get('bindings',[]):
        vi=var_i[b['variableId']];target=b['target'];
        if b.get('field') not in ('x','y'): raise ValueError('binding field must be x or y')
        field=0 if b['field']=='x' else 1
        if target=='nodes': owner=ni[b['ownerId']]; code=0
        elif target=='ports': owner=pi[b['ownerId']]; code=1
        elif target=='points':
            rid=b['ownerId']; sectionsFor=[(i,x) for i,x in enumerate(sections) if routes[x[0]]['relationId']==rid]
            sid=b.get('sectionId'); chosen=None
            for ix,x in sectionsFor:
                sec=routes[x[0]].get('sections')
                sec_id=(sec[ix-route_first[x[0]]].get('id') if sec else routes[x[0]].get('relationId'))
                if sid is None or sid==sec_id:
                    chosen=(ix,x);break
            if chosen is None: raise ValueError(f"point binding cannot find section for {rid}")
            ix,x=chosen; owner=x[2]+int(b['pointIndex']);
            if owner>=x[2]+x[3]: raise ValueError('pointIndex outside section')
            code=2
        else: raise ValueError(f"unknown binding target {target}")
        bt.append(code);bo.append(owner);bf.append(field);bv.append(vi)
    cf=[];ct=[];cm=[]
    for x in constraints:
        if x['from'] not in var_i or x['to'] not in var_i: raise ValueError('constraint references unknown variable')
        cf.append(var_i[x['from']]);ct.append(var_i[x['to']]);cm.append(float(x['minDelta']))
    tb=layout.get('targetBounds',case.get('metadata',{}).get('targetBounds',{'width':700,'height':700}))
    if not nodes or not routes: raise ValueError('layout requires nodes and routes')
    return {'nodes':nodes,'ports':ports,'groups':groups,'routes':routes,'labels':labels,'ni':ni,'pi':pi,'gi':gi,'ri':ri,
      'nodeXY':node_xy,'nodeDims':node_dims,'nodeGroup':node_group,'portXY':port_xy,'portSide':port_side,'portOutput':port_output,'portNode':port_node,
      'groupBoxes':group_boxes,'labelsFlat':labels_flat,'points':point_xy,'sections':sections,'secRoute':sec_route,'secRole':sec_role,'secStart':sec_start,'secLen':sec_len,'secTarget':sec_target,
      'routeFirst':route_first,'routeNS':route_ns,'routeSrc':route_src,'routeDst':route_dst,'routeBid':route_bid,'routePointStart':logical_start,'routePointLen':logical_len,
      'groupLinkCount':link_counts,'groupLinks':link_array,'vars':variables,'domains':dom,'domainOffsets':doff,'domainCounts':dcount,'bindTarget':bt,'bindOwner':bo,'bindField':bf,'bindVar':bv,'cf':cf,'ct':ct,'cm':cm,'candidateCount':radix,'targetBounds':tb,'spacing':float(layout.get('spacing',case.get('metadata',{}).get('spacing',8)))}

def run_cuda(case,mode,cut_specs=None,detour_specs=None):
    global CUDA_CONTEXT
    d=build_input(case); ncan=len(cut_specs) if cut_specs is not None else (len(detour_specs) if detour_specs is not None else d['candidateCount']);d['candidateCount']=ncan; nn=len(d['nodes']); np=len(d['ports']); nt0=len(d['points'])//2; nt=nt0+2 if detour_specs is not None else nt0
    if ncan*(nn*2+np*2+nt*2)*4>512*1024*1024: raise ValueError('candidate buffers exceed 512 MiB')
    driver=C.CDLL('libcuda.so.1')
    init=bind(driver,'cuInit',I,[U]);getdev=bind(driver,'cuDeviceGet',I,[C.POINTER(I),I]);getname=bind(driver,'cuDeviceGetName',I,[C.c_char_p,I,I]);ctxcreate=bind(driver,'cuCtxCreate_v2',I,[C.POINTER(P),U,I])
    alloc=bind(driver,'cuMemAlloc_v2',I,[C.POINTER(DP),SZ]);free=bind(driver,'cuMemFree_v2',I,[DP]);h2d=bind(driver,'cuMemcpyHtoD_v2',I,[DP,P,SZ]);d2h=bind(driver,'cuMemcpyDtoH_v2',I,[P,DP,SZ]);load=bind(driver,'cuModuleLoadData',I,[C.POINTER(P),P]);getfn=bind(driver,'cuModuleGetFunction',I,[C.POINTER(P),P,C.c_char_p]);sync=bind(driver,'cuCtxSynchronize',I,[])
    if init(0):raise RuntimeError('cuInit failed')
    device=I();getdev(C.byref(device),0);name=C.create_string_buffer(256);getname(name,256,device)
    if CUDA_CONTEXT is None:
        ctx=P();ctxcreate(C.byref(ctx),0,device);CUDA_CONTEXT=ctx
    nv=C.CDLL(str(NVRTC));prog=P();create=bind(nv,'nvrtcCreateProgram',I,[C.POINTER(P),C.c_char_p,C.c_char_p,I,C.POINTER(C.c_char_p),C.POINTER(C.c_char_p)]);comp=bind(nv,'nvrtcCompileProgram',I,[P,I,C.POINTER(C.c_char_p)]);ls=bind(nv,'nvrtcGetProgramLogSize',I,[P,C.POINTER(SZ)]);lg=bind(nv,'nvrtcGetProgramLog',I,[P,C.c_char_p]);ps=bind(nv,'nvrtcGetPTXSize',I,[P,C.POINTER(SZ)]);pg=bind(nv,'nvrtcGetPTX',I,[P,C.c_char_p]);src=(HERE/'grid_joint_gpu.cu').read_bytes()
    if create(C.byref(prog),src,b'grid_joint_gpu.cu',0,None,None):raise RuntimeError('NVRTC create failed')
    if comp(prog,0,None):z=SZ();ls(prog,C.byref(z));log=C.create_string_buffer(z.value or 1);lg(prog,log);raise RuntimeError(log.value.decode(errors='replace'))
    z=SZ();ps(prog,C.byref(z));ptx=C.create_string_buffer(z.value);pg(prog,ptx);module=P();load(C.byref(module),ptx);kernels={}
    for key in ('propagateConstraints','makeCandidates','makeCutCandidates','makeDetourCandidates','scoreCandidates','reduceWinner'):
        fn=P();getfn(C.byref(fn),module,key.encode());kernels[key]=fn
    dev={};sizes={};host={}
    def up(k,values,typ=C.c_float):
        a=arr(typ,values);sz=C.sizeof(a);host[k]=a;sizes[k]=sz;ad=DP();st=alloc(C.byref(ad),sz)
        if st:raise RuntimeError(f'CUDA allocation {k} failed: {st}')
        dev[k]=ad.value
        if h2d(dev[k],C.cast(a,P),sz):raise RuntimeError(f'H2D failed: {k}')
    up('baseNodes',d['nodeXY']);up('basePorts',d['portXY']);up('basePoints',d['points'])
    for key,typ in [('domains',C.c_float),('domainOffsets',I),('domainCounts',I),('bindTarget',I),('bindOwner',I),('bindField',I),('bindVar',I),('portNode',I),('cf',I),('ct',I),('cm',C.c_float)]:up(key,d[key],typ)
    ncan=d['candidateCount']
    for key,count in [('candNodes',ncan*len(d['nodes'])*2),('candPorts',ncan*len(d['ports'])*2),('candPoints',ncan*nt*2),('candValues',ncan*64),('diffOK',ncan),('topologyOK',1),('intervalLo',max(1,len(d['vars']))),('intervalHi',max(1,len(d['vars']))),('allowedCount',max(1,len(d['vars']))),('expanded',1),('evals',ncan)]:
        sz=max(8 if key=='expanded' else 4,count*(C.sizeof(Eval) if key=='evals' else (8 if key=='expanded' else 4)));ad=DP();st=alloc(C.byref(ad),sz)
        if st:raise RuntimeError(f'CUDA allocation {key} failed: {st}')
        dev[key]=ad.value;sizes[key]=sz
    def arg(v):return C.cast(C.pointer(v),P)
    def launch(key,vs,blocks):
        argv=(P*len(vs))(*[arg(v) for v in vs]);status=launchfn(kernels[key],blocks,1,1,128,1,1,0,P(),argv,None)
        if status:raise RuntimeError(f'kernel launch {key} failed: {status}; args={len(vs)} blocks={blocks}')
    launchfn=bind(driver,'cuLaunchKernel',I,[P,U,U,U,U,U,U,U,P,C.POINTER(P),C.POINTER(P)])
    def ptr(k):return DP(dev[k])
    t0=time.perf_counter()
    nn=len(d['nodes']);np=len(d['ports']);nr=len(d['routes']);ng=len(d['groups']);nl=len(d['labels']);ns=len(d['sections']);nv=len(d['vars']);nc=len(d['cf'])
    up('secRoute',d['secRoute'],I);up('secRole',d['secRole'],I);up('secStart',d['secStart'],I);up('secLen',d['secLen'],I);up('secTarget',d['secTarget'],I)
    up('routeSrc',d['routeSrc'],I);up('routeDst',d['routeDst'],I);up('routeStart',d['routePointStart'],I);up('routeLen',d['routePointLen'],I);up('routeFirst',d['routeFirst'],I);up('routeNS',d['routeNS'],I);up('bidirectional',d['routeBid'],I)
    launch('propagateConstraints',[ptr('domains'),ptr('domainOffsets'),ptr('domainCounts'),ptr('cf'),ptr('ct'),ptr('cm'),I(nv),I(nc),ptr('topologyOK'),ptr('intervalLo'),ptr('intervalHi'),ptr('allowedCount'),ptr('expanded')],1)
    if cut_specs is None and detour_specs is None:
        launch('makeCandidates',[ptr('baseNodes'),ptr('basePorts'),ptr('basePoints'),ptr('domains'),ptr('domainOffsets'),ptr('domainCounts'),ptr('allowedCount'),ptr('expanded'),ptr('bindTarget'),ptr('bindOwner'),ptr('bindField'),ptr('bindVar'),I(len(d['bindVar'])),ptr('portNode'),ptr('cf'),ptr('ct'),ptr('cm'),ptr('topologyOK'),ptr('intervalLo'),ptr('intervalHi'),I(nc),I(nn),I(np),I(nt),I(nv),I(ncan),ptr('candNodes'),ptr('candPorts'),ptr('candPoints'),ptr('candValues'),ptr('diffOK')],(ncan+127)//128)
    elif cut_specs is not None:
        up('baseGroups',d['groupBoxes']);up('baseLabels',d['labelsFlat'])
        up('cutAt',[x['cutPx'] for x in cut_specs]);up('cutDelta',[x['shiftPx'] for x in cut_specs]);up('cutAxis',[0 if x['axis']=='x' else 1 for x in cut_specs],I)
        for key,count in [('candGroups',max(1,ncan*ng*4)),('candLabels',max(1,ncan*nl*4))]:
            ad=DP();st=alloc(C.byref(ad),max(4,count*4));
            if st:raise RuntimeError(f'CUDA allocation {key} failed: {st}')
            dev[key]=ad.value;sizes[key]=max(4,count*4)
        ones=arr(I,[1]*ncan);h2d(dev['diffOK'],C.cast(ones,P),C.sizeof(ones));host['cutDiff']=ones
        launch('makeCutCandidates',[ptr('baseNodes'),ptr('basePorts'),ptr('basePoints'),ptr('baseGroups'),ptr('baseLabels'),ptr('cutAt'),ptr('cutDelta'),ptr('cutAxis'),ptr('portNode'),I(nn),I(np),I(nt),I(ng),I(nl),I(ncan),ptr('candNodes'),ptr('candPorts'),ptr('candPoints'),ptr('candGroups'),ptr('candLabels')],(ncan+127)//128)
    else:
        for key,count in [('candSecStart',ncan*ns),('candSecLen',ncan*ns),('candRouteStart',ncan*nr),('candRouteLen',ncan*nr)]:
            ad=DP();size=max(4,count*4);st=alloc(C.byref(ad),size)
            if st:raise RuntimeError(f'CUDA allocation {key} failed: {st}')
            dev[key]=ad.value;sizes[key]=size
        up('detourSec',[x['sectionIndex'] for x in detour_specs],I);up('detourPoint',[x['pointIndex'] for x in detour_specs],I);up('detourAxis',[0 if x['axis']=='x' else 1 for x in detour_specs],I);up('detourSign',[x['sign'] for x in detour_specs],I);up('detourOffset',[x['offsetPx'] for x in detour_specs])
        ones=arr(I,[1]*ncan);h2d(dev['diffOK'],C.cast(ones,P),C.sizeof(ones));host['detourDiff']=ones
        launch('makeDetourCandidates',[ptr('baseNodes'),ptr('basePorts'),ptr('basePoints'),ptr('secStart'),ptr('secLen'),ptr('secRoute'),ptr('secRole'),ptr('routeStart'),ptr('routeLen'),ptr('detourSec'),ptr('detourPoint'),ptr('detourAxis'),ptr('detourSign'),ptr('detourOffset'),I(nn),I(np),I(nt0),I(ns),I(nr),I(ncan),ptr('candNodes'),ptr('candPorts'),ptr('candPoints'),ptr('candSecStart'),ptr('candSecLen'),ptr('candRouteStart'),ptr('candRouteLen')],(ncan+127)//128)
    dims=[]
    for i in range(nn):dims.extend(d['nodeDims'][2*i:2*i+2])
    up('nodeDims',dims);up('nodeGroup',d['nodeGroup'],I);up('portSide',d['portSide'],I);up('portOutput',d['portOutput'],I)
    # Preserve output ports' two side choices in the native FreePort geometry contract.
    up('groupBoxes',d['groupBoxes']);up('groupLinkCount',d['groupLinkCount'],I);up('groupLinks',d['groupLinks'],I);up('labels',d['labelsFlat'])
    tb=d['targetBounds'];tw=float(tb['width']);th=float(tb['height'])
    launch('scoreCandidates',[ptr('candNodes'),ptr('nodeDims'),ptr('nodeGroup'),ptr('candPorts'),ptr('portSide'),ptr('portOutput'),ptr('portNode'),ptr('candPoints'),ptr('secRoute'),ptr('secRole'),ptr('secStart'),ptr('secLen'),ptr('secTarget'),I(ns),ptr('routeSrc'),ptr('routeDst'),ptr('routeStart'),ptr('routeLen'),ptr('routeFirst'),ptr('routeNS'),ptr('bidirectional'),I(nr),ptr('groupBoxes'),ptr('candGroups') if cut_specs is not None else ptr('groupBoxes'),ptr('groupLinkCount'),ptr('groupLinks'),I(ng),ptr('labels'),ptr('candLabels') if cut_specs is not None else ptr('labels'),I(nl),ptr('diffOK'),I(1 if cut_specs is not None else 0),I(1 if detour_specs is not None else 0),ptr('candSecStart') if detour_specs is not None else ptr('secStart'),ptr('candSecLen') if detour_specs is not None else ptr('secLen'),ptr('candRouteStart') if detour_specs is not None else ptr('routeStart'),ptr('candRouteLen') if detour_specs is not None else ptr('routeLen'),I(nn),I(np),I(nt),C.c_float(d['spacing']),C.c_float(tw),C.c_float(th),I(ncan),ptr('evals')],(ncan+127)//128)
    if sync(0):raise RuntimeError('CUDA synchronization failed')
    values=(C.c_float*(ncan*64))();ev=(Eval*ncan)()
    if d2h(C.cast(values,P),dev['candValues'],C.sizeof(values)):raise RuntimeError('D2H values failed')
    if d2h(C.cast(ev,P),dev['evals'],C.sizeof(ev)):raise RuntimeError('D2H scores failed')
    best=-1
    if mode=='solve':
        w=I(-1);ad=DP();alloc(C.byref(ad),4);reduceFn=kernels['reduceWinner'];argv=(P*3)(arg(ptr('evals')),arg(I(ncan)),arg(ad));status=launchfn(reduceFn,1,1,1,1,1,1,0,P(),argv,None)
        if status or sync(0):raise RuntimeError('GPU winner reduction failed')
        if d2h(C.cast(C.pointer(w),P),ad.value,4):raise RuntimeError('winner D2H failed')
        best=w.value
    top=(I*1)();il=(C.c_float*max(1,nv))();ih=(C.c_float*max(1,nv))();expanded=(DP*1)();d2h(C.cast(top,P),dev['topologyOK'],4);d2h(C.cast(expanded,P),dev['expanded'],C.sizeof(expanded))
    if nv:d2h(C.cast(il,P),dev['intervalLo'],C.sizeof(il));d2h(C.cast(ih,P),dev['intervalHi'],C.sizeof(ih))
    propagation={'feasible':bool(top[0]),'expandedCount':int(expanded[0]),'variableIntervals':{d['vars'][i]['id']:{'min':float(il[i]),'max':float(ih[i])} for i in range(nv)}}
    elapsed=(time.perf_counter()-t0)*1000
    return d,ev,values,best,elapsed,name.value.decode(errors='replace'),driver,dev,d2h,alloc,launchfn,propagation

def candidate_layout(case,d,index,dev,d2h):
    import copy
    q=copy.deepcopy(case['layout']);nn=len(d['nodes']);np=len(d['ports']);nt=len(d['points'])//2
    nbuf=(C.c_float*(nn*2))();pbuf=(C.c_float*(np*2))();tbuf=(C.c_float*(nt*2))()
    if d2h(C.cast(nbuf,P),dev['candNodes']+index*nn*2*4,C.sizeof(nbuf)):raise RuntimeError('D2H candidate nodes failed')
    if d2h(C.cast(pbuf,P),dev['candPorts']+index*np*2*4,C.sizeof(pbuf)):raise RuntimeError('D2H candidate ports failed')
    if d2h(C.cast(tbuf,P),dev['candPoints']+index*nt*2*4,C.sizeof(tbuf)):raise RuntimeError('D2H candidate points failed')
    for i,node in enumerate(q.get('nodes',[])):
        x=float(nbuf[2*i]);y=float(nbuf[2*i+1]);node['x']=x;node['y']=y
        if 'bounds' in node:
            b=node['bounds'];b['x']=x-float(b['width'])/2;b['y']=y-float(b['height'])/2
    for i,port in enumerate(q.get('ports',[])):port['x']=float(pbuf[2*i]);port['y']=float(pbuf[2*i+1])
    route_by={r['relationId']:r for r in q.get('routes',[])}
    for si,meta in enumerate(d['sections']):
        ri,role,st,count,target=meta;route=q['routes'][ri]
        original=route.get('sections')
        if original:
            # The flattened section order matches the serialized section order.
            sec=original[si-d['routeFirst'][ri]]
            sec['points']=[{'x':float(tbuf[2*(st+j)]),'y':float(tbuf[2*(st+j)+1])} for j in range(count)]
            if role==0:route['points']=copy.deepcopy(sec['points'])
        else:
            route['points']=[{'x':float(tbuf[2*(st+j)]),'y':float(tbuf[2*(st+j)+1])} for j in range(count)]
    return q

def gpu_reduce_scores(evals):
    if not evals:return -1
    global CUDA_CONTEXT
    driver=C.CDLL('libcuda.so.1');init=bind(driver,'cuInit',I,[U]);getdev=bind(driver,'cuDeviceGet',I,[C.POINTER(I),I]);ctxcreate=bind(driver,'cuCtxCreate_v2',I,[C.POINTER(P),U,I]);alloc=bind(driver,'cuMemAlloc_v2',I,[C.POINTER(DP),SZ]);free=bind(driver,'cuMemFree_v2',I,[DP]);h2d=bind(driver,'cuMemcpyHtoD_v2',I,[DP,P,SZ]);d2h=bind(driver,'cuMemcpyDtoH_v2',I,[P,DP,SZ]);load=bind(driver,'cuModuleLoadData',I,[C.POINTER(P),P]);getfn=bind(driver,'cuModuleGetFunction',I,[C.POINTER(P),P,C.c_char_p]);sync=bind(driver,'cuCtxSynchronize',I,[]);launchfn=bind(driver,'cuLaunchKernel',I,[P,U,U,U,U,U,U,U,P,C.POINTER(P),C.POINTER(P)])
    if init(0):raise RuntimeError('cuInit failed during GPU reduction')
    device=I();getdev(C.byref(device),0)
    if CUDA_CONTEXT is None:ctx=P();ctxcreate(C.byref(ctx),0,device);CUDA_CONTEXT=ctx
    nv,ptx=compile_ptx();module=P();load(C.byref(module),ptx);fn=P();getfn(C.byref(fn),module,b'reduceWinner')
    host=(Eval*len(evals))(*evals);buf=DP();alloc(C.byref(buf),C.sizeof(host));out=DP();alloc(C.byref(out),4);h2d(buf,C.cast(host,P),C.sizeof(host));w=I(-1)
    def arg(v):return C.cast(C.pointer(v),P)
    argv=(P*3)(arg(buf),arg(I(len(evals))),arg(out));status=launchfn(fn,1,1,1,1,1,1,0,P(),argv,None)
    if status or sync(0):raise RuntimeError('GPU batch winner reduction failed')
    d2h(C.cast(C.pointer(w),P),out,4);free(buf);free(out);return w.value

def run_port_pool(pool):
    baseline={'kind':'grid-joint-oracle-case','caseId':pool.get('sourceCaseId'),'sourceGraph':pool.get('sourceGraph',{}),'metadata':pool.get('metadata',{}),'layout':pool['baselineLayout']}
    baseline['score']={'formalB':pool.get('baselineScore',{})};evaluated=[];evals=[];device=''
    for c in pool.get('candidates',[]):
        case=copy.deepcopy(baseline);case['caseId']=c.get('candidateId');case['layout']=c['layout']
        d,es,values,best,ms,device,driver,dev,d2h,alloc,launchfn,prop=run_cuda(case,'score');e=es[0];evals.append(e);sc=score_object(e)
        row={'stageId':c.get('candidateId'),'move':c.get('move',{}),'addedConstraints':c.get('addedConstraints',[]),'routingMeta':c.get('routingMeta',{}),'receiverSlots':c.get('receiverSlots',[]),'theoreticalCount':1,'expandedCount':1,'constraintPassingCount':1,'scoredCount':1,'legalCount':int(e.flags==0),'score':sc,'reasonCode':None if e.flags==0 else 'hard-geometry-rejection','layout':c['layout']};evaluated.append(row)
        for addr in dev.values():
            try:bind(driver,'cuMemFree_v2',I,[DP])(addr)
            except Exception:pass
    best=gpu_reduce_scores(evals);winner=evaluated[best] if 0<=best<len(evaluated) else None
    return {'schemaVersion':1,'kind':'grid-joint-stage/v1','stage':'ports','sourceCaseId':pool.get('sourceCaseId'),'device':device,'baselineLayout':pool.get('baselineLayout'),'baselineScore':pool.get('baselineScore',{}),'attempts':evaluated,'winner':None if winner is None else {'stageId':winner['stageId'],'layout':winner['layout'],'score':winner['score']},'winnerSelection':'GPU reduceWinner over all GPU-scored candidate Eval records','limitations':pool.get('limitations',[])}

def score_object(e):
    names=[(1,'node-spacing'),(2,'route-lane-clearance'),(4,'port-label-overlap'),(8,'output-port-side'),(16,'non-orthogonal-route'),(32,'route-endpoint-mismatch'),(64,'group-boundary'),(128,'route-through-node'),(256,'node-outside-group'),(512,'difference-constraint')]
    violations=[{'code':name,'entityIds':[],'details':{}} for bit,name in names if e.flags&bit]
    crossing=float(e.crossings);direction=float(e.directionPenalty);length=float(e.length);bends=float(e.bends);compact=float(e.compactness)
    return {'formalB':{'source':'grid_joint_gpu.cu; objective copied from freePortLayoutGpu.ts and hard checks from gpuFinalRouter.ts/freePortRouteQuality.ts','value':float(e.objective),'terms':{'crossings':crossing,'crossingTerm':crossing*1_000_000,'directionPreferencePenalty':direction,'directionTerm':direction*1200,'footprint':{'width':float(e.width),'height':float(e.height),'area':float(e.area)},'compactnessCost':compact,'length':length,'bends':bends,'lengthBendTerm':(length+52*bends)/100_000}},'legal':{'passed':e.flags==0,'violations':violations},'diagnostics':{'crossings':crossing,'contacts':float(e.contacts),'overlaps':float(e.overlaps),'bends':bends,'length':length,'footprint':{'width':float(e.width),'height':float(e.height),'area':float(e.area)}}}

def compression_candidates(case):
    """Propose axis-aligned empty-gap suffix cuts; GPU audits the resulting full geometry."""
    import copy
    lay0=case['layout']; spacing=float(lay0.get('spacing',case.get('metadata',{}).get('spacing',8))); out=[]
    for axis,ai in (('x',0),('y',1)):
        vals=[]
        for obj in lay0.get('nodes',[])+lay0.get('groups',[])+lay0.get('labels',[]):
            b=rect(obj); vals.extend((b[ai],b[ai]+b[ai+2]))
        for r in lay0.get('routes',[]):
            for p in r.get('points',[]): vals.append(float(p[axis]))
            for sec in r.get('sections',[]):
                for p in sec.get('points',[]): vals.append(float(p[axis]))
        for left,right in zip(sorted(set(vals)),sorted(set(vals))[1:]):
            gap=right-left
            if gap<=2*spacing+.001:continue
            cut=(left+right)/2; shift=gap-spacing; q=copy.deepcopy(case);q.pop('search',None);lay=q['layout']
            node_shift={n['id']:(shift if float(n[axis])>=cut else 0.) for n in lay.get('nodes',[])}
            port_shift={p['id']:node_shift.get(p.get('nodeId'),0.) for p in lay.get('ports',[])}
            old_ports={p['id']:(float(p['x']),float(p['y'])) for p in lay.get('ports',[])}
            for n in lay.get('nodes',[]):
                delta=node_shift[n['id']];n[axis]=float(n[axis])-delta
                if 'bounds' in n:n['bounds'][axis]=float(n['bounds'][axis])-delta
            for p in lay.get('ports',[]):
                p[axis]=float(p[axis])-port_shift[p['id']]
            for r in lay.get('routes',[]):
                for p in r.get('points',[]):
                    anchor=next((pid for pid,(x,y) in old_ports.items() if abs(float(p['x'])-x)<.01 and abs(float(p['y'])-y)<.01),None)
                    delta=port_shift.get(anchor,0.) if anchor else (shift if float(p[axis])>=cut else 0.)
                    p[axis]=float(p[axis])-delta
                for sec in r.get('sections',[]):
                    for p in sec.get('points',[]):
                        anchor=next((pid for pid,(x,y) in old_ports.items() if abs(float(p['x'])-x)<.01 and abs(float(p['y'])-y)<.01),None)
                        delta=port_shift.get(anchor,0.) if anchor else (shift if float(p[axis])>=cut else 0.)
                        p[axis]=float(p[axis])-delta
            for obj in lay.get('labels',[]):
                b=obj.get('bounds',obj);size='width' if axis=='x' else 'height'
                start=float(b[axis]);end=start+float(b[size])
                if start>=cut:b[axis]=start-shift
                elif end>=cut:b[size]=max(1.,float(b[size])-shift)
            for obj in lay.get('groups',[]):
                b=obj.get('bounds',obj);size='width' if axis=='x' else 'height';start=float(b[axis]);end=start+float(b[size])
                if start>=cut:b[axis]=start-shift
                elif end>=cut:b[size]=max(spacing,float(b[size])-shift)
            out.append(({'kind':'empty-gap-suffix-cut','axis':axis,'cutPx':cut,'gapPx':gap,'shiftPx':shift},q))
    return out

def route_crossings(case):
    routes=case['layout'].get('routes',[]); events={}
    for ai in range(len(routes)):
        for bi in range(ai+1,len(routes)):
            sa=routes[ai].get('sections') or [{'points':routes[ai].get('points',[])}]
            sb=routes[bi].get('sections') or [{'points':routes[bi].get('points',[])}]
            for si,a_sec in enumerate(sa):
                for sj,b_sec in enumerate(sb):
                    ap=a_sec.get('points',[]);bp=b_sec.get('points',[])
                    for ia,(a,b) in enumerate(zip(ap,ap[1:])):
                        ah=abs(float(a['y'])-float(b['y']))<.01
                        for ib,(c,d) in enumerate(zip(bp,bp[1:])):
                            bh=abs(float(c['y'])-float(d['y']))<.01
                            if ah==bh:continue
                            h1,h2=(a,b) if ah else (c,d);v1,v2=(c,d) if ah else (a,b);x=float(v1['x']);y=float(h1['y'])
                            within=min(float(h1['x']),float(h2['x']))-.01<=x<=max(float(h1['x']),float(h2['x']))+.01 and min(float(v1['y']),float(v2['y']))-.01<=y<=max(float(v1['y']),float(v2['y']))+.01
                            if within:
                                def route_endpoint(r,px,py):
                                    p=r.get('points',[])
                                    return bool(p) and ((abs(float(p[0]['x'])-px)<.01 and abs(float(p[0]['y'])-py)<.01) or (abs(float(p[-1]['x'])-px)<.01 and abs(float(p[-1]['y'])-py)<.01))
                                if route_endpoint(routes[ai],x,y) and route_endpoint(routes[bi],x,y):continue
                                key=(ai,bi,round(x,2),round(y,2))
                                events[key]={'relationA':routes[ai]['relationId'],'relationB':routes[bi]['relationId'],'segments':[{'routeIndex':ai,'sectionIndex':si,'pointIndex':ia,'axis':'x' if ah else 'y'},{'routeIndex':bi,'sectionIndex':sj,'pointIndex':ib,'axis':'x' if bh else 'y'}],'x':x,'y':y}
    return list(events.values())

def reroute_candidates(case):
    spacing=float(case['layout'].get('spacing',case.get('metadata',{}).get('spacing',8)));out=[];layout=case['layout'];flat=build_input(case)
    for ei,event in enumerate(route_crossings(case)):
        for side,seg in enumerate(event['segments']):
            route=layout['routes'][seg['routeIndex']];sections=route.get('sections') or [{'points':route.get('points',[])}];pts=sections[seg['sectionIndex']]['points'];i=seg['pointIndex'];a=pts[i];b=pts[i+1]
            transverse='y' if seg['axis']=='x' else 'x';origin=float(a[transverse]); offsets={-(spacing+4),spacing+4,-2*spacing,2*spacing,-max(32,4*spacing),max(32,4*spacing)}
            for node in layout.get('nodes',[]):
                box=rect(node);lo=box[1] if transverse=='y' else box[0];size=box[3] if transverse=='y' else box[2]
                for target in (lo-spacing-1,lo+size+spacing+1):
                    delta=target-origin
                    if abs(delta)>=spacing+1:offsets.add(round(delta,2))
            for group in layout.get('groups',[]):
                box=rect(group);lo=box[1] if transverse=='y' else box[0];size=box[3] if transverse=='y' else box[2]
                for target in (lo-spacing-1,lo+size+spacing+1):
                    delta=target-origin
                    if abs(delta)>=spacing+1:offsets.add(round(delta,2))
            for signed in sorted(offsets):
                sign=1 if signed>=0 else -1;offset=abs(signed)
                if offset<=spacing:continue
                q=copy.deepcopy(case);q.pop('search',None);route=q['layout']['routes'][seg['routeIndex']]
                sections=route.get('sections') or [{'id':route.get('relationId'),'role':'trunk','points':route.get('points',[])}]
                pts=sections[seg['sectionIndex']]['points'];i=seg['pointIndex'];a=pts[i];b=pts[i+1];shift=sign*offset
                if seg['axis']=='x':added=[{'x':float(a['x']),'y':float(a['y'])+shift},{'x':float(b['x']),'y':float(b['y'])+shift}]
                else:added=[{'x':float(a['x'])+shift,'y':float(a['y'])},{'x':float(b['x'])+shift,'y':float(b['y'])}]
                sections[seg['sectionIndex']]['points']=pts[:i+1]+added+pts[i+1:]
                if route.get('sections'):
                    route['sections']=sections
                    if sections[seg['sectionIndex']].get('role','trunk')=='trunk':route['points']=copy.deepcopy(sections[seg['sectionIndex']]['points'])
                else:route['points']=sections[0]['points']
                move={'kind':'crossing-detour','crossingIndex':ei,'crossing':{'x':event['x'],'y':event['y']},'relationIds':[event['relationA'],event['relationB']],'reroutedRelationId':event['relationA'] if side==0 else event['relationB'],'routeIndex':seg['routeIndex'],'sectionIndex':flat['routeFirst'][seg['routeIndex']]+seg['sectionIndex'],'localSectionIndex':seg['sectionIndex'],'pointIndex':seg['pointIndex'],'axis':seg['axis'],'sign':sign,'offsetPx':offset,'addedBends':2}
                out.append((move,q))
    return out

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--input',required=True);ap.add_argument('--output');ap.add_argument('--case-id');ap.add_argument('--initial');ap.add_argument('--mode',choices=['score','solve','enumerate','compress','reroute','joint','ports']);args=ap.parse_args()
    wall=time.perf_counter();mode=args.mode
    if mode=='ports':
        pool=json.loads(Path(args.input).read_text());result=run_port_pool(pool);text=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
        if args.output:Path(args.output).parent.mkdir(parents=True,exist_ok=True);Path(args.output).write_text(text+'\n')
        else:print(text)
        return
    case=load_case(args.input,args.case_id);mode=mode or case.get('search',{}).get('mode','score')
    if args.initial and mode in ('compress','reroute'):
        initial=json.loads(Path(args.initial).read_text());win=initial.get('winner')
        if win:case=copy.deepcopy(case);case['layout']=win['layout'];case['score']={'formalB':win['score']['formalB']}
    if mode=='joint':
        import subprocess,tempfile
        with tempfile.TemporaryDirectory(prefix='grid-joint-stage-') as td:
            cp=Path(td)/'compress.json';rp=Path(td)/'reroute.json'
            common=[sys.executable,str(HERE/'grid_joint_gpu.py'),'--input',args.input,'--case-id',str(case.get('caseId'))]
            subprocess.run(common+['--mode','reroute','--output',str(rp)],check=True)
            subprocess.run(common+['--mode','compress','--initial',str(rp),'--output',str(cp)],check=True)
            comp=json.loads(cp.read_text());route=json.loads(rp.read_text())
        winners=[w for w in (route.get('winner'),comp.get('winner')) if w]
        winner=min(winners,key=lambda w:w['score']['formalB']['value']) if winners else None
        result={'schemaVersion':1,'kind':'grid-joint-stage/v1','stage':'joint','sourceCaseId':case.get('caseId'),'baselineLayout':case['layout'],'baselineScore':case.get('score',{}).get('formalB',{}),'attempts':comp['attempts']+route['attempts'],'phaseResults':[{'stage':'compress','winner':comp.get('winner'),'attemptCount':len(comp['attempts'])},{'stage':'reroute','winner':route.get('winner'),'attemptCount':len(route['attempts'])}],'winner':winner,'limitations':comp['limitations']+route['limitations']}
        text=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
        if args.output:Path(args.output).parent.mkdir(parents=True,exist_ok=True);Path(args.output).write_text(text+'\n')
        else:print(text)
        return
    if mode=='compress':
        attempts=[];base=case;current=float(case.get('score',{}).get('formalB',{}).get('value',float('inf')));baseScore=case.get('score',{}).get('formalB',{});winner=None
        for round_i in range(4):
            proposals=compression_candidates(base)
            if not proposals:break
            specs=[move for move,q in proposals];d,evals,values,best,ms,device,driver,dev,d2h,alloc,launchfn,prop=run_cuda(base,'solve',specs)
            round_candidates=[]
            for i,(move,q) in enumerate(proposals):
                ev=evals[i];row={'stageId':f"r{round_i+1}-{move['axis']}-{len(attempts):03d}",'round':round_i+1,'move':move,'theoreticalCount':1,'expandedCount':1,'constraintPassingCount':1,'scoredCount':1,'legalCount':int(ev.flags==0),'score':score_object(ev),'layout':q['layout']};attempts.append(row);round_candidates.append(row)
            for addr in dev.values():
                try:bind(driver,'cuMemFree_v2',I,[DP])(addr)
                except Exception:pass
            if best<0 or evals[best].objective>=current-1e-9:break
            winner=round_candidates[best];current=winner['score']['formalB']['value'];base=copy.deepcopy(case);base['layout']=winner['layout'];base['score']={'formalB':winner['score']['formalB']}
        for row in attempts:
            if not row['legalCount']:row['reasonCode']='hard-geometry-rejection'
            elif winner and row['stageId']==winner['stageId']:row['reasonCode']='selected-global-round-winner'
            elif row['score']['formalB']['value']>=float(baseScore.get('value',float('inf'))):row['reasonCode']='no-improvement-over-baseline'
            else:row['reasonCode']='legal-candidate-not-selected'
        result={'schemaVersion':1,'kind':'grid-joint-stage/v1','stage':'compress','sourceCaseId':case.get('caseId'),'baselineLayout':case['layout'],'baselineScore':baseScore,'attempts':attempts,'winner':None if winner is None else {'stageId':winner['stageId'],'layout':winner['layout'],'score':winner['score']},'limitations':['Gap cuts are proposed on CPU from coordinate intervals; full candidate geometry, formal B scoring, hard legality, and winner selection are evaluated using the GPU scorer.','This pass preserves route point counts and relation topology; it can reject shifts that break existing routes.']}
        text=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
        if args.output:
            Path(args.output).parent.mkdir(parents=True,exist_ok=True);Path(args.output).write_text(text+'\n')
        else:print(text)
        return
    if mode=='reroute':
        attempts=[];base=case;current=float(case.get('score',{}).get('formalB',{}).get('value',float('inf')));baseScore=case.get('score',{}).get('formalB',{});winner=None
        for round_i in range(4):
            rows=[]
            for move,q in reroute_candidates(base):
                q['search']={'variables':[{'id':'identity','values':[0]}],'bindings':[],'constraints':[]}
                d,e,v,best,ms,device,driver,dev,d2h,alloc,launchfn,prop=run_cuda(q,'score');ev=e[0]
                row={'stageId':f"r{round_i+1}-x{move['crossingIndex']:02d}-{len(attempts):04d}",'round':round_i+1,'move':move,'theoreticalCount':1,'expandedCount':prop['expandedCount'],'constraintPassingCount':1,'scoredCount':1,'legalCount':int(ev.flags==0),'score':score_object(ev),'layout':q['layout']}
                attempts.append(row);rows.append(row)
                for addr in dev.values():
                    try:bind(driver,'cuMemFree_v2',I,[DP])(addr)
                    except Exception:pass
            legal=[r for r in rows if r['legalCount'] and r['score']['formalB']['value']<current-1e-9]
            if not legal:break
            winner=min(legal,key=lambda r:r['score']['formalB']['value']);current=winner['score']['formalB']['value'];base=copy.deepcopy(case);base['layout']=winner['layout'];base['score']={'formalB':winner['score']['formalB']}
        for row in attempts:
            row['reasonCode']='hard-geometry-rejection' if not row['legalCount'] else ('selected-global-round-winner' if winner and row['stageId']==winner['stageId'] else 'legal-candidate-not-selected')
        result={'schemaVersion':1,'kind':'grid-joint-stage/v1','stage':'reroute','sourceCaseId':case.get('caseId'),'baselineLayout':case['layout'],'baselineScore':baseScore,'initialCrossingEvents':route_crossings(case),'attempts':attempts,'winner':None if winner is None else {'stageId':winner['stageId'],'layout':winner['layout'],'score':winner['score']},'limitations':['CPU discovers crossings and proposes local detours; GPU scores the complete graph and applies formal hard rules.','Each move preserves relation connectivity and adds two bends; arbitrary channel topology changes are outside this stage.']}
        text=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
        if args.output:Path(args.output).parent.mkdir(parents=True,exist_ok=True);Path(args.output).write_text(text+'\n')
        else:print(text)
        return
    d,evals,values,best,kernel_ms,device,driver,dev,d2h,alloc,launchfn,propagation=run_cuda(case,mode)
    valid=[i for i,e in enumerate(evals) if e.flags==0]
    if mode=='score': selected=[0]
    elif mode=='enumerate': selected=valid
    elif mode=='solve': selected=[best] if best>=0 else []
    else: raise ValueError('unknown mode')
    candidates=[]
    for idx in selected:
        lay=candidate_layout(case,d,idx,dev,d2h); terms=score_object(evals[idx]); sig=[float(values[idx*64+j]) for j in range(len(d['vars']))]
        canon=[int(v) if float(v).is_integer() else float(v) for v in sig]
        candidates.append({'signature':json.dumps(canon,separators=(',',':')),'variables':canon,'layout':lay,'score':terms})
    counts={}
    bit_names=[(1,'node-spacing'),(2,'route-lane-clearance'),(4,'port-label-overlap'),(8,'output-port-side'),(16,'non-orthogonal-route'),(32,'route-endpoint-mismatch'),(64,'group-boundary'),(128,'route-through-node'),(256,'node-outside-group'),(512,'difference-constraint')]
    for e in evals:
        for bit,name in bit_names:
            if e.flags&bit:counts[name]=counts.get(name,0)+1
    result={'schemaVersion':1,'kind':'grid-joint-gpu-result/v1','caseId':case.get('caseId'),'mode':mode,'device':device,'theoreticalCount':d['candidateCount'],'attemptedCount':d['candidateCount'],'expandedCount':propagation['expandedCount'],'constraintPassingCount':sum(1 for e in evals if e.diffOk==1),'scoredCount':sum(1 for e in evals if e.diffOk==1),'legalCount':len(valid),'constraintPropagation':{k:v for k,v in propagation.items() if k!='expandedCount'},'violationCounts':counts,'candidates':candidates,'bestSignature':candidates[0]['signature'] if mode=='solve' and candidates else None,'timing':{'kernelWallMs':kernel_ms,'endToEndMs':(time.perf_counter()-wall)*1000}}
    text=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
    if args.output:Path(args.output).write_text(text+'\n')
    else:print(text)
    for addr in dev.values():
        try:bind(driver,'cuMemFree_v2',I,[DP])(addr)
        except Exception:pass

if __name__=='__main__':
    try:main()
    except Exception as exc:print(json.dumps({'error':str(exc)},ensure_ascii=False),file=sys.stderr);sys.exit(1)
