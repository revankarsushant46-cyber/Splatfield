import test from 'node:test';
import assert from 'node:assert/strict';
import { PROTOCOL,sceneFrame,orbitPose,downsampleRGBA,captureRegression,nextFrame,sceneFingerprint } from '../web/regression-capture.mjs';
import { validateCapture } from '../web/regression-compare.mjs';
const scene={count:2,positions:new Float32Array([-2,-1,0,2,1,0]),radii:new Float32Array([.2,.2]),colors:new Uint8Array(8).fill(255),source:'Synthetic test fixture'};
const settings={density:.5,footprint:1.15,scale:.85,rawPoints:false};
test('orbit uses scene-relative fixed framing rather than interactive camera',()=>{
 const a=sceneFrame(scene),b=sceneFrame({...scene,positions:new Float32Array([8,9,10,12,11,10])});
 assert.deepEqual(a.target,[0,0,0]);assert.deepEqual(b.target,[10,10,10]);assert.equal(a.distance,b.distance);
 assert.equal(orbitPose(0,a).theta,.67);
 assert.ok(Math.abs(orbitPose(20,a).theta-(.67+Math.PI*2/3))<1e-12);
 assert.deepEqual(orbitPose(0,a).target,[0,0,0]);assert.notEqual(orbitPose(0,a).target,a.target);
 assert.throws(()=>orbitPose(60,a),/frame/);
});
test('snapshot flips bottom-up rows and composites premultiplied RGB before downsample',()=>{
 const pixels=new Uint8Array([0,0,0,0,128,0,0,128,0,255,0,255,0,0,255,255]);
 const bg=[100,120,140];
 assert.deepEqual(downsampleRGBA(pixels,2,2,2,bg),[0,255,0,255,0,0,255,255,100,120,140,255,178,60,70,255]);
 assert.deepEqual(downsampleRGBA(pixels,2,2,1,bg),[69,109,116,255]);
 assert.throws(()=>downsampleRGBA(pixels,2,2,3,bg),/dimensions/);
});
function mockCapture({timer=false,disjoint=false}={}){
 let t=0,cpu=0,readbacks=0,queries=0,deletions=0,begun=0,ended=0;
 const draws=[],ext={TIME_ELAPSED_EXT:4,GPU_DISJOINT_EXT:9};
 const gl={RGBA:1,UNSIGNED_BYTE:2,NO_ERROR:0,QUERY_RESULT_AVAILABLE:11,QUERY_RESULT:12,
  getExtension:k=>timer&&k==='EXT_disjoint_timer_query_webgl2'?ext:null,
  getParameter:key=>key===9?disjoint:'mock',
  createQuery:()=>({id:++queries}),beginQuery:()=>begun++,endQuery:()=>ended++,deleteQuery:()=>deletions++,
  getQueryParameter:(_q,key)=>key===11?true:2e6,getError:()=>0,
  readPixels:(_x,_y,_w,_h,_fmt,_type,data)=>{assert.equal(draws.length,73+readbacks++);data.fill(0);},
 };
 const renderer={gl,draw:(camera,opts)=>{draws.push({camera,opts});return {width:64,height:64,drawn:1,estimateBytes:512};}};
 const frame=async()=>t+=16;
 return {renderer,draws,frame,clock:()=>cpu+=.5,stats:()=>({queries,deletions,begun,ended,readbacks})};
}
test('capture measures 60 real draw opportunities and reads images separately',async()=>{
 const mock=mockCapture();const result=await captureRegression({renderer:mock.renderer,scene,settings,frame:mock.frame,clock:mock.clock,navigator:{userAgent:'unit-test'}});
 validateCapture(result);
 assert.deepEqual(result.scene.cameraFrame,sceneFrame(scene));
 assert.equal(result.measurements.frameMs.length,60);assert.ok(result.measurements.frameMs.every(x=>x===16));
 assert.ok(result.measurements.cpuMs.every(x=>x===.5));assert.equal(result.measurements.gpuMs,null);
 assert.equal(result.measurements.storageBytes,512);assert.equal(result.measurements.submittedSplats,1);
 assert.equal(mock.draws.length,75);assert.equal(mock.stats().readbacks,3);
 assert.equal(mock.draws[12].camera.theta,mock.draws[72].camera.theta);
 assert.equal(mock.draws[32].camera.theta,mock.draws[73].camera.theta);
 assert.equal(mock.draws[52].camera.theta,mock.draws[74].camera.theta);
 assert.equal(mock.draws[0].opts.cssWidth,PROTOCOL.width);assert.equal(mock.draws[0].opts.dpr,1);
 assert.deepEqual(result.snapshots[0].rgba.slice(0,4),[...PROTOCOL.background,255]);
});
test('a locked baseline frame is used for every warmup, timed and image draw',async()=>{
 const mock=mockCapture(),cameraFrame={target:[1,2,3],distance:12};
 const result=await captureRegression({renderer:mock.renderer,scene,settings,cameraFrame,frame:mock.frame,clock:mock.clock});
 assert.deepEqual(result.scene.cameraFrame,cameraFrame);validateCapture(result);
 assert(mock.draws.every(d=>d.camera.distance===12&&d.camera.target.join(',')==='1,2,3'));
 cameraFrame.target[0]=99;assert.equal(result.scene.cameraFrame.target[0],1);
 await assert.rejects(captureRegression({renderer:mock.renderer,scene,settings,cameraFrame:{target:[0,Infinity,0],distance:12},frame:mock.frame,clock:mock.clock}),/cameraFrame/);
});
test('completed asynchronous GPU queries are captured and released; disjoint measurements stay null',async()=>{
 const mock=mockCapture({timer:true});
 const a=await captureRegression({renderer:mock.renderer,scene,settings,frame:mock.frame,clock:mock.clock});
 assert.equal(a.measurements.gpuMs.length,60);assert.ok(a.measurements.gpuMs.every(x=>x===2));
 assert.deepEqual(mock.stats(),{queries:60,deletions:60,begun:60,ended:60,readbacks:3});
 const bad=mockCapture({timer:true,disjoint:true});
 const b=await captureRegression({renderer:bad.renderer,scene,settings,frame:bad.frame,clock:bad.clock});
 assert.equal(b.measurements.gpuMs,null);assert.equal(bad.stats().queries,0);
});
test('abort settles even without a browser RAF callback',async()=>{
 const controller=new AbortController();let cancelled=false;
 const p=nextFrame(controller.signal,()=>42,id=>{cancelled=id===42;});
 controller.abort();await assert.rejects(p,/cancelled/);assert.equal(cancelled,true);
});
test('capture cancellation discards measurements before reading images',async()=>{
 const controller=new AbortController(),mock=mockCapture({timer:true});let frames=0;
 const frame=async()=>{if(++frames===20)controller.abort();return frames*16;};
 await assert.rejects(captureRegression({renderer:mock.renderer,scene,settings,frame,clock:mock.clock,signal:controller.signal}),/cancelled/);
 assert.equal(mock.stats().readbacks,0);assert.equal(mock.stats().queries,mock.stats().deletions);
});

test('live capture carries validated local editor lineage and rejects inconsistent revision-zero identity',async()=>{
 const sourceFingerprint=await sceneFingerprint(scene);
 assert.match(sourceFingerprint,/^sha256:[a-f0-9]{64}$/);
 const mock=mockCapture(),editorLineage={sourceFingerprint,sourcePoints:scene.count,revision:0};
 const original=await captureRegression({renderer:mock.renderer,scene,settings,editorLineage,frame:mock.frame,clock:mock.clock});
 assert.deepEqual(original.scene.editorLineage,editorLineage);assert.equal(original.scene.fingerprint,sourceFingerprint);
 const changed={...scene,positions:new Float32Array(scene.positions)};changed.positions[0]+=.1;
 const bad=mockCapture();await assert.rejects(captureRegression({renderer:bad.renderer,scene:changed,settings,editorLineage,frame:bad.frame,clock:bad.clock}),/revision zero/);
 assert.equal(bad.draws.length,0);
 const edit=mockCapture(),candidate=await captureRegression({renderer:edit.renderer,scene:changed,settings,editorLineage:{...editorLineage,revision:1},frame:edit.frame,clock:edit.clock});
 assert.notEqual(candidate.scene.fingerprint,sourceFingerprint);assert.equal(candidate.scene.editorLineage.sourceFingerprint,sourceFingerprint);validateCapture(candidate);
});

test('capture rejects a renderer with a different installed scene before drawing',async()=>{
 const mock=mockCapture();mock.renderer.scene={...scene};
 await assert.rejects(captureRegression({renderer:mock.renderer,scene,settings,frame:mock.frame,clock:mock.clock}),/installed renderer scene/);
 assert.equal(mock.draws.length,0);
});
