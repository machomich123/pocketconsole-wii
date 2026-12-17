import fs from "node:fs";import vm from "node:vm";import assert from "node:assert/strict";
const source=fs.readFileSync(new URL("../../pc-attachment-fix.js",import.meta.url),"utf8");
for(const support of [true,false]){
 let calls=[],logs=[],destroy=0,probed=false;
 const d={createTexture(desc){return{dimension:"2d",mipLevelCount:1,depthOrArrayLayers:1,format:desc.format,usage:desc.usage,createView(x){return{view:true,desc:x}},destroy(){destroy++}}},pushErrorScope(){},popErrorScope(){return Promise.resolve(support?null:{message:"unsupported"})},createCommandEncoder(){return{beginRenderPass(desc){calls.push(desc);return{end(){}}},finish(){}}}};
 const c=vm.createContext({Module:{print:s=>logs.push(s)}});
 vm.runInContext(source,c);c.pcInstallAttachmentFix(d);
 await new Promise(r=>setTimeout(r,0));
 const t=d.createTexture({format:"rgba8unorm",usage:16}),v=t.createView({dimension:"2d",baseMipLevel:0,mipLevelCount:1,format:t.format});
 const bad=t.createView({baseMipLevel:1}), sw=t.createView({swizzle:"rrr1"});
 const desc={colorAttachments:[{view:v},{view:bad},{view:sw}],depthStencilAttachment:{view:v}};
 d.createCommandEncoder().beginRenderPass(desc);
 const a=calls.at(-1);
 assert.equal(a.colorAttachments[0].view,support?t:v);
 assert.equal(a.colorAttachments[1].view,bad);assert.equal(a.colorAttachments[2].view,sw);assert.equal(a.depthStencilAttachment.view,v);
 assert.equal(desc.colorAttachments[0].view,v);assert.equal(destroy,1);
 assert.ok(logs.some(s=>s.includes(support?"supported":"fallback")));
}
console.log("PASS equivalent color attachments only, no descriptor mutation, unsupported browser fallback, scoped probe cleanup");
