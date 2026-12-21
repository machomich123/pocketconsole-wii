const repo="machomich123/pocketconsole-logs";
export async function archive(token,data,signal){
 async function api(path,options={}){
  const r=await fetch("https://api.github.com/repos/"+repo+path,{
   credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal,
   headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json",...(options.body?{"Content-Type":"application/json"}:{})},...options
  });
  if(!r.ok)throw Error(String(r.status));
  return r.json();
 }
 const info=await api("");
 if(info.private!==true||info.full_name!==repo)throw Error("private");
 const json=JSON.stringify(data,(_,v)=>typeof v==="string"?v.replace(/github_pat_[\w]+|https?:\/\/\S+|(?:\/opfs\/|\/game\/)\S+|(?<!\S)\S+\.wua\b/gi,"[local]"):v);
 const bytes=new TextEncoder().encode(json);
 let binary="";
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 const content=btoa(binary),id=crypto.randomUUID();
 const path="runs/"+id+".json";
 const saved=await api("/contents/"+path,{method:"PUT",body:JSON.stringify({message:"Diagnostic "+id.slice(0,8),content})});
 if(saved.content?.path!==path||!saved.commit?.sha||! /^[0-9a-f]{40,64}$/.test(saved.content.sha))throw Error("receipt");
 const copy=await api("/git/blobs/"+saved.content.sha);
 if(copy.encoding!=="base64"||copy.content.replace(/\s/g,"")!==content)throw Error("readback");
 return id.slice(0,8);
}
export function setupUpload(button,read){
 const key="pc.logs.github.v1",status=document.querySelector("#pcUploadStatus");
 const panel=document.querySelector("#pcGH"),input=document.querySelector("#pcToken");
 let token="",busy=false;
 if(location.hash.startsWith("#upload="))history.replaceState(history.state,"",location.pathname+location.search);
 try{localStorage.removeItem("pc.inbox.v1");token=localStorage.getItem(key)||""}catch{}
 const reset=()=>{
  button.textContent="Last opp logg";
  status.textContent=token?"Privat GitHub · klar":"Koble til privat GitHub";
 };
 reset();
 document.querySelector("#pcSaveToken").onclick=()=>{
  const value=input.value.trim();
  if(!/^github_pat_[\w]{20,}$/.test(value)){status.textContent="Bruk en finmasket GitHub-nøkkel.";return}
  try{
   localStorage.removeItem(key);
   if(document.querySelector("#pcRemember").checked)localStorage.setItem(key,value);
  }catch{status.textContent="Kunne ikke lagre. Fjern krysset og prøv igjen.";return}
  token=value;input.value="";panel.open=false;reset();
 };
 document.querySelector("#pcForget").onclick=()=>{
  token=input.value="";
  try{localStorage.removeItem(key)}catch{status.textContent="Slett nettstedsdata for å fjerne nøkkelen.";return}
  reset();
 };
 button.onclick=async()=>{
  if(busy)return;
  if(!token){panel.open=true;input.focus();return}
  const data=read();
  if(!data.run){status.textContent="Ingen spilløkt er lagret.";return}
  busy=button.disabled=true;
  button.textContent="Laster opp…";
  status.textContent="V"+data.run.build+" · venter på GitHub";
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),26000);
  try{
   const id=await archive(token,data,ctrl.signal);
   button.textContent="✓ Lagret på GitHub";
   status.textContent="V"+data.run.build+" · "+id+" · Skriv «sjekk loggen»";
  }catch(e){
   button.textContent="Prøv igjen";
   status.textContent="Ikke bekreftet. "+(["401","403","404","private"].includes(e.message)?"Sjekk nøkkel og tilgang til privat loggrepo.":"Prøv igjen eller bruk Details.");
  }finally{
   clearTimeout(timer);busy=button.disabled=false;
   if(read().run?.started!==data.run.started)reset();
  }
 };
 return reset;
}
