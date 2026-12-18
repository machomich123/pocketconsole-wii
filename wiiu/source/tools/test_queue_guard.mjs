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
