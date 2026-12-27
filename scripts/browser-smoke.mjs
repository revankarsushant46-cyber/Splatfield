// A real Chromium/WebGL2 integration smoke, deliberately software-rendered.
// Requires Node >=22 and local Chrome; not a hardware performance benchmark.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {webcrypto} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {loadAssets,createStaticServer} from '../serve.mjs';
import {validateCapture,compareCaptures} from '../web/regression-compare.mjs';
import {compareEditQuality} from '../web/edit-quality.mjs';
import {importEditorProject} from '../web/editor-project.mjs';
import {sceneFingerprint} from '../web/regression-capture.mjs';
import {parsePly} from '../web/ply.mjs';
import {defaultCamera,cameraPose,perspective,transformPoint,frameScene,cameraFov} from '../web/math.mjs';

async function waitFor(fn,label,ms=45000){
 const end=Date.now()+ms;
 let last;
 while(Date.now()<end){
  try{const result=await fn();if(result)return result;}catch(error){last=error;}
  await pause(100);
 }
 throw new Error('Timed out: '+label+(last?' ('+last.message+')':''));
}
async function connect(url){
 const socket=new WebSocket(url),pending=new Map(),listeners=new Map();
 await Promise.race([once(socket,'open'),pause(10000).then(()=>{throw new Error('CDP socket did not open');})]);
 let seq=0;
 socket.addEventListener('message',e=>{
  const data=JSON.parse(e.data);
  if(data.id){
   const call=pending.get(data.id);if(!call)return;
   clearTimeout(call.timeout);pending.delete(data.id);
   if(data.error)call.reject(new Error(data.error.message));else call.resolve(data.result);
  }else for(const callback of listeners.get(data.method)??[])callback(data.params);
 });
 const abort=()=>{for(const call of pending.values()){clearTimeout(call.timeout);call.reject(new Error('CDP socket closed'));}pending.clear();};
 socket.addEventListener('close',abort);
 socket.addEventListener('error',abort);
 return {
  send(method,params={}){
   return new Promise((resolve,reject)=>{
    const id=++seq,timeout=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},25000);
    pending.set(id,{resolve,reject,timeout});
    try{socket.send(JSON.stringify({id,method,params}));}
    catch(error){clearTimeout(timeout);pending.delete(id);reject(error);}
   });
  },
  on(event,fn){const active=listeners.get(event)??[];active.push(fn);listeners.set(event,active);},
  close(){abort();socket.close();}
 };
}
const profile=await mkdtemp(join(tmpdir(),'splatfield-chrome-'));
const server=createStaticServer(await loadAssets());
server.listen(0,'127.0.0.1');await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const args=['--headless=new','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
 '--user-data-dir='+profile,'--window-size=1200,900','--disable-dev-shm-usage',
 '--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader',
 '--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check',
 '--disable-background-timer-throttling','--disable-renderer-backgrounding'];
// Used only in the isolated hosted CI job. Never pass this for a user's browser.
if(process.env.SPLATFIELD_CI_NO_SANDBOX==='1')args.push('--no-sandbox');
args.push('about:blank');
const chrome=spawn(process.env.CHROME_BIN||'google-chrome',args,{stdio:['ignore','ignore','pipe']});
let stderr='',chromeError=null,cdp=null,exitState=null;
chrome.on('error',e=>{chromeError=e;});
chrome.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-12000);});
const exited=new Promise(resolve=>{chrome.once('exit',(code,signal)=>{exitState={code,signal};resolve(exitState);});chrome.once('error',e=>{resolve(e);});});
const exceptions=[],external=[],csp=[];
let evaluate;
try{
 const port=await waitFor(async()=>{
  if(chromeError)throw chromeError;
  if(exitState)throw new Error('Chrome exited before debugging');
  const text=await readFile(join(profile,'DevToolsActivePort'),'utf8');
  const n=Number(text.split('\n')[0]);
  return Number.isInteger(n)&&n>0&&n<=65535?n:false;
 },'local Chrome debugging port',20000);
 const base='http://127.0.0.1:'+port;
 const page=await waitFor(async()=>{
  const r=await fetch(base+'/json/list',{signal:AbortSignal.timeout(2000)});
  if(!r.ok)return false;
  return (await r.json()).find(t=>t.type==='page'&&t.webSocketDebuggerUrl);
 },'headless Chrome page');
 cdp=await connect(page.webSocketDebuggerUrl);
 const browser=await fetch(base+'/json/version',{signal:AbortSignal.timeout(2000)}).then(r=>r.json());
 console.log('Browser smoke: '+browser.Browser+' (SwiftShader software rendering, no hardware performance assertions).');
 cdp.on('Runtime.exceptionThrown',e=>exceptions.push(e.exceptionDetails?.text??'Uncaught exception'));
 cdp.on('Network.requestWillBeSent',e=>{const url=e.request?.url??'';if(/^https?:/.test(url)&&!url.startsWith(origin+'/'))external.push(url);});
 await cdp.send('Page.enable');await cdp.send('Runtime.enable');await cdp.send('Network.enable');await cdp.send('DOM.enable');
 await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:"window.__smokeCSP=[];document.addEventListener('securitypolicyviolation',e=>window.__smokeCSP.push(e.violatedDirective));"});
 await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:profile});
 evaluate=async expression=>{
  const r=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(r.exceptionDetails)throw new Error('Page eval: '+(r.exceptionDetails.exception?.description??r.exceptionDetails.text));
  return r.result.value;
 };
 const d=id=>"document.getElementById("+JSON.stringify(id)+")";
 const click=id=>evaluate(d(id)+'.click()');
 const fileInput=async(id,file)=>{
  const doc=await cdp.send('DOM.getDocument');
  const el=await cdp.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#'+id});
  assert(el.nodeId,'missing file control '+id);
  await cdp.send('DOM.setFileInputFiles',{nodeId:el.nodeId,files:[file]});
 };
 const download=async(id,name)=>{
  const path=join(profile,name);
  await click(id);
  await waitFor(async()=>{
   const s=await stat(path);return s.size>0;
  },'download '+name);
  return JSON.parse(await readFile(path,'utf8'));
 };
 const stateText=id=>evaluate(d(id)+'.textContent');
 await cdp.send('Page.navigate',{url:origin+'/'});
 await waitFor(()=>evaluate("document.readyState==='complete' && "+d('fallback')+"?.hidden && "+d('loading')+"?.hidden && "+d('gpu-state')+"?.textContent.includes('WebGL2 active')"),'WebGL2 initialization',60000);
 assert.equal(await evaluate("document.hidden"),false,'capture tab visible');
 // A real WebGL canvas and procedural scene, not the CPU reference image.
 assert.match(await stateText('scene-title'),/Atrium Study/);
 const glInfo=await evaluate("(()=>{const g="+d('scene-canvas')+".getContext('webgl2');const e=g?.getExtension('WEBGL_debug_renderer_info');return {ready:!!g,renderer:e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):g?.getParameter(g.RENDERER)}})()");
 assert.equal(glInfo.ready,true);
 // Local typography and compositing contracts: font must actually load,
 // all glass stays outside WebGL, and no mobile horizontal overflow.
 await evaluate("document.fonts.ready.then(()=>true)");
 assert.equal(await evaluate("Array.from(document.fonts).some(f=>f.family.includes('Space Grotesk')&&f.status==='loaded')"),true,'bundled Space Grotesk loaded');
 assert.match(await evaluate("getComputedStyle(document.documentElement).fontFamily"),/Space Grotesk/);
 assert.equal(await evaluate("Array.from(document.fonts).some(f=>f.family.includes('Syne')&&f.status==='loaded')"),true,'bundled Syne loaded');
 assert.match(await evaluate("getComputedStyle(document.querySelector('.wordmark')).fontFamily"),/Syne/);
 assert.match(await evaluate("getComputedStyle("+d('scene-title')+").fontFamily"),/Syne/);
 assert.equal(await evaluate("getComputedStyle("+d('scene-canvas')+").filter"),'none');
 assert.equal(await evaluate("getComputedStyle("+d('scene-canvas')+").opacity"),'1');
 assert.equal(await evaluate("getComputedStyle("+d('viewport')+").backgroundColor"),'rgb(213, 202, 187)');
 assert.equal(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"),'#fafafa');
 assert.equal(await evaluate("getComputedStyle(document.body).backgroundColor"),'rgb(8, 8, 8)');
 assert.equal(await evaluate("getComputedStyle("+d('editor-edit-tab')+").backgroundColor"),'rgb(255, 255, 255)');
 assert.equal(await evaluate("getComputedStyle("+d('editor-edit-tab')+").color"),'rgb(8, 8, 8)');
 assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true,'desktop glass layout fits');
 const snap=async name=>{if(process.env.SPLATFIELD_SCREENSHOTS_DIR){const shot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(process.env.SPLATFIELD_SCREENSHOTS_DIR,name+'.png'),Buffer.from(shot.data,'base64'));}};
 await snap('studio-desktop');
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
 await waitFor(()=>evaluate("innerWidth===1600 && document.documentElement.scrollWidth<=innerWidth && "+d('scene-canvas')+".getBoundingClientRect().width>850"),'large studio viewport');
 await snap('studio-wide');
 // Actual pointer drag, keyboard resize, container adaptation, bounded
 // center geometry, browser-local persistence and reset. The central
 // logical capture protocol is independent of this interactive sizing.
 const val=id=>evaluate("Number("+d(id)+".getAttribute('aria-valuenow'))");
 const leftBefore=await val('resize-scene'),rightBefore=await val('resize-inspector'),canvasBefore=await evaluate(d('scene-canvas')+'.getBoundingClientRect().width');
 assert.equal(await evaluate(d('resize-scene')+'.hidden'),false);
 const grip=await evaluate("(()=>{const r="+d('resize-scene')+".getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
 await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:grip.x,y:grip.y,button:'left',buttons:1,clickCount:1});
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x+74,y:grip.y,button:'left',buttons:1});
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:grip.x+74,y:grip.y,button:'left',buttons:0,clickCount:1});
 await waitFor(async()=>await val('resize-scene')===leftBefore+74,'left drag applied');
 assert.equal(await val('resize-inspector'),rightBefore);
 assert(await evaluate(d('scene-canvas')+'.getBoundingClientRect().width')<canvasBefore-70);
 const rGrip=await evaluate("(()=>{const r="+d('resize-inspector')+".getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
 await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:rGrip.x,y:rGrip.y,button:'left',buttons:1,clickCount:1});
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rGrip.x-40,y:rGrip.y,button:'left',buttons:1});
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:rGrip.x-40,y:rGrip.y,button:'left',buttons:0,clickCount:1});
 await waitFor(async()=>await val('resize-inspector')===rightBefore+40,'right drag applied');
 assert.equal(await val('resize-scene'),leftBefore+74);
 await evaluate(d('resize-inspector')+'.focus()');
 await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Home',code:'Home',windowsVirtualKeyCode:36});
 await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Home',code:'Home',windowsVirtualKeyCode:36});
 await waitFor(async()=>await val('resize-inspector')===228,'keyboard Home clamps inspector');
 assert.equal(await evaluate("getComputedStyle(document.querySelector('.axis-inputs')).gridTemplateColumns.trim().split(/ +/).length"),1,'compressed inspector stacks axis inputs');
 assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
 assert(await evaluate(d('scene-canvas')+'.getBoundingClientRect().width')>=410);
 const persistedLayout=await evaluate("JSON.parse(localStorage.getItem('splatfield.panes.v1'))");
 assert.deepEqual(persistedLayout,{version:1,left:leftBefore+74,right:228});
 await snap('studio-resized');
 csp.push(...await evaluate('window.__smokeCSP'));
 await evaluate('window.__paneReloadWitness=true');
 await cdp.send('Page.reload');
 await waitFor(()=>evaluate("window.__paneReloadWitness!==true && document.readyState==='complete' && "+d('loading')+".hidden && "+d('gpu-state')+".textContent.includes('WebGL2 active') && Number("+d('resize-scene')+".getAttribute('aria-valuenow'))==="+String(leftBefore+74)),'new document restored persisted layout',60000);
 assert.equal(await val('resize-scene'),leftBefore+74);assert.equal(await val('resize-inspector'),228);
 await click('reset-layout');
 await waitFor(async()=>await val('resize-scene')===leftBefore&&await val('resize-inspector')===rightBefore,'reset layout');
 assert.equal(await evaluate("localStorage.getItem('splatfield.panes.v1')"),null);
 await cdp.send('Emulation.clearDeviceMetricsOverride');
 await waitFor(()=>evaluate("innerWidth>=1000 && innerWidth<1600 && document.documentElement.scrollWidth<=innerWidth"),'desktop width restored');
 await click('editor-render-tab');await waitFor(()=>evaluate("getComputedStyle("+d('editor-render-tab')+").backgroundColor==='rgb(255, 255, 255)' && getComputedStyle("+d('editor-edit-tab')+").color==='rgb(245, 245, 245)'"),'selected Render tab contrast');await snap('studio-render');await click('editor-edit-tab');
 await click('open-regression');
 assert.match(await evaluate("getComputedStyle("+d('regression-dialog')+").backdropFilter"),/blur/,'idle regression lab has actual backdrop blur');
 assert.match(await evaluate("getComputedStyle("+d('regression-dialog')+").backgroundColor"),/rgba\(/,'idle regression panel translucent');
 await snap('studio-regression');await click('regression-close');
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await waitFor(()=>evaluate("innerWidth===390 && document.documentElement.scrollWidth<=innerWidth && "+d('scene-canvas')+".getBoundingClientRect().width>0"),'glass mobile layout');
 await waitFor(()=>evaluate(d('resize-scene')+".hidden && "+d('resize-inspector')+".hidden && "+d('reset-layout')+".hidden && getComputedStyle("+d('resize-scene')+").display==='none'"),'mobile stack hides desktop resize handles');
 await snap('studio-mobile');await cdp.send('Emulation.clearDeviceMetricsOverride');
 await waitFor(()=>evaluate("innerWidth>=1000 && document.documentElement.scrollWidth<=innerWidth"),'desktop viewport restored');
 console.log('Studio smoke: actual local Syne and Space Grotesk fonts, neutral unfiltered canvas, mouse/keyboard splitters, compressed inspector, restored/reset local pane widths, mobile stacking, idle tinted regression blur.');

 assert.match(glInfo.renderer,/swiftshader/i,'must exercise software graphics explicitly');
 // Exercise browser file input, parser, renderer, mode and quality controls.
 const scene=fileURLToPath(new URL('../examples/oriented-gaussians.ply',import.meta.url));
 await fileInput('import-ply',scene);
 await waitFor(()=>evaluate(d('scene-title')+".textContent==='oriented-gaussians.ply' && "+d('loading')+".hidden"),'local PLY import');
 assert.match(await stateText('source-type'),/Local 3DGS PLY/);
 assert.equal(await stateText('total-points'),'6');
 await evaluate("document.querySelector('#quality [data-quality=eco]').click();document.querySelector('#mode [data-mode=points]').click()");
 assert.equal(await stateText('mode-display'),'Raw point centers');
 await evaluate("document.querySelector('#mode [data-mode=gaussian]').click()");
 assert.equal(await stateText('mode-display'),'Anisotropic Gaussians');
 const invalid=join(profile,'invalid.ply');await writeFile(invalid,'not a PLY');
 await fileInput('import-ply',invalid);
 await waitFor(()=>evaluate(d('notice')+".classList.contains('error') && "+d('loading')+".hidden"),'invalid PLY rejected');
 assert.equal(await stateText('scene-title'),'oriented-gaussians.ply');

 // Collect actual browser captures at a small fixture scene. Never assert
 // a time threshold or GPU budget on unpredictable CI software timings.
 await click('open-regression');
 await waitFor(()=>evaluate(d('regression-dialog')+'.open && !'+d('reg-baseline-capture')+'.disabled'),'regression lab live');
 await click('reg-baseline-capture');
 await waitFor(()=>evaluate("!"+d('regression-progress')+".hidden"),'measurement active');
 assert.equal(await evaluate("getComputedStyle("+d('regression-dialog')+").backdropFilter"),'none','capture disables dialog blur');
 await waitFor(()=>evaluate(d('reg-baseline-state')+".textContent==='Ready' && "+d('regression-progress')+".hidden"),'live baseline capture',60000);
 const baseline=validateCapture(await download('reg-baseline-save','splatfield-baseline.json'));
 assert.equal(baseline.scene.points,6);
 assert.equal(baseline.measurements.frameMs.length,60);
 assert.equal(baseline.measurements.cpuMs.length,60);
 assert.equal(baseline.snapshots.length,3);
 assert.equal(baseline.snapshots[0].rgba.length,32*32*4);
 assert.match(baseline.scene.fingerprint,/^sha256:[a-f0-9]{64}$/);
 assert.ok(baseline.scene.cameraFrame);
 await click('regression-close');
 await evaluate('document.querySelector("#mode [data-mode=points]").click()');
 await click('open-regression');
 assert.equal(await evaluate(d('reg-lock-camera')+'.checked'),true);
 await click('reg-candidate-capture');
 await waitFor(()=>evaluate(d('reg-candidate-state')+".textContent==='Ready' && "+d('regression-progress')+".hidden"),'live candidate capture',60000);
 const candidate=validateCapture(await download('reg-candidate-save','splatfield-candidate.json'));
 assert.deepEqual(candidate.scene.cameraFrame,baseline.scene.cameraFrame);
 assert.equal(candidate.scene.fingerprint,baseline.scene.fingerprint);
 assert.equal(candidate.settings.rawPoints,true);
 assert.equal(baseline.settings.rawPoints,false);
 await click('regression-compare');
 await waitFor(()=>evaluate('!'+d('regression-result')+'.hidden && '+d('regression-results-body')+'.children.length>0'),'rendered comparison');
 assert.match(await stateText('regression-verdict'),/^Budget checks (passed|failed)$/);
 assert.equal(await evaluate(d('regression-snapshots')+'.querySelectorAll("canvas").length'),6);
 const report=await download('regression-json','splatfield-comparison.json');
 // Compare the same actually downloaded captures with the independent CLI
 // core contract. Timestamps differ, so compare deterministic metrics/gates.
 const expected=compareCaptures(baseline,candidate,report.budgets);
 assert.deepEqual(report.metrics,expected.metrics);
 assert.deepEqual(report.checks,expected.checks);
 assert.equal(report.passed,expected.passed);

 // A user cancellation cannot replace an existing saved slot.
 await click('reg-baseline-capture');
 await waitFor(()=>evaluate('!'+d('regression-cancel')+'.hidden'),'capture cancellation available');
 await click('regression-cancel');
 await waitFor(()=>evaluate(d('regression-progress')+'.hidden && '+d('regression-status')+'.textContent.includes("Previous saved slot preserved")'),'capture cancellation retains slot');
 assert.equal(await stateText('reg-baseline-state'),'Ready');

 // Editor workflow: actual GPU click picking, selected-only edit,
 // visibility/history, valid PLY download, and a locked edited comparison.
 await click('regression-close');
 await click('reset-camera');
 await evaluate("document.querySelector('#mode [data-mode=gaussian]').click()");
 await click('editor-edit-tab');
 assert.equal(await evaluate(d('edit-inspector')+'.hidden'),false);
 assert.equal(await evaluate(d('render-inspector')+'.hidden'),true);
 assert.equal(await stateText('editor-visible'),'6');
 assert.equal(await stateText('editor-selected'),'0');
 assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true,'desktop viewport fits');
 await evaluate("document.querySelector('.tool-button[data-tool=select]').click()");
 const original=parsePly(await readFile(scene)),camera={...defaultCamera(),target:[0,0,0],distance:10.6};
 const view=cameraPose(camera).view;
 const rect=await waitFor(async()=>{
  const r=await evaluate("(()=>{let c="+d('scene-canvas')+",r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,cw:c.width,ch:c.height}})()");
  return r&&r.w>0&&r.h>0&&r.cw>0&&r.ch>0?r:false;
 },'editor viewport');
 const aspect=rect.cw/rect.ch,fov=Math.min(1.7,2*Math.atan(Math.tan(Math.PI/8)*Math.max(1,1.46/aspect))),projection=perspective(fov,aspect);
 const centers=[];
 for(let i=0;i<original.count;i++){
  const p=transformPoint(view,original.positions.subarray(i*3,i*3+3)),q=transformPoint(projection,p);
  if(q[3]>0&&original.colors[i*4+3]>20){
   const x=rect.x+(q[0]/q[3]+1)*rect.w*.5,y=rect.y+(1-q[1]/q[3])*rect.h*.5;
   if(x>=rect.x&&x<rect.x+rect.w&&y>=rect.y&&y<rect.y+rect.h)centers.push({x,y});
  }
 }
 assert(centers.length>0,'fixture projects into editor viewport');
 for(const {x,y} of centers){
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  if(await stateText('editor-selected')==='1')break;
 }
 assert.equal(await stateText('editor-selected'),'1','GPU click selects a stable visible point');
 // Same scene/settings with a selected point must produce identical image
 // samples: the editor highlight is excluded from capture rendering.
 await click('open-regression');
 await rm(join(profile,'splatfield-candidate.json'),{force:true});
 await click('reg-candidate-capture');
 await waitFor(()=>evaluate(d('regression-progress')+'.hidden && !'+d('reg-candidate-save')+'.disabled && '+d('regression-status')+'.textContent.includes("Candidate captured")'),'selected scene recapture',60000);
 const selectedCapture=validateCapture(await download('reg-candidate-save','splatfield-candidate.json'));
 assert.deepEqual(selectedCapture.scene.cameraFrame,baseline.scene.cameraFrame);
 assert.equal(selectedCapture.scene.fingerprint,baseline.scene.fingerprint);
 assert.deepEqual(selectedCapture.snapshots,baseline.snapshots,'selection highlight never contaminates capture');

 // Select the independent Edit Quality workspace before the edit. The
 // original capture has locally declared revision-zero source provenance.
 await click('reg-mode-edit');
 await click('reg-baseline-capture');
 await waitFor(()=>evaluate(d('regression-progress')+'.hidden && !'+d('reg-baseline-save')+'.disabled'),'edit original capture',60000);
 const originalQuality=validateCapture(await download('reg-baseline-save','splatfield-edit-original.json'));
 assert.equal(originalQuality.scene.editorLineage.revision,0);
 assert.equal(originalQuality.scene.fingerprint,originalQuality.scene.editorLineage.sourceFingerprint);
 assert.equal(originalQuality.scene.fingerprint,baseline.scene.fingerprint);
 assert.equal(originalQuality.scene.editorLineage.sourcePoints,6);
 assert.equal(originalQuality.settings.density,1);assert.equal(originalQuality.settings.rawPoints,false);
 await click('regression-close');

 await evaluate(d('edit-translate-x')+".value='0.2'");
 await click('edit-translate');
 await waitFor(()=>evaluate(d('editor-history')+'.textContent.includes("Move selection")'),'translation undo item');
 assert.equal(await stateText('editor-selected'),'1');
 await click('editor-hide');
 assert.equal(await stateText('editor-visible'),'5');assert.equal(await stateText('editor-hidden'),'1');
 await click('editor-undo');assert.equal(await stateText('editor-visible'),'6');assert.equal(await stateText('editor-selected'),'1');
 await click('editor-undo');await click('editor-redo');
 assert.match(await stateText('editor-history'),/Move selection/);
 const editedPly=join(profile,'oriented-gaussians-edited.ply');await click('editor-export');
 await waitFor(async()=>{const st=await stat(editedPly);return st.size>0;},'editor binary PLY download');
 const edited=parsePly(await readFile(editedPly));
 assert.equal(edited.count,6);assert.equal(edited.trained,true);
 assert(edited.positions.some((n,i)=>Math.abs(n-original.positions[i])>.01),'edited PLY contains changed positions');
 await click('open-regression');
 assert.equal(await evaluate(d('reg-mode-edit')+'.getAttribute("aria-pressed")'),'true');
 await click('reg-candidate-capture');
 await waitFor(()=>evaluate(d('regression-progress')+'.hidden && !'+d('reg-candidate-save')+'.disabled'),'edit-quality edited capture',60000);
 const editedCapture=validateCapture(await download('reg-candidate-save','splatfield-edit-edited.json'));
 assert.notEqual(editedCapture.scene.fingerprint,originalQuality.scene.fingerprint,'geometry identity changes after edit');
 assert.equal(editedCapture.scene.editorLineage.sourceFingerprint,originalQuality.scene.editorLineage.sourceFingerprint);
 assert.equal(editedCapture.scene.editorLineage.sourcePoints,originalQuality.scene.editorLineage.sourcePoints);
 assert(editedCapture.scene.editorLineage.revision>0);
 assert.deepEqual(editedCapture.scene.cameraFrame,originalQuality.scene.cameraFrame);
 assert.deepEqual(editedCapture.settings,originalQuality.settings);
 await evaluate(d('reg-edit-budget-region')+".value='0.025'");
 await click('regression-compare');
 await waitFor(()=>evaluate('!'+d('regression-result')+'.hidden'),'edit-specific quality comparison rendered');
 const quality=await download('regression-json','splatfield-edit-comparison.json');
 const expectedQuality=compareEditQuality(originalQuality,editedCapture,quality.budgets);
 assert.deepEqual(quality,expectedQuality);
 assert.equal(quality.schema,'splatfield.edit-quality-report.v1');
 assert.deepEqual(quality.checks.map(c=>c.key),['imageMean','imageWorst','imageRegion']);
 assert.equal(quality.budgets.maxRegionMAE,0.025);
 assert.match(await stateText('regression-image-note'),/worst 8×8 region/);
 if(quality.metrics.image.worstRegion.mae>0)assert.equal(await evaluate("document.querySelectorAll('[aria-label*=\"outlined worst local region\"]').length"),2);
 assert.equal(quality.metrics.points.retainedPct,100);
 const qualityCli=fileURLToPath(new URL('../cli/edit-quality.mjs',import.meta.url));
 const cliReport=join(profile,'edit-cli-report.json'),cliBudgets=join(profile,'edit-cli-budgets.json');
 await writeFile(cliBudgets,JSON.stringify(quality.budgets));
 const result=spawnSync(process.execPath,[qualityCli,join(profile,'splatfield-edit-original.json'),join(profile,'splatfield-edit-edited.json'),'--budgets',cliBudgets,'--json',cliReport],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,quality.passed?0:1,result.stderr);
 assert.deepEqual(JSON.parse(await readFile(cliReport,'utf8')),quality);
 // Ordinary captures remain saved in their own workspace.
 await click('reg-mode-single');
 assert.equal(await stateText('reg-baseline-state'),'Ready');
 assert.equal(await stateText('reg-candidate-state'),'Ready');
 await click('regression-close');

 // Native project: retain hidden/deleted slots and selection, verify exact
 // file bytes/lineage, refuse corrupt input and respect dirty replacement.
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),false,'baked PLY export must not clear native project dirtiness');
 await click('editor-hide');
 assert.equal(await stateText('editor-visible'),'5');assert.equal(await stateText('editor-hidden'),'1');
 await evaluate("document.querySelector('.tool-button[data-tool=select]').click()");
 for(const {x,y} of centers){
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  if(await stateText('editor-selected')==='1')break;
 }
 assert.equal(await stateText('editor-selected'),'1','pick another visible stable point');
 await click('editor-delete');assert.equal(await stateText('editor-visible'),'4');assert.equal(await stateText('editor-deleted'),'1');
 await click('editor-select-all');assert.equal(await stateText('editor-selected'),'4');
 const projectPath=join(profile,'oriented-gaussians.splatproject');
 await click('editor-save-project');
 await waitFor(async()=>{const st=await stat(projectPath);return st.size>0;},'native project downloaded');
 await waitFor(()=>evaluate(d('editor-dirty')+'.hidden'),'native project marked saved');
 const projectBytes=await readFile(projectPath),saved=await importEditorProject(projectBytes,webcrypto.subtle);
 assert.equal(saved.editor.stats().hidden,1);assert.equal(saved.editor.stats().deleted,1);assert.equal(saved.editor.stats().visible,4);assert.equal(saved.editor.stats().selected,4);
 assert.equal(saved.editor.stats().canUndo,false);
 const sourceId=await sceneFingerprint(saved.editor.sourceSnapshot(),webcrypto.subtle),workingId=await sceneFingerprint(saved.editor.snapshot().scene,webcrypto.subtle);
 assert.equal(sourceId,originalQuality.scene.fingerprint);assert.notEqual(workingId,sourceId);
 const corrupted=join(profile,'corrupted.splatproject'),badBytes=new Uint8Array(projectBytes);badBytes[badBytes.length-1]^=1;await writeFile(corrupted,badBytes);
 await fileInput('import-project',corrupted);
 await waitFor(()=>evaluate(d('notice')+'.textContent.includes("checksum") && '+d('loading')+'.hidden'),'corrupt project rejected');
 assert.equal(await stateText('editor-visible'),'4');
 await click('editor-show-all');assert.equal(await stateText('editor-visible'),'5');
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),false);
 let acceptReplace=false,dialogs=0;
 cdp.on('Page.javascriptDialogOpening',event=>{
  if(event.type==='confirm'){dialogs++;cdp.send('Page.handleJavaScriptDialog',{accept:acceptReplace}).catch(error=>exceptions.push(error.message));}
  else cdp.send('Page.handleJavaScriptDialog',{accept:false}).catch(error=>exceptions.push(error.message));
 });
 await fileInput('import-project',projectPath);
 await waitFor(async()=>dialogs===1&&await evaluate(d('loading')+'.hidden'),'cancel project replacement');
 assert.equal(await stateText('editor-visible'),'5','cancel keeps active edited scene');
 acceptReplace=true;
 await fileInput('import-project',projectPath);
 await waitFor(async()=>dialogs===2&&await evaluate(d('loading')+'.hidden && '+d('editor-visible')+'.textContent==="4"'),'accept project replacement');
 assert.equal(await stateText('editor-hidden'),'1');assert.equal(await stateText('editor-deleted'),'1');assert.equal(await stateText('editor-selected'),'4');
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),true);
 assert.equal(await evaluate(d('editor-undo')+'.disabled && '+d('editor-redo')+'.disabled'),true,'history deliberately starts empty after reopening');

 // The original slot remains local to this browser session; the project
 // itself saved no capture slots. Restore lineage against that prior original.
 await click('open-regression');await click('reg-mode-edit');
 assert.equal(await stateText('reg-baseline-state'),'Ready');
 await rm(join(profile,'splatfield-edit-edited.json'),{force:true});
 await click('reg-candidate-capture');
 await waitFor(()=>evaluate(d('regression-progress')+'.hidden && !'+d('reg-candidate-save')+'.disabled'),'reopened edited capture',60000);
 const reopened=validateCapture(await download('reg-candidate-save','splatfield-edit-edited.json'));
 assert.equal(reopened.scene.fingerprint,workingId);
 assert.equal(reopened.scene.editorLineage.sourceFingerprint,sourceId);
 assert.equal(reopened.scene.editorLineage.revision,saved.editor.revision);
 assert.equal(reopened.scene.points,4);
 const restoredQuality=compareEditQuality(originalQuality,reopened);
 assert.equal(restoredQuality.metrics.points.candidate,4);
 await click('regression-compare');
 await waitFor(()=>evaluate('!'+d('regression-result')+'.hidden'),'reopened edit quality comparison');
 await click('regression-close');
 console.log('Native project smoke: download, exact local source/working state, hidden/deleted/selection, corruption rejection, dirty replacement cancellation/confirmation, empty restored history and preserved edit-quality lineage.');
 // Deliberately lose actual WebGL2 during an in-progress capture on a
 // changed document. CPU save/export must remain usable without GL, and
 // restoration must not reset the editor, selection, history or prior slot.
 await evaluate(d('edit-translate-x')+".value='0.1'");await click('edit-translate');await click('editor-undo');
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),false,'undo still marks a later document revision');
 const priorHistory=await stateText('editor-history');
 assert.equal(await evaluate(d('editor-redo')+'.disabled'),false);
 await click('open-regression');await click('reg-mode-edit');
 await click('reg-candidate-capture');
 await waitFor(()=>evaluate("!"+d('regression-progress')+".hidden"),'capture active before context loss');
 assert.equal(await evaluate("(()=>{const gl="+d('scene-canvas')+".getContext('webgl2');window.__lostGL=gl.getExtension('WEBGL_lose_context');if(!window.__lostGL)return false;window.__lostGL.loseContext();return true;})()"),true,'real WebGL context loss extension');
 await waitFor(()=>evaluate(d('gpu-state')+".textContent.includes('Graphics recovering') && "+d('regression-progress')+".hidden"),'context loss cancels active capture');
 assert.equal(await stateText('reg-candidate-state'),'Ready','previous regression slot preserved');
 assert.match(await stateText('regression-status'),/Previous saved slot preserved/);
 await click('regression-close');
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),false,'unsaved revision retained');
 assert.equal(await stateText('editor-visible'),'4');assert.equal(await stateText('editor-selected'),'4');
 assert.equal(await stateText('editor-history'),priorHistory);
 assert.equal(await evaluate("!"+d('editor-save-project')+".disabled && !"+d('editor-export')+".disabled && "+d('edit-translate')+".closest('fieldset').disabled"),true,'CPU file actions available while editing disabled');
 assert.equal(await evaluate(d('fallback')+".querySelector('img').hidden"),true,'do not misrepresent imported scene using Atrium reference');
 const recoveryPath=join(profile,'oriented-gaussians.splatproject');
 await rm(recoveryPath,{force:true});await click('editor-save-project');
 await waitFor(async()=>{const st=await stat(recoveryPath);return st.size>0;},'native project saved without GL');
 const lostBytes=await readFile(recoveryPath),lostSaved=await importEditorProject(lostBytes,webcrypto.subtle);
 assert.equal(lostSaved.editor.stats().visible,4);assert.equal(lostSaved.editor.stats().selected,4);
 assert.equal(await sceneFingerprint(lostSaved.editor.snapshot().scene,webcrypto.subtle),workingId);
 const lostPlyPath=join(profile,'oriented-gaussians-edited.ply');await rm(lostPlyPath,{force:true});await click('editor-export');
 await waitFor(async()=>{const st=await stat(lostPlyPath);return st.size>0;},'PLY export saved without GL');assert.equal(parsePly(await readFile(lostPlyPath)).count,4);
 await evaluate("window.__lostGL.restoreContext()");
 await waitFor(()=>evaluate(d('gpu-state')+".textContent.includes('WebGL2 active') && "+d('fallback')+".hidden && !"+d('editor-redo')+".disabled"),'graphics restored with document history',60000);
 assert.equal(await stateText('editor-visible'),'4');assert.equal(await stateText('editor-selected'),'4');assert.equal(await stateText('editor-history'),priorHistory);
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),true);
 await rm(recoveryPath,{force:true});await click('editor-save-project');
 await waitFor(async()=>{const st=await stat(recoveryPath);return st.size>0;},'native save after GL restore');
 assert.deepEqual(await readFile(recoveryPath),lostBytes,'restore preserves exact CPU project bytes and revision');
 await click('open-regression');assert.equal(await stateText('reg-candidate-state'),'Ready');
 await rm(join(profile,'splatfield-edit-edited.json'),{force:true});
 const retained=await download('reg-candidate-save','splatfield-edit-edited.json');assert.deepEqual(validateCapture(retained),reopened,'aborted capture does not replace saved slot');
 await click('regression-close');
 console.log('Context recovery smoke: forced loss during measured capture; previous slot retained, exact native project and PLY saved without GL, renderer restored, selection/history/dirty state preserved.');



 // Re-find translated geometry beyond the original camera's clip volume.
 // Framing is a view operation, never a new edit or a benchmark camera.
 await click('editor-frame-selection');
 assert.match(await stateText('notice'),/Selection framed/);
 assert.equal(await evaluate(d('editor-dirty')+'.hidden'),true,'camera fit does not dirty the document');
 await evaluate(d('edit-translate-x')+".value='300'");
 await click('edit-translate');
 await click('reset-camera');
 await click('editor-frame-all');
 assert.match(await stateText('notice'),/Visible scene framed/);
 const moved=saved.editor.snapshot().scene,shifted={...moved,positions:new Float32Array(moved.positions)};
 for(let i=0;i<moved.count;i++)shifted.positions[3*i]=Math.fround(shifted.positions[3*i]+300);
 const canvasRect=await evaluate("(()=>{let c="+d('scene-canvas')+",r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,cw:c.width,ch:c.height}})()");
 const ar=canvasRect.cw/canvasRect.ch,movedView=frameScene(camera,shifted,{aspect:ar,footprint:1.15}),mv=cameraPose(movedView).view,mp=perspective(cameraFov(ar),ar);
 await click('editor-clear-selection');
 await evaluate("document.querySelector('.tool-button[data-tool=select]').click()");
 for(let i=0;i<shifted.count;i++){
  if(shifted.colors[4*i+3]<20)continue;
  const q=transformPoint(mp,transformPoint(mv,shifted.positions.subarray(3*i,3*i+3))),x=canvasRect.x+(q[0]/q[3]+1)*canvasRect.w*.5,y=canvasRect.y+(1-q[1]/q[3])*canvasRect.h*.5;
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  if(await stateText('editor-selected')==='1')break;
 }
 assert.equal(await stateText('editor-selected'),'1','actual GPU pick after framing translated geometry');
 await click('editor-undo');await click('reset-camera');
 assert.equal(await stateText('editor-visible'),'4');
 console.log('Frame smoke: view-only selection fit, geometry translated 300 units outside source view, visible-scene fit and actual GPU click picking.');

 // Exact radius outlier preview on actual imported/edited visible fixture.
 const outlierScene=saved.editor.snapshot().scene,expectedOutliers=[];
 const rr=0.2;
 for(let i=0;i<outlierScene.count;i++){
  let neighbors=0;for(let j=0;j<outlierScene.count;j++)if(i!==j){
   let sum=0;for(let k=0;k<3;k++)sum+=(outlierScene.positions[i*3+k]-outlierScene.positions[j*3+k])**2;
   if(sum<=rr*rr)neighbors++;
  }
  if(neighbors<1)expectedOutliers.push(i);
 }
 await evaluate("document.querySelector('.radius-selection').open=true;"+d('outlier-radius')+".value='0.2';"+d('outlier-neighbors')+".value='1'");
 await click('editor-clear-selection');
 const initialSelection=await stateText('editor-selected');
 // Start/cancel in the same turn (worker messages cannot interleave).
 const pending=await evaluate("(()=>{"+d('editor-preview-outliers')+".click();const busy=!"+d('editor-preview-cancel')+".hidden&&"+d('open-regression')+".disabled;"+d('editor-preview-cancel')+".click();return {busy,cancelled:"+d('editor-preview-cancel')+".hidden}})()");
 assert.deepEqual(pending,{busy:true,cancelled:true});
 assert.equal(await stateText('editor-selected'),initialSelection);
 await evaluate(d('editor-preview-outliers')+".click();"+d('editor-select-all')+".click()");
 assert.match(await stateText('editor-preview-state'),/cancelled/);
 assert.equal(await stateText('editor-selected'),'4');
 await click('editor-preview-outliers');
 await waitFor(()=>evaluate(d('editor-preview-cancel')+'.hidden && '+d('editor-preview-state')+'.textContent.includes("candidates found")'),'radius worker result');
 assert.equal(await stateText('editor-selected'),String(expectedOutliers.length));
 assert.equal(await stateText('editor-visible'),'4');
 await evaluate("document.querySelector('.radius-selection').open=false");
 console.log('Radius worker selection, cancellation and stale selection invalidation checked on the visible fixture.');
 // Actual voxel reduction preview changes selection only, then existing
 // reversible Hide commits selected candidates. Translate all visible
 // fixture points into the same positive cell to force a real reduction.
 await click('editor-select-all');
 for(const axis of ['x','y','z'])await evaluate(d('edit-translate-'+axis)+".value='20'");
 await click('edit-translate');
 const viewRows=saved.editor.snapshot().scene,viewIDs=saved.editor.snapshot().ids,keep=new Map();
 for(let i=0;i<viewRows.count;i++){
  const key=[0,1,2].map(k=>Math.floor(Math.fround(viewRows.positions[i*3+k]+20)/1000000)).join(','),prior=keep.get(key);
  if(prior===undefined||viewRows.colors[i*4+3]>viewRows.colors[prior*4+3])keep.set(key,i);
 }
 const desired=viewRows.count-keep.size;assert.equal(desired,3);
 await evaluate("document.querySelector('.voxel-selection').open=true;"+d('voxel-size')+".value='1000000'");
 await click('editor-preview-voxel');
 await waitFor(()=>evaluate(d('editor-preview-cancel')+'.hidden && '+d('editor-preview-state')+'.textContent.includes("candidates found")'),'voxel worker result');
 assert.equal(await stateText('editor-selected'),String(desired));
 assert.equal(await stateText('editor-visible'),'4');
 await click('editor-hide');assert.equal(await stateText('editor-visible'),String(4-desired));
 await click('editor-undo');assert.equal(await stateText('editor-visible'),'4');assert.equal(await stateText('editor-selected'),String(desired));
 // Fusion with smaller occupied cells is checked in unit tests for moments;
 // here force the same 4→1 reduction, confirm, and undo without row loss.
 acceptReplace=true;
 await click('editor-fuse-voxel');
 await waitFor(()=>stateText('editor-visible').then(v=>v==='1'),'real voxel fusion');
 assert.equal(await stateText('editor-selected'),'1');
 await click('editor-undo');
 assert.equal(await stateText('editor-visible'),'4');
 await click('editor-undo');assert.equal(await stateText('editor-visible'),'4');
 await evaluate("document.querySelector('.voxel-selection').open=false");
 console.log('Voxel smoke: selection preview matches independent occupancy oracle and leaves geometry unchanged; three candidates hidden and restored.');
 await click('editor-render-tab');
 assert.equal(await evaluate(d('render-inspector')+'.hidden'),false);
 assert.equal(await evaluate(d('edit-inspector')+'.hidden'),true);
 await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await waitFor(()=>evaluate('innerWidth===390 && document.documentElement.scrollWidth<=innerWidth && '+d('scene-canvas')+'.getBoundingClientRect().width>0'),'mobile editor fits screen');
 await cdp.send('Emulation.clearDeviceMetricsOverride');
 console.log('Editor smoke: actual GPU pick, selection-free capture, translate, hide/undo/redo, binary PLY export, source-lineaged Edit Quality comparison, exact CLI/report parity, separate workspace and responsive layout.');
 csp.push(...await evaluate('window.__smokeCSP'));
 assert.deepEqual(csp,[],'no CSP violations');
 assert.deepEqual(exceptions,[],'no unhandled page exceptions');
 assert.deepEqual(external,[],'no external http requests from the page');
 console.log('Verified WebGL2 render, actual local PLY input, invalid-file rejection, live baseline/candidate with camera lock, real JSON downloads, report parity and cancellation. No GPU speed or SLO threshold asserted.');
}catch(error){
 if(evaluate)try{console.error('Page diagnostics:',await evaluate("({gpu:document.getElementById('gpu-state')?.textContent,fallback:document.getElementById('fallback-message')?.textContent,status:document.getElementById('regression-status')?.textContent,notice:document.getElementById('notice')?.textContent})"));}catch{}
 console.error('Chrome diagnostics:',stderr.slice(-3500));
 throw error;
}finally{
 cdp?.close();
 if(!exitState&&!chromeError)chrome.kill('SIGTERM');
 await Promise.race([exited,pause(5000).then(()=>{if(!exitState&&!chromeError)chrome.kill('SIGKILL');})]);
 await exited;
 const closed=once(server,'close');server.close();server.closeAllConnections();await closed;
 await rm(profile,{recursive:true,force:true,maxRetries:3});
}
