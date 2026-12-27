import {exportEditorPly} from './editor-export.mjs';
import {exportEditorProject} from './editor-project.mjs';
import {cameraPose,cameraPlaneUnits} from './math.mjs';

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
export function setupEditorUI({canvas,getRenderer,getCamera,getDrawOptions,applyScene,frameView,getAspect,notice}){
 let editor=null,enabled=false,allowFileExports=false,tool='orbit',gesture=null,savedRevision=0,savedSelection=new Uint32Array(),undoLabels=[],redoLabels=[],sourceName='Scene',sourceSynthetic=false,saveState='new',historyBase='Scene loaded',pendingSave=null,pendingPreview=null;
 const tools=[...document.querySelectorAll('.tool-button[data-tool]')];
 function sameSelection(a,b){return a.length===b.length&&a.every((id,i)=>id===b[i]);}
 function dirty(selection=editor?.selection(),stats=editor?.stats()){
  return !!editor&&(stats.revision!==savedRevision||!sameSelection(selection,savedSelection));
 }
 function reflectSaveState(changed){
  const el=$('editor-save-status');
  let state='empty',message='No project loaded.';
  if(editor){
   if(pendingSave?.editor===editor){state='saving';message='Preparing project download…';}
   else if(changed){state='dirty';message='Unsaved project changes.';}
   else if(saveState==='opened'){state='opened';message='Project opened from local file.';}
   else if(saveState==='saved'){state='saved';message='Project download started.';}
   else{state='new';message='Not yet saved as a project.';}
  }
  if(el.textContent!==message)el.textContent=message;
  el.dataset.state=state;
 }
 function filenameBase(name){return name.replace(/\.(ply|splatproject)$/i,'').replace(/[^a-z0-9_.-]+/gi,'-').slice(0,80).replace(/^[.-]+|[.-]+$/g,'')||'scene';}
 function downloadBytes(bytes,name){
  const blob=new Blob([bytes],{type:'application/octet-stream'}),url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;a.hidden=true;
  try{document.body.append(a);a.click();}
  finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
 }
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
  if(!prior.length)rows.push({text:historyBase,current:true});
  else {
   if(undoLabels.length<=6)rows.push({text:historyBase});
   prior.forEach((text,i)=>rows.push({text,current:i===prior.length-1}));
  }
  for(const text of redoLabels.slice(0,3))rows.push({text,future:true});
  const fragment=document.createDocumentFragment();
  for(const row of rows){const li=document.createElement('li');li.textContent=row.text;li.title=row.text;if(row.current){li.className='current';li.setAttribute('aria-current','step');}if(row.future)li.className='future';fragment.append(li);}
  $('editor-history').replaceChildren(fragment);
 }
 function refresh(){
  const s=editor?.stats(),selection=editor?.selection(),changed=dirty(selection,s);
  for(const key of ['visible','selected','hidden','deleted'])$('editor-'+key).textContent=number(s?.[key]);
  $('editor-dirty').hidden=!changed;reflectSaveState(changed);
  const ready=enabled&&!!s,selected=ready&&s.selected>0,filesReady=!!s&&(enabled||allowFileExports);
  $('editor-export').disabled=!filesReady;
  $('editor-save-project').disabled=!filesReady||!!pendingSave;
  // Don't begin a performance capture while async project encoding/hashing is pending.
  $('open-regression').disabled=!!pendingSave||!!pendingPreview;
  $('editor-select-all').disabled=!ready||s.selected===s.visible;
  $('editor-clear-selection').disabled=!selected;
  $('editor-frame-selection').disabled=!selected;$('editor-frame-all').disabled=!ready;
  const previewReady=ready&&!pendingPreview&&!pendingSave;
  for(const id of ['voxel-size','editor-preview-voxel','editor-fuse-voxel','outlier-radius','outlier-neighbors','editor-preview-outliers'])$(id).disabled=!previewReady;
  $('editor-preview-cancel').hidden=!pendingPreview;
  $('editor-preview-state').setAttribute('aria-busy',String(!!pendingPreview));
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
  if(s){renderHistory(s);getRenderer()?.setSelection(selection);}
 }
 function select(ids,mode='replace'){
  if(!enabled||!editor)return;
  cancelPreview('Search cancelled by a new selection.');
  try{editor.select(ids,{mode});refresh();}
  catch(error){notice(error.message||'Selection failed.',true);}
 }
 function edit(label,action){
  if(!enabled||!editor)return false;
  cancelPreview('Search cancelled before editing.');
  try{
   if(!editor.transact(action,applyScene)){notice('No changes to apply.');return false;}
   undoLabels.push(label);redoLabels=[];
   refresh();notice(label+'.');
   return true;
  }catch(error){notice(error.message||'Edit failed.',true);refresh();return false;}
 }
 function history(direction){
  if(!enabled||!editor)return;
  cancelPreview('Search cancelled before history change.');
  try {
   const changed=editor.transact(value=>direction==='undo'?value.undo():value.redo(),applyScene);
   if(!changed)return;
   if(direction==='undo')redoLabels.unshift(undoLabels.pop()||'Edit');
   else undoLabels.push(redoLabels.shift()||'Edit');
   refresh();notice(direction==='undo'?'Last edit undone.':'Edit restored.');
  }catch(error){notice(error.message||'History action failed.',true);refresh();}
 }
 function exportScene(){
  if((!enabled&&!allowFileExports)||!editor)return;
  try{
   const bytes=exportEditorPly(editor,{format:'binary'});
   downloadBytes(bytes,filenameBase(sourceName)+'-edited.ply');
   notice('Edited PLY download started. Visible splats only; native project save state unchanged.');
  }catch(error){notice(error.message||'PLY export failed.',true);}
 }
 async function saveProject(){
  if((!enabled&&!allowFileExports)||!editor||pendingSave)return;
  cancelPreview('Search cancelled before saving.');
  // Capture the revision and selection before encoding. A subsequent edit or
  // project switch must never be declared saved by this earlier download.
  const request={editor,name:sourceName,synthetic:sourceSynthetic,revision:editor.stats().revision,selection:Uint32Array.from(editor.selection())};
  pendingSave=request;refresh();
  try{
   const bytes=await exportEditorProject(request.editor,{name:request.name,synthetic:request.synthetic});
   downloadBytes(bytes,filenameBase(request.name)+'.splatproject');
   if(editor===request.editor){
    savedRevision=request.revision;savedSelection=request.selection;saveState='saved';
    notice(dirty()?'Project download started. Newer changes remain unsaved.':'Project download started. Keep the .splatproject file to reopen later.');
   }else notice('Project download started for '+request.name+'.');
  }catch(error){notice(error.message||'Could not save the native project.',true);}
  finally{if(pendingSave===request)pendingSave=null;refresh();}
 }
 function setPanel(editing){
  $('edit-inspector').hidden=!editing;$('render-inspector').hidden=editing;
  $('editor-edit-tab').setAttribute('aria-pressed',String(editing));$('editor-render-tab').setAttribute('aria-pressed',String(!editing));
 }
 for(const button of tools)button.addEventListener('click',()=>setTool(button.dataset.tool));
 $('editor-edit-tab').addEventListener('click',()=>setPanel(true));$('editor-render-tab').addEventListener('click',()=>setPanel(false));
 $('editor-select-all').addEventListener('click',()=>editor&&select(editor.snapshot().ids));
 $('editor-clear-selection').addEventListener('click',()=>select(new Uint32Array()));
 function finishPreview(job,message){
  if(pendingPreview!==job)return false;
  pendingPreview=null;clearTimeout(job.timer);job.worker.terminate();$('editor-preview-state').textContent=message;refresh();return true;
 }
 function cancelPreview(message='Search cancelled.'){
  if(pendingPreview)finishPreview(pendingPreview,message);
 }
 function startPreview(query){
  if(!enabled||!editor||pendingPreview||pendingSave)return;
  const target=editor,snapshot=target.snapshot(),positions=snapshot.scene.positions.slice(),ids=snapshot.ids.slice();
  const colors=query.kind==='voxel'?snapshot.scene.colors.slice():undefined;
  const worker=new Worker(new URL('./selection-worker.mjs',import.meta.url),{type:'module'});
  const job={worker,target,revision:target.revision,timer:null};pendingPreview=job;
  $('editor-preview-state').textContent='Searching locally…';refresh();
  job.timer=setTimeout(()=>{if(finishPreview(job,'Search timed out.'))notice('Spatial search exceeded its time limit; try smaller inputs.',true);},60000);
  worker.addEventListener('message',event=>{
   if(pendingPreview!==job)return;
   if(!enabled||editor!==target||target.revision!==job.revision){finishPreview(job,'Search cancelled; document changed.');return;}
   const result=event.data;
   if(!result?.ok||!(result.candidates instanceof Uint32Array)){
    if(finishPreview(job,'Search failed.'))notice(result?.message||'Invalid spatial preview response.',true);
    return;
   }
   try{
    const candidates=result.candidates;
    target.select(candidates);
    finishPreview(job,number(candidates.length)+' candidates found.');
    notice(query.kind==='voxel'?(candidates.length?number(candidates.length)+' thinning candidates selected; '+number(target.stats().visible-candidates.length)+' would remain. Hide to preview reduction, then undo if needed.':'No redundant centers in this voxel grid.'):(candidates.length?number(candidates.length)+' sparse centers selected; review before hiding.':'No centers fall below this neighbor threshold.'));
   }catch(error){if(finishPreview(job,'Search failed.'))notice(error.message||'Invalid spatial preview selection.',true);}
  });
  worker.addEventListener('error',event=>{event.preventDefault();if(finishPreview(job,'Search failed.'))notice('The local selection worker could not run. Check browser worker support.',true);});
  worker.addEventListener('messageerror',()=>{if(finishPreview(job,'Search failed.'))notice('The local selection worker response could not be decoded.',true);});
  try{worker.postMessage({positions,ids,colors,query},[positions.buffer,ids.buffer,...(colors?[colors.buffer]:[])]);}
  catch(error){finishPreview(job,'Search failed.');throw error;}
 }
 $('editor-preview-cancel').addEventListener('click',()=>cancelPreview());
 document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelPreview('Search cancelled in background.');});
 window.addEventListener('pagehide',()=>cancelPreview());
 $('editor-preview-voxel').addEventListener('click',()=>{
  if(!enabled||!editor)return;
  try{
   const input=$('voxel-size');
   if(!input.checkValidity()||input.value.trim()==='')throw new Error('Enter a valid voxel size.');
   startPreview({kind:'voxel',cellSize:input.valueAsNumber});
  }catch(error){notice(error.message||'Voxel preview failed.',true);}
 });
 $('editor-fuse-voxel').addEventListener('click',()=>{
  if(!enabled||!editor||pendingPreview)return;
  try{
   const input=$('voxel-size');
   if(!input.checkValidity()||!input.value.trim())throw new Error('Enter a valid voxel size.');
   if(!window.confirm('Fuse occupied cells into moment-matched Gaussians and retire redundant rows? Undo restores the exact original data.'))return;
   edit('Fuse voxel Gaussians',e=>e.fuseVoxels(input.valueAsNumber));
  }catch(error){notice(error.message||'Voxel fusion failed.',true);}
 });
 $('editor-preview-outliers').addEventListener('click',()=>{
  if(!enabled||!editor)return;
  try{
   const r=$('outlier-radius'),n=$('outlier-neighbors');
   if(!r.checkValidity()||!n.checkValidity()||!r.value.trim()||!n.value.trim())throw new Error('Enter a valid neighbor radius and minimum count.');
   startPreview({kind:'radius',radius:r.valueAsNumber,minNeighbors:n.valueAsNumber});
  }catch(error){notice(error.message||'Outlier search failed.',true);}
 });
 $('editor-frame-selection').addEventListener('click',()=>frameView(true));
 $('editor-frame-all').addEventListener('click',()=>frameView(false));
 $('editor-export').addEventListener('click',exportScene);
 $('editor-save-project').addEventListener('click',saveProject);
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
  if((!enabled&&!allowFileExports)||!editor||$('regression-dialog').open||e.defaultPrevented)return;
  const key=e.key.toLowerCase(),command=e.ctrlKey||e.metaKey;
  if(command&&key==='s'){e.preventDefault();if(!e.repeat)saveProject();return;}
  if(!enabled)return;
  if(e.target.closest?.('input,textarea,select,[contenteditable="true"]'))return;
  if(command&&key==='z'){e.preventDefault();history(e.shiftKey?'redo':'undo');}
  else if(command&&key==='y'){e.preventDefault();history('redo');}
  else if(command&&key==='a'&&document.activeElement===canvas){e.preventDefault();select(editor.snapshot().ids);}
  else if(!command&&!e.altKey&&!e.repeat&&key==='f'){e.preventDefault();frameView(!e.shiftKey&&editor.stats().selected>0);}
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
     const pose=cameraPose(camera),unit=cameraPlaneUnits(camera,canvas.clientHeight,getAspect());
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
  attach(next,name,synthetic,{openedProject=false}={}){cancelPreview();$('editor-preview-state').textContent='';editor=next;sourceName=name;sourceSynthetic=synthetic;savedRevision=editor.stats().revision;savedSelection=Uint32Array.from(editor.selection());saveState=openedProject?'opened':'new';historyBase=openedProject?'Project opened':'Scene loaded';undoLabels=[];redoLabels=[];$('editor-source-name').textContent=name;$('editor-source-name').title=name;$('editor-scene-kind').textContent=openedProject?'Native project':synthetic?'Procedural splats':'Imported PLY';setTool('orbit');refresh();},
  setEnabled(value,{allowFileExports:files=false}={}){enabled=value;allowFileExports=files;if(!value){clearGesture();cancelPreview();}refresh();},
  canReplace(){return !dirty()||window.confirm('Discard unsaved project changes and load another scene? Save the native project first if you want to keep them.');},
  isSaving(){return !!pendingSave;},
  isPreviewing(){return !!pendingPreview;},
  begin,move,end,refresh
 };
}
