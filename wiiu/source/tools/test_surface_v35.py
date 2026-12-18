from playwright.sync_api import sync_playwright
from pathlib import Path
import sys, threading, os
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
os.chdir(Path(__file__).resolve().parents[2])
server=ThreadingHTTPServer(('127.0.0.1',0), SimpleHTTPRequestHandler)
threading.Thread(target=server.serve_forever,daemon=True).start()
base='http://127.0.0.1:%s/'%server.server_port
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=sys.argv[1],headless=True)
 page=b.new_page()
 page.goto(base+'ios-check.html')
 page.set_input_files('#file',{'name':'JetsamEvent.ips','mimeType':'application/json','buffer':b'{"processes":[{"reason":"vm-pageshortage","name":"WebKit.GPU"}]}'})
 page.wait_for_selector('#copy:visible',timeout=5000)
 print(page.inner_text('pre'))
 page.goto(base+'pc-presenter.js')
 result=page.evaluate("""async()=>{"""+Path('pc-presenter.js').read_text()+"""
 const adapter=await navigator.gpu?.requestAdapter();
 if(!adapter)return 'no adapter';
 const device=await adapter.requestDevice();
 const canvas=document.createElement('canvas');document.body.append(canvas);
 const ctx=canvas.getContext('webgpu'),cfg={device,format:navigator.gpu.getPreferredCanvasFormat(),usage:16};
 const p=pcCreatePresenter(device);
 const errors=[];
 for(const fixed of [false,true]){
   if(fixed)p.configure(ctx,cfg);else ctx.configure(cfg);
   device.pushErrorScope('validation');
   const t=fixed?p.acquire(ctx,1):ctx.getCurrentTexture();
   const e=device.createCommandEncoder();
   const pass=e.beginRenderPass({colorAttachments:[{view:t.createView(),loadOp:'clear',clearValue:[0,1,0,1],storeOp:'store'}]});pass.end();
   const cb=e.finish();
   await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
   device.queue.submit([cb]);if(fixed)p.release(1);
   await device.queue.onSubmittedWorkDone();
   errors.push((await device.popErrorScope())?.message||'ok');
 }
 return [errors,p.stats]
}""")
 print(result)
 assert result[0][1]=="ok" and result[1]["presented"]==1
 b.close()

