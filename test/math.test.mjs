import test from 'node:test';import assert from 'node:assert/strict';
import {defaultCamera,cameraPose,transformPoint,orbit,pan,zoom,length,dot,sub,perspective,depthOrder,densityIndices} from '../web/math.mjs';
import {viewportSize} from '../web/renderer.mjs';
test('lookAt maps camera eye to origin, target to negative Z, axes orthonormal',()=>{
 const c=defaultCamera(),p=cameraPose(c),eye=transformPoint(p.view,p.eye),target=transformPoint(p.view,c.target);
 assert(eye.slice(0,3).every(x=>Math.abs(x)<1e-5));assert(Math.abs(target[0])<1e-5&&Math.abs(target[1])<1e-5);assert(Math.abs(target[2]+c.distance)<1e-5);assert(Math.abs(length(p.right)-1)<1e-9);assert(Math.abs(dot(p.right,p.forward))<1e-9);
});
test('perspective maps near below far; clamps orbit and zoom; pan preserves distance',()=>{
 const m=perspective(Math.PI/4,1.5,.1,100);const near=transformPoint(m,[0,0,-.1]),far=transformPoint(m,[0,0,-100]);assert(Math.abs(near[2]/near[3]+1)<1e-5);assert(Math.abs(far[2]/far[3]-1)<1e-5);
 const c=defaultCamera();assert(orbit(c,0,1e6).elevation<=1.34);assert(zoom(c,-1e6).distance===1.2);assert(zoom(c,1e6).distance===55);assert.equal(pan(c,150,70).distance,c.distance);assert(length(sub(pan(c,150,70).target,c.target))>0);
});
test('back-to-front buckets produce stable ordered depths and handle ties',()=>{
 const p=new Float32Array([0,0,1,0,0,5,0,0,3,0,0,5]);assert.deepEqual([...depthOrder(p,new Uint32Array([0,1,2,3]),[0,0,1])],[1,3,2,0]);assert.deepEqual([...depthOrder(p,new Uint32Array([0,1,2,3]),[0,0,-1])],[0,2,1,3]);
});
test('density sampling distributes an ordered unique subset without missing whole ranges',()=>{
 const idx=densityIndices(100,0.39);assert.equal(idx.length,39);assert(idx.every((v,i)=>i===0||v>idx[i-1]));assert(idx[0]<=2&&idx.at(-1)>=97);assert.equal(densityIndices(100,1).length,100);assert.equal(densityIndices(0,.4).length,0);
});
test('render scale respects density and total pixel cap',()=>{
 const a=viewportSize(1000,700,1,.6);assert.deepEqual(a,{width:600,height:420});const b=viewportSize(5000,3000,2,1);assert(b.width*b.height<=2301000);assert(b.width>0&&b.height>0);
});

import {gaussianCovariance,projectGaussianCovariance} from '../web/math.mjs';
test('world-space Gaussian covariance rotates anisotropic axes using wxyz quaternion',()=>{
 const a=gaussianCovariance([2,1,.5],[1,0,0,0]);assert.deepEqual(a,[4,0,0,1,0,.25]);
 const b=gaussianCovariance([2,1,.5],[.5,0,0,.5]);assert(Math.abs(b[0]-1)<1e-12&&Math.abs(b[3]-4)<1e-12&&Math.abs(b[1])<1e-12);
});
test('screen covariance projects Jacobian correctly at different depths and camera angles',()=>{
 const view=lookAtForTest([0,0,0],[0,0,-1]);
 const a=projectGaussianCovariance([4,0,0,1,0,.25],[0,0,-10],view,100,100,1,0);
 assert.deepEqual(a.eigenvalues,[400,100]);assert.equal(a.angle,0);
 const b=projectGaussianCovariance([4,0,0,1,0,.25],[0,0,-20],view,100,100,1,0);assert.deepEqual(b.eigenvalues,[100,25]);
 const c=projectGaussianCovariance([1,0,0,4,0,.25],[0,0,-10],view,100,100,1,0);assert.equal(c.angle,Math.PI/2);
 const d=projectGaussianCovariance([1,0,0,1,0,4],[2,0,-10],view,100,100,1,0);assert.equal(d.covariance[0],116);
 assert.equal(projectGaussianCovariance([1,0,0,1,0,1],[0,0,2],view,100,100),null);
});
import {lookAt as lookAtForTest} from '../web/math.mjs';

import {cameraFov,cameraPlaneUnits,frameScene} from '../web/math.mjs';
test('camera-plane pixel conversion follows adaptive FOV in both viewport orientations',()=>{
 const camera=defaultCamera(),height=640,dx=100;
 for(const aspect of [.55,1,1.6,2.2]){
  const u=cameraPlaneUnits(camera,height,aspect),pose=cameraPose(camera),p=pose.right.map((v,i)=>camera.target[i]+v*u*dx),projection=perspective(cameraFov(aspect),aspect);
  const q=transformPoint(projection,transformPoint(pose.view,p));
  assert(Math.abs(q[0]/q[3]*height*aspect/2-dx)<.001);
 }
 assert(cameraPlaneUnits(camera,height,.55)>cameraPlaneUnits(camera,height,2.2));
});
test('frame selected splats far from the original scene while preserving orientation and zoom limits',()=>{
 const scene={count:3,positions:new Float32Array([300,-18,7,301,-16,6,-400,17,6]),radii:new Float32Array([.2,.3,1])},camera=defaultCamera();
 for(const aspect of [.45,.8,1.5,2.4]){
  const fitted=frameScene(camera,scene,{indices:Uint32Array.of(0,1),aspect,footprint:2});
  assert.deepEqual(fitted.target,[300.5,-17,6.5]);assert.equal(fitted.theta,camera.theta);assert.equal(fitted.elevation,camera.elevation);
  const pose=cameraPose(fitted),projection=perspective(cameraFov(aspect),aspect);
  for(let i=0;i<2;i++){
   const center=[...scene.positions.subarray(i*3,i*3+3)],r=scene.radii[i]*2;
   for(const sx of [-1,1])for(const sy of [-1,1])for(const sz of [-1,1]){
    const p=center.map((v,k)=>v+r*(sx*pose.right[k]+sy*pose.up[k]+sz*pose.forward[k])),q=transformPoint(projection,transformPoint(pose.view,p));
    assert(q[3]>.04&&q[3]<160);assert(Math.abs(q[0]/q[3])<.821);assert(Math.abs(q[1]/q[3])<.821);
   }
  }
 }
 assert.throws(()=>frameScene(camera,scene,{aspect:1.5}),/too large/);
 assert.deepEqual(camera,defaultCamera());
 assert.throws(()=>frameScene(camera,scene,{indices:[]}),/No valid/);
 assert.throws(()=>frameScene(camera,scene,{indices:[3]}),/Invalid frame selection/);
});
test('oriented footprint expands framing using covariance, raw mode frames centers only',()=>{
 const c=defaultCamera(),scene={count:1,positions:Float32Array.of(9,8,7),radii:Float32Array.of(.01),covariance:Float32Array.of(4,0,0,1,0,.1)};
 const fit=frameScene(c,scene,{aspect:1.5,footprint:1}),point=frameScene(c,scene,{aspect:1.5,rawPoints:true});
 assert(fit.distance>10);assert.equal(point.distance,1.2);assert.deepEqual(fit.target,point.target);
 assert.throws(()=>frameScene(c,scene,{aspect:.5,footprint:50}),/too large/);
});

import {DepthOrderWorkspace} from '../web/math.mjs';
test('translated tiny depth separation survives world offset and remains stable on exact ties',()=>{
 const local=Float32Array.of(0,.001,0,0,.009,0,0,.003,0,0,0,0),translated=local.slice(),idx=Uint32Array.of(0,1,2,3),forward=[.8,.6,0];
 for(let i=0;i<4;i++)translated[i*3]=1e6;
 assert.deepEqual([...depthOrder(local,idx,forward)],[1,2,0,3]);
 assert.deepEqual([...depthOrder(translated,idx,forward)],[1,2,0,3]);
 assert.deepEqual([...depthOrder(translated,idx,[1,0,0])],[0,1,2,3]);
});
test('reusable depth workspace matches independent stable bucket oracle and retains all arrays',()=>{
 const n=4096,bins=127,p=new Float32Array(n*3),ids=Uint32Array.from({length:n},(_,i)=>n-1-i);let seed=123;
 const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
 for(let i=0;i<p.length;i++)p[i]=(rng()-.5)*200;
 const w=new DepthOrderWorkspace(n,bins),refs=[w.depths,w.buckets,w.order,w.counts,w.offsets];
 for(let j=0;j<32;j++){
  const f=[rng()-.5,rng()-.5,rng()-.5],values=Array.from(ids,id=>({id,d:p[id*3]*f[0]+p[id*3+1]*f[1]+p[id*3+2]*f[2]}));
  const lo=Math.min(...values.map(x=>x.d)),hi=Math.max(...values.map(x=>x.d));
  const expected=values.map(x=>({...x,b:Math.min(bins-1,Math.max(0,Math.floor((x.d-lo)/Math.max(hi-lo,1e-9)*(bins-1))))})).sort((a,b)=>b.b-a.b).map(x=>x.id);
  assert.deepEqual([...w.sort(p,ids,f)],expected);
  assert([w.depths,w.buckets,w.order,w.counts,w.offsets].every((v,i)=>v===refs[i]));
 }
 assert.throws(()=>w.sort(p,ids.subarray(0,2),[0,0,1]),/length mismatch/);
 assert.throws(()=>new DepthOrderWorkspace(250001),/bounds/);
 assert.throws(()=>new DepthOrderWorkspace(1,65537),/bounds/);
});
