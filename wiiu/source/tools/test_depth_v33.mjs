import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read = name => readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const ctx = vm.createContext({Module:{pcQueueGuard:true,pcLazyShader:true,pcShaderTrace:true},performance});
for(const file of ['pc-soft-swizzle.js','pc-freeze-inspector.js']){
  const source=read(file);
  assert.ok(read('build/cemu_web-mobile.js').includes(source.trim()));
  vm.runInContext(source,ctx);
}
let sync=0, asyncCount=0, bound, draws=0;
const device={
  createShaderModule:d=>d,
  createRenderPipeline(d){ sync++; return {d}; },
  async createRenderPipelineAsync(d){ asyncCount++;return {d}; },
  createCommandEncoder(){return {beginRenderPass(){return {
    setPipeline(p){bound=p;}, draw(){assert.ok(bound);draws++;}
  };}};}
};
ctx.pcInstallSwizzle(device);
const depth={layout:{},depthStencil:{format:'depth32float'},vertex:{module:{}},fragment:{targets:[],module:{}}};
const p=await device.createRenderPipelineAsync(depth);
assert.equal(sync+asyncCount,0);
const pass=device.createCommandEncoder().beginRenderPass();
pass.setPipeline(p);
assert.equal(sync,0);
pass.draw();pass.draw();
assert.equal(sync,1);
assert.equal(draws,2);
assert.equal(bound.d.fragment.module,depth.fragment.module);
assert.equal(bound.d.depthStencil,depth.depthStencil);
for(const override of [{layout:'auto'},{depthStencil:undefined},{fragment:{module:{},targets:[{format:'rgba8unorm'}]}}]){
  await device.createRenderPipelineAsync({...depth,...override});
}
ctx.Module.pcQueueGuard=false;
await device.createRenderPipelineAsync(depth);
assert.equal(asyncCount,4);
let now=0, report;
const t=ctx.pcMakeFreezeTracker(new SharedArrayBuffer(128),(_,s)=>report=s,()=>now,()=>{});
t.startFuture(3103,'renderPipeline',{targets:[]});
now=1451;t.heartbeat();
assert.equal(report.pendingCount,1);
now=1560;t.nativeDone(3103,'ok');t.finishFuture(3103);
assert.equal(report.pendingCount,0);
assert.equal(report.lastSlow.ms,1560);
assert.equal(report.lastSlow.id,3103);
assert.equal(report.lastSlow.status,'ok');
console.log('PASS deferred first draw, descriptor preservation, reuse, exclusions, late completion');
