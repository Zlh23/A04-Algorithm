#!/usr/bin/env python3
import ctypes as C
import json
import math
import os
import sys
import time

P=C.c_void_p; I=C.c_int; U=C.c_uint; SZ=C.c_size_t; DP=C.c_ulonglong
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__), '../..'))
NVRTC=os.path.join(ROOT,'vendor/cuda-nvrtc/nvidia/cuda_nvrtc/lib/libnvrtc.so.12')
SRC=os.path.join(os.path.dirname(__file__),'grid_structural_gpu.cu')

def bind(lib,name,result,args):
    fn=getattr(lib,name);fn.restype=result;fn.argtypes=args;return fn

def compile_ptx():
    nv=C.CDLL(NVRTC);program=P()
    create=bind(nv,'nvrtcCreateProgram',I,[C.POINTER(P),C.c_char_p,C.c_char_p,I,C.POINTER(C.c_char_p),C.POINTER(C.c_char_p)])
    compile_=bind(nv,'nvrtcCompileProgram',I,[P,I,C.POINTER(C.c_char_p)])
    log_size=bind(nv,'nvrtcGetProgramLogSize',I,[P,C.POINTER(SZ)])
    log_get=bind(nv,'nvrtcGetProgramLog',I,[P,C.c_char_p])
    ptx_size=bind(nv,'nvrtcGetPTXSize',I,[P,C.POINTER(SZ)])
    ptx_get=bind(nv,'nvrtcGetPTX',I,[P,C.c_char_p])
    source=open(SRC,'rb').read()
    if create(C.byref(program),source,b'grid_structural_gpu.cu',0,None,None):raise RuntimeError('NVRTC create failed')
    if compile_(program,0,None):
        n=SZ();log_size(program,C.byref(n));buf=C.create_string_buffer(n.value or 1);log_get(program,buf);raise RuntimeError(buf.value.decode(errors='replace'))
    n=SZ();ptx_size(program,C.byref(n));buf=C.create_string_buffer(n.value);ptx_get(program,buf);return nv,buf

def main(q):
    start=time.perf_counter();nodes=q['nodes'];edges=q['edges'];groups=q['groups'];N=len(nodes);E=len(edges);candidates=int(q['search']['candidates']);seed=int(q['search']['seed'])
    if N>16 or E>32:raise RuntimeError('grid structural prototype supports up to 16 nodes and 32 single-target relations')
    dims=(C.c_float*(N*2))(*(v for n in nodes for v in (math.ceil(n['width']/8)*8,math.ceil(max(n['height'],48)/8)*8)))
    packed=[]
    for edge in edges:packed.extend((edge['sourceNode'],edge['targetNode'],edge['sourcePortOrdinal'],edge['sourcePortCount'],edge['targetPortOrdinal'],edge['targetPortCount']))
    edge_data=(I*(E*6))(*packed)
    group_by_id={g['id']:i for i,g in enumerate(groups)}
    group_data=(I*N)(*(group_by_id.get(n.get('containerGroupId'),-1) for n in nodes))
    driver=C.CDLL('libcuda.so.1')
    init=bind(driver,'cuInit',I,[U]);getdev=bind(driver,'cuDeviceGet',I,[C.POINTER(I),I]);getname=bind(driver,'cuDeviceGetName',I,[C.c_char_p,I,I]);ctxcreate=bind(driver,'cuCtxCreate_v2',I,[C.POINTER(P),U,I])
    alloc=bind(driver,'cuMemAlloc_v2',I,[C.POINTER(DP),SZ]);free=bind(driver,'cuMemFree_v2',I,[DP]);htod=bind(driver,'cuMemcpyHtoD_v2',I,[DP,P,SZ]);dtoh=bind(driver,'cuMemcpyDtoH_v2',I,[P,DP,SZ]);load=bind(driver,'cuModuleLoadData',I,[C.POINTER(P),P]);getfn=bind(driver,'cuModuleGetFunction',I,[C.POINTER(P),P,C.c_char_p]);launch=bind(driver,'cuLaunchKernel',I,[P,U,U,U,U,U,U,U,P,C.POINTER(P),C.POINTER(P)]);sync=bind(driver,'cuCtxSynchronize',I,[])
    if init(0):raise RuntimeError('cuInit failed')
    device=I();getdev(C.byref(device),0);gpu=C.create_string_buffer(256);getname(gpu,256,device);ctx=P();ctxcreate(C.byref(ctx),0,device)
    nv,ptx=compile_ptx();module=P();load(C.byref(module),ptx)
    fsearch=P();freduce=P();femit=P();getfn(C.byref(fsearch),module,b'gridStructuralSearch');getfn(C.byref(freduce),module,b'gridStructuralReduce');getfn(C.byref(femit),module,b'gridStructuralEmit')
    sizes={'dims':N*2*4,'edges':E*6*4,'groups':N*4,'scores':candidates*4,'winner':4,'outScore':4,'outCenters':N*2*4,'outOrders':E*4,'outChannels':E*4,'outCross':4,'outBends':4,'outLength':4,'outRoutes':E*12*2*4,'outCounts':E*4}
    d={}
    for name,size in sizes.items():
        addr=DP();status=alloc(C.byref(addr),size)
        if status:raise RuntimeError(f'GPU allocation failed for {name}: {status}')
        d[name]=addr.value
    for name,host in [('dims',dims),('edges',edge_data),('groups',group_data)]:
        if htod(d[name],C.cast(host,P),sizes[name]):raise RuntimeError(f'H2D failed: {name}')
    def arg(v):return C.cast(C.pointer(v),P)
    def run(fn,values,blocks):
        argv=(P*len(values))(*[arg(v) for v in values]);status=launch(fn,blocks,1,1,64,1,1,0,P(),argv,None)
        if status:raise RuntimeError(f'CUDA launch failed: {status}')
    search_args=[DP(d['dims']),DP(d['edges']),DP(d['groups']),I(N),I(E),I(len(groups)),U(seed),I(candidates),DP(d['scores'])]
    gpu0=time.perf_counter();run(fsearch,search_args,(candidates+63)//64);run(freduce,[DP(d['scores']),I(candidates),DP(d['winner'])],1);sync(0);search_ms=(time.perf_counter()-gpu0)*1000
    winner_host=(I*1)();scores_host=(C.c_float*candidates)();dtoh(C.cast(winner_host,P),d['winner'],4);dtoh(C.cast(scores_host,P),d['scores'],sizes['scores']);winner=int(winner_host[0])
    emit_args=[DP(d['dims']),DP(d['edges']),DP(d['groups']),I(N),I(E),I(len(groups)),U(seed),I(winner),DP(d['outScore']),DP(d['outCenters']),DP(d['outOrders']),DP(d['outChannels']),DP(d['outCross']),DP(d['outBends']),DP(d['outLength']),DP(d['outRoutes']),DP(d['outCounts'])]
    run(femit,emit_args,1);sync(0)
    score=(C.c_float*1)();center=(C.c_float*(N*2))();order=(I*E)();channels=(I*E)();cross=(I*1)();bend=(I*1)();length=(C.c_float*1)();points=(C.c_float*(E*12*2))();counts=(I*E)()
    for host,key in [(score,'outScore'),(center,'outCenters'),(order,'outOrders'),(channels,'outChannels'),(cross,'outCross'),(bend,'outBends'),(length,'outLength'),(points,'outRoutes'),(counts,'outCounts')]:dtoh(C.cast(host,P),d[key],sizes[key])
    valid=sorted(float(v) for v in scores_host if math.isfinite(v) and v<1e19)
    centers=[{'x':float(center[n*2]),'y':float(center[n*2+1])} for n in range(N)]
    routes=[]
    for e,edge in enumerate(edges):
        count=int(counts[e]);route=[{'x':float(points[e*24+p*2]),'y':float(points[e*24+p*2+1])} for p in range(count)]
        routes.append({**edge,'channel':int(channels[e]),'portOrder':int(order[e]),'points':route})
    result={'device':gpu.value.decode(errors='replace'),'candidate':winner,'candidateCount':candidates,'seed':seed,'score':float(score[0]),'quality':{'contacts':int(cross[0]),'bends':int(bend[0]),'length':float(length[0])},'scoreDistribution':{'valid':len(valid),'min':valid[0] if valid else None,'median':valid[len(valid)//2] if valid else None,'p95':valid[min(len(valid)-1,int(len(valid)*.95))] if valid else None},'nodeCenters':centers,'routes':routes,'gpuSearchMs':search_ms,'hostWallMs':(time.perf_counter()-start)*1000,'transfer':{'h2dBytes':sizes['dims']+sizes['edges']+sizes['groups'],'d2hBytes':sizes['winner']+sizes['scores']+sum(sizes[k] for k in ('outScore','outCenters','outOrders','outChannels','outCross','outBends','outLength','outRoutes','outCounts'))}}
    for addr in d.values():free(addr)
    return result

if __name__=='__main__':
    try:print(json.dumps(main(json.load(sys.stdin))))
    except Exception as e:print(json.dumps({'error':str(e)}));sys.exit(1)
