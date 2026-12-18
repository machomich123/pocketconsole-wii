import http.server,json,pathlib,threading,subprocess,platform,plistlib,tempfile
root=pathlib.Path(__file__).resolve().parent
source=(root/'gpu_lab.js').read_text()
html="""<meta charset=utf-8><script>
const send=x=>fetch('/result',{method:'POST',body:JSON.stringify(x)});
(async()=>{
await send({type:'profile',gpu:!!navigator.gpu,jspi:!!WebAssembly.Suspending});
const worker=new Worker(URL.createObjectURL(new Blob([%s],{type:'text/javascript'})));
worker.onerror=e=>send({type:'error',message:e.message});
worker.onmessage=e=>send(e.data);worker.postMessage(1);
})()</script>"""%json.dumps((root/'guard.js').read_text()+source+"\nonmessage=async()=>{const q=pcInstallQueueGuard({queue:{submit(){}},lost:new Promise(()=>{})});for(let i=0;i<256;i++)await q.texture({format:'rg11b10ufloat',dimension:'2d',usage:23,size:{width:16,height:16}},1);for(let i=0;i<8;i++)await q.texture({format:'rgba16float',size:{width:1024,height:1024}},2);postMessage({type:'scheduler',stats:q.stats()});pcLab(x=>postMessage(x)).then(()=>postMessage({type:'done'}),e=>postMessage({type:'error',message:String(e)}));}")
rows=[]; event=threading.Event()
def log(x):
 print(x,flush=True)
 with open('ios-sim-results.jsonl','a') as f:f.write(json.dumps(x)+'\n')
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(html.encode())
 def do_POST(self):
  x=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  rows.append(x);log(x);self.send_response(204);self.end_headers()
  if x['type'] in ('done','error'):event.set()
def cmd(*args,timeout=45):
 return subprocess.check_output(args,timeout=timeout,text=True)
def sim(*args,**kw):return cmd('xcrun','simctl',*args,**kw)
def run(ios):
 rows.clear();event.clear()
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
 threading.Thread(target=server.serve_forever,daemon=True).start()
 url=f'http://127.0.0.1:{server.server_port}/'
 uid=proc=None
 try:
  with tempfile.TemporaryDirectory() as td:
   app=pathlib.Path(td)/'Probe.app';app.mkdir()
   exe=str(app/'Probe')
   if ios:
    devices=json.loads(sim('list','devices','available','-j'))['devices']
    runtime,d=max((k,v['udid']) for k,ds in devices.items() if 'iOS-26' in k for v in ds if 'iPhone' in v['name'] and v.get('isAvailable'))
    uid=d;log({'runtime':runtime})
    cmd('open','-a','Simulator','--args','-CurrentDeviceUDID',uid)
    subprocess.run(['xcrun','simctl','boot',uid],timeout=45)
    ident='org.pocketconsole.gpulab'
    (app/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=ident,CFBundleName='Probe',CFBundleExecutable='Probe',CFBundleVersion='1',CFBundleShortVersionString='1.0',CFBundlePackageType='APPL',MinimumOSVersion='18.0',UIDeviceFamily=[1],UILaunchScreen={},NSAppTransportSecurity=dict(NSAllowsLocalNetworking=True))))
    cmd('xcrun','--sdk','iphonesimulator','swiftc','-target',platform.machine()+'-apple-ios18.0-simulator',str(root/'Probe.swift'),'-o',exe,timeout=60)
    cmd('codesign','--sign','-','--force',str(app))
    sim('bootstatus',uid,'-b',timeout=130)
    sim('install',uid,str(app),timeout=120)
    sim('launch',uid,ident,url,timeout=60)
   else:
    cmd('xcrun','swiftc',str(root/'Probe.swift'),'-o',exe,timeout=55)
    proc=subprocess.Popen([exe,url])
   if not event.wait(45):raise TimeoutError('No WKWebView result')
   return rows[-1]['type']=='done'
 finally:
  if proc:proc.terminate()
  server.shutdown()
  if uid:sim('shutdown',uid,timeout=12)
results={}
for ios in [True]:
 log({'ios':ios})
 try:results[ios]=run(ios)
 except Exception as e:log({'failed':str(e)});results[ios]=False
log({'passed':results})
assert results[True]
