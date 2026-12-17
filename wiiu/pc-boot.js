const status=document.querySelector("#pcCompat");
const q=new URLSearchParams(location.search);
const mobile=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
const requested=Number(q.get("pool"));window.pcPoolSize=q.has("pool")&&[2,4,6,8,12,16].includes(requested)?requested:mobile?2:undefined;
const key="pc.wiiu.boottrace.v4";let previous=[];try{previous=JSON.parse(localStorage.getItem(key)||"[]")}catch{}
const trace=[];let activeAttempt=false;window.pcRecord=(message)=>{if(/^(Import requested|Play pressed|Initializing Cemu runtime)/.test(message))activeAttempt=true;trace.push(new Date().toISOString().slice(11,23)+" "+message);if(trace.length>40)trace.shift();if(activeAttempt)try{localStorage.setItem(key,JSON.stringify(trace))}catch{};document.querySelector("#pcLastStage").textContent=message;};
const diag=document.querySelector("#pcDiag");diag.addEventListener("click",()=>{const out=document.querySelector("#pcTrace");out.hidden=!out.hidden;out.textContent="Previous attempt:\n"+(previous.join("\n")||"None")+"\n\nCurrent attempt:\n"+trace.join("\n");});
window.pcCompactMemory=q.has("compact");
window.pcStagedMemory=q.has("stagedmem");
window.pcFixedMemory=q.has("fixedmem")||window.pcStagedMemory||window.pcCompactMemory;
window.pcRecord("Page opened; initial workers: "+(window.pcPoolSize||"desktop default"));
const show=(message,bad=false)=>{status.textContent=message;status.classList.toggle('bad',bad);status.hidden=false};
window.addEventListener('error',e=>show('Error: '+(e.message||'resource load failed'),true));
window.addEventListener('unhandledrejection',e=>show('Error: '+String(e.reason?.message||e.reason),true));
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
 show(missing.length?'Missing: '+missing.join(', '):'Browser APIs ready · experimental Wii U core ("+(window.pcCompactMemory?"2.00":"2.31")+" GiB shared memory)',missing.length>0);
 if(missing.length){document.querySelector('#pcChoose').disabled=true;document.querySelector('#pcPlay').disabled=true;document.querySelector('#pcDemo').disabled=true;return}
 await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='./build/cemu_web-mobile.js?v=9';s.onload=resolve;s.onerror=()=>reject(Error('Could not load Cemu runtime'));document.head.appendChild(s)});
 await import('./app.js?pc=9');
 window.pcRecord('Game library loaded');
}
boot().catch(e=>show('Startup failed: '+e.message,true));
