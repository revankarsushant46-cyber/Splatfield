/** Repeat-run comparison. One run is the sampling unit, never an individual frame. */
import {DEFAULT_BUDGETS,validateCapture,validateBudgets,stats,regressionPct,snapshotMAE,cameraAlignment,GPU_REQUIRED_SAMPLES} from './regression-compare.mjs';
export const SUITE_SCHEMA='splatfield.suite.v1';
export const SUITE_REPORT_SCHEMA='splatfield.suite-report.v1';
export const MIN_RUNS=3,MAX_RUNS=9;
export const SUITE_BUDGETS=Object.freeze({...DEFAULT_BUDGETS,
 maxFrameP95SpreadPct:35,maxCpuP95SpreadPct:50,maxImageRepeatabilityMAE:.005,maxWorstFrameMAE:.06});
const extraBudgetKeys=['maxFrameP95SpreadPct','maxCpuP95SpreadPct','maxImageRepeatabilityMAE','maxWorstFrameMAE'];
const fail=(message)=>{throw new TypeError(message);};
function sameVariant(a,b){
 return a.renderer.id===b.renderer.id&&a.renderer.version===b.renderer.version&&a.scene.name===b.scene.name&&
 a.scene.points===b.scene.points&&a.scene.fingerprint===b.scene.fingerprint&&
 ((!a.scene.cameraFrame&&!b.scene.cameraFrame)||cameraAlignment(a.scene.cameraFrame,b.scene.cameraFrame)==='matched')&&
 a.environment.id===b.environment.id&&a.environment.timer===b.environment.timer&&
 Object.keys(a.settings).every(k=>a.settings[k]===b.settings[k]);
}
export function validateSuite(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||value.schema!==SUITE_SCHEMA||!Array.isArray(value.runs))fail('suite: expected schema and runs array');
 if(value.runs.length<MIN_RUNS||value.runs.length>MAX_RUNS)fail('suite.runs: expected '+MIN_RUNS+'–'+MAX_RUNS+' independent captures');
 const seen=new Set();
 value.runs.forEach((run,i)=>{
  validateCapture(run);
  const time=Date.parse(run.capturedAt);
  if(seen.has(time))fail('suite.runs['+i+']: duplicate capture timestamp; use independent runs');
  seen.add(time);
  if(!sameVariant(value.runs[0],run))fail('suite.runs['+i+']: renderer, scene identity, camera frame, environment, or settings differ; repeat the same variant');
 });
 return value;
}
export function createSuite(runs){return validateSuite({schema:SUITE_SCHEMA,runs:[...runs]});}

/** Sequentially capture fresh warm-up/timed/snapshot passes. Incomplete suites
 * are discarded by the caller; previous saved slot remains unchanged. */
export async function captureSuite(count,capture,signal,onProgress=()=>{}){
 if(!Number.isInteger(count)||count<MIN_RUNS||count>MAX_RUNS)fail('Repeat count must be '+MIN_RUNS+'–'+MAX_RUNS+'.');
 const runs=[];
 for(let i=0;i<count;i++){
  if(signal?.aborted)throw new Error('Capture cancelled.');
  const run=await capture(signal,(phase,done,total)=>onProgress('Run '+(i+1)+' / '+count+' · '+phase,done,total));
  validateCapture(run);
  if(runs.length&&!sameVariant(runs[0],run))fail('Capture settings, camera frame or scene changed during repeated run.');
  runs.push(run);
 }
 if(signal?.aborted)throw new Error('Capture cancelled.');
 return createSuite(runs);
}

const median=(values)=>{
 if(!values.length)return null;
 const sorted=[...values].sort((a,b)=>a-b),i=Math.floor(sorted.length/2);
 return sorted.length%2?sorted[i]:((sorted[i-1]+sorted[i])/2);
};
function spread(values){
 const middle=median(values),min=Math.min(...values),max=Math.max(...values);
 const spreadPct=middle===0?(min===max?0:null):(max-min)/middle*100;
 return {median:middle,min,max,mad:median(values.map(v=>Math.abs(v-middle))),spreadPct:Number.isFinite(spreadPct)?spreadPct:null,values:[...values]};
}
function timing(runs,key){
 const perRun=runs.map(r=>stats(r.measurements[key]));
 const enoughSamples=s=>s&&(key!=='gpuMs'||s.samples>=30);
 const qualified=s=>!!enoughSamples(s)&&(key==='frameMs'||s.p95>0)&&
  (key!=='gpuMs'||s.samples===GPU_REQUIRED_SAMPLES);
 // Keep the measured zero and partial timing visible in descriptive stats,
 // but count only complete GPU coverage as qualified. A positive median
 // cannot rescue unresolved timing or a missing (potentially slow) orbit tail.
 const measured=perRun.filter(enoughSamples);
 if(!measured.length)return null;
 const p95=spread(measured.map(s=>s.p95));
 return {p50:median(measured.map(s=>s.p50)),p95:p95.median,runP95:p95,
  totalRuns:runs.length,validRuns:perRun.filter(qualified).length,samples:measured.reduce((n,s)=>n+s.samples,0),
  perRun:perRun.map(s=>s?{...s,qualified:qualified(s)}:null)};
}
function pairTiming(b,c,key){
 const baseline=timing(b,key),candidate=timing(c,key);
 const complete=baseline&&candidate&&baseline.validRuns===baseline.totalRuns&&candidate.validRuns===candidate.totalRuns;
 return {baseline,candidate,regressionPct:complete?regressionPct(baseline.p95,candidate.p95):null};
}
function scalar(b,c,key){
 const baselineRange=spread(b.map(r=>r.measurements[key])),candidateRange=spread(c.map(r=>r.measurements[key]));
 return {baseline:baselineRange.median,candidate:candidateRange.median,regressionPct:regressionPct(baselineRange.median,candidateRange.median),baselineRange,candidateRange};
}
function imagePair(a,b){
 return a.snapshots.map((x,i)=>snapshotMAE(x.rgba,b.snapshots[i].rgba,a.protocol.background));
}
function repeatability(runs){
 let sum=0,n=0,worst=0;
 for(let i=0;i<runs.length;i++)for(let j=i+1;j<runs.length;j++)for(const v of imagePair(runs[i],runs[j])){sum+=v;n++;worst=Math.max(worst,v);}
 return {meanMAE:sum/n,worstMAE:worst,frameComparisons:n};
}
function compareImages(b,c){
 const frames=b[0].protocol.snapshotIndices.map(frame=>({frame,sum:0,count:0,worstMAE:0}));
 let worstMAE=-1,worstPair=null,worstFrame=null;
 for(let i=0;i<b.length;i++)for(let j=0;j<c.length;j++)imagePair(b[i],c[j]).forEach((mae,k)=>{
  const f=frames[k];f.sum+=mae;f.count++;f.worstMAE=Math.max(f.worstMAE,mae);
  if(mae>worstMAE){worstMAE=mae;worstPair={baselineRun:i+1,candidateRun:j+1};worstFrame=f.frame;}
 });
 const list=frames.map(({frame,sum,count,worstMAE})=>({frame,mae:sum/count,worstMAE}));
 return {meanMAE:list.reduce((s,f)=>s+f.mae,0)/list.length,worstMAE,worstFrame,worstPair,frames:list,
  crossPairs:b.length*c.length,baselineRepeatability:repeatability(b),candidateRepeatability:repeatability(c)};
}
function validateSuiteBudgets(budgets){
 if(!budgets||typeof budgets!=='object'||Array.isArray(budgets)||Object.keys(budgets).length!==Object.keys(SUITE_BUDGETS).length||Object.keys(budgets).some(key=>!Object.hasOwn(SUITE_BUDGETS,key)))fail('suite budgets: wrong field set');
 validateBudgets(Object.fromEntries(Object.keys(DEFAULT_BUDGETS).map(key=>[key,budgets[key]])));
 for(const key of extraBudgetKeys){
  const v=budgets[key],max=key.endsWith('MAE')?1:10000;
  if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>max)fail('suite budgets.'+key+': expected number 0–'+max);
 }
 return {...budgets};
}
function metadata(runs){
 const {renderer,scene,settings,environment}=runs[0];
 return {renderer:{...renderer},scene:{...scene},settings:{...settings},environment:{...environment},runs:runs.length,captureTimes:runs.map(r=>r.capturedAt)};
}
export function compareSuites(baseline,candidate,budgets=SUITE_BUDGETS){
 validateSuite(baseline);validateSuite(candidate);budgets=validateSuiteBudgets(budgets);
 const b=baseline.runs,c=candidate.runs;
 if(b.length!==c.length)fail('Compare suites with an equal number of independent captures.');
 if(b[0].environment.id!==c[0].environment.id||b[0].environment.timer!==c[0].environment.timer)fail('Suite environments differ; repeat on the same browser/device/timer.');
 const metrics={frameMs:pairTiming(b,c,'frameMs'),cpuMs:pairTiming(b,c,'cpuMs'),gpuMs:pairTiming(b,c,'gpuMs'),
  storageBytes:scalar(b,c,'storageBytes'),submittedSplats:scalar(b,c,'submittedSplats'),image:compareImages(b,c)};
 const checks=[];
 const gate=(key,label,actual,limit,detail,required=true)=>{
  const status=actual===null||limit===null?'unavailable':actual<=limit?'pass':'fail';
  checks.push({key,label,actual,limit,status,detail,required});
 };
 const timingNote='Median of per-run nearest-rank p95 values. Each run has equal weight; no frame pooling. Every CPU/GPU run must have a positive p95; an unresolved run cannot pass a configured gate even when the median is positive.';
 gate('frameP95','Frame p95 regression (%)',metrics.frameMs.regressionPct,budgets.maxFrameP95RegressionPct,timingNote);
 gate('cpuP95','CPU p95 regression (%)',metrics.cpuMs.regressionPct,budgets.maxCpuP95RegressionPct,timingNote);
 gate('gpuP95','GPU p95 regression (%)',metrics.gpuMs.regressionPct,budgets.maxGpuP95RegressionPct,timingNote+' GPU requires all 60 orbit-frame samples in every run; partial coverage can omit expensive views.',budgets.maxGpuP95RegressionPct!==null);
 gate('storage','Estimated storage regression (%)',metrics.storageBytes.regressionPct,budgets.maxStorageRegressionPct,'Compares median per-run texture/index storage estimates.');
 const span=(value)=>value&&value.validRuns===value.totalRuns?value.runP95.spreadPct:null,combined=(m)=>span(m.baseline)===null||span(m.candidate)===null?null:Math.max(span(m.baseline),span(m.candidate));
 const spreadNote='Worst of baseline and candidate run p95 spread: (maximum − minimum) / median × 100. A failed or unavailable stability budget means rerun under comparable conditions.';
 gate('frameSpread','Frame p95 repeat-run spread (%)',combined(metrics.frameMs),budgets.maxFrameP95SpreadPct,spreadNote);
 gate('cpuSpread','CPU p95 repeat-run spread (%)',combined(metrics.cpuMs),budgets.maxCpuP95SpreadPct,spreadNote);
 const im=metrics.image,alignment=cameraAlignment(b[0].scene.cameraFrame,c[0].scene.cameraFrame);
 im.cameraAlignment=alignment;
 const cameraNote='Recorded orbit target or distance differs; image gates unavailable. Match baseline camera and recapture.';
 gate('image','Mean cross-run image MAE',alignment==='different'?null:im.meanMAE,budgets.maxImageMAE,alignment==='different'?cameraNote:'Equal weighting of every cross-variant run pair and matching camera frame, normalized composited RGB error.');
 gate('worstImage','Worst cross-run frame MAE',alignment==='different'?null:im.worstMAE,budgets.maxWorstFrameMAE,alignment==='different'?cameraNote:'Maximum single matching-frame error across all cross-variant run pairs.');
 gate('repeatImage','Within-variant image repeatability MAE',Math.max(im.baselineRepeatability.worstMAE,im.candidateRepeatability.worstMAE),budgets.maxImageRepeatabilityMAE,'Maximum image deviation between distinct repeated runs of the same variant.');
 const warnings=[
  'Run-level ranges, median absolute deviation and stability budgets describe variability; these are not confidence intervals or statistical significance tests.',
  'Use the same foreground browser/device, comparable thermal conditions and system load. Alternate test order independently to avoid order effects; repeated runs are sequential, not randomized.',
  'Frame intervals include browser scheduling. CPU submission is not completed GPU time; storage estimates exclude total VRAM.',
  'Image error is based on three coarse 32 × 32 composited color samples per run. Align candidate assets spatially before comparing.',
  'A matching environment fingerprint does not prove identical hardware or settings outside the capture contract.'
 ];
 if(alignment==='unknown')warnings.push('One or both variants lack a recorded camera frame (legacy schema); camera alignment is unverified.');
 if(alignment==='different')warnings.push(cameraNote);
 if(!b[0].scene.fingerprint||!c[0].scene.fingerprint)warnings.push('One or both variants use legacy captures without SHA-256 scene attribute fingerprints; name and point count alone cannot validate scene identity.');
 if(b[0].scene.fingerprint&&c[0].scene.fingerprint&&b[0].scene.fingerprint!==c[0].scene.fingerprint)warnings.push('Scene attributes differ; verify the candidate is the intended optimization variant.');
 if(b[0].scene.name!==c[0].scene.name||b[0].scene.points!==c[0].scene.points)warnings.push('Scene label or point count differs; verify intended candidate asset and bounds.');
 if(b[0].renderer.id!==c[0].renderer.id||b[0].renderer.version!==c[0].renderer.version)warnings.push('Renderer ID/version differs; verify adapter and protocol compatibility.');
 if(b[0].settings.rawPoints!==c[0].settings.rawPoints)warnings.push('Raw-point and Gaussian modes are not visually equivalent.');
 if(metrics.gpuMs.regressionPct===null)warnings.push('GPU comparison unavailable: every run in both variants needs all 60 completed non-disjoint samples and positive p95. Re-capture partial runs.');
 if(metrics.cpuMs.regressionPct===null)warnings.push('CPU comparison unavailable: at least one run has zero p95, which may reflect browser timer resolution.');
 return {schema:SUITE_REPORT_SCHEMA,baseline:metadata(b),candidate:metadata(c),protocol:structuredClone(b[0].protocol),budgets,metrics,checks,passed:checks.every(x=>!x.required||x.status==='pass'),warnings};
}

const escape=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const format=v=>Number.isFinite(v)?Number(v.toFixed(4)).toLocaleString('en-US',{maximumFractionDigits:4}):'—';
export function suiteReportHtml(report){
 if(report?.schema!==SUITE_REPORT_SCHEMA)fail('Unsupported suite report schema.');
 const row=(items)=>'<tr>'+items.map(v=>'<td>'+escape(v)+'</td>').join('')+'</tr>';
 const series=(t)=>t?format(t.p95)+' ms; '+t.validRuns+'/'+t.totalRuns+' valid runs':'—';
 const range=t=>t?format(t.runP95.min)+' – '+format(t.runP95.max)+' (MAD '+format(t.runP95.mad)+')':'—';
 const m=report.metrics,rows=[];
 for(const [name,key] of [['Frame','frameMs'],['CPU','cpuMs'],['GPU','gpuMs']])rows.push(row([name,series(m[key].baseline),series(m[key].candidate),format(m[key].regressionPct),range(m[key].baseline),range(m[key].candidate)]));
 const runRows=[];
 for(let i=0;i<report.baseline.runs;i++)runRows.push(row([i+1, ...['frameMs','cpuMs','gpuMs'].flatMap(key=>[format(m[key].baseline?.perRun[i]?.p95),format(m[key].candidate?.perRun[i]?.p95)])]));
 const checks=report.checks.map(c=>row([c.label,format(c.actual),format(c.limit),c.status+(c.required?'':' (optional)'),c.detail])).join('');
 const line=v=>[v.scene.name,v.renderer.id+' '+v.renderer.version,v.runs+' runs',v.scene.fingerprint||'Identity unavailable',v.scene.cameraFrame?'Camera target ['+v.scene.cameraFrame.target.map(format).join(', ')+'] · distance '+format(v.scene.cameraFrame.distance):'Camera frame unavailable'].map(escape).join('<br>');
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Splatfield repeated-run report</title><style>body{margin:0;padding:24px;background:#edf0ed;color:#202b2c;font:15px/1.5 system-ui,sans-serif}main{max-width:1180px;margin:auto;background:white;padding:24px;border:1px solid #d6dbd5;border-radius:12px}h1,h2{line-height:1.25}h1{font-size:2rem}h2{margin-top:2rem;font-size:1.25rem}table{border-collapse:collapse;width:100%;font-size:.875rem}td,th{padding:10px;border-bottom:1px solid #d6dbd5;vertical-align:top;text-align:left;overflow-wrap:anywhere}th{background:#e7ebe7}.pane{overflow:auto}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px}.summary div{background:#f3f5f2;padding:14px;overflow-wrap:anywhere}.pass{color:#34593b}.fail{color:#994936}</style></head><body><main><h1>Repeated-run regression report</h1><p class="'+(report.passed?'pass':'fail')+'"><strong>'+(report.passed?'PASS — all required budgets met':'FAIL — required budget missed or unavailable')+'</strong></p><div class="summary"><div><b>Baseline</b><br>'+line(report.baseline)+'</div><div><b>Candidate</b><br>'+line(report.candidate)+'</div></div><p>Orbit-v1 · 60 measured frames per run · 12 warm-up frames · matching camera samples. Run-level median p95 and median absolute deviation (MAD).</p><h2>Timing summary</h2><div class="pane"><table><thead><tr><th>Metric</th><th>Baseline p95</th><th>Candidate p95</th><th>Change (%)</th><th>Baseline range (ms)</th><th>Candidate range (ms)</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div><h2>Individual runs (p95, ms)</h2><div class="pane"><table><thead><tr><th>Run</th><th>Frame base</th><th>Frame candidate</th><th>CPU base</th><th>CPU candidate</th><th>GPU base</th><th>GPU candidate</th></tr></thead><tbody>'+runRows.join('')+'</tbody></table></div><h2>Image comparison</h2><p>Camera frame: '+escape(m.image.cameraAlignment??'unknown')+'</p><p>Mean MAE '+escape(format(m.image.meanMAE))+' · worst MAE '+escape(format(m.image.worstMAE))+' at frame '+escape(m.image.worstFrame)+', baseline run '+escape(m.image.worstPair.baselineRun)+', candidate run '+escape(m.image.worstPair.candidateRun)+' · '+escape(m.image.crossPairs)+' cross-variant run pairs.</p><p>Within-variant worst MAE: baseline '+escape(format(m.image.baselineRepeatability.worstMAE))+' · candidate '+escape(format(m.image.candidateRepeatability.worstMAE))+'</p><h2>Storage and submitted splats</h2><p>Texture/index estimate (bytes): '+escape(format(m.storageBytes.baseline))+' / '+escape(format(m.storageBytes.candidate))+' · submitted splats: '+escape(format(m.submittedSplats.baseline))+' / '+escape(format(m.submittedSplats.candidate))+'</p><h2>Budget gates</h2><div class="pane"><table><thead><tr><th>Check</th><th>Actual</th><th>Maximum</th><th>Result</th><th>Method</th></tr></thead><tbody>'+checks+'</tbody></table></div><h2>Limits</h2><ul>'+report.warnings.map(w=>'<li>'+escape(w)+'</li>').join('')+'</ul></main></body></html>';
}
