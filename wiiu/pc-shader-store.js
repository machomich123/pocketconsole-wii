// Per-title OPFS records: 5 little-endian u32 fields, exact GLSL bytes, WGSL.
// A warm start reads only headers. Source comparison protects against hash
// collisions; a checksum catches torn payloads. Never persist GPU objects.
let pcShaderStore=null;
async function pcOpenShaderStore(device,title){
 if(!/^[0-9a-f]{16}$/i.test(title||""))return;
 const stats={state:"opening",entries:0,hits:0,misses:0,writes:0,bytes:0,errors:0,ioMs:0,maxIoMs:0};
 device.pcShaderStats=()=>({...stats,ioMs:Math.round(stats.ioMs)});
 let file;
 function close(state){
  pcShaderStore=null;
  try{file?.close()}catch{}
  file=null;stats.state=state;
 }
 function fail(){stats.errors++;close("fallback");}
 try{
  let dir=await navigator.storage.getDirectory();
  for(const sub of ["cemu","cache"])dir=await dir.getDirectoryHandle(sub,{create:true});
  const name="pc-wgsl1-e1d9e13433a73920-"+title.toLowerCase()+".bin";
  file=await (await dir.getFileHandle(name,{create:true})).createSyncAccessHandle();
  const limit=24*1024*1024,maxRecord=512*1024,index=new Map();
  const hash=(bytes,h)=>{for(let i=0;i<bytes.length;i++)h=Math.imul(h^bytes[i],16777619);return h>>>0};
  const header=new Uint32Array(5),head=new Uint8Array(header.buffer);
  let pos=0,size=file.getSize();
  while(pos+20<=size && pos<limit && index.size<4096){
   if(file.read(head,{at:pos})!==20)break;
   const [id,stage,a,b,sum]=header;
   if(!a||!b||a+b>maxRecord||pos+20+a+b>Math.min(size,limit))break;
   index.set(id,{stage,a,b,sum,at:pos+20});pos+=20+a+b;
  }
  if(pos!==size)file.truncate(pos);
  stats.bytes=pos;stats.entries=index.size;stats.state="ready";
  function elapsed(t){
   const ms=performance.now()-t;
   stats.ioMs+=ms;stats.maxIoMs=Math.max(stats.maxIoMs,Math.ceil(ms));
  }
  pcShaderStore={
   find(src,stage){
    const t=performance.now();
    try{
     const id=hash(src,2166136261^stage),entry=index.get(id);
     if(entry && entry.stage===stage && entry.a===src.length){
      const data=new Uint8Array(entry.a+entry.b);
      if(file.read(data,{at:entry.at})!==data.length||hash(data,id)!==entry.sum){file.truncate(0);fail();return null;}
      for(let i=0;i<src.length;i++)if(data[i]!==src[i]){stats.misses++;return null;}
      stats.hits++;return data.subarray(src.length);
     }
     stats.misses++;return null;
    }catch{fail();return null;}finally{elapsed(t);}
   },
   save(src,stage,out){
    if(!src.length||!out.length||src.length+out.length>maxRecord||index.size>=4096||pos+20+src.length+out.length>limit)return;
    const t=performance.now();
    try{
     const id=hash(src,2166136261^stage);
     if(index.has(id))return;
     const a=src.length,b=out.length,sum=hash(out,hash(src,id));
     const data=new Uint8Array(20+a+b);
     header.set([id,stage,a,b,sum]);data.set(head);data.set(src,20);data.set(out,20+a);
     if(file.write(data,{at:pos})!==data.length){fail();return;}
     index.set(id,{stage,a,b,sum,at:pos+20});
     pos+=data.length;stats.writes++;stats.bytes=pos;stats.entries=index.size;
    }catch{fail();}finally{elapsed(t);}
   }
  };
  device.lost?.then(()=>close("closed"),fail);
 }catch{fail();}
}

// Same ABI as the Emscripten import. Cache misses always use the upstream
// translator. Copy bytes before the next Naga call can reuse its result.
function pcTranslateShader(src,len,stage,isError){
 if(!pcShaderStore || len<=0 || len>524288)return pcTranslateUncached(src,len,stage,isError);
 const input=HEAPU8.subarray(src,src+len);
 const hit=pcShaderStore.find(input,stage);
 if(hit){
  const p=_malloc(hit.length+1);
  if(!p)return pcTranslateUncached(src,len,stage,isError);
  HEAPU8.set(hit,p);HEAPU8[p+hit.length]=0;HEAP32[isError>>2]=0;
  return p;
 }
 const result=pcTranslateUncached(src,len,stage,isError);
 if(result && !HEAP32[isError>>2] && pcShaderStore){
  const n=self.cemuNaga.shim_result_len();
  pcShaderStore.save(input,stage,HEAPU8.subarray(result,result+n));
 }
 return result;
}
