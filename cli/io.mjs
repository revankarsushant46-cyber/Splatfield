import {constants} from 'node:fs';
import {open,lstat,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';

// O_NONBLOCK prevents an accidental named-pipe input from hanging before
// stat on POSIX. Validate the opened descriptor, not a prior path lookup.
export async function boundedJson(path,limit){
 const fd=await open(path,constants.O_RDONLY|(constants.O_NONBLOCK??0));
 try{
  const st=await fd.stat();
  if(!st.isFile())throw new Error(path+': expected regular file');
  if(st.size>limit)throw new Error(path+': JSON file exceeds '+limit+' bytes');
  const buffer=Buffer.alloc(limit+1);let total=0;
  while(total<buffer.length){
   const {bytesRead}=await fd.read(buffer,total,buffer.length-total,total);
   if(!bytesRead)break;total+=bytesRead;
  }
  if(total>limit)throw new Error(path+': JSON file exceeds '+limit+' bytes');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,total)));
 }finally{await fd.close();}
}

// Reserve every output exclusively before writing any. Never truncate an
// existing destination, including input aliases. Rollback on ordinary
// failures is best effort; this is not a crash-atomic multi-file transaction.
export async function writeNewOutputs(outputs){
 const paths=outputs.map(o=>resolve(o.path));
 if(new Set(paths).size!==paths.length)throw new Error('Output paths must be distinct.');
 const created=[];
 try{
  for(let i=0;i<outputs.length;i++){
   const path=paths[i];let fd;
   try{fd=await open(path,'wx');}
   catch(e){if(e.code==='EEXIST')throw new Error(path+': output already exists; choose a new filename',{cause:e});throw e;}
   const entry={path,fd,identity:null};created.push(entry);
   entry.identity=await fd.stat({bigint:true});
  }
  for(let i=0;i<created.length;i++)await created[i].fd.writeFile(outputs[i].content,'utf-8');
  for(const c of created)await c.fd.close();
 }catch(error){
  for(const c of created){
   // Avoid removing an obviously replaced path. A caller must still use
   // an output directory that is not concurrently mutated by another process.
   try{
    const current=await lstat(c.path,{bigint:true});
    if(c.identity&&current.isFile()&&current.dev===c.identity.dev&&current.ino===c.identity.ino)await unlink(c.path);
   }catch{}
   await c.fd.close().catch(()=>{});
  }
  throw error;
 }
}
