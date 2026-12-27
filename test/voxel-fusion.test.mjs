import test from 'node:test';
import assert from 'node:assert/strict';
import {SceneEditor} from '../web/editor.mjs';
const approx=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<e,`${a} != ${b}`);
function make(points,rgba,r=.3){const count=points.length;return {count,positions:Float32Array.from(points.flat()),colors:Uint8Array.from(rgba.flat()),radii:new Float32Array(count).fill(r)};}
test('voxel fusion preserves weighted means and covariance, stable representative and exact undo/redo',()=>{
 const e=new SceneEditor(make([[0,0,0],[2,0,0],[11,0,0]],[[200,0,40,255],[0,200,80,255],[0,0,0,20]]));
 e.select([2]);const original=e.projectState(),before=e.snapshot();
 assert.equal(e.fuseVoxels(10),true);
 assert.deepEqual([...e.snapshot().ids],[0,2]);assert.deepEqual([...e.selection()],[0]);
 assert.deepEqual([...e.snapshot().scene.positions],[1,0,0,11,0,0]);
 assert.deepEqual([...e.snapshot().scene.colors.slice(0,4)],[100,100,60,255]);
 const c=e.snapshot().scene.covariance;approx(c[0],1.01);approx(c[3],.01);approx(c[5],.01);approx(c[1],0);
 const fused=e.projectState();assert.equal(e.stats().deleted,1);assert.equal(e.showAll(),false);
 e.undo();const restored=e.projectState();
 assert.deepEqual(restored.working,original.working);assert.equal(restored.workingExplicitCovariance,false);assert.deepEqual(restored.selected,original.selected);assert.deepEqual(e.snapshot().scene,before.scene);
 e.redo();assert.deepEqual(e.projectState().working,fused.working);assert.deepEqual(e.selection(),fused.selected);
});
test('weighted mixture matches independent analytic lopsided moments and tie breaking',()=>{
 const e=new SceneEditor(make([[0,0,0],[3,3,0],[8,8,0]],[[0,0,0,64],[240,100,40,192],[50,50,50,0]]));
 e.fuseVoxels(10);const s=e.snapshot();
 assert.deepEqual([...s.ids],[1]);approx(s.scene.positions[0],2.25);approx(s.scene.positions[1],2.25);
 assert.deepEqual([...s.scene.colors],[180,75,30,192]);approx(s.scene.covariance[0],1.6975);approx(s.scene.covariance[1],1.6875);approx(s.scene.covariance[3],1.6975);
});
test('all-zero opacity mixture falls back to equal weights and nonfused visible rows stay unchanged',()=>{
 const e=new SceneEditor(make([[0,0,0],[2,0,0],[-5,0,0]],[[0,0,0,0],[255,255,255,0],[20,20,20,0]]));
 e.fuseVoxels(3);assert.deepEqual([...e.snapshot().ids],[0,2]);assert.equal(e.snapshot().scene.positions[0],1);assert.deepEqual([...e.snapshot().scene.colors.slice(0,4)],[128,128,128,0]);
});
test('invalid huge merged covariance or unavailable history aborts atomically',()=>{
 const e=new SceneEditor(make([[0,0,0],[999,0,0]],[[0,0,0,255],[255,255,255,255]]));e.select([1]);const old=e.projectState(),snapshot=e.snapshot();
 assert.throws(()=>e.fuseVoxels(1000),/shape limits/);assert.deepEqual(e.projectState(),old);assert.equal(e.snapshot(),snapshot);
 assert.equal(e.fuseVoxels(1),false);
 const tiny=new SceneEditor(make([[0,0,0],[1,0,0]],[[0,0,0,255],[255,255,255,255]]),{historyBytes:1});
 assert.throws(()=>tiny.fuseVoxels(2),/undo memory budget/);assert.equal(tiny.stats().visible,2);
});
