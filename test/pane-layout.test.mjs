import test from 'node:test';
import assert from 'node:assert/strict';
import {PANE_LIMITS as L,defaultPanes,parsePanePreference,constrainPanes,paneRange,adjustPane} from '../web/pane-layout.mjs';
test('pane geometry retains central minimum and clamps both sides across desktop widths',()=>{
 for(let width=870;width<=2400;width+=17)for(const desired of [{left:156,right:228},{left:400,right:460},{left:232,right:334},{left:-9,right:1e6},{left:NaN,right:Infinity}]){
  const p=constrainPanes(width,desired);assert(p.left>=L.leftMin&&p.left<=L.leftMax);assert(p.right>=L.rightMin&&p.right<=L.rightMax);
  assert(width-p.left-p.right-L.grips>=L.centerMin);assert.deepEqual(constrainPanes(width,p),p);
 }
 assert.deepEqual(defaultPanes(1600),{left:232,right:334});assert.deepEqual(defaultPanes(1000),{left:166,right:255});
});
test('drag/keyboard clamps the active side without moving the other side',()=>{
 const p={left:232,right:334};
 for(const width of [900,1200,1600,2400])for(const side of ['left','right']){
  const initial=constrainPanes(width,p),other=side==='left'?'right':'left',r=paneRange(width,initial,side);
  const min=adjustPane(width,initial,side,-1e6),max=adjustPane(width,initial,side,1e6);
  assert.equal(min[side],r.min);assert.equal(max[side],r.max);assert.equal(min[other],initial[other]);assert.equal(max[other],initial[other]);
  assert(width-max.left-max.right-L.grips>=L.centerMin);
 }
 assert.throws(()=>adjustPane(1600,p,'left',NaN),/Invalid pane width/);
});
test('only finite bounded integer local preference accepted',()=>{
 assert.deepEqual(parsePanePreference('{"version":1,"left":220,"right":320}'),{left:220,right:320});
 for(const x of [null,'oops','{}','{"version":2,"left":220,"right":320}','{"version":1,"left":100,"right":320}','{"version":1,"left":220,"right":999999}','{"version":1,"left":"220","right":320}','{"version":1,"left":220.5,"right":320}']) assert.equal(parsePanePreference(x),null);
});
