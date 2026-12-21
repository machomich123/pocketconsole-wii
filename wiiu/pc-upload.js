export function setupUpload(button,read){
 const storage="pc.inbox.v1",hash=new URLSearchParams(location.hash.slice(1));
 let target=hash.get("upload");
 const valid=/^([a-z0-9-]{5,60})\.([A-Za-z0-9_-]{43})$/;
 if(target){
  history.replaceState(history.state,"",location.pathname+location.search);
  if(valid.test(target))try{localStorage.setItem(storage,target)}catch{}
 }else try{target=localStorage.getItem(storage)}catch{}
 const match=valid.exec(target);
 const status=document.querySelector("#pcUploadStatus");
 const reset=()=>{
  button.textContent="Last opp logg";
  status.textContent=match?"Privat GitHub via PC og localhost.run":"Åpne privat PC-lenke for opplasting";
 };
 reset();
 let busy=false;
 button.onclick=async()=>{
  if(busy)return;
  if(!match){status.textContent="Åpne den private lenken fra PC-en først.";return}
  const data=read();
  if(!data.run){status.textContent="Ingen spilløkt er lagret.";return}
  busy=button.disabled=true;
  button.textContent="Laster opp…";
  status.textContent="V"+data.run.build+" · venter på GitHub";
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),26000);
  try{
   const key=await crypto.subtle.importKey("raw",Uint8Array.from(atob(match[2].replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0)),"AES-GCM",false,["encrypt","decrypt"]);
   const json=JSON.stringify(data,(_,v)=>typeof v==="string"?v.replace(/https?:\/\/\S+|(?:\/opfs\/|\/game\/)\S+|\S+\.wua\b/gi,"[local]"):v);
   const zip=await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const body=new Blob([iv,await crypto.subtle.encrypt({name:"AES-GCM",iv},key,zip)],{type:"text/plain"});
   const r=await fetch("https://"+match[1]+".app.lhr.life/github",{method:"POST",body,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",signal:ctrl.signal});
   if(!r.ok)throw Error();
   const receipt=new Uint8Array(await r.arrayBuffer());
   if(receipt.length!==40)throw Error();
   const ack=new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:receipt.slice(0,12),additionalData:new TextEncoder().encode("github-v1")},key,receipt.slice(12)));
   if(!iv.every((v,i)=>ack[i]===v))throw Error();
   button.textContent="✓ Lagret på GitHub";
   status.textContent="V"+data.run.build+" · "+Array.from(iv.slice(0,4),x=>x.toString(16).padStart(2,"0")).join("")+" · Skriv «sjekk loggen»";
  }catch{
   button.textContent="Prøv igjen";
   status.textContent="Ikke bekreftet. Sjekk PC og nett eller bruk Details.";
  }finally{
   clearTimeout(timer);busy=button.disabled=false;
   if(read().run?.started!==data.run.started)reset();
  }
 };
 return reset;
}
