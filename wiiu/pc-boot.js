const status=document.querySelector('#pcCompat');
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
 show(missing.length?'Missing: '+missing.join(', '):'Browser APIs ready · experimental Wii U core (2.31 GiB initial shared memory)',missing.length>0);
 if(missing.length){document.querySelector('#pcChoose').disabled=true;document.querySelector('#pcPlay').disabled=true;return}
 await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='./build/cemu_web.js';s.onload=resolve;s.onerror=()=>reject(Error('Could not load Cemu runtime'));document.head.appendChild(s)});
 await import('./app.js?pc=1');
}
boot().catch(e=>show('Startup failed: '+e.message,true));
