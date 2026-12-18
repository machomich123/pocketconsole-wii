const start=document.querySelector('#start'),copy=document.querySelector('#copy'),out=document.querySelector('#out');
const key='pc.lab.v36';
let rows=[];
try { rows=JSON.parse(localStorage.getItem(key)||'[]'); } catch {}
function show() {
  out.textContent='PCLAB 36 '+JSON.stringify(rows,null,2);
  copy.disabled=!rows.length;
}
if(rows.length)show();
function add(row){
  rows.push(row);
  try{localStorage.setItem(key,JSON.stringify(rows))}catch{}
  show();
}
copy.onclick=async()=>{
  try{await navigator.clipboard.writeText(out.textContent);copy.textContent='Kopiert';}
  catch{copy.textContent='Marker og kopier teksten';}
};
start.onclick=()=>{
  rows=[];start.disabled=true;copy.textContent='Kopier resultat';
  add({type:'running',started:new Date().toISOString()});
  let w,t,done=false;
  function finish(row){
    if(done)return;
    done=true;clearTimeout(t);w?.terminate();add(row);start.disabled=false;
  }
  function watchdog(){
    clearTimeout(t);
    t=setTimeout(()=>finish({type:'timeout',hidden:document.hidden}),35000);
  }
  try{
    w=new Worker('./gpu_lab.js?v=36');
    w.onmessage=({data})=>{
      if(['error','done','lost'].includes(data.type))finish(data);
      else {add(data);watchdog();}
    };
    w.onerror=e=>finish({type:'error',message:e.message});
    watchdog();w.postMessage(1);
  }catch(e){finish({type:'error',message:String(e)});}
};