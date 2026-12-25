"""Read Back the four canvas corners. Prove the detector catches a quarter-screen copy."""
from pathlib import Path
from playwright.sync_api import sync_playwright

SOURCE = (Path(__file__).resolve().parents[2] / "pc-presenter.js").read_text(encoding="utf-8")
SCRIPT = """async()=>{
 %s
 const adapter=await navigator.gpu.requestAdapter();
 if(!adapter)throw Error("No WebGPU adapter");
 const device=await adapter.requestDevice();
 try{
   const size=[1280,720,1];
   const colors=[[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,255,255]];
   const corners=[[0,0,0],[1279,0,0],[0,719,0],[1279,719,0]];
   const surface=device.createTexture({format:"rgba8unorm",size,usage:3});
   const create=device.createCommandEncoder.bind(device);
   let quarter=true;
   device.createCommandEncoder=()=>{
     const enc=create();
     const copy=enc.copyTextureToTexture.bind(enc);
     enc.copyTextureToTexture=(src,dst,extent)=>copy(src,dst,
       quarter&&dst.texture===surface?[640,360,1]:extent);
     return enc;
   };
   const ctx={canvas:{width:1280,height:720},configure(){},getCurrentTexture:()=>surface};
   const presenter=pcCreatePresenter(device);
   presenter.configure(ctx,{format:"rgba8unorm",usage:19});
   async function draw(){
     const src=presenter.acquire(ctx,1);
     for(let i=0;i<corners.length;i++){
       device.queue.writeTexture({texture:src,origin:corners[i]},new Uint8Array(colors[i]),{},[1,1,1]);
     }
     presenter.release(1);
     const buffer=device.createBuffer({size:1024,usage:9});
     const enc=create();
     for(let i=0;i<corners.length;i++){
       enc.copyTextureToBuffer({texture:surface,origin:corners[i]},
         {buffer,offset:i*256,bytesPerRow:256},[1,1,1]);
     }
     device.queue.submit([enc.finish()]);
     await buffer.mapAsync(GPUMapMode.READ);
     const memory=new Uint8Array(buffer.getMappedRange());
     const result=corners.map((_,i)=>Array.from(memory.slice(i*256,i*256+4)));
     buffer.unmap();
     buffer.destroy();
     return result;
   }
   device.pushErrorScope("validation");
   const broken=await draw();
   quarter=false;
   const full=await draw();
   const error=await device.popErrorScope();
   return {broken,full,error:error?.message??null};
 }finally{device.destroy();}
}
""" % SOURCE

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(args=["--enable-unsafe-webgpu", "--use-angle=swiftshader"])
    try:
        page = browser.new_page()
        page.route("http://localhost/", lambda route: route.fulfill(body="<!doctype html>"))
        page.goto("http://localhost/")
        result = page.evaluate(SCRIPT)
    finally:
        browser.close()

assert result["error"] is None, result
assert result["broken"] == [[255, 0, 0, 255]] + [[0, 0, 0, 0]] * 3, result
assert result["full"] == [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]], result
print("PASS exact 1280x720 corner pixels; negative control detects the quarter-screen regression")
