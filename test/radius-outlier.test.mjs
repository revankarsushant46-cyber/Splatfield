import test from 'node:test';
import assert from 'node:assert/strict';
import {SceneEditor,querySpatialSelection} from '../web/editor.mjs';
function scene(points){
 const count=points.length;return {count,positions:Float32Array.from(points.flat()),colors:new Uint8Array(count*4).fill(255),radii:new Float32Array(count).fill(0.1)};
}
function oracle(snapshot,r,k){
 const {scene:{count,positions},ids}=snapshot,res=[];
 for(let i=0;i<count;i++){
  let neighbors=0;
  for(let j=0;j<count;j++)if(i!==j){
   let d2=0;for(let a=0;a<3;a++)d2+=(positions[i*3+a]-positions[j*3+a])**2;
   if(d2<=r*r)neighbors++;
  }
  if(neighbors<k)res.push(ids[i]);
 }
 return res;
}
test('radius outliers include boundary/coincident neighbors and ignore hidden/deleted centers',()=>{
 const e=new SceneEditor(scene([[0,0,0],[1,0,0],[1,0,0],[4,0,0],[5,0,0]]));
 assert.deepEqual([...e.radiusOutlierCandidates(1,2)],[3,4]);
 e.select([2]);e.hide();
 e.select([4]);e.delete();
 const before=e.snapshot(),revision=e.revision;
 assert.deepEqual([...e.radiusOutlierCandidates(1,1)],[3]);
 assert.equal(e.snapshot(),before);assert.equal(e.revision,revision);
 e.undo();e.undo();assert.deepEqual([...e.radiusOutlierCandidates(1,2)],[3,4]);
 assert.throws(()=>e.radiusOutlierCandidates(0,1),/radius/);
 assert.throws(()=>e.radiusOutlierCandidates(1,0),/neighbors/);
 assert.throws(()=>e.radiusOutlierCandidates(1,1.5),/neighbors/);
});
test('k-d radius outlier candidates match independent exhaustive oracle across edits',()=>{
 let seed=271828;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
 for(let caseId=0;caseId<60;caseId++){
  const points=Array.from({length:8+caseId%40},()=>Array.from({length:3},()=>Math.round((random()-0.5)*16)/4));
  const e=new SceneEditor(scene(points));e.select([0,1]);e.translate([.25,0,-.5]);e.select([2]);e.hide();
  e.select([3]);const before=e.selection(),snap=e.snapshot();
  for(const radius of [.1,.25,1,3,10])for(const min of [1,2,4,12]){
   assert.deepEqual([...e.radiusOutlierCandidates(radius,min)],oracle(snap,radius,min));
  }
  assert.deepEqual(e.selection(),before);
 }
});
test('dense duplicate cloud counts enclosed subtrees instead of expanding all pairs',()=>{
 const e=new SceneEditor(scene(Array.from({length:10000},()=>[0,0,0])));
 assert.equal(e.radiusOutlierCandidates(.1,1024).length,0);
});

test('pure spatial worker input preserves noncontiguous stable IDs and rejects malformed buffers',()=>{
 const positions=Float32Array.from([0,0,0,.1,0,0,10,0,0]),ids=Uint32Array.of(5,17,99),colors=Uint8Array.from([0,0,0,100,0,0,0,255,0,0,0,128]);
 const before=positions.slice(),sourceIds=ids.slice();
 assert.deepEqual([...querySpatialSelection({positions,ids,colors},{kind:'voxel',cellSize:1})],[5]);
 assert.deepEqual([...querySpatialSelection({positions,ids},{kind:'radius',radius:.2,minNeighbors:1})],[99]);
 assert.deepEqual(positions,before);assert.deepEqual(ids,sourceIds);
 assert.throws(()=>querySpatialSelection({positions,ids:Uint32Array.of(1,0,2)},{kind:'radius',radius:1,minNeighbors:1}),/ordered/);
 assert.throws(()=>querySpatialSelection({positions:Float32Array.from([NaN,0,0]),ids:Uint32Array.of(1)},{kind:'radius',radius:1,minNeighbors:1}),/coordinates/);
 assert.throws(()=>querySpatialSelection({positions,ids},{kind:'voxel',cellSize:1}),/colors/);
 assert.throws(()=>querySpatialSelection({positions,ids},{kind:'other'}),/Unknown/);
});
