import json
import sys
from pathlib import Path

# Optional capture contains descriptors only for this comparison.
if len(sys.argv)>1:
 surfaces=[]
 with Path(sys.argv[1]).open(encoding="utf8") as stream:
  for line in stream:
   record=json.loads(line)
   if record["type"]!="gpuOps": continue
   for op in record["data"]["ops"]:
    if op[0]!="texture": continue
    desc=op[2]
    if desc["size"]["w"]==desc["size"]["h"]==2048:
     surfaces.append((desc["format"],desc["usage"]))
 print("Recorded surfaces",surfaces,flush=True)
 assert surfaces==[("depth32float",23),("r32float",6),("rg32float",23),("r32float",23)]

from playwright.sync_api import sync_playwright
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,args=['--enable-unsafe-webgpu','--enable-unsafe-swiftshader'])
 page=b.new_page()
 page.route('http://127.0.0.1/**',lambda route:route.fulfill(content_type='text/html',body='<title>depth</title>'))
 page.goto('http://127.0.0.1/')
 runtime=Path(__file__).resolve().parents[2].joinpath("build/cemu_web-mobile.js").read_text(encoding="utf8")
 page.add_script_tag(content="var Module={pcLowMem:true,pcQueueGuard:true,pcBindingFix:true,pcViewless:true,pcLazyShader:true,pcShaderTrace:true,pcPacedGpu:true,pcLeanShaders:true};"+runtime[runtime.index("var Module=moduleArg;")+len("var Module=moduleArg;"):runtime.index("var ENVIRONMENT_IS_WEB=")])
 for run in range(5):
  result=page.evaluate("""async()=>{
 const a=await navigator.gpu.requestAdapter();if(!a)return 'no adapter';
 const d=await a.requestDevice({requiredFeatures:['texture-compression-bc']}),q=d.queue,N=2048,B=N*N*4,size=[N,N];
 d.pushErrorScope('validation');
 const base=d.createBuffer.bind(d);
 let stats;
 pcQueueGuard=pcInstallQueueGuard(d);
 pcFreezeTrack=pcMakeFreezeTracker(new ArrayBuffer(256),()=>{});
 pcInstallFreezeTracker(d,pcFreezeTrack,false);
 pcGpuTelemetry(d);pcInstallSwizzle(d);pcInstallAttachmentFix(d);
 pcRaceTransfer(d,s=>stats=s,null,true);
 const tex=(format,usage=23)=>d.createTexture({size,format,usage});
 const before=tex('depth32float');
 if(before.width!==N)throw Error("changed before trigger");
 before.destroy();
 // The BC1 atlas only arms the state machine. No pixel data is needed.
 const atlas=d.createTexture({size:[4076,4096],format:'bc1-rgba-unorm',usage:7});
 const z=tex('depth32float'),init=tex('r32float',6);
 const writePattern=(n)=>{const a=new Uint32Array(n/4); for(let i=0;i<a.length;i++)a[i]=0x3f000000+(i%0x800000);return new Uint8Array(a.buffer)};
 q.writeTexture({texture:init},writePattern(B),{bytesPerRow:8192},size);
 const buf=n=>d.createBuffer({size:n,usage:12,label:'stagingTmp'});
 const e=d.createCommandEncoder();
 const module=d.createShaderModule({code:`
 @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
 return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);}
 @fragment fn fs(@builtin(position)p:vec4f)->@builtin(frag_depth) f32{
 return (floor(p.x)+floor(p.y)*1024.)/1048576.;}`});
 const gen=d.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[]},depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'always'}});
 const pass=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:z.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
 pass.setPipeline(gen);pass.setViewport(0,0,N,N,0,1);pass.setScissorRect(0,0,N,N);
 pass.draw(3);pass.end();
 const upload=(t,n)=>{const b=buf(n);q.writeBuffer(b,0,writePattern(n),0,n);e.copyBufferToTexture({buffer:b,bytesPerRow:n/N},{texture:t},size);};
 const rg=tex("rg32float");upload(rg,2*B);
 const alt=tex("r32float");upload(alt,B);
 const layout={buffer:buf(B),bytesPerRow:8192};
 e.copyTextureToBuffer({texture:z,aspect:'depth-only'},layout,size);e.copyBufferToTexture(layout,{texture:alt},size);
 const read=(t,pitch)=>{const b=base({size:pitch*1024,usage:9});e.copyTextureToBuffer({texture:t},{buffer:b,bytesPerRow:pitch},[1024,1024,1]);return b};
 const r=read(alt,4096),g=read(rg,8192);
 q.submit([e.finish()]);await q.onSubmittedWorkDone();const error=await d.popErrorScope();if(error)return error.message;
 await Promise.all([r.mapAsync(1),g.mapAsync(1)]);
 const values=new Float32Array(r.getMappedRange()),pairs=new Uint32Array(g.getMappedRange());
 let bad=0;
 for(let i=0;i<values.length;i++){
   if(values[i]!==i/1048576) bad++;
   const j=(2*Math.floor(i/1024)+1)*4096+(2*(i%1024)+1)*2;
   if(pairs[i*2]!==0x3f000000+j||pairs[i*2+1]!==0x3f000001+j)bad++;
 }
 r.unmap();g.unmap();d.destroy(); return {bad,stats};
}""")
  print(run,result,flush=True)
  assert result['bad']==0
  t=result['stats']
  assert (t['scaled'],t['depth'],t['direct'],t['fallback'])==(4,1,2,0)
  assert (t['logical'],t['physical'],t['hostUploads'])==(83886080,20971520,16777216)
 b.close()
