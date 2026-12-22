import {setupUpload} from "./pc-upload.js?v=105";
const start=document.querySelector("#start");
const cancel=document.querySelector("#cancel");
const upload=document.querySelector("#upload");
const copy=document.querySelector("#copy");
const out=document.querySelector("#out");
const summary=document.querySelector("#summary");
const key="pc.lab.v105";
let run=null,stop=null;
try{run=JSON.parse(localStorage.getItem(key)||localStorage.getItem("pc.lab.v104")||"null");}catch{}
if(run?.state==="running")run.state="interrupted";

function show(){
  const running=run?.state==="running";
  start.disabled=running;
  cancel.disabled=!running;
  upload.disabled=!run||running;
  copy.disabled=!run;
  const last=run?.rows.at(-1);
  const labels={textures:"Teksturer",pipelines:"Pipelines",draw:"Tegning",mixed:"Samlet belastning",paced:"Samlet belastning med pauser",adapter:"Klargjør GPU",sustained:"Langtest med teksturer og bilder"};
  summary.textContent=running?(labels[last?.mode]||"Måler worker-respons"):
    ({done:"Test ferdig. Loggen er klar.",interrupted:"Testen ble avbrutt. Delresultatet er klart.",stopped:"Testen er stoppet. Delresultatet er klart.",error:"Testen feilet. Loggen er klar.",timeout:"Testen nådde tidsgrensen. Loggen er klar.",lost:"GPU-en ble utilgjengelig. Loggen er klar."}[run?.state]||"Klar");
  out.textContent=run?JSON.stringify(run,null,2):"";
}
function add(row){
  run.rows.push({...row,ms:Math.round(performance.now()-run.base)});
  if(run.rows.length>128)run.rows.shift();
  try{localStorage.setItem(key,JSON.stringify(run));}catch{}
  show();
}
const resetUpload=setupUpload(upload,()=>({schema:1,run:run?{...run}:null}));
show();
copy.onclick=async()=>{
  try{await navigator.clipboard.writeText(out.textContent);copy.textContent="Kopiert";}
  catch{copy.textContent="Marker og kopier resultatet";}
};
cancel.onclick=()=>stop?.({type:"stopped"});
start.onclick=()=>{
  if(stop)return;
  run={build:"105",kind:"gpu-lab",started:new Date().toISOString(),state:"running",base:performance.now(),rows:[]};
  resetUpload();
  add({type:"running",device:{browser:navigator.userAgent,dpr:devicePixelRatio,width:screen.width,height:screen.height,isolated:crossOriginIsolated}});
  let worker,timer,done=false;
  const deadline=setTimeout(()=>finish({type:"timeout"}),105000);
  function finish(row){
    if(done)return;
    done=true;
    clearTimeout(timer);
    clearTimeout(deadline);
    worker?.terminate();
    stop=null;
    run.state=row.type;
    add(row);
  }
  function watchdog(){
    clearTimeout(timer);
    timer=setTimeout(()=>finish({type:"timeout",hidden:document.hidden}),35000);
  }
  stop=finish;
  try{
    worker=new Worker("./gpu_lab.js?v=105");
    worker.onmessage=({data})=>{
      if(["error","done","lost"].includes(data.type))finish(data);
      else if(!done){add(data);watchdog();}
    };
    worker.onerror=e=>finish({type:"error",message:e.message});
    watchdog();
    worker.postMessage(1);
  }catch(e){finish({type:"error",message:String(e)});}
};
