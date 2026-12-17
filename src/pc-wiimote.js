export const BUTTONS=Object.freeze({A:0x0800,B:0x0400,ONE:0x0200,TWO:0x0100,MINUS:0x1000,PLUS:0x0010,HOME:0x8000,UP:8,DOWN:4,LEFT:1,RIGHT:2});
const bits=new DataView(new ArrayBuffer(4));
const f32=v=>{bits.setFloat32(0,Number.isFinite(v)?v:0,true);return bits.getUint32(0,true)};
const clamp=v=>Math.max(-1,Math.min(1,v));
export class WiiRemote{
 constructor(buffer,offset,layout){
  if(!(buffer instanceof SharedArrayBuffer)||offset%4||layout!==1)throw Error('Unsupported Wii Remote block');
  const header=new Uint32Array(buffer,offset,8);
  if(Atomics.load(header,0)!==0x4d574150||Atomics.load(header,1)!==1||header[2]!==4||header[3]!==6176||header[4]!==32)throw Error('Invalid Wii Remote header');
  this.words=new Uint32Array(buffer,offset+32,32);this.seq=0;
 }
 connect(){Atomics.store(this.words,13,1)}
 write({buttons=0,accel=[0,0,9.80665],gyro=[0,0,0],pointer=[0,0],valid=true}={}){
  const w=this.words,seq=(Atomics.load(w,0)|1)>>>0;
  Atomics.store(w,0,seq);Atomics.store(w,2,buttons);Atomics.store(w,3,valid?1:0);
  for(let i=0;i<3;i++){Atomics.store(w,4+i,f32(accel[i]));Atomics.store(w,7+i,f32(gyro[i]))}
  Atomics.store(w,10,f32(clamp(pointer[0])));Atomics.store(w,11,f32(clamp(pointer[1])));
  Atomics.add(w,12,1);Atomics.store(w,0,(seq+1)>>>0);Atomics.store(w,1,1);
 }
 status(){return {connected:Atomics.load(this.words,19),updates:Atomics.load(this.words,16),reported:Atomics.load(this.words,21),applied:Atomics.load(this.words,17)}}
}
export function mountRemoteUI(){
 const panel=document.querySelector('#pcWiiRemote'),screen=document.querySelector('#screen'),status=document.querySelector('#pcRemoteStatus');
 if(!panel||!screen)return;
 let remote=null,enabled=true,held=new Map(),pointer=[0,0],accel=[0,0,9.80665],gyro=[0,0,0],motion=false,pressedAt=new Map(),timers=new Map();
 const state=()=>({buttons:[...held.values()].reduce((m,b)=>m|b,0),accel,gyro,pointer,valid:true});
 const write=()=>{if(enabled&&remote)remote.write(state())};
 const release=(id,immediate=false)=>{clearTimeout(timers.get(id));const remain=immediate?0:Math.max(0,140-(performance.now()-(pressedAt.get(id)||0)));const finish=()=>{held.delete(id);pressedAt.delete(id);timers.delete(id);write()};if(remain)timers.set(id,setTimeout(finish,remain));else finish()};
 const press=(id,bit)=>{clearTimeout(timers.get(id));held.set(id,bit);pressedAt.set(id,performance.now());write()};
 const clear=()=>{for(const t of timers.values())clearTimeout(t);held.clear();timers.clear();pressedAt.clear();write()};
 window.addEventListener('pc-wiimote-block',e=>{try{remote=new WiiRemote(e.detail.buffer,e.detail.offset,e.detail.layout);if(enabled){remote.connect();write()}status.textContent='Wii Remote ready'}catch(e){status.textContent=e.message}});
 window.addEventListener('pc-controller-platform',e=>{clear();enabled=!/gamecube|^gc$/i.test(e.detail||'');panel.hidden=!enabled;document.querySelector('.touch-controls').hidden=enabled;document.querySelector('#pcControllerMode').value=enabled?'wii':'gc';clear();if(enabled&&remote){remote.connect();write()}});
 document.querySelector('#pcControllerMode').addEventListener('change',e=>window.dispatchEvent(new CustomEvent('pc-controller-platform',{detail:e.target.value==='gc'?'GameCube':'Wii'})));
 for(const b of panel.querySelectorAll('[data-wii]')){
  const bit=BUTTONS[b.dataset.wii];b.addEventListener('pointerdown',e=>{e.preventDefault();b.setPointerCapture?.(e.pointerId);press(e.pointerId,bit);b.classList.add('pc-held')});
  for(const ev of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(ev,e=>{release(e.pointerId,ev==='pointercancel');b.classList.remove('pc-held')});
 }
 const aim=e=>{const r=screen.getBoundingClientRect();pointer=[clamp(2*(e.clientX-r.left)/r.width-1),clamp(1-2*(e.clientY-r.top)/r.height)];write()};
 screen.addEventListener('pointerdown',e=>{if(!enabled)return;e.preventDefault();screen.setPointerCapture?.(e.pointerId);aim(e);press(e.pointerId,BUTTONS.A)});
 screen.addEventListener('pointermove',e=>{if(enabled&&held.has(e.pointerId))aim(e)});
 for(const ev of ['pointerup','pointercancel','lostpointercapture'])screen.addEventListener(ev,e=>{if(held.has(e.pointerId))release(e.pointerId,ev==='pointercancel')});
 document.querySelector('#pcCenter').addEventListener('click',()=>{pointer=[0,0];write()});
 document.querySelector('#pcReconnect').addEventListener('click',()=>{if(remote){remote.connect();write()}});
 document.querySelector('#pcMotion').addEventListener('click',async e=>{
  try{
   if(motion){motion=false;accel=[0,0,9.80665];gyro=[0,0,0];write();e.target.textContent='Enable motion';return}
   if(typeof DeviceMotionEvent==='undefined')throw Error('Motion sensors unavailable');
   if(typeof DeviceMotionEvent.requestPermission==='function'&&await DeviceMotionEvent.requestPermission()!=='granted')throw Error('Motion permission denied');
   motion=true;e.target.textContent='Motion on (experimental)';
  }catch(err){status.textContent=err.message}
 });
 window.addEventListener('devicemotion',e=>{if(!motion||!enabled)return;const a=e.accelerationIncludingGravity,g=e.rotationRate,d=Math.PI/180;if(a&&[a.x,a.y,a.z].every(Number.isFinite))accel=[-a.x,-a.y,a.z];if(g&&[g.beta,g.gamma,g.alpha].every(Number.isFinite))gyro=[-g.beta*d,-g.gamma*d,g.alpha*d];write()});
 window.addEventListener('blur',clear);document.addEventListener('visibilitychange',()=>{if(document.hidden)clear()});
 setInterval(()=>{if(!remote||!enabled||document.hidden)return;const s=remote.status();status.textContent=s.connected?'Remote connected · '+s.updates+' polls': 'Remote connecting · '+s.updates+' polls';},1000);
 document.querySelector('.touch-controls').hidden=true;
}
