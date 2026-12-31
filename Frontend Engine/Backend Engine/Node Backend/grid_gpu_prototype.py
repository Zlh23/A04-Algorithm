#!/usr/bin/env python3
import ctypes as C, json, os, sys, time
root=os.path.abspath(os.path.join(os.path.dirname(__file__),"../.."))
nvrtc=os.path.join(root,"vendor/cuda-nvrtc/nvidia/cuda_nvrtc/lib/libnvrtc.so.12")
os.environ["LD_LIBRARY_PATH"]=os.path.dirname(nvrtc)+":"+os.environ.get("LD_LIBRARY_PATH","")
source=open(os.path.join(os.path.dirname(__file__),"grid_gpu_prototype.cu"),encoding="utf8").read().encode()
P,I,U,SZ=C.c_void_p,C.c_int,C.c_uint,C.c_size_t
def bind(lib,name,result,args):
 f=getattr(lib,name);f.restype=result;f.argtypes=args;return f
def compile_ptx():
 nv=C.CDLL(nvrtc);prog=P()
 nv.nvrtcCreateProgram.argtypes=[C.POINTER(P),C.c_char_p,C.c_char_p,I,C.POINTER(C.c_char_p),C.POINTER(C.c_char_p)];nv.nvrtcCreateProgram.restype=I
 nv.nvrtcCompileProgram.argtypes=[P,I,C.POINTER(C.c_char_p)];nv.nvrtcCompileProgram.restype=I
 if nv.nvrtcCreateProgram(C.byref(prog),source,b"grid_gpu_prototype.cu",0,None,None):raise RuntimeError("NVRTC program creation failed")
 if nv.nvrtcCompileProgram(prog,0,None):
  n=SZ();nv.nvrtcGetProgramLogSize(prog,C.byref(n));log=C.create_string_buffer(n.value or 1);nv.nvrtcGetProgramLog(prog,log);raise RuntimeError(log.value.decode(errors="replace"))
 n=SZ();nv.nvrtcGetPTXSize(prog,C.byref(n));ptx=C.create_string_buffer(n.value);nv.nvrtcGetPTX(prog,ptx);return nv,ptx

class TraceRow(C.Structure):
 _fields_=[("meta",I*18),("scores",C.c_float*6),("edgeChoice",(I*3)*10),("stateChoice",I*10),("proposedChoice",I*10),("optionValid",(I*14)*10),("optionCross",(I*14)*10),("optionBends",(I*14)*10),("optionLength",(C.c_float*14)*10),("points",((C.c_float*2)*12)*10)]

def main(q):
 wall=time.perf_counter();N=len(q["nodes"]);E=len(q["edges"]);s=q["search"];g=q["grid"]
 if N!=8 or E!=10:raise RuntimeError("native 019 prototype requires eight Nodes and ten single-target Port edges")
 devlib=C.CDLL("libcuda.so.1");init=bind(devlib,"cuInit",I,[U]);getdev=bind(devlib,"cuDeviceGet",I,[C.POINTER(I),I]);getname=bind(devlib,"cuDeviceGetName",I,[C.c_char_p,I,I]);ctxcreate=bind(devlib,"cuCtxCreate_v2",I,[C.POINTER(P),U,I])
 alloc=bind(devlib,"cuMemAlloc_v2",I,[C.POINTER(C.c_ulonglong),SZ]);free=bind(devlib,"cuMemFree_v2",I,[C.c_ulonglong]);htod=bind(devlib,"cuMemcpyHtoD_v2",I,[C.c_ulonglong,P,SZ]);dtoh=bind(devlib,"cuMemcpyDtoH_v2",I,[P,C.c_ulonglong,SZ]);load=bind(devlib,"cuModuleLoadData",I,[C.POINTER(P),P]);getfn=bind(devlib,"cuModuleGetFunction",I,[C.POINTER(P),P,C.c_char_p]);launch=bind(devlib,"cuLaunchKernel",I,[P,U,U,U,U,U,U,U,P,C.POINTER(P),C.POINTER(P)]);sync=bind(devlib,"cuCtxSynchronize",I,[])
 eventCreate=bind(devlib,"cuEventCreate",I,[C.POINTER(P),U]);eventRecord=bind(devlib,"cuEventRecord",I,[P,P]);eventSync=bind(devlib,"cuEventSynchronize",I,[P]);eventElapsed=bind(devlib,"cuEventElapsedTime",I,[C.POINTER(C.c_float),P,P])
 if init(0):raise RuntimeError("cuInit failed")
 device=I();getdev(C.byref(device),0);name=C.create_string_buffer(256);getname(name,256,device);context=P();ctxcreate(C.byref(context),0,device)
 nv,ptx=compile_ptx();module=P();load(C.byref(module),ptx);kernel=P();reduce=P();probeKernel=P();getfn(C.byref(kernel),module,b"search");getfn(C.byref(reduce),module,b"reduceBest");getfn(C.byref(probeKernel),module,b"routeMoveProbe")
 dimsHost=(C.c_float*(N*2))(*(v for node in q["nodes"] for v in (node["width"],node["height"])))
 edgesHost=(C.c_float*(E*8))(*(v for edge in q["edges"] for v in (edge["sourceNode"],edge["targetNode"],edge["sourceLocalX"],edge["sourceLocalY"],edge["targetLocalX"],edge["targetLocalY"],1 if edge["sourceSide"]=="east" else -1,1 if edge["targetSide"]=="east" else -1)))
 initialHost=(C.c_int*(N*2))(*(v for node in q["nodes"] for v in node["cell"]))
 groupById={group["id"]:i for i,group in enumerate(q["groups"])}
 groupMembersHost=(C.c_int*N)(*(groupById.get(node.get("containerGroupId"),-1) for node in q["nodes"]))
 chains=s["chains"];iterations=s["iterations"];MAXN=8;MAXE=10;MAXP=12;traceSize=C.sizeof(TraceRow)*iterations
 sizes={"dims":N*2*4,"edges":E*8*4,"initial":N*2*4,"groupMembers":N*4,"scores":chains*4,"cells":chains*MAXN*2*4,"crossings":chains*4,"bends":chains*4,"lengths":chains*4,"counts":chains*MAXE*4,"routes":chains*MAXE*MAXP*2*4,"choices":chains*MAXE*4,"chainStats":chains*14*4,"chainFloats":chains*4*4,"trace":traceSize,"outScore":4,"centers":N*2*4,"outCrossings":4,"outBends":4,"outLength":4,"outCounts":E*4,"outRoutes":E*MAXP*2*4,"outChoices":E*4,"outBestChain":4}
 if q.get("routeProbe"):
  sizes.update({"probeCells":N*2*4,"probeBaselineChoice":E*4,"probeProposedChoice":E*4,"probeMetrics":10*4,"probeChosen":E*4,"probeCounts":E*4,"probeRoutes":E*MAXP*2*4})
 devices={}
 for key,size in sizes.items():
  if key=="trace" and not q.get("diagnostic"):devices[key]=0;continue
  addr=C.c_ulonglong();assert alloc(C.byref(addr),size)==0;devices[key]=addr.value
 h2dStart=time.perf_counter()
 uploads=[("dims",dimsHost),("edges",edgesHost),("initial",initialHost),("groupMembers",groupMembersHost)]
 if q.get("routeProbe"):
  rp=q["routeProbe"];probeCellsHost=(C.c_int*(N*2))(*rp["cells"]);probeBaselineHost=(C.c_int*E)(*rp["baselineOptions"]);probeProposedHost=(C.c_int*E)(*rp["proposedOptions"])
  uploads.extend([("probeCells",probeCellsHost),("probeBaselineChoice",probeBaselineHost),("probeProposedChoice",probeProposedHost)])
 for key,host in uploads:assert htod(devices[key],C.cast(host,P),sizes[key])==0
 h2dMs=(time.perf_counter()-h2dStart)*1000
 def arg(v):return C.cast(C.pointer(v),P)
 def run(kernel,values,blocks):
  argv=(P*len(values))(*[arg(v) for v in values]);assert launch(kernel,blocks,1,1,128,1,1,0,P(),argv,None)==0
 def search_values(run_chains,chain_offset,trace_chain):
  return [C.c_ulonglong(devices[k]) for k in ("dims","edges","initial","groupMembers")]+[I(N),I(E),I(len(q["groups"])),I(g["width"]),I(g["height"])]+[C.c_float(g[k]) for k in ("originX","originY","stepX","stepY","routePitch","stub")]+[U(s["seed"]),I(iterations),I(run_chains),I(chain_offset),C.c_float(s["temperatureStart"])]+[C.c_ulonglong(devices[k]) for k in ("scores","cells","crossings","bends","lengths","counts","routes","choices","chainStats","chainFloats","trace")]+[I(trace_chain)]
 start=P();stop=P();eventCreate(C.byref(start),0);eventCreate(C.byref(stop),0);eventRecord(start,P());run(kernel,search_values(chains,0,-1),(chains+127)//128)
 probeMs=0.;probeD2hMs=0.;probeOutput=None
 if q.get("routeProbe"):
  probeArgs=[C.c_ulonglong(devices[k]) for k in ("dims","edges","groupMembers","probeCells","probeBaselineChoice","probeProposedChoice")]+[I(N),I(E),I(len(q["groups"]))]+[C.c_float(g[k]) for k in ("originX","originY","stepX","stepY","routePitch","stub")]+[C.c_ulonglong(devices[k]) for k in ("probeMetrics","probeChosen","probeCounts","probeRoutes")]
  probeStart=P();probeStop=P();eventCreate(C.byref(probeStart),0);eventCreate(C.byref(probeStop),0);eventRecord(probeStart,P());run(probeKernel,probeArgs,1);eventRecord(probeStop,P());eventSync(probeStop);ms=C.c_float();eventElapsed(C.byref(ms),probeStart,probeStop);probeMs=ms.value
  hm=(C.c_float*10)();hc=(I*E)();hcounts=(I*E)();hr=(C.c_float*(E*MAXP*2))()
  for host,key in ((hm,"probeMetrics"),(hc,"probeChosen"),(hcounts,"probeCounts"),(hr,"probeRoutes")):
   t0=time.perf_counter();assert dtoh(C.cast(host,P),devices[key],sizes[key])==0;probeD2hMs+=(time.perf_counter()-t0)*1000
  probeOutput={"baseline":{"score":hm[0],"crossings":int(hm[1]),"bends":int(hm[2]),"length":hm[3],"options":list(probeBaselineHost)},"proposal":{"score":hm[4],"crossings":int(hm[5]),"bends":int(hm[6]),"length":hm[7],"accepted":bool(hm[8]),"valid":bool(hm[9]),"options":list(hc),"routes":[{"count":hcounts[e],"points":[{"x":hr[e*MAXP*2+p*2],"y":hr[e*MAXP*2+p*2+1]} for p in range(hcounts[e])]} for e in range(E)]},"kernelMs":probeMs}
 reduced=[C.c_ulonglong(devices[k]) for k in ("scores","cells","crossings","bends","lengths","counts","routes","choices")]+[I(N),I(E),I(chains)]+[C.c_float(g[k]) for k in ("originX","originY","stepX","stepY")]+[C.c_ulonglong(devices[k]) for k in ("outScore","centers","outCrossings","outBends","outLength","outCounts","outRoutes","outChoices","outBestChain")]
 run(reduce,reduced,1);eventRecord(stop,P());eventSync(stop);gpuMs=C.c_float();eventElapsed(C.byref(gpuMs),start,stop)
 out={"score":(C.c_float*1)(),"centers":(C.c_float*(N*2))(),"crossings":(I*1)(),"bends":(I*1)(),"length":(C.c_float*1)(),"counts":(I*E)(),"routes":(C.c_float*(E*MAXP*2))(),"choices":(I*E)(),"bestChain":(I*1)()}
 keys=("outScore","centers","outCrossings","outBends","outLength","outCounts","outRoutes","outChoices","outBestChain");labels=tuple(out);d2hMs=probeD2hMs
 for key,label in zip(keys,labels):
  t0=time.perf_counter();assert dtoh(C.cast(out[label],P),devices[key],sizes[key])==0;d2hMs+=(time.perf_counter()-t0)*1000
 routeList=[];bestChain=int(out["bestChain"][0]);chainSummary=None;d2hExtraBytes=0
 if q.get("diagnostic") or q.get("summary"):
  fullScores=(C.c_float*chains)();fullCross=(I*chains)();fullBends=(I*chains)();fullLengths=(C.c_float*chains)();fullStats=(I*(chains*14))();fullFloats=(C.c_float*(chains*4))()
  for arr,key in ((fullScores,"scores"),(fullCross,"crossings"),(fullBends,"bends"),(fullLengths,"lengths"),(fullStats,"chainStats"),(fullFloats,"chainFloats")):
   t0=time.perf_counter();assert dtoh(C.cast(arr,P),devices[key],sizes[key])==0;d2hMs+=(time.perf_counter()-t0)*1000
  d2hExtraBytes=sum(sizes[k] for k in ("scores","crossings","bends","lengths","chainStats","chainFloats"))
  chainSummary=[]
  for c in range(chains):
   st=fullStats[c*14:c*14+14];fl=fullFloats[c*4:c*4+4]
   chainSummary.append({"chain":c,"proposals":st[0],"accepted":st[1],"invalidGeometry":st[2],"outsideGrid":st[3],"bestUpdates":st[4],"uphillAccepted":st[5],"finalCurrent":{"score":fl[0],"length":fl[1],"crossings":st[6],"bends":st[7]},"best":{"score":fl[2],"length":fl[3],"crossings":st[8],"bends":st[9]},"moveCounts":{"node":st[10],"singleEdge":st[11],"conflictGroup":st[12],"routeAccepted":st[13]}})
 diagnostic=None;traceBytes=0;replayKernelMs=0
 if q.get("diagnostic"):
  replayStart=P();replayStop=P();eventCreate(C.byref(replayStart),0);eventCreate(C.byref(replayStop),0);eventRecord(replayStart,P());run(kernel,search_values(1,bestChain,bestChain),1);eventRecord(replayStop,P());eventSync(replayStop);replayGpuMs=C.c_float();eventElapsed(C.byref(replayGpuMs),replayStart,replayStop);replayKernelMs=replayGpuMs.value
  replayScore=(C.c_float*1)();t0=time.perf_counter();assert dtoh(C.cast(replayScore,P),devices["scores"],4)==0;d2hMs+=(time.perf_counter()-t0)*1000
  traceRows=(TraceRow*iterations)();traceBytes=sizes["trace"];t0=time.perf_counter();assert dtoh(C.cast(traceRows,P),devices["trace"],traceBytes)==0;d2hMs+=(time.perf_counter()-t0)*1000;d2hExtraBytes+=4+traceBytes
  trace=[]
  for row in traceRows:
   edges=[]
   for e,edge in enumerate(q["edges"]):
    choice=row.edgeChoice[e];points=[{"x":row.points[e][p][0],"y":row.points[e][p][1]} for p in range(choice[2])]
    options=[{"option":o,"contactsWithPrior":row.optionCross[e][o],"bends":row.optionBends[e][o],"length":row.optionLength[e][o]} for o in range(14) if row.optionValid[e][o]]
    edges.append({"id":edge["id"],"chosenOption":choice[0],"validOptionCount":choice[1],"points":points,"options":options})
   trace.append({"meta":list(row.meta),"scores":list(row.scores),"stateChoice":list(row.stateChoice),"proposedChoice":list(row.proposedChoice),"edges":edges})
  diagnostic={"winnerChain":bestChain,"populationWinnerScore":out["score"][0],"replayWinnerScore":replayScore[0],"replayMatchesWinner":abs(out["score"][0]-replayScore[0])<0.5,"winnerChainStats":chainSummary[bestChain],"trace":trace,"traceBytes":traceBytes,"replayKernelMs":replayKernelMs}
 for e,edge in enumerate(q["edges"]):
  count=out["counts"][e];points=[{"x":out["routes"][e*MAXP*2+p*2],"y":out["routes"][e*MAXP*2+p*2+1]} for p in range(count)]
  routeList.append({"id":edge["id"],"sourcePortId":edge["sourcePortId"],"targetPortId":edge["targetPortId"],"chosenOption":int(out["choices"][e]),"points":points})
 centers=[{"x":out["centers"][n*2],"y":out["centers"][n*2+1]} for n in range(N)]
 return {"device":name.value.decode(errors="replace"),"nodeCenters":centers,"routes":routeList,"routeChoices":list(out["choices"]),"quality":{"score":out["score"][0],"crossings":out["crossings"][0],"bends":out["bends"][0],"length":out["length"][0]},"chainSummary":chainSummary,"diagnostic":diagnostic,"routeProbe":probeOutput,"transfer":{"h2dBytes":sum(sizes[k] for k in ("dims","edges","initial","groupMembers"))+sum(sizes[k] for k in ("probeCells","probeBaselineChoice","probeProposedChoice") if k in sizes),"d2hBytes":sum(sizes[k] for k in keys)+d2hExtraBytes+sum(sizes[k] for k in ("probeMetrics","probeChosen","probeCounts","probeRoutes") if k in sizes),"h2dMs":h2dMs,"d2hMs":d2hMs},"timing":{"gpuKernelMs":gpuMs.value+replayKernelMs+probeMs,"hostWallMs":(time.perf_counter()-wall)*1000}}

if __name__=="__main__":
 try:print(json.dumps(main(json.load(sys.stdin))))
 except Exception as error:print(json.dumps({"error":str(error)}));sys.exit(1)
