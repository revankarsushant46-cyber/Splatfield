// Export the editor's rendered core, not discarded higher-order SH or source
// reconstruction metadata. Default binary PLY keeps large scenes bounded.
import {SceneEditor,EDITOR_LIMITS} from './editor.mjs';
import {gaussianCovariance} from './math.mjs';
const SH_C0=.28209479177387814,MAX_BYTES=32*1024*1024;
const encoder=new TextEncoder();
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
function determinant(m){
 return m[0]*(m[4]*m[8]-m[5]*m[7])-m[1]*(m[3]*m[8]-m[5]*m[6])+m[2]*(m[3]*m[7]-m[4]*m[6]);
}
// Symmetric 3x3 Jacobi eigensolver. Scale to a unit numerical range,
// converge on the largest off-diagonal entry, sort eigenvalues, and restore
// a right-handed basis for a canonical wxyz quaternion.
export function covarianceToGaussian(covariance){
 if(!Array.isArray(covariance)&&!ArrayBuffer.isView(covariance))throw new Error('Invalid Gaussian covariance.');
 const c=Array.from(covariance);
 if(c.length!==6||c.some(v=>!Number.isFinite(v)))throw new Error('Invalid Gaussian covariance.');
 const scale=Math.max(...c.map(Math.abs));
 if(!(scale>0))throw new Error('Degenerate Gaussian covariance cannot be exported without loss.');
 const a=[c[0],c[1],c[2],c[1],c[3],c[4],c[2],c[4],c[5]].map(v=>v/scale);
 const v=[1,0,0,0,1,0,0,0,1];
 for(let iter=0;iter<32;iter++){
  let p=0,q=1;
  if(Math.abs(a[2])>Math.abs(a[1]))q=2;
  if(Math.abs(a[5])>Math.abs(a[p*3+q])){p=1;q=2;}
  const pq=a[p*3+q];
  if(Math.abs(pq)<1e-15)break;
  const pp=a[p*3+p],qq=a[q*3+q],angle=.5*Math.atan2(2*pq,qq-pp),t=Math.cos(angle),s=Math.sin(angle);
  for(let k=0;k<3;k++)if(k!==p&&k!==q){
   const kp=a[k*3+p],kq=a[k*3+q];
   a[k*3+p]=a[p*3+k]=t*kp-s*kq;
   a[k*3+q]=a[q*3+k]=s*kp+t*kq;
  }
  a[p*3+p]=t*t*pp-2*t*s*pq+s*s*qq;
  a[q*3+q]=s*s*pp+2*t*s*pq+t*t*qq;
  a[p*3+q]=a[q*3+p]=0;
  for(let k=0;k<3;k++){
   const kp=v[k*3+p],kq=v[k*3+q];v[k*3+p]=t*kp-s*kq;v[k*3+q]=s*kp+t*kq;
  }
 }
 const order=[0,1,2].sort((i,j)=>a[j*3+j]-a[i*3+i]||i-j);
 const values=order.map(i=>a[i*3+i]*scale);
 const logs=values.map(v=>.5*Math.log(v));
 if(logs.some(n=>!Number.isFinite(n)||n<-30||n>30))throw new Error('A Gaussian has degenerate or out-of-range covariance; exact canonical PLY export is unavailable.');
 const r=Array.from({length:9},(_,i)=>v[Math.floor(i/3)*3+order[i%3]]);
 if(determinant(r)<0)for(let k=0;k<3;k++)r[k*3+2]*=-1;
 const [m00,m01,m02,m10,m11,m12,m20,m21,m22]=r,trace=m00+m11+m22;
 let q;
 if(trace>0){const k=2*Math.sqrt(trace+1);q=[k/4,(m21-m12)/k,(m02-m20)/k,(m10-m01)/k];}
 else if(m00>=m11&&m00>=m22){const k=2*Math.sqrt(1+m00-m11-m22);q=[(m21-m12)/k,k/4,(m01+m10)/k,(m02+m20)/k];}
 else if(m11>=m22){const k=2*Math.sqrt(1+m11-m00-m22);q=[(m02-m20)/k,(m01+m10)/k,k/4,(m12+m21)/k];}
 else{const k=2*Math.sqrt(1+m22-m00-m11);q=[(m10-m01)/k,(m02+m20)/k,(m12+m21)/k,k/4];}
 const norm=Math.hypot(...q);if(!Number.isFinite(norm)||norm<1e-10)throw new Error('Invalid Gaussian eigenbasis.');
 q=q.map(n=>n/norm);const first=q.find(n=>Math.abs(n)>1e-12);if(first<0)q=q.map(n=>-n);
 // Reject extreme conditioning that lost meaningful covariance in the
 // exported log/rotation representation. The parser stores float32 C;
 // verify reconstruction in the same relative norm before serializing.
 const reconstructed=[0,0,0,0,0,0],pairs=[[0,0],[0,1],[0,2],[1,1],[1,2],[2,2]];
 for(let i=0;i<6;i++){
  const [p,k]=pairs[i];
  for(let j=0;j<3;j++)reconstructed[i]+=r[p*3+j]*values[j]*r[k*3+j];
  if(Math.abs(reconstructed[i]-c[i])>scale*1e-7)throw new Error('Gaussian covariance cannot be represented faithfully.');
 }
 const exported=gaussianCovariance(logs.map(n=>Math.exp(Math.fround(n))),q.map(Math.fround));
 if(exported.some((v,i)=>Math.abs(v-c[i])>scale*1e-5))throw new Error('Gaussian covariance cannot survive PLY float32 quantization.');
 return {logs,quaternion:q};
}
function opacityLogit(byte){
 // At the exact 8-bit endpoints use finite logit values which quantize back
 // to the same byte in Splatfield's importer.
 const p=clamp(byte/255,1e-6,1-1e-6);return Math.log(p/(1-p));
}
function header(count,format,oriented){
 const properties=oriented?
  ['float x','float y','float z','float scale_0','float scale_1','float scale_2','float rot_0','float rot_1','float rot_2','float rot_3','float opacity','float f_dc_0','float f_dc_1','float f_dc_2']:
  ['float x','float y','float z','uchar red','uchar green','uchar blue','uchar alpha','float radius'];
 return ['ply','format '+(format==='binary'?'binary_little_endian':'ascii')+' 1.0','comment Splatfield edited visible core; normalized view coordinates; source metadata and higher-order SH not retained','element vertex '+count,...properties.map(p=>'property '+p),'end_header',''].join('\n');
}
export function exportEditorPly(editor,{format='binary'}={}){
 if(!(editor instanceof SceneEditor)||!['binary','ascii'].includes(format))throw new Error('Invalid editor or PLY export format.');
 const s=editor.snapshot().scene,n=s.count,oriented=!!s.covariance;
 if(n<1||n>EDITOR_LIMITS.points)throw new Error('Invalid export point count.');
 const head=header(n,format,oriented),bytes=encoder.encode(head);
 function row(i){
  const p=Array.from(s.positions.subarray(i*3,i*3+3)),rgba=Array.from(s.colors.subarray(i*4,i*4+4));
  if(!oriented)return [...p,...rgba,s.radii[i]];
  const {logs,quaternion}=covarianceToGaussian(s.covariance.subarray(i*6,i*6+6));
  return [...p,...logs,...quaternion,opacityLogit(rgba[3]),...rgba.slice(0,3).map(v=>(v/255-.5)/SH_C0)];
 }
 if(format==='binary'){
  const stride=oriented?56:20,size=bytes.length+n*stride;
  if(size>MAX_BYTES)throw new Error('Export exceeds 32 MiB.');
  const out=new Uint8Array(size),view=new DataView(out.buffer);out.set(bytes);
  let cursor=bytes.length;
  for(let i=0;i<n;i++){
   const values=row(i);
   for(let j=0;j<values.length;j++){
    if(!oriented&&j>=3&&j<=6){view.setUint8(cursor,values[j]);cursor++;}
    else{view.setFloat32(cursor,values[j],true);cursor+=4;}
   }
  }
  return out;
 }
 // ASCII rows contain only decimal numbers and linefeeds so byte length
 // equals string length. Stop before accumulating an oversized export.
 const lines=[head];let size=bytes.length;
 for(let i=0;i<n;i++){
  const line=row(i).map(v=>String(Math.fround(v))).join(' ')+'\n';size+=line.length;
  if(size>MAX_BYTES)throw new Error('ASCII export exceeds 32 MiB; use binary PLY.');
  lines.push(line);
 }
 return encoder.encode(lines.join(''));
}
