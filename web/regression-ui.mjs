import {validateCapture,compareCaptures,reportHtml,snapshotMAE} from './regression-compare.mjs';
import {MIN_RUNS,MAX_RUNS,SUITE_BUDGETS,captureSuite,createSuite,validateSuite,compareSuites,suiteReportHtml} from './regression-suite.mjs';
import {DEFAULT_EDIT_BUDGETS,compareEditQuality,editQualityReportHtml} from './edit-quality.mjs';
const MAX_CAPTURE_FILE=2*1024*1024,MAX_SUITE_FILE=8*1024*1024;

// An import is all-or-nothing. Read only bounded local files and never
// mutate a ready slot until the entire candidate capture/suite is valid.
export async function readComparisonFiles(files,mode){
 const selected=Array.from(files);
 if(!['single','suite','edit'].includes(mode))throw new Error('Invalid comparison mode.');
 if(mode==='single'&&selected.length!==1)throw new Error('Single mode requires exactly one capture JSON.');
 if(mode==='edit'&&selected.length!==1)throw new Error('Edit quality requires exactly one capture JSON.');
 if(mode==='suite'&&selected.length!==1&&(selected.length<MIN_RUNS||selected.length>MAX_RUNS))throw new Error('Choose one suite JSON or 3–9 independent capture JSON files.');
 const limit=mode==='suite'&&selected.length===1?MAX_SUITE_FILE:MAX_CAPTURE_FILE;
 if(selected.some(f=>!Number.isSafeInteger(f.size)||f.size<0||f.size>limit))throw new Error('JSON exceeds the '+(limit===MAX_SUITE_FILE?'8':'2')+' MiB import limit.');
 if(selected.reduce((n,f)=>n+f.size,0)>MAX_SUITE_FILE)throw new Error('Selected files exceed the combined 8 MiB import limit.');
 const values=[];
 for(const file of selected){
  try{values.push(JSON.parse(await file.text()));}
  catch{throw new Error('Could not parse local JSON. Choose a valid capture or suite file.');}
 }
 if(mode!=='suite')return validateCapture(values[0]);
 if(selected.length===1)return validateSuite(values[0]);
 // Stable order regardless of file picker ordering; timestamps must be unique.
 for(const value of values)validateCapture(value);
 values.sort((a,b)=>Date.parse(a.capturedAt)-Date.parse(b.capturedAt));
 return createSuite(values);
}
// Reject unsuitable slots before replacing the user's previously saved capture.
// Pairwise source, timestamp, environment and exact camera checks remain in the comparator.
export function validateEditSlot(capture,key){
 validateCapture(capture);
 const scene=capture.scene,source=scene.editorLineage;
 if(!source)throw new Error('This capture has no editor lineage. Use an original and edited capture recorded by this editor.');
 if(capture.settings.density!==1||capture.settings.rawPoints||capture.measurements.submittedSplats!==scene.points)throw new Error('Edit quality requires Gaussian mode at 100% density, with every visible point submitted. Adjust Render in the studio and recapture.');
 if(!scene.cameraFrame)throw new Error('This capture has no recorded camera. Capture a new original in the editor.');
 if(key==='baseline'){
  if(source.revision!==0||source.sourceFingerprint!==scene.fingerprint||source.sourcePoints!==scene.points)throw new Error('Original capture must be an untouched revision 0. Load the source scene again before capturing.');
 }else if(key==='candidate'){
  if(source.revision<=0||source.sourceFingerprint===scene.fingerprint||scene.points>source.sourcePoints)throw new Error('Edited capture must contain a real scene change from its original. Make an edit in the studio and recapture.');
 }else throw new Error('Invalid edit quality slot.');
 return capture;
}
const $=id=>document.getElementById(id);
const numeric=(n,d=2)=>Number.isFinite(n)?n.toFixed(d):'Not measured';
const delta=(n)=>Number.isFinite(n)?(n>0?'+':'')+n.toFixed(1)+'%':'—';
function element(tag,text,cls){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;}
function download(name,text,type){
 const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function captureJson(name,capture){download('splatfield-'+name+'.json',JSON.stringify(capture,null,2),'application/json');}
function makeImage(snapshot,size,label,region=null){
 const canvas=element('canvas');canvas.width=canvas.height=size;
 canvas.setAttribute('role','img');canvas.setAttribute('aria-label',label);
 const ctx=canvas.getContext('2d');ctx.putImageData(new ImageData(new Uint8ClampedArray(snapshot.rgba),size,size),0,0);
 if(region){
  // Annotation affects only displayed pixels, never the capture or its metrics.
  ctx.strokeStyle='#000';ctx.lineWidth=1.5;ctx.strokeRect(region.x+.25,region.y+.25,region.size-.5,region.size-.5);
  ctx.strokeStyle='#fff';ctx.lineWidth=.65;ctx.strokeRect(region.x+.25,region.y+.25,region.size-.5,region.size-.5);
 }
 return canvas;
}
function buildSnapshotStrip(report,baseline,candidate,labels=['Baseline','Candidate']){
 const strip=$('regression-snapshots');strip.replaceChildren();
 for(const info of report.metrics.image.frames){
  const section=element('section',undefined,'reg-snapshot');
  const a=baseline.snapshots.find(v=>v.frame===info.frame),b=candidate.snapshots.find(v=>v.frame===info.frame);
  const mae=snapshotMAE(a.rgba,b.rgba,baseline.protocol.background);
  section.append(element('strong','Frame '+info.frame+' · '+numeric(mae*100,2)+'% MAE'));
  const pair=element('div',undefined,'reg-snapshot-pair');
  for(const [capture,name] of [[baseline,labels[0]],[candidate,labels[1]]]){
   const snap=capture.snapshots.find(v=>v.frame===info.frame),figure=element('figure');
   const worst=report.metrics.image.worstRegion,region=worst?.frame===info.frame&&worst.mae>0?worst:null;
   figure.append(makeImage(snap,capture.protocol.snapshotSize,name+' frame '+info.frame+(region?', outlined worst local region':''),region),element('figcaption',name+(region?' · region outlined':'')));pair.append(figure);
  }
  section.append(pair);strip.append(section);
 }
}
function displayReport(report,baseline,candidate,isSuite){
 $('reg-edit-summary').hidden=true;
 const metrics=$('regression-results-body');metrics.replaceChildren();
 const add=(name,b,c,change)=>{const tr=element('tr');for(const [i,v] of [name,b,c,change].entries()){const td=element(i===0?'th':'td',v);if(i===0)td.scope='row';tr.append(td);}metrics.append(tr);};
 const m=report.metrics;
 const times=t=>t?numeric(t.p50)+' / '+numeric(t.p95)+' ms'+(isSuite?' ('+t.validRuns+'/'+t.totalRuns+' runs)':''):'Not measured';
 const bytes=n=>numeric(n/1048576,2)+' MiB';
 add('Frame interval (p50 / p95)',times(m.frameMs.baseline),times(m.frameMs.candidate),delta(m.frameMs.regressionPct));
 add('CPU submission (p50 / p95)',times(m.cpuMs.baseline),times(m.cpuMs.candidate),delta(m.cpuMs.regressionPct));
 add('GPU query (p50 / p95)',times(m.gpuMs.baseline),times(m.gpuMs.candidate),delta(m.gpuMs.regressionPct));
 add('Estimated scene storage',bytes(m.storageBytes.baseline),bytes(m.storageBytes.candidate),delta(m.storageBytes.regressionPct));
 add('Submitted splats',String(m.submittedSplats.baseline),String(m.submittedSplats.candidate),delta(m.submittedSplats.regressionPct));
 if(isSuite){
  const spread=t=>t?(t.runP95.spreadPct===null?'Unavailable':numeric(t.runP95.spreadPct,1)+'%')+' · MAD '+numeric(t.runP95.mad)+' ms':'Not measured';
  add('Frame p95 spread',spread(m.frameMs.baseline),spread(m.frameMs.candidate),'—');
  add('CPU p95 spread',spread(m.cpuMs.baseline),spread(m.cpuMs.candidate),'—');
  add('Worst within-variant image MAE',numeric(m.image.baselineRepeatability.worstMAE*100,2)+'%',numeric(m.image.candidateRepeatability.worstMAE*100,2)+'%','—');
  for(let i=0;i<report.baseline.runs;i++)add('Run '+(i+1)+' frame / CPU p95',numeric(m.frameMs.baseline.perRun[i]?.p95)+' / '+numeric(m.cpuMs.baseline.perRun[i]?.p95)+' ms',numeric(m.frameMs.candidate.perRun[i]?.p95)+' / '+numeric(m.cpuMs.candidate.perRun[i]?.p95)+' ms','—');
 }
 const verdict=$('regression-verdict');verdict.textContent=report.passed?'Budget checks passed':'Budget checks failed';verdict.className='reg-verdict '+(report.passed?'pass':'fail');
 const checks=$('regression-checks');checks.replaceChildren();
 for(const c of report.checks){const li=element('li'),body=element('div');body.append(element('strong',c.label+' · '+numeric(c.actual,3)+' / '+numeric(c.limit,3)));if(c.status==='unavailable'||c.status==='fail')body.append(element('p',c.detail));li.append(element('span',c.status==='pass'?'Pass':c.status==='fail'?'Fail':'Unavailable','reg-check-token '+c.status),body);checks.append(li);}
 const pair=m.image.worstPair;
 $('regression-image-note').textContent='Mean absolute color difference: '+numeric(m.image.meanMAE*100,2)+'% · worst frame '+m.image.worstFrame+' ('+numeric(m.image.worstMAE*100,2)+'%). Camera frame: '+(m.image.cameraAlignment??'unknown')+'. '+(isSuite?'All '+m.image.crossPairs+' cross-run pairs evaluated; thumbnails show worst pair (baseline run '+pair.baselineRun+', candidate run '+pair.candidateRun+'). ':'')+'Coarse color samples, not a perceptual score.';
 const warnings=$('regression-warnings');warnings.replaceChildren();for(const w of report.warnings||[])warnings.append(element('li',w));warnings.hidden=!warnings.childElementCount;
 buildSnapshotStrip(report,isSuite?baseline.runs[pair.baselineRun-1]:baseline,isSuite?candidate.runs[pair.candidateRun-1]:candidate);
 $('regression-result').hidden=false;
}
function displayEditReport(report,baseline,candidate){
 const m=report.metrics,metrics=$('regression-results-body');metrics.replaceChildren();
 const percent=n=>Number.isFinite(n)?numeric(n,2)+'%':'—';
 const add=(name,b,c,change)=>{const tr=element('tr');for(const [i,v] of [name,b,c,change].entries()){const td=element(i===0?'th':'td',v);if(i===0)td.scope='row';tr.append(td);}metrics.append(tr);};
 const times=t=>t?numeric(t.p50)+' / '+numeric(t.p95)+' ms':'Not measured';
 const bytes=n=>Number.isFinite(n)?numeric(n/1048576,2)+' MiB':'Not measured';
 $('reg-edit-retention').textContent=percent(m.points.retainedPct);
 $('reg-edit-mean').textContent=percent(m.image.meanMAE*100);
 $('reg-edit-worst').textContent=percent(m.image.worstMAE*100);
 $('reg-edit-summary').hidden=false;
 add('Visible splats',m.points.baseline.toLocaleString('en-US'),m.points.candidate.toLocaleString('en-US'),percent(m.points.reductionPct)+' fewer');
 add('Estimated scene storage',bytes(m.storageBytes.baseline),bytes(m.storageBytes.candidate),delta(m.storageBytes.regressionPct));
 add('Frame interval (p50 / p95)',times(m.frameMs.baseline),times(m.frameMs.candidate),'Descriptive');
 add('CPU submission (p50 / p95)',times(m.cpuMs.baseline),times(m.cpuMs.candidate),'Descriptive');
 add('GPU query (p50 / p95)',times(m.gpuMs.baseline),times(m.gpuMs.candidate),'Descriptive');
 const verdict=$('regression-verdict');verdict.textContent=report.passed?'Visual quality checks passed':'Visual quality checks failed';verdict.className='reg-verdict '+(report.passed?'pass':'fail');
 const checks=$('regression-checks');checks.replaceChildren();
 for(const c of report.checks){
  const li=element('li'),body=element('div');
  body.append(element('strong',c.label+' · '+numeric(c.actual,3)+' / '+numeric(c.limit,3)));
  if(c.detail)body.append(element('p',c.detail));
  li.append(element('span',c.status==='pass'?'Pass':c.status==='fail'?'Fail':'Unavailable','reg-check-token '+c.status),body);checks.append(li);
 }
 $('regression-image-note').textContent='Matched camera samples · mean '+percent(m.image.meanMAE*100)+' · worst frame '+m.image.worstFrame+' ('+percent(m.image.worstMAE*100)+') · worst 8×8 region '+percent(m.image.worstRegion.mae*100)+' at frame '+m.image.worstRegion.frame+' (x '+m.image.worstRegion.x+', y '+m.image.worstRegion.y+' in snapshot). These small color samples do not prove perceptual equivalence or quality across every viewpoint.';
 const warnings=$('regression-warnings');warnings.replaceChildren();for(const w of report.warnings||[])warnings.append(element('li',w));warnings.hidden=!warnings.childElementCount;
 buildSnapshotStrip(report,baseline,candidate,['Original','Edited']);
 $('regression-result').hidden=false;
}
export function setupRegressionLab({canCapture,capture}){
 const dialog=$('regression-dialog'),workspaces={single:{baseline:null,candidate:null},suite:{baseline:null,candidate:null},edit:{baseline:null,candidate:null}};
 const budgetInputs={maxFrameP95RegressionPct:'reg-budget-frame',maxCpuP95RegressionPct:'reg-budget-cpu',maxStorageRegressionPct:'reg-budget-storage',maxImageMAE:'reg-budget-image',maxGpuP95RegressionPct:'reg-budget-gpu'};
 const suiteInputs={maxFrameP95SpreadPct:'reg-budget-frame-spread',maxCpuP95SpreadPct:'reg-budget-cpu-spread',maxImageRepeatabilityMAE:'reg-budget-image-repeat',maxWorstFrameMAE:'reg-budget-image-worst'};
 const editInputs={maxImageMAE:'reg-edit-budget-image',maxWorstFrameMAE:'reg-edit-budget-worst',maxRegionMAE:'reg-edit-budget-region'};
 const normalFootnote=$('regression-footnote').textContent;
 let controller=null,report=null,loading=false,mode='single',normalCameraLock=true;
 const slots=()=>workspaces[mode],busy=()=>!!controller||loading;
 const status=(t,error=false)=>{const n=$('regression-status');n.textContent=t;n.classList.toggle('error',error);};
 const invalidate=()=>{report=null;$('regression-result').hidden=true;$('reg-edit-summary').hidden=true;};
 const refresh=()=>{
  const locked=busy(),ready=canCapture()&&!locked,isSuite=mode==='suite',isEdit=mode==='edit';
  for(const key of ['single','suite','edit']){
   $('reg-mode-'+key).setAttribute('aria-pressed',String(mode===key));$('reg-mode-'+key).disabled=locked;
  }
  $('reg-run-count-label').hidden=!isSuite;$('reg-run-count').disabled=locked||!isSuite;
  $('reg-suite-budgets').hidden=!isSuite;
  $('reg-performance-budgets').hidden=isEdit;$('reg-edit-budgets').hidden=!isEdit;$('reg-edit-guide').hidden=!isEdit;
  $('regression-title').textContent=isEdit?'Edit quality lab':'Regression lab';$('regression-subtitle').textContent=isEdit?'Compare an original scene and its edited variant at the same full-density view settings.':'Record the same orbit and compare actual rendering measurements.';
  $('budget-title').textContent=isEdit?'Visual quality budgets':'Regression budgets';$('reg-budget-copy').textContent=isEdit?'Set mean and worst-frame error limits; optionally gate concentrated errors in an 8×8 window. 0 means identical samples.':'Maximum allowed increase vs. baseline. A blank GPU threshold is optional.';
  $('regression-result-title').textContent=isEdit?'Edit quality report':'Comparison report';$('reg-table-baseline').textContent=isEdit?'Original':'Baseline';$('reg-table-candidate').textContent=isEdit?'Edited':'Candidate';$('reg-table-change').textContent=isEdit?'Diagnostic':'Change';
  for(const key of ['baseline','candidate']){
   const slot=slots()[key],meta=$('reg-'+key+'-meta'),label=$('reg-'+key+'-state'),first=isSuite?slot?.runs[0]:slot;
   label.textContent=slot?(isSuite?slot.runs.length+' runs':'Ready'):'Empty';label.classList.toggle('ready',!!slot);
   const slotName=isEdit?(key==='baseline'?'Original':'Edited'):(key==='baseline'?'Baseline':'Candidate');
   $('reg-'+key+'-title').textContent=slotName;
   meta.textContent=first?first.scene.name+' · '+first.scene.points.toLocaleString('en-US')+' pts · '+Math.round(first.settings.density*100)+'% density · '+first.settings.scale+'× resolution · '+first.renderer.id+' '+first.renderer.version+(first.scene.cameraFrame?' · camera recorded':' · legacy camera')+(isEdit?' · revision '+first.scene.editorLineage?.revision:''):isEdit?(key==='baseline'?'Capture an untouched scene, or import its original capture JSON.':'Edit the original scene and capture again at the locked camera, or import its edited capture JSON.'):isSuite?'Capture independent runs, import a suite, or pack 3–9 capture JSON files.':'Capture the current renderer or import a saved JSON capture.';
   const captureBtn=$('reg-'+key+'-capture'),file=$('reg-'+key+'-file'),importLabel=$('reg-'+key+'-import-label');
   captureBtn.disabled=!ready||(isEdit&&key==='candidate'&&!slots().baseline?.scene.cameraFrame);file.disabled=locked;file.multiple=isSuite;file.setAttribute('aria-label','Import '+slotName.toLowerCase()+(isSuite?' suite or captures':' capture')+' JSON');importLabel.setAttribute('aria-disabled',String(locked));$('reg-'+key+'-save').disabled=!slot||locked;
   captureBtn.textContent=isSuite?'Capture '+key+' suite':'Capture '+slotName.toLowerCase();
   importLabel.textContent=isSuite?'Import suite / runs':'Import JSON';
   captureBtn.title=!canCapture()?'WebGL2 rendering is required for live capture':isEdit&&key==='candidate'&&!slots().baseline?'Capture or import the original first':'Capture current render settings';
  }
  const base=isSuite?slots().baseline?.runs[0]:slots().baseline;
  const camera=base?.scene.cameraFrame;
  if(isEdit)$('reg-lock-camera').checked=true;
  $('reg-lock-camera').disabled=locked||!camera||isEdit;
  $('reg-camera-context').textContent=camera?((isEdit?'Locked original':'Baseline')+' camera: target ['+camera.target.map(x=>numeric(x)).join(', ')+'], distance '+numeric(camera.distance)+'.'):(isEdit?'Capture or import the original first. Edited captures must use its exact camera.':'Capture a baseline with camera metadata to lock it; legacy imports cannot supply one.');
  $('regression-compare').disabled=locked||!slots().baseline||!slots().candidate;
  $('regression-compare').textContent=isEdit?'Check visual quality':isSuite?'Compare suites':'Compare captures';
  $('regression-close').disabled=!!controller;
  $('regression-cancel').hidden=!controller;
  $('regression-context').textContent=isEdit?(canCapture()?'Live renderer ready. The original and edited slots are separate from renderer regression. Both require full-density Gaussian mode.':'Live capture unavailable. Import two compatible editor capture files for an offline quality check.'):canCapture()?(isSuite?'Run the orbit repeatedly at one setting. Adjust the renderer between variants; alternate capture order manually when collecting separate suites.':'Live renderer ready. Adjust density, footprint or quality in the studio before capturing each run.'):(isSuite?'Live capture unavailable. Import a suite or 3–9 independent captures for each variant to compare offline.':'Live capture unavailable. Import two capture files to compare without WebGL2.');
  for(const id of Object.values(budgetInputs))$(id).disabled=locked||isEdit;
  for(const id of Object.values(suiteInputs))$(id).disabled=locked||!isSuite;
  for(const id of Object.values(editInputs))$(id).disabled=locked||!isEdit;
  $('regression-footnote').textContent=isEdit?'The candidate uses the original camera frame, same renderer, footprint and scale at full Gaussian density. Image MAE is a coarse sampled color difference, not a perceptual score or guarantee of fidelity. Storage is an estimate, not total VRAM; timing is descriptive and does not determine this verdict. Nothing leaves this browser unless you export it.':normalFootnote;
 };
 for(const [key,id] of Object.entries({...budgetInputs,...suiteInputs}))$(id).value=SUITE_BUDGETS[key]??'';
 for(const [key,id] of Object.entries(editInputs))$(id).value=DEFAULT_EDIT_BUDGETS[key]??'';
 for(const next of ['single','suite','edit'])$('reg-mode-'+next).addEventListener('click',()=>{
  if(busy()||mode===next)return;if(next==='edit')normalCameraLock=$('reg-lock-camera').checked;else if(mode==='edit')$('reg-lock-camera').checked=normalCameraLock;
  mode=next;invalidate();refresh();status(mode==='edit'?'Edit quality workspace. Capture the unchanged original before editing, or import compatible captures.':mode==='suite'?'Repeated-run workspace. Capture or import each variant.':'Single-capture workspace.');
 });
 for(const key of ['baseline','candidate']){
  $('reg-'+key+'-capture').addEventListener('click',async()=>{
   if(busy()||!canCapture())return;
   const isSuite=mode==='suite',isEdit=mode==='edit',count=Number($('reg-run-count').value),name=isEdit?(key==='baseline'?'Original':'Edited'):(key==='baseline'?'Baseline':'Candidate');
   if(isEdit&&key==='candidate'&&!slots().baseline?.scene.cameraFrame){status('Capture or import the original first.',true);return;}
   if(isSuite&&(!Number.isInteger(count)||count<MIN_RUNS||count>MAX_RUNS)){status('Enter a repeat count from 3 to 9.',true);return;}
   const base=isSuite?slots().baseline?.runs[0]:slots().baseline;
   const lockedFrame=key==='candidate'&&(isEdit||$('reg-lock-camera').checked)?base?.scene.cameraFrame:undefined;
   const captureOne=(signal,onProgress)=>capture(signal,onProgress,lockedFrame);
   controller=new AbortController();invalidate();refresh();
   const progress=(phase,done,total)=>{status(phase+' · '+done+' / '+total);const p=$('regression-progress');p.hidden=false;p.max=total;p.value=done;};
   try{
    const value=isSuite?await captureSuite(count,captureOne,controller.signal,progress):validateCapture(await captureOne(controller.signal,progress));
    if(controller.signal.aborted)throw new Error('Capture cancelled.');
    if(isEdit)validateEditSlot(value,key);
    slots()[key]=value;status(name+(isSuite?' suite captured: '+value.runs.length+' completed runs.':' captured.')+(lockedFrame?' Matched baseline camera.':'')+(isEdit?(key==='baseline'?' Return to the studio and edit the original scene.':' Check visual quality against the original.'):' Save JSON or capture the other variant.'));
   }catch(e){status((e.message||'Capture failed.')+' Previous saved slot preserved.',true);}
   finally{controller=null;$('regression-progress').hidden=true;refresh();}
  });
  $('reg-'+key+'-file').addEventListener('change',async e=>{
   const files=Array.from(e.target.files||[]);if(!files.length||busy()){e.target.value='';return;}
   loading=true;refresh();
   try{
    const value=await readComparisonFiles(files,mode);if(mode==='edit')validateEditSlot(value,key);slots()[key]=value;invalidate();
    status((mode==='edit'?(key==='baseline'?'Original':'Edited'):(key==='baseline'?'Baseline':'Candidate'))+(mode==='suite'?' suite imported: '+value.runs.length+' runs.':' capture imported.'));
   }catch(err){status((err.message||'Invalid capture JSON.')+' Previous saved slot preserved.',true);}
   finally{e.target.value='';loading=false;refresh();}
  });
  $('reg-'+key+'-save').addEventListener('click',()=>{if(!busy()&&slots()[key])captureJson(mode==='edit'?'edit-'+(key==='baseline'?'original':'edited'):key+(mode==='suite'?'.suite':''),slots()[key]);});
 }
 for(const id of [...Object.values(budgetInputs),...Object.values(suiteInputs),...Object.values(editInputs)])$(id).addEventListener('input',invalidate);
 $('regression-compare').addEventListener('click',()=>{
  if(!slots().baseline||!slots().candidate||busy())return;
  try{
   const isSuite=mode==='suite',isEdit=mode==='edit',budgets={};
   for(const [key,id] of Object.entries(isEdit?editInputs:isSuite?{...budgetInputs,...suiteInputs}:budgetInputs)){
    const node=$(id);
    if(node.value===''&&(key==='maxGpuP95RegressionPct'||key==='maxRegionMAE')){budgets[key]=null;continue;}
    if(node.value===''||!node.checkValidity())throw new Error('Enter a valid nonnegative threshold for each required budget.');
    budgets[key]=Number(node.value);
   }
   report=isEdit?compareEditQuality(slots().baseline,slots().candidate,budgets):isSuite?compareSuites(slots().baseline,slots().candidate,budgets):compareCaptures(slots().baseline,slots().candidate,budgets);
   if(isEdit)displayEditReport(report,slots().baseline,slots().candidate);else displayReport(report,slots().baseline,slots().candidate,isSuite);
   status(isEdit?'Edit quality check complete. Timing and storage remain descriptive. Export the report or budgets for repeatable review.':'Comparison complete. Export the report to use the same budgets in CI.');
  }catch(err){invalidate();status(err.message||'Comparison failed.',true);}
 });
 $('regression-json').addEventListener('click',()=>{if(report&&!busy())download('splatfield-'+(mode==='edit'?'edit-':mode==='suite'?'suite-':'')+'comparison.json',JSON.stringify(report,null,2),'application/json');});
 $('regression-html').addEventListener('click',()=>{if(report&&!busy())download('splatfield-'+(mode==='edit'?'edit-':mode==='suite'?'suite-':'')+'comparison.html',mode==='edit'?editQualityReportHtml(report):mode==='suite'?suiteReportHtml(report):reportHtml(report),'text/html');});
 $('regression-budgets').addEventListener('click',()=>{if(report&&!busy())download('splatfield-'+(mode==='edit'?'edit-':mode==='suite'?'suite-':'')+'budgets.json',JSON.stringify(report.budgets,null,2),'application/json');});
 $('open-regression').addEventListener('click',()=>{refresh();if(!dialog.open)dialog.showModal();});
 $('regression-close').addEventListener('click',()=>{if(!controller)dialog.close();});
 const cancel=()=>controller?.abort();
 $('regression-cancel').addEventListener('click',cancel);
 dialog.addEventListener('cancel',e=>{if(controller){e.preventDefault();cancel();}});
 refresh();return {refresh,cancel};
}
