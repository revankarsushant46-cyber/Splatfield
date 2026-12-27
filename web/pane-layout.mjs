// Local-only desktop pane geometry, independent of renderer and document data.
export const PANE_LIMITS=Object.freeze({leftMin:156,leftMax:400,rightMin:228,rightMax:460,centerMin:430,grips:24});
export const PANE_STORAGE_KEY='splatfield.panes.v1';
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const round=v=>Math.round(v);
export function defaultPanes(viewport){
 if(viewport>=1500)return {left:232,right:334};
 if(viewport<=1100)return {left:166,right:255};
 if(viewport<=1280)return {left:187,right:279};
 return {left:210,right:304};
}
export function parsePanePreference(raw){
 try{
  const v=JSON.parse(raw);
  if(v?.version!==1||!Number.isInteger(v.left)||!Number.isInteger(v.right)||v.left<PANE_LIMITS.leftMin||v.left>PANE_LIMITS.leftMax||v.right<PANE_LIMITS.rightMin||v.right>PANE_LIMITS.rightMax)return null;
  return {left:v.left,right:v.right};
 }catch{return null;}
}
export function paneBudget(width){
 if(!Number.isFinite(width)||width<0)throw new Error('Invalid workspace width.');
 return Math.max(PANE_LIMITS.leftMin+PANE_LIMITS.rightMin,Math.floor(width)-PANE_LIMITS.grips-PANE_LIMITS.centerMin);
}
// Resize clamps both sides proportionally to their reducible excess, keeping
// the central viewport at least centerMin when desktop width permits it.
export function constrainPanes(width,desired){
 const L=PANE_LIMITS,budget=paneBudget(width);
 let left=clamp(round(Number.isFinite(desired?.left)?desired.left:L.leftMin),L.leftMin,L.leftMax),right=clamp(round(Number.isFinite(desired?.right)?desired.right:L.rightMin),L.rightMin,L.rightMax);
 const excess=left+right-budget;
 if(excess>0){
  const leftSlack=left-L.leftMin,rightSlack=right-L.rightMin;
  const reduction=clamp(round(excess*leftSlack/(leftSlack+rightSlack)),Math.max(0,excess-rightSlack),Math.min(leftSlack,excess));
  left-=reduction;right-=excess-reduction;
 }
 return {left,right};
}
export function paneRange(width,current,side){
 if(side!=='left'&&side!=='right')throw new Error('Invalid pane side.');
 const p=constrainPanes(width,current),L=PANE_LIMITS,other=side==='left'?'right':'left';
 return {min:side==='left'?L.leftMin:L.rightMin,max:Math.min(side==='left'?L.leftMax:L.rightMax,paneBudget(width)-p[other])};
}
export function adjustPane(width,current,side,value){
 if(!Number.isFinite(value))throw new Error('Invalid pane width.');
 const p=constrainPanes(width,current),r=paneRange(width,p,side);
 return {...p,[side]:clamp(round(value),r.min,r.max)};
}

export function setupPaneLayout(workspace){
 if(!workspace)return;
 const grips={left:document.getElementById('resize-scene'),right:document.getElementById('resize-inspector')},reset=document.getElementById('reset-layout');
 const desktop=matchMedia('(min-width:901px)');
 let desired=null,current=null,drag=null;
 try{desired=parsePanePreference(localStorage.getItem(PANE_STORAGE_KEY));}catch{}
 const width=()=>{const css=getComputedStyle(workspace);return Math.max(0,workspace.clientWidth-parseFloat(css.paddingLeft||0)-parseFloat(css.paddingRight||0));};
 const defaults=()=>defaultPanes(innerWidth);
 const save=()=>{desired={...current};try{localStorage.setItem(PANE_STORAGE_KEY,JSON.stringify({version:1,...desired}));}catch{}};
 function apply(next){
  current=next;workspace.style.setProperty('--pane-left',next.left+'px');workspace.style.setProperty('--pane-right',next.right+'px');
  for(const side of ['left','right']){
   const grip=grips[side],r=paneRange(width(),next,side);
   grip.setAttribute('aria-valuemin',String(r.min));grip.setAttribute('aria-valuemax',String(r.max));grip.setAttribute('aria-valuenow',String(next[side]));
   grip.setAttribute('aria-valuetext',(side==='left'?'Scene rail: ':'Inspector: ')+next[side]+' pixels');
  }
 }
 function stopDrag(cancelled=false){
  if(!drag)return;
  const g=drag;drag=null;cancelAnimationFrame(g.frame);workspace.classList.remove('pane-dragging');
  if(cancelled){desired=g.desired;apply(constrainPanes(width(),g.start));}
  else save();
  if(grips[g.side].hasPointerCapture(g.pointer))grips[g.side].releasePointerCapture(g.pointer);
 }
 function reflow(){
  if(!desktop.matches){
   if(drag)stopDrag(true);
   for(const grip of Object.values(grips))grip.hidden=true;
   reset.hidden=true;workspace.style.removeProperty('--pane-left');workspace.style.removeProperty('--pane-right');return;
  }
  for(const grip of Object.values(grips))grip.hidden=false;
  reset.hidden=false;
  if(!drag)apply(constrainPanes(width(),desired??defaults()));
  else apply(constrainPanes(width(),current));
 }
 function moveAt(clientX){
  if(!drag||!desktop.matches)return;
  const g=drag,direction=g.side==='left'?1:-1;
  apply(adjustPane(width(),g.start,g.side,g.start[g.side]+direction*(clientX-g.startX)));
 }
 for(const side of ['left','right']){
  const grip=grips[side];
  grip.addEventListener('pointerdown',event=>{
   if(!desktop.matches||event.button!==0||drag||!current)return;
   event.preventDefault();grip.focus({preventScroll:true});grip.setPointerCapture(event.pointerId);
   drag={side,pointer:event.pointerId,startX:event.clientX,start:{...current},desired,frame:0,x:event.clientX};
   workspace.classList.add('pane-dragging');
  });
  grip.addEventListener('pointermove',event=>{
   if(!drag||drag.pointer!==event.pointerId||drag.side!==side)return;
   drag.x=event.clientX;
   if(!drag.frame)drag.frame=requestAnimationFrame(()=>{if(!drag)return;drag.frame=0;moveAt(drag.x);});
  });
  grip.addEventListener('pointerup',event=>{if(drag?.pointer===event.pointerId&&drag.side===side){moveAt(event.clientX);stopDrag();}});
  for(const ev of ['pointercancel','lostpointercapture'])grip.addEventListener(ev,event=>{if(drag?.pointer===event.pointerId&&drag.side===side)stopDrag(true);});
  grip.addEventListener('keydown',event=>{
   if(!desktop.matches||!current||drag||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
   event.preventDefault();const r=paneRange(width(),current,side);
   const direction=side==='left'?1:-1,step=event.shiftKey?40:10;
   const next=event.key==='Home'?r.min:event.key==='End'?r.max:current[side]+direction*(event.key==='ArrowRight'?step:-step);
   apply(adjustPane(width(),current,side,next));save();
  });
 }
 reset.addEventListener('click',()=>{if(drag)stopDrag(true);desired=null;try{localStorage.removeItem(PANE_STORAGE_KEY);}catch{}reflow();});
 const observer=new ResizeObserver(reflow);observer.observe(workspace);desktop.addEventListener('change',reflow);window.addEventListener('resize',reflow,{passive:true});reflow();
 return {dispose(){observer.disconnect();desktop.removeEventListener('change',reflow);window.removeEventListener('resize',reflow);}};
}
