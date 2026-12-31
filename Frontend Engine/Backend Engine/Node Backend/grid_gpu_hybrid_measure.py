#!/usr/bin/env python3
"""Optional, separate measurement of one current hybrid scorer batch."""
import importlib.util, json, os, sys, time
path=os.path.join(os.path.dirname(__file__),"gpu_scorer.py")
spec=importlib.util.spec_from_file_location("a04_hybrid_scorer",path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
q=json.load(sys.stdin);module.init_cuda();bytes_in=0;bytes_out=0;time_in=0.0;time_out=0.0
real_in,real_out=module.htod,module.dtoh
def measured_in(*args):
 global bytes_in,time_in
 start=time.perf_counter();result=real_in(*args);time_in+=(time.perf_counter()-start)*1000;bytes_in+=args[2];return result
def measured_out(*args):
 global bytes_out,time_out
 start=time.perf_counter();result=real_out(*args);time_out+=(time.perf_counter()-start)*1000;bytes_out+=args[2];return result
module.htod=measured_in;module.dtoh=measured_out
try:
 result=module.main(q)
 print(json.dumps({"device":result["device"],"renderer":result["renderer"],"executionStats":result["executionStats"],"gpuBatchElapsedMs":result["elapsedMs"],"h2dBytes":bytes_in,"d2hBytes":bytes_out,"h2dMs":time_in,"d2hMs":time_out}))
finally: module.close_cuda()
