// Lightweight network tap: counts XHR/fetch calls and byte volume by URL shape.
// Used only for diagnostics (see pc-gpu-telemetry memory().net).
(function(){
 if(globalThis.__pcNetTap)return;
 globalThis.__pcNetTap=true;
 const st=globalThis.__pcNetStat={xhr:0,xhrBytes:0,fetch:0,fetchBytes:0,urls:{}};
 const shape=u=>String(u||"").replace(/[a-f0-9]{12,}/gi,"#").replace(/\?.*$/,"?").slice(-80);
 try{
  const open=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(m,u){try{this.__pcU=u;}catch{}return open.apply(this,arguments);};
  const send=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send=function(){
   st.xhr++;
   try{const k="X "+shape(this.__pcU);st.urls[k]=(st.urls[k]||0)+1;}catch{}
   try{this.addEventListener("loadend",()=>{try{const r=this.response;st.xhrBytes+=(r&&(r.byteLength||r.length))||0;}catch{}});}catch{}
   return send.apply(this,arguments);
  };
 }catch{}
 const f=globalThis.fetch;
 if(typeof f==="function"){
  globalThis.fetch=function(input,init){
   st.fetch++;
   try{const u=typeof input==="string"?input:(input&&input.url)||"";const k="F "+shape(u);st.urls[k]=(st.urls[k]||0)+1;}catch{}
   const p=f.apply(this,arguments);
   try{p&&p.then&&p.then(r=>{try{const c=r.headers&&r.headers.get("content-length");if(c)st.fetchBytes+=(+c||0);}catch{}},()=>{});}catch{}
   return p;
  };
 }
})();
