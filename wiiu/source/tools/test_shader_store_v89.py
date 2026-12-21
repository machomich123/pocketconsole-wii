"""Use real OPFS workers and the bundled Naga import across cold/warm starts."""
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
runtime = (root/"build/cemu_web-mobile.js").read_text(encoding="utf8")
start = runtime.index("function wgr_naga_translate(")
translator = runtime[start:runtime.index("wgr_naga_translate.sig",start)]
script = (root/"pc-shader-store.js").read_text(encoding="utf8")+translator+r"""
const HEAPU8=new Uint8Array(2**20),HEAP32=new Int32Array(HEAPU8.buffer);
function _malloc(n){return 65536;}
onmessage=async({data:mode})=>{
 try{
  let finish;
  const d={lost:new Promise(r=>finish=r)};
  await pcOpenShaderStore(d,"000500001010ec00");
  const shader="#version 450\nvoid main(){gl_Position=vec4(0.0,0.0,0.0,1.0);}";
  const source=new TextEncoder().encode(shader);
  HEAPU8.set(source,100);
  const p=wgr_naga_translate(100,source.length,0,4);
  const text=new TextDecoder().decode(HEAPU8.subarray(p,HEAPU8.indexOf(0,p)));
  const result={stats:d.pcShaderStats(),text,translated:!!self.cemuNaga,rc:HEAP32[1]};
  if(mode==="cold"){
   if(pcShaderStore.find(source,1))throw Error("stage alias");
   const broken=new TextEncoder().encode("not valid GLSL!");
   HEAPU8.set(broken,100);wgr_naga_translate(100,broken.length,0,4);
   if(!HEAP32[1]||d.pcShaderStats().writes!==1)throw Error("invalid shader cached");
  }
  if(mode==="limit"){
   const payload=new Uint8Array(120*1024);
   for(let i=0;i<48;i++)pcShaderStore.save(Uint8Array.of(i,1),3,payload);
   const after=d.pcShaderStats();
   if(after.bytes>4*1024*1024||after.bytes<4000000||after.writes>=49)throw Error("disk cap");
   if(!pcShaderStore.find(source,0))throw Error("hit lost at cap");
   result.limit=after.bytes;
  }
  finish();await Promise.resolve();
  if(mode==="damage"){
   const dir=await (await (await navigator.storage.getDirectory()).getDirectoryHandle("cemu")).getDirectoryHandle("cache");
   for await(const [,f] of dir.entries()){
    const file=await f.createSyncAccessHandle();
    file.write(new Uint8Array([0]),{at:20});
    file.close();
   }
  }
  postMessage(result);
 }catch(e){postMessage({error:String(e),stack:e.stack})}
};
"""
with sync_playwright() as pw:
    browser=pw.chromium.launch()
    page=browser.new_page()
    def serve(route):
        if route.request.url.endswith("naga_shim.wasm"):
            return route.fulfill(path=root/"build/naga_shim.wasm",content_type="application/wasm")
        if route.request.url.endswith("worker.js"):
            return route.fulfill(body=script,content_type="application/javascript")
        route.fulfill(body="<!doctype html><title>OPFS</title>",content_type="text/html")
    page.route("**/*",serve)
    page.goto("http://127.0.0.1:37890/")
    def run(mode):
        result=page.evaluate("""mode=>new Promise((ok,bad)=>{
          const w=new Worker('/worker.js');
          w.onmessage=e=>{w.terminate();ok(e.data)};
          w.onerror=e=>bad(e.message);w.postMessage(mode);
        })""",mode)
        assert "error" not in result and not result["rc"] and "@vertex" in result["text"],result
        print(mode,result["stats"])
        return result
    cold=run("cold")
    warm=run("damage")
    broken=run("fallback")
    assert cold["stats"]["writes"]==1 and cold["translated"]
    assert warm["stats"]["hits"]==1 and not warm["translated"]
    assert broken["stats"]["errors"]==1 and broken["translated"]
    assert cold["text"]==warm["text"]==broken["text"]
    full=run("limit")
    assert full["limit"]<=4194304
    print("PASS cold, warm, stage isolation, invalid source and corrupt OPFS fallback")
    browser.close()
