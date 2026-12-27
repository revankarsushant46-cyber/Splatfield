// Bounded native project file. Explicit LE sections; no ZIP, JSON arrays or
// base64 amplification. Digest detects corruption, not author authenticity.
import {SceneEditor,EDITOR_LIMITS} from './editor.mjs';
export const MAX_PROJECT_BYTES=32*1024*1024;
export const PROJECT_EXTENSION='.splatproject';
const MAGIC=[83,80,76,65,84,80,82,74]; // SPLATPRJ
const VERSION=1,PREFIX=20,FOOTER=32,MAX_HEADER=4096;
const schema='splatfield.project.v1';
const fail=m=>{throw new Error('Splatfield project: '+m);};
const has=(v,k)=>Object.hasOwn(v,k);
function exact(value,keys,label){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!has(value,k)))fail('invalid '+label+' fields.');
}
function boundedString(value,limit,label,nullable=false){
 if(nullable&&value===null)return;
 if(typeof value!=='string'||!value.trim()||value.length>limit||/[\x00-\x1f\x7f]/.test(value))fail('invalid '+label+'.');
}
function meta(source){
 return {source:source.source??null,format:source.format??null,target:source.target??null,seed:source.seed??null,trained:source.trained===true,hasHigherSH:source.hasHigherSH===true};
}
function validateMeta(m){
 exact(m,['source','format','target','seed','trained','hasHigherSH'],'source metadata');
 boundedString(m.source,200,'source name',true);
 if(m.format!==null&&!['ascii','binary_little_endian'].includes(m.format))fail('invalid source format.');
 if(m.target!==null&&(!Array.isArray(m.target)||m.target.length!==3||m.target.some(v=>!Number.isFinite(v)||Math.abs(v)>EDITOR_LIMITS.coordinate)))fail('invalid source target.');
 if(m.seed!==null&&(!Number.isSafeInteger(m.seed)||Math.abs(m.seed)>0xffffffff))fail('invalid source seed.');
 if(typeof m.trained!=='boolean'||typeof m.hasHigherSH!=='boolean'||m.hasHigherSH&&!m.trained)fail('invalid source flags.');
}
function validateHeader(h){
 exact(h,['schema','name','synthetic','count','revision','sourceCovariance','workingCovariance','metadata','history'],'header');
 if(h.schema!==schema||h.history!=='session-only')fail('unsupported project schema or history policy.');
 boundedString(h.name,100,'project name');
 if(typeof h.synthetic!=='boolean'||typeof h.sourceCovariance!=='boolean'||typeof h.workingCovariance!=='boolean')fail('invalid scene flags.');
 if(!Number.isSafeInteger(h.count)||h.count<1||h.count>EDITOR_LIMITS.points)fail('point count exceeds supported range.');
 if(!Number.isSafeInteger(h.revision)||h.revision<0||h.revision>=0xffffffff)fail('invalid editor revision.');
 if(h.sourceCovariance&&!h.workingCovariance)fail('working covariance cannot discard an oriented source.');
 validateMeta(h.metadata);
 if(h.metadata.trained&&!h.sourceCovariance)fail('trained source lacks covariance.');
 return h;
}
function payloadLength(header){return header.count*(20+(header.sourceCovariance?24:0)+46);}
function requireCrypto(subtle){if(!subtle||typeof subtle.digest!=='function')fail('SHA-256 requires a secure browser context (HTTPS or localhost).');}
function viewInput(input){
 if(input instanceof Uint8Array)return input;
 if(input instanceof ArrayBuffer)return new Uint8Array(input);
 fail('expected a project byte buffer.');
}
function writeFloats(out,view,offset,values){
 for(let i=0;i<values.length;i++,offset+=4)view.setFloat32(offset,values[i],true);
 return offset;
}
function writeBytes(out,offset,values){out.set(values,offset);return offset+values.length;}
function readFloats(view,offset,count){
 const result=new Float32Array(count);
 for(let i=0;i<count;i++,offset+=4)result[i]=view.getFloat32(offset,true);
 return result;
}
function equalDigest(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i]);}

export async function exportEditorProject(editor,{name='Scene',synthetic=false}={},subtle=globalThis.crypto?.subtle){
 requireCrypto(subtle);
 if(!(editor instanceof SceneEditor))fail('expected a SceneEditor.');
 // Synchronous owned copies before the first await, so editing or selecting
 // another point while a checksum is pending cannot change this file.
 const state=editor.projectState(),s=state.source,w=state.working,count=s.count;
 const header=validateHeader({schema,name,synthetic,count,revision:state.revision,sourceCovariance:!!s.covariance,workingCovariance:state.workingExplicitCovariance,metadata:meta(s),history:'session-only'});
 const h=new TextEncoder().encode(JSON.stringify(header)),payload=payloadLength(header),size=PREFIX+h.length+payload+FOOTER;
 if(h.length>MAX_HEADER||size>MAX_PROJECT_BYTES)fail('project exceeds the bounded native file size.');
 const out=new Uint8Array(size),view=new DataView(out.buffer);
 out.set(MAGIC,0);view.setUint32(8,VERSION,true);view.setUint32(12,h.length,true);view.setUint32(16,payload,true);out.set(h,PREFIX);
 let offset=PREFIX+h.length;
 offset=writeFloats(out,view,offset,s.positions);offset=writeBytes(out,offset,s.colors);offset=writeFloats(out,view,offset,s.radii);
 if(s.covariance)offset=writeFloats(out,view,offset,s.covariance);
 offset=writeFloats(out,view,offset,w.positions);offset=writeBytes(out,offset,w.colors);offset=writeFloats(out,view,offset,w.radii);offset=writeFloats(out,view,offset,w.covariance);offset=writeBytes(out,offset,w.status);
 const selected=new Uint8Array(count);for(const id of state.selected)selected[id]=1;offset=writeBytes(out,offset,selected);
 if(offset!==size-FOOTER)fail('internal project layout mismatch.');
 const digest=new Uint8Array(await subtle.digest('SHA-256',out.subarray(0,offset)));
 if(digest.length!==FOOTER)fail('invalid integrity digest.');
 out.set(digest,offset);return out;
}

export async function importEditorProject(input,subtle=globalThis.crypto?.subtle){
 requireCrypto(subtle);
 const supplied=viewInput(input);
 if(supplied.length<PREFIX+2+FOOTER||supplied.length>MAX_PROJECT_BYTES)fail('invalid native file size (maximum 32 MiB).');
 // Own input before asynchronous checksum verification, preventing edits to
 // a caller's byte buffer during the read from influencing decoded data.
 const bytes=new Uint8Array(supplied),view=new DataView(bytes.buffer);
 if(!MAGIC.every((v,i)=>bytes[i]===v)||view.getUint32(8,true)!==VERSION)fail('unsupported native project magic or version.');
 const hsize=view.getUint32(12,true),payload=view.getUint32(16,true),end=bytes.length-FOOTER;
 if(hsize<2||hsize>MAX_HEADER||PREFIX+hsize+payload!==end)fail('project length or header bounds do not match.');
 const digest=new Uint8Array(await subtle.digest('SHA-256',bytes.subarray(0,end)));
 if(!equalDigest(digest,bytes.subarray(end)))fail('project checksum mismatch; the file may be corrupted.');
 let header;
 try{header=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(PREFIX,PREFIX+hsize)));}
 catch{fail('invalid UTF-8 project header.');}
 validateHeader(header);
 if(payload!==payloadLength(header))fail('project payload length does not match declared point count.');
 // Payload lengths and the total cap are checked before typed allocations.
 const n=header.count,m=header.metadata;
 let offset=PREFIX+hsize;
 const floats=count=>{const result=readFloats(view,offset,count);offset+=count*4;return result;};
 const uint8=count=>{const result=bytes.slice(offset,offset+count);offset+=count;return result;};
 const source={count:n,...(m.source!==null?{source:m.source}:{}),...(m.format!==null?{format:m.format}:{}),...(m.seed!==null?{seed:m.seed}:{}),...(m.target!==null?{target:[...m.target]}:{}),...(m.trained?{trained:true}:{}),...(m.hasHigherSH?{hasHigherSH:true}:{}),
  positions:floats(n*3),colors:uint8(n*4),radii:floats(n),...(header.sourceCovariance?{covariance:floats(n*6)}:{})};
 const working={positions:floats(n*3),colors:uint8(n*4),radii:floats(n),covariance:floats(n*6),status:uint8(n)};
 const mask=uint8(n),selected=[];
 for(let i=0;i<n;i++){if(mask[i]>1)fail('invalid project selection mask.');if(mask[i])selected.push(i);}
 if(offset!==end)fail('project payload has unexpected trailing data.');
 const editor=SceneEditor.fromProject({source,working,workingExplicitCovariance:header.workingCovariance,revision:header.revision,selected:Uint32Array.from(selected)});
 return {editor,name:header.name,synthetic:header.synthetic};
}
