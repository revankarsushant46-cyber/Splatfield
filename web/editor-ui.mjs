import {exportEditorPly} from './editor-export.mjs';
import {cameraPose} from './math.mjs';

const $=id=>document.getElementById(id);
const number=n=>Number.isFinite(n)?n.toLocaleString('en-US'):'—';
const TOOL_COPY={
 orbit:'Drag to orbit · Shift-drag to pan',
 select:'Click a rendered splat · Shift adds',
 box:'Drag a rectangle · Shift adds · Alt removes',
 move:'Drag selected splats in the camera plane; release to apply'
};
function selectionMode(e){return e.altKey?'subtract':e.ctrlKey||e.metaKey?'toggle':e.shiftKey?'add':'replace';}
function vector(type){
 return ['x','y','z'].map(axis=>{
  const input=$('edit-'+type+'-'+axis);
  if(!input.checkValidity()||input.value.trim()===''||!Number.isFinite(input.valueAsNumber))throw new Error('Enter three valid numeric values.');
  return input.valueAsNumber;
 });
}
export function setupEditorUI({canvas,getRenderer,getCamera,getDrawOptions,applyScene,notice}){
 let editor=null,enabled=false,tool='orbit',gesture=null,savedRevision=0,undoLabels=[],redoLabels=[],sourceName='Scene';
 const tools=[...document.querySelectorAll('.tool-button[data-tool]')];
 function dirty(){return !!editor&&editor.stats().revision!==savedRevision;}
 function clearGesture(){
  gesture=null;$('editor-marquee').hidden=true;$('editor-move-line').setAttribute('d','');
 }
 function setTool(next){
  if(next!=='orbit'&&!enabled)return;
  if(next==='move'&&!editor?.stats().selected)return;
  clearGesture();tool=next;canvas.dataset.tool=tool;
  for(const b of tools)b.setAttribute('aria-pressed',String(b.dataset.tool===tool));
  $('editor-status').textContent=TOOL_COPY[tool];
  canvas.setAttribute('aria-label','Interactive 3D scene. '+TOOL_COPY[tool]+'. Scroll to zoom; use Orbit mode to navigate.');
 }
 function renderHistory(stats){
  undoLabels=undoLabels.slice(-stats.undoDepth||undoLabels.length);
  if(!stats.undoDepth)undoLabels=[];
  redoLabels=redoLabels.slice(0,stats.redoDepth);
  const rows=[];
  const prior=undoLabels.slice(-6);
  if(!prior.length)rows.push({text:'Scene loaded',current:true});
  else {
   if(undoLabels.length<=6)rows.push({text:'Scene loaded'});
   prior.forEach((text,i)=>rows.push({text,current:i===prior.length-1}));
  }
  for(const text of redoLabels.slice(0,3))rows.push({text,future:true});
  const fragment=document.createDocumentFragment();
  for(const row of rows){const li=document.createElement('li');li.textContent=row.text;li.title=row.text;if(row.current){li.className='current';li.setAttribute('aria-current','step');}if(row.future)li.className='future';fragment.append(li);}
  $('editor-history').replaceChildren(fragment);
 }
 function refresh(){
  const s=editor?.stats();
  for(const key of ['visible','selected','hidden','deleted'])$('editor-'+key).textContent=number(s?.[key]);
  $('editor-dirty').hidden=!dirty();
  const ready=enabled&&!!s,selected=ready&&s.selected>0;
  $('editor-export').disabled=!ready;
  $('editor-select-all').disabled=!ready||s.selected===s.visible;
  $('editor-clear-selection').disabled=!selected;
  $('editor-transform').disabled=!selected;
  $('editor-appearance').disabled=!selected;
  $('editor-hide').disabled=!selected||s.selected>=s.visible;
  $('editor-delete').disabled=!selected||s.selected>=s.visible;
  $('editor-show-all').disabled=!ready||!s.hidden;
  $('editor-undo').disabled=!ready||!s.canUndo;$('editor-redo').disabled=!ready||!s.canRedo;
  for(const b of tools)b.disabled=b.dataset.tool==='orbit'?!ready:!ready||b.dataset.tool==='move'&&!selected;
  if(!selected&&tool==='move')setTool('orbit');
  $('editor-selection-hint').textContent=!ready?'A ready WebGL2 scene is required.':selected?number(s.selected)+' splats selected. Shift adds, Alt removes.':'Choose Select or Box in the viewport to isolate splats.';
  $('transform-help').textContent=selected?'Relative translation; rotation and scaling use the selection centroid.':'Select splats in the viewport to edit their position, orientation and size.';
  if(s){renderHistory(s);getRenderer()?.setSelection(editor.selection());}
 }
 function select(ids,mode='replace'){
  if(!enabled||!editor)return;
  try{editor.select(ids,{mode});refresh();}
  catch(error){notice(error.message||'Selection failed.',true);}
 }
 function edit(label,action){
  if(!enabled||!editor)return false;
  try{
   if(!action(editor)){notice('No changes to apply.');return false;}
   undoLabels.push(label);redoLabels=[];
   applyScene(editor.snapshot(),editor.selection());refresh();notice(label+'.');
   return true;
  }catch(error){notice(error.message||'Edit failed.',true);refresh();return false;}
 }
 function history(direction){
  if(!enabled||!editor)return;
  try {
   const changed=direction==='undo'?editor.undo():editor.redo();
   if(!changed)return;
   if(direction==='undo')redoLabels.unshift(undoLabels.pop()||'Edit');
   else undoLabels.push(redoLabels.shift()||'Edit');
   applyScene(editor.snapshot(),editor.selection());refresh();notice(direction==='undo'?'Last edit undone.':'Edit restored.');
  }catch(error){notice(error.message||'History action failed.',true);refresh();}
 }
 function exportScene(){
  if(!enabled||!editor)return;
  try{
   const bytes=exportEditorPly(editor,{format:'binary'});
   const blob=new Blob([bytes],{type:'application/octet-stream'}),url=URL.createObjectURL(blob);
   const button=document.createElement('a');button.href=url;button.download=(sourceName.replace(/\.ply$/i,'').replace(/[^a-z0-9_.-]+/gi,'-').slice(0,80)||'scene')+'-edited.ply';button.hidden=true;
   document.body.append(button);button.click();button.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
   savedRevision=editor.stats().revision;refresh();notice('Edited PLY download started. Visible splats only.');
  }catch(error){notice(error.message||'PLY export failed.',true);}
 }
 function setPanel(editing){
  $('edit-inspector').hidden=!editing;$('render-inspector').hidden=editing;
  $('editor-edit-tab').setAttribute('aria-pressed',String(editing));$('editor-render-tab').setAttribute('aria-pressed',String(!editing));
 }
 for(const button of tools)button.addEventListener('click',()=>setTool(button.dataset.tool));
 $('editor-edit-tab').addEventListener('click',()=>setPanel(true));$('editor-render-tab').addEventListener('click',()=>setPanel(false));
 $('editor-select-all').addEventListener('click',()=>editor&&select(editor.snapshot().ids));
 $('editor-clear-selection').addEventListener('click',()=>select(new Uint32Array()));
 $('editor-export').addEventListener('click',exportScene);
 $('editor-undo').addEventListener('click',()=>history('undo'));$('editor-redo').addEventListener('click',()=>history('redo'));
 $('editor-hide').addEventListener('click',()=>edit('Hide selection',e=>e.hide()));
 $('editor-show-all').addEventListener('click',()=>edit('Show hidden splats',e=>e.showAll()));
 $('editor-delete').addEventListener('click',()=>edit('Delete selection',e=>e.delete()));
 for(const [type,label] of [['translate','Move selection'],['rotate','Rotate selection'],['scale','Scale selection']]){
  $('edit-'+type).addEventListener('click',()=>{
   try{const v=vector(type);if(edit(label+' ('+v.join(', ')+')',e=>e[type](v)))for(const axis of ['x','y','z'])$('edit-'+type+'-'+axis).value=type==='scale'?'1':'0';}
   catch(error){notice(error.message,true);}
  });
 }
 $('edit-recolor').addEventListener('click',()=>{
  const value=$('edit-color').value;
  edit('Color selection '+value,e=>e.recolor([1,3,5].map(offset=>parseInt(value.slice(offset,offset+2),16))));
 });
 $('edit-opacity').addEventListener('input',()=>{$('editor-opacity-value').textContent=Math.round(Number($('edit-opacity').value)/255*100)+'%';});
 $('edit-set-opacity').addEventListener('click',()=>edit('Set opacity '+$('editor-opacity-value').textContent,e=>e.setOpacity(Number($('edit-opacity').value))));
 document.addEventListener('keydown',e=>{
  if(!enabled||!editor||$('regression-dialog').open||e.defaultPrevented||e.target.closest?.('input,textarea,select,[contenteditable="true"]'))return;
  const key=e.key.toLowerCase(),command=e.ctrlKey||e.metaKey;
  if(command&&key==='z'){e.preventDefault();history(e.shiftKey?'redo':'undo');}
  else if(command&&key==='y'){e.preventDefault();history('redo');}
  else if(command&&key==='a'&&document.activeElement===canvas){e.preventDefault();select(editor.snapshot().ids);}
  else if(!command&&!e.altKey&&!e.repeat&&['v','s','b','g'].includes(key)){e.preventDefault();setTool({v:'orbit',s:'select',b:'box',g:'move'}[key]);}
  else if(!command&&key==='escape'){clearGesture();select(new Uint32Array());}
  else if(!command&&key==='delete'&&document.activeElement===canvas&&!$('editor-delete').disabled){e.preventDefault();$('editor-delete').click();}
 });
 window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}});
 function point(e){
  const r=canvas.getBoundingClientRect();
  return {x:Math.max(0,Math.min(r.width,e.clientX-r.left)),y:Math.max(0,Math.min(r.height,e.clientY-r.top))};
 }
 function begin(e){
  if(!enabled||!editor||tool==='orbit'||e.button!==0||!e.isPrimary)return false;
  const p=point(e);gesture={id:e.pointerId,tool,start:p,end:p,mode:selectionMode(e)};
  if(tool==='box'||tool==='move'){
   const r=$('editor-marquee-rect');
   r.setAttribute('width','0');r.setAttribute('height','0');$('editor-move-line').setAttribute('d','');$('editor-marquee').hidden=false;
  }
  return true;
 }
 function move(e){
  if(!gesture||gesture.id!==e.pointerId)return false;
  const p=point(e);gesture.end=p;
  if(gesture.tool==='box'){
   const a=gesture.start,r=$('editor-marquee-rect');
   r.setAttribute('x',Math.min(a.x,p.x));r.setAttribute('y',Math.min(a.y,p.y));r.setAttribute('width',Math.abs(p.x-a.x));r.setAttribute('height',Math.abs(p.y-a.y));
  }else if(gesture.tool==='move'){
   const a=gesture.start;$('editor-move-line').setAttribute('d','M '+a.x+' '+a.y+' L '+p.x+' '+p.y);
  }
  return true;
 }
 function end(e,cancelled=false){
  if(!gesture||gesture.id!==e.pointerId)return false;
  const g=gesture,p=point(e),dx=p.x-g.start.x,dy=p.y-g.start.y;clearGesture();
  if(cancelled)return true;
  try{
   const renderer=getRenderer(),camera=getCamera(),opts=getDrawOptions();
   if(g.tool==='move'){
    if(Math.hypot(dx,dy)>3){
     // Camera-target-plane motion, one undoable operation on release.
     const pose=cameraPose(camera),unit=camera.distance*2*Math.tan(Math.PI/8)/Math.max(canvas.clientHeight,1);
     edit('Move selection in view',e=>e.translate(pose.right.map((v,i)=>unit*(v*dx-pose.up[i]*dy))));
    }
   }else if(g.tool==='box'&&Math.hypot(dx,dy)>3){
    select(renderer.pickRectangle(camera,{...opts,x0:g.start.x,y0:g.start.y,x1:p.x,y1:p.y}),g.mode);
   }else if(Math.hypot(dx,dy)<=4){
    const id=renderer.pick(camera,{...opts,x:p.x,y:p.y});
    select(id===null||id===undefined?new Uint32Array():Uint32Array.of(id),g.mode);
   }
  }catch(error){notice(error.message||'Could not select in this view.',true);}
  return true;
 }
 return {
  attach(next,name,synthetic){editor=next;sourceName=name;savedRevision=editor.stats().revision;undoLabels=[];redoLabels=[];$('editor-source-name').textContent=name;$('editor-source-name').title=name;$('editor-scene-kind').textContent=synthetic?'Procedural splats':'Imported PLY';setTool('orbit');refresh();},
  setEnabled(value){enabled=value;if(!value)clearGesture();refresh();},
  canReplace(){return !dirty()||window.confirm('Discard unsaved edits and load another scene? Export an edited PLY first if you want to keep them.');},
  begin,move,end,refresh
 };
}
