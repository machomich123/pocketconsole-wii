import vm from 'node:vm';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=f=>readFileSync(new URL('../../'+f,import.meta.url),'utf8');
const runtime=read('build/cemu_web-mobile.js');
const guard=read('pc-queue-guard.js');
assert.ok(runtime.includes(guard.trim()));
const draws=runtime.match(/function _wgpuRenderPassEncoderDraw(?:Indexed)?\([^}]+}/g);
assert.equal(draws.length,2);
for (const mode of ['off','frames','timeout']) {
  let now=0, calls=0, submits=0;
  const phases=[],stats={presented:299};
  const pass={draw(){calls++},drawIndexed(){calls++}};
  const device={queue:{submit(){submits++}},lost:new Promise(()=>{})};
  const ctx=vm.createContext({Module:{pcDrawProbe:mode!=='off',print:s=>phases.push(JSON.parse(s.slice(12)).profile.phase)},
    performance:{now:()=>now},setTimeout,clearTimeout,pcPresenter:{stats},device,WebGPU:{getJsObject:()=>pass}});
  vm.runInContext(guard+'\nvar pcQueueGuard=pcInstallQueueGuard(device);'+draws.join('\n'),ctx);
  const shape={format:'rg11b10ufloat',dimension:'2d',usage:23,size:{width:32,height:32}};
  const batch=async n=>{for(let i=0;i<n;i++)await ctx.pcQueueGuard.texture(shape,i)};
  const draw=()=>{ctx._wgpuRenderPassEncoderDraw(1,3,1,0,0);ctx._wgpuRenderPassEncoderDrawIndexed(1,3,1,0,0,0)};
  await batch(512);draw();assert.equal(calls,2);
  stats.presented=3130;
  await batch(511);draw();assert.equal(calls,4);
  await batch(1);draw();device.queue.submit([]);
  assert.equal(submits,1);
  assert.equal(calls,mode==='off'?6:4);
  if(mode==='frames')stats.presented+=3;else now=8001;
  draw();await batch(512);draw();
  assert.equal(calls,mode==='off'?10:8);
  assert.deepEqual(phases,mode==='off'?[]:['active','skipping','resumed']);
}
console.log('PASS V38 draw imports, opt-in, submissions, recovery and one-shot');
