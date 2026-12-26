import {MAX_POINTS} from './scene.mjs';
import {clamp,gaussianCovariance} from './math.mjs';
export const MAX_PLY_BYTES=32*1024*1024;
const TRAINED_FIELDS=['scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity','f_dc_0','f_dc_1','f_dc_2'];
const SH_C0=.28209479177387814;
const sigmoid=x=>x>=0?1/(1+Math.exp(-x)):Math.exp(x)/(1+Math.exp(x));
const TYPES={char:['getInt8',1],int8:['getInt8',1],uchar:['getUint8',1],uint8:['getUint8',1],short:['getInt16',2],int16:['getInt16',2],ushort:['getUint16',2],uint16:['getUint16',2],int:['getInt32',4],int32:['getInt32',4],uint:['getUint32',4],uint32:['getUint32',4],float:['getFloat32',4],float32:['getFloat32',4],double:['getFloat64',8],float64:['getFloat64',8]};
function headerEnd(bytes){
 const max=Math.min(bytes.length,65536);let start=0;
 for(let i=0;i<max;i++)if(bytes[i]===10){
   const line=new TextDecoder().decode(bytes.subarray(start,i)).trim();if(line==='end_header')return i+1;start=i+1;
 }
 throw new Error('PLY header missing or exceeds 64 KiB.');
}
function scalar(value,name){if(!Number.isFinite(value))throw new Error('Non-finite PLY '+name+'.');return value;}
const INTEGER_TYPES={getInt8:[-128,127],getUint8:[0,255],getInt16:[-32768,32767],getUint16:[0,65535],getInt32:[-2147483648,2147483647],getUint32:[0,4294967295]};
const DECIMAL=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function asciiScalar(token,property){
 const [getter]=TYPES[property.type],range=INTEGER_TYPES[getter];
 if(!(range?/^[+-]?\d+$/:DECIMAL).test(token))throw new Error('Invalid ASCII PLY '+property.name+' scalar.');
 let value=Number(token);
 if(range&&(!Number.isInteger(value)||value<range[0]||value>range[1]))throw new Error('ASCII PLY '+property.name+' exceeds its declared integer range.');
 // The declared float is binary32 regardless of file encoding. Do not let
 // ASCII bypass binary range/precision semantics.
 if(getter==='getFloat32')value=Math.fround(value);
 return scalar(value,property.name);
}
export function parsePly(input){
 const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
 if(bytes.byteLength>MAX_PLY_BYTES)throw new Error('PLY file exceeds 32 MiB.');
 const offset=headerEnd(bytes),header=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)).split(/\r?\n/).map(s=>s.trim());
 if(header[0]!=='ply')throw new Error('Not a PLY file.');
 let format='',count=null,properties=[],element=null,priorNonEmpty=false,vertexSeen=false;
 for(const line of header.slice(1)){
  const [tag,...parts]=line.split(/\s+/);
  if(tag==='format'){if(format||parts.length!==2||parts[1]!=='1.0'||!['ascii','binary_little_endian'].includes(parts[0]))throw new Error('Only ASCII and binary little-endian PLY 1.0 are supported.');format=parts[0];}
  if(tag==='element'){
   const n=Number(parts[1]);if(!/^\d+$/.test(parts[1]||'')||!Number.isSafeInteger(n)||n<0)throw new Error('Invalid PLY element count.');
   element=parts[0];if(element==='vertex'){if(vertexSeen||priorNonEmpty)throw new Error('PLY vertex must be the first nonempty element.');vertexSeen=true;count=n;}else if(!vertexSeen&&n>0)priorNonEmpty=true;
  }
  if(tag==='property'&&element==='vertex'){
   const [type,name]=parts;if(type==='list'||!Object.hasOwn(TYPES,type)||!name||parts.length!==2)throw new Error('Only scalar numeric vertex properties are supported.');
   if(properties.some(p=>p.name===name)||properties.length>=64)throw new Error('Duplicate or oversized PLY vertex schema.');
   properties.push({name,type});
  }
 }
 if(!format||!Number.isInteger(count)||count<1||count>MAX_POINTS)throw new Error('PLY must contain 1–250,000 vertices.');
 const index=Object.fromEntries(properties.map((p,i)=>[p.name,i]));for(const k of ['x','y','z'])if(index[k]===undefined)throw new Error('PLY is missing x, y, or z vertex coordinates.');
 const trained=properties.some(p=>/^(scale_|rot_|f_dc_|f_rest_)/.test(p.name));
 const hasHigherSH=trained&&properties.some(p=>/^f_rest_\d+$/.test(p.name));
 if(trained&&!TRAINED_FIELDS.every(k=>index[k]!==undefined))throw new Error('Trained 3DGS PLY requires x/y/z, scale_0..2, rot_0..3, opacity and f_dc_0..2. Incomplete or packed formats are not supported.');
 if(trained&&TRAINED_FIELDS.some(k=>!['float','float32','double','float64'].includes(properties[index[k]].type)))throw new Error('Trained 3DGS core attributes must be float or double scalars.');
 const covariance=trained?new Float32Array(count*6):null;
 let maxSigma=0;
 // Preserve source double coordinates until centering and scaling. Casting
 // before normalization collapses small local geometry at large world offsets.
 const sourcePositions=new Float64Array(count*3),pos=new Float32Array(count*3),colors=new Uint8Array(count*4),radii=new Float32Array(count);const boundsMin=[Infinity,Infinity,Infinity],boundsMax=[-Infinity,-Infinity,-Infinity];
 const radiusValues=index.radius!==undefined?new Float64Array(count):null;
 function put(i,vals){
  const coords=['x','y','z'].map(k=>scalar(vals[index[k]],k));
  for(let k=0;k<3;k++){if(Math.abs(coords[k])>1e12)throw new Error('PLY coordinate exceeds supported range.');sourcePositions[i*3+k]=coords[k];boundsMin[k]=Math.min(boundsMin[k],coords[k]);boundsMax[k]=Math.max(boundsMax[k],coords[k]);}
  if(trained){
   // Standard uncompressed 3DGS PLY stores log standard deviations, raw
   // wxyz quaternion, opacity logit and degree-zero spherical harmonics.
   const logs=[0,1,2].map(k=>scalar(vals[index['scale_'+k]],'scale_'+k));
   if(logs.some(v=>v< -30||v>30))throw new Error('3DGS log-scale exceeds supported range [-30, 30].');
   const scales=logs.map(Math.exp),rotation=[0,1,2,3].map(k=>scalar(vals[index['rot_'+k]],'rot_'+k));
   const cov=gaussianCovariance(scales,rotation);
   covariance.set(cov,i*6);
   radii[i]=Math.max(...scales);maxSigma=Math.max(maxSigma,radii[i]);
   for(let k=0;k<3;k++){const name='f_dc_'+k;colors[i*4+k]=Math.round(clamp(.5+SH_C0*scalar(vals[index[name]],name),0,1)*255);}
   colors[i*4+3]=Math.round(sigmoid(scalar(vals[index.opacity],'opacity'))*255);
  }else{
   for(let k=0;k<3;k++){const name=['red','green','blue'][k];colors[i*4+k]=index[name]===undefined?[183,210,222][k]:Math.round(clamp(scalar(vals[index[name]],name),0,255));}
   colors[i*4+3]=index.alpha===undefined?242:Math.round(clamp(scalar(vals[index.alpha],'alpha'),0,255));
  }
  if(radiusValues){const radius=scalar(vals[index.radius],'radius');if(radius<=0||radius>1e12)throw new Error('PLY radius must be positive.');radiusValues[i]=radius;}
 }
 if(format==='ascii'){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset)),lines=text.split(/\r?\n/);let row=0;
  for(let i=0;i<lines.length&&row<count;i++){if(!lines[i].trim())continue;const tokens=lines[i].trim().split(/\s+/);if(tokens.length!==properties.length)throw new Error('Invalid ASCII PLY vertex row.');put(row++,tokens.map((token,j)=>asciiScalar(token,properties[j])));}
  if(row!==count)throw new Error('PLY is truncated.');
 }else {
  const stride=properties.reduce((n,p)=>n+TYPES[p.type][1],0);
  if(offset+stride*count>bytes.length)throw new Error('Binary PLY is truncated.');
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let cursor=offset;
  for(let i=0;i<count;i++){const vals=[];for(const p of properties){const [getter,size]=TYPES[p.type];vals.push(scalar(data[getter](cursor,true),p.name));cursor+=size;}put(i,vals);}
 }
 const spans=boundsMax.map((v,i)=>v-boundsMin[i]),spread=Math.max(...spans);
 // Preserve scale ratios and normalize covariance by the square of the
 // same transform used for positions. Degenerate trained scenes use
 // their Gaussian size to choose a sane camera framing.
 const extent=spread>1e-9?spread:(trained?6*maxSigma:1e-9),scale=6/extent;
 const defaultRadius=clamp(9/Math.sqrt(count),.014,.14);
 for(let i=0;i<count;i++){
  for(let k=0;k<3;k++)// Subtract the minimum before the half-span so a large absolute midpoint
  // cannot round to either endpoint of a very small local extent.
  pos[i*3+k]=((sourcePositions[i*3+k]-boundsMin[k])-spans[k]/2)*scale;
  if(trained){
   const sigma=radii[i]*scale;
   if(!Number.isFinite(sigma)||sigma>64)throw new Error('3DGS normalized scales exceed supported scene range.');
   radii[i]=sigma;
   for(let k=0;k<6;k++)covariance[6*i+k]*=scale*scale;
  }else radii[i]=radiusValues?clamp(radiusValues[i]*scale,.001,.5):defaultRadius;
 }
 return {count,positions:pos,colors,radii,...(trained?{covariance,trained:true,hasHigherSH}:{}),source:trained?'Imported 3DGS core':'Imported local PLY',target:[0,0,0],format};
}
