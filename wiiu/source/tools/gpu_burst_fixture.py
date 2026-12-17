"""Real WebGPU resource-burst fixture, based on V25 deltas, not a Metal simulator."""
import argparse, json, time, threading, http.server
from playwright.sync_api import sync_playwright
JS=r'''async ({count,small})=>{
 const a=await navigator.gpu.requestAdapter();if(!a)throw Error('No WebGPU adapter');const d=await a.requestDevice();let errors=[];d.addEventListener('uncapturederror',e=>errors.push(e.error.message));
 const lost=[];d.lost.then(x=>lost.push(x.reason));
 // Exact count, near-identical aggregate byte totals. Synthetic sizes, not game texture contents.
 const texUsage=GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST;
 const layout=d.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float'}}]});
 let direct=false;d.pushErrorScope('validation');const probe=d.createTexture({size:[1,1],format:'rgba8unorm',usage:texUsage});try{d.createBindGroup({layout,entries:[{binding:0,resource:probe}]});direct=true}catch{}if(await d.popErrorScope())direct=false;probe.destroy();
 async function pixel(useDirect){
  const t=d.createTexture({size:[1,1],format:'rg11b10ufloat',usage:texUsage});
  const out=d.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const packed=(15<<6)|((15<<6)<<11)|((15<<5)<<22);d.queue.writeTexture({texture:t},new Uint32Array([packed]),{bytesPerRow:4},[1,1]);
  const mod=d.createShaderModule({code:`@group(0) @binding(0) var src:texture_2d<f32>; @vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);} @fragment fn f()->@location(0) vec4f{return vec4f(textureLoad(src,vec2i(0),0).rgb,1);}`});
  const pipe=await d.createRenderPipelineAsync({layout:d.createPipelineLayout({bindGroupLayouts:[layout]}),vertex:{module:mod,entryPoint:'v'},fragment:{module:mod,entryPoint:'f',targets:[{format:'rgba8unorm'}]}});
  const g=d.createBindGroup({layout,entries:[{binding:0,resource:useDirect?t:t.createView()}]});const buf=d.createBuffer({size:256,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const e=d.createCommandEncoder();const p=e.beginRenderPass({colorAttachments:[{view:out.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});p.setPipeline(pipe);p.setBindGroup(0,g);p.draw(3);p.end();e.copyTextureToBuffer({texture:out},{buffer:buf,bytesPerRow:256},[1,1]);d.queue.submit([e.finish()]);await buf.mapAsync(GPUMapMode.READ);const result=Array.from(new Uint8Array(buf.getMappedRange()).slice(0,4));buf.unmap();buf.destroy();out.destroy();t.destroy();return result;
 }
 const viewPixel=await pixel(false),directPixel=direct?await pixel(true):null;
 async function stress(useDirect){
  const keep=[];const begin=performance.now();let createdBytes=0,destroyedBytes=0,created=0,destroyed=0;
  const smallData=new Uint8Array(48*42*4),largeData=new Uint8Array(256*148*4);smallData.fill(11);largeData.fill(29);
  for(let i=0;i<count;i++){
   const s=i<small,w=s?48:256,h=s?42:148,format=s?'rg11b10ufloat':'rgba8unorm';const t=d.createTexture({size:[w,h],format,usage:texUsage});created++;createdBytes+=w*h*4;
   d.queue.writeTexture({texture:t},s?smallData:largeData,{bytesPerRow:w*4},[w,h]);
   const v=t.createView();const g=d.createBindGroup({layout,entries:[{binding:0,resource:useDirect?t:v}]});
   if(s){t.destroy();destroyed++;destroyedBytes+=w*h*4;}else keep.push([t,g]);
  }
  const issueMs=performance.now()-begin;await d.queue.onSubmittedWorkDone();const completedMs=performance.now()-begin;
  for(const [t] of keep)t.destroy();await d.queue.onSubmittedWorkDone();return {created,destroyed,createdBytes,destroyedBytes,issueMs,completedMs};
 }
 const a1=await stress(false),b1=direct?await stress(true):null;d.destroy();return {adapter:a.info?.description||a.info?.architecture,direct,viewPixel,directPixel,baseline:a1,directBinding:b1,errors,lost};
}'''
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b'<!doctype html><title>Local GPU fixture</title>')
 def log_message(self,*args):pass

def main():
 p=argparse.ArgumentParser();p.add_argument('--chrome',required=True);p.add_argument('--out',required=True);a=p.parse_args()
 srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=srv.serve_forever,daemon=True).start()
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path=a.chrome,headless=True,args=['--enable-unsafe-webgpu']);page=b.new_page();page.goto('http://127.0.0.1:'+str(srv.server_port));result=page.evaluate(JS,{'count':2730,'small':2151});b.close()
 srv.shutdown();open(a.out,'w').write(json.dumps(result,indent=2));print(json.dumps(result,indent=2));assert result['viewPixel']==[255,255,255,255];assert not result['errors'];assert result['baseline']['created']==2730;assert result['baseline']['destroyed']==2151
 if result['direct']:assert result['directPixel']==result['viewPixel']
if __name__=='__main__':main()
