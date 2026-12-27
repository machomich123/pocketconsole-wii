import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=f=>readFileSync(new URL('../../'+f,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const runtime=read('build/cemu_web-mobile.js');
const load=(file,name)=>{
 const s=read(file);
 assert.ok(runtime.includes(s.trim()));
 return vm.runInNewContext(s+'\n'+name,{setInterval:()=>{}});
};
const track=load('pc-freeze-inspector.js','pcMakeFreezeTracker');
const install=load('pc-race-transfer.js','pcRaceTransfer');
const expr=read('app.js').match(/pcCaptureOps: (.*),/)[1];
for(const [hostname,q,expected] of [['127.0.0.1','captureops',true],['127.0.0.1','captureops=queueguard',true],['127.0.0.1','',false],['example.org','captureops',false]])
 assert.equal(vm.runInNewContext(expr,{location:{hostname},query:new URLSearchParams(q)}),expected);
for(const n of [256,4500,8193]){
 const chunks=[],tracker=track(new SharedArrayBuffer(256),(type,x)=>chunks.push(x));
 for(let i=0;i<n;i++)tracker.capture(['copy',i]);
 assert.equal(chunks.length,Math.floor(n/256));
 tracker.submitted();tracker.flushCapture();
 assert.equal(chunks.at(-1).final,true);
 assert.ok(chunks.every((x,i)=>x.part===i&&x.submit===1&&x.dropped===0));
 assert.deepEqual(chunks.flatMap(x=>x.ops.map(op=>op[1])),Array.from({length:n},(_,i)=>i));
 console.log('PASS capture',n,chunks.length);
}
const noop=()=>{};
for(const fail of [1,16,32,0]){
 let i=0,events=[],marks=[];
 const d={queue:{writeBuffer:noop,writeTexture(){if(++i===fail)throw Error('injected')}},
 createTexture:x=>x,createBuffer(){throw Error('unexpected native allocation')},createCommandEncoder(){return Object.fromEntries(['copyTextureToBuffer','copyBufferToTexture','beginRenderPass','beginComputePass','finish','clearBuffer','copyTextureToTexture','copyBufferToBuffer'].map(k=>[k,noop]))}};
 install(d,v=>events.push(v),v=>marks.push(v));
 const texture=d.createTexture({format:'rg32float',width:2048,height:2048,usage:23,depthOrArrayLayers:1,dimension:'2d',sampleCount:1,mipLevelCount:1,createView:noop});
 const buffer=d.createBuffer({label:'stagingTmp',usage:12,size:33554432});
 d.queue.writeBuffer(buffer,0,new Uint8Array(buffer.size));
 const run=()=>d.createCommandEncoder().copyBufferToTexture({buffer,bytesPerRow:16384},{texture},[2048,2048,1]);
 if(fail)assert.throws(run,/injected/);else run();
 assert.equal(marks.at(-1).part,fail||32);
 assert.equal(marks.at(-1).phase,fail?'stripe.begin':'stripe.returned');
 assert.equal(events.length,fail?0:1);
 console.log('PASS injected',fail,marks.at(-1).phase,marks.at(-1).part);
}
