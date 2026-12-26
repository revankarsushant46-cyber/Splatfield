import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {webcrypto} from 'node:crypto';
import {sceneFingerprint,PROTOCOL} from '../web/regression-capture.mjs';
import {validateCapture} from '../web/regression-compare.mjs';
import {captureSuite,createSuite,validateSuite,compareSuites,SUITE_BUDGETS,suiteReportHtml} from '../web/regression-suite.mjs';

// Explicit synthetic values; exercise statistical/gating logic only.
function run(index,frame=16,cpu=3){
 const rgba=Array.from({length:4096},(_,i)=>[40,80,120,255][i%4]);
 return {schema:'splatfield.capture.v1',renderer:{id:'synthetic-not-measured',version:'test'},scene:{name:'Synthetic test scene',points:1000,fingerprint:'sha256:'+'a'.repeat(64)},protocol:structuredClone(PROTOCOL),settings:{density:1,footprint:1,scale:1,rawPoints:false},measurements:{frameMs:Array(60).fill(frame),cpuMs:Array(60).fill(cpu),gpuMs:Array(60).fill(2),storageBytes:100,submittedSplats:1000},snapshots:PROTOCOL.snapshotIndices.map(frame=>({frame,rgba:[...rgba]})),environment:{id:'synthetic-not-hardware',timer:'synthetic-not-measured'},capturedAt:new Date(Date.UTC(2020,0,1,0,0,index)).toISOString()};
}
const suite=(frames,offset=0)=>createSuite(frames.map((f,i)=>run(i+offset,f)));
const gate=(report,key)=>report.checks.find(v=>v.key===key);
test('scene attribute SHA-256 is deterministic, buffer-order aware and independent of source filename',async()=>{
 const scene={count:2,positions:new Float32Array([-2,0,1,3,4,5]),colors:new Uint8Array([1,2,3,4,5,6,7,8]),radii:new Float32Array([.1,.2])};
 const original=await sceneFingerprint(scene,webcrypto.subtle);
 assert.match(original,/^sha256:[0-9a-f]{64}$/);
 assert.equal(await sceneFingerprint({...scene,source:'renamed'},webcrypto.subtle),original);
 assert.notEqual(await sceneFingerprint({...scene,colors:new Uint8Array([1,2,3,4,5,6,7,9])},webcrypto.subtle),original);
 assert.notEqual(await sceneFingerprint({...scene,positions:new Float32Array([3,4,5,-2,0,1])},webcrypto.subtle),original);
 assert.notEqual(await sceneFingerprint({...scene,trained:true,covariance:new Float32Array(12).fill(.2)},webcrypto.subtle),original);
 assert.equal(await sceneFingerprint(scene,null),null);
 assert.throws(()=>validateCapture({...run(0),scene:{...run(0).scene,fingerprint:'bad'}}),/fingerprint/);
});
test('suite rejects mixed identities, environment/settings and duplicate captures',()=>{
 const complete=suite([16,16,16]);assert.equal(validateSuite(complete),complete);
 const variants=[
  r=>r.scene.fingerprint='sha256:'+'b'.repeat(64),r=>delete r.scene.fingerprint,r=>r.settings.density=.9,
  r=>r.environment.id='other',r=>r.renderer.version='other',r=>r.scene.name='other',r=>r.scene.points=1001,
 ];
 for(const mutate of variants){const input=structuredClone(complete);mutate(input.runs[2]);assert.throws(()=>validateSuite(input),/differ/);}
 assert.throws(()=>createSuite([run(0),run(1)]),/3–9/);
 assert.throws(()=>createSuite([run(0),run(1),run(1)]),/duplicate/);
 assert.throws(()=>createSuite(Array.from({length:10},(_,i)=>run(i))),/3–9/);
 assert.throws(()=>compareSuites(complete,suite([16,16,16,16])),/equal number/);
});
test('suite requires equal camera frames within runs and gates cross-variant mismatch',()=>{
 const b=suite([16,16,16]),c=suite([16,16,16],3);
 const cam={target:[0,1,2],distance:12};
 b.runs.forEach(r=>r.scene.cameraFrame=structuredClone(cam));c.runs.forEach(r=>r.scene.cameraFrame=structuredClone(cam));
 assert.equal(compareSuites(b,c).metrics.image.cameraAlignment,'matched');
 c.runs[2].scene.cameraFrame.target[0]=.01;assert.throws(()=>validateSuite(c),/camera frame/);
 c.runs.forEach(r=>r.scene.cameraFrame={target:[0,1,2],distance:14});
 const report=compareSuites(b,c);
 assert.equal(report.metrics.image.cameraAlignment,'different');assert.equal(report.metrics.image.meanMAE,0);
 assert.equal(gate(report,'image').status,'unavailable');assert.equal(gate(report,'worstImage').status,'unavailable');
 assert.equal(gate(report,'repeatImage').status,'pass');assert.equal(report.passed,false);
 assert.match(suiteReportHtml(report),/Camera frame: different/);
 delete c.runs[1].scene.cameraFrame;assert.throws(()=>validateSuite(c),/camera frame/);
});
test('median of per-run p95 is robust while separate stability gate catches excursions',()=>{
 const b=suite([10,10,100]),c=suite([11,11,11],3),r=compareSuites(b,c);
 assert.equal(r.metrics.frameMs.baseline.p95,10);assert.equal(r.metrics.frameMs.candidate.p95,11);
 assert.equal(r.metrics.frameMs.regressionPct,10);assert.equal(r.metrics.frameMs.baseline.runP95.mad,0);
 assert.equal(r.metrics.frameMs.baseline.runP95.spreadPct,900);
 assert.deepEqual(r.metrics.frameMs.baseline.runP95.values,[10,10,100]);
 assert.equal(gate(r,'frameP95').status,'pass');assert.equal(gate(r,'frameSpread').status,'fail');assert.equal(r.passed,false);
});
test('stable identical suites pass with optional GPU; no pooling and equal run weighting',()=>{
 const b=suite([15,16,17]),c=suite([15,16,17],3);
 const r=compareSuites(b,c);
 assert.equal(r.metrics.frameMs.baseline.p95,16);assert.equal(r.metrics.frameMs.baseline.runP95.mad,1);
 assert.equal(r.metrics.frameMs.regressionPct,0);assert.equal(r.metrics.image.crossPairs,9);
 assert.equal(r.metrics.image.baselineRepeatability.frameComparisons,9);assert.equal(r.metrics.image.meanMAE,0);
 assert.equal(r.passed,true);
 assert.equal(gate(r,'gpuP95').status,'unavailable');assert.equal(gate(r,'gpuP95').required,false);
});
test('GPU completion required for configured suite gate; zero CPU timing cannot pass',()=>{
 const b=suite([16,16,16]),c=suite([16,16,16],3);c.runs[2].measurements.gpuMs=Array(29).fill(2);
 let report=compareSuites(b,c,{...SUITE_BUDGETS,maxGpuP95RegressionPct:10});
 assert.equal(report.metrics.gpuMs.candidate.validRuns,2);assert.equal(gate(report,'gpuP95').status,'unavailable');assert.equal(report.passed,false);
 assert.equal(compareSuites(b,c).passed,true);
 b.runs.forEach(r=>r.measurements.cpuMs.fill(0));c.runs.forEach(r=>r.measurements.cpuMs.fill(0));
 report=compareSuites(b,c);assert.equal(gate(report,'cpuP95').status,'unavailable');assert.equal(report.passed,false);
});
test('one partial GPU run cannot hide behind qualified repeated runs',()=>{
 const b=suite([16,16,16]),c=suite([16,16,16],3),budgets={...SUITE_BUDGETS,maxGpuP95RegressionPct:10};
 for(const length of [30,59]){
  c.runs[2].measurements.gpuMs=Array(length).fill(1);
  const r=compareSuites(b,c,budgets);
  assert.equal(r.metrics.gpuMs.candidate.perRun[2].samples,length);
  assert.equal(r.metrics.gpuMs.candidate.perRun[2].p95,1);
  assert.equal(r.metrics.gpuMs.candidate.perRun[2].qualified,false);
  assert.equal(r.metrics.gpuMs.candidate.validRuns,2);
  assert.equal(r.metrics.gpuMs.regressionPct,null);
  assert.equal(gate(r,'gpuP95').status,'unavailable');assert.equal(r.passed,false);
  assert.equal(compareSuites(b,c).passed,true);
 }
 c.runs[2].measurements.gpuMs=Array(60).fill(2);
 assert.equal(compareSuites(b,c,budgets).passed,true);
});
test('one unresolved run cannot hide behind the positive suite median or a relaxed spread budget',()=>{
 const b=suite([16,16,16]),c=suite([16,16,16],3);
 const budgets={...SUITE_BUDGETS,maxGpuP95RegressionPct:10,maxCpuP95SpreadPct:150};
 c.runs[2].measurements.gpuMs.fill(0);
 let r=compareSuites(b,c,budgets);
 assert.equal(r.metrics.gpuMs.candidate.p95,2);
 assert.equal(r.metrics.gpuMs.candidate.perRun[2].p95,0);
 assert.equal(r.metrics.gpuMs.candidate.perRun[2].qualified,false);
 assert.equal(r.metrics.gpuMs.candidate.validRuns,2);
 assert.equal(gate(r,'gpuP95').status,'unavailable');assert.equal(r.passed,false);
 // GPU remains optional in the default policy.
 assert.equal(compareSuites(b,c).passed,true);
 c.runs[2].measurements.gpuMs.fill(2);
 b.runs[0].measurements.cpuMs.fill(0);
 r=compareSuites(b,c,budgets);
 assert.equal(r.metrics.cpuMs.baseline.p95,3);
 assert.equal(r.metrics.cpuMs.baseline.validRuns,2);
 assert.equal(r.metrics.cpuMs.baseline.perRun[0].qualified,false);
 assert.equal(gate(r,'cpuP95').status,'unavailable');
 assert.equal(gate(r,'cpuSpread').status,'unavailable');
 assert.equal(r.passed,false);
 b.runs[0].measurements.cpuMs.fill(3);
 assert.equal(compareSuites(b,c,budgets).passed,true);
});
test('isolated visual error is not hidden by aggregate mean; repeatability fails on nondeterminism',()=>{
 const b=suite([16,16,16]),c=suite([16,16,16],3);
 c.runs[2].snapshots[1].rgba=Array.from({length:4096},(_,i)=>[255,80,120,255][i%4]);
 const r=compareSuites(b,c);
 assert.ok(r.metrics.image.meanMAE<.04);
 assert.ok(r.metrics.image.worstMAE>.25);
 assert.deepEqual(r.metrics.image.worstPair,{baselineRun:1,candidateRun:3});
 assert.equal(r.metrics.image.worstFrame,20);
 assert.equal(gate(r,'worstImage').status,'fail');assert.equal(gate(r,'repeatImage').status,'fail');assert.equal(r.passed,false);
});
test('suite budgets are strict and report HTML escapes metadata',()=>{
 const b=suite([16,16,16]);b.runs.forEach(r=>r.scene.name='<script>unsafe</script>');
 const c=suite([16,16,16],3),r=compareSuites(b,c);
 const html=suiteReportHtml(r);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/Individual runs/);
 assert.throws(()=>compareSuites(b,c,{...SUITE_BUDGETS,maxWorstFrameMAE:2}),/budget/);
 assert.throws(()=>compareSuites(b,c,{...SUITE_BUDGETS,unknown:1}),/budget/);
});
test('captureSuite reuses the capture callback, reports runs, and aborts before more work',async()=>{
 let index=0;const phases=[];
 const result=await captureSuite(3,async(_signal,progress)=>{progress('Measuring',10,60);return run(index++);},undefined,phase=>phases.push(phase));
 assert.equal(result.runs.length,3);assert.match(phases[2],/Run 3 \/ 3/);
 const controller=new AbortController();let calls=0;
 await assert.rejects(captureSuite(3,async()=>{if(++calls===2)controller.abort();return run(calls);},controller.signal),/cancelled/);
 assert.equal(calls,2);
});
test('suite CLI packs, compares, exits with gate statuses, never overwrites existing aliases',async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'splatfield-suite-'));
 try{
  const files=[];
  for(let i=0;i<3;i++){const path=join(tmp,'run'+i+'.json');await writeFile(path,JSON.stringify(run(i)));files.push(path);}
  const cli=(...args)=>spawnSync(process.execPath,['cli/suite.mjs',...args],{encoding:'utf8',maxBuffer:12*1024*1024});
  const baseline=join(tmp,'baseline.json'),candidate=join(tmp,'candidate.json');
  assert.equal(cli('pack',...files,'--json',baseline).status,0);
  await writeFile(candidate,JSON.stringify(suite([20,20,20],3)));
  const json=join(tmp,'report.json'),html=join(tmp,'report.html');
  assert.equal(cli('compare',baseline,candidate,'--json',json,'--html',html).status,1);
  const report=JSON.parse(await readFile(json,'utf8'));assert.equal(report.passed,false);assert.equal(report.metrics.frameMs.regressionPct,25);
  assert.match(await readFile(html,'utf8'),/FAIL/);
  const success=cli('compare',baseline,baseline);assert.equal(success.status,0);
  // Required GPU coverage cannot pass merely because two of three runs
  // yield a positive median. The CLI returns the same fail-closed verdict.
  const unresolved=suite([16,16,16],3);unresolved.runs[2].measurements.gpuMs.fill(0);
  await writeFile(candidate,JSON.stringify(unresolved));
  const budgetFile=join(tmp,'gpu-budget.json');
  await writeFile(budgetFile,JSON.stringify({maxGpuP95RegressionPct:10}));
  const gated=cli('compare',baseline,candidate,'--budgets',budgetFile);
  assert.equal(gated.status,1,gated.stderr);
  assert.equal(gate(JSON.parse(gated.stdout),'gpuP95').status,'unavailable');
  unresolved.runs[2].measurements.gpuMs=Array(59).fill(1);
  await writeFile(candidate,JSON.stringify(unresolved));
  const partialGate=cli('compare',baseline,candidate,'--budgets',budgetFile);
  assert.equal(partialGate.status,1,partialGate.stderr);
  assert.equal(gate(JSON.parse(partialGate.stdout),'gpuP95').status,'unavailable');
  const alias=join(tmp,'alias.json');await link(baseline,alias);
  assert.equal(cli('compare',baseline,baseline,'--json',alias).status,2);
  assert.equal(JSON.parse(await readFile(baseline,'utf8')).schema,'splatfield.suite.v1');
  assert.equal(cli('pack',files[0],files[1]).status,2);
  const later=join(tmp,'later.json');assert.equal(cli('compare',baseline,baseline,'--json',later,'--html',html).status,2);
  await assert.rejects(readFile(later),{code:'ENOENT'});
 }finally{await rm(tmp,{recursive:true,force:true});}
});
