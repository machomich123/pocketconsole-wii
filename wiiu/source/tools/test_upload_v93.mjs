import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../../pc-upload.js",import.meta.url),"utf8");
const {archive}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const repo="machomich123/pocketconsole-logs";
let mode,encoded,writes=0;
globalThis.fetch=async(url,opts)=>{
 assert.equal(opts.redirect,"error");
 assert.equal(opts.headers.Authorization,"Bearer test");
 const result=x=>Response.json(x);
 if(url==="https://api.github.com/repos/"+repo)return result({private:mode!=="public",full_name:repo});
 if(opts.method==="PUT"){
  writes++;
  encoded=JSON.parse(opts.body).content;
  return result({commit:{sha:"test"},content:{path:url.split("/contents/")[1],sha:"1".repeat(40)}});
 }
 return result({encoding:"base64",content:mode==="wrong"?"bad":encoded+"\n"});
};
const data={run:{started:"synthetic",label:"ø".repeat(80000)}};
mode="public";await assert.rejects(archive("test",data));assert.equal(writes,0);
mode="wrong";await assert.rejects(archive("test",data));
mode="ok";assert.equal((await archive("test",data)).length,8);
assert.deepEqual(JSON.parse(Buffer.from(encoded,"base64")),data);
console.log("PASS private repository, readback, Unicode");
