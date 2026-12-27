import test from 'node:test';
import assert from 'node:assert/strict';
import {gaussianCovariance,projectGaussianCovariance,cameraPose,transformPoint} from '../web/math.mjs';
import {parsePly} from '../web/ply.mjs';
import {packSceneTextures} from '../web/renderer.mjs';

// Deterministic seeds make a failing geometry case directly reproducible.
function random(seed){
 return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
}
const dot=(a,b)=>a.reduce((n,v,i)=>n+v*b[i],0);
const within=(actual,expected,tol,label)=>assert(
 Math.abs(actual-expected)<=tol*(1+Math.abs(expected)),
 label+': '+actual+' versus '+expected
);

test('seeded Gaussian covariance and rotated/off-axis projected Jacobian agree with independent numerical checks',()=>{
 const rnd=random(0xaba1bc),value=(lo,hi)=>lo+(hi-lo)*rnd();
 for(let i=0;i<500;i++){
  const scales=Array.from({length:3},()=>value(.01,4));
  const q=Array.from({length:4},()=>value(-2,2));
  const cov=gaussianCovariance(scales,q);
  const other=gaussianCovariance(scales,q.map(v=>-v));
  assert.deepEqual(cov,other,'quaternion sign, case '+i);
  const [a,b,c,d,e,f]=cov;
  const times=v=>[dot([a,b,c],v),dot([b,d,e],v),dot([c,e,f],v)];
  // Rotations preserve determinant and bound the quadratic form by
  // the smallest/largest original axis variances in every direction.
  const v=Array.from({length:3},()=>value(-3,3));
  const quadratic=dot(v,times(v)),lo=Math.min(...scales)**2*dot(v,v),hi=Math.max(...scales)**2*dot(v,v);
  assert(quadratic>=lo-1e-8&&quadratic<=hi+1e-8,'Rayleigh bound, case '+i);
  const determinant=a*(d*f-e*e)-b*(b*f-c*e)+c*(b*e-c*d);
  within(determinant,scales.reduce((n,s)=>n*s*s,1),1e-10,'determinant, case '+i);
  const camera={target:Array.from({length:3},()=>value(-3,3)),theta:value(-Math.PI,Math.PI),elevation:value(-.1,1.3),distance:value(3,30)};
  const view=cameraPose(camera).view,p=camera.target.map(v=>v+value(-.5,.5));
  const fx=value(100,1000),fy=value(100,1000);
  const project=position=>{const [x,y,z]=transformPoint(view,position);return [fx*x/-z,fy*y/-z];};
  // Numerical differentiation of the actual perspective projection:
  // do not reuse projectGaussianCovariance's algebraic Jacobian.
  const jac=[[],[]],step=1e-5;
  for(let k=0;k<3;k++){
   const plus=p.slice(),minus=p.slice();plus[k]+=step;minus[k]-=step;
   const u=project(plus),w=project(minus);
   for(let j=0;j<2;j++)jac[j].push((u[j]-w[j])/(2*step));
  }
  const oracle=[dot(jac[0],times(jac[0]))+.09,dot(jac[0],times(jac[1])),dot(jac[1],times(jac[1]))+.09];
  const result=projectGaussianCovariance(cov,p,view,fx,fy);
  assert(result,'visible center, case '+i);
  for(let j=0;j<3;j++)within(result.covariance[j],oracle[j],1e-6,'projected covariance '+j+', case '+i);
  assert(result.eigenvalues[0]>=result.eigenvalues[1]&&result.eigenvalues[1]>=.09,'ordered positive axes, case '+i);
 }
});

test('seeded large-offset double PLY encodings preserve identical normalized positions through texture packing',()=>{
 const rnd=random(123);
 const encode=value=>new TextEncoder().encode(value);
 for(let trial=0;trial<150;trial++){
  const count=2+Math.floor(rnd()*16),offset=Array.from({length:3},()=> (rnd()-.5)*1e11);
  const coordinates=Array.from({length:count},()=>offset.map(v=>v+(rnd()-.5)*5));
  const header='ply\nformat ascii 1.0\nelement vertex '+count+'\nproperty double x\nproperty double y\nproperty double z\nend_header\n';
  const ascii=parsePly(encode(header+coordinates.map(p=>p.join(' ')).join('\n')+'\n'));
  const binaryHeader=encode(header.replace('ascii','binary_little_endian'));
  const bytes=new Uint8Array(binaryHeader.length+count*24),view=new DataView(bytes.buffer);
  bytes.set(binaryHeader);
  for(let i=0;i<count;i++)for(let k=0;k<3;k++)view.setFloat64(binaryHeader.length+i*24+k*8,coordinates[i][k],true);
  const binary=parsePly(bytes);
  assert.deepEqual(ascii.positions,binary.positions,'encoding parity, case '+trial);
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<count;i++)for(let k=0;k<3;k++){
   const p=ascii.positions[i*3+k];lo[k]=Math.min(lo[k],p);hi[k]=Math.max(hi[k],p);
  }
  within(Math.max(...hi.map((v,k)=>v-lo[k])),6,1e-6,'normalization, case '+trial);
  const packed=packSceneTextures(ascii,2048),packedBinary=packSceneTextures(binary,2048);
  assert.deepEqual(packed.geometry,packedBinary.geometry,'texture encoding parity, case '+trial);
  for(let i=0;i<count;i++)for(let k=0;k<3;k++)assert.equal(packed.geometry[12*i+k],ascii.positions[3*i+k]);
 }
});
