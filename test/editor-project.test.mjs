import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {SceneEditor} from '../web/editor.mjs';
import {gaussianCovariance} from '../web/math.mjs';
import {sceneFingerprint} from '../web/regression-capture.mjs';
import {exportEditorProject,importEditorProject,MAX_PROJECT_BYTES} from '../web/editor-project.mjs';
const subtle=webcrypto.subtle;
function source(){
 const covariance=new Float32Array(24);
 for(let i=0;i<4;i++)covariance.set(gaussianCovariance([.2,.07,.1],[1,.1*i,0,.2]),i*6);
 return {count:4,positions:new Float32Array([-3,0,0,-1,0,0,1,0,0,3,0,0]),radii:new Float32Array([.2,.2,.2,.2]),colors:new Uint8Array([10,20,30,0,40,50,60,128,70,80,90,255,100,110,120,200]),covariance,trained:true,hasHigherSH:true,source:'Original fixture',format:'binary_little_endian',target:[0,0,0]};
}
function edited(){
 const e=new SceneEditor(source());
 e.select([0]);e.hide();e.select([1]);e.delete();e.select([2]);e.translate([.25,.5,0]);e.rotate([0,25,20]);e.recolor([200,40,80]);e.select([3]);return e;
}
const options={name:'Atrium project – test',synthetic:false};
const copy=bytes=>new Uint8Array(bytes);
async function resign(bytes){
 const end=bytes.length-32;bytes.set(new Uint8Array(await subtle.digest('SHA-256',bytes.subarray(0,end))),end);return bytes;
}
function layout(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),headerLength=v.getUint32(12,true);
 const h=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+headerLength)));
 const sourceStart=20+headerLength,workingStart=sourceStart+h.count*(20+(h.sourceCovariance?24:0)),statusStart=workingStart+h.count*44,maskStart=statusStart+h.count;
 return {h,headerLength,sourceStart,workingStart,statusStart,maskStart};
}
async function changeHeader(bytes,mutate){
 const l=layout(bytes),h=structuredClone(l.h);mutate(h);
 const head=new TextEncoder().encode(JSON.stringify(h)),payload=bytes.subarray(20+l.headerLength,bytes.length-32),out=new Uint8Array(20+head.length+payload.length+32),view=new DataView(out.buffer);
 out.set(bytes.subarray(0,12));view.setUint32(12,head.length,true);view.setUint32(16,payload.length,true);out.set(head,20);out.set(payload,20+head.length);return resign(out);
}
test('native project preserves exact source and working arrays, stable hidden/deleted state, revision and selection',async()=>{
 const e=edited(),before=e.projectState(),sourceBefore=await sceneFingerprint(e.sourceSnapshot(),subtle),currentBefore=await sceneFingerprint(e.snapshot().scene,subtle);
 const bytes=await exportEditorProject(e,options,subtle);
 assert(bytes.length<MAX_PROJECT_BYTES);
 assert.deepEqual(bytes,await exportEditorProject(e,options,subtle),'same state is deterministic');
 const saved=await importEditorProject(Buffer.from(bytes),subtle);
 assert.equal(saved.name,options.name);assert.equal(saved.synthetic,false);
 assert.deepEqual(saved.editor.projectState(),before);
 assert.equal(saved.editor.stats().hidden,1);assert.equal(saved.editor.stats().deleted,1);
 assert.equal(saved.editor.stats().visible,2);assert.deepEqual([...saved.editor.snapshot().ids],[2,3]);assert.deepEqual([...saved.editor.selection()],[3]);
 assert.equal(saved.editor.revision,e.revision);assert.equal(saved.editor.stats().canUndo,false);assert.equal(saved.editor.stats().canRedo,false);assert.equal(saved.editor.stats().historyBytes,0);
 assert.equal(await sceneFingerprint(saved.editor.sourceSnapshot(),subtle),sourceBefore);
 assert.equal(await sceneFingerprint(saved.editor.snapshot().scene,subtle),currentBefore);
 saved.editor.showAll();assert.deepEqual([...saved.editor.snapshot().ids],[0,2,3]);
 assert(saved.editor.undo());assert.deepEqual([...saved.editor.snapshot().ids],[2,3]);
});
test('source data remains separate; implicit covariance is exact and zero revision project restores',async()=>{
 const s=source();delete s.covariance;delete s.trained;delete s.hasHigherSH;const e=new SceneEditor(s);
 const original=e.sourceSnapshot();s.positions[0]=99;original.positions[0]=123;
 assert.equal(e.sourceSnapshot().positions[0],-3);
 e.select([0,2]);const zero=await importEditorProject(await exportEditorProject(e,{name:'Untouched'},subtle),subtle);
 assert.equal(zero.editor.revision,0);assert.deepEqual([...zero.editor.selection()],[0,2]);assert.equal(zero.editor.snapshot().scene.covariance,undefined);
 for(let i=0;i<10;i++)e.scale([1.01,1.01,1.01]);
 const saved=await importEditorProject(await exportEditorProject(e,{name:'Scaled'},subtle),subtle);
 assert.deepEqual(saved.editor.projectState(),e.projectState());assert.equal(saved.editor.snapshot().scene.covariance,undefined);
});
test('async export/import own bytes before awaiting integrity checks',async()=>{
 const e=edited(),before=e.projectState();let release;
 const delayed={digest:async(...args)=>{await new Promise(r=>{release=r;});return subtle.digest(...args);}};
 const pending=exportEditorProject(e,options,delayed);e.translate([0,.1,0]);e.clearSelection();release();
 const exported=await pending,loaded=await importEditorProject(exported,subtle);
 assert.deepEqual(loaded.editor.projectState(),before);
 let openRelease;const paused={digest:async(...args)=>{await new Promise(r=>{openRelease=r;});return subtle.digest(...args);}};
 const original=copy(exported),reading=importEditorProject(original,paused);original.fill(0);openRelease();
 assert.deepEqual((await reading).editor.projectState(),before);
});
test('rejects corruption, truncation, invalid headers and bounds before payload allocation',async()=>{
 const bytes=await exportEditorProject(edited(),options,subtle);
 const damaged=copy(bytes);damaged[layout(bytes).workingStart]^=1;
 await assert.rejects(importEditorProject(damaged,subtle),/checksum/);
 const wrongMagic=copy(bytes);wrongMagic[0]=0;await assert.rejects(importEditorProject(wrongMagic,subtle),/magic/);
 const wrongVersion=copy(bytes);new DataView(wrongVersion.buffer).setUint32(8,2,true);await assert.rejects(importEditorProject(wrongVersion,subtle),/version/);
 await assert.rejects(importEditorProject(bytes.slice(0,-1),subtle),/length/);
 const hugeHeader=copy(bytes);new DataView(hugeHeader.buffer).setUint32(12,4097,true);await assert.rejects(importEditorProject(hugeHeader,subtle),/bounds/);
 for(const mutate of [h=>h.count=250001,h=>h.extra=true,h=>h.revision=-1,h=>h.metadata.target=[0,Infinity,0],h=>h.history='persisted',h=>h.name='bad\nname']){
  await assert.rejects(importEditorProject(await changeHeader(bytes,mutate),subtle),/project|source|point|revision|target|name/i);
 }
 let hashes=0;await assert.rejects(importEditorProject(new Uint8Array(MAX_PROJECT_BYTES+1),{digest(){hashes++;}}),/size/);assert.equal(hashes,0);
 await assert.rejects(exportEditorProject(edited(),options,null),/secure browser context/);
});
test('checksum alone does not authorize forged invalid working state',async()=>{
 const bytes=await exportEditorProject(edited(),options,subtle),l=layout(bytes);
 const status=copy(bytes);status[l.statusStart]=3;await assert.rejects(importEditorProject(await resign(status),subtle),/visibility status/);
 const mask=copy(bytes);mask[l.maskStart]=1;await assert.rejects(importEditorProject(await resign(mask),subtle),/nonvisible/);
 const badMask=copy(bytes);badMask[l.maskStart+3]=2;await assert.rejects(importEditorProject(await resign(badMask),subtle),/selection mask/);
 const hidden=copy(bytes);hidden.fill(1,l.statusStart,l.statusStart+l.h.count);await assert.rejects(importEditorProject(await resign(hidden),subtle),/at least one visible/);
 const nan=copy(bytes);new DataView(nan.buffer).setFloat32(l.workingStart,NaN,true);await assert.rejects(importEditorProject(await resign(nan),subtle),/invalid working/);
 const zero=await changeHeader(bytes,h=>h.revision=0);
 await assert.rejects(importEditorProject(zero,subtle),/Revision-zero/);
 const wrongLayout=await changeHeader(bytes,h=>h.count=3);
 await assert.rejects(importEditorProject(wrongLayout,subtle),/payload length/);
});

test('revision-zero source identity includes exact Float32 signed-zero bits',async()=>{
 const s=source();s.covariance[1]=0;s.covariance[2]=0;s.covariance[4]=0;
 const e=new SceneEditor(s),bytes=await exportEditorProject(e,options,subtle),l=layout(bytes);
 for(const offset of [l.workingStart+4,l.workingStart+l.h.count*20+4]){
  const bad=copy(bytes),view=new DataView(bad.buffer);assert(Object.is(view.getFloat32(offset,true),0));
  view.setFloat32(offset,-0,true);
  await assert.rejects(importEditorProject(await resign(bad),subtle),/Revision-zero/);
 }
 const good=await importEditorProject(bytes,subtle);
 assert.equal(await sceneFingerprint(good.editor.sourceSnapshot(),subtle),await sceneFingerprint(good.editor.snapshot().scene,subtle));
});
