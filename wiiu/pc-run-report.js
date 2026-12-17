// Local, bounded run recorder. Never records file bytes or general keyboard input.
const KEY="pc.wiiu.run.v1", PREV="pc.wiiu.previous.v1";
const FLAGS=["compact","pool","stagedmem","gentlemem","nojit","gpucompat","raceprofile","gputrace","aligntest","nofonts","nonet"];
const MAX=2000;
let prior=null,older=null;try{prior=JSON.parse(localStorage.getItem(KEY)||"null");older=JSON.parse(localStorage.getItem(PREV)||"null")}catch{}
if(prior?.state==="running")prior={...prior,state:"interrupted"};
let run=null,base=0,lastSave=0,lastSample=0,dirty=false;
const safe=x=>String(x).replace(/https?:\/\/[^\s]+/gi,"[url]").replace(/(?:\/opfs\/|\/game\/)[^\s]+/g,"[local path]").slice(0,500);
function profile(){return{browser:navigator.userAgent,screen:{width:screen.width,height:screen.height,viewportWidth:innerWidth,viewportHeight:innerHeight,dpr:devicePixelRatio,touch:navigator.maxTouchPoints},cores:navigator.hardwareConcurrency,wasm:{shared:typeof SharedArrayBuffer==="function",isolated:crossOriginIsolated,jspi:typeof WebAssembly.Suspending==="function"},opfs:typeof navigator.storage?.getDirectory==="function"}}
function flush(){if(!run||!dirty)return;try{localStorage.setItem(KEY,JSON.stringify(run));lastSave=performance.now();dirty=false}catch{}}
function event(type,data,force=false){if(!run)return;const e={ms:Math.round(performance.now()-base),type,data};if(type==="input"){if(run.inputs.length<MAX)run.inputs.push(e);else run.inputsTruncated=true;}else{run.events.push(e);if(run.events.length>500)run.events.shift();}dirty=true;if(force||performance.now()-lastSave>2000)flush()}
window.pcRunStart=()=>{if(run){flush();older=prior;prior=run}try{if(prior)localStorage.setItem(PREV,JSON.stringify(prior))}catch{}const q=new URLSearchParams(location.search);base=performance.now();lastSample=0;run={schema:1,build:17,started:new Date().toISOString(),config:Object.fromEntries(FLAGS.filter(k=>q.has(k)).map(k=>[k,q.get(k)])),device:profile(),events:[],inputs:[],firstFault:null,state:"running"};event("start","Play pressed",true)};
window.pcRunEvent=(type,data,force=false)=>{
 const value=typeof data==="string"?safe(data):data;
 if(run&&!run.firstFault&&typeof value==="string"&&/\[WebGPU\].*(?:error|device lost)|\[PCGPU\].*(?:validation|encoder state|not divisible|device lost)|\b(?:fatal|out of memory|runtime abort)\b/i.test(value)){
  run.firstFault={ms:Math.round(performance.now()-base),type,data:value,context:run.events.slice(-12)};force=true;
 }
 event(type,value,force);
};
window.pcRunConfig=config=>{if(run){run.actualConfig=config;event("config",config,true)}};
window.pcRunGpu=(kind,gpu)=>{if(!run)return;run.device[kind]=gpu;event("capabilities",kind,true)};
window.pcRunStats=stats=>{const now=performance.now();if(now-lastSample<2000)return;lastSample=now;event("stats",stats)};
window.pcRunInput=(key,down)=>{if(/^(?:left|right|up|down|A|B|X|Y|L|R|ZL|ZR|plus|minus|home)$/.test(key))event("input",{key,down,frame:window.cemuStats?.frames||0},true)};
window.pcRunReport=()=>({schema:1,current:run,previous:prior||older});
window.pcRunFail=reason=>{if(run){run.state="failed";if(!run.firstFault)run.firstFault={ms:Math.round(performance.now()-base),type:"error",data:safe(reason),context:run.events.slice(-12)};event("error",safe(reason),true)}};
window.pcRunStop=()=>{if(run){run.state="stopped";event("stop","User stopped",true)}};
window.addEventListener("pagehide",()=>{event("pagehide",document.visibilityState,true)});
document.addEventListener("visibilitychange",()=>{event("visibility",document.visibilityState,true)});
setInterval(flush,2000);
document.querySelector("#pcCopyRun").onclick=async()=>{flush();const report=JSON.stringify(window.pcRunReport());const out=document.querySelector("#pcTrace");out.hidden=false;out.textContent=report;try{await navigator.clipboard.writeText(report)}catch{const r=document.createRange();r.selectNodeContents(out);getSelection().removeAllRanges();getSelection().addRange(r)}};


document.querySelector("#pcDownloadRun").onclick=()=>{flush();const url=URL.createObjectURL(new Blob([JSON.stringify(window.pcRunReport(),null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="PocketConsole-test-report.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);};
