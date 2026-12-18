import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const source = read('pc-queue-guard.js');
assert.ok(read('build/cemu_web-mobile.js').includes(source.trim()));
const install = vm.runInNewContext(source + '\npcInstallQueueGuard', {setTimeout, clearTimeout});
for (const limit of [2, 4, 8]) {
  for (const mode of ['ok', 'timeout', 'lost', 'reject', 'throw']) {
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
    if (mode !== 'throw') assert.equal(wait, guard.drain());
    queue.submit([]);
    if (mode === 'lost') loss.resolve({reason: 'destroyed'});
    if (mode === 'reject') fence.reject(Error());
    if (mode === 'ok') fence.resolve();
    await wait;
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
    }
  }
}
console.log('15 queue guard cases passed');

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
for (let i = 1; i <= 33; i++) await step(i);
assert.equal(guard.stats().waitDrains, 4);
assert.equal(guard.stats().completed, 32);
assert.equal(guard.stats().maxAhead, 8);
for (let i = 34; i <= 40; i++) await step(i, true);
assert.equal(guard.stats().checkpoints, 33);
guard.acquire();
futures[41] = Promise.resolve(41);
await waitAny(41, 1, 0);
assert.equal(guard.stats().waitDrains, 4);
queue.onSubmittedWorkDone = () => new Promise(() => {});
await step(42);
await step(43);
assert.equal(guard.stats().timeouts, 1);
assert.equal(guard.stats().taskYields, 1);
assert.equal(guard.stats().completed, 32);
console.log('PASS untimed wait pacing, timed bypass, canvas protection, overdue fence');
