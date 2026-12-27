/** Deterministic capture validation, comparison and self-contained HTML reports. */
export const DEFAULT_BUDGETS = Object.freeze({
  maxFrameP95RegressionPct: 20,
  maxCpuP95RegressionPct: 25,
  maxStorageRegressionPct: 20,
  maxImageMAE: 0.03,
  maxGpuP95RegressionPct: null,
});
const PROTOCOL = Object.freeze({
  path: 'orbit-v1', frames: 60, warmup: 12, width: 800, height: 450,
  snapshotSize: 32, snapshotIndices: [0, 20, 40], background: [213, 202, 187],
});
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_POINTS = 100_000_000;
// v1 captures do not carry frame indices for partial GPU samples. Built-in
// capture polls its query queue in order, so missing tail results can bias p95.
// Only complete orbit coverage qualifies for a relative GPU comparison.
export const GPU_REQUIRED_SAMPLES = PROTOCOL.frames;
const fail = (path, message) => { throw new TypeError(path + ': ' + message); };
function record(value, keys, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected an object');
  for (const key of keys) if (!Object.hasOwn(value, key)) fail(path + '.' + key, 'required');
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(path + '.' + key, 'unknown field');
}
function str(value, path, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) fail(path, 'invalid string');
}
function num(value, path, min, max, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail(path, 'expected a finite ' + (integer ? 'integer' : 'number') + ' between ' + min + ' and ' + max);
}
function array(value, path, min, max, validate) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, 'invalid array length (expected ' + min + '–' + max + ')');
  for (let i = 0; i < value.length; i++) validate(value[i], path + '[' + i + ']');
}
function fixedArray(value, expected, path) {
  if (!Array.isArray(value) || value.length !== expected.length) fail(path, 'does not match orbit-v1 protocol');
  for (let i=0;i<expected.length;i++) if(value[i]!==expected[i]) fail(path, 'does not match orbit-v1 protocol');
}
// Camera geometry is expressed in renderer scene coordinates, not source-file
// coordinates. Equality is exact by design; use a copied baseline frame.
export function validateCameraFrame(frame) {
  record(frame,['target','distance'],'scene.cameraFrame');
  array(frame.target,'scene.cameraFrame.target',3,3,(v,p)=>num(v,p,-1e9,1e9));
  num(frame.distance,'scene.cameraFrame.distance',.5,95);
  return frame;
}
export function cameraAlignment(a,b) {
  if(!a||!b)return 'unknown';
  return a.distance===b.distance&&a.target.every((v,i)=>v===b.target[i])?'matched':'different';
}
// Optional app-declared editor source identity. Not a signed attestation
// and not a digest of the original PLY file or its discarded metadata.
export function validateEditorLineage(lineage,{points,fingerprint}) {
  record(lineage,['sourceFingerprint','sourcePoints','revision'],'scene.editorLineage');
  if(typeof lineage.sourceFingerprint!=='string'||!/^sha256:[0-9a-f]{64}$/.test(lineage.sourceFingerprint))fail('scene.editorLineage.sourceFingerprint','expected a SHA-256 source scene fingerprint');
  num(lineage.sourcePoints,'scene.editorLineage.sourcePoints',1,250000,true);
  num(lineage.revision,'scene.editorLineage.revision',0,Number.MAX_SAFE_INTEGER,true);
  if(!Number.isSafeInteger(points)||points<1||points>lineage.sourcePoints)fail('scene.editorLineage.sourcePoints','source must contain every visible point');
  if(typeof fingerprint!=='string'||!/^sha256:[0-9a-f]{64}$/.test(fingerprint))fail('scene.fingerprint','current fingerprint required with editor lineage');
  if(lineage.revision===0&&(fingerprint!==lineage.sourceFingerprint||points!==lineage.sourcePoints))fail('scene.editorLineage','revision zero must match the source fingerprint and point count');
  return lineage;
}
export function validateCapture(capture) {
  record(capture, ['schema','renderer','scene','protocol','settings','measurements','snapshots','environment','capturedAt'], 'capture');
  if (capture.schema !== 'splatfield.capture.v1') fail('capture.schema', 'unsupported capture version');
  record(capture.renderer, ['id','version'], 'renderer');
  str(capture.renderer.id,'renderer.id',128);str(capture.renderer.version,'renderer.version',64);
  record(capture.scene,['name','points',...(capture.scene&&Object.hasOwn(capture.scene,'fingerprint')?['fingerprint']:[]),...(capture.scene&&Object.hasOwn(capture.scene,'cameraFrame')?['cameraFrame']:[]),...(capture.scene&&Object.hasOwn(capture.scene,'editorLineage')?['editorLineage']:[])],'scene');
  if(Object.hasOwn(capture.scene,'cameraFrame'))validateCameraFrame(capture.scene.cameraFrame);
  if(Object.hasOwn(capture.scene,'fingerprint')&&(typeof capture.scene.fingerprint!=='string'||!/^sha256:[0-9a-f]{64}$/.test(capture.scene.fingerprint))) fail('scene.fingerprint','expected a SHA-256 scene attribute fingerprint');
  str(capture.scene.name,'scene.name',1024);num(capture.scene.points,'scene.points',1,MAX_POINTS,true);
  if(Object.hasOwn(capture.scene,'editorLineage'))validateEditorLineage(capture.scene.editorLineage,capture.scene);
  record(capture.protocol,Object.keys(PROTOCOL),'protocol');
  for (const [key, expected] of Object.entries(PROTOCOL)) {
    if(Array.isArray(expected)) fixedArray(capture.protocol[key], expected, 'protocol.'+key);
    else if(capture.protocol[key] !== expected) fail('protocol.'+key,'does not match orbit-v1 protocol');
  }
  record(capture.settings,['density','footprint','scale','rawPoints'],'settings');
  num(capture.settings.density,'settings.density',0.000001,1);
  num(capture.settings.footprint,'settings.footprint',0.000001,32);
  num(capture.settings.scale,'settings.scale',0.000001,8);
  if(typeof capture.settings.rawPoints !== 'boolean') fail('settings.rawPoints','expected boolean');
  record(capture.measurements,['frameMs','cpuMs','gpuMs','storageBytes','submittedSplats'],'measurements');
  const m=capture.measurements;
  array(m.frameMs,'measurements.frameMs',60,60,(v,p)=>num(v,p,Number.MIN_VALUE,600_000));
  array(m.cpuMs,'measurements.cpuMs',60,60,(v,p)=>num(v,p,0,600_000));
  if(m.gpuMs!==null) array(m.gpuMs,'measurements.gpuMs',0,60,(v,p)=>num(v,p,0,600_000));
  num(m.storageBytes,'measurements.storageBytes',0,MAX_BYTES,true);
  num(m.submittedSplats,'measurements.submittedSplats',1,capture.scene.points,true);
  array(capture.snapshots,'snapshots',3,3,(s,p)=>{
    record(s,['frame','rgba'],p);
    num(s.frame,p+'.frame',0,59,true);
    array(s.rgba,p+'.rgba',4096,4096,(v,path)=>num(v,path,0,255,true));
  });
  fixedArray(capture.snapshots.map(s=>s.frame),PROTOCOL.snapshotIndices,'snapshots.frame');
  record(capture.environment,['id','timer'],'environment');
  str(capture.environment.id,'environment.id',1024);str(capture.environment.timer,'environment.timer',128);
  const ts=capture.capturedAt;
  if(typeof ts !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(ts) || !Number.isFinite(Date.parse(ts)) || new Date(ts).toISOString() !== (ts.length===20?ts.replace('Z','.000Z'):ts)) fail('capturedAt','expected a valid UTC ISO timestamp');
  return capture;
}
export function validateBudgets(budgets) {
  record(budgets,Object.keys(DEFAULT_BUDGETS),'budgets');
  for(const key of ['maxFrameP95RegressionPct','maxCpuP95RegressionPct','maxStorageRegressionPct']) num(budgets[key],'budgets.'+key,0,10000);
  num(budgets.maxImageMAE,'budgets.maxImageMAE',0,1);
  if(budgets.maxGpuP95RegressionPct!==null) num(budgets.maxGpuP95RegressionPct,'budgets.maxGpuP95RegressionPct',0,10000);
  return {...budgets};
}
export function stats(samples) {
  if(!samples?.length) return null;
  const sorted=[...samples].sort((a,b)=>a-b);
  const percentile=p=>sorted[Math.max(0,Math.ceil(p*sorted.length)-1)];
  return {p50:percentile(.5),p95:percentile(.95),samples:sorted.length};
}
export function regressionPct(b,c) {
  if(b===0) return c===0?0:null;
  const pct=(c-b)/b*100;
  return Number.isFinite(pct)?pct:null;
}
function timing(b,c,requirePositive=false,requiredSamples=null) {
  const baseline=stats(b),candidate=stats(c);
  const usable=baseline&&candidate&&(!requirePositive||(baseline.p95>0&&candidate.p95>0))&&
    (requiredSamples===null||(baseline.samples===requiredSamples&&candidate.samples===requiredSamples));
  return {baseline,candidate,regressionPct:usable?regressionPct(baseline.p95,candidate.p95):null};
}
function scalarMetric(b,c){return {baseline:b,candidate:c,regressionPct:regressionPct(b,c)};}
export function snapshotMAE(b,c,background){
  let sum=0;
  for(let i=0;i<b.length;i+=4){
    const ba=b[i+3]/255,ca=c[i+3]/255;
    for(let j=0;j<3;j++) sum+=Math.abs(b[i+j]*ba+background[j]*(1-ba)-(c[i+j]*ca+background[j]*(1-ca)));
  }
  return sum/(b.length/4*3*255);
}
function metadata(capture) {
  const {renderer,scene,settings,environment,capturedAt}=capture;
  return {renderer:{...renderer},scene:{...scene},settings:{...settings},environment:{...environment},capturedAt};
}
export function compareCaptures(baseline,candidate,budgets=DEFAULT_BUDGETS) {
  validateCapture(baseline);validateCapture(candidate);
  budgets=validateBudgets(budgets);
  if(baseline.environment.id!==candidate.environment.id || baseline.environment.timer!==candidate.environment.timer) fail('environment','capture environment or timer differs; repeat both captures on the same device/browser/timer');
  const b=baseline.measurements,c=candidate.measurements;
  const alignment=cameraAlignment(baseline.scene.cameraFrame,candidate.scene.cameraFrame);
  const frames=baseline.snapshots.map((s,i)=>({frame:s.frame,mae:snapshotMAE(s.rgba,candidate.snapshots[i].rgba,baseline.protocol.background)}));
  const worst=frames.reduce((a,x)=>x.mae>a.mae?x:a);
  const metrics={
    frameMs:timing(b.frameMs,c.frameMs),cpuMs:timing(b.cpuMs,c.cpuMs,true),gpuMs:timing(b.gpuMs,c.gpuMs,true,GPU_REQUIRED_SAMPLES),
    storageBytes:scalarMetric(b.storageBytes,c.storageBytes),
    submittedSplats:scalarMetric(b.submittedSplats,c.submittedSplats),
    image:{cameraAlignment:alignment,meanMAE:frames.reduce((s,m)=>s+m.mae,0)/frames.length,worstMAE:worst.mae,worstFrame:worst.frame,frames},
  };
  const checks=[];
  function check(key,label,actual,limit,detail,required=true) {
    const status=actual===null||limit===null?'unavailable':actual<=limit?'pass':'fail';
    checks.push({key,label,status,actual,limit,detail,required});
  }
  const pctNote='Percent change = (candidate − baseline) / baseline × 100. Equal zero values yield 0%; a nonzero candidate over a zero baseline is undefined and cannot pass a required gate.';
  check('frameP95','Frame time p95 regression (%)',metrics.frameMs.regressionPct,budgets.maxFrameP95RegressionPct,pctNote);
  check('cpuP95','CPU submission p95 regression (%)',metrics.cpuMs.regressionPct,budgets.maxCpuP95RegressionPct,metrics.cpuMs.regressionPct===null?'A zero CPU p95 may reflect browser timer resolution; required gate unavailable.':pctNote);
  check('storage','Estimated storage regression (%)',metrics.storageBytes.regressionPct,budgets.maxStorageRegressionPct,pctNote);
  check('image','Mean image MAE (0–1)',alignment==='different'?null:metrics.image.meanMAE,budgets.maxImageMAE,alignment==='different'?'Recorded orbit target or distance differs. Re-capture at a matching camera frame; displayed image statistics are diagnostic only.':'Mean absolute RGB difference after compositing each 32 × 32 RGBA snapshot over the fixed background; equal weighting over frames 0, 20 and 40. This is a coarse indicator, not a perceptual quality metric.');
  const sufficient=metrics.gpuMs.baseline?.samples===GPU_REQUIRED_SAMPLES && metrics.gpuMs.candidate?.samples===GPU_REQUIRED_SAMPLES&&metrics.gpuMs.regressionPct!==null;
  check('gpuP95','GPU time p95 regression (%)',sufficient?metrics.gpuMs.regressionPct:null,budgets.maxGpuP95RegressionPct,
    budgets.maxGpuP95RegressionPct===null?'GPU budget disabled; only real timer samples are reported.': !sufficient?'GPU budget requires all 60 orbit-frame samples and positive p95 in each capture. Partial arrays do not identify matching frames, so recapture before gating.':pctNote,
    budgets.maxGpuP95RegressionPct!==null);
  const warnings=[
    'No hardware equivalence is inferred beyond matching reported environment IDs and timers.',
    'Camera frames use renderer scene coordinates. Even a matched camera frame does not establish source asset registration; align candidates spatially.',
    'Frame interval includes browser scheduling; CPU submission is not GPU execution; storage is an estimate.',
  ];
  if(alignment==='unknown')warnings.push('One or both captures have no recorded camera frame (legacy schema); camera alignment is unverified.');
  if(alignment==='different')warnings.push('Recorded camera target/distance differs. Image gates cannot pass. Match the baseline camera, then re-capture.');
  if(!sufficient) warnings.push('GPU p95 is only descriptive without all 60 orbit-frame samples and positive p95 in both captures; a configured GPU gate is unavailable. Partial coverage can omit expensive views.');
  if(baseline.scene.name!==candidate.scene.name||baseline.scene.points!==candidate.scene.points) warnings.push('Scene labels/counts differ; verify they represent the same intended asset or optimization variant.');
  if(baseline.scene.fingerprint&&candidate.scene.fingerprint&&baseline.scene.fingerprint!==candidate.scene.fingerprint) warnings.push('Scene attribute fingerprints differ; verify the candidate is the intended optimization variant.');
  if(!baseline.scene.fingerprint||!candidate.scene.fingerprint) warnings.push('Scene attribute fingerprint not available for one or both captures; labels and counts alone are not proof of equality.');
  if(baseline.settings.rawPoints!==candidate.settings.rawPoints) warnings.push('Visualization modes differ; interpret image MAE accordingly.');
  if(baseline.renderer.id!==candidate.renderer.id||baseline.renderer.version!==candidate.renderer.version) warnings.push('Renderer ID/version differs; check compatibility and reproducibility.');
  const passed=checks.every(c=>!c.required||c.status==='pass');
  return {schema:'splatfield.report.v1',baseline:metadata(baseline),candidate:metadata(candidate),protocol:{...PROTOCOL,snapshotIndices:[...PROTOCOL.snapshotIndices],background:[...PROTOCOL.background]},budgets,metrics,checks,passed,warnings};
}
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const fmt=v=>typeof v==='number'&&Number.isFinite(v)?Number(v.toFixed(4)).toLocaleString('en-US',{maximumFractionDigits:4}):'—';
function metadataLine(m){return [m.renderer.id+' '+m.renderer.version,m.scene.name+' · '+fmt(m.scene.points)+' points',m.scene.cameraFrame?'Camera target ['+m.scene.cameraFrame.target.map(fmt).join(', ')+'] · distance '+fmt(m.scene.cameraFrame.distance):'Camera frame unavailable',m.capturedAt].map(esc).join('<br>');}
export function reportHtml(report) {
  if(report?.schema!=='splatfield.report.v1') fail('report','unsupported report version');
  const rows=[['Frame p50 (ms)',report.metrics.frameMs.baseline?.p50,report.metrics.frameMs.candidate?.p50,null],
    ['Frame p95 (ms)',report.metrics.frameMs.baseline?.p95,report.metrics.frameMs.candidate?.p95,report.metrics.frameMs.regressionPct],
    ['CPU submission p50 (ms)',report.metrics.cpuMs.baseline?.p50,report.metrics.cpuMs.candidate?.p50,null],
    ['CPU submission p95 (ms)',report.metrics.cpuMs.baseline?.p95,report.metrics.cpuMs.candidate?.p95,report.metrics.cpuMs.regressionPct],
    ['GPU p50 (ms)',report.metrics.gpuMs.baseline?.p50,report.metrics.gpuMs.candidate?.p50,null],
    ['GPU p95 (ms)',report.metrics.gpuMs.baseline?.p95,report.metrics.gpuMs.candidate?.p95,report.metrics.gpuMs.regressionPct],
    ['GPU sample count',report.metrics.gpuMs.baseline?.samples??0,report.metrics.gpuMs.candidate?.samples??0,null],
    ['Estimated storage (bytes)',report.metrics.storageBytes.baseline,report.metrics.storageBytes.candidate,report.metrics.storageBytes.regressionPct],
    ['Submitted splats',report.metrics.submittedSplats.baseline,report.metrics.submittedSplats.candidate,report.metrics.submittedSplats.regressionPct]];
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Splatfield regression report</title><style>body{font:15px/1.6 system-ui,sans-serif;color:#1c2830;background:#edf0ec;margin:0;padding:clamp(16px,4vw,56px)}main{max-width:1050px;margin:auto;background:#fff;padding:clamp(16px,4vw,36px);border:1px solid #d8ddd7;border-radius:12px}h1,h2{line-height:1.2}h1{font-size:2rem}h2{margin-top:2rem;font-size:1.3rem}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px;border-bottom:1px solid #d8ddd7;overflow-wrap:anywhere;vertical-align:top}th{background:#f3f5f2}.pass{color:#176e40}.fail{color:#a02222}.unavailable{color:#6a5b3d}.muted{color:#53636c}.pane{overflow:auto}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}.summary div{background:#f3f5f2;padding:16px;border-radius:8px}small{display:block;color:#53636c}</style></head><body><main><h1>Splatfield regression report</h1><p><strong class="'+(report.passed?'pass':'fail')+'">'+(report.passed?'PASS — required budgets met':'FAIL — required budget missed or unavailable')+'</strong></p><div class="summary"><div><b>Baseline</b><br>'+metadataLine(report.baseline)+'</div><div><b>Candidate</b><br>'+metadataLine(report.candidate)+'</div></div><p class="muted">Protocol: orbit-v1 · 60 measured frames · 12 warm-up · 800 × 450 logical viewport · snapshots at frames 0, 20, 40</p><p class="muted">Environment: '+esc(report.baseline.environment.id)+' · timer '+esc(report.baseline.environment.timer)+'</p><h2>Settings</h2><div class="pane"><table><thead><tr><th>Setting</th><th>Baseline</th><th>Candidate</th></tr></thead><tbody>'+Object.keys(report.baseline.settings).map(k=>'<tr><th>'+esc(k)+'</th><td>'+esc(report.baseline.settings[k])+'</td><td>'+esc(report.candidate.settings[k])+'</td></tr>').join('')+'</tbody></table></div><h2>Measurements</h2><p class="muted">Nearest-rank p50/p95; negative percentage means reduced consumption or time.</p><div class="pane"><table><thead><tr><th>Metric</th><th>Baseline</th><th>Candidate</th><th>Regression %</th></tr></thead><tbody>'+rows.map(row=>'<tr><th>'+esc(row[0])+'</th>'+row.slice(1).map(v=>'<td>'+esc(fmt(v))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div><h2>Image comparison</h2><p>Camera frame: '+esc(report.metrics.image.cameraAlignment??'unknown')+'</p><p>Mean MAE: '+esc(fmt(report.metrics.image.meanMAE))+' · Worst frame: '+esc(report.metrics.image.worstFrame)+' (MAE '+esc(fmt(report.metrics.image.worstMAE))+')</p><div class="pane"><table><thead><tr><th>Snapshot frame</th><th>MAE (0–1)</th></tr></thead><tbody>'+report.metrics.image.frames.map(f=>'<tr><th>'+esc(f.frame)+'</th><td>'+esc(fmt(f.mae))+'</td></tr>').join('')+'</tbody></table></div><h2>Budgets</h2><div class="pane"><table><thead><tr><th>Check</th><th>Actual</th><th>Maximum</th><th>Result</th></tr></thead><tbody>'+report.checks.map(c=>'<tr><th>'+esc(c.label)+'<small>'+esc(c.detail)+'</small></th><td>'+esc(fmt(c.actual))+'</td><td>'+esc(fmt(c.limit))+'</td><td class="'+(['pass','fail','unavailable'].includes(c.status)?c.status:'unavailable')+'">'+esc(c.status)+(c.required?'':' (optional)')+'</td></tr>').join('')+'</tbody></table></div><h2>Interpretation</h2><ul>'+report.warnings.map(w=>'<li>'+esc(w)+'</li>').join('')+'</ul></main></body></html>';
}
