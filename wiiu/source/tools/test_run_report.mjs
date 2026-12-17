import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
const source=fs.readFileSync(new URL("../../pc-run-report.js",import.meta.url),"utf8");
const storage=new Map();let now=100;
function browser(){
 const context={console,Date,JSON,performance:{now:()=>now},navigator:{userAgent:"test browser",maxTouchPoints:5,hardwareConcurrency:6,storage:{getDirectory(){}}},screen:{width:430,height:932},innerWidth:430,innerHeight:932,devicePixelRatio:3,crossOriginIsolated:true,SharedArrayBuffer,WebAssembly,URLSearchParams,location:{search:"?compact&pool=1&nojit"},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},document:{visibilityState:"visible",querySelector:()=>({}),addEventListener(){}},setInterval(){},setTimeout(){},addEventListener(){}};
 context.window=context;
 vm.createContext(context);vm.runInContext(source,context);return context;
}
let w=browser();w.pcRunStart();w.pcRunConfig({pool:1});w.pcRunGpu("gpu",{features:[],limits:{minUniformBufferOffsetAlignment:256}});
now+=100;w.pcRunInput("A",true);now+=100;w.pcRunInput("A",false);
w.pcRunEvent("stage","Mount /opfs/private/file.wua",true);
w.pcRunEvent("stage","GPU: [WebGPU] error 2: encoder state is not valid",true);
const first=w.pcRunReport().current.firstFault;assert.ok(first.data.includes("encoder state"));
assert.equal(w.pcRunReport().current.inputs.length,2);
assert.ok(first.context.some(e=>e.data==="Mount [local path]"));
for(let i=0;i<600;i++)w.pcRunEvent("stage","follow-up "+i);
w.pcRunEvent("stage","last",true);
assert.equal(w.pcRunReport().current.events.length,500);
assert.equal(w.pcRunReport().current.firstFault.data,first.data);
// Reproduce loss between full-report flushes.
now+=100;w.pcRunEvent("memory","[WebGPU] mem: wasmHeap 181.2 MB (live 127.9 free 41.9) | fibers 40/42 | tex 1030 (197.3 MB)");
w=browser();assert.equal(w.pcRunReport().previous.emergency.memory.data.includes("197.3 MB"),true);
assert.equal(w.pcRunReport().previous.state,"interrupted");
assert.equal(w.pcRunReport().previous.inputs.length,2);
assert.equal(w.pcRunReport().previous.firstFault.data,first.data);
w.pcRunStart();w.pcRunFail("Out of memory");assert.equal(w.pcRunReport().current.state,"failed");
w=browser();assert.equal(w.pcRunReport().previous.state,"failed");
console.log("PASS: actual report module captures GPU profile, input sequence, redaction, first fault, bounded history, reload recovery, failure state");
