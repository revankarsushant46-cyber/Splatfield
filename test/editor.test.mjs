import test from 'node:test';
import assert from 'node:assert/strict';
import {SceneEditor} from '../web/editor.mjs';
import {exportEditorPly,covarianceToGaussian} from '../web/editor-export.mjs';
import {gaussianCovariance} from '../web/math.mjs';
import {parsePly} from '../web/ply.mjs';
import {packSceneTextures} from '../web/renderer.mjs';

function source(){
 return {count:3,positions:new Float32Array([-3,0,0,0,0,0,3,0,0]),colors:new Uint8Array([10,20,30,0,40,50,60,128,70,80,90,255]),radii:new Float32Array([.3,.3,.3]),source:'Original fixture',target:[0,0,0]};
}
const array=v=>Array.from(v);
const close=(a,b,tol=1e-6)=>assert(Math.abs(a-b)<=tol*(1+Math.abs(b)),a+' vs '+b);
function closeArray(a,b,tol=1e-6){assert.equal(a.length,b.length);for(let i=0;i<a.length;i++)close(a[i],b[i],tol);}

test('stable point IDs, selection modes, source isolation and cached visible snapshots',()=>{
 const original=source(),e=new SceneEditor(original),first=e.snapshot();
 assert.equal(e.select([2,0]),true);assert.deepEqual(array(e.selection()),[0,2]);
 assert.equal(e.snapshot(),first);assert.equal(e.revision,0);assert.deepEqual(array(e.selectedIndices()),[0,2]);
 e.select([1],{mode:'add'});e.select([2,2],{mode:'toggle'});e.select([1],{mode:'subtract'});
 assert.deepEqual(array(e.selection()),[0]);assert.equal(e.select([0]),false);
 assert.equal(e.translate([1,0,0]),true);assert.notEqual(e.snapshot(),first);
 assert.deepEqual(array(e.snapshot().ids),[0,1,2]);assert.deepEqual(array(e.snapshot().scene.positions),[-2,0,0,0,0,0,3,0,0]);
 assert.deepEqual(array(original.positions),[-3,0,0,0,0,0,3,0,0]);
 original.positions[0]=999;assert.equal(e.snapshot().scene.positions[0],-2);
 assert.equal(first.scene.positions[0],-3);
 assert.throws(()=>e.select([3]),/unavailable/);assert.deepEqual(array(e.selection()),[0]);
 assert.equal(e.clearSelection(),true);assert.equal(e.clearSelection(),false);
 assert.equal(e.translate([1,0,0]),false);
});

test('hide, delete, show-all and undo/redo preserve source row identities and nonempty visibility',()=>{
 const e=new SceneEditor(source());
 e.select([1]);e.hide();assert.deepEqual(array(e.snapshot().ids),[0,2]);assert.equal(e.stats().hidden,1);assert.equal(e.stats().selected,0);
 assert.throws(()=>e.select([1]),/unavailable/);
 e.select([2]);assert.deepEqual(array(e.selectedIndices()),[1]);e.delete();
 assert.deepEqual(array(e.snapshot().ids),[0]);assert.equal(e.stats().deleted,1);
 e.showAll();assert.deepEqual(array(e.snapshot().ids),[0,1]);
 assert.equal(e.stats().hidden,0);assert.equal(e.stats().deleted,1);
 assert(e.undo());assert.deepEqual(array(e.snapshot().ids),[0]);assert(e.undo());assert.deepEqual(array(e.snapshot().ids),[0,2]);assert.deepEqual(array(e.selection()),[2]);
 assert(e.undo());assert.deepEqual(array(e.snapshot().ids),[0,1,2]);assert.deepEqual(array(e.selection()),[1]);assert.equal(e.undo(),false);
 assert(e.redo());assert(e.redo());assert(e.redo());assert.equal(e.redo(),false);
 e.select([0,1]);const rev=e.revision;assert.throws(()=>e.delete(),/at least one visible/);assert.equal(e.revision,rev);
 assert.deepEqual(array(e.snapshot().ids),[0,1]);
});

test('centroid transforms update centers and anisotropic covariance, orientation and undo flag',()=>{
 const e=new SceneEditor(source());e.select([0,2]);
 assert.deepEqual(e.selectionPivot(),[0,0,0]);
 e.rotate([0,0,90]);closeArray(e.snapshot().scene.positions,[0,-3,0,0,0,0,0,3,0]);
 assert.equal(e.snapshot().scene.covariance,undefined);
 e.scale([2,3,1]);const oriented=e.snapshot().scene;
 closeArray(oriented.positions,[0,-9,0,0,0,0,0,9,0]);
 closeArray(oriented.covariance.subarray(0,6),[.04,0,0,.09,0,.01]);
 closeArray(oriented.covariance.subarray(6,12),[.01,0,0,.01,0,.01]);
 const packed=packSceneTextures(oriented,2048);closeArray(packed.geometry.subarray(4,10),oriented.covariance.subarray(0,6));
 e.rotate([0,0,90]);const rotated=e.snapshot().scene;
 closeArray(rotated.positions,[9,0,0,0,0,0,-9,0,0]);closeArray(rotated.covariance.subarray(0,6),[.09,0,0,.04,0,.01]);
 assert(e.undo());closeArray(e.snapshot().scene.covariance,oriented.covariance);
 assert(e.undo());assert.equal(e.snapshot().scene.covariance,undefined);
 assert(e.undo());closeArray(e.snapshot().scene.positions,source().positions);
 assert(e.redo());assert(e.redo());assert(e.redo());closeArray(e.snapshot().scene.covariance,rotated.covariance);
});

test('trained oriented Gaussian rotation and scaling preserve covariance transform and radius semantics',()=>{
 const s=source();s.trained=true;s.covariance=new Float32Array(18);
 const c=gaussianCovariance([.4,.2,.1],[1,0,0,0]);for(let i=0;i<3;i++){s.covariance.set(c,6*i);s.radii[i]=.4;}
 const ed=new SceneEditor(s);ed.select([1]);ed.rotate([0,0,90]);
 closeArray(ed.snapshot().scene.covariance.subarray(6,12),[.04,0,0,.16,0,.01]);
 ed.scale([2,.5,1]);const scene=ed.snapshot().scene;
 closeArray(scene.covariance.subarray(6,12),[.16,0,0,.04,0,.01]);close(scene.radii[1],.4);
 assert.equal(scene.trained,true);closeArray(scene.covariance.subarray(0,6),c);
});

test('color and alpha changes are sparse, preserve unrelated points and undo exactly',()=>{
 const e=new SceneEditor(source());e.select([1]);assert(e.recolor([255,5,90]));
 assert.deepEqual(array(e.snapshot().scene.colors),[10,20,30,0,255,5,90,128,70,80,90,255]);
 assert(e.setOpacity(0));assert.equal(e.snapshot().scene.colors[7],0);
 assert.equal(e.setOpacity(0),false);assert(e.undo());assert.equal(e.snapshot().scene.colors[7],128);
 assert(e.undo());assert.deepEqual(e.snapshot().scene.colors,source().colors);
 assert(e.redo());assert(e.redo());assert.equal(e.snapshot().scene.colors[7],0);
});

test('invalid transforms and insufficient history reject atomically; eviction and branch edits are bounded',()=>{
 const e=new SceneEditor(source());e.select([0,1]);const before=e.snapshot();
 for(const act of [()=>e.translate([Infinity,0,0]),()=>e.translate([1e7,0,0]),()=>e.scale([0,1,1]),()=>e.scale([1000,1000,1000]),()=>e.rotate([0,0,1e8]),()=>e.recolor([-1,0,0]),()=>e.setOpacity(1.5)])assert.throws(act);
 assert.equal(e.snapshot(),before);assert.equal(e.revision,0);assert.equal(e.stats().canUndo,false);
 const small=new SceneEditor(source(),{historyBytes:24,historyEntries:2});small.select([0,1]);
 assert.throws(()=>small.translate([1,0,0]),/undo memory/);assert.equal(small.revision,0);
 const bounded=new SceneEditor(source(),{historyBytes:1024,historyEntries:2});bounded.select([1]);
 for(let i=0;i<4;i++)assert(bounded.translate([1,0,0]));
 assert.equal(bounded.stats().undoDepth,2);assert(bounded.undo());assert(bounded.undo());assert.equal(bounded.undo(),false);
 assert.equal(bounded.snapshot().scene.positions[3],2);
 bounded.translate([0,1,0]);assert.equal(bounded.stats().canRedo,false);assert(bounded.stats().historyBytes<=bounded.stats().historyLimitBytes);
});

test('ordinary and oriented binary/ascii exports round-trip visible scene attributes',()=>{
 const e=new SceneEditor(source());e.select([1]);e.recolor([120,50,77]);
 for(const format of ['binary','ascii']){
  const bytes=exportEditorPly(e,{format}),reloaded=parsePly(bytes);
  assert.equal(reloaded.trained,undefined);assert.deepEqual(reloaded.colors,e.snapshot().scene.colors);
  closeArray(reloaded.positions,e.snapshot().scene.positions);closeArray(reloaded.radii,e.snapshot().scene.radii);
 }
 e.scale([2,1,.5]);e.rotate([0,0,40]);
 const expected=e.snapshot().scene;
 for(const format of ['binary','ascii']){
  const bytes=exportEditorPly(e,{format}),reloaded=parsePly(bytes);
  assert.equal(reloaded.trained,true);assert.deepEqual(reloaded.colors,expected.colors);
  closeArray(reloaded.positions,expected.positions);closeArray(reloaded.covariance,expected.covariance,2e-6);
 }
 e.hide();const visible=parsePly(exportEditorPly(e));assert.equal(visible.count,2);assert.deepEqual(array(visible.colors),[10,20,30,0,70,80,90,255]);
});

test('covariance eigensolver recovers a deterministic proper quaternion and rejects degeneracy',()=>{
 let seed=9;const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
 for(let i=0;i<200;i++){
  const c=gaussianCovariance(Array.from({length:3},()=>.01+rand()*4),Array.from({length:4},()=>rand()*2-1));
  const solved=covarianceToGaussian(c);
  close(Math.hypot(...solved.quaternion),1,1e-12);
  closeArray(gaussianCovariance(solved.logs.map(Math.exp),solved.quaternion),c,1e-10);
 }
 assert.throws(()=>covarianceToGaussian([1,0,0,1,0,0]),/degenerate|out-of-range/i);
 const s=source();s.covariance=new Float32Array(18);const ed=new SceneEditor(s);
 assert.throws(()=>exportEditorPly(ed),/Degenerate/);
});

test('failed synchronous renderer publication restores exact edit and undo/redo state',()=>{
 const e=new SceneEditor(source());e.select([0]);e.translate([1,0,0]);e.translate([1,0,0]);e.undo();
 const prev=e.snapshot(),stats=e.stats(),selection=e.selection();
 const fail=()=>{throw new Error('GPU allocation failed');};
 assert.throws(()=>e.transact(doc=>doc.translate([0,2,0]),fail),/GPU allocation failed/);
 assert.equal(e.snapshot(),prev);assert.deepEqual(e.stats(),stats);assert.deepEqual(e.selection(),selection);
 assert.throws(()=>e.transact(doc=>doc.undo(),fail),/GPU allocation failed/);
 assert.equal(e.snapshot(),prev);assert.deepEqual(e.stats(),stats);
 assert.throws(()=>e.transact(doc=>doc.redo(),fail),/GPU allocation failed/);
 assert.equal(e.snapshot(),prev);assert.deepEqual(e.stats(),stats);
 let published=false;assert(e.transact(doc=>doc.redo(),(snapshot,ids)=>{published=true;assert.equal(snapshot.scene.positions[0],-1);assert.deepEqual(array(ids),[0]);}));
 assert(published);assert.equal(e.stats().canRedo,false);
});

test('voxel candidates use signed grid coordinates, opacity and stable ID, without mutating editor',()=>{
 const n=8,positions=Float32Array.of(-.9,0,0,-.2,0,0,.1,0,0,.7,0,0,.8,0,0,1.1,0,0,1.4,0,0,1.7,0,0),colors=new Uint8Array(n*4);
 [10,220,190,190,20,10,250,240].forEach((a,i)=>colors[i*4+3]=a);
 const e=new SceneEditor({count:n,positions,colors,radii:new Float32Array(n).fill(.3)});e.select([6]);e.hide();e.select([7]);e.delete();e.select([1]);
 const before=e.snapshot(),revision=e.revision,stats=e.stats();
 assert.deepEqual([...e.voxelCandidates(1)],[0,3,4]);
 assert.equal(e.snapshot(),before);assert.deepEqual(e.stats(),stats);assert.deepEqual([...e.selection()],[1]);assert.equal(e.revision,revision);
 assert.deepEqual([...e.voxelCandidates(.01)],[]);
 const ids=e.voxelCandidates(1);e.select(ids);assert(e.hide());assert.deepEqual([...e.snapshot().ids],[1,2,5]);
 assert(e.undo());assert.deepEqual([...e.snapshot().ids],[0,1,2,3,4,5]);assert.deepEqual([...e.selection()],[0,3,4]);
 for(const invalid of [0,-1,NaN,Infinity,.00001,1000001])assert.throws(()=>e.voxelCandidates(invalid),/Voxel size/);
});
test('voxel thinning matches independent occupancy oracle over seeded points, including large signed cells',()=>{
 const n=4096,positions=new Float32Array(n*3),colors=new Uint8Array(n*4),radii=new Float32Array(n).fill(.1);let state=11;
 const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32);
 for(let i=0;i<n;i++){for(let j=0;j<3;j++)positions[3*i+j]=(rand()-.5)*20;colors[i*4+3]=Math.floor(rand()*256);}
 positions.set([1000000,0,0,1000000,0,0,-1000000,0,0],0);
 const e=new SceneEditor({count:n,positions,colors,radii});
 for(const cell of [.0001,.2,1,3,1000000]){
  const keep=new Map();
  for(let i=0;i<n;i++){
   const key=[0,1,2].map(k=>Math.floor(positions[i*3+k]/cell)).join(','),prior=keep.get(key);
   if(prior===undefined||colors[i*4+3]>colors[prior*4+3])keep.set(key,i);
  }
  const expected=new Set(keep.values()),actual=e.voxelCandidates(cell);
  assert.deepEqual([...actual],Array.from({length:n},(_,i)=>i).filter(i=>!expected.has(i)));
  assert(actual.length<n);
 }
});
