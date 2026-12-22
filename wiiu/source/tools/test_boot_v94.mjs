import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../../pc-queue-guard.js",import.meta.url),"utf8");
const install=vm.runInNewContext(source+"\npcInstallQueueGuard",{Module:{pcLazyShader:true},pcPresenter:{stats:{presented:77}},performance,setTimeout,clearTimeout});
const queue={submit(){},onSubmittedWorkDone:async()=>{}};
const guard=install({queue,lost:new Promise(()=>{})});
for(let i=0;i<4;i++)queue.submit([]);
assert.ok(guard.drain());
await guard.drain();
assert.equal(guard.stats().bootWaits,1);
assert.equal(guard.skipDraw(false),false);
assert.equal(guard.stats().firstDrawFrame,77);
for(let i=0;i<7;i++)queue.submit([]);
assert.equal(guard.drain(),undefined);
queue.submit([]);
await guard.drain();
assert.equal(guard.stats().completed,12);
assert.equal(guard.stats().bootWaits,1);
console.log("PASS startup queue limit returns to eight on first draw");

const installLarge=vm.runInNewContext(source+"\npcInstallQueueGuard",{
 Module:{pcLargeAllocationPace:true},performance,setTimeout,clearTimeout
});
const guarded=installLarge({
 queue:{submit(){},onSubmittedWorkDone:async()=>{}},
 lost:new Promise(()=>{})
});
const large={format:"rgba8unorm",size:{width:2048,height:1024},dimension:"2d"};
assert.equal(await guarded.texture(large,17),17);
assert.equal(guarded.stats().largeLoadStarts,1);
assert.equal(guarded.stats().byteBreaks,1);
guarded.acquire();
assert.equal(guarded.texture(large,18),undefined);
assert.equal(guarded.stats().byteBreaks,1);
console.log("PASS large allocations reopen load pacing outside an acquired canvas frame");
