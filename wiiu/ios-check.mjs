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
  return {time,type:'iOS',process,exception:token(body.exception?.type),
    namespace:token(body.termination?.namespace),code:typeof body.termination?.code==='number'?body.termination.code:undefined};
}
if(typeof document!=='undefined'){
  const file=document.querySelector('#file'),out=document.querySelector('#out'),copy=document.querySelector('#copy');
  file.onchange=async()=>{
    copy.hidden=true;
    file.disabled=true;
    try {
      const f=file.files[0];
      if(!f||f.size>32000000)throw Error();
      out.textContent='PCIOS 1 '+JSON.stringify(summarize(await f.text()),null,2);
      copy.textContent='Kopier utdrag';copy.hidden=false;
    } catch {out.textContent='Fant ingen støttet nettleser- eller Jetsam-rapport. Velg en annen .ips-fil under 32 MB.';}
    finally {file.disabled=false;}
  };
  copy.onclick=async()=>{
    try {await navigator.clipboard.writeText(out.textContent);copy.textContent='Kopiert';}
    catch {copy.textContent='Marker og kopier teksten over';}
  };
}
