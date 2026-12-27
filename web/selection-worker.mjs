import {querySpatialSelection} from './editor.mjs';
// One operation per worker; the UI owns its lifetime, cancellation and
// deadline. Buffers are transferred copies, never the active document.
self.addEventListener('message',event=>{
 try{
  const {positions,ids,colors,query}=event.data;
  const candidates=querySpatialSelection({positions,ids,colors},query);
  self.postMessage({ok:true,candidates},[candidates.buffer]);
 }catch(error){self.postMessage({ok:false,message:error instanceof Error?error.message:'Spatial preview failed.'});}
},{once:true});
