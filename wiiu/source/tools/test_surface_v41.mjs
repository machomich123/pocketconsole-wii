import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const src=readFileSync(new URL('../../pc-race-transfer.js',import.meta.url),'utf8');
const install=vm.runInNewContext(src+'\npcRaceTransfer');
const noop=()=>{};
let uploaded, rect, viewport;
const device={
  createTexture({format,size,usage}){
    return {width:size[0],height:size[1],format,usage,dimension:'2d',
      depthOrArrayLayers:1,sampleCount:1,mipLevelCount:1,createView:()=>({})};
  },
  createBuffer:noop,
  createCommandEncoder:()=>({
    copyTextureToBuffer:noop,copyBufferToTexture:noop,finish:noop,
    beginComputePass:noop,copyTextureToTexture:noop,copyBufferToBuffer:noop,clearBuffer:noop,
    beginRenderPass:()=>({setViewport(...v){viewport=v},setScissorRect(...v){rect=v}})
  }),
  queue:{writeBuffer:noop,writeTexture(dst,data){uploaded=new Uint32Array(data.buffer,data.byteOffset,data.byteLength/4)}}
};
const scale=process.argv.includes("--compact")?4:2;
const target=2048/scale;
install(device,noop,null,true,scale===4);
const texture=(format,usage=23,size=[2048,2048])=>device.createTexture({format,usage,size});
texture('bc1-rgba-unorm',7,[4092,4096]);
assert.equal(texture('rg32float').width,2048);
const depth=texture('depth32float');
assert.equal(depth.width,target);
assert.equal(texture('rgba16float').width,2048);
const image=texture('r32float',6);
const input=new Uint32Array(2048*2112+3);
for(let i=0;i<input.length;i++)input[i]=i;
device.queue.writeTexture({texture:image},new Uint8Array(input.buffer,4),{offset:8,bytesPerRow:8448},[2048,2048]);
assert.equal(uploaded.length,target*target);
for(let i=0;i<uploaded.length;i++)
  assert.equal(uploaded[i],3+(scale*Math.floor(i/target)+scale/2)*2112+scale*(i%target)+scale/2);
const pass=device.createCommandEncoder().beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView()}});
pass.setScissorRect(3,5,7,8);
pass.setViewport(3,5,7,8,0,1);
assert.deepEqual(rect,scale===4?[0,1,3,3]:[1,2,4,5]);
assert.deepEqual(viewport,[3/scale,5/scale,7/scale,8/scale,0,1]);
console.log("Direct upload and viewport/scissor checks passed");
