import fs from "node:fs";import vm from "node:vm";import assert from "node:assert/strict";
const src=fs.readFileSync(new URL("../../pc-run-report.js",import.meta.url),"utf8");
let copied="",time=100;const timers=[];const store=new Map(),elements=new Map();
const el=k=>{if(!elements.has(k))elements.set(k,{});return elements.get(k)};
const ctx={console,Date,JSON,performance:{now:()=>time},navigator:{userAgent:"test",maxTouchPoints:5,hardwareConcurrency:4,storage:{getDirectory(){}},clipboard:{writeText:async v=>{copied=v;}}},Atomics,Int32Array,screen:{width:440,height:956},innerWidth:440,innerHeight:705,devicePixelRatio:3,crossOriginIsolated:true,SharedArrayBuffer,WebAssembly,URLSearchParams,location:{search:"?compact&pool=1&nojit&mobilelimits"},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},document:{visibilityState:"visible",querySelector:el,addEventListener(){}},setInterval(f){timers.push(f)},setTimeout(){},addEventListener(){}};
ctx.window=ctx;vm.createContext(ctx);vm.runInContext(src,ctx);
ctx.pcRunStart();ctx.pcRunConfig({jit:false,asyncCompile:false,drawdoneSync:true});
ctx.pcRunEvent("stage","Shared memory allocated",true);ctx.pcRunEvent("stage","First game draw submitted",true);
ctx.pcRunEvent("memory","[WebGPU] mem: wasmHeap 155.3 MB (live 137.4 free 17) | fibers 40/42 | tex 557 (68.5 MB)");ctx.pcRunStats({heap:137,frames:1007,draws:3000,fps:62});
ctx.pcRunGpu("gpuActivity",{buffersCreated:10,submits:100});ctx.pcRunInput("A",true);time+=100;ctx.pcRunInput("A",false);
for(let i=0;i<600;i++)ctx.pcRunEvent("stage","Core: [WebGPU] ms/s: profiler spam "+i);
ctx.pcRunEvent("stage","GPU: [WebGPU] device lost: unknown",true);
await el("#pcCopyRun").onclick();const j=JSON.parse(copied);
assert.equal(j.current.build,"107");assert.equal(j.current.actualConfig.jit,false);
assert.equal(j.current.peaks.wasmHeapMB,155.3);assert.equal(j.current.peaks.textureMB,68.5);
assert.equal(j.current.inputs.length,2);assert.equal(j.current.gpuActivity.submits,100);
assert.ok(j.current.firstFault.data.includes("device lost"));assert.ok(j.current.startup.some(e=>e.data==="Shared memory allocated"));
assert.ok(!j.current.events.some(e=>String(e.data).includes("profiler spam")));
assert.ok(el("#pcReportStatus").textContent.includes("Report copied"));assert.ok(copied.length<5000);
console.log("PASS clipboard full report, peak memory, GPU activity, original config, first fault, startup retention, filtered repetitive profiling");

const compact=ctx.pcShortReport();assert.ok(compact.startsWith("PCLOG 1 "));assert.ok(compact.length<4000);assert.equal(JSON.parse(compact.slice(8)).v,"107");

ctx.location.search="?freezeinspect";ctx.pcRunStart();ctx.pcFreezeShared=new SharedArrayBuffer(64);const a=new Int32Array(ctx.pcFreezeShared);a[11]=1;a[4]=Date.now()|0;a[5]=42;a[6]=(Date.now()-9000)|0;
ctx.pcRunStats({frames:100,fps:60,draws:2000});time+=10000;ctx.pcRunStats({frames:100,fps:0,draws:2000});ctx.pcFreezeCore('[WebGPU] readback forced 1 wait 9000 ms/s');ctx.pcRunGpu('freezeWorker',{pending:[{id:42,kind:'mapAsync'}]});timers[0]();let packet=JSON.parse(ctx.pcShortReport().slice(8));assert.equal(packet.freeze.data.flagged,true);assert.equal(packet.freeze.data.worker.waitId,42);assert.equal(packet.worker.data.pending[0].kind,'mapAsync');assert.equal(el('#pcFreezeStatus').hidden,false);
time+=1000;ctx.pcRunStats({frames:120,fps:20,draws:2100});timers[0]();packet=JSON.parse(ctx.pcShortReport().slice(8));assert.equal(packet.freeze.data.flagged,false);assert.equal(packet.lastFreeze.data.flagged,true);assert.equal(el('#pcFreezeStatus').hidden,true);console.log('PASS freeze flag, shared marker, preserved last stall, recovery and short report');

ctx.pcRunStart();
for(let i=0;i<10;i++)ctx.pcRunGpu('gpuBurst',{texturesCreated:i,texturesDestroyed:1,textureBytesEstimated:2097155,textureBytesDestroyed:1048576,queueGuard:{presentation:{presented:i}}});
const recent=JSON.parse(ctx.pcShortReport().slice(8)).timeline;
assert.equal(recent.length,8);
assert.equal(recent[0][1],2);
assert.equal(recent[7][3],1);
assert.equal(recent[7][6],9);
console.log("PASS bounded V41 allocation timeline");

for(let i=0;i<15;i++)ctx.pcRunGpu("largeResource",{phase:"begin",bytes:4194304+i});
const resources=JSON.parse(ctx.pcShortReport().slice(8)).largeResources;
assert.equal(resources.length,12);
assert.equal(resources.at(-1).bytes,4194318);
ctx.pcRunGpu("drawProbe",{phase:"skipping",skipped:552});
assert.equal(JSON.parse(ctx.pcShortReport().slice(8)).drawProbe.data.skipped,552);

ctx.pcRunStart();
ctx.pcRunTiming("[Cemu] frames/s: 40  total frames: 5000  draws: 6000  guest MHz: 312.5");
ctx.pcRunTiming("[Cemu] guest thread busy ms/s: a=800 b=40");
ctx.pcRunTiming("[WebGPU] ms/s: beginSeq 4 draw 180 (pipelines 40, 5 new, 1 waited) shaders 20 (3 new) yield 35 uploads 1.4 MB draws 15");
ctx.pcRunConfig({jit:true});
ctx.pcRunTiming("[Cemu] jit budget: 100 5242880 8 2 3 15500 pages: 234");
ctx.pcRunTiming("[Cemu] jit funcs: 432 in 93 modules (5100 KB, 0 failed)  enters/s: 50  calls/s: 90");
ctx.pcRunGpu("gpuActivity",{intervals:{p95:25,p99:32,count:250,stalls:1,maxStallMs:260},lastFenceMs:4});
for(let i=0;i<4;i++){time+=1000;ctx.pcRunStats({frames:5000+40*i,fps:40});}
const diag=JSON.parse(ctx.pcShortReport().slice(8));
assert.equal(diag.jit.jumpKiB,1192);
assert.equal(diag.jit.cap,"bytes");
assert.equal(diag.jit.limits.hot,8);
assert.equal(diag.jit.compileMs,16);
assert.equal(diag.jit.modules,93);
assert.equal(diag.timing.approxMsPerFrame.cpuBusiest,20);
assert.equal(diag.timing.approxMsPerFrame.shader,.5);
assert.equal(diag.fenceMs,4);
assert.equal(diag.perf.stalls,1);
assert.equal(diag.submitIntervalsMs.p99,32);
assert.equal(JSON.parse(store.get("pc.wiiu.emergency.v1")).diagnostics.data.jit.cap,"bytes");
console.log("PASS V85 JIT, renderer, CPU, fence and persistent stall measurements");
const saved=store.get("pc.wiiu.run.v1");
ctx.pcRunEvent("memory","[WebGPU] mem: wasmHeap 119.9 MB (live 83.8 free 25.1) | tex 965 (127.2 MB)");
for(let i=0;i<15;i++){
 time+=1000;
 ctx.pcRunGpu("gpuActivity",{textureBytesEstimated:100457466,textureBytesDestroyed:0,pipelinesCreated:160+i,queueGuard:{submitted:13019,completed:13016}});
}
ctx.pcRunStop();
store.set("pc.wiiu.run.v1",saved);
const reload={...ctx};reload.window=reload;
vm.runInNewContext(src,reload);
const afterCrash=JSON.parse(reload.pcShortReport().slice(8));
assert.equal(afterCrash.peaks.wasmHeapMB,119.9);
assert.equal(afterCrash.peaks.textureMB,127.2);
assert.equal(afterCrash.peaks.textureMiB,96);
assert.equal(reload.pcRunReport().previous.history.recent.at(-1)[6],174);
assert.equal(afterCrash.loadTail.length,12);
assert.equal(afterCrash.loadTail.at(-1)[6],174);
assert.equal(afterCrash.loadTail.at(-1)[10],3);
console.log("PASS V86 crash recovery uses latest memory and bounded GPU history");

// V88: loading/menu samples must not inflate the post-JIT frame rate.
ctx.pcRunStart();
ctx.pcRunConfig({jit:true});
function tick(frames,fps,gate,funcs){
 time+=1000;
 ctx.pcRunStats({frames,fps});
 ctx.pcRunTiming(`[Cemu] frames/s: ${fps}  total frames: ${frames}  draws: 6000  guest MHz: 110.0`);
 ctx.pcRunTiming("[Cemu] jit gate: "+gate);
 ctx.pcRunTiming("[Cemu] jit budget: 12 786432 128 0 0 0 pages: "+(funcs?5:0));
 ctx.pcRunTiming(`[Cemu] jit funcs: ${funcs} in ${funcs?1:0} modules (0 KB, 0 failed)  enters/s: 0  calls/s: 0`);
 return JSON.parse(ctx.pcShortReport().slice(8));
}
tick(12253,60,"1 149 200 0",0);
const load=tick(12367,0,"1 236 200 0",0);
assert.equal(load.jit.gate.phase,"waiting");
assert.equal(load.jit.jumpPages,0);
assert.equal(load.timing.afterJit,undefined);
tick(12391,24,"1 241 200 1",0);
tick(12416,25,"1 247 200 2",0);
const activation=tick(12442,26,"2 251 200 3",0);
assert.equal(activation.jit.gate.frame,12442);
tick(12470,28,"2 261 200 3",3);
tick(12510,40,"2 269 200 3",5);
const active=tick(12540,30,"2 275 200 3",8);
assert.equal(active.jit.gate.activeMs,activation.jit.gate.activeMs);
assert.equal(active.timing.afterJit.avg,35);
assert.equal(active.timing.afterJit.seconds,2);
assert.equal(active.jit.gate.phase,"active");
assert.equal(JSON.parse(store.get("pc.wiiu.emergency.v1")).diagnostics.data.jit.gate.frame,12442);
console.log("PASS V88 gate history, activation, and post-JIT FPS exclude menu and loading");
for(let i=0;i<14;i++)ctx.pcRunGpu("transferStep",{phase:"snapshot.begin",bytes:33554432,part:0});
ctx.pcRunGpu("transferStep",{phase:"stripe.returned",bytes:33554432,part:1});
ctx.pcRunGpu("transferStep",{phase:"stripe.returned",bytes:33554432,part:2});
ctx.pcRunStop();
const tx=JSON.parse(ctx.pcShortReport().slice(8)).transferTail;
assert.equal(tx.length,12);
assert.deepEqual(tx.at(-1).slice(1),["stripe.returned",33554432,1]);
assert.deepEqual(JSON.parse(store.get("pc.wiiu.emergency.v1")).transferTail.data,tx);
console.log("PASS V107 transfer checkpoints bounded and persistent");

ctx.pcRunStart();
ctx.pcFrameProbe=new SharedArrayBuffer(8);
const probe=new Int32Array(ctx.pcFrameProbe);
probe[0]=64;
probe[1]=(Date.now()-120)|0;
for(let i=0;i<20;i++)timers[2]();
assert.equal(ctx.pcRunReport().current.emergency.frameGapProbe.data.windows[0].afterFrame,64);
assert.equal(ctx.pcRunReport().current.emergency.frameGapProbe.data.windows[0].samples.length,12);
probe[0]=128;
timers[2]();
ctx.pcRunStop();
const probeSaved=JSON.parse(store.get("pc.wiiu.emergency.v1")).frameGapProbe.data.windows;
assert.deepEqual(probeSaved.map(x=>x.afterFrame),[64,128]);
console.log("PASS V107 bounded sampled frame gaps survive the save");
