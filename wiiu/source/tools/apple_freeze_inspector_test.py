"""Real Apple WebGPU plus deliberate, bounded asynchronous and synchronous stall injection."""
import json, pathlib, http.server, threading, argparse
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parents[2]
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.end_headers();self.wfile.write(b'<!doctype html><title>Freeze inspector regression</title>')
 def log_message(self,*args):pass
WORKER=r'''onmessage=async e=>{try{
 const a=await navigator.gpu.requestAdapter(),d=await a.requestDevice();const t=pcMakeFreezeTracker(e.data,(kind,profile)=>postMessage({kind,profile}));pcInstallFreezeTracker(d,t,false);
 const errors=[];d.addEventListener('uncapturederror',x=>errors.push(x.error.message));
 const buffer=d.createBuffer({size:256,usage:9});const encoder=d.createCommandEncoder();encoder.clearBuffer(buffer);d.queue.submit([encoder.finish()]);const fence=t.fenceBegin();await d.queue.onSubmittedWorkDone();t.fenceEnd(fence,true);
 t.startFuture(11,'mapAsync',{bufferSize:256});await buffer.mapAsync(1);t.nativeDone(11,'ok');const bytes=new Uint8Array(buffer.getMappedRange());const pixel=bytes[0];buffer.unmap();t.finishFuture(11);
 t.startFuture(42,'renderPipeline',{});const token=t.waitBegin([42],null);postMessage({phase:'async'});await new Promise(r=>setTimeout(r,2200));t.nativeDone(42,'ok');t.finishFuture(42);t.waitEnd(token);
 postMessage({phase:'sync'});t.op('pipelineSync',null,()=>{const until=performance.now()+2200;while(performance.now()<until){}});
 buffer.destroy();d.destroy();postMessage({phase:'done',pixel,errors,report:t.snapshot()});
 }catch(x){postMessage({phase:'error',error:String(x.stack||x)})}};'''
JS=r'''source=>new Promise(resolve=>{const b=new SharedArrayBuffer(64),a=new Int32Array(b),events=[],reads=[];const worker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));let phase='boot';const tm=setInterval(()=>{if(phase==='async'||phase==='sync')reads.push({phase,op:Atomics.load(a,0),wait:Atomics.load(a,5),heartAge:((Date.now()>>>0)-(Atomics.load(a,4)>>>0))>>>0,submits:Atomics.load(a,7),completed:Atomics.load(a,8)});},100);worker.onmessage=e=>{events.push(e.data);if(e.data.phase)phase=e.data.phase;if(phase==='done'||phase==='error'){clearInterval(tm);worker.terminate();resolve({events,reads})}};worker.onerror=e=>{clearInterval(tm);resolve({error:e.message,events,reads})};worker.postMessage(b);setTimeout(()=>{clearInterval(tm);worker.terminate();resolve({timeout:true,events,reads})},25000)})'''
def main():
 args=argparse.ArgumentParser();args.add_argument("--chrome");args.add_argument("--out",default="freeze-inspector-result.json");opts=args.parse_args()
 srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=srv.serve_forever,daemon=True).start()
 try:
  with sync_playwright() as pw:
   b=pw.chromium.launch(executable_path=opts.chrome,headless=True,args=["--enable-unsafe-webgpu"]) if opts.chrome else pw.webkit.launch(headless=True);p=b.new_page();p.goto(f'http://127.0.0.1:{srv.server_port}');r=p.evaluate(JS,(ROOT/'pc-freeze-inspector.js').read_text(encoding='utf-8-sig')+'\n'+WORKER);b.close()
  pathlib.Path(opts.out).write_text(json.dumps(r,indent=2));done=r['events'][-1];assert done['phase']=='done' and done['pixel']==0 and not done['errors'],r
  assert any(x['phase']=='async' and x['wait']==42 for x in r['reads']),r
  assert any(x['phase']=='sync' and x['op']==4 and x['heartAge']>1000 for x in r['reads']),r
  assert any(e.get('kind')=='freezeWorker' and e['profile']['pending'] and e['profile']['pending'][0]['id']==42 for e in r['events']),r
  assert done['report']['pendingCount']==0 and done['report']['completed']==1,r
  print('FREEZE_TEST_PASS '+json.dumps({'asyncWaitSamples':sum(x['wait']==42 for x in r['reads']),'blockedWorkerSamples':sum(x['op']==4 for x in r['reads']),'maxHeartbeatAge':max(x['heartAge'] for x in r['reads']),'realGPUReadback':done['pixel'],'report':done['report']}),flush=True)
 finally:srv.shutdown();srv.server_close()
if __name__=='__main__':main()
