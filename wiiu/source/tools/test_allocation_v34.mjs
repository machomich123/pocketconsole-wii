// Run with node --experimental-wasm-jspi on Node versions where JSPI is gated.
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = name => readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const source = read('pc-queue-guard.js');
const runtime = read('build/cemu_web-mobile.js');
assert.ok(runtime.includes(source.trim()));
assert.ok(runtime.includes('_wgpuDeviceCreateTexture.isAsync=true'));
const install = vm.runInNewContext(source+'\npcInstallQueueGuard',{performance,setTimeout,clearTimeout});
const device={lost:new Promise(()=>{}),queue:{submit(){}}};
const guard=install(device);
const shape={format:'rg11b10ufloat',dimension:'2d',usage:23,size:{width:32,height:32}};
// Import a function i32 -> i32, then export a Wasm function calling that import.
const mod=new WebAssembly.Module(Uint8Array.from([
  0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,
  2,7,1,1,109,1,102,0,0,3,2,1,0,7,5,1,1,103,0,1,
  10,8,1,6,0,32,0,16,0,11
]));
const f = ptr => guard.texture(shape,ptr)??ptr;
let call=f;
if (WebAssembly.Suspending) {
  const inst=new WebAssembly.Instance(mod,{m:{f:new WebAssembly.Suspending(f)}});
  call=WebAssembly.promising(inst.exports.g);
}
for(let ptr=1;ptr<=2656;ptr++)assert.equal(await call(ptr),ptr);
assert.equal(guard.stats().allocationYields,41);
assert.equal(guard.stats().peakBatch,64);
guard.acquire();
for(let ptr=1;ptr<=64;ptr++)assert.equal(f(ptr),ptr);
assert.ok(guard.stats().canvasSkips>0);
device.queue.submit([]);
assert.equal(await call(999),999);
assert.equal(guard.stats().allocationYields,42);
console.log('PASS 2656 handles, 41 breaks, canvas guard. JSPI:',!!WebAssembly.Suspending);
