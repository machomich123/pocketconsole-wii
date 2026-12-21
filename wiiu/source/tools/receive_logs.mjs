import {createServer} from 'node:http';
import {randomBytes,createDecipheriv,createCipheriv} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync,readdirSync,renameSync,existsSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
const dir=join(homedir(),'.pocketconsole','inbox');
mkdirSync(dir,{recursive:true,mode:0o700});
const secret=join(dir,'key');
if(!existsSync(secret))writeFileSync(secret,randomBytes(32),{mode:0o600,flag:'wx'});
const key=readFileSync(secret);
const origin='https://machomich123.github.io';
const server=createServer(async(req,res)=>{
 const end=(status,data)=>{res.writeHead(status,{'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store','Content-Type':'application/octet-stream'});res.end(data)};
 if(req.method!=='POST'||req.url!=='/upload'||req.headers.origin!==origin)return end(403);
 try{
  const chunks=[];let n=0;
  for await(const chunk of req){if((n+=chunk.length)>524288)return end(413);chunks.push(chunk)}
  const buf=Buffer.concat(chunks),iv=buf.subarray(0,12);
  const crypto=createDecipheriv('aes-256-gcm',key,iv);
  crypto.setAuthTag(buf.subarray(-16));
  const raw=gunzipSync(Buffer.concat([crypto.update(buf.subarray(12,-16)),crypto.final()]),{maxOutputLength:4*1024*1024});
  const report=JSON.parse(raw);
  if(report.schema!==1||!report.run?.started)return end(400);
  const id=iv.toString('hex'),file=join(dir,id+'.json');
  if(!existsSync(file)){
   if(readdirSync(dir).filter(x=>x.endsWith('.json')).length>=100)return end(507);
   writeFileSync(file+'.tmp',raw,{mode:0o600,flush:true});
   renameSync(file+'.tmp',file);
  }
  if(!readFileSync(file).equals(raw))return end(409);
  const nonce=randomBytes(12),reply=createCipheriv('aes-256-gcm',key,nonce);
  end(200,Buffer.concat([nonce,reply.update(iv),reply.final(),reply.getAuthTag()]));
 }catch{end(400)}
});
server.requestTimeout=15000;
server.listen(0,'127.0.0.1',()=>{
 function connect(){
  const ssh=spawn('ssh',['-T','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=25','-o','ServerAliveCountMax=3','-R','80:127.0.0.1:'+server.address().port,'nokey@localhost.run','--','--output','json'],{windowsHide:true});
  let ready=false;
  ssh.stdout.on('data',data=>{
   const host=data.toString().match(/\b[a-z0-9-]+\.app\.lhr\.life\b/i)?.[0];
   if(!host||ready)return;
   ready=true;
   const link=origin+'/pocketconsole-wii/wiiu/?profile=safe&v=91#upload='+host.split('.')[0]+'.'+key.toString('base64url');
   writeFileSync(join(dir,'link.txt'),link,{mode:0o600});
   console.log('Ready',host);
  });
  ssh.stderr.resume();
  ssh.once('exit',()=>setTimeout(connect,10000));
 }
 connect();
});
