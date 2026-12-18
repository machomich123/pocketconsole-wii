// Do not echo arbitrary report content, process lists, paths, UUIDs or device IDs.
export function summarize(text) {
  const s=text.trim();
  let header={}, body;
  try { body=JSON.parse(s); }
  catch {
    const n=s.indexOf('\n');
    header=JSON.parse(s.slice(0,n));
    body=JSON.parse(s.slice(n+1));
  }
  const category=name=>String(name).match(/WebKit\.(?:WebContent|Networking|GPU)|MobileSafari|Safari|MicrosoftEdge|Edge|WebContent/i)?.[0];
  const token=v=>typeof v==='string' && /^[a-z0-9_. -]{1,48}$/i.test(v)?v:undefined;
  const time=String(body.date||body.captureTime||header.timestamp||'').match(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?(?: ?[+-]\d{2}:?\d{2}|Z)?/)?.[0];
  if(Array.isArray(body.processes)){
    const page=Number(body.memoryStatus?.pageSize);
    const victims=body.processes.filter(p=>p?.reason && category(p.name)).slice(0,6)
      .map(p=>({process:category(p.name),reason:token(p.reason),
        MiB:page>0 && Number.isFinite(p.rpages)?Math.round(p.rpages*page/1048576):undefined}));
    return {time,type:'Jetsam',victims,match:victims.length>0};
  }
  const process=category(body.procName||header.app_name);
  if(!process || !(body.termination||body.exception))throw Error();
  const exc=body.exception||{},term=body.termination||{};
  const detail=JSON.stringify([exc.subtype,exc.message,term.indicator,term.reasons,body.asi]);
  const guard=detail.match(/\bGUARD_TYPE_[A-Z_]+\b/)?.[0];
  const hints=['unresponsive','watchdog','memory pressure','memory limit','exceeded memory','invalid message','GPU process','process swap','WebContent process','page cache','highwater','resource limit','hang detected'].filter(key=>detail.toLowerCase().includes(key));
  const codes=String(exc.codes||'').match(/0x[0-9a-f]{1,16}\b/gi)?.slice(0,2);
  return {time,type:'iOS',process,guard,hints,codes,signal:token(exc.signal),exception:token(body.exception?.type),
    namespace:token(body.termination?.namespace),code:typeof body.termination?.code==='number'?body.termination.code:undefined};
}
export function compareTime(time,start,end){
  if(!time || !/(Z|[+-]\d{2}:?\d{2})$/.test(time))return;
  const t=Date.parse(time.replace(' ','T').replace(/(\.\d{3})\d+/, '$1').replace(/ ?([+-]\d{2}):?(\d{2})$/, '$1:$2'));
  if(![start,end,t].every(Number.isFinite)||end<start)return;
  return {fromStartSec:Math.round((t-start)/1000),fromLastSec:Math.round((t-end)/1000),
    beforeStart:t<start};
}
function session(){
  const h=new URLSearchParams(location.hash.slice(1));
  if(h.has('start') && h.has('end'))return [Date.parse(h.get('start')),Date.parse(h.get('end'))];
  try{
    const r=JSON.parse(localStorage.getItem('pc.wiiu.run.v1'));
    const e=JSON.parse(localStorage.getItem('pc.wiiu.emergency.v1'));
    const points=Object.values(e?.started===r.started?e:r.emergency||{});
    const start=Date.parse(r.started),ms=Math.max(...points.map(x=>x?.ms||0));
    if(ms>0)return [start,start+ms];
  }catch{}
  return [];
}
if(typeof document!=='undefined'){
  const file=document.querySelector('#file'),out=document.querySelector('#out'),copy=document.querySelector('#copy');
  const [start,end]=session(),note=document.querySelector('#note');
  const interval=Number.isFinite(start)&&Number.isFinite(end)?new Date(start).toLocaleString('nb-NO')+' – '+new Date(end).toLocaleTimeString('nb-NO'):'';
  const base=interval?'Økt fram til siste logglinje · '+interval:'Ingen økt funnet i denne nettleseren.';
  note.textContent=base;
  file.onchange=async()=>{
    note.textContent=base;
    copy.hidden=true;
    file.disabled=true;
    try {
      const f=file.files[0];
      if(!f||f.size>32000000)throw Error();
      const result=summarize(await f.text());
      const timing=compareTime(result.time,start,end);
      if(timing)note.textContent=base+' · '+(timing.beforeStart?'Rapporten er fra før økten.':Math.abs(timing.fromLastSec)+' sekunder '+(timing.fromLastSec<0?'før':'etter')+' siste logglinje.');
      out.textContent='PCIOS 2 '+JSON.stringify({...result,timing},null,2);
      copy.textContent='Kopier utdrag';copy.hidden=false;
    } catch {out.textContent='Fant ingen støttet nettleser- eller Jetsam-rapport. Velg en annen .ips-fil under 32 MB.';}
    finally {file.disabled=false;}
  };
  copy.onclick=async()=>{
    try {await navigator.clipboard.writeText(out.textContent);copy.textContent='Kopiert';}
    catch {copy.textContent='Marker og kopier teksten over';}
  };
}
