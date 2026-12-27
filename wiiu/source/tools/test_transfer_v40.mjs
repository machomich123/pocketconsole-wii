import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const src=read('pc-race-transfer.js');
assert.ok(read('build/cemu_web-mobile.js').includes(src.trim()));
const events=[], reports=[];
const enc={finish(){events.push('finish')},beginRenderPass(){},beginComputePass(){},copyTextureToTexture(){},copyBufferToBuffer(){},clearBuffer(){},
  copyTextureToBuffer(){events.push('read')},copyBufferToTexture(){events.push('copy')}};
const device={createCommandEncoder:()=>enc,createTexture:d=>({...d,createView(){}}),
  createBuffer:d=>{events.push('alloc');return d},
  queue:{writeBuffer(){events.push('write')},writeTexture(dst,data,layout,size){
    assert.equal(data.length,1048576);
    assert.equal(dst.origin[1],events.length*size[1]);
    assert.equal(data[0],events.length);
    assert.equal(data.at(-1),events.length);
    events.push('stripe');
  }}};
vm.runInNewContext(src+'\npcRaceTransfer',{Uint8Array})(device,v=>reports.push(v));
const e=device.createCommandEncoder();
const desc={width:2048,height:2048,dimension:'2d',depthOrArrayLayers:1,sampleCount:1,mipLevelCount:1,usage:23};
for(const [format,m] of [['rg32float',32],['r32float',16]]){
  const texture=device.createTexture({...desc,format});
  const size=m*1048576;
  const d={size,label:'stagingTmp',usage:12};
  const buffer=device.createBuffer(d);
  const data=new Uint8Array(size);
  for(let i=0;i<m;i++)data.fill(i,i*1048576,(i+1)*1048576);
  device.queue.writeBuffer(buffer,0,data,0,size);
  data.fill(255);
  e.copyBufferToTexture({buffer,bytesPerRow:size/2048},{texture},desc);
  assert.equal(events.length,m);
  events.length=0;
  const other=device.createBuffer(d);
  device.queue.writeBuffer(other,0,data);
  e.copyBufferToTexture({buffer:other,bytesPerRow:size/2048},{texture},desc);
  assert.deepEqual(events,['alloc','write','copy']);
  events.length=0;
}
const buffer=device.createBuffer({size:16777216,label:'stagingTmp',usage:12});
e.copyTextureToBuffer({texture:{...desc,format:'depth32float'}},{buffer,bytesPerRow:8192},desc);
e.finish();
assert.deepEqual(events,['alloc','read','finish']);
assert.equal(reports.at(-1).avoided,50331648);
console.log('PASS 48 MiB snapshot, row order, partial sequence and native fallback');
