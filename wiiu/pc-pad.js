const keys={left:'ArrowLeft',right:'ArrowRight',up:'ArrowUp',down:'ArrowDown',A:'KeyX',B:'KeyZ',X:'KeyS',Y:'KeyA',L:'KeyQ',R:'KeyE',ZL:'Digit1',ZR:'Digit3',plus:'Enter',minus:'Backspace',home:'Home'};
export function bindMobilePad(input){
 const panel=document.getElementById('pcPad');const held=new Map();const actions=new Map();
 const release=id=>{const key=held.get(id);if(!key)return;held.delete(id);const action=actions.get(id);actions.delete(id);if(![...held.values()].includes(key)){input.input(key,false);window.pcRunInput?.(action,false)}};
 const all=()=>{for(const id of [...held.keys()])release(id);for(const b of panel.querySelectorAll('.held'))b.classList.remove('held')};
 for(const button of panel.querySelectorAll('[data-pad]')){
  const key=keys[button.dataset.pad];if(!key)continue;
  button.addEventListener('pointerdown',e=>{e.preventDefault();if(!input.module)return;button.setPointerCapture?.(e.pointerId);held.set(e.pointerId,key);actions.set(e.pointerId,button.dataset.pad);input.input(key,true);window.pcRunInput?.(button.dataset.pad,true);button.classList.add('held')});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,e=>{release(e.pointerId);button.classList.remove('held')});
 }
 window.addEventListener('blur',all);document.addEventListener('visibilitychange',()=>{if(document.hidden)all()});
 document.getElementById('pcPadToggle').addEventListener('click',e=>{all();panel.hidden=!panel.hidden;e.currentTarget.textContent=panel.hidden?'Show controls':'Hide controls'});
 const autoBtn=document.getElementById('autoDriveBtn');
 if(autoBtn){
  const q=new URLSearchParams(location.search);
  const aiOn=q.has('p1ai')||(q.has('racejit')&&!q.has('nop1ai'));
  autoBtn.textContent=aiOn?'AI: På':'AI: Av';
  autoBtn.setAttribute('aria-pressed',aiOn?'true':'false');
  autoBtn.style.background=aiOn?'#2e7d32':'';
  autoBtn.addEventListener('click',()=>{
   const u=new URL(location.href);
   if(aiOn){u.searchParams.delete('p1ai');u.searchParams.set('nop1ai','1')}
   else{u.searchParams.delete('nop1ai');u.searchParams.set('p1ai','1')}
   location.href=u.toString();
  });
 }
}
