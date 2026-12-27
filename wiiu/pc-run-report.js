// Local, bounded run recorder. Never records file bytes or general keyboard input.
const KEY="pc.wiiu.run.v1", PREV="pc.wiiu.previous.v1", EMERGENCY="pc.wiiu.emergency.v1", HISTORY="pc.wiiu.history.v1";
const STOP_PROMPT="pc.wiiu.stop-prompt.v1";
const FLAGS=["profile","racejit","gpsteady","prof","racecheck","nofastyield","norg11","mem1792","microcache","ultralow","mipdrop","texpool","colorprobe","surface41","transfer","compact","pool","stagedmem","gentlemem","nojit","gpucompat","raceprofile","gputrace","aligntest","nofonts","nonet","mobilelimits","softswizzle","lowcache","lowmem","lazyshader","pacedgpu","leanshaders","shadertrace","attachmentfix","serialcompile","bindingfix","burstguard","viewless","tinycache","freezeinspect","nodrawsync","captureops","queueguard","retireafterfence"];
const MAX=250;
let prior=null,older=null;try{prior=JSON.parse(localStorage.getItem(KEY)||"null");older=JSON.parse(localStorage.getItem(PREV)||"null")}catch{}
try{const e=JSON.parse(localStorage.getItem(EMERGENCY)||"null");if(prior&&e?.started===prior.started){prior.emergency=e;prior.peaks={...prior.peaks,...e.peaks};}}catch{}
try{
 const history=JSON.parse(localStorage.getItem(HISTORY)||"null");
 if(prior&&history?.started===prior.started)prior.history=history;
}catch{}
try{
 const marker=JSON.parse(localStorage.getItem(STOP_PROMPT)||"null");
 if(prior?.state==="running"&&marker?.started===prior.started){
  const events=prior.events??=[];
  const lastPrompt=events.findLast(e=>e.type==="stopPrompt");
  if(!lastPrompt||lastPrompt.ms<marker.event.ms||
     (lastPrompt.ms===marker.event.ms&&lastPrompt.data!==marker.event.data)){
   events.push(marker.event);
   if(events.length>500)events.shift();
  }
 }
}catch{}
if(prior?.state==="running")prior={...prior,state:"interrupted"};
try{const t=JSON.parse(localStorage.getItem("pc.wiiu.tiny.v1")||"null");if(t&&prior&&t.started===prior.started)prior.tiny=t;}catch{}
let run=null,base=0,lastSave=0,lastSample=0,dirty=false,lastEmergency=-Infinity;
let lastHistory=-Infinity,lastPulse=performance.now(),mainDelay=0;
const historyColumns="ms frames heapMB liveMB texMB gpuTexMiB pipelines lazy loadPauses fenceMs ahead jumpKiB sinceFrameMs draws submits completed displayed pressurePauses cpuBusyMs drawMs gpuIdleMs readbackWaitMs mainDelayMs";
function recordHistory(row){
 const h=run.history;
 h.recent.push(row);
 if(h.recent.length>180)h.recent.shift();
 if(!h.overview.length||row[0]-h.overview.at(-1)[0]>=5000){
  h.overview.push(row);
  if(h.overview.length>720)h.overview.shift();
 }
}
function persistHistory(force=false){
 if(!run?.history?.recent.length)return;
 const now=performance.now();
 if(!force&&now-lastHistory<60000)return;
 lastHistory=now;
 try{localStorage.setItem(HISTORY,JSON.stringify(run.history));}catch{}
}
function persistEmergency(force=false){if(!run?.emergency)return;if(!force&&run.state==="running"&&document.visibilityState==="visible")return;try{localStorage.setItem(EMERGENCY,JSON.stringify(run.emergency));lastEmergency=performance.now();}catch{}}
function checkpoint(type,data){if(!run)return;const point={ms:Math.round(performance.now()-base),data};run.emergency={...(run.emergency||{}),started:run.started,peaks:run.peaks,[type]:point};if(performance.now()-lastEmergency>=30000)persistEmergency();
 // Local replay can stream individual checkpoints to its external host.
 // No diagnostics upload, network endpoint or extra retention on the phone.
 if(typeof window.pcReplayTrace==="function"&&/^(nativeBegin|nativeEnd|gpuBurst|texturePaceBegin|texturePaceEnd|freezeWorker|freezeMain)$/.test(type)){try{window.pcReplayTrace({type,...point}).catch(()=>{})}catch{}}
}
const safe=x=>String(x).replace(/https?:\/\/[^\s]+/gi,"[url]").replace(/(?:\/opfs\/|\/game\/)[^\s]+/g,"[local path]").slice(0,500);
function profile(){return{browser:navigator.userAgent,screen:{width:screen.width,height:screen.height,viewportWidth:innerWidth,viewportHeight:innerHeight,dpr:devicePixelRatio,touch:navigator.maxTouchPoints},cores:navigator.hardwareConcurrency,wasm:{shared:typeof SharedArrayBuffer==="function",isolated:crossOriginIsolated,jspi:typeof WebAssembly.Suspending==="function"},opfs:typeof navigator.storage?.getDirectory==="function"}}
let tinyAt=0;
function tinySave(){
 if(!run)return;const now=performance.now();if(now-tinyAt<1500)return;tinyAt=now;
 const em=run.emergency||{};
 try{localStorage.setItem("pc.wiiu.tiny.v1",JSON.stringify({started:run.started,build:run.build,ms:Math.round(now-base),state:run.state,peaks:run.peaks,fault:run.firstFault,em:{stats:em.stats,gpuActivity:em.gpuActivity,memory:em.gpuActivity?.data?.memory,mipDrop:em.mipDrop,copy3dFix:em.copy3dFix,queueGuard:em.queueGuard,runtimeFaults:em.runtimeFaults},tail:run.events.slice(-8)}))}catch{}
}
function flush(forceDisk=false){if(!run)return;if(!forceDisk&&run.state==="running"&&document.visibilityState==="visible")return;persistEmergency(forceDisk);persistHistory(forceDisk);if(run.state==="running"&&document.visibilityState==="visible")tinySave();if(!dirty)return;try{const {history,...snapshot}=run;localStorage.setItem(KEY,JSON.stringify(snapshot));lastSave=performance.now();dirty=false}catch{}}
function event(type,data,force=false){if(!run)return;const e={ms:Math.round(performance.now()-base),type,data};
if(type==="stage"&&run.startup.length<100&&/^(?:Play pressed|Preparing shared fonts|Shared font|Mobile race|Initializing|Allocat|Before memory|Memory grown|Shared memory|Before pthread|Preparing \d+ workers|Initial workers|Runtime initialized|Calling game|Dispatching game|Game entry|First emulated|First game)|System fonts found|Recompiler disabled|device ready|adapter uniform=|device uniform=|Activate graphic pack/.test(String(data)))run.startup.push(e);
if(type==="input"){if(run.inputs.length<MAX)run.inputs.push(e);else run.inputsTruncated=true;}else{run.events.push(e);if(run.events.length>500)run.events.shift();}dirty=true;if(force&&type!=="input")flush(true)}
// Independent UI-side snapshot of renderer state. A stalled worker cannot hide the shared marker.
const freezeOps=['idle','texture','view','bindGroup','pipelineSync','pipelineAsync','submit','copy','pass','finish','map','upload','shader','buffer','drawBatch'];
let freezeCore={},freezeLastFrame=null,freezeProgressAt=0,freezePrevious=false,freezeLastSave=0,freezeWorkerAt=0;
function resetFreeze(){freezeCore={};freezeLastFrame=null;freezeProgressAt=performance.now();freezePrevious=false;freezeLastSave=0;freezeWorkerAt=0;raceCheckDump=null;window.pcFreezeShared=null;window.pcFrameProbe=null;window.pcZoneAddress=0;}
window.pcFreezeCore=line=>{const key=line.match(/^\[(?:WebGPU|Cemu)\] (readback forced|gpu thread waits|fiber sched lock waits|fiber sched lock held|fiber switches\/s|guest thread busy|ms\/s:|cp ops)/)?.[1];if(key)freezeCore[key]={ms:Math.round(performance.now()-base),line:safe(line)};};
function freezeSample(){
 const pulse=performance.now();
 mainDelay=Math.max(mainDelay,Math.round(pulse-lastPulse-1000));
 lastPulse=pulse;
 if(!run||run.state!=='running'||!Object.hasOwn(run.config,'freezeinspect'))return;
 const now=performance.now(),a=window.pcFreezeShared?new Int32Array(window.pcFreezeShared):null;
 const get=i=>a?Atomics.load(a,i)>>>0:0,age=i=>get(i)?((Date.now()>>>0)-get(i))>>>0:null;
 const st=run.emergency?.stats?.data;const idle=freezeLastFrame!==null?Math.round(now-freezeProgressAt):null;
 const visible=document.visibilityState==='visible';const flagged=visible&&!!st&&st.frames>0&&idle>=8000&&(st.fps===0||now-(run.emergency?.stats?.ms+base)>5000);
 let zone=null;try{const p=window.pcZoneAddress,h=window.cemu?.HEAPU8;if(p&&h&&p+4<=h.byteLength)zone=Atomics.load(new Int32Array(h.buffer,p,1),0)>>>0;}catch{}
 const worker=a&&get(11)?{heartbeatAge:age(4),active:freezeOps[get(0)]||String(get(0)),activeMs:get(0)?age(1):null,last:freezeOps[get(2)]||String(get(2)),lastAge:age(3),waitId:get(5)||null,waitMs:get(5)?age(6):null,submits:get(7),completedThrough:get(8),fenceMs:age(9),fenceSerial:get(10)||null}:null;
 const value={flagged,visible,idleMs:idle,zone,worker,statsAge:run.emergency?.stats?Math.round(now-base-run.emergency.stats.ms):null,workerReportAge:freezeWorkerAt?Math.round(now-freezeWorkerAt):null,core:{...freezeCore}};
 if(flagged!==freezePrevious||now-freezeLastSave>2000){checkpoint('freezeMain',value);if(flagged)checkpoint('lastFreeze',value);freezeLastSave=now;freezePrevious=flagged;}
 const el=document.querySelector('#pcFreezeStatus');if(el){el.hidden=!flagged;el.textContent=flagged?'No frame progress '+Math.floor(idle/1000)+'s · Last opp logg':'';}
}
// Sample shared native state from the UI thread only when a renderer frame runs late.
let probeBuffer=null,probeView=null,probeFrame=0,probeSamples=null,nextProbe=null;
let raceCheckDump=null;
window.pcStartRaceCheck=buffer=>{
 if(!run||run.state!=="running")return;
 const shared=new Int32Array(buffer);
 if(shared.length<13)return;
 raceCheckDump=null;
 const id=Atomics.add(shared,12,1)+1;
 event("raceCheckStart",{id,label:"time-trial-no-cpu",frame:Atomics.load(shared,0)},true);
 const button=document.querySelector("#pcRaceCheck");
 const status=document.querySelector("#pcRaceCheckStatus");
 if(button)button.disabled=true;
 if(status){status.hidden=false;status.textContent="Måler Time Trial …";}
};
window.pcRaceThreads=line=>{
 if(!raceCheckDump||performance.now()-raceCheckDump.requestAt>1600||raceCheckDump.lines.length>=48)return;
 raceCheckDump.lines.push([Math.round(performance.now()-base),safe(line)]);
 return true;
};
function sampleFrameGap(){
 if(!run||run.state!=="running"||document.visibilityState!=="visible"||!window.pcFrameProbe)return;
 if(probeBuffer!==window.pcFrameProbe){
  probeBuffer=window.pcFrameProbe;
  probeView=new Int32Array(probeBuffer);
  probeFrame=0;
  probeSamples=null;
 }
 const frame=Atomics.load(probeView,0);
 const stamp=Atomics.load(probeView,1);
 if(frame!==probeFrame){
  probeFrame=frame;
  probeSamples=null;
 }
 const gap=((Date.now()|0)-stamp)>>>0;
 if(!frame||!stamp||gap<80)return;
 if(probeSamples?.length>=12){
  if(gap-probeSamples.at(-1)[1]<250)return;
  probeSamples.splice(8,1);
 }
 let zone=null;
 const address=window.pcZoneAddress,heap=window.cemu?.HEAPU8;
 if(address&&heap&&address+4<=heap.byteLength){
  try{zone=Atomics.load(new Int32Array(heap.buffer,address,1),0)>>>0;}catch{}
 }
 if(!probeSamples){
  probeSamples=[];
  const tail=run.emergency?.frameGapProbe?.data?.windows?.slice(-79)||[];
  tail.push({afterFrame:frame,samples:probeSamples});
  nextProbe={columns:"msSinceRun msSincePresent nativeZone syncPipelineAgeMs asyncPipelineAgeMs asyncPending largeAllocationAgeMs largeBytes totalSubmits gpuErrorAgeMs queueFenceTarget queueCompleted",windows:tail};
 }
 const mark=i=>probeView.length>i?Atomics.load(probeView,i)>>>0:0;
 const elapsed=t=>t?((Date.now()>>>0)-t)>>>0:null;
 const active=(begin,end)=>mark(begin)&&mark(begin)!==mark(end)&&
  (!mark(end)||((mark(begin)-mark(end))|0)>0)?elapsed(mark(begin)):null;
 const pending=mark(9);
 const raceId=mark(12);
 if(raceId&&raceCheckDump?.id!==raceId&&gap>=100&&gap<=250&&zone>=1&&zone<=4&&!pending&&
    active(2,3)===null&&active(6,7)===null&&typeof window.pcRequestRaceThreads==="function"){
  const requestAt=performance.now();
  raceCheckDump={id:raceId,requestAt,frame,gap,lines:[]};
  const probes=run.emergency?.raceCheckThreadProbes?.data?.slice(-3)||[];
  probes.push({ms:Math.round(requestAt-base),data:raceCheckDump});
  run.emergency={...run.emergency,raceCheckThreadProbes:{data:probes}};
  checkpoint("raceCheckThreads",raceCheckDump);
  try{window.pcRequestRaceThreads();}catch{}
 }
 probeSamples.push([Math.round(performance.now()-base),gap,zone,active(2,3),
  pending?elapsed(mark(4)):null,pending,active(6,7),mark(8),mark(10),elapsed(mark(11)),
  probeView.length>=15?mark(13):null,probeView.length>=15?mark(14):null]);
 // Keep the samples in memory. The existing recorder persists them on its next tick.
 run.emergency??={started:run.started,peaks:run.peaks};
 run.emergency.frameGapProbe={ms:Math.round(performance.now()-base),data:nextProbe};
}
setInterval(()=>{freezeSample();tinySave();},1000);

let perf={n:0,sum:0,min:999,max:0,z:0,lt20:0,lt30:0,ge30:0,stalls:0,maxStallMs:0,raceCompiles:0,lastF:0,lastAt:0};
window.pcRunStart=()=>{resetFreeze();if(run){flush();older=prior;prior=run}try{if(prior)localStorage.setItem(PREV,JSON.stringify(prior))}catch{}const q=new URLSearchParams(location.search);base=performance.now();lastSample=0;lastEmergency=-Infinity;lastHistory=-Infinity;lastPulse=base;mainDelay=0;perf={n:0,sum:0,min:999,max:0,z:0,lt20:0,lt30:0,ge30:0,stalls:0,maxStallMs:0,raceCompiles:0,lastF:0,lastAt:base};run={schema:1,build:"251",started:new Date().toISOString(),config:Object.fromEntries(FLAGS.filter(k=>q.has(k)).map(k=>[k,q.get(k)])),device:profile(),events:[],inputs:[],firstFault:null,peaks:{},startup:[],history:{started:null,columns:historyColumns,recent:[],overview:[]},state:"running"};run.history.started=run.started;event("start","Play pressed",true)};
window.pcRunEvent=(type,data,force=false)=>{
 const value=typeof data==="string"?safe(data):data;
 if(run&&type==="stage"&&typeof value==="string"&&/texture pace (begin|end)/.test(value)){checkpoint(value.includes("pace begin")?"texturePaceBegin":"texturePaceEnd",value);return;}
 if(run&&type==="stage"&&typeof value==="string"&&/software swizzle native (begin|end)/.test(value)){checkpoint(value.includes("native begin")?"nativeBegin":"nativeEnd",value);return;}
 if(run&&type==="stage"&&typeof value==="string"&&/software swizzle (compile|pace) (begin|end)/.test(value)){const m=value.match(/software swizzle (compile|pace) (begin|end)/);checkpoint(m[1]+(m[2]==="begin"?"Begin":"End"),value);}
 if(run&&type==="memory"&&typeof value==="string"){const m=value.match(/wasmHeap ([\d.]+) MB \(live ([\d.]+).*?tex \d+ \(([\d.]+) MB\)/);if(m){for(const [i,k] of [[1,"wasmHeapMB"],[2,"liveHeapMB"],[3,"textureMB"]])run.peaks[k]=Math.max(run.peaks[k]||0,Number(m[i]));
   run.currentHeap=+m[1];run.currentLive=+m[2];run.currentTexture=+m[3];
  }
  checkpoint("memory",value);
 }
 if(type==="stage"&&/^(?:Core: )?\[(?:WebGPU|Cemu)\] (?:ms\/s:|readback forced|gpu thread waits|passes\/s:|passes buffer cache|passes closed|draw breakdown|detail:|flush:|guest thread busy|frame pace)/.test(String(value)))return;
 if(run&&!run.firstFault&&typeof value==="string"&&/\[WebGPU\].*(?:error|device lost)|\[PCGPU\].*(?:validation|encoder state|not divisible|device lost)|\b(?:fatal|out of memory|runtime abort)\b/i.test(value)){
  run.firstFault={ms:Math.round(performance.now()-base),type,data:value,context:run.events.slice(-12)};force=true;
 }
 event(type,value,force);
};
window.pcRunConfig=config=>{if(run){run.actualConfig=config;event("config",config,true)}};
// CPU occupancy, renderer work and queue latency can overlap.
window.pcRunTiming=line=>{
 if(!run)return;
 const d=run.timing??={};
 let m;
 if(line.startsWith("[WebGPU] ")||line.startsWith("[Cemu] ")){
   const t=line.slice(line.indexOf("] ")+2);
   const key=t.startsWith("ms/s:")?"renderer":t.startsWith("gpu thread waits")?"waits":t.startsWith("draw breakdown")?"drawBreakdown":t.startsWith("detail:")?"detail":t.startsWith("flush:")?"flush":t.startsWith("passes/s:")?"passes":/^passes buffer/.test(t)?"passesBuf":t.startsWith("passes closed")?"passesClosed":t.startsWith("fiber sched lock held")?"schedHeld":t.startsWith("fiber sched lock waits")?"schedWaits":t.startsWith("fiber switches")?"fiber":t.startsWith("frame pace")?"pace":t.startsWith("cp ops")?"cp":/^guest thread busy/.test(t)?"guest":/^guest HLE/.test(t)?"hle":t.startsWith("readback forced")?"readback":t.startsWith("yieldstats:")?"yieldstats":null;
   if(key){const raw=(d.raw??={});raw[key]=t.slice(0,320);}
 }
 if((m=line.match(/jit focus: ([01])$/))){
   run.jit={...run.jit,focusMatched:m[1]==="1"};
 }else if((m=line.match(/jit gate: (\d+) (\d+) (\d+) (\d+)/))){
   const [,phase,pipelines,threshold,stable]=m.map(Number);
   const gate=run.gate??={};
   Object.assign(gate,{phase:["off","waiting","active"][phase],pipelines,threshold,stable});
   if(phase===2 && gate.activeMs==null){
     gate.activeMs=Math.round(performance.now()-base);
     gate.frame=freezeLastFrame;
     gate.heapMB=run.currentHeap;
   }
   run.jit={...run.jit,gate};
 }else if((m=line.match(/jit budget: (\d+) (\d+) (\d+) (\d+) (\d+) (\d+)(?: pages: (\d+))?/))){
   const [,modules,bytes,hot,reason,rejected,us,pages]=m.map(Number);
   // The wasm32 root has 65,536 four-byte pointers. Page payload excludes allocator overhead.
   const table=Number.isFinite(pages)?{jumpPages:pages,jumpKiB:pages*4+(run.actualConfig?.jit?256:0)}:{};
   run.jit={...run.jit,...table,limits:{modules,bytes,hot},cap:["open","modules","bytes"][reason],rejected,compileMs:Math.round(us/1000)};
 }else if((m=line.match(/jit funcs: (\d+) in (\d+) modules \((\d+) KB, (\d+) failed\)\s+enters\/s: (\d+)\s+calls\/s: (\d+)/))){
   const [,funcs,modules,kb,failed,enters,calls]=m.map(Number);
   run.jit={...run.jit,funcs,modules,kb,failed,enters,calls};
   if(run.jit.cap && run.jit.cap!=="open")run.jit.hitMs??=Math.round(performance.now()-base);
   if(!d.history || d.history.at(-1)[1]!==modules || d.history.at(-1)[0]+5000<=performance.now()-base){
     d.history??=[];
     d.history.push([Math.round(performance.now()-base),modules,kb,d.fps,d.mhz,run.currentHeap]);
     if(d.history.length>10)d.history.shift();
     d.columns="ms modules KiB fps MHz heapMB";
   }
   checkpoint("diagnostics",{jit:run.jit,timing:d,perf:perf.n?{...perf,avg:Math.round(perf.sum/perf.n)}:undefined});
 }else if((m=line.match(/frames\/s: (\d+).*guest MHz: ([\d.]+)/))){
   d.fps=+m[1];d.mhz=+m[2];
   if(run.gate?.phase==="active" && run.gate.threshold && run.jit?.funcs>0){
     const a=d.afterJit??={seconds:0,frames:0,below30:0,zero:0};
     a.frames+=d.fps;a.seconds++;
     if(d.fps<30)a.below30++;
     if(!d.fps)a.zero++;
     a.avg=Math.round(10*a.frames/a.seconds)/10;
   }
 }else if(line.startsWith("[Cemu] guest thread busy ms/s:")){
   const busy=Array.from(line.matchAll(/=(\d+)/g),x=>+x[1]);
   d.cpuTop8Ms=busy.reduce((a,b)=>a+b,0);
   d.busiestMs=Math.max(0,...busy);
 }else if((m=line.match(/ms\/s: beginSeq (\d+) draw (\d+) \(pipelines (\d+), (\d+) new, (\d+) waited\) shaders (\d+) \((\d+) new\)/))){
   const [,begin,draw,pipeline,newPipelines,waited,shader,newShaders]=m.map(Number);
   d.renderer={begin,draw,pipeline,newPipelines,waited,shader,newShaders};
   d.maxShaderWindowMs=Math.max(shader,d.maxShaderWindowMs||0);
   d.maxPipelineWindowMs=Math.max(pipeline,d.maxPipelineWindowMs||0);
   if(d.fps && d.busiestMs!=null){
     const per=x=>Math.round(100*x/d.fps)/100;
     d.approxMsPerFrame={fps:d.fps,cpuBusiest:per(d.busiestMs),draw:per(draw),shader:per(shader),pipeline:per(pipeline)};
   }else delete d.approxMsPerFrame;
 }else if((m=line.match(/readback forced (\d+) wait (\d+) ms\/s/))){
   d.readbackCount=+m[1];d.readbackWaitMs=+m[2];
 }else if((m=line.match(/game waits ms\/s: GX2DrawDone (\d+).*GX2WaitForVsync (\d+)/))){
   d.drawDoneMs=+m[1];d.vsyncMs=+m[2];
   d.gpuIdleMs=Number(line.match(/no commands (\d+)/)?.[1]??0);
 }
};
window.pcRunGpu=(kind,gpu)=>{
 if(kind==="runtimeFault"){
  if(!run)return;
  const fault={kind:safe(gpu.kind),message:safe(gpu.message),stack:gpu.stack?safe(gpu.stack):undefined};
  const priorFault=run.emergency?.runtimeFaults?.data?.at(-1);
  if(priorFault?.kind===fault.kind&&priorFault.message===fault.message)return;
  const faults=run.emergency?.runtimeFaults?.data?.slice(-11)||[];
  faults.push({...fault,ms:Math.round(performance.now()-base)});
  checkpoint("runtimeFaults",faults);
  event("runtimeFault",fault,true);
  return;
 }
 if(!run)return;
 if(kind==="transfer"||kind==="drawProbe"||kind==="mipDrop"||kind==="texPool"||kind==="colorProbe"||kind==="copy3dFix"){checkpoint(kind,gpu);return;}
 if(kind==="largeResource"){
  const entries=run.emergency?.largeResources?.data?.slice(-11)||[];
  entries.push({...gpu,ms:Math.round(performance.now()-base)});
  checkpoint("largeResources",entries);return;
 }
 if(kind==="transferStep" && gpu.part<=1){
   const history=run.emergency?.transferTail?.data?.slice(-11)||[];
   history.push([Math.round(performance.now()-base),gpu.phase,gpu.bytes,gpu.part]);
   checkpoint("transferTail",history);
 }
 if(kind==="gpuOps"||kind==="transferStep"){if(typeof window.pcReplayTrace==="function"){try{window.pcReplayTrace({type:kind,ms:Math.round(performance.now()-base),data:gpu}).catch(()=>{})}catch{}}return;}
 if(kind==="freezeWorker"){freezeWorkerAt=performance.now();checkpoint(kind,gpu);return;}
 if(kind==="gpuBurst"){
  const timeline=run.emergency?.timeline?.data?.slice(-7)||[];
  const b=gpu.textureBytesEstimated-gpu.textureBytesDestroyed;
  timeline.push([Math.round(performance.now()-base),gpu.texturesCreated,gpu.texturesDestroyed,
    Math.round(b/1048576),gpu.submits,gpu.pipelinesCreated,gpu.queueGuard?.presentation?.presented]);
  run.emergency={...run.emergency,timeline:{data:timeline}};
  checkpoint("gpuBurst",gpu);return;}
 if(kind==="gpuActivity"){
  const check=gpu.intervals?.raceCheck;
  if(check){
   const status=document.querySelector("#pcRaceCheckStatus");
   if(status){
    status.hidden=false;
    status.textContent=check.done?"Time Trial målt · loggen kan lastes opp":
      "Måler Time Trial · "+check.frames+"/"+check.target+" bilder";
   }
   if(check.done){
    const button=document.querySelector("#pcRaceCheck");
    if(button)button.disabled=false;
   }
  }
  if(gpu.lazy && freezeLastFrame>=3800){
    run.raceStart??=gpu.lazy;
    perf.raceCompiles=gpu.lazy.count-run.raceStart.count;
  }
  if(gpu.intervals)Object.assign(perf,{stalls:gpu.intervals.stalls,maxStallMs:gpu.intervals.maxStallMs});
  for(const [key,value] of Object.entries({fenceMs:gpu.lastFenceMs,bufferMiB:(gpu.bufferBytesCreated-gpu.bufferBytesDestroyed)/1048576,textureMiB:(gpu.textureBytesEstimated-gpu.textureBytesDestroyed)/1048576}))
    if(Number.isFinite(value))run.peaks[key]=Math.max(run.peaks[key]||0,Math.round(value));
  const tail=run.emergency?.loadTail?.slice(-11)||[];
  const liveMiB=Math.round((gpu.textureBytesEstimated-gpu.textureBytesDestroyed)/1048576);
  const queue=gpu.queueGuard;
  tail.push([Math.round(performance.now()-base),freezeLastFrame,run.currentHeap,run.currentLive,
    run.currentTexture,liveMiB,gpu.pipelinesCreated,gpu.lazy?.count,gpu.lazy?.loadPauses||0,
    gpu.lastFenceMs,queue?queue.submitted-queue.completed:null,run.jit?.jumpKiB,
    freezeLastFrame==null?null:Math.round(performance.now()-freezeProgressAt)]);
  recordHistory([...tail.at(-1),run.peaks.draws,gpu.submits,queue?.completed,
    queue?.presentation?.displayed,gpu.lazy?.pressurePauses||0,
    run.timing?.busiestMs,run.timing?.renderer?.draw,run.timing?.gpuIdleMs,
    run.timing?.readbackWaitMs,mainDelay]);
  mainDelay=0;
  run.emergency={...run.emergency,loadTail:tail};
  run.gpuActivity=gpu;checkpoint("gpuActivity",gpu);event("gpuActivity",gpu);return;}
 run.device[kind]=gpu;event("capabilities",kind,true);
};
window.pcRunStats=stats=>{if(run){const now=performance.now();if(stats.frames!==freezeLastFrame){perf.lastF=stats.frames;perf.lastAt=now;freezeLastFrame=stats.frames;freezeProgressAt=now;}if(Number.isFinite(stats.fps)&&stats.frames>=3800){const f=stats.fps;perf.n++;perf.sum+=f;if(f<perf.min)perf.min=f;if(f>perf.max)perf.max=f;if(f===0)perf.z++;else if(f<20)perf.lt20++;else if(f<30)perf.lt30++;else perf.ge30++;}for(const k of ["heap","frames","draws"])if(Number.isFinite(stats[k]))run.peaks[k]=Math.max(run.peaks[k]||0,stats[k]);}const now=performance.now();if(now-lastSample<2000)return;lastSample=now;checkpoint("stats",stats);event("stats",stats)};
window.pcRunInput=(key,down)=>{if(/^(?:left|right|up|down|A|B|X|Y|L|R|ZL|ZR|plus|minus|home)$/.test(key))event("input",{key,down,frame:window.cemuStats?.frames||0},true)};
window.pcRunReport=()=>({schema:1,current:run,previous:prior||older});
// Small clipboard packet. The full, unchanged report remains downloadable locally.
window.pcShortReport=()=>{
 const r=run||prior||older;if(!r)return "PCLOG 1: No run recorded";
 const e=r.emergency||{},keys=["texturesCreated","texturesDestroyed","textureBytesEstimated","textureBytesDestroyed","viewsCreated","pipelinesCreated","buffersCreated","buffersDestroyed","bufferBytesCreated","bufferBytesDestroyed","submits","lastFenceMs","fencePendingMs"];
 const gpu=p=>p?.data? [p.ms,...keys.map(k=>p.data[k]??null)]:null;
 const g=e.gpuBurst?.data||{};
 const milestones=(r.startup||[]).filter(x=>/First emulated frame|First game draw/.test(x.data)).map(x=>[x.ms,x.data]);
 const input=(r.inputs||[]).slice(-40).map(x=>[x.ms,x.data.key,+x.data.down,x.data.frame]);
 const fault=r.firstFault?{ms:r.firstFault.ms,data:String(r.firstFault.data).slice(0,350)}:null;
 const perfOut=perf.n?{n:perf.n,avg:Math.round(perf.sum/perf.n),min:perf.min,max:perf.max,z:perf.z,lt20:perf.lt20,lt30:perf.lt30,ge30:perf.ge30,stalls:perf.stalls,maxStallMs:perf.maxStallMs,raceCompiles:perf.raceCompiles}:e.diagnostics?.data?.perf;
 const diag=e.diagnostics?.data,activity=e.gpuActivity?.data;
 const result={v:r.build,transferTail:e.transferTail?.data,loadColumns:e.loadTail?"ms frames heapMB liveMB texMB gpuTexMiB pipelines lazy loadPauses fenceMs ahead jumpKiB sinceFrameMs":undefined,loadTail:e.loadTail,jit:diag?.jit??r.jit,timing:diag?.timing??r.timing,shaderCache:activity?.shaderCache,lazyPipeline:activity?.lazy,submitIntervalsMs:activity?.intervals,fenceMs:activity?.lastFenceMs,perf:perfOut,transfer:e.transfer,texPool:e.texPool,mipDrop:e.mipDrop,copy3dFix:e.copy3dFix,colorProbe:e.colorProbe,drawProbe:e.drawProbe,largeResources:e.largeResources?.data,timelineKeys:["ms","created","destroyed","estLiveMiB","submits","pipelines","presented"],timeline:e.timeline?.data,state:r.state,started:r.started,flags:Object.keys(r.config||{}),peaks:r.peaks,memory:e.gpuActivity?.data?.memory??r.currentMemory,tiny:r.tiny,firstFault:fault,startup:milestones,lastStats:e.stats,lastMemory:e.memory,keys,gpu:[gpu(e.gpuActivity),gpu(e.gpuBurst)],burst:[g.windowMs,g.windowTextures,g.windowBytes],formats:g.formats||e.gpuActivity?.data?.liveFormats,shapes:g.shapes||e.gpuActivity?.data?.liveShapes,textureUse:g.textureUse,textureStack:g.textureStack,queueGuard:(e.gpuActivity?.ms>e.gpuBurst?.ms?e.gpuActivity.data.queueGuard:g.queueGuard)??e.gpuActivity?.data?.queueGuard,freeze:e.freezeMain,lastFreeze:e.freezeMain?.data?.flagged?undefined:e.lastFreeze,worker:e.freezeWorker,actualConfig:r.actualConfig,inputs:input,inputCount:(r.inputs||[]).length,visibility:(r.events||[]).filter(x=>x.type==="visibility").slice(-6).map(x=>[x.ms,x.data]),trace:[e.nativeBegin,e.nativeEnd,e.compileBegin,e.compileEnd,e.paceBegin,e.paceEnd].filter(Boolean),drains:(r.events||[]).filter(x=>/allocation drain|binding supported|binding converted|native views avoided/.test(String(x.data))).slice(-4).map(x=>[x.ms,x.data])};
 return "PCLOG 1 "+JSON.stringify(result);
};
window.pcRunFail=reason=>{if(run){persistHistory(true);run.state="failed";if(!run.firstFault||(run.firstFault.data==="Error: [object ErrorEvent]"&&String(reason).includes("RuntimeError")))run.firstFault={ms:Math.round(performance.now()-base),type:"error",data:safe(reason),context:run.events.slice(-12)};event("error",safe(reason),true)}};
window.pcRunStopPrompt=phase=>{
 if(!run)return;
 const marker={ms:Math.round(performance.now()-base),type:"stopPrompt",data:phase};
 run.events.push(marker);
 if(run.events.length>500)run.events.shift();
 dirty=true;
 try{localStorage.setItem(STOP_PROMPT,JSON.stringify({started:run.started,event:marker}));}catch{}
};
window.pcRunStop=()=>{if(run){persistHistory(true);run.state="stopped";event("stop","User stopped",true)}};
window.addEventListener("pagehide",()=>{event("pagehide",document.visibilityState,true)});
document.addEventListener("visibilitychange",()=>{event("visibility",document.visibilityState,true)});
setInterval(()=>flush(false),30000);
setInterval(sampleFrameGap,32);
document.querySelector("#pcCopyRun").onclick=async()=>{flush();const report=JSON.stringify(window.pcRunReport());const out=document.querySelector("#pcTrace");out.hidden=false;out.textContent=report;try{await navigator.clipboard.writeText(report);document.querySelector("#pcReportStatus").textContent="Report copied. Paste it into ChatGPT.";}catch{document.querySelector("#pcReportStatus").textContent="Clipboard unavailable; select and copy the report below.";const r=document.createRange();r.selectNodeContents(out);getSelection().removeAllRanges();getSelection().addRange(r)}};


document.querySelector("#pcDownloadRun").onclick=()=>{flush();const url=URL.createObjectURL(new Blob([JSON.stringify(window.pcRunReport(),null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="PocketConsole-test-report.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);};
