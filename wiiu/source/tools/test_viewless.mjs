import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
const src=fs.readFileSync(new URL('../../pc-attachment-fix.js',import.meta.url),'utf8');
for(const support of [true,false]){
 let calls=0,bg,pass,scopes=0;
 const d={createTexture(x){return{dimension:x.dimension||'2d',mipLevelCount:x.mipLevelCount||1,depthOrArrayLayers:x.size?.[2]||1,format:x.format,usage:x.usage,createView(desc){calls++;return{real:true,desc}},destroy(){}}},createBindGroupLayout(){return{}},createBindGroup(x){bg=x;return{}},pushErrorScope(){scopes++},popErrorScope(){scopes--;return Promise.resolve(support?null:{message:'unsupported'})},createCommandEncoder(){return{beginRenderPass(x){pass=x;return{end(){}}},finish(){}}}};
 const c=vm.createContext({Module:{pcBindingFix:true,pcViewless:true}});vm.runInContext(src,c);c.pcInstallAttachmentFix(d);await new Promise(r=>setTimeout(r,0));assert.equal(scopes,0);
 const a=d.createTexture({size:[2,2,1],format:'rgba8unorm',usage:20}),b=d.createTexture({size:[2,2,2],dimension:'3d',format:'rg11b10ufloat',usage:4});const x=a.createView(),y=b.createView({dimension:'3d',arrayLayerCount:1});assert.equal(calls,support?0:2);
 const sw=a.createView({swizzle:'rrr1'}),mip=a.createView({baseMipLevel:1}),restricted=a.createView({usage:4});assert.equal(calls,support?3:5);
 d.createBindGroup({entries:[{binding:0,resource:x},{binding:1,resource:y},{binding:2,resource:sw}]});assert.equal(bg.entries[0].resource,support?a:x);assert.equal(bg.entries[1].resource,support?b:y);assert.equal(bg.entries[2].resource,sw);
 d.createCommandEncoder().beginRenderPass({colorAttachments:[{view:x,resolveTarget:x}]});assert.equal(pass.colorAttachments[0].view,support?a:x);assert.ok(pass.colorAttachments[0].resolveTarget.real);assert.equal(calls,support?4:5);
 assert.notEqual(sw,x);assert.ok(mip.real);assert.ok(restricted.real);
}
console.log('PASS virtual 2D/3D identity views skip native creation; materialize unsupported uses, preserve swizzle and subresources');
