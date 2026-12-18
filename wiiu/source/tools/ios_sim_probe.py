"""Use Safari in an existing iOS Simulator runtime, with localhost result collection."""
import http.server, json, pathlib, subprocess, threading, time
ROOT=pathlib.Path(__file__).resolve().parents[2];OUT=pathlib.Path('ios-sim-results.jsonl');OUT.write_text('')
finished=threading.Event();rows=[]
def capture(v):
 rows.append(v);print('IOS '+json.dumps(v),flush=True)
 with OUT.open('a') as f:f.write(json.dumps(v)+'\n')
 if v.get('type') in ('done','error'):finished.set()
source=(ROOT/'pc-attachment-fix.js').read_text(encoding='utf-8-sig')+'\n'+(ROOT/'source/tools/apple_pressure_worker.js').read_text(encoding='utf-8-sig')+"\nonmessage=async e=>{try{postMessage({type:'done',data:await pcPressureLab(e.data)})}catch(x){postMessage({type:'error',data:String(x.stack||x)})}};"
html='''<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>iOS GPU lab</title><pre id="out">Starting...</pre><script>const send=async v=>{document.querySelector('#out').textContent=JSON.stringify(v);try{await fetch('/result',{method:'POST',body:JSON.stringify(v)})}catch(e){}};(async()=>{try{const a=await navigator.gpu?.requestAdapter();await send({type:'profile',ua:navigator.userAgent,isolated:crossOriginIsolated,webgpu:!!navigator.gpu,adapter:!!a,features:a?[...a.features]:[],jspi:!!WebAssembly.Suspending});if(!a){await send({type:'error',data:'No iOS simulator GPU adapter'});return}const device=await a.requestDevice();
const canvas=document.createElement('canvas');document.body.append(canvas);
const ctx=canvas.getContext('webgpu'),cfg={device,format:navigator.gpu.getPreferredCanvasFormat(),usage:16};
'''+(ROOT/'pc-presenter.js').read_text()+'''
const presenter=pcCreatePresenter(device);
for(const fixed of [false,true]){
 if(fixed)presenter.configure(ctx,cfg);else ctx.configure(cfg);
 device.pushErrorScope("validation");
 const t=fixed?presenter.acquire(ctx,1):ctx.getCurrentTexture();
 const enc=device.createCommandEncoder();
 enc.beginRenderPass({colorAttachments:[{view:t.createView(),loadOp:"clear",clearValue:[0,1,0,1],storeOp:"store"}]}).end();
 const cb=enc.finish();
 await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
 device.queue.submit([cb]);if(fixed)presenter.release(1);
 await send({type:"surface",fixed,error:(await device.popErrorScope())?.message||null});
}
device.destroy();
const source='''+json.dumps(source)+''';const w=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));w.onmessage=e=>send(e.data);w.onerror=e=>send({type:'error',data:e.message});w.postMessage({mode:'baseline',rounds:2});}catch(e){await send({type:'error',data:String(e.stack||e)})}})()</script>'''
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.end_headers();self.wfile.write(html.encode())
 def do_POST(self):
  capture(json.loads(self.rfile.read(int(self.headers['Content-Length']))));self.send_response(204);self.end_headers()
 def log_message(self,*args):pass

def sim(*args,timeout=60):return subprocess.check_output(['xcrun','simctl',*args],text=True,timeout=timeout)
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start();uid=None
try:
 devs=json.loads(sim('list','devices','available','-j'))['devices'];candidates=[(runtime,d) for runtime,ds in devs.items() if 'iOS' in runtime for d in ds if 'iPhone' in d['name'] and d.get('isAvailable')];print('SIMULATORS',[(r,d['name']) for r,d in candidates],flush=True)
 if not candidates:raise RuntimeError('No installed iOS runtime/device')
 runtime,d=max(candidates,key=lambda x:(tuple(int(n) for n in x[0].split('iOS-')[-1].split('-')), 'Pro Max' in x[1]['name']));uid=d['udid'];capture({'type':'simulator','runtime':runtime,'device':d['name']})
 if d['state']!='Booted':sim('boot',uid,timeout=120)
 sim('bootstatus',uid,'-b',timeout=170)
 url=f'http://127.0.0.1:{server.server_port}/'
 for attempt in range(3):
  try:
   if attempt: sim('launch',uid,'com.apple.mobilesafari',timeout=15)
   sim('openurl',uid,url,timeout=45)
   break
  except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as error:
   print('Safari launch',attempt,str(error),flush=True)
   if rows[-1]['type']!='simulator':break
   time.sleep(4)
 else:raise RuntimeError('Safari launch failed after retries')
 if not finished.wait(150):capture({'type':'error','data':'Safari did not return final result within bounded test window'})
except Exception as e:capture({'type':'error','data':str(e)})
finally:
 server.shutdown();server.server_close()
 if uid:
  try:sim('shutdown',uid,timeout=30)
  except Exception:pass
assert rows[-1]['type']=='done',rows[-1]
