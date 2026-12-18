import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read = f => readFileSync(new URL('../../'+f,import.meta.url),'utf8');
const events=[];
const ctx={performance:{now:()=>1},setTimeout,clearTimeout,
  Module:{pcShaderTrace:true,print:s=>events.push(JSON.parse(s.slice(12)).profile.phase)}};
const install=vm.runInNewContext(read('pc-queue-guard.js')+'\npcInstallQueueGuard',ctx);
const telemetry=vm.runInNewContext(read('pc-gpu-telemetry.js')+'\npcGpuTelemetry',ctx);
let complete;
const device={queue:{submit(){},onSubmittedWorkDone:()=>new Promise(r=>complete=r)},
 lost:new Promise(()=>{}),createTexture(){events.push('native');return {}},
 createBuffer(){throw Error('injected')}};
const guard=install(device);
const d={size:[2048,2048],format:'rgba16float',usage:23};
for(let i=0;i<64;i++)await guard.texture({format:'rg11b10ufloat',dimension:'2d',usage:23,size:{width:16,height:16}},i);
device.queue.submit([]);
const wait=guard.beforeTexture(d);
assert.ok(wait);
device.queue.submit([]);
const second=guard.beforeTexture(d);
complete();
await wait;
complete();
await second;
assert.equal(guard.stats().completed,2);
guard.acquire();
assert.equal(guard.beforeTexture(d),undefined);
telemetry(device);
device.createTexture(d);
assert.deepEqual(events,['begin','native','returned']);
assert.throws(()=>device.createBuffer({size:33554432}),/injected/);
assert.equal(events.at(-1),'begin');
console.log('PASS preflight, overlapping fences, resource telemetry');
