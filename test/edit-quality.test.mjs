import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compareEditQuality,editQualityReportHtml,DEFAULT_EDIT_BUDGETS} from '../web/edit-quality.mjs';
import {validateEditSlot} from '../web/regression-ui.mjs';
import {validateCapture,compareCaptures} from '../web/regression-compare.mjs';

// Explicitly synthetic contract vectors, not device measurements.
function fixture(){
 const hash='sha256:'+'a'.repeat(64),image=Array.from({length:4096},(_,i)=>[10,50,120,255][i%4]);
 const original={schema:'splatfield.capture.v1',renderer:{id:'synthetic',version:'0.0-test'},
  scene:{name:'Original <fixture>',points:4,fingerprint:hash,cameraFrame:{target:[0,1,0],distance:9},editorLineage:{sourceFingerprint:hash,sourcePoints:4,revision:0}},
  protocol:{path:'orbit-v1',frames:60,warmup:12,width:800,height:450,snapshotSize:32,snapshotIndices:[0,20,40],background:[213,202,187]},
  settings:{density:1,footprint:1.15,scale:.6,rawPoints:false},
  measurements:{frameMs:Array(60).fill(16),cpuMs:Array(60).fill(1),gpuMs:Array(60).fill(2),storageBytes:128,submittedSplats:4},
  snapshots:[0,20,40].map(frame=>({frame,rgba:image.slice()})),environment:{id:'synthetic-only',timer:'synthetic'},capturedAt:'2026-01-01T00:00:00.000Z'};
 const edited=structuredClone(original);edited.scene.name='Edited fixture';edited.scene.points=3;edited.scene.fingerprint='sha256:'+'b'.repeat(64);edited.scene.editorLineage.revision=2;edited.measurements.submittedSplats=3;edited.measurements.storageBytes=96;
 edited.measurements.frameMs=Array(60).fill(1000);edited.measurements.cpuMs=Array(60).fill(100);edited.measurements.gpuMs=[5];edited.capturedAt='2026-01-01T00:00:01.000Z';
 for(let i=0;i<4096;i+=4)edited.snapshots[0].rgba[i]+=30;
 return {original,edited};
}
const clone=v=>structuredClone(v);
test('separate edit gate reports exact coarse image error, row retention and descriptive timings only',()=>{
 const {original,edited}=fixture(),report=compareEditQuality(original,edited);
 assert.equal(report.schema,'splatfield.edit-quality-report.v1');assert.equal(report.passed,true);
 assert.equal(report.metrics.image.cameraAlignment,'matched');
 assert.equal(report.metrics.image.worstFrame,0);
 assert(Math.abs(report.metrics.image.worstMAE-30/765)<1e-12);
 assert(Math.abs(report.metrics.image.meanMAE-30/2295)<1e-12);
 assert.deepEqual(report.metrics.points,{baseline:4,candidate:3,retainedPct:75,reductionPct:25});
 assert.deepEqual(report.metrics.storageBytes,{baseline:128,candidate:96,regressionPct:-25});
 assert.equal(report.metrics.frameMs.candidate.p95,1000);
 assert.equal(report.metrics.gpuMs.candidate.samples,1);
 assert.deepEqual(report.checks.map(c=>c.key),['imageMean','imageWorst']);
 assert.equal(compareCaptures(original,edited).passed,false,'ordinary renderer threshold remains unchanged');
 const strict=compareEditQuality(original,edited,{...DEFAULT_EDIT_BUDGETS,maxWorstFrameMAE:.01});
 assert.equal(strict.passed,false);assert.equal(strict.checks[0].status,'pass');assert.equal(strict.checks[1].status,'fail');
 const html=editQualityReportHtml(report);
 assert.match(html,/Original &lt;fixture&gt;/);assert(!html.includes('Original <fixture>'));
 assert.match(html,/not a speed gate/);assert.match(html,/descriptive/);
});
test('optional editor lineage validates bounded fields without changing the legacy renderer contract',()=>{
 const {original,edited}=fixture();assert.equal(validateCapture(original),original);
 const legacy=clone(original);delete legacy.scene.editorLineage;
 assert.equal(compareCaptures(legacy,legacy).passed,true);
 assert.throws(()=>compareEditQuality(legacy,edited),/lineage/);
 for(const mutate of [
  c=>c.scene.editorLineage.sourceFingerprint='wrong',
  c=>c.scene.editorLineage.sourcePoints=2,
  c=>c.scene.editorLineage.sourcePoints=250001,
  c=>c.scene.editorLineage.revision=-1,
  c=>c.scene.editorLineage.revision=1.5,
  c=>c.scene.editorLineage.extra=true,
  c=>delete c.scene.fingerprint,
  c=>c.scene.fingerprint='sha256:'+'c'.repeat(64)
 ]){const c=clone(original);mutate(c);assert.throws(()=>validateCapture(c),TypeError);}
});
test('edit quality fails closed on unrelated lineage, wrong revision/time, unmatched camera and confounding settings',()=>{
 const {original,edited}=fixture();
 const invalid=[
  [c=>delete c.scene.editorLineage,/lineage/],
  [c=>c.scene.editorLineage.sourceFingerprint='sha256:'+'c'.repeat(64),/same original/],
  [c=>c.scene.editorLineage.sourcePoints=5,/same original/],
  [c=>{c.scene.editorLineage.revision=0;c.scene.fingerprint=c.scene.editorLineage.sourceFingerprint;c.scene.points=4;c.measurements.submittedSplats=4;},/edit that changes/],
  [c=>c.scene.fingerprint=original.scene.fingerprint,/edit that changes/],
  [c=>c.capturedAt=original.capturedAt,/recorded after/],
  [c=>delete c.scene.cameraFrame,/same concrete camera/],
  [c=>c.scene.cameraFrame.distance+=.01,/same concrete camera/],
  [c=>c.renderer.version='different',/same renderer/],
  [c=>c.environment.id='different',/same browser/],
  [c=>c.environment.timer='different',/same browser/],
  [c=>c.settings.density=.5,/100% density/],
  [c=>c.measurements.submittedSplats=2,/100% density/],
  [c=>c.settings.rawPoints=true,/Gaussian rendering/],
  [c=>c.settings.footprint=1,/settings differ/],
  [c=>c.settings.scale=.85,/settings differ/]
 ];
 for(const [mutate,pattern] of invalid){const c=clone(edited);mutate(c);assert.throws(()=>compareEditQuality(original,c),pattern);}
 const afterUndo=clone(original);afterUndo.scene.editorLineage.revision=3;assert.throws(()=>compareEditQuality(afterUndo,edited),/revision 0/);
 assert.throws(()=>compareEditQuality(original,edited,{...DEFAULT_EDIT_BUDGETS,maxImageMAE:-1}),/between 0 and 1/);
 assert.throws(()=>compareEditQuality(original,edited,{...DEFAULT_EDIT_BUDGETS,maxGpuP95RegressionPct:1}),/exactly/);
});
test('CLI emits verified edit report and HTML, respects budgets, mismatches and output protection',async()=>{
 const {original,edited}=fixture(),dir=await mkdtemp(join(tmpdir(),'splatfield-edit-gate-'));
 const base=join(dir,'original.json'),cand=join(dir,'edited.json'),out=join(dir,'report.json'),html=join(dir,'report.html'),strict=join(dir,'strict.json');
 const cli=fileURLToPath(new URL('../cli/edit-quality.mjs',import.meta.url)),run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:10000});
 try{
  await writeFile(base,JSON.stringify(original));await writeFile(cand,JSON.stringify(edited));await writeFile(strict,JSON.stringify({maxWorstFrameMAE:.01}));
  const ok=run(base,cand,'--json',out,'--html',html);assert.equal(ok.status,0,ok.stderr);
  assert.deepEqual(JSON.parse(await readFile(out,'utf8')),compareEditQuality(original,edited));
  assert.match(await readFile(html,'utf8'),/Splatfield edit quality/);
  const refused=run(base,cand,'--json',out);assert.equal(refused.status,2);assert.match(refused.stderr,/output already exists/);
  const fail=run(base,cand,'--budgets',strict);assert.equal(fail.status,1);assert.equal(JSON.parse(fail.stdout).passed,false);
  const mismatch=clone(edited);mismatch.scene.cameraFrame.distance=10;await writeFile(cand,JSON.stringify(mismatch));
  const absent=join(dir,'absent.json'),invalid=run(base,cand,'--json',absent);
  assert.equal(invalid.status,2);assert.match(invalid.stderr,/same concrete camera/);await assert.rejects(access(absent),{code:'ENOENT'});
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('edit workspace rejects unsuitable slots before accepting original or candidate',()=>{
 const {original,edited}=fixture();
 assert.equal(validateEditSlot(original,'baseline'),original);
 assert.equal(validateEditSlot(edited,'candidate'),edited);
 assert.throws(()=>validateEditSlot(edited,'baseline'),/revision 0/);
 assert.throws(()=>validateEditSlot(original,'candidate'),/real scene change/);
 const invalid=clone(original);invalid.settings.density=.5;invalid.measurements.submittedSplats=2;
 assert.throws(()=>validateEditSlot(invalid,'baseline'),/100% density/);
 const legacy=clone(original);delete legacy.scene.editorLineage;
 assert.throws(()=>validateEditSlot(legacy,'baseline'),/no editor lineage/);
});

test('overlapping region gate catches a local defect missed by global frame budgets',()=>{
 const {original,edited}=fixture();
 edited.snapshots=structuredClone(original.snapshots);
 // 8×8 change deliberately straddles the old non-overlapping tile boundaries.
 for(let y=5;y<13;y++)for(let x=6;x<14;x++){const i=(y*32+x)*4;edited.snapshots[1].rgba[i]=255;edited.snapshots[1].rgba[i+1]=255;edited.snapshots[1].rgba[i+2]=255;}
 const ungated=compareEditQuality(original,edited,{maxImageMAE:.03,maxWorstFrameMAE:.06});
 assert.equal(ungated.passed,true);
 const gated=compareEditQuality(original,edited,{...DEFAULT_EDIT_BUDGETS,maxRegionMAE:.3});
 assert.equal(gated.passed,false);assert.equal(gated.checks.at(-1).key,'imageRegion');
 assert.deepEqual(gated.metrics.image.worstRegion,{frame:20,x:6,y:5,size:8,mae:(245+205+135)/(3*255)});
 assert.match(editQualityReportHtml(gated),/Worst 8×8 region: frame 20/);
});
test('summed-area search agrees with independent brute-force windows and alpha compositing',()=>{
 const {original,edited}=fixture();let seed=1234;
 const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>24);
 for(let frame=0;frame<3;frame++)for(let i=0;i<4096;i++){original.snapshots[frame].rgba[i]=random();edited.snapshots[frame].rgba[i]=random();}
 const report=compareEditQuality(original,edited),bg=original.protocol.background;
 for(let f=0;f<3;f++){
  const a=original.snapshots[f].rgba,b=edited.snapshots[f].rgba;let best=-1,bx=0,by=0;
  for(let y=0;y<=24;y++)for(let x=0;x<=24;x++){
   let sum=0;for(let yy=y;yy<y+8;yy++)for(let xx=x;xx<x+8;xx++){
    const i=(yy*32+xx)*4;
    for(let c=0;c<3;c++)sum+=Math.abs((a[i+c]-bg[c])*a[i+3]-(b[i+c]-bg[c])*b[i+3]);
   }
   if(sum>best){best=sum;bx=x;by=y;}
  }
  assert.deepEqual(report.metrics.image.regions[f],{frame:original.snapshots[f].frame,x:bx,y:by,size:8,mae:best/(64*3*255*255)});
 }
 assert.throws(()=>compareEditQuality(original,edited,{...DEFAULT_EDIT_BUDGETS,maxRegionMAE:1.01}),/between 0 and 1/);
});
