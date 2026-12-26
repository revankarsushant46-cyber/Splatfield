import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,link,symlink,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {validateCapture,compareCaptures,reportHtml,DEFAULT_BUDGETS} from '../web/regression-compare.mjs';

// Analytic synthetic fixtures to exercise the comparator only, not benchmark evidence.
function syntheticCapture() {
  const rgba=Array.from({length:4096},(_,i)=>[20,80,160,255][i%4]);
  return {
    schema:'splatfield.capture.v1',
    renderer:{id:'synthetic-test-renderer',version:'0.0.0-test'},
    scene:{name:'Synthetic test fixture (not measured)',points:1000},
    protocol:{path:'orbit-v1',frames:60,warmup:12,width:800,height:450,snapshotSize:32,snapshotIndices:[0,20,40],background:[213,202,187]},
    settings:{density:1,footprint:1,scale:1,rawPoints:false},
    measurements:{frameMs:Array.from({length:60},(_,i)=>i+1),cpuMs:Array.from({length:60},(_,i)=>(i+1)/10),gpuMs:Array(60).fill(2),storageBytes:100,submittedSplats:1000},
    snapshots:[0,20,40].map(frame=>({frame,rgba:[...rgba]})),
    environment:{id:'synthetic-test-only',timer:'synthetic-not-a-GPU-timer'},
    capturedAt:'2026-01-01T00:00:00.000Z'
  };
}
const check=(report,key)=>report.checks.find(c=>c.key===key);
test('validates the fixed capture protocol and computes nearest-rank p50/p95',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  assert.equal(validateCapture(b),b);
  assert.equal(compareCaptures(b,c).passed,true);
  const r=compareCaptures(b,c);
  assert.equal(r.schema,'splatfield.report.v1');
  assert.deepEqual(r.metrics.frameMs.baseline,{p50:30,p95:57,samples:60});
  assert.equal(r.metrics.image.meanMAE,0);
  assert.equal(check(r,'gpuP95').status,'unavailable');
  assert.equal(check(r,'gpuP95').required,false);
  assert(!Object.hasOwn(r.baseline,'snapshots'));
});
test('validates limits, complete inputs, finite samples, snapshot positions, dates and bounded schemas',()=>{
  const mutations=[
    c=>c.schema='v2',
    c=>c.measurements.frameMs.pop(),
    c=>c.measurements.frameMs[0]=0,
    c=>c.measurements.cpuMs[0]=NaN,
    c=>c.measurements.gpuMs=Array(61).fill(1),
    c=>c.measurements.storageBytes=-1,
    c=>c.measurements.submittedSplats=1001,
    c=>c.settings.density=2,
    c=>c.settings.rawPoints=0,
    c=>c.protocol.width=801,
    c=>c.snapshots[0].rgba[0]=256,
    c=>c.snapshots[0].rgba[0]=1.5,
    c=>c.snapshots[0].rgba.pop(),
    c=>c.snapshots.reverse(),
    c=>c.scene.points=0,
    c=>c.capturedAt='2026-02-30T00:00:00Z',
    c=>c.renderer.id='x'.repeat(129),
    c=>c.environment.unexpected=true,
  ];
  for(const mutate of mutations){
    const c=syntheticCapture();mutate(c);assert.throws(()=>validateCapture(c),TypeError);
  }
});
test('requires same environment and timer, accepts changed renderer and optimized scene',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  c.environment.id='different';
  assert.throws(()=>compareCaptures(b,c),/environment/);
  c.environment.id=b.environment.id;c.environment.timer='different';
  assert.throws(()=>compareCaptures(b,c),/environment/);
  c.environment.timer=b.environment.timer;c.renderer.version='0.0.1-test';c.scene.name='Optimized synthetic fixture';c.scene.points=800;c.measurements.submittedSplats=800;
  const r=compareCaptures(b,c);
  assert.equal(r.metrics.submittedSplats.regressionPct,-20);
  assert(r.warnings.some(w=>w.includes('Scene labels')));
  assert(r.warnings.some(w=>w.includes('Renderer ID')));
  assert(r.passed);
});
test('budget failures and improvements are computed from measured p95/scalar deltas',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  c.measurements.frameMs=c.measurements.frameMs.map(n=>n*1.25);
  c.measurements.cpuMs=c.measurements.cpuMs.map(n=>n*0.7);
  c.measurements.storageBytes=121;
  const r=compareCaptures(b,c);
  assert.equal(check(r,'frameP95').status,'fail');
  assert.equal(check(r,'frameP95').actual,25);
  assert.equal(check(r,'cpuP95').status,'pass');
  assert.equal(check(r,'storage').status,'fail');
  assert.equal(r.passed,false);
  assert.equal(compareCaptures(b,c,{...DEFAULT_BUDGETS,maxFrameP95RegressionPct:25,maxStorageRegressionPct:21}).passed,true);
});
test('zero denominators are never fabricated and cannot satisfy required gates',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  b.measurements.cpuMs.fill(0);c.measurements.cpuMs.fill(0);
  assert.equal(check(compareCaptures(b,c),'cpuP95').actual,null);
  assert.equal(check(compareCaptures(b,c),'cpuP95').status,'unavailable');
  assert.equal(compareCaptures(b,c).passed,false);
  c.measurements.cpuMs.fill(1);
  const r=compareCaptures(b,c);
  assert.equal(check(r,'cpuP95').actual,null);
  assert.equal(check(r,'cpuP95').status,'unavailable');
  assert.equal(r.passed,false);
});
test('missing or insufficient measured GPU data remains unavailable; configured GPU budget fails closed',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  b.measurements.gpuMs=null;c.measurements.gpuMs=null;
  assert.equal(compareCaptures(b,c).metrics.gpuMs.baseline,null);
  assert.equal(compareCaptures(b,c).passed,true);
  const budgets={...DEFAULT_BUDGETS,maxGpuP95RegressionPct:10};
  assert.equal(compareCaptures(b,c,budgets).passed,false);
  b.measurements.gpuMs=Array(29).fill(1);c.measurements.gpuMs=Array(60).fill(1);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'unavailable');
  b.measurements.gpuMs=Array(30).fill(1);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'unavailable');
  b.measurements.gpuMs=Array(60).fill(1);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'pass');
  c.measurements.gpuMs.fill(2);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'fail');
  b.measurements.gpuMs.fill(0);c.measurements.gpuMs.fill(0);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'unavailable');
});
test('partial GPU results cannot mask a slow orbit tail or claim a regression percentage',()=>{
  const b=syntheticCapture(),c=structuredClone(b),budgets={...DEFAULT_BUDGETS,maxGpuP95RegressionPct:10};
  b.measurements.gpuMs=Array(60).fill(2);
  c.measurements.gpuMs=Array(30).fill(1); // hypothetically expensive tail was not returned
  for(const n of [30,59]){
    c.measurements.gpuMs=Array(n).fill(1);
    const report=compareCaptures(b,c,budgets);
    assert.equal(report.metrics.gpuMs.candidate.samples,n);
    assert.equal(report.metrics.gpuMs.candidate.p95,1);
    assert.equal(report.metrics.gpuMs.regressionPct,null);
    assert.equal(check(report,'gpuP95').status,'unavailable');
    assert.equal(report.passed,false);
    assert.equal(compareCaptures(b,c).passed,true); // optional gate stays optional
  }
  // Equal partial lengths are not evidence of matching frame coverage either.
  b.measurements.gpuMs=Array(59).fill(2);
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'unavailable');
  b.measurements.gpuMs=Array(60).fill(2);
  c.measurements.gpuMs=[...Array(30).fill(1),...Array(30).fill(4)];
  assert.equal(check(compareCaptures(b,c,budgets),'gpuP95').status,'fail');
});
test('camera metadata is validated; explicit frame mismatch fails image gate, legacy remains warned',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  const legacy=compareCaptures(b,c);
  assert.equal(legacy.metrics.image.cameraAlignment,'unknown');assert.equal(legacy.passed,true);
  assert(legacy.warnings.some(x=>x.includes('camera alignment is unverified')));
  b.scene.cameraFrame={target:[0,1,2],distance:12};c.scene.cameraFrame=structuredClone(b.scene.cameraFrame);
  assert.equal(compareCaptures(b,c).metrics.image.cameraAlignment,'matched');
  assert.equal(compareCaptures(b,c).passed,true);
  c.scene.cameraFrame.target[1]=1.000001;
  const shifted=compareCaptures(b,c);
  assert.equal(shifted.metrics.image.meanMAE,0);assert.equal(shifted.metrics.image.cameraAlignment,'different');
  assert.equal(check(shifted,'image').status,'unavailable');assert.equal(shifted.passed,false);
  assert.match(reportHtml(shifted),/Camera frame: different/);
  c.scene.cameraFrame={target:[0,1],distance:12};assert.throws(()=>validateCapture(c),/cameraFrame/);
  c.scene.cameraFrame={target:[0,1,2],distance:100};assert.throws(()=>validateCapture(c),/cameraFrame/);
  c.scene.cameraFrame={target:[0,1,2],distance:12,theta:1};assert.throws(()=>validateCapture(c),/cameraFrame/);
});
test('image differences are composited over the fixed background, mean and worst snapshot reported',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  b.snapshots.forEach(s=>s.rgba.fill(0));c.snapshots.forEach(s=>s.rgba.fill(0));
  // RGB underneath alpha zero does not contribute to appearance.
  for(let i=0;i<4096;i+=4){c.snapshots[0].rgba[i]=255;}
  assert.equal(compareCaptures(b,c).metrics.image.meanMAE,0);
  // One complete frame becomes white opaque; compare against supplied background.
  c.snapshots[1].rgba.fill(255);
  const r=compareCaptures(b,c);
  const expected=(255-213+255-202+255-187)/(3*255);
  assert(Math.abs(r.metrics.image.meanMAE-expected/3)<1e-12);
  assert(Math.abs(r.metrics.image.worstMAE-expected)<1e-12);
  assert.equal(r.metrics.image.worstFrame,20);
  assert.equal(check(r,'image').status,'fail');
});
test('HTML output escapes renderer, scene and environment labels; reports budget limits and no scripts',()=>{
  const b=syntheticCapture(),c=structuredClone(b);
  b.scene.name='<img src=x onerror="alert(1)">';c.renderer.id='</title><script>alert(1)</script>';
  const html=reportHtml(compareCaptures(b,c));
  assert(!html.includes('<script>'));assert(!html.includes('<img src=x'));
  assert(html.includes('&lt;script&gt;'));assert(html.includes('&quot;alert(1)&quot;'));
  assert(html.includes('GPU sample count'));assert(html.includes('Content-Security-Policy'));
  assert(html.includes('PASS'));
});
test('invalid budgets are rejected; numeric strings and unknown keys are not accepted',()=>{
  const b=syntheticCapture();
  for(const budgets of [
    {...DEFAULT_BUDGETS,maxImageMAE:2},
    {...DEFAULT_BUDGETS,maxGpuP95RegressionPct:'10'},
    {...DEFAULT_BUDGETS,extra:2},
    {...DEFAULT_BUDGETS,maxFrameP95RegressionPct:Infinity}
  ])assert.throws(()=>compareCaptures(b,b,budgets),TypeError);
});
test('CLI writes JSON and HTML reports, uses 0/1/2 exit statuses, rejects overlarge files and input overwrite',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'splatfield-compare-test-'));
  const cli=fileURLToPath(new URL('../cli/compare.mjs',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:30000});
  const b=syntheticCapture(),c=structuredClone(b);
  const bp=join(dir,'baseline.json'),cp=join(dir,'candidate.json'),report=join(dir,'report.json'),html=join(dir,'report.html'),budgets=join(dir,'budgets.json');
  try{
    await writeFile(bp,JSON.stringify(b));await writeFile(cp,JSON.stringify(c));
    let p=run(bp,cp,'--json',report,'--html',html);assert.equal(p.status,0,p.stderr);
    assert.equal(JSON.parse(await readFile(report,'utf8')).passed,true);
    assert((await readFile(html,'utf8')).includes('Splatfield regression report'));
    c.measurements.frameMs=c.measurements.frameMs.map(x=>x*1.5);await writeFile(cp,JSON.stringify(c));
    p=run(bp,cp);assert.equal(p.status,1,p.stderr);assert.equal(JSON.parse(p.stdout).passed,false);
    await writeFile(budgets,JSON.stringify({maxFrameP95RegressionPct:60}));
    p=run(bp,cp,'--budgets',budgets);assert.equal(p.status,0,p.stderr);
    p=run(bp,cp,'--json',bp);assert.equal(p.status,2);assert.equal(JSON.parse(await readFile(bp,'utf8')).schema,'splatfield.capture.v1');
    const original=await readFile(bp,'utf8');
    const hard=join(dir,'hard-alias.json'),sym=join(dir,'symlink.json'),newReport=join(dir,'new-report.json');
    await link(bp,hard);
    p=run(bp,cp,'--json',hard);assert.equal(p.status,2,p.stderr);assert.match(p.stderr,/already exists/);
    assert.equal(await readFile(bp,'utf8'),original);
    if(process.platform!=='win32'){
      await symlink(bp,sym);
      p=run(bp,cp,'--json',sym);assert.equal(p.status,2,p.stderr);
      assert.equal(await readFile(bp,'utf8'),original);
    }
    const prior=await readFile(html,'utf8');
    p=run(bp,cp,'--json',newReport,'--html',html);assert.equal(p.status,2,p.stderr);
    await assert.rejects(access(newReport),{code:'ENOENT'});
    assert.equal(await readFile(html,'utf8'),prior);
    const partial=structuredClone(b);partial.measurements.gpuMs=Array(59).fill(1);
    await writeFile(cp,JSON.stringify(partial));await writeFile(budgets,JSON.stringify({maxGpuP95RegressionPct:10}));
    p=run(bp,cp,'--budgets',budgets);assert.equal(p.status,1,p.stderr);
    assert.equal(check(JSON.parse(p.stdout),'gpuP95').status,'unavailable');
    await writeFile(cp,'{}');p=run(bp,cp);assert.equal(p.status,2);assert.match(p.stderr,/required/);
    await writeFile(cp,' '.repeat(2*1024*1024+1));p=run(bp,cp);assert.equal(p.status,2);assert.match(p.stderr,/exceeds/);
    p=run(bp,cp,'--bogus',report);assert.equal(p.status,2);
  }finally{await rm(dir,{recursive:true,force:true});}
});
