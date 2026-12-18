"""Synthetic V34 counter replay using real WebGPU. Does not reconstruct game shaders."""
from playwright.sync_api import sync_playwright
import sys
from pathlib import Path
import json

def run(browser, target):
    page=browser.new_page()
    page.goto((Path(__file__).resolve().parents[2]/'pc-presenter.js').as_uri())
    try:
        return page.evaluate("""async duration=>{
          const adapter=await navigator.gpu.requestAdapter();
          if (!adapter) throw Error('No WebGPU adapter');
          const device=await adapter.requestDevice();
          device.pushErrorScope('validation');
          const shader=device.createShaderModule({code:`
            @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
              return vec4f(f32(i&1u)*4.-1.,f32(i>>1u)*4.-1.,0.,1.);
            }
            override shade:f32=0.5;
            @fragment fn fs()->@location(0) vec4f{return vec4f(shade,0.,0.,1.);}
          `});
          const ts=[], views=[], pipelines=[];
          const start=performance.now();
          let bytes=0, submits=0;
          for(let i=0;i<89;i++){
            const delay=start+duration*i/89-performance.now();
            if(delay>1)await new Promise(r=>setTimeout(r,delay));
            // 64 x 256^2, then 23 x 112^2 and two residual rectangles.
            const [w,h]=i<64?[256,256]:i<87?[112,112]:i===87?[256,103]:[1,292];
            const t=device.createTexture({size:[w,h],format:'rgba8unorm',usage:23});
            ts.push(t);bytes+=w*h*4;
            if(i<85)views.push(t.createView());
            if(i%4===0)pipelines.push(device.createRenderPipeline({
              layout:'auto',vertex:{module:shader,entryPoint:'vs'},
              fragment:{module:shader,entryPoint:'fs',constants:{shade:i/89},targets:[{format:'rgba8unorm'}]}
            }));
            if(i%9===0){
              const enc=device.createCommandEncoder();
              const pass=enc.beginRenderPass({colorAttachments:[{view:views[i],loadOp:'clear',clearValue:[0,0,0,1],storeOp:'store'}]});
              pass.setPipeline(pipelines.at(-1));pass.draw(3);pass.end();
              device.queue.submit([enc.finish()]);submits++;
            }
          }
          const ms=performance.now()-start;
          await device.queue.onSubmittedWorkDone();
          const done=performance.now()-start;
          const error=(await device.popErrorScope())?.message;
          for(const t of ts)t.destroy();
          device.destroy();
          return {textures:ts.length,views:views.length,bytes,pipelines:pipelines.length,submits,ms,done,error};
        }""", target)
    finally:
        page.close()

if __name__=='__main__':
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path=sys.argv[1],headless=True)
        for duration in (158,158,158):
            r=run(b,duration)
            print(json.dumps(r))
            assert not r.get('error') and [r[k] for k in ('textures','views','bytes','pipelines','submits')]==[89,85,18037904,23,10]
        b.close()
