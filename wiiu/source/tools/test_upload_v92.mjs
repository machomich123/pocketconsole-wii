import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../../pc-upload.js",import.meta.url),"utf8");
const {setupUpload}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const secret=crypto.getRandomValues(new Uint8Array(32));
const key=await crypto.subtle.importKey("raw",secret,"AES-GCM",false,["encrypt"]);
globalThis.location={hash:"#upload=testhost."+Buffer.from(secret).toString("base64url"),pathname:"/",search:""};
globalThis.history={replaceState(){}};
const label={},button={};
globalThis.document={querySelector:()=>label};
let mode="invalid",calls=0;
globalThis.fetch=async(url,{body})=>{
 assert.ok(url.endsWith("/github"));
 calls++;
 if(mode==="invalid")return new Response("ok");
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await body.slice(0,12).arrayBuffer();
 const ack=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode(mode)},key,data);
 return new Response(new Blob([iv,ack]));
};
setupUpload(button,()=>({run:{started:"test",build:"90"}}));
for(mode of ["invalid","local","github-v1"]){
 const before=calls;
 await Promise.all([button.onclick(),button.onclick()]);
 assert.equal(calls,before+1);
 assert.equal(button.disabled,false);
 assert.equal(button.textContent.includes("GitHub"),mode==="github-v1");
}
console.log("PASS only authenticated GitHub receipts succeed");
