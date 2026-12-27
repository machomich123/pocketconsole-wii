import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const source = read('pc-queue-guard.js');
const bundled = read('build/cemu_web-mobile.js');
assert.ok(bundled.includes(source.trim()));
assert.ok(bundled.includes('pcGrandPrixPacing:!!Module["pcGrandPrixPacing"]'));
assert.ok(bundled.includes('Module["pcGrandPrixPacing"]=!!msgData.pcGrandPrixPacing'));
const frameProbe = new Int32Array(new SharedArrayBuffer(60));
const install = vm.runInNewContext(source + '\npcInstallQueueGuard', {
  setTimeout, clearTimeout, performance, Module: {pcFrameProbe: frameProbe.buffer}
});
for (const limit of [2, 4, 8]) {
  for (const mode of ['ok', 'timeout', 'lost', 'reject', 'throw']) {
    frameProbe.fill(0);
    const loss = Promise.withResolvers(), fence = Promise.withResolvers();
    const queue = {submit() {}, onSubmittedWorkDone: () => fence.promise};
    const guard = install({queue, lost: loss.promise}, () => {}, limit, 30);
    if (mode === 'throw') queue.onSubmittedWorkDone = () => { throw Error(); };
    for (let i = 0; i < limit; i++) {
      assert.equal(guard.drain(), undefined);
      queue.submit([]);
    }
    guard.acquire();
    assert.equal(guard.drain(), undefined);
    queue.submit([]);
    const wait = guard.drain();
    assert.ok(wait);
    assert.equal(Atomics.load(frameProbe, 13), limit + 1);
    if (mode !== 'throw') assert.equal(wait, guard.drain());
    queue.submit([]);
    if (mode === 'lost') loss.resolve({reason: 'destroyed'});
    if (mode === 'reject') fence.reject(Error());
    if (mode === 'ok') fence.resolve();
    await wait;
    assert.equal(Atomics.load(frameProbe, 13), 0);
    assert.equal(Atomics.load(frameProbe, 14), mode === 'ok' ? limit + 1 : 0);
    assert.equal(guard.stats().disabled, mode !== 'ok');
    assert.equal(guard.stats().completed, mode === 'ok' ? limit + 1 : 0);
    assert.equal(guard.stats().timeouts, Number(mode === 'timeout'));
    assert.equal(guard.stats().skipped, 1);
    assert.equal(guard.drain(), undefined);
    if (mode === 'timeout') {
      fence.resolve();
      await fence.promise;
      assert.equal(guard.stats().disabled, false);
      assert.equal(guard.stats().completed, limit + 1);
      assert.equal(Atomics.load(frameProbe, 14), limit + 1);
    }
  }
}
console.log('15 queue guard cases passed');

{
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const installSteady = vm.runInNewContext(source + '\npcInstallQueueGuard', {
    setTimeout, clearTimeout, performance, Module: {pcGrandPrixPacing:true,pcSmoothGate:gate.buffer}
  });
  const fences = [];
  const queue = {submit() {}, onSubmittedWorkDone: () => {
    const fence=Promise.withResolvers();
    fences.push(fence);
    return fence.promise;
  }};
  const guard = installSteady({queue,lost:new Promise(() => {})}, () => {}, 8);
  for(let i=0;i<4;i++)queue.submit([]);
  assert.equal(guard.renderDrain(), undefined);
  assert.equal(guard.stats().backgroundFences,0);
  Atomics.store(gate,0,1);
  assert.equal(guard.renderDrain(), undefined);
  assert.equal(guard.stats().backgroundFences,0);
  for(let i=0;i<4;i++)queue.submit([]);
  const wait=guard.renderDrain();
  assert.ok(wait);
  assert.equal(guard.stats().steadyWaits,1);
  assert.equal(guard.stats().prefixWaits,1);
  assert.equal(fences.length,1);
  fences[0].resolve();
  await wait;
  assert.equal(guard.stats().completed,1);
  for(let i=0;i<9;i++)queue.submit([]);
  const hardWait=guard.renderDrain();
  assert.equal(fences.length,3);
  fences[2].resolve();
  await hardWait;
  assert.equal(guard.stats().completed,17);
  fences[1].resolve();
  await Promise.resolve();
  assert.equal(guard.stats().completed,17);
}

// Exercise the real Wasm bridge with no renderer yields, as in the V30 stall.
const runtime = read('build/cemu_web-mobile.js');
const bridge = runtime.slice(runtime.indexOf('function _emwgpuWaitAny('), runtime.indexOf('_emwgpuWaitAny.isAsync'));
const queue = {submit() {}, onSubmittedWorkDone: () => Promise.resolve()};
const guard = install({queue, lost: new Promise(() => {})}, () => {}, 8, 30);
const futures = {};
const waitAny = vm.runInNewContext(bridge + '\n_emwgpuWaitAny', {
  Asyncify: {handleAsync: fn => fn()}, WebGPU: {Internals: {futures}},
  pcQueueGuard: guard, pcFreezeTrack: null, readI53FromI64: n => n,
  growMemViews() {}, HEAP32: [0, 1], setTimeout
});
async function step(id, timed = false) {
  queue.submit([]);
  futures[id] = Promise.resolve(id);
  assert.equal(await waitAny(id, 1, timed ? 4 : 0), id);
  assert.ok(!(id in futures));
}
const shape = {format:'rg11b10ufloat', dimension:'2d', usage:23, size:{width:32,height:32}};
function burst(n) {
  for (let i = 0; i < n; i++) guard.texture(shape);
}
for (let i = 1; i <= 33; i++) {
  guard.texture({...shape, usage:4});
  await step(i);
}
assert.equal(guard.stats().pauses, 0);
assert.equal(guard.stats().candidates, 0);
burst(95);
await step(34);
assert.equal(guard.stats().pauses, 0);
burst(1);
await step(35, true);
assert.equal(guard.stats().pauses, 0);
guard.acquire();
futures[36] = Promise.resolve(36);
await waitAny(36, 1, 0);
assert.equal(guard.stats().pauses, 0);
await step(37);
assert.equal(guard.stats().waitDrains, 0);
assert.equal(guard.stats().completed, 36);
for (let i = 0; i < 27; i++) {
  burst(96);
  await step(38 + i);
}
burst(32);
await step(65);
assert.equal(guard.stats().candidates, 2720);
assert.equal(guard.stats().pauses, 28);
console.log('Simulated 2720 matching allocations', guard.stats());
queue.onSubmittedWorkDone = () => new Promise(() => {});
for (let i = 66; i < 74; i++) await step(i);
burst(96);
await step(74);
burst(96);
await step(75);
assert.equal(guard.stats().timeouts, 1);
assert.equal(guard.stats().taskYields, 1);
