const msg=document.createElement('div');
msg.style.cssText='position:relative;padding:10px;background:#172133;color:white;font:14px system-ui;z-index:10000;overflow-wrap:anywhere';
msg.id='pc-start-status'; document.body.prepend(msg);
const show=t=>msg.textContent='PocketConsole Lab | '+t;
window.addEventListener('error',e=>show('Error: '+(e.message||e.filename||'worker error')));
window.addEventListener('unhandledrejection',e=>show('Error: '+String(e.reason)));
async function start(){
 if(!crossOriginIsolated){
  show('Enabling shared memory...');
  if(!navigator.serviceWorker)throw Error('Service workers unavailable; open in Safari over HTTPS');
  await navigator.serviceWorker.register('./coi-sw.js',{scope:'./'});
  await navigator.serviceWorker.ready;
  if(!navigator.serviceWorker.controller){
   await new Promise((resolve,reject)=>{let t=setTimeout(()=>reject(Error('Isolation activation timed out; reload once')),12000);navigator.serviceWorker.addEventListener('controllerchange',()=>{clearTimeout(t);resolve()},{once:true});if(navigator.serviceWorker.controller){clearTimeout(t);resolve()}});
  }
  if(sessionStorage.getItem('pc-coi-reload')==='1')throw Error('Browser did not enable cross-origin isolation');
  sessionStorage.setItem('pc-coi-reload','1');location.reload();return;
 }
 sessionStorage.removeItem('pc-coi-reload');
 show('Shared memory OK | WebGPU: '+(navigator.gpu?'available':'unavailable')+' | Choose Open disc. Experimental, not yet iPhone validated.');
 await import('./src/bootstrap.js?v=3');
 msg.hidden=true;
}
start().catch(e=>show('Startup failed: '+e.message));
