"""Actual WebGPU output equivalence for the viewless wrapper, not a mocked API."""
import argparse, pathlib, http.server, threading, json
from playwright.sync_api import sync_playwright
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b'<!doctype html><title>Viewless GPU test</title>')
 def log_message(self,*args):pass
TEST=r'''async ()=>{
 const adapter=await navigator.gpu.requestAdapter(),d=await adapter.requestDevice(),errors=[],logs=[];
 d.addEventListener('uncapturederror',e=>errors.push(e.error.message));
 let nativeViews=0;const create=d.createTexture.bind(d);d.createTexture=(desc)=>{const t=create(desc);const cv=t.createView.bind(t);t.createView=(...a)=>{nativeViews++;return cv(...a)};return t;};
 async function sample(dim){
  const dimension=dim==='3d'?'3d':'2d',size=dim==='3d'?[2,2,2]:[2,2,1];
  const t=d.createTexture({size,dimension,format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const data=new Uint8Array(size[0]*size[1]*size[2]*4);for(let i=0;i<data.length;i+=4)data.set([23,127,201,255],i);d.queue.writeTexture({texture:t},data,{bytesPerRow:8,rowsPerImage:2},size);
  const view=t.createView({dimension,baseMipLevel:0,mipLevelCount:1});
  const out=d.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const l=d.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.FRAGMENT,texture:{sampleType:'float',viewDimension:dimension}}]});
  const m=d.createShaderModule({code:`@group(0) @binding(0) var tex:texture_${dimension}<f32>; @vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);} @fragment fn f()->@location(0) vec4f{return textureLoad(tex,${dimension==='3d'?'vec3i(1,1,1)':'vec2i(1,1)'},0);}`});
  const pipeline=await d.createRenderPipelineAsync({layout:d.createPipelineLayout({bindGroupLayouts:[l]}),vertex:{module:m,entryPoint:'v'},fragment:{module:m,entryPoint:'f',targets:[{format:'rgba8unorm'}]}});const bg=d.createBindGroup({layout:l,entries:[{binding:0,resource:view}]});const buf=d.createBuffer({size:256,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const e=d.createCommandEncoder(),p=e.beginRenderPass({colorAttachments:[{view:out.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});p.setPipeline(pipeline);p.setBindGroup(0,bg);p.draw(3);p.end();e.copyTextureToBuffer({texture:out},{buffer:buf,bytesPerRow:256},[1,1]);d.queue.submit([e.finish()]);await buf.mapAsync(GPUMapMode.READ);const pixel=Array.from(new Uint8Array(buf.getMappedRange()).slice(0,4));buf.unmap();buf.destroy();out.destroy();t.destroy();return pixel;
 }
 const start=nativeViews;const before=[await sample('2d'),await sample('3d')],beforeViews=nativeViews-start;
 globalThis.Module={pcBindingFix:true,pcViewless:true,print:s=>logs.push(s)};pcInstallAttachmentFix(d);await new Promise(r=>setTimeout(r,100));const afterStart=nativeViews;const after=[await sample('2d'),await sample('3d')],afterViews=nativeViews-afterStart;await d.queue.onSubmittedWorkDone();d.destroy();return {before,after,beforeViews,afterViews,errors,logs};
}'''
def main():
 p=argparse.ArgumentParser();p.add_argument('--chrome',required=True);p.add_argument('--out',required=True);a=p.parse_args();srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=srv.serve_forever,daemon=True).start()
 try:
  with sync_playwright() as pw:
   b=pw.chromium.launch(executable_path=a.chrome,headless=True,args=['--enable-unsafe-webgpu']);page=b.new_page();page.goto('http://127.0.0.1:'+str(srv.server_port));page.add_script_tag(content=(pathlib.Path(__file__).resolve().parents[2]/'pc-attachment-fix.js').read_text(encoding='utf8'));r=page.evaluate(TEST);b.close()
  print(json.dumps(r,indent=2));pathlib.Path(a.out).write_text(json.dumps(r,indent=2));assert r['before']==r['after']==[[23,127,201,255]]*2;assert not r['errors'];assert r['afterViews']<r['beforeViews']
 finally:srv.shutdown();srv.server_close()
if __name__=='__main__':main()
