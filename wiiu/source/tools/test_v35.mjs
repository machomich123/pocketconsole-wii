import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read = f => readFileSync(new URL('../../'+f,import.meta.url),'utf8');
const runtime=read('build/cemu_web-mobile.js');
const get=(f,name)=>{
  const src=read(f);
  assert.ok(runtime.includes(src.trim()));
  return vm.runInNewContext(src+'\n'+name,{setTimeout,clearTimeout,performance});
};
const make=get('pc-retirement-queue.js','pcCreateRetirementQueue');
for(const mode of ['timeout','reject','throw','success']){
  const fence=Promise.withResolvers();
  const q=make({onSubmittedWorkDone(){
    if(mode==='throw')throw Error('device lost');
    return fence.promise;
  }},{timeoutMs:15,maxBytes:8});
  let count=0;
  const a={};
  for(const t of [a,a,{},{}]) q.retire(t,4,()=>count++);
  if(mode!=='throw')assert.equal(count,1);
  if(mode==='reject')fence.reject(Error());
  if(mode==='success')fence.resolve();
  await q.flush();await q.flush();
  fence.resolve();await Promise.resolve();
  assert.equal(count,3);
  assert.equal(q.stats().failed,mode!=='success');
  assert.equal(q.stats().bytes,0);
  assert.equal(q.stats().timeouts,Number(mode==='timeout'));
}
const create=get('pc-presenter.js','pcCreatePresenter');
let current,source,copies=0;
const ctx={canvas:{width:40,height:20},configure(d){assert.ok(d.usage&2)},
 getCurrentTexture(){return current={valid:true}}};
const device={createTexture:d=>({...d.size}),createCommandEncoder:()=>({
 copyTextureToTexture(src,dst){source=src.texture;assert.equal(dst.texture,current)},
 finish(){return current}
}),queue:{submit([t]){assert.ok(t.valid);copies++}}};
const p=create(device);
p.configure(ctx,{format:'bgra8unorm',usage:16});
const stale=ctx.getCurrentTexture();
const tex=p.acquire(ctx,1);
await new Promise(r=>setTimeout(r,1));
stale.valid=false;
assert.throws(()=>device.queue.submit([stale]));
p.release(1);p.release(1);
assert.equal(copies,1);assert.equal(source,tex);
assert.equal(p.acquire(ctx,2),tex);
ctx.canvas.width++;
p.release(2);assert.equal(p.stats.stale,1);
assert.notEqual(p.acquire(ctx,3),tex);
p.close(ctx);p.release(3);
assert.equal(copies,1);
const surface = create(device);
surface.configure(ctx,{format:'bgra8unorm',usage:16});
ctx.getCurrentTexture=()=>current;
for(let i=0;i<5;i++){
  if(i!==1) current={valid:true};
  surface.acquire(ctx,i);
  surface.release(i);
}
assert.equal(surface.intervals().count,4);
assert.equal(surface.intervals().canvas.count,3);
assert.equal(surface.intervals().canvas.coalesced,1);
console.log('PASS V35 presentation, expiry, resize, repeated release, late and missing fences');

