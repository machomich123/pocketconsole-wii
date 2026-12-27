import {setupUpload} from "./pc-upload.js?v=119";
import "./pc-run-report.js?v=234";
import {progressFor} from "./pc-progress.js?v=119";
function shouldRecoverScheduler(query,previous){
 return query.get("profile")==="safe" && query.has("nofastyield") &&
  previous?.state==="interrupted" && previous.actualConfig?.fastYield===false;
}
const status=document.querySelector("#pcCompat");
const q=new URLSearchParams(location.search);
const recovered=window.pcRunReport?.().previous;
const recoveredScheduler=shouldRecoverScheduler(q,recovered);
if(recoveredScheduler){
 q.delete("nofastyield");
 history.replaceState(history.state,"","?"+q+location.hash);
}
const profile=q.get("profile");
if(profile==="smooth"||profile==="safe"||profile==="medium"){
 for(const f of ["racejit","ultralow","mobileprofile","prof","gpfast","nogpsteady","nofastyield","nojit","nocache","nogpu","colorprobe","captureops","gputrace","drawprobe","prof"])q.delete(f);
 const flags="mem1792 microcache racejit mipdrop texpool surface41 transfer stagedmem gentlemem gpucompat raceprofile mobilelimits softswizzle lowmem lazyshader pacedgpu leanshaders attachmentfix nodrawsync queueguard racecheck prof";
 for(const flag of flags.split(" ")) q.set(flag,"");
 q.set("pool","1");
 q.set("v","119");
 history.replaceState(history.state,"","?"+q+location.hash);
}
const mobile=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
const requested=Number(q.get("pool"));window.pcPoolSize=q.has("pool")&&[1,2,4,6,8,12,16].includes(requested)?requested:mobile?2:undefined;
const key="pc.wiiu.boottrace.v4";let previous=[];try{previous=JSON.parse(localStorage.getItem(key)||"[]")}catch{}
const trace=[];let activeAttempt=false;
const durl=new URLSearchParams(location.hash.slice(1)).get("diag");
let endpoint=null;
try{const u=new URL(durl);if(u.protocol==="https:"&&u.hostname.endsWith(".app.lhr.life")&&/^\/log\/[A-Za-z0-9_-]{32}$/.test(u.pathname)&&!u.search&&!u.hash)endpoint=u.href;}catch{}
const session=Array.from(crypto.getRandomValues(new Uint8Array(8)),v=>v.toString(16).padStart(2,"0")).join("");
let seq=0,queue=Promise.resolve(),lastAck=0;let coreBatch=[],coreTimer=0,coreSending=false;
const live=document.querySelector("#pcRemoteDiag");
if(endpoint)live.textContent="Remote diagnostic: connecting…";
function sanitize(s){return String(s).replace(/https?:\/\/[^\s]+/gi,"[url]").replace(/(?:\/opfs\/|\/game\/)[^\s]+/g,"[local path]").slice(0,500);}
function send(stage){
 if(!endpoint)return Promise.resolve();
 const item={session,seq:++seq,stage:sanitize(stage)};
 queue=queue.catch(()=>{}).then(async()=>{
  const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),5000);
  try{const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify(item),cache:"no-store",credentials:"omit",signal:ctrl.signal,keepalive:true});
   if(!r.ok)throw Error("HTTP "+r.status);lastAck=item.seq;live.textContent="Remote diagnostic: received #"+lastAck;
  }catch(e){live.textContent="Remote diagnostic offline; local log saved";}finally{clearTimeout(t);}
 });return queue;
}
function flushCore(){
 clearTimeout(coreTimer);coreTimer=0;
 if(coreSending||!coreBatch.length)return;
 coreSending=true;const chunk=coreBatch.splice(0,1);while(coreBatch.length&&chunk.join(" | ").length+coreBatch[0].length<440)chunk.push(coreBatch.shift());
 send("Core batch: "+chunk.join(" | ")).finally(()=>{coreSending=false;if(coreBatch.length)coreTimer=setTimeout(flushCore,100);});
}
function batchCore(line){if(!endpoint)return;coreBatch.push(sanitize(line).slice(0,150));if(coreBatch.length>60)coreBatch.shift();if(!coreTimer&&!coreSending)coreTimer=setTimeout(flushCore,500);}
let statAt=0,statSent=0,statInFlight=false;
const liveStats=document.querySelector("#pcGameLive");
const diagBody=document.querySelector("#pcDiagBody"),diagToggle=document.querySelector("#pcDiagToggle");
function showDetails(open){diagBody.hidden=!open;diagToggle.setAttribute("aria-expanded",String(open));diagToggle.textContent=open?"Hide details":"Details";}
diagToggle.onclick=()=>showDetails(diagBody.hidden);
let memSamples=[];
try{memSamples=JSON.parse(localStorage.getItem("pc.wiiu.memory.v17")||"[]").slice(-20);}catch{}
window.pcMemorySample=line=>{
 window.pcRunEvent?.("memory",line);
 const msg=sanitize(line);memSamples.push(new Date().toISOString().slice(11,23)+" "+msg);
 if(memSamples.length>30)memSamples.shift();
 try{localStorage.setItem("pc.wiiu.memory.v17",JSON.stringify(memSamples));}catch{}
 const el=document.querySelector("#pcMemoryLive");if(el)el.textContent=msg;
};
document.querySelector("#pcCopyMemory").onclick=async()=>{const out=document.querySelector("#pcTrace");out.hidden=false;out.textContent=memSamples.join("\n")||"No memory samples yet";try{await navigator.clipboard.writeText(out.textContent);}catch{}};

window.pcLiveStats=(stats)=>{
 window.pcRunStats?.(stats);
 statAt=performance.now();
 const msg="FPS "+stats.fps+" | frames "+stats.frames+" | draws "+stats.draws+" | guest "+stats.mhz.toFixed(1)+" MHz | heap "+stats.heap+" MB";
 document.querySelector("#pcMiniFps").textContent=stats.fps+" FPS";
 liveStats.textContent=msg+(stats.draws===0?" | no game draws yet":"");liveStats.dataset.stale="false";
 if(endpoint&&!statInFlight&&statAt-statSent>=5000){statInFlight=true;statSent=statAt;const item={session:session+"-live",seq:Math.floor(statAt),stage:"Live: "+msg};const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),5000);fetch(endpoint,{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify(item),cache:"no-store",credentials:"omit",signal:ctrl.signal}).catch(()=>{}).finally(()=>{clearTimeout(timer);statInFlight=false;});}
};
setInterval(()=>{if(statAt&&performance.now()-statAt>5000){liveStats.dataset.stale="true";liveStats.textContent=liveStats.textContent.replace(/ \| no stats for \d+ s$/,"")+" | no stats for "+Math.floor((performance.now()-statAt)/1000)+" s";}},1000);
let progress=0,started=false,failed=false,stageAt=performance.now(),gameName="game";
window.pcSetGameName=(name)=>{gameName=String(name||"game").slice(0,100);};
function updateProgress(message){
 if(/^Play pressed/.test(message)){started=true;failed=false;progress=0;document.querySelector("#pcBootProgress").hidden=false;}
 if(!started)return;
 const v=progressFor(message,window.pcMem1792?2016:window.pcCompactMemory?2048:2368);
 const error=/^(Launch failed|Runtime abort|Memory allocation failed|Startup failed|Rejected:|Error:|Demo failed)/i.test(message);
 if(v!==null&&v>=progress){if(v>progress||/^Play pressed/.test(message)){stageAt=performance.now();document.querySelector("#pcProgressAge").textContent="";}progress=v;document.querySelector("#pcProgressDetail").textContent=sanitize(message);}
 if(error){showDetails(true);failed=true;document.querySelector("#pcProgressDetail").textContent=sanitize(message);}
 const box=document.querySelector("#pcBootProgress");box.dataset.failed=String(failed);
 document.querySelector("#pcProgressTitle").textContent=failed?(progress===100?"Game stopped":"Startup failed"):progress===100?"Game drawing (visibility unverified)":"Starting "+gameName+" (estimated)";
 document.querySelector("#pcPercent").textContent=progress+"%";document.querySelector("#pcProgressBar").value=progress;
}
setInterval(()=>{if(!started||failed||progress===100)return;const secs=Math.floor((performance.now()-stageAt)/1000);document.querySelector("#pcProgressAge").textContent=secs>=10?"No new startup milestone for "+secs+" s":"";},1000);
window.pcRecord=(message)=>{
 if(/^Play pressed$/.test(message)){document.body.classList.add("pc-playing");window.pcRunStart?.();resetUpload();}
 if(/^(Launch failed|Runtime abort|Memory allocation failed|Startup failed|Rejected:|Error:|Demo failed)/i.test(message))window.pcRunFail?.(message);
 else if(!/^Core:.*(?:frames\/s|fiber|jit funcs|frame pace)/i.test(message))window.pcRunEvent?.("stage",message,/^(Before memory|Memory grown|First game|Calling game|Shared memory)/.test(message));

 if(/^(Import requested|Play pressed|Initializing Cemu runtime)/.test(message))activeAttempt=true;
 trace.push(new Date().toISOString().slice(11,23)+" "+sanitize(message));if(trace.length>100)trace.shift();
 if(activeAttempt)try{localStorage.setItem(key,JSON.stringify(trace))}catch{}
 updateProgress(message);
 document.querySelector("#pcLastStage").textContent=message;
 if(/^Before memory grow|^Memory grown to|^Preparing .*workers|^Core:.*(?:frames\/s|fiber|jit funcs)/i.test(message))return Promise.resolve();
 if(/^Core:/.test(message)){batchCore(message);return Promise.resolve();}
 return send(message);
};
const gpuKey="pc.wiiu.gpuerrors.v14";let gpuLines=[],previousGpu=[];
try{previousGpu=JSON.parse(localStorage.getItem(gpuKey)||"[]");}catch{}
window.pcGpuLog=(line)=>{if(gpuLines.includes(line))return;if(gpuLines.length<24)gpuLines.push(String(line).slice(0,480));try{localStorage.setItem(gpuKey,JSON.stringify(gpuLines));}catch{};window.pcRecord("GPU: "+line);};
document.querySelector("#pcGpuDiag").onclick=async()=>{const out=document.querySelector("#pcTrace");out.hidden=false;out.textContent="Current GPU log:\n"+(gpuLines.join("\n")||"No graphics errors recorded")+"\n\nPrevious GPU log:\n"+previousGpu.join("\n");try{await navigator.clipboard.writeText(out.textContent);}catch{}};
// Export the complete local diagnostic payload as a file, not a huge text field.
function makeLogFile(){
 const report=window.pcRunReport?.()||null;
 const combined=JSON.stringify({format:"PocketConsole all logs",schema:1,report,
  memory:memSamples.slice(),gpu:{current:gpuLines.slice(),previous:previousGpu.slice()},
  boot:{current:trace.slice(),previous:previous.slice()}},null,2);
 const stamp=new Date().toISOString().replace(/[:.]/g,"-");
 return new File([combined],"PocketConsole-"+stamp+".txt",{type:"text/plain;charset=utf-8"});
}
function saveLogFile(file){
 const url=URL.createObjectURL(file),a=document.createElement("a");a.href=url;a.download=file.name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
 document.querySelector("#pcReportStatus").textContent="Log file saved or download opened. Attach it in ChatGPT.";
}
document.querySelector("#pcSaveLogs").onclick=()=>saveLogFile(makeLogFile());
const resetUpload=setupUpload(document.querySelector("#pcCopyAll"),()=>{
 const {current,previous:prior}=window.pcRunReport();
 const tiny=null;
 return {schema:1,run:current||prior,tiny,memory:current?memSamples.slice():[],
  gpu:current?gpuLines.slice():previousGpu.slice(),boot:current?trace.slice():previous.slice()};
});
document.querySelector("#pcShareLogs").onclick=async()=>{
 const file=makeLogFile(),data={files:[file]};
 try{if(navigator.canShare?.(data)&&navigator.share){await navigator.share(data);return;}}catch(error){if(error?.name==="AbortError")return;}
 saveLogFile(file);
};
document.querySelector("#pcCopyAllText").onclick=async()=>{
 const file=makeLogFile();try{await navigator.clipboard.writeText(await file.text());document.querySelector("#pcReportStatus").textContent="Full text copied.";}catch{saveLogFile(file);}
};
window.pcWorkerDiag=endpoint?{endpoint,session}:null;
window.pcCheckpoint=async(message)=>{const p=window.pcRecord(message);if(endpoint)await p;};
const diag=document.querySelector("#pcDiag");diag.addEventListener("click",()=>{const out=document.querySelector("#pcTrace");out.hidden=!out.hidden;out.textContent="Previous attempt:\n"+(previous.join("\n")||"None")+"\n\nCurrent attempt:\n"+trace.join("\n");});
document.querySelector("#pcCopyDiag").addEventListener("click",async()=>{const out=document.querySelector("#pcTrace");out.hidden=false;out.textContent="Previous attempt:\n"+previous.join("\n")+"\n\nCurrent attempt:\n"+trace.join("\n");try{await navigator.clipboard.writeText(out.textContent);}catch{const sel=getSelection(),r=document.createRange();r.selectNodeContents(out);sel.removeAllRanges();sel.addRange(r);}});
window.pcMem1792=q.has("mem1792");
window.pcCompactMemory=q.has("compact")||window.pcMem1792;
window.pcStagedMemory=q.has("stagedmem");
window.pcFixedMemory=q.has("fixedmem")||window.pcStagedMemory||window.pcCompactMemory;
window.pcRecord("Page opened; initial workers: "+(window.pcPoolSize||"desktop default"));
if(endpoint&&previous.length){
 const tail=previous.slice(-5).join(" | ").slice(-430);
 void send("Recovered previous local trace: "+tail);
}

const show=(message,bad=false)=>{status.textContent=message;status.classList.toggle('bad',bad);status.hidden=false};
window.addEventListener("error",e=>{
 const message=sanitize(e.error?.message||e.message||"resource load failed");
 const stack=sanitize(e.error?.stack||"");
 window.pcRecord("Error: "+message);
 if(stack)window.pcRunEvent?.("stack",stack,true);
 show("Error: "+message,true);
});
window.addEventListener('unhandledrejection',e=>{window.pcRunGpu?.('runtimeFault',{kind:'rejection',message:e.reason?.message||e.reason,stack:e.reason?.stack});window.pcRecord('Rejected: '+String(e.reason?.message||e.reason));show('Error: '+String(e.reason?.message||e.reason),true);});
async function boot(){
 if(!crossOriginIsolated){
  show('Preparing shared memory...');
  if(!navigator.serviceWorker)throw Error('Open this page in a normal HTTPS browser tab');
  await navigator.serviceWorker.register('../coi-sw.js',{scope:'../'});
  await navigator.serviceWorker.ready;
  if(!navigator.serviceWorker.controller)await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Reload the page to activate shared memory')),12000);const done=()=>{clearTimeout(timer);resolve()};navigator.serviceWorker.addEventListener('controllerchange',done,{once:true});if(navigator.serviceWorker.controller)done()});
  if(sessionStorage.getItem('pc-wiiu-coi')==='1')throw Error('Shared memory not available in this browser');
  sessionStorage.setItem('pc-wiiu-coi','1');location.reload();return;
 }
 sessionStorage.removeItem('pc-wiiu-coi');
 const missing=[];if(typeof SharedArrayBuffer!=='function')missing.push('SharedArrayBuffer');if(!navigator.gpu)missing.push('WebGPU');if(typeof WebAssembly.Suspending!=='function'||typeof WebAssembly.promising!=='function')missing.push('WebAssembly JSPI');
 if(!navigator.storage?.getDirectory)missing.push('OPFS');
 show(missing.length?'Missing: '+missing.join(', '):'Browser APIs ready · experimental Wii U core ('+(window.pcMem1792?'1.61':window.pcCompactMemory?'2.00':'2.31')+' GiB shared memory)',missing.length>0);
 if(missing.length){document.querySelector('#pcChoose').disabled=true;document.querySelector('#pcPlay').disabled=true;document.querySelector('#pcDemo').disabled=true;return}
 await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='./build/cemu_web-mobile.js?v=234';s.onload=resolve;s.onerror=()=>reject(Error('Could not load Cemu runtime'));document.head.appendChild(s)});
 await import('./app.js?pc=234');
 // V78: block iOS Safari/Edge long-press copy menu and pinch/double-tap zoom on gamepad controls
 const pad=document.querySelector('#pcPad');
 if(pad){
  for(const ev of ['contextmenu','selectstart','gesturestart','gesturechange','dblclick'])pad.addEventListener(ev,e=>e.preventDefault(),{passive:false});
 }
 if(recoveredScheduler)window.pcRecord("Recovered: restored normal Cemu scheduling after interrupted test");
 window.pcRecord('Game library loaded');
}
boot().catch(e=>{window.pcRecord('Startup failed: '+e.message);show('Startup failed: '+e.message,true);});
