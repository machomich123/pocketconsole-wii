"""Apple WebKit regression lab. Synthetic content only; never uploads ROMs.
Separate contexts for each mode. Bounded allocations and independent pixel checks.
"""
import json, pathlib, http.server, threading, time
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parents[2]
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b'<!doctype html><title>PocketConsole lab</title>')
 def log_message(self,*a):pass
JS=r'''async ({mode,rounds,cacheMB})=>{
 const a=await navigator.gpu.requestAdapter();if(!a)throw Error('No adapter');
 const features=['rg11b10ufloat-renderable','texture-component-swizzle'].filter(f=>a.features.has(f)&&(f!=='texture-component-swizzle'||mode==='native'));
 const d=await a.requestDevice({requiredFeatures:features});const errors=[],lost=[],logs=[];d.addEventListener('uncapturederror',e=>errors.push(e.error.message));d.lost.then(x=>lost.push(x.reason));
 const log=x=>console.log('LAB '+JSON.stringify(x));
 const native=mode==='native';let calls=0,actualViews=0;const ct=d.createTexture.bind(d);d.createTexture=desc=>{calls++;const t=ct(desc),cv=t.createView.bind(t);t.createView=(...x)=>{actualViews++;return cv(...x)};return t;};
 if(mode==='viewless'){globalThis.Module={pcBindingFix:true,pcViewless:true,print:s=>logs.push(s)};pcInstallAttachmentFix(d);await new Promise(r=>setTimeout(r,100));}
 const pipelineModule=d.createShaderModule({code:`@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);} @fragment fn f()->@location(0) vec4f{return vec4f(0.25,0.5,1,1);}`});
 const pipe=await d.createRenderPipelineAsync({layout:'auto',vertex:{module:pipelineModule,entryPoint:'v'},fragment:{module:pipelineModule,entryPoint:'f',targets:[{format:'rg11b10ufloat'}]}});
 const cache=d.createBuffer({size:cacheMB*1048576,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});const zero=new Uint8Array(1048576);for(let i=0;i<cacheMB;i++)d.queue.writeBuffer(cache,i*1048576,zero);await d.queue.onSubmittedWorkDone();
 async function pixel(){
  const t=d.createTexture({size:[16,16,6],format:'rg11b10ufloat',usage:23});const enc=d.createCommandEncoder();const view=t.createView({dimension:'2d',baseArrayLayer:4,arrayLayerCount:1});const pass=enc.beginRenderPass({colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});pass.setPipeline(pipe);pass.draw(3);pass.end();
  const out=d.createTexture({size:[16,16],format:'rg11b10ufloat',usage:23});enc.copyTextureToTexture({texture:t,origin:[0,0,4]},{texture:out},[16,16]);const buf=d.createBuffer({size:4096,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});enc.copyTextureToBuffer({texture:out},{buffer:buf,bytesPerRow:256},[16,16]);d.queue.submit([enc.finish()]);await buf.mapAsync(GPUMapMode.READ);const p=new Uint32Array(buf.getMappedRange())[0];buf.unmap();buf.destroy();out.destroy();t.destroy();return p>>>0;
 }
 const p0=await pixel(),expected=((13<<6)|((14<<6)<<11)|((15<<5)<<22))>>>0;log({mode,pixel:p0,expected});
 async function swizzlePixel(){
  const t=d.createTexture({size:[1,1],format:'rgba8unorm',usage:6});d.queue.writeTexture({texture:t},new Uint8Array([25,100,200,255]),{bytesPerRow:4},[1,1]);const out=d.createTexture({size:[1,1],format:'rgba8unorm',usage:17});
  const sw='bg01',src=`@group(0) @binding(0) var tex:texture_2d<f32>; @vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);} @fragment fn f()->@location(0) vec4f{return textureLoad(tex,vec2i(0),0);}`;
  const useNative=native&&features.includes('texture-component-swizzle');const m=d.createShaderModule({code:useNative?src:pcRewriteSwizzle(src,new Map([['0:0',sw]]))});const p=await d.createRenderPipelineAsync({layout:'auto',vertex:{module:m,entryPoint:'v'},fragment:{module:m,entryPoint:'f',targets:[{format:'rgba8unorm'}]}});const bg=d.createBindGroup({layout:p.getBindGroupLayout(0),entries:[{binding:0,resource:t.createView(useNative?{swizzle:sw}:undefined)}]});const buf=d.createBuffer({size:256,usage:9});const e=d.createCommandEncoder(),pass=e.beginRenderPass({colorAttachments:[{view:out.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});pass.setPipeline(p);pass.setBindGroup(0,bg);pass.draw(3);pass.end();e.copyTextureToBuffer({texture:out},{buffer:buf,bytesPerRow:256},[1,1]);d.queue.submit([e.finish()]);await buf.mapAsync(GPUMapMode.READ);const result=Array.from(new Uint8Array(buf.getMappedRange()).slice(0,4));buf.unmap();buf.destroy();out.destroy();t.destroy();return result;
 }
 const swizzle=await swizzlePixel();const runs=[];const count=2732,smallCount=2148;
 for(let r=0;r<rounds;r++){
  const keep=[];let bytes=0,removed=0,submits=0;const start=performance.now();let enc=d.createCommandEncoder();const startViews=actualViews,startCalls=calls;
  for(let i=0;i<count;i++){
   const small=i<smallCount,dim=small?(Math.floor(i/6)%2?16:32):184,layers=small?(i%6)+1:1,format=small?'rg11b10ufloat':'rgba8unorm';const t=d.createTexture({size:[dim,dim,layers],format,usage:23});bytes+=dim*dim*layers*4;
   const view=t.createView({dimension:layers>1?'2d-array':'2d',baseArrayLayer:0,arrayLayerCount:layers});
   if(small){if(i%24===0){const pass=enc.beginRenderPass({colorAttachments:[{view:layers>1?t.createView({dimension:'2d',baseArrayLayer:0,arrayLayerCount:1}):view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});pass.setPipeline(pipe);pass.draw(3);pass.end();keep.push(t);}else{t.destroy();removed++;}}
   else keep.push(t);
   if(i%96===95||i===count-1){d.queue.submit([enc.finish()]);submits++;enc=d.createCommandEncoder();for(let j=keep.length-1;j>=0;j--){if(keep[j].format==='rg11b10ufloat'){keep[j].destroy();keep.splice(j,1);removed++;}}if(mode==='paced')await new Promise(r=>setTimeout(r,8));}
   if(i%512===0)log({mode,round:r,index:i,elapsed:performance.now()-start});
  }
  const issueMs=performance.now()-start;await d.queue.onSubmittedWorkDone();const completeMs=performance.now()-start;
  for(const t of keep)t.destroy();await d.queue.onSubmittedWorkDone();const row={mode,round:r,created:calls-startCalls,destroyedDuringBurst:removed,bytes,submits,views:actualViews-startViews,issueMs,completeMs,errors:errors.slice(),lost:lost.slice()};runs.push(row);log(row);
 }
 const p1=await pixel();cache.destroy();d.destroy();return {mode,adapter:{vendor:a.info?.vendor,architecture:a.info?.architecture},features,cacheMB,pixelBefore:p0,pixelAfter:p1,expected,swizzle,runs,errors,lost:lost.filter(x=>x!=='destroyed'),logs:logs.slice(-10)};
}'''
def main():
 server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start();results=[]
 try:
  with sync_playwright() as pw:
   browser=pw.webkit.launch(headless=True)
   for mode,cache in [('baseline',64),('viewless',64),('native',64),('paced',32)]:
    context=browser.new_context(viewport={'width':440,'height':756});page=context.new_page();page.on('console',lambda msg:print(msg.text,flush=True));page.on('crash',lambda:print('PAGE_CRASH',flush=True));page.goto(f'http://127.0.0.1:{server.server_port}')
    for f in ['pc-attachment-fix.js','pc-soft-swizzle.js']:page.add_script_tag(content=(ROOT/f).read_text(encoding='utf8'))
    try:r=page.evaluate(JS,{'mode':mode,'rounds':3,'cacheMB':cache})
    except Exception as e:r={'mode':mode,'exception':str(e)}
    results.append(r);print('RESULT '+json.dumps(r),flush=True);context.close()
   browser.close()
 finally:server.shutdown();server.server_close();pathlib.Path('apple-lab-results.json').write_text(json.dumps(results,indent=2))
if __name__=='__main__':main()
