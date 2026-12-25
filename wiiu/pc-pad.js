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
  let autoOn=false,autoTimer=null,autoTick=0;
  const setKey=(k,v)=>{if(input.module)input.input(k,v)};
  const stopAuto=()=>{
   if(autoTimer){clearInterval(autoTimer);autoTimer=null}
   autoOn=false;autoBtn.textContent='Auto: Av';autoBtn.setAttribute('aria-pressed','false');autoBtn.style.background='';
   setKey('KeyX',false);setKey('ArrowLeft',false);setKey('ArrowRight',false);setKey('Digit1',false);
  };
  const startAuto=()=>{
   if(autoOn)return;autoOn=true;autoTick=0;
   autoBtn.textContent='Auto: På';autoBtn.setAttribute('aria-pressed','true');autoBtn.style.background='#2e7d32';
   setKey('KeyX',true);
   autoTimer=setInterval(()=>{
    if(!autoOn||!input.module)return;
    setKey('KeyX',true);
    const phase=autoTick%16;
    setKey('ArrowLeft',phase===4);
    setKey('ArrowRight',phase===12);
    setKey('Digit1',autoTick%12===0);
    if(autoTick%12===1)setKey('Digit1',false);
    autoTick++;
   },350);
  };
  autoBtn.addEventListener('click',()=>autoOn?stopAuto():startAuto());
  window.addEventListener('blur',stopAuto);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAuto()});
  if(new URLSearchParams(location.search).has('autodrive')){
   const wait=setInterval(()=>{if(input.module){clearInterval(wait);startAuto()}},1000);
  }
 }
}
