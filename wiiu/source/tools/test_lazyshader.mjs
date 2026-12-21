import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const src=fs.readFileSync(new URL("../../pc-soft-swizzle.js",import.meta.url),"utf8");
let created=0,drawn=0,active,logs=[];
const pass={setPipeline(p){assert.ok(p.native);active=p},setBindGroup(){},draw(){assert.ok(active?.native);drawn++}};
const device={
 createTexture(){return{createView(d){return {d}},destroy(){}}},
 createBindGroup(d){return{d}},
 createShaderModule(d){return{d}},
 createRenderPipeline(d){created++;return{native:true,d}},
 createRenderPipelineAsync(d){return Promise.resolve(this.createRenderPipeline(d))},
 createCommandEncoder(){return{beginRenderPass(){return pass}}}
};
const pauses=[];
device.queue={onSubmittedWorkDone:async()=>{}};
const ctx=vm.createContext({pcPresenter:{stats:{presented:4958}},performance:{now:()=>5},
 setTimeout:(f,ms)=>{if(ms!==300){pauses.push(ms);f();}},clearTimeout(){},
 Module:{pcLazyShader:true,pcPacedGpu:true,pcLoadPace:true,print:s=>logs.push(s)},console});
vm.runInContext(src,ctx);ctx.pcInstallSwizzle(device);
const shader=device.createShaderModule({code:"@group(1) @binding(2) var tex: texture_2d<f32>; fn f(){let p=textureSample(tex,s,vec2<f32>(0.0));}"});
const pipeline=await device.createRenderPipelineAsync({layout:{},vertex:{module:shader}});
assert.equal(created,0);
const tex=device.createTexture({});
const a=device.createBindGroup({entries:[{binding:2,resource:tex.createView({swizzle:"rrr1"})}]}),
 b=device.createBindGroup({entries:[{binding:2,resource:tex.createView({swizzle:"rgba"})}]});
const enc=device.createCommandEncoder().beginRenderPass();
enc.setPipeline(pipeline);enc.setBindGroup(1,a);enc.draw();assert.equal(created,1);
assert.ok(active.d.vertex.module.d.code.includes("pc_swz_f32_rrr1"));
enc.draw();assert.equal(created,1);
enc.setBindGroup(1,b);enc.draw();assert.equal(created,2);
assert.equal(active.d.vertex.module,shader);
enc.setBindGroup(1,a);enc.draw();assert.equal(created,2);
assert.equal(drawn,4);
assert.ok(logs.some(s=>s.includes("compile begin 1")));
assert.ok(logs.some(s=>s.includes("compile end 1")));
console.log("PASS deferred pipeline builds only actual swizzle variant, identity fallback, cached reuse");
assert.equal(device.pcPipelineCost().count,2);

await device.createRenderPipelineAsync({layout:{},vertex:{module:shader}});
assert.deepEqual(pauses,[48]);
assert.equal(device.pcPipelineCost().loadPauses,1);
console.log("PASS V86 long-frame pipeline pressure keeps 48 ms breather");
