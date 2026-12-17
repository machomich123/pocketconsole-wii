// Bounded-memory local copy; the file never leaves this browser.
self.onmessage=async({data:{file}})=>{
 let root,dir,handle,offset=0;
 try{
  root=await navigator.storage.getDirectory();
  dir=await (await root.getDirectoryHandle('games',{create:true})).getDirectoryHandle('wua',{create:true});
  const fh=await dir.getFileHandle(file.name,{create:true});
  if(typeof fh.createSyncAccessHandle!=='function')throw new Error('Sync OPFS unsupported');
  handle=await fh.createSyncAccessHandle();handle.truncate(0);
  const step=2*1024*1024;
  while(offset<file.size){
   const bytes=new Uint8Array(await file.slice(offset,offset+step).arrayBuffer());
   let at=0;while(at<bytes.length){const n=handle.write(bytes.subarray(at),{at:offset+at});if(n<=0)throw Error('Short OPFS write');at+=n;}
   offset+=bytes.length;
   if(offset===file.size||offset%(16*1024*1024)===0)self.postMessage({offset});
  }
  handle.flush();if(handle.getSize()!==file.size)throw Error('Copy size mismatch');
  handle.close();handle=null;self.postMessage({done:true,offset});
 }catch(e){if(handle)try{handle.close()}catch{};if(dir)try{await dir.removeEntry(file.name)}catch{};self.postMessage({error:String(e?.message||e)});}
};
