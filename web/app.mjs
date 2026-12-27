import {buildAtriumScene} from './scene.mjs';
import {defaultCamera,orbit,pan,zoom,clamp,cameraPose,frameScene} from './math.mjs';
import {SplatRenderer,viewportSize,restoreDocumentRenderer} from './renderer.mjs';
import {parsePly,MAX_PLY_BYTES} from './ply.mjs';
import {captureRegression,sceneFingerprint} from './regression-capture.mjs';
import {setupRegressionLab} from './regression-ui.mjs';
import {SceneEditor} from './editor.mjs';
import {importEditorProject,MAX_PROJECT_BYTES} from './editor-project.mjs';
import {setupEditorUI} from './editor-ui.mjs';
import {setupPaneLayout} from './pane-layout.mjs';
const $=id=>document.getElementById(id);
const smallScreen=matchMedia('(max-width: 560px)').matches;
const state={scene:null,editor:null,sourceFingerprint:null,renderer:null,camera:defaultCamera(),density:smallScreen?.27:.39,footprint:1.15,scale:smallScreen?.60:.85,quality:smallScreen?'eco':'balanced',rawPoints:false,auto:false,overlay:true,frame:0,loadTicket:0,failed:false,lastTime:0,fps:0,interval:0,cpu:0,samples:[],lastStats:0,active:false,pointers:new Map(),capturing:false,contextLost:false,restorePending:false};
const canvas=$('scene-canvas'),qualityScales={eco:.60,balanced:.85,native:1};
let noticeTimer,regression=null,editorUI=null;
const fmt=n=>Number.isFinite(n)?Math.round(n).toLocaleString('en-US'):'—';
const byte=(n)=>Number.isFinite(n)?(n/(1024*1024)).toFixed(2)+' MiB':'—';
function notice(message,error=false){clearTimeout(noticeTimer);const el=$('notice');el.textContent=message;el.hidden=false;el.classList.toggle('error',error);if(!error)noticeTimer=setTimeout(()=>{el.hidden=true;},4500);}
function setGpu(text,error=false){$('gpu-state').lastChild.textContent=' '+text;$('gpu-state').classList.toggle('error',error);}
function setInteractive(enabled){$('import-ply').disabled=!enabled;$('import-project').disabled=!enabled;$('load-scene').disabled=!enabled;for(const id of ['density','footprint','orbit-toggle','overlay-toggle','reset-camera'])$(id).disabled=!enabled;for(const b of document.querySelectorAll('#quality button,#mode button'))b.disabled=!enabled;editorUI?.setEnabled(enabled,{allowFileExports:state.failed&&!!state.editor&&!state.capturing});regression?.refresh();}
function resetStats(){state.lastTime=0;state.fps=state.interval=state.cpu=0;state.samples=[];state.lastStats=0;$('fps-line').setAttribute('points','');}
function fail(message,title='WebGL2 unavailable'){
 regression?.cancel();state.failed=true;state.auto=false;$('orbit-toggle').setAttribute('aria-pressed','false');cancelAnimationFrame(state.frame);state.frame=0;state.active=false;setInteractive(false);
 $('loading').hidden=true;$('fallback').hidden=false;$('fallback-title').textContent=title;
 const reference=$('fallback').querySelector('img');reference.hidden=!!state.editor;
 $('fallback-message').textContent=message+(state.editor?' The local project remains in memory. Save Project or Export PLY before reloading.':' Static CPU reference shown; it is not a live render.');
 $('renderer-label').textContent='Unavailable';setGpu('Renderer unavailable',true);
 for(const id of ['fps','frame-ms','cpu-ms','active-points','buffer-size','resolution'])$(id).textContent='—';$('viewport-size').textContent='— × —';
}
function syncControls(){
 $('density').value=Math.round(state.density*100);$('density-value').textContent=Math.round(state.density*100)+'%';
 $('footprint').value=Math.round(state.footprint*100);$('footprint-value').textContent=state.footprint.toFixed(2)+'×';
 for(const b of $('quality').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.quality===state.quality));
 for(const b of $('mode').querySelectorAll('button'))b.setAttribute('aria-pressed',String((b.dataset.mode==='points')===state.rawPoints));
 $('quality-caption').textContent=qualityScales[state.quality].toFixed(2)+'× render scale · capped for GPU load';
 $('mode-display').textContent=state.rawPoints?'Raw point centers':state.scene?.covariance?'Anisotropic Gaussians':'Gaussian splats';
 $('orbit-toggle').setAttribute('aria-pressed',String(state.auto));$('overlay-toggle').setAttribute('aria-pressed',String(state.overlay));$('view-overlay').hidden=!state.overlay;
}
function resetView(){
 state.camera=defaultCamera();
 if(state.scene?.format){state.camera.target=[0,0,0];state.camera.distance=10.6;}
}
function installScene(scene,name,synthetic=true){
 installEditor(new SceneEditor(scene),name,synthetic);
}
function installEditor(nextEditor,name,synthetic=true,{openedProject=false}={}){
 const snapshot=nextEditor.snapshot(),scene=snapshot.scene,density=scene.count<=1000?1:state.density;
 // Renderer installation is transactional with respect to its old textures.
 // Do not replace the active document until the new visible scene is uploaded.
 state.renderer?.setScene(scene,density,snapshot.ids);
 state.density=density;state.scene=scene;state.editor=nextEditor;
 state.sourceFingerprint=sceneFingerprint(nextEditor.sourceSnapshot()).catch(()=>null);
 state.failed=false;resetView();
 $('scene-title').textContent=name;
 $('scene-subtitle').textContent=openedProject?'Native project · '+fmt(scene.count)+' visible of '+fmt(nextEditor.stats().total)+' source rows':synthetic?'Original synthetic architecture · '+fmt(scene.count)+' isotropic Gaussians':scene.trained?'Imported oriented 3D Gaussians · DC color only':'Imported XYZ/RGB points · isotropic Gaussians';
 $('source-name').textContent=name;
 document.querySelector('.source-thumb').hidden=!synthetic||openedProject;
 $('source-type').textContent=openedProject?'Local Splatfield project':synthetic?'Procedural architecture':scene.trained?'Local 3DGS PLY · DC color':scene.format==='ascii'?'Local ASCII PLY':'Local binary PLY';
 $('source-count').textContent=fmt(scene.count)+' points · '+byte(scene.positions.byteLength+scene.colors.byteLength+scene.radii.byteLength+(scene.covariance?.byteLength||0))+' attributes';$('total-points').textContent=fmt(scene.count);
 $('scene-watermark').textContent=openedProject?'LOCAL SPLATFIELD PROJECT':synthetic?'ORIGINAL SYNTHETIC SCENE / ATRIUM':scene.trained?'LOCAL 3DGS CORE / DC COLOR':'LOCAL POINT CLOUD / PLY';
 $('loading').hidden=true;$('fallback').hidden=true;resetStats();syncControls();editorUI?.attach(nextEditor,name,synthetic,{openedProject});setInteractive(!!state.renderer);
}
function currentDrawOptions(){
 return {scale:state.scale,footprint:state.footprint*(state.scene?.trained?1:Math.pow(1/state.density,.29)),rawPoints:state.rawPoints,dpr:devicePixelRatio||1};
}
function viewAspect(){const {width,height}=viewportSize(canvas.clientWidth,canvas.clientHeight,devicePixelRatio||1,state.scale);return width/height;}
function frameView(selected){
 if(!state.editor||state.failed||state.capturing||!$('loading').hidden)return;
 try{
  const camera=frameScene(state.camera,state.scene,{indices:selected?state.editor.selectedIndices():null,aspect:viewAspect(),footprint:currentDrawOptions().footprint,rawPoints:state.rawPoints});
  state.camera=camera;state.auto=false;state.pointers.clear();syncControls();notice(selected?'Selection framed.':'Visible scene framed.');
 }catch(error){notice(error.message||'Could not frame geometry.',true);}
}
function applyEditedScene(snapshot){
 try{
  state.renderer.setScene(snapshot.scene,state.density,snapshot.ids);
  state.scene=snapshot.scene;
  $('source-count').textContent=fmt(state.scene.count)+' visible points · '+byte(state.scene.positions.byteLength+state.scene.colors.byteLength+state.scene.radii.byteLength+(state.scene.covariance?.byteLength||0))+' attributes';
  $('total-points').textContent=fmt(state.scene.count);
  resetStats();syncControls();regression?.refresh();
 }catch(error){if(state.renderer?.gl.isContextLost?.())fail('GPU context lost during edit: '+error.message,'Renderer stopped');throw error;}
}
function updateAxis(){const pose=cameraPose(state.camera);for(const [key,axis] of [['x',[1,0,0]],['y',[0,1,0]],['z',[0,0,1]]]){const x=31+24*pose.right.reduce((sum,v,i)=>sum+v*axis[i],0),y=34-24*pose.up.reduce((sum,v,i)=>sum+v*axis[i],0);const line=$('axis-'+key),label=$('axis-label-'+key);line.setAttribute('x2',x);line.setAttribute('y2',y);label.setAttribute('x',x+(x<31?-7:2));label.setAttribute('y',y+(y<34?-2:7));}}
function metrics(stats,now){
 if(!stats||now-state.lastStats<260)return;state.lastStats=now;
 $('fps').textContent=state.fps>0?state.fps.toFixed(0):'—';
 $('frame-ms').textContent=state.interval>0?state.interval.toFixed(1)+' ms':'—';
 $('cpu-ms').textContent=state.cpu>0?state.cpu.toFixed(2)+' ms':'—';
 $('active-points').textContent=fmt(stats.drawn);$('total-points').textContent=fmt(stats.total);$('buffer-size').textContent=byte(stats.estimateBytes);
 $('resolution').textContent=stats.width+' × '+stats.height;$('viewport-size').textContent=stats.width+' × '+stats.height;
 if(state.fps>0){state.samples.push(state.fps);if(state.samples.length>45)state.samples.shift();const max=Math.max(60,...state.samples);$('fps-line').setAttribute('points',state.samples.map((v,i)=>[i*100/Math.max(1,state.samples.length-1),38-clamp(v/max,0,1)*35].join(',')).join(' '));$('fps-graph').setAttribute('aria-label','Observed FPS history, '+state.fps.toFixed(0)+' frames per second now.');}
}
function animate(now){
 if(state.failed||state.capturing||!state.renderer||document.hidden){state.active=false;state.frame=0;return;}
 const dt=state.lastTime?now-state.lastTime:0;state.lastTime=now;
 if(dt>0&&dt<1000){state.interval=state.interval?state.interval*.9+dt*.1:dt;state.fps=1000/state.interval;}
 if(state.auto&&dt>0&&dt<1000)state.camera={...state.camera,theta:(state.camera.theta+.00016*dt)%(Math.PI*2)};
 try{
  const start=performance.now();
  // Mild density-dependent footprint compensation helps retain surfaces at iGPU detail settings.
  const stats=state.renderer.draw(state.camera,{...currentDrawOptions(),showSelection:true});
  const cpu=performance.now()-start;state.cpu=state.cpu?state.cpu*.9+cpu*.1:cpu;metrics(stats,now);
 }catch(e){fail('The GPU could not finish drawing this scene: '+e.message,'Renderer stopped');return;}
 if(state.overlay)updateAxis();state.frame=requestAnimationFrame(animate);state.active=true;
}
function startLoop(){if(state.active||state.failed||state.capturing||!state.renderer||document.hidden)return;state.lastTime=0;state.active=true;state.frame=requestAnimationFrame(animate);}
let atrium=null;
function loadAtrium(){
 const ticket=++state.loadTicket;$('loading').hidden=false;setInteractive(false);
 // Yield once so the loading overlay paints before procedural generation and buffer upload.
 requestAnimationFrame(()=>{if(ticket!==state.loadTicket)return;try{atrium??=buildAtriumScene();installScene(atrium,'Atrium Study.',true);startLoop();notice('Original synthetic scene loaded.');}catch(e){fail('The original scene could not initialize: '+e.message,'Scene loading failed');}});
}
async function importPly(file){
 if(!file)return;if(file.size>MAX_PLY_BYTES){notice('Choose a PLY under 32 MiB.',true);$('import-ply').value='';return;}
 if(!state.renderer||state.failed){notice('Interactive import requires WebGL2.',true);$('import-ply').value='';return;}
 const ticket=++state.loadTicket;$('loading').hidden=false;setInteractive(false);
 try{const scene=parsePly(await file.arrayBuffer());if(ticket!==state.loadTicket||!editorUI?.canReplace())return;installScene(scene,file.name.slice(0,100),false);startLoop();notice(fmt(scene.count)+(scene.trained?' oriented Gaussians imported. DC color only.':' local points imported.')+' No cloud upload.');}
 catch(e){if(ticket===state.loadTicket)notice(e.message||'Invalid PLY.',true);}
 finally{if(ticket===state.loadTicket){$('loading').hidden=true;$('import-ply').value='';setInteractive(!!state.renderer&&!state.failed);}}
}
async function importProject(file){
 if(!file)return;
 if(file.size>MAX_PROJECT_BYTES){notice('Choose a Splatfield project under 32 MiB.',true);$('import-project').value='';return;}
 if(!state.renderer||state.failed){notice('Reopening a project requires WebGL2.',true);$('import-project').value='';return;}
 const ticket=++state.loadTicket;$('loading').hidden=false;setInteractive(false);
 try{
  const decoded=await importEditorProject(await file.arrayBuffer());
  if(ticket!==state.loadTicket||!editorUI?.canReplace())return;
  installEditor(decoded.editor,decoded.name,decoded.synthetic,{openedProject:true});startLoop();
  notice('Project opened. Source, edits, visibility and selection restored; undo history starts empty.');
 }catch(error){if(ticket===state.loadTicket)notice(error.message||'Invalid native project.',true);}
 finally{if(ticket===state.loadTicket){$('loading').hidden=true;$('import-project').value='';setInteractive(!!state.renderer&&!state.failed);}}
}
$('import-project').addEventListener('change',()=>importProject($('import-project').files?.[0]));
$('import-ply').addEventListener('change',()=>importPly($('import-ply').files?.[0]));
$('load-scene').addEventListener('click',()=>{if(state.renderer&&editorUI?.canReplace())loadAtrium();else if(!state.renderer)notice('Atrium static reference is already shown.',true);});
$('density').addEventListener('input',e=>{state.density=Number(e.target.value)/100;state.renderer?.setDensity(state.density);syncControls();});
$('footprint').addEventListener('input',e=>{state.footprint=Number(e.target.value)/100;syncControls();});
for(const b of $('quality').querySelectorAll('button'))b.addEventListener('click',()=>{state.quality=b.dataset.quality;state.scale=qualityScales[state.quality];syncControls();});
for(const b of $('mode').querySelectorAll('button'))b.addEventListener('click',()=>{state.rawPoints=b.dataset.mode==='points';syncControls();});
$('orbit-toggle').addEventListener('click',()=>{state.auto=!state.auto;syncControls();});
$('overlay-toggle').addEventListener('click',()=>{state.overlay=!state.overlay;syncControls();});
$('reset-camera').addEventListener('click',()=>{resetView();state.auto=false;syncControls();});
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{if(state.failed||state.capturing)return;canvas.setPointerCapture(e.pointerId);state.auto=false;syncControls();if(editorUI?.begin(e)){e.preventDefault();return;}state.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1||e.button===2});state.auto=false;syncControls();});
canvas.addEventListener('pointermove',e=>{
 if(editorUI?.move(e))return;
 const current=state.pointers.get(e.pointerId);if(!current||state.capturing)return;
 const dx=e.clientX-current.x,dy=e.clientY-current.y;
 if(state.pointers.size===2){const other=[...state.pointers.entries()].find(([id])=>id!==e.pointerId)?.[1];
  if(other){const before=Math.hypot(current.x-other.x,current.y-other.y),after=Math.hypot(e.clientX-other.x,e.clientY-other.y);if(before>0&&after>0)state.camera=zoom(state.camera,Math.log(before/after)*760);}
 }else state.camera=current.pan||e.shiftKey?pan(state.camera,dx,dy,canvas.clientHeight,viewAspect()):orbit(state.camera,dx,dy);
 current.x=e.clientX;current.y=e.clientY;
});
for(const ev of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(ev,e=>{editorUI?.end(e,ev!=='pointerup');state.pointers.delete(e.pointerId);});
canvas.addEventListener('wheel',e=>{if(state.failed||state.capturing)return;e.preventDefault();state.camera=zoom(state.camera,clamp(e.deltaY,-400,400));},{passive:false});
canvas.addEventListener('keydown',e=>{
 if(state.failed||state.capturing)return;
 const moves={ArrowLeft:[-18,0],ArrowRight:[18,0],ArrowUp:[0,-18],ArrowDown:[0,18]};
 if(moves[e.key]){e.preventDefault();state.camera=e.shiftKey?pan(state.camera,...moves[e.key],canvas.clientHeight,viewAspect()):orbit(state.camera,...moves[e.key]);}
 else if(e.key==='+'||e.key==='='){e.preventDefault();state.camera=zoom(state.camera,-90);}
 else if(e.key==='-'){e.preventDefault();state.camera=zoom(state.camera,90);}
 else if(e.key.toLowerCase()==='r'){e.preventDefault();resetView();}
});
// WebGL can lose all GPU resources independently of the CPU document. Keep
// the editor/history/selection and camera; abort stale I/O and captures.
canvas.addEventListener('webglcontextlost',event=>{
 event.preventDefault();state.restorePending=false;if(state.contextLost)return;
 state.contextLost=true;++state.loadTicket;state.pointers.clear();
 $('import-ply').value='';$('import-project').value='';
 state.renderer=null; // the browser has invalidated every old GL resource
 fail('The browser lost its graphics context. Waiting for graphics recovery.','GPU context lost');
 setGpu('Graphics recovering',true);
});
function restoreGraphics(){
 if(!state.contextLost)return;
 state.restorePending=false;
 let next=null;
 try{
  if(state.editor){
   const restored=restoreDocumentRenderer(canvas,state.editor,state.density);next=restored.renderer;
   // Only install a completely uploaded renderer. The editor and its
   // history, camera, settings and saved regression slots are untouched.
   state.renderer=next;state.scene=restored.scene;state.failed=false;state.contextLost=false;
   $('fallback').hidden=true;$('loading').hidden=true;resetStats();syncControls();setInteractive(!state.capturing);startLoop();
  }else{
   next=new SplatRenderer(canvas);state.renderer=next;state.failed=false;state.contextLost=false;
   atrium??=buildAtriumScene();installScene(atrium,'Atrium Study.',true);startLoop();
  }
  setGpu('WebGL2 active');$('renderer-label').textContent='WebGL2 · quads';
  notice('Graphics restored. Your local project and edits were retained.');
 }catch(error){
  try{next?.dispose();}catch{}
  state.renderer=null;state.contextLost=false;
  fail('Graphics recovery failed: '+error.message,'Renderer stopped');
 }
}
canvas.addEventListener('webglcontextrestored',()=>{if(state.capturing){state.restorePending=true;return;}restoreGraphics();});
document.addEventListener('visibilitychange',()=>{if(document.hidden){regression?.cancel();cancelAnimationFrame(state.frame);state.frame=0;state.active=false;}else startLoop();});
function canCapture(){return !!state.scene&&!!state.renderer&&!state.failed&&$('loading').hidden&&!document.hidden&&!editorUI?.isSaving()&&!editorUI?.isPreviewing();}
async function captureCurrent(signal,onProgress,cameraFrame){
 if(!canCapture()||state.capturing)throw new Error('A ready, visible GPU renderer is required to capture.');
 state.capturing=true;cancelAnimationFrame(state.frame);state.frame=0;state.active=false;state.pointers.clear();
 setInteractive(false);
 try{
  const doc=state.editor,renderer=state.renderer,scene=state.scene,sourceFingerprint=await state.sourceFingerprint;
  if(signal?.aborted||state.failed||state.renderer!==renderer)throw new Error('Capture cancelled.');
  const editorLineage=sourceFingerprint&&doc?{sourceFingerprint,sourcePoints:doc.stats().total,revision:doc.revision}:undefined;
  return await captureRegression({renderer,scene,sceneName:$('scene-title').textContent,editorLineage,settings:{density:state.density,footprint:state.footprint,scale:state.scale,rawPoints:state.rawPoints},cameraFrame,signal,onProgress});
 } finally {
  state.capturing=false;resetStats();syncControls();
  // A fast browser restoration must not race old capture-query cleanup.
  if(state.restorePending)restoreGraphics();else{setInteractive(!!state.renderer&&!state.failed);startLoop();}
 }
}
editorUI=setupEditorUI({canvas,getRenderer:()=>state.failed?null:state.renderer,getCamera:()=>state.camera,getDrawOptions:currentDrawOptions,applyScene:applyEditedScene,frameView,getAspect:viewAspect,notice});
regression=setupRegressionLab({canCapture,capture:captureCurrent});
setupPaneLayout($('studio-workspace'));
syncControls();
requestAnimationFrame(()=>{
 if(state.contextLost)return;
 try{atrium=buildAtriumScene();$('total-points').textContent=fmt(atrium.count);$('source-count').textContent=fmt(atrium.count)+' synthetic points';state.renderer=new SplatRenderer(canvas);setGpu('WebGL2 active');$('renderer-label').textContent='WebGL2 · quads';installScene(atrium,'Atrium Study.',true);startLoop();}
 catch(e){fail(e.message);}
});
