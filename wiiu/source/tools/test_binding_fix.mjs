import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
const src=fs.readFileSync(new URL('../../pc-attachment-fix.js',import.meta.url),'utf8');
for(const supported of [true,false]){
 let binding,scopes=0;
 const d={createTexture(x){return{dimension:'2d',mipLevelCount:1,depthOrArrayLayers:1,format:x.format,usage:x.usage,createView(){return{}},destroy(){}}},createBindGroupLayout(){return{}},createBindGroup(x){binding=x;return{}},pushErrorScope(){scopes++},popErrorScope(){scopes--;return Promise.resolve(supported?null:{message:'unsupported'})},createCommandEncoder(){return{beginRenderPass(){return{end(){}}},finish(){}}}};
 const c=vm.createContext({Module:{pcBindingFix:true}});vm.runInContext(src,c);c.pcInstallAttachmentFix(d);await new Promise(r=>setTimeout(r,0));assert.equal(scopes,0);
 const t=d.createTexture({format:'rgba8unorm',usage:20});const v=t.createView(),sw=t.createView({swizzle:'rrr1'}),fmt=t.createView({format:'rgba8unorm-srgb'}),sub=t.createView({baseMipLevel:1}),limited=t.createView({usage:4});const depth=d.createTexture({format:'depth32float',usage:20}).createView();
 const entries=[v,sw,fmt,sub,limited,depth].map((resource,binding)=>({binding,resource}));d.createBindGroup({layout:{},entries});assert.equal(binding.entries[0].resource,supported?t:v);for(let i=1;i<entries.length;i++)assert.equal(binding.entries[i].resource,entries[i].resource);assert.equal(entries[0].resource,v);
}
console.log('PASS sampled view shorthand, no swizzle/subresource/depth/usage changes, fail closed');
