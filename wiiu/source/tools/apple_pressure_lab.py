"""Run bounded Apple worker pressure profiles with durable host-side checkpoints."""
import argparse,json,pathlib,http.server,threading
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parents[2]
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Cross-Origin-Opener-Policy','same-origin');self.send_header('Cross-Origin-Embedder-Policy','require-corp');self.end_headers();self.wfile.write(b'<!doctype html><title>Worker pressure lab</title>')
 def log_message(self,*a):pass
 def handle(self):
  try:super().handle()
  except (ConnectionResetError,BrokenPipeError):pass

def main():
 p=argparse.ArgumentParser();p.add_argument('--mode',choices=['baseline','viewless','tinycache'],required=True);p.add_argument('--rounds',type=int,default=3);a=p.parse_args();out=pathlib.Path('pressure-'+a.mode+'.json');trace=out.with_suffix('.jsonl')
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start();result={}
 source=(ROOT/'pc-attachment-fix.js').read_text(encoding='utf-8-sig')+'\n'+(ROOT/'source/tools/apple_pressure_worker.js').read_text(encoding='utf-8-sig')+"\nonmessage=async e=>{try{postMessage({type:'done',data:await pcPressureLab(e.data)})}catch(x){postMessage({type:'error',data:String(x.stack||x)})}};"
 try:
  with sync_playwright() as pw:
   b=pw.webkit.launch(headless=True);page=b.new_page();page.goto(f'http://127.0.0.1:{server.server_port}');page.on('crash',lambda:print('PAGE_CRASH',flush=True))
   def capture(_,v):
    with trace.open('a',encoding='utf8') as f:f.write(json.dumps(v)+'\n')
    print('PRESSURE '+json.dumps(v),flush=True)
   page.expose_binding('pcCapture',capture)
   try:result=page.evaluate('''({source,mode,rounds})=>new Promise((resolve,reject)=>{const worker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));worker.onmessage=e=>{pcCapture(e.data);if(e.data.type==='done'||e.data.type==='error'){worker.terminate();resolve(e.data)}};worker.onerror=e=>resolve({type:'error',data:e.message});worker.postMessage({mode,rounds});setTimeout(()=>{worker.terminate();resolve({type:'timeout'})},180000)})''',{'source':source,'mode':a.mode,'rounds':a.rounds})
   except Exception as e:result={'type':'exception','data':str(e)}
   b.close()
 finally:server.shutdown();server.server_close();out.write_text(json.dumps(result,indent=2));print('FINAL '+json.dumps(result),flush=True)
 assert result.get('type')=='done',result
 r=result['data'];assert r['before']==0 and not r['errors'] and not r['lost'] and len(r['rounds'])==a.rounds,r
 assert all(x['created']==2732 and x['destroyed']==2148 and x['pixelMismatch']==0 for x in r['rounds']),r
if __name__=='__main__':main()
