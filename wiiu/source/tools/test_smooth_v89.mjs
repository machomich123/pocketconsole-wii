import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const swizzle=fs.readFileSync(new URL("../../pc-soft-swizzle.js",import.meta.url),"utf8");
let clock=1;
const pauses=[];
const ctx=vm.createContext({
 Module:{pcSmoothGate:new SharedArrayBuffer(4),pcSmooth:true,pcLazyShader:true,pcPacedGpu:true},
 performance:{now:()=>clock},pcPresenter:{stats:{presented:1}},
 setTimeout(fn,ms){if(ms!==300&&ms!==40){pauses.push(ms);fn()}},clearTimeout(){},
});
vm.runInContext(swizzle,ctx);
const makeFixture=()=>vm.runInContext(`(()=>{
 let count=0;
 const pass={setPipeline(p){this.bound=p},setBindGroup(){},draw(){}};
 const device={
  queue:{onSubmittedWorkDone:async()=>{}},createShaderModule(d){return {d}},
  createRenderPipeline(d){return {id:++count,d}},createRenderPipelineAsync(){throw Error("expected lazy pipeline")},
  createCommandEncoder(){return {beginRenderPass(){return pass}}}
 };
 pcInstallSwizzle(device);
 const shader=device.createShaderModule({code:"@group(0) @binding(0) var tex: texture_2d<f32>;"});
 const layout={};
 const enc=device.createCommandEncoder().beginRenderPass();
 return {device,async draw(mask,newLayout=false){
   const p=await device.createRenderPipelineAsync({layout:newLayout?{}:layout,vertex:{module:shader},multisample:{mask}});
   enc.setPipeline(p);enc.draw();return pass.bound.id;
 }};
})()`,ctx);
const loading=makeFixture();
for(let i=1;i<=5;i++){
 clock+=180;ctx.pcPresenter.stats.presented+=5;
 assert.equal(await loading.draw(7),i);
}
assert.deepEqual(pauses,[8]);
assert.equal(loading.device.pcPipelineCost().pipelineHits,undefined);
assert.equal(loading.device.pcPipelineCost().isolated,undefined);
pauses.length=0;
const fixture=makeFixture();
fixture.device.pcCheckSmooth();
assert.equal(fixture.device.pcShaderStats().state,"waiting");
Atomics.store(new Int32Array(ctx.Module.pcSmoothGate),0,1);
fixture.device.pcCheckSmooth();
assert.equal(fixture.device.pcShaderStats().state,"off");
assert.equal(await fixture.draw(1),1);
assert.equal(await fixture.draw(1),1);
assert.equal(fixture.device.pcPipelineCost().pipelineHits,1);
assert.equal(await fixture.draw(2),2);
assert.equal(await fixture.draw(2,true),3);
assert.equal(await fixture.draw(3),4);
await fixture.draw(4);
assert.deepEqual(pauses,[8]);
for(let i=5;i<12;i++){
 clock+=180;ctx.pcPresenter.stats.presented+=5;await fixture.draw(i);
}
assert.deepEqual(pauses,[8]);
assert.ok(fixture.device.pcPipelineCost().isolated>=6);
console.log("PASS identical pipeline reuse, layout and mask separation, bounded bursts, isolated draws");

pauses.length=0;
ctx.Module.pcGrandPrixPacing=true;
ctx.pcQueueGuard={loading:()=>true};
const grandPrixLoad=makeFixture();
for(let i=1;i<=3;i++)await grandPrixLoad.draw(i);
assert.equal(grandPrixLoad.device.pcPipelineCost().loadPauses,1);
assert.deepEqual(pauses,[80]);
ctx.Module.pcGrandPrixPacing=false;

// Long-interval history is bounded and reports deltas since the preceding submit.
const createPresenter=vm.runInContext(fs.readFileSync(new URL("../../pc-presenter.js",import.meta.url),"utf8")+"\npcCreatePresenter",ctx);
const cost={count:0,paceMs:0};
const device={queue:{submit(){}},pcPipelineCounters:cost,pcPipelineCost:()=>({...cost}),
 createTexture(){return {width:1280,height:720}},createCommandEncoder(){return {copyTextureToTexture(){},finish(){}}}};
const canvas={canvas:{width:1280,height:720},configure(){},getCurrentTexture(){return {}}};
const presenter=createPresenter(device);
presenter.configure(canvas,{});
function present(){presenter.acquire(canvas,1);presenter.release(1)}
present();
for(let i=0;i<15;i++){clock+=125;cost.count+=3;cost.paceMs+=48;present()}
const summary=presenter.intervals();
assert.equal(summary.slow.length,12);
assert.deepEqual([...summary.slow.at(-1)],[16,125,3,48,0,0,0,null,null,null]);
assert.equal(summary.stalls,0);
console.log("PASS slow frame history synchronized with pipeline counts and pacing");

const capped=createPresenter(device,{maxFps:30});
capped.configure(canvas,{});
for(let i=0;i<12;i++){
 clock+=17;
 capped.acquire(canvas,i);
 capped.release(i);
}
assert.equal(capped.stats.presented,12);
assert.equal(capped.stats.displayed,6);
assert.equal(capped.stats.displaySkipped,6);
assert.equal(capped.intervals().count,11);
console.log("PASS 30 FPS presentation skips canvas copies while counting all renderer frames");

const rhythm=createPresenter(device);
rhythm.configure(canvas,{});
for(let frame=1;frame<=260;frame++){
 const long=frame%64===4 && frame>4;
 clock+=long?170:17;
 if(frame===68)rhythm.addWait(20,0);
 if(frame===132)cost.count++;
 rhythm.acquire(canvas,frame);
 rhythm.release(frame);
}
const phases=rhythm.intervals().period64;
assert.equal(phases.phaseSamples,2);
assert.equal(phases.peakPhase,4);
assert.equal(phases.peakCount,2);
console.log("PASS sustained 64-frame pattern excludes GPU waiting and new pipelines");

const probe=new SharedArrayBuffer(52);
const timing=new Int32Array(probe);
const solo=createPresenter(device,{probe});
solo.configure(canvas,{});
for(let frame=1;frame<=600;frame++){
 if(frame===10)Atomics.store(timing,12,1);
 clock+=(frame%64===25)?170:17;
 solo.acquire(canvas,frame);
 solo.release(frame);
}
const window=solo.intervals().raceCheck;
assert.equal(window.firstFrame,10);
assert.equal(window.frames,512);
assert.equal(window.longGaps,8);
assert.equal(window.p95Ms,17);
assert.equal(window.p99Ms,170);
assert.equal(window.phaseCounts[25],8);
assert.equal(window.done,true);
console.log("PASS race marker isolates exactly 512 intervals and preserves the 64-frame phase");


let animationCallback;
ctx.requestAnimationFrame=fn=>{animationCallback=fn;return 1};
ctx.cancelAnimationFrame=()=>{animationCallback=null};
const sameTarget={};
const pacedCanvas={...canvas,getCurrentTexture:()=>sameTarget};
const pacedPresenter=createPresenter(device,{paceCanvas:true});
pacedPresenter.configure(pacedCanvas,{});
pacedPresenter.acquire(pacedCanvas,1);
pacedPresenter.release(1);
assert.equal(pacedPresenter.browserTurn(),undefined);
clock+=17;
pacedPresenter.acquire(pacedCanvas,2);
pacedPresenter.release(2);
const turn=pacedPresenter.browserTurn();
await turn;
assert.equal(pacedPresenter.intervals().canvas.browserTurns,1);
assert.equal(pacedPresenter.intervals().canvas.browserTimeouts,1);
assert.equal(pacedPresenter.browserTurn(),undefined);
assert.equal(animationCallback,null);
console.log("PASS repeated swap texture requests one bounded browser turn");
