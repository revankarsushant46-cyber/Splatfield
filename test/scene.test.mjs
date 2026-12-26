import test from 'node:test';import assert from 'node:assert/strict';
import {buildAtriumScene,MAX_POINTS} from '../web/scene.mjs';
test('full seeded original scene is deterministic, finite, and bounded',()=>{
 const a=buildAtriumScene(),b=buildAtriumScene();assert(a.count>100000&&a.count<MAX_POINTS);assert.equal(a.positions.length,a.count*3);assert.equal(a.colors.length,a.count*4);assert.equal(a.radii.length,a.count);assert.deepEqual(a.positions,b.positions);assert.deepEqual(a.colors,b.colors);assert.deepEqual(a.radii,b.radii);
 assert(a.positions.every(Number.isFinite));assert(a.radii.every(v=>Number.isFinite(v)&&v>0&&v<1));assert(a.colors.every(v=>v>=0&&v<=255));let maxY=-Infinity,minY=Infinity;for(let i=1;i<a.positions.length;i+=3){maxY=Math.max(maxY,a.positions[i]);minY=Math.min(minY,a.positions[i]);}assert(maxY>=3&&maxY<5);assert(minY>=-.4);
});
test('different seeds vary geometry and hard point limit is enforced',()=>{
 const a=buildAtriumScene({maxPoints:1000,seed:1}),b=buildAtriumScene({maxPoints:1000,seed:2});assert.equal(a.count,1000);assert.equal(b.count,1000);assert.notDeepEqual(a.positions,b.positions);assert.throws(()=>buildAtriumScene({maxPoints:MAX_POINTS+1}));assert.throws(()=>buildAtriumScene({spacing:0}));
});
