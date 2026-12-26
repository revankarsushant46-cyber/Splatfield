import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setupRegressionLab,readComparisonFiles} from '../web/regression-ui.mjs';
import {PROTOCOL} from '../web/regression-capture.mjs';
import {createSuite} from '../web/regression-suite.mjs';

// Deliberately synthetic data: only orchestration, rendering of the report,
// and schema compatibility are exercised, not browser/driver throughput.
function run(i,frame=16,density=1){
 const rgba=Array.from({length:4096},(_,j)=>[40,80,120,255][j%4]);
 return {schema:'splatfield.capture.v1',renderer:{id:'mock-not-measured',version:'test'},scene:{name:'Local test scene',points:1000,fingerprint:'sha256:'+'a'.repeat(64)},protocol:structuredClone(PROTOCOL),settings:{density,footprint:1,scale:1,rawPoints:false},measurements:{frameMs:Array(60).fill(frame),cpuMs:Array(60).fill(3),gpuMs:null,storageBytes:100,submittedSplats:1000},snapshots:PROTOCOL.snapshotIndices.map(frame=>({frame,rgba:[...rgba]})),environment:{id:'test-not-hardware',timer:'synthetic'},capturedAt:new Date(Date.UTC(2020,0,1,0,0,i)).toISOString()};
}
function file(value){const text=JSON.stringify(value);return {size:Buffer.byteLength(text),text:async()=>text};}
test('browser import validates before committing; multiple files have deterministic timestamp order',async()=>{
 const a=run(1),b=run(2),c=run(3);
 const suite=await readComparisonFiles([file(c),file(a),file(b)],'suite');
 assert.deepEqual(suite.runs.map(r=>r.capturedAt),[a.capturedAt,b.capturedAt,c.capturedAt]);
 assert.deepEqual(await readComparisonFiles([file(suite)],'suite'),suite);
 assert.deepEqual(await readComparisonFiles([file(a)],'single'),a);
 await assert.rejects(readComparisonFiles([file(a),file(a),file(b)],'suite'),/duplicate/);
 await assert.rejects(readComparisonFiles([file(a),file(b)],'suite'),/3–9/);
 await assert.rejects(readComparisonFiles([file(a)],'suite'),/suite/);
 await assert.rejects(readComparisonFiles([file(suite)],'single'),/capture/);
 await assert.rejects(readComparisonFiles([file(a),file(b),file(run(3,16,.5))],'suite'),/differ/);
 let reads=0;
 const large={size:2*1024*1024+1,text:async()=>{reads++;return '';}};
 await assert.rejects(readComparisonFiles([large],'single'),/2 MiB/);
 const twoMiB={size:2*1024*1024,text:large.text};
 await assert.rejects(readComparisonFiles(Array(5).fill(twoMiB),'suite'),/combined 8 MiB/);
 assert.equal(reads,0);
});

// Minimal DOM contract harness. Uses the actual page IDs; DOM/Canvas APIs are
// simulated, so these are controller tests, not browser screenshots or e2e GPU tests.
class Node{
 constructor(tag){this.tag=tag;this.children=[];this.events={};this.attributes={};this.classList={toggle:()=>{}};this.hidden=false;this.disabled=false;this._value='';this.files=[];this.textContent='';}
 get value(){return this._value;}set value(v){this._value=String(v);}
 get childElementCount(){return this.children.length;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 setAttribute(k,v){this.attributes[k]=String(v);}
 addEventListener(k,fn){(this.events[k]??=[]).push(fn);}
 async emit(k){for(const fn of this.events[k]||[])await fn({target:this,preventDefault(){}});}
 checkValidity(){return this.value!==''&&Number.isFinite(Number(this.value));}
 showModal(){this.open=true;}close(){this.open=false;}
 getContext(){return {putImageData(){}};}
 remove(){}
 click(){this.clicked=true;}
}
test('repeat-suite controls preserve single workspace and cancelled/failed slots; compare and export',async()=>{
 const markup=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
 const nodes=new Map([...markup.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Node('existing')]));
 const created=[],downloads=[],old={document:globalThis.document,ImageData:globalThis.ImageData,create:URL.createObjectURL,revoke:URL.revokeObjectURL,timer:globalThis.setTimeout};
 const $=id=>{assert.ok(nodes.has(id),'missing real page ID '+id);return nodes.get(id);},click=id=>$(id).emit('click');
 const importFile=async(id,...files)=>{$(id).files=files;await $(id).emit('change');};
 $('reg-run-count').value=3; $('reg-lock-camera').checked=true; // defaults from the actual HTML
 globalThis.document={getElementById:$,body:new Node('body'),createElement(tag){const n=new Node(tag);created.push(n);return n;}};
 globalThis.ImageData=class {constructor(data,w,h){assert.equal(data.length,w*h*4);}};
 URL.createObjectURL=blob=>{downloads.push(blob);return 'blob:test';};URL.revokeObjectURL=()=>{};
 globalThis.setTimeout=(fn,delay,...args)=>delay===30000?0:old.timer(fn,delay,...args);
 try{
  let live=false,calls=0,stopAfter=Infinity,controller;const cameraCalls=[];
  controller=setupRegressionLab({canCapture:()=>live,capture:async(_signal,onProgress,camera)=>{
   calls++;cameraCalls.push(camera);onProgress('Measuring',1,1);if(calls===stopAfter)controller.cancel();const r=run(calls+10);
   r.scene.cameraFrame=camera?structuredClone(camera):{target:[0,1,2],distance:10};return r;
  }});
  assert.equal($('reg-baseline-capture').disabled,true);
  await importFile('reg-baseline-file',file(run(1)));
  assert.equal($('reg-baseline-state').textContent,'Ready');
  await click('reg-mode-suite');
  assert.equal($('reg-mode-suite').attributes['aria-pressed'],'true');
  assert.equal($('reg-baseline-file').multiple,true);assert.equal($('reg-run-count-label').hidden,false);assert.equal($('reg-suite-budgets').hidden,false);
  await importFile('reg-baseline-file',file(run(3)),file(run(1)),file(run(2)));
  const baselineText=$('reg-baseline-meta').textContent;
  assert.equal($('reg-baseline-state').textContent,'3 runs');
  await importFile('reg-baseline-file',file(run(1)),file(run(1)),file(run(2)));
  assert.match($('regression-status').textContent,/Previous saved slot preserved/);
  assert.equal($('reg-baseline-meta').textContent,baselineText);
  await importFile('reg-candidate-file',file(createSuite([run(4,20),run(5,20),run(6,20)])));
  assert.equal($('regression-compare').disabled,false);
  await click('regression-compare');
  assert.equal($('regression-result').hidden,false);assert.match($('regression-verdict').textContent,/failed/i);
  assert.match($('regression-image-note').textContent,/9 cross-run pairs/);
  assert.equal($('regression-snapshots').children.length,3);
  await click('regression-json');await click('regression-html');await click('regression-budgets');await click('reg-baseline-save');
  const [json,html,budgets,saved]=await Promise.all(downloads.map(b=>b.text()));
  assert.equal(JSON.parse(json).schema,'splatfield.suite-report.v1');
  assert.match(html,/Individual runs/);assert.equal(JSON.parse(budgets).maxWorstFrameMAE,.06);
  assert.equal(JSON.parse(saved).schema,'splatfield.suite.v1');
  assert.ok(created.some(n=>n.tag==='a'&&n.download==='splatfield-baseline.suite.json'&&n.clicked));
  await click('reg-mode-single');assert.equal($('reg-baseline-state').textContent,'Ready');
  assert.equal($('reg-baseline-file').multiple,false);assert.equal($('reg-suite-budgets').hidden,true);
  await click('reg-mode-suite');assert.equal($('reg-baseline-state').textContent,'3 runs');
  live=true;controller.refresh();stopAfter=2;
  await click('reg-baseline-capture');
  assert.equal(calls,2);assert.equal($('reg-baseline-state').textContent,'3 runs');assert.match($('regression-status').textContent,/cancelled/i);
  assert.equal($('regression-cancel').hidden,true);assert.equal($('reg-mode-single').disabled,false);
  stopAfter=Infinity;
  $('reg-run-count').value=4;
  await click('reg-baseline-capture');
  assert.equal(calls,6);assert.equal($('reg-baseline-state').textContent,'4 runs');
  await click('regression-compare');assert.match($('regression-status').textContent,/equal number/);
  assert.equal($('regression-result').hidden,true);
  assert.equal($('reg-lock-camera').disabled,false);
  await click('reg-candidate-capture');assert.equal(calls,10);
  assert(cameraCalls.slice(6).every(f=>f.distance===10&&f.target.join(',')==='0,1,2'));
  assert.match($('regression-status').textContent,/Matched baseline camera/);
  await click('regression-compare');assert.match($('regression-image-note').textContent,/Camera frame: matched/);
  $('reg-lock-camera').checked=false;await click('reg-candidate-capture');
  assert(cameraCalls.slice(10).every(f=>f===undefined));
 }finally{
  globalThis.document=old.document;globalThis.ImageData=old.ImageData;URL.createObjectURL=old.create;URL.revokeObjectURL=old.revoke;globalThis.setTimeout=old.timer;
 }
});
test('actual local static server serves the browser suite module',async()=>{
 const p=spawn(process.execPath,['serve.mjs'],{env:{...process.env,PORT:'0'},stdio:['ignore','pipe','pipe']});
 try{
  const [data]=await once(p.stdout,'data',{signal:AbortSignal.timeout(5000)});
  const base=String(data).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base,'server did not report its listening address');
  const response=await fetch(base+'/regression-suite.mjs',{signal:AbortSignal.timeout(5000)});
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/javascript/);
  assert.match(await response.text(),/export async function captureSuite/);
 }finally{if(p.exitCode===null)p.kill();}
});
