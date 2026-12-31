#!/usr/bin/env python3
"""CUDA Driver + NVRTC candidate scorer used by the Algorithm B worker."""
import ctypes as C
import json, os, sys, time, traceback

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
NVRTC = os.path.join(ROOT, "vendor/cuda-nvrtc/nvidia/cuda_nvrtc/lib/libnvrtc.so.12")
os.environ["LD_LIBRARY_PATH"] = os.path.dirname(NVRTC) + ":" + os.environ.get("LD_LIBRARY_PATH", "")

KERNEL_PATH = os.path.join(os.path.dirname(__file__), "gpu_scorer.cu")
with open(KERNEL_PATH, encoding="utf-8") as source:
 KERNEL = source.read()

def init_cuda():
 global drv, nv, P, I, U, SZ, alloc, free, htod, dtoh, launch, sync, ctx, mod, kernel, device_name
 drv=C.CDLL("libcuda.so.1"); nv=C.CDLL(NVRTC); P=C.c_void_p; I=C.c_int; U=C.c_uint; SZ=C.c_size_t
 def fn(lib,name,restype,args):
  f=getattr(lib,name);f.restype=restype;f.argtypes=args;return f
 init=fn(drv,'cuInit',I,[U]); devget=fn(drv,'cuDeviceGet',I,[C.POINTER(I),I]); devname=fn(drv,'cuDeviceGetName',I,[C.c_char_p,I,I]); ctxcreate=fn(drv,'cuCtxCreate_v2',I,[C.POINTER(P),U,I])
 alloc=fn(drv,'cuMemAlloc_v2',I,[C.POINTER(C.c_ulonglong),SZ]); free=fn(drv,'cuMemFree_v2',I,[C.c_ulonglong]); htod=fn(drv,'cuMemcpyHtoD_v2',I,[C.c_ulonglong,P,SZ]); dtoh=fn(drv,'cuMemcpyDtoH_v2',I,[P,C.c_ulonglong,SZ])
 modload=fn(drv,'cuModuleLoadData',I,[C.POINTER(P),P]); getfn=fn(drv,'cuModuleGetFunction',I,[C.POINTER(P),P,C.c_char_p]); launch=fn(drv,'cuLaunchKernel',I,[P,U,U,U,U,U,U,U,P,C.POINTER(P),C.POINTER(P)]); sync=fn(drv,'cuCtxSynchronize',I,[])
 prog=P(); nv.nvrtcCreateProgram(C.byref(prog),KERNEL.encode(),b"gpu_scorer.cu",0,None,None); res=nv.nvrtcCompileProgram(prog,0,None)
 if res:
  n=SZ();nv.nvrtcGetProgramLogSize(prog,C.byref(n));log=C.create_string_buffer(n.value or 1);nv.nvrtcGetProgramLog(prog,log);raise RuntimeError('NVRTC compilation failed '+str(res)+': '+log.value.decode(errors='replace'))
 n=SZ();nv.nvrtcGetPTXSize(prog,C.byref(n));ptx=C.create_string_buffer(n.value);nv.nvrtcGetPTX(prog,ptx)
 assert init(0)==0; dev=I(); assert devget(C.byref(dev),0)==0; name=C.create_string_buffer(256); assert devname(name,256,dev)==0; device_name=name.value.decode(errors='replace'); ctx=P(); assert ctxcreate(C.byref(ctx),0,dev)==0
 mod=P(); assert modload(C.byref(mod),ptx)==0; kernel=P(); assert getfn(C.byref(kernel),mod,b"score")==0

def main(r):
 if r['nodeCount']>512: raise RuntimeError(f"CUDA scorer node limit exceeded: {r['nodeCount']} > 512; refusing silent invalid candidates")
 started=time.perf_counter(); nd=(C.c_float*len(r['nodeData']))(*r['nodeData']);gm=(C.c_float*len(r['groupMembers']))(*r['groupMembers']);ep=(C.c_uint*len(r['edgePairs']))(*r['edgePairs']);pop=r['population'];scores=(C.c_float*pop)();valid=(C.c_ubyte*pop)()
 arrays=[(nd,len(nd)*4),(gm,len(gm)*4),(ep,len(ep)*4),(scores,pop*4),(valid,pop)];ds=[]
 try:
  for a,size in arrays:
   d=C.c_ulonglong();assert alloc(C.byref(d),size)==0;ds.append(d.value)
   if a not in (scores,valid): assert htod(d,C.cast(a,P),size)==0
  bounds=r.get('targetBounds',{'width':700,'height':700})
  args=[P(ds[0]),P(ds[1]),P(ds[2]),I(r['nodeCount']),I(len(r['edgePairs'])//2),U(r['seed']),C.c_float(r['sigma']),C.c_float(r['spacing']),I(pop),C.c_float(r['center']['x']),C.c_float(r['center']['y']),C.c_float(bounds['width']),C.c_float(bounds['height']),P(ds[3]),P(ds[4])]
  argv=(P*len(args))(*[C.cast(C.pointer(x),P) for x in args]);assert launch(kernel,(pop+127)//128,1,1,128,1,1,0,None,argv,None)==0;assert sync()==0;assert dtoh(C.cast(scores,P),ds[3],pop*4)==0;assert dtoh(C.cast(valid,P),ds[4],pop)==0
 finally:
  for d in ds: free(d)
 return {'scores':list(scores),'valid':list(valid),'renderer':'CUDA native GPU candidate scorer','device':device_name,'elapsedMs':(time.perf_counter()-started)*1000,'executionStats':{'gpuCandidates':pop,'cpuCandidates':0}}

def close_cuda():
 try:
  drv.cuModuleUnload(mod); drv.cuCtxDestroy_v2(ctx)
 except Exception: pass
if __name__=='__main__':
 if '--serve' in sys.argv:
  init_cuda()
  try:
   print(json.dumps({'type':'ready','device':device_name}), flush=True)
   for line in sys.stdin:
    message=None
    try:
     message=json.loads(line); result=main(message['request']); result.update({'id':message.get('id'),'type':'result'}); print(json.dumps(result),flush=True)
    except Exception as e:
     print(json.dumps({'id':message.get('id') if message else None,'error':str(e)}),flush=True)
  finally: close_cuda()
 else:
  try: init_cuda(); print(json.dumps(main(json.load(sys.stdin)))); close_cuda()
  except Exception as e: print(json.dumps({'error':str(e)}));sys.exit(1)
