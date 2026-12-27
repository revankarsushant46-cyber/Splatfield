/** Explicit source-to-edited quality gate, separate from renderer regression. */
import {validateCapture,cameraAlignment,snapshotMAE,stats,regressionPct} from './regression-compare.mjs';
export const DEFAULT_EDIT_BUDGETS=Object.freeze({maxImageMAE:.03,maxWorstFrameMAE:.06,maxRegionMAE:null});
const fail=message=>{throw new TypeError('Edit quality: '+message);};
function validateEditBudgets(budgets){
 if(!budgets||typeof budgets!=='object'||Array.isArray(budgets)||!Object.hasOwn(budgets,'maxImageMAE')||!Object.hasOwn(budgets,'maxWorstFrameMAE')||Object.keys(budgets).some(key=>!Object.hasOwn(DEFAULT_EDIT_BUDGETS,key)))fail('budgets must contain exactly maxImageMAE and maxWorstFrameMAE, optionally maxRegionMAE.');
 const normalized={...DEFAULT_EDIT_BUDGETS,...budgets};
 for(const key of Object.keys(DEFAULT_EDIT_BUDGETS)){
  if(key==='maxRegionMAE'&&normalized[key]===null)continue;
  if(typeof normalized[key]!=='number'||!Number.isFinite(normalized[key])||normalized[key]<0||normalized[key]>1)fail(key+' must be between 0 and 1'+(key==='maxRegionMAE'?' or null.':'.'));
 }
 return normalized;
}
// Summed-area image of exact integer absolute premultiplied-composite RGB
// differences. Scan every overlapping 8×8 window on the 32×32 snapshot:
// unlike disjoint tiles, a localized change straddling a tile boundary
// cannot be diluted by that boundary. All arithmetic until division is exact.
function worstRegion(a,b,background,size=32,window=8){
 const stride=size+1,sums=new Uint32Array(stride*stride);
 for(let y=0;y<size;y++){
  let row=0;
  for(let x=0;x<size;x++){
   const i=(y*size+x)*4,aa=a[i+3],ba=b[i+3];
   for(let c=0;c<3;c++)row+=Math.abs(a[i+c]*aa+background[c]*(255-aa)-b[i+c]*ba-background[c]*(255-ba));
   sums[(y+1)*stride+x+1]=sums[y*stride+x+1]+row;
  }
 }
 let best=-1,bx=0,by=0;
 for(let y=0;y<=size-window;y++)for(let x=0;x<=size-window;x++){
  const total=sums[(y+window)*stride+x+window]-sums[y*stride+x+window]-sums[(y+window)*stride+x]+sums[y*stride+x];
  if(total>best){best=total;bx=x;by=y;}
 }
 return {x:bx,y:by,size:window,mae:best/(window*window*3*255*255)};
}
function metadata(c){
 const {renderer,scene,settings,environment,capturedAt}=c;
 return {renderer:{...renderer},scene:{...scene,cameraFrame:{target:[...scene.cameraFrame.target],distance:scene.cameraFrame.distance},editorLineage:{...scene.editorLineage}},settings:{...settings},environment:{...environment},capturedAt};
}
function timing(b,c,key){return {baseline:stats(b.measurements[key]),candidate:stats(c.measurements[key])};}
function check(key,label,actual,limit,detail){return {key,label,actual,limit,status:actual<=limit?'pass':'fail',required:true,detail};}

// Unlike ordinary regression, this gate intentionally requires changed
// geometry/appearance identity, but exactly matched render settings and
// source declaration. This does not cryptographically authenticate edits.
export function compareEditQuality(baseline,candidate,budgets=DEFAULT_EDIT_BUDGETS){
 validateCapture(baseline);validateCapture(candidate);budgets=validateEditBudgets(budgets);
 const a=baseline.scene,b=candidate.scene,l=a.editorLineage,r=b.editorLineage;
 if(!l||!r||!a.fingerprint||!b.fingerprint)fail('both captures need editor source lineage and current scene fingerprints. Recapture using a secure context.');
 if(l.revision!==0||a.fingerprint!==l.sourceFingerprint||a.points!==l.sourcePoints)fail('capture the original source before editing (revision 0).');
 if(r.sourceFingerprint!==l.sourceFingerprint||r.sourcePoints!==l.sourcePoints)fail('the edited candidate must declare the same original source fingerprint and point count.');
 if(r.revision<=0||b.fingerprint===a.fingerprint)fail('candidate must contain an edit that changes the rendered scene fingerprint.');
 if(Date.parse(candidate.capturedAt)<=Date.parse(baseline.capturedAt))fail('the edited capture must be recorded after the original capture.');
 if(cameraAlignment(a.cameraFrame,b.cameraFrame)!=='matched')fail('record and lock the same concrete camera frame.');
 if(baseline.renderer.id!==candidate.renderer.id||baseline.renderer.version!==candidate.renderer.version)fail('use the same renderer ID and version.');
 if(baseline.environment.id!==candidate.environment.id||baseline.environment.timer!==candidate.environment.timer)fail('use the same browser/device environment and timer.');
 if(baseline.settings.density!==1||candidate.settings.density!==1||baseline.measurements.submittedSplats!==a.points||candidate.measurements.submittedSplats!==b.points)fail('capture every visible splat at 100% density (no subsampling).');
 if(baseline.settings.rawPoints||candidate.settings.rawPoints)fail('use Gaussian rendering, not raw points.');
 if(Object.keys(baseline.settings).some(k=>baseline.settings[k]!==candidate.settings[k]))fail('render settings differ; use the same footprint, density, rendering mode and resolution.');
 const frames=baseline.snapshots.map((sample,i)=>({frame:sample.frame,mae:snapshotMAE(sample.rgba,candidate.snapshots[i].rgba,baseline.protocol.background)}));
 const regions=baseline.snapshots.map((sample,i)=>({frame:sample.frame,...worstRegion(sample.rgba,candidate.snapshots[i].rgba,baseline.protocol.background)}));
 const region=regions.reduce((best,item)=>item.mae>best.mae?item:best);
 const worst=frames.reduce((best,item)=>item.mae>best.mae?item:best);
 const mean=frames.reduce((n,s)=>n+s.mae,0)/frames.length,retainedPct=100*b.points/a.points;
 const image={cameraAlignment:'matched',meanMAE:mean,worstMAE:worst.mae,worstFrame:worst.frame,frames,worstRegion:region,regions};
 const checks=[
  check('imageMean','Mean image MAE (0–1)',mean,budgets.maxImageMAE,'Equal-weight mean absolute RGB error over three matching 32×32 composited orbit samples.'),
  check('imageWorst','Worst frame MAE (0–1)',worst.mae,budgets.maxWorstFrameMAE,'Largest absolute RGB error among frames 0, 20 and 40.')
 ];
 if(budgets.maxRegionMAE!==null)checks.push(check('imageRegion','Worst 8×8 region MAE (0–1)',region.mae,budgets.maxRegionMAE,'Largest composited RGB MAE across every overlapping 8×8 window in all three 32×32 samples. Coordinates are in snapshot pixels.'));
 const points={baseline:a.points,candidate:b.points,retainedPct,reductionPct:100-retainedPct};
 const storageBytes={baseline:baseline.measurements.storageBytes,candidate:candidate.measurements.storageBytes,regressionPct:regressionPct(baseline.measurements.storageBytes,candidate.measurements.storageBytes)};
 const warnings=[
  'Editor lineage is locally declared metadata, not authenticated provenance, an original file hash, or proof of hardware equivalence.',
  'Both variants use full submitted density, the same frozen camera and render settings. A different scene fingerprint records a changed rendered core, not a reconstruction-quality score.',
  'Three coarse color samples, even with the overlapping region gate, can miss visually important changes. Use the viewport and inspect the exported asset before release.',
  'Point retention is the visible source-row count, not a count of physically visible or perceptually distinct surfaces. Storage is an estimate.',
  'Timings are descriptive only, including partial GPU samples. This edit gate does not assert a speedup or isolate renderer performance.'
 ];
 return {schema:'splatfield.edit-quality-report.v1',baseline:metadata(baseline),candidate:metadata(candidate),
  protocol:{...baseline.protocol,snapshotIndices:[...baseline.protocol.snapshotIndices],background:[...baseline.protocol.background]},budgets,
  passed:checks.every(c=>c.status==='pass'),checks,metrics:{image,points,storageBytes,frameMs:timing(baseline,candidate,'frameMs'),cpuMs:timing(baseline,candidate,'cpuMs'),gpuMs:timing(baseline,candidate,'gpuMs')},warnings};
}
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>Number.isFinite(v)?v.toFixed(4):'Unavailable';
function times(t){return t?fmt(t.p50)+' / '+fmt(t.p95)+' ms ('+t.samples+' samples)':'Not measured';}
export function editQualityReportHtml(report){
 const {image,points,storageBytes,frameMs,cpuMs,gpuMs}=report.metrics;
 const rows=[['Visible source rows',points.baseline,points.candidate],['Estimated scene bytes',storageBytes.baseline,storageBytes.candidate],['Frame interval p50 / p95 (descriptive)',times(frameMs.baseline),times(frameMs.candidate)],['CPU submission p50 / p95 (descriptive)',times(cpuMs.baseline),times(cpuMs.candidate)],['GPU query p50 / p95 (descriptive)',times(gpuMs.baseline),times(gpuMs.candidate)]];
 const meta=c=>'<p><strong>'+esc(c.scene.name)+'</strong> · '+esc(c.scene.points)+' rows · revision '+esc(c.scene.editorLineage.revision)+'</p><p class="mono">'+esc(c.scene.fingerprint)+'</p>';
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Splatfield edit quality report</title><style>body{font:15px/1.6 system-ui,sans-serif;margin:0;color:#17202b;background:#edf0f3;padding:clamp(14px,4vw,48px)}main{max-width:1000px;margin:auto;padding:clamp(18px,4vw,42px);background:#fff;border:1px solid #d3dbe4;border-radius:14px}h1,h2{line-height:1.15}h2{margin-top:32px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:9px;border-bottom:1px solid #dce2e9;vertical-align:top;overflow-wrap:anywhere}th{background:#f4f6f9}.pass{color:#146141}.fail{color:#a02d3a}.mono{font:12px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}.muted{color:#535f70}.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px}.cards{background:#f5f7fb;padding:12px;border-radius:8px}.pane{overflow:auto}</style></head><body><main><h1>Splatfield edit quality</h1><p><strong class="'+(report.passed?'pass':'fail')+'">'+(report.passed?'PASS — image budgets met':'FAIL — image budget missed')+'</strong></p><p class="muted">Source-to-edited comparison; timings are descriptive, not a speed gate.</p><div class="cols"><section class="cards"><b>Original</b>'+meta(report.baseline)+'</section><section class="cards"><b>Edited</b>'+meta(report.candidate)+'</section></div><h2>Declared source and matched framing</h2><p class="mono">'+esc(report.baseline.scene.editorLineage.sourceFingerprint)+'</p><p>Camera target ['+esc(report.baseline.scene.cameraFrame.target.join(', '))+'], distance '+esc(report.baseline.scene.cameraFrame.distance)+' · full density · same Gaussian render settings.</p><h2>Retention and descriptive measurements</h2><p>Retained '+esc(fmt(points.retainedPct))+'% of original point rows · reduction '+esc(fmt(points.reductionPct))+'% · estimated storage delta '+esc(fmt(storageBytes.regressionPct))+'%.</p><div class="pane"><table><thead><tr><th>Measurement</th><th>Original</th><th>Edited</th></tr></thead><tbody>'+rows.map(row=>'<tr><th>'+esc(row[0])+'</th><td>'+esc(row[1])+'</td><td>'+esc(row[2])+'</td></tr>').join('')+'</tbody></table></div><h2>Image quality evidence</h2><p>Mean MAE '+esc(fmt(image.meanMAE))+' · worst frame '+esc(image.worstFrame)+' ('+esc(fmt(image.worstMAE))+').</p><p>Worst 8×8 region: frame '+esc(image.worstRegion.frame)+', snapshot x '+esc(image.worstRegion.x)+', y '+esc(image.worstRegion.y)+' ('+esc(fmt(image.worstRegion.mae))+'). Coordinates use the recorded snapshot array orientation.</p><table><thead><tr><th>Frame</th><th>MAE (0–1)</th></tr></thead><tbody>'+image.frames.map(f=>'<tr><th>'+esc(f.frame)+'</th><td>'+esc(fmt(f.mae))+'</td></tr>').join('')+'</tbody></table><h2>Required image budgets</h2><table><thead><tr><th>Check</th><th>Actual</th><th>Maximum</th><th>Result</th></tr></thead><tbody>'+report.checks.map(c=>'<tr><th>'+esc(c.label)+'</th><td>'+esc(fmt(c.actual))+'</td><td>'+esc(fmt(c.limit))+'</td><td class="'+(c.status==='pass'?'pass':'fail')+'">'+esc(c.status)+'</td></tr>').join('')+'</tbody></table><h2>Interpretation</h2><ul>'+report.warnings.map(w=>'<li>'+esc(w)+'</li>').join('')+'</ul></main></body></html>';
}
