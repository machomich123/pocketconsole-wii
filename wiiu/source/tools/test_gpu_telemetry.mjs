import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const source=fs.readFileSync(new URL("../../pc-gpu-telemetry.js",import.meta.url),"utf8");
let now=0,emit=[],lose,resolveFence;
const device={
 createBuffer(d){return {size:d.size};},
 createTexture(d){return {descriptor:d};},
 createRenderPipeline(){return {};},
 createRenderPipelineAsync(){return Promise.resolve({});},
 queue:{submit(){},onSubmittedWorkDone(){return new Promise(r=>resolveFence=r)}},
 lost:new Promise(r=>lose=r)
};
const context={Module:{print:s=>emit.push(JSON.parse(s.slice(12))),printErr:s=>emit.push(s)},performance:{now:()=>now},console};
vm.createContext(context);vm.runInContext(source,context);context.pcGpuTelemetry(device);
device.createBuffer({size:8388608});device.createTexture({size:{width:256,height:256,depthOrArrayLayers:1},format:"rgba8unorm",mipLevelCount:1});
device.createTexture({size:[64,64,1],format:"bc1-rgba-unorm",mipLevelCount:1});device.createRenderPipeline({});
now=1100;device.queue.submit([]);assert.equal(emit.length,1);
const m=emit[0].profile;assert.equal(m.buffersCreated,1);assert.equal(m.bufferBytesCreated,8388608);assert.equal(m.textureBytesEstimated,262144+2048);assert.equal(m.pipelinesCreated,1);assert.equal(m.submits,1);
now=2200;device.queue.submit([]);assert.equal(emit[1].profile.fencePending,true);assert.equal(emit[1].profile.fencePendingMs,1100);
now=2400;resolveFence();await Promise.resolve();await Promise.resolve();await Promise.resolve();
now=3300;device.queue.submit([]);assert.equal(emit[2].profile.lastFenceMs,1300);
lose({reason:"unknown",message:"synthetic GPU failure"});await Promise.resolve();await Promise.resolve();
assert.ok(emit.some(e=>typeof e==="string"&&e.includes("device lost: unknown synthetic GPU failure")));
console.log("PASS GPU allocation estimates, cumulative counters, pending fence, device-loss logging");
