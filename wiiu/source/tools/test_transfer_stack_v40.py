from playwright.sync_api import sync_playwright
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,args=['--enable-unsafe-webgpu','--enable-unsafe-swiftshader'])
 page=b.new_page()
 page.route('http://127.0.0.1/**',lambda route:route.fulfill(content_type='text/html',body='<title>depth</title>'))
 page.goto('http://127.0.0.1/')
 from pathlib import Path
 runtime=Path(__file__).resolve().parents[2].joinpath("build/cemu_web-mobile.js").read_text(encoding="utf8")
 page.add_script_tag(content="var Module={pcLowMem:true,pcQueueGuard:true,pcBindingFix:true,pcViewless:true,pcLazyShader:true,pcShaderTrace:true,pcPacedGpu:true,pcLeanShaders:true};"+runtime[runtime.index("var Module=moduleArg;")+len("var Module=moduleArg;"):runtime.index("var ENVIRONMENT_IS_WEB=")])
 result=page.evaluate("""async()=>{
 const a=await navigator.gpu.requestAdapter();if(!a)return 'no adapter';
 const d=await a.requestDevice(),q=d.queue,N=2048,B=N*N*4,size=[N,N];
 d.pushErrorScope('validation');
 const base=d.createBuffer.bind(d);
 let stats;
 pcQueueGuard=pcInstallQueueGuard(d);
 pcFreezeTrack=pcMakeFreezeTracker(new ArrayBuffer(256),()=>{});
 pcInstallFreezeTracker(d,pcFreezeTrack,false);
 pcGpuTelemetry(d);pcInstallSwizzle(d);pcInstallAttachmentFix(d);
 pcRaceTransfer(d,s=>stats=s);
 const tex=format=>d.createTexture({size,format,usage:23});
 const z=tex('depth32float'),ref=tex('r32float'),alt=tex('r32float'),rg=tex('rg32float');
 const buf=(size,usage=12)=>d.createBuffer({size,usage,label:"stagingTmp"});
 const upload=(e,t,n)=>{const b=buf(n);q.writeBuffer(b,0,new Uint8Array(n).fill(77));e.copyBufferToTexture({buffer:b,bytesPerRow:n/N},{texture:t},size);return b};
 const code='@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);}';
 const make=(fragment,depth)=>{
 const module=d.createShaderModule({code:code+fragment});
 return d.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:depth?[]:[{format:'r32float'}]},depthStencil:depth?{format:'depth32float',depthWriteEnabled:true,depthCompare:'always'}:undefined})};
 const gen=make('@fragment fn fs(@builtin(position)p:vec4f)->@builtin(frag_depth) f32{return fract((p.x*13.+p.y*17.)/4096.);}',true);
 const copy=make('@group(0) @binding(0) var src:texture_depth_2d; @fragment fn fs(@builtin(position)p:vec4f)->@location(0) f32{return textureLoad(src,vec2i(p.xy),0);}',false);
 const group=d.createBindGroup({layout:copy.getBindGroupLayout(0),entries:[{binding:0,resource:z.createView()}]});
 const e=d.createCommandEncoder();
 let pass=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:z.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'}});
 pass.setPipeline(gen);pass.draw(3);pass.end();
 upload(e,rg,B*2);upload(e,ref,B);
 const tmp={buffer:base({size:B,usage:12}),bytesPerRow:8192};
 e.copyTextureToBuffer({texture:z,aspect:'depth-only'},tmp,size);e.copyBufferToTexture(tmp,{texture:ref},size);
 const altTmp={buffer:buf(B),bytesPerRow:8192};
 e.copyTextureToBuffer({texture:z,aspect:'depth-only'},altTmp,size);e.copyBufferToTexture(altTmp,{texture:alt},size);
 if(stats.avoided!==4*B)throw Error(JSON.stringify(stats));
 const read=[ref,alt].map(texture=>{let buffer=buf(B,9);e.copyTextureToBuffer({texture},{buffer,bytesPerRow:8192},size);return buffer});
 q.submit([e.finish()]);await q.onSubmittedWorkDone();let err=await d.popErrorScope();if(err)return err.message;
 await Promise.all(read.map(b=>b.mapAsync(1)));let [x,y]=read.map(b=>new Uint32Array(b.getMappedRange()));let diff=0;for(let i=0;i<x.length;i++)if(x[i]!==y[i])diff++;
 return [a.info.description,x.length,diff,x[0],x[x.length-1],stats];
}""")
 print(result)
 assert isinstance(result,list) and result[1:3]==[4194304,0] and result[3]!=result[4]
 b.close()

