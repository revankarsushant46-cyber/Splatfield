import test from 'node:test';import assert from 'node:assert/strict';
import {parsePly,MAX_PLY_BYTES} from '../web/ply.mjs';
const enc=s=>new TextEncoder().encode(s);
const header=(n,extra='',format='ascii')=>'ply\nformat '+format+' 1.0\nelement vertex '+n+'\nproperty float x\nproperty float y\nproperty float z\n'+extra+'end_header\n';
test('ASCII PLY XYZ/RGBA/radius normalized and original colors preserved',()=>{
 const s=parsePly(enc(header(2,'property uchar red\nproperty uchar green\nproperty uchar blue\nproperty uchar alpha\nproperty float radius\n')+'0 0 0 255 1 2 100 0.1\n2 0 0 3 4 5 200 0.1\n'));assert.equal(s.count,2);assert.deepEqual([...s.positions],[-3,0,0,3,0,0]);assert.deepEqual([...s.colors],[255,1,2,100,3,4,5,200]);assert(Math.abs(s.radii[0]-.3)<1e-6);
});
test('binary little endian mixed scalar schema parses exact values and ignores face tail',()=>{
 const h=enc(header(2,'property uchar red\nproperty uchar green\nproperty uchar blue\n','binary_little_endian'));const bytes=new Uint8Array(h.length+30+3);bytes.set(h);let p=h.length;const v=new DataView(bytes.buffer);
 for(const [pos,rgb] of [[[0,1,0],[220,3,5]],[[0,3,0],[20,30,40]]]){for(const x of pos){v.setFloat32(p,x,true);p+=4;}for(const c of rgb){bytes[p++]=c;}}
 const s=parsePly(bytes);assert.deepEqual([...s.positions],[0,-3,0,0,3,0]);assert.deepEqual([...s.colors],[220,3,5,242,20,30,40,242]);
});
test('invalid format, missing properties, malformed numbers, count, oversized bytes, and truncation rejected',()=>{
 for(const bad of ['not ply',header(0),header(250001),header(1,'','binary_big_endian'),header(1)+'NaN 0 0',header(1)+'0 0',header(2)+'0 0 0\n',header(1,'property list uchar int data\n')+'0 0 0'])assert.throws(()=>parsePly(enc(bad)));
 assert.throws(()=>parsePly(new Uint8Array(MAX_PLY_BYTES+1)),/32 MiB/);assert.throws(()=>parsePly(enc(header(1,'','binary_little_endian'))),/truncated/);
});
test('incomplete trained 3DGS schema rejected rather than misinterpreting as point cloud',()=>{assert.throws(()=>parsePly(enc(header(1,'property float scale_0\nproperty float f_dc_0\n')+'0 0 0 1 .1\n')),/Trained 3DGS/);});

const fields=['scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity','f_dc_0','f_dc_1','f_dc_2'],core=fields.map(k=>'property float '+k+'\n').join('');
const vals=[Math.log(.2),Math.log(.05),Math.log(.05),Math.SQRT1_2,0,0,Math.SQRT1_2,0,0,1,-1];
test('canonical 3DGS core interprets scales, wxyz quaternion, opacity logit and DC color',()=>{
 const s=parsePly(enc(header(2,core)+'0 0 0 '+vals.join(' ')+'\n2 0 0 '+vals.join(' ')+'\n'));
 assert.equal(s.trained,true);assert.equal(s.hasHigherSH,false);assert.deepEqual([...s.positions],[-3,0,0,3,0,0]);assert.deepEqual([...s.colors.slice(0,4)],[128,199,56,128]);
 assert(Math.abs(s.covariance[0]-.0225)<1e-6&&Math.abs(s.covariance[3]-.36)<1e-6);assert(Math.abs(s.covariance[1])<1e-6);
});
test('canonical binary degree-3 schema parses all 62 scalar properties, flags higher SH as omitted',()=>{
 const names=['x','y','z','nx','ny','nz',...fields,...Array.from({length:45},(_,i)=>'f_rest_'+i)];
 assert.equal(names.length,62);
 const h=enc('ply\nformat binary_little_endian 1.0\nelement vertex 2\n'+names.map(n=>'property float '+n+'\n').join('')+'end_header\n');
 const bytes=new Uint8Array(h.length+2*names.length*4),data=new DataView(bytes.buffer);bytes.set(h);let p=h.length;
 for(let i=0;i<2;i++)for(const v of [i*2,0,0,0,0,0,...vals,...new Array(45).fill(.1)]){data.setFloat32(p,v,true);p+=4;}
 const s=parsePly(bytes);assert(s.trained&&s.hasHigherSH);assert.equal(s.count,2);assert(Math.abs(s.covariance[3]-.36)<1e-6);
});
test('rejects malformed trained log-scales and zero quaternion; degenerate centers frame around physical scale',()=>{
 const zero=vals.map((v,i)=>i>=3&&i<7?0:v);
 assert.throws(()=>parsePly(enc(header(1,core)+'0 0 0 '+zero.join(' ')+'\n')),/rotation/);
 assert.throws(()=>parsePly(enc(header(1,core)+'0 0 0 '+[100,...vals.slice(1)].join(' ')+'\n')),/log-scale/);
 const s=parsePly(enc(header(1,core)+'0 0 0 '+vals.join(' ')+'\n'));assert(s.covariance[3]>.99&&s.covariance.every(Number.isFinite));
});
import {readFileSync} from 'node:fs';
test('included original 62-property fixture contains six finite oriented Gaussians',()=>{
 const s=parsePly(readFileSync(new URL('../examples/oriented-gaussians.ply',import.meta.url)));
 assert.equal(s.count,6);assert(s.trained&&s.hasHigherSH);assert(s.covariance.every(Number.isFinite));assert(s.covariance[0]>30*s.covariance[3]);assert(s.covariance[7]>.1);
});

test('double coordinates retain local spacing even at large source offsets',()=>{
 const coords=[[1e10,0,0],[1e10+1,0,0]];
 const h=format=>`ply\nformat ${format} 1.0\nelement vertex 2\nproperty double x\nproperty double y\nproperty double z\nend_header\n`;
 const ascii=points=>parsePly(enc(h('ascii')+points.map(p=>p.join(' ')).join('\n')+'\n'));
 const binary=points=>{
  const head=enc(h('binary_little_endian')),bytes=new Uint8Array(head.length+48),view=new DataView(bytes.buffer);
  bytes.set(head);let at=head.length;for(const point of points)for(const v of point){view.setFloat64(at,v,true);at+=8;}
  return parsePly(bytes);
 };
 assert.deepEqual([...ascii(coords).positions],[-3,0,0,3,0,0]);
 assert.deepEqual([...binary(coords).positions],[-3,0,0,3,0,0]);
 const adjacent=[[1e12-2**-13,0,0],[1e12,0,0]];
 // At this offset 2^-13 is one binary64 ULP. Forming the midpoint in
 // absolute coordinates would round it away; center in local offsets.
 assert.deepEqual([...ascii(adjacent).positions],[-3,0,0,3,0,0]);
 assert.deepEqual([...binary(adjacent).positions],[-3,0,0,3,0,0]);
});
test('ASCII respects declared scalar ranges and matches binary float precision',()=>{
 const ones=(type,token)=>parsePly(enc(header(1,`property ${type} ignored\n`)+`0 0 0 ${token}\n`));
 for(const [type,token] of [['uchar','256'],['uchar','-1'],['int8','-129'],['short','32768'],['uint16','65536'],['int','2147483648'],['uint32','4294967296'],['int','1.5'],['int','1e1'],['uint','0x10'],['float','0x10'],['float','1e39'],['double','1e309'],['constructor','0']]) {
  assert.throws(()=>ones(type,token),`${type} ${token}`);
 }
 for(const [type,token] of [['char','-128'],['uchar','255'],['short','-32768'],['uint16','65535'],['int','-2147483648'],['uint32','4294967295'],['float','+1.25e-3'],['double','.5']]) assert.doesNotThrow(()=>ones(type,token));
 const values=[[0,0,0],[1.00000001,0,0],[2,0,0]];
 const a=parsePly(enc(header(3)+values.map(p=>p.join(' ')).join('\n')));
 const h=enc(header(3,'','binary_little_endian')),bytes=new Uint8Array(h.length+36),view=new DataView(bytes.buffer);bytes.set(h);let at=h.length;
 for(const p of values)for(const v of p){view.setFloat32(at,v,true);at+=4;}
 assert.deepEqual([...a.positions],[...parsePly(bytes).positions]);
});
test('nonfinite ignored binary attributes match ASCII validation and duplicate formats fail',()=>{
 const h=enc(header(1,'property float ignored\n','binary_little_endian')),bytes=new Uint8Array(h.length+16),view=new DataView(bytes.buffer);bytes.set(h);view.setFloat32(h.length+12,NaN,true);
 assert.throws(()=>parsePly(bytes),/Non-finite PLY ignored/);
 assert.throws(()=>parsePly(enc(header(1,'property float ignored\n')+'0 0 0 NaN\n')));
 assert.throws(()=>parsePly(enc(header(1).replace('element vertex','format ascii 1.0\nelement vertex')+'0 0 0\n')));
});
