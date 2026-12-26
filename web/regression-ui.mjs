import {DEFAULT_BUDGETS,validateCapture,compareCaptures,reportHtml} from './regression-compare.mjs';
const MAX_CAPTURE_FILE=2*1024*1024;
const $=id=>document.getElementById(id);
const numeric=(n,d=2)=>Number.isFinite(n)?n.toFixed(d):'Not measured';
const delta=(n)=>Number.isFinite(n)?(n>0?'+':'')+n.toFixed(1)+'%':'—';
function element(tag,text,cls){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;}
function download(name,text,type){
 const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function captureJson(name,capture){download('splatfield-'+name+'.json',JSON.stringify(capture,null,2),'application/json');}
function makeImage(snapshot,size,label){
 const canvas=element('canvas');canvas.width=canvas.height=size;
 canvas.setAttribute('role','img');canvas.setAttribute('aria-label',label);
 const ctx=canvas.getContext('2d');ctx.putImageData(new ImageData(new Uint8ClampedArray(snapshot.rgba),size,size),0,0);
 return canvas;
}
function buildSnapshotStrip(report,baseline,candidate){
 const strip=$('regression-snapshots');strip.replaceChildren();
 for(const info of report.metrics.image.frames){
  const section=element('section',undefined,'reg-snapshot');
  section.append(element('strong','Frame '+info.frame+' · '+numeric(info.mae*100,2)+'% MAE'));
  const pair=element('div',undefined,'reg-snapshot-pair');
  for(const [capture,name] of [[baseline,'Baseline'],[candidate,'Candidate']]){
   const snap=capture.snapshots.find(v=>v.frame===info.frame),figure=element('figure');
   figure.append(makeImage(snap,capture.protocol.snapshotSize,name+' frame '+info.frame),element('figcaption',name));pair.append(figure);
  }
  section.append(pair);strip.append(section);
 }
}
function displayReport(report,baseline,candidate){
 const metrics=$('regression-results-body');metrics.replaceChildren();
 const add=(name,b,c,change)=>{const tr=element('tr');for(const [i,v] of [name,b,c,change].entries()){const td=element(i===0?'th':'td',v);if(i===0)td.scope='row';tr.append(td);}metrics.append(tr);};
 const m=report.metrics;
 const times=(t)=>t?numeric(t.p50)+' / '+numeric(t.p95)+' ms':'Not measured';
 const bytes=n=>numeric(n/1048576,2)+' MiB';
 add('Frame interval (p50 / p95)',times(m.frameMs.baseline),times(m.frameMs.candidate),delta(m.frameMs.regressionPct));
 add('CPU submission (p50 / p95)',times(m.cpuMs.baseline),times(m.cpuMs.candidate),delta(m.cpuMs.regressionPct));
 add('GPU query (p50 / p95)',times(m.gpuMs.baseline),times(m.gpuMs.candidate),delta(m.gpuMs.regressionPct));
 add('Estimated scene storage',bytes(m.storageBytes.baseline),bytes(m.storageBytes.candidate),delta(m.storageBytes.regressionPct));
 add('Submitted splats',String(m.submittedSplats.baseline),String(m.submittedSplats.candidate),delta(m.submittedSplats.regressionPct));
 const verdict=$('regression-verdict');verdict.textContent=report.passed?'Budget checks passed':'Budget checks failed';verdict.className='reg-verdict '+(report.passed?'pass':'fail');
 const checks=$('regression-checks');checks.replaceChildren();
 for(const c of report.checks){const li=element('li'),body=element('div');body.append(element('strong',c.label+' · '+numeric(c.actual,3)+' / '+numeric(c.limit,3)));if(c.status==='unavailable')body.append(element('p',c.detail));li.append(element('span',c.status==='pass'?'Pass':c.status==='fail'?'Fail':'Unavailable','reg-check-token '+c.status),body);checks.append(li);}
 $('regression-image-note').textContent='Mean absolute color difference: '+numeric(m.image.meanMAE*100,2)+'% · worst frame '+m.image.worstFrame+' ('+numeric(m.image.worstMAE*100,2)+'%). Three downsampled color samples, not a complete perceptual score.';
 const warnings=$('regression-warnings');warnings.replaceChildren();for(const w of report.warnings||[])warnings.append(element('li',w));warnings.hidden=!warnings.childElementCount;
 buildSnapshotStrip(report,baseline,candidate);
 $('regression-result').hidden=false;
}
export function setupRegressionLab({canCapture,capture}){
 const dialog=$('regression-dialog'),slots={baseline:null,candidate:null},budgetInputs={maxFrameP95RegressionPct:'reg-budget-frame',maxCpuP95RegressionPct:'reg-budget-cpu',maxStorageRegressionPct:'reg-budget-storage',maxImageMAE:'reg-budget-image',maxGpuP95RegressionPct:'reg-budget-gpu'};
 let controller=null,report=null,loading=false;
 const status=(t,error=false)=>{const n=$('regression-status');n.textContent=t;n.classList.toggle('error',error);};
 const invalidate=()=>{report=null;$('regression-result').hidden=true;};
 const refresh=()=>{
  const busy=!!controller||loading,ready=canCapture()&&!busy;
  for(const key of ['baseline','candidate']){
   const slot=slots[key],meta=$('reg-'+key+'-meta'),label=$('reg-'+key+'-state');
   label.textContent=slot?'Ready':'Empty';label.classList.toggle('ready',!!slot);
   meta.textContent=slot?slot.scene.name+' · '+slot.scene.points.toLocaleString('en-US')+' pts · '+Math.round(slot.settings.density*100)+'% density · '+slot.settings.scale+'× resolution · '+slot.renderer.id+' '+slot.renderer.version:'Capture the current renderer or import a saved JSON capture.';
   $('reg-'+key+'-capture').disabled=!ready;$('reg-'+key+'-file').disabled=busy;$('reg-'+key+'-save').disabled=!slot||busy;
   $('reg-'+key+'-capture').title=canCapture()?'Capture current render settings':'WebGL2 rendering is required for live capture';
  }
  $('regression-compare').disabled=busy||!slots.baseline||!slots.candidate;
  $('regression-close').disabled=!!controller;
  $('regression-cancel').hidden=!controller;
  $('regression-context').textContent=canCapture()?'Live renderer ready. Adjust density, footprint or quality in the studio before capturing each run.':'Live capture unavailable. Import two capture files to compare without WebGL2.';
  for(const id of Object.values(budgetInputs))$(id).disabled=busy;
 };
 for(const [key,id] of Object.entries(budgetInputs))$(id).value=DEFAULT_BUDGETS[key]??'';
 for(const key of ['baseline','candidate']){
  $('reg-'+key+'-capture').addEventListener('click',async()=>{
   if(controller||loading||!canCapture())return;
   controller=new AbortController();invalidate();refresh();
   try{
    const value=await capture(controller.signal,(phase,done,total)=>{status(phase+' · '+done+' / '+total);const p=$('regression-progress');p.hidden=false;p.max=total;p.value=done;});
    validateCapture(value);slots[key]=value;status((key==='baseline'?'Baseline':'Candidate')+' captured. You can save the JSON or capture the second run.');
   }catch(e){status(e.message||'Capture failed.',true);}
   finally{controller=null;$('regression-progress').hidden=true;refresh();}
  });
  $('reg-'+key+'-file').addEventListener('change',async e=>{
   const file=e.target.files?.[0];if(!file||controller||loading)return;
   loading=true;refresh();
   try{
    if(file.size>MAX_CAPTURE_FILE)throw new Error('Capture JSON exceeds the 2 MiB import limit.');
    const value=JSON.parse(await file.text());validateCapture(value);slots[key]=value;invalidate();
    status((key==='baseline'?'Baseline':'Candidate')+' capture imported.');
   }catch(err){status(err.message||'Invalid capture JSON.',true);}
   finally{e.target.value='';loading=false;refresh();}
  });
  $('reg-'+key+'-save').addEventListener('click',()=>{if(slots[key])captureJson(key,slots[key]);});
 }
 for(const id of Object.values(budgetInputs))$(id).addEventListener('input',invalidate);
 $('regression-compare').addEventListener('click',()=>{
  if(!slots.baseline||!slots.candidate||controller||loading)return;
  try{
   const budgets={};
   for(const [key,id] of Object.entries(budgetInputs)){
    const node=$(id);
    if(node.value===''&&key==='maxGpuP95RegressionPct'){budgets[key]=null;continue;}
    if(node.value===''||!node.checkValidity())throw new Error('Enter a valid nonnegative threshold for each required budget.');
    budgets[key]=Number(node.value);
   }
   report=compareCaptures(slots.baseline,slots.candidate,budgets);
   displayReport(report,slots.baseline,slots.candidate);status('Comparison complete. Export the report to use the same budgets in CI.');
  }catch(err){invalidate();status(err.message||'Comparison failed.',true);}
 });
 $('regression-json').addEventListener('click',()=>{if(report)download('splatfield-comparison.json',JSON.stringify(report,null,2),'application/json');});
 $('regression-html').addEventListener('click',()=>{if(report)download('splatfield-comparison.html',reportHtml(report),'text/html');});
 $('regression-budgets').addEventListener('click',()=>{if(report)download('splatfield-budgets.json',JSON.stringify(report.budgets,null,2),'application/json');});
 $('open-regression').addEventListener('click',()=>{refresh();if(!dialog.open)dialog.showModal();});
 $('regression-close').addEventListener('click',()=>{if(!controller)dialog.close();});
 const cancel=()=>controller?.abort();
 $('regression-cancel').addEventListener('click',cancel);
 dialog.addEventListener('cancel',e=>{if(controller){e.preventDefault();cancel();}});
 refresh();return {refresh,cancel};
}
