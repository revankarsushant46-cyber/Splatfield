import {validateCameraFrame,validateEditorLineage} from './regression-compare.mjs';
// Repeatable, local browser capture. Observed measurements, never estimated FPS.
export const PROTOCOL=Object.freeze({path:'orbit-v1',frames:60,warmup:12,width:800,height:450,snapshotSize:32,snapshotIndices:Object.freeze([0,20,40]),background:Object.freeze([213,202,187])});
export const CAPTURE_RENDERER=Object.freeze({id:'splatfield-webgl2',version:'0.5.4'});

// Normalize camera framing by scene bounds, not the current interactive camera.
// Optimized variants compare relative to their own bounding boxes; scene changes
// which alter framing can therefore contribute to the image difference.
export function sceneFrame(scene){
 if(!scene||!Number.isInteger(scene.count)||scene.count<1||scene.count>250000||scene.positions?.length!==scene.count*3)throw new Error('Invalid scene for capture.');
 const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
 let maxRadius=0;
 for(let i=0;i<scene.count;i++){
  for(let k=0;k<3;k++){const p=scene.positions[i*3+k];if(!Number.isFinite(p))throw new Error('Non-finite scene position.');lo[k]=Math.min(lo[k],p);hi[k]=Math.max(hi[k],p);}
  const r=scene.radii?.[i];if(Number.isFinite(r))maxRadius=Math.max(maxRadius,r);
 }
 const extent=Math.max(...hi.map((v,k)=>v-lo[k]));
 return {target:lo.map((v,k)=>(v+hi[k])/2),distance:Math.max(.5,Math.min(95,extent>1e-7?extent*1.55:Math.max(.5,maxRadius*8)))};
}
export function orbitPose(frame,framing){
 if(!Number.isInteger(frame)||frame<0||frame>=PROTOCOL.frames)throw new Error('Invalid orbit frame.');
 return {target:[...framing.target],distance:framing.distance,theta:.67+frame*2*Math.PI/PROTOCOL.frames,elevation:.43};
}

// The drawing buffer is bottom-up, and blendFuncSeparate leaves premultiplied
// RGB. Composite onto the protocol background before averaging. Output is a
// top-down opaque RGBA image; compare code can handle normal straight alpha.
export function downsampleRGBA(bytes,width,height,size=PROTOCOL.snapshotSize,background=PROTOCOL.background){
 if(!Number.isInteger(width)||!Number.isInteger(height)||!Number.isInteger(size)||size<1||size>128||width<size||height<size||width*height>2300000||bytes.length!==width*height*4)throw new Error('Invalid capture image dimensions.');
 const out=new Array(size*size*4);
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const x0=Math.floor(x*width/size),x1=Math.floor((x+1)*width/size),y0=Math.floor(y*height/size),y1=Math.floor((y+1)*height/size),sum=[0,0,0],count=(x1-x0)*(y1-y0);
  for(let yy=y0;yy<y1;yy++)for(let xx=x0;xx<x1;xx++){
   const p=((height-1-yy)*width+xx)*4,remaining=1-bytes[p+3]/255;
   for(let k=0;k<3;k++)sum[k]+=Math.min(255,bytes[p+k]+background[k]*remaining);
  }
  const idx=(y*size+x)*4;for(let k=0;k<3;k++)out[idx+k]=Math.round(sum[k]/count);out[idx+3]=255;
 }
 return out;
}


// Canonical, order-sensitive SHA-256 of rendered attributes, not the source
// PLY bytes. Hashing is outside timing and never uploads anything. Older or
// insecure contexts can have no Web Crypto; missing identity stays explicit.
export async function sceneFingerprint(scene,subtle=globalThis.crypto?.subtle){
 if(!subtle)return null;
 const fields=[scene.positions,scene.colors,scene.radii,scene.covariance??new Float32Array()];
 if(!Number.isSafeInteger(scene.count)||scene.count<1||scene.count>250000||
  !(fields[0] instanceof Float32Array)||fields[0].length!==scene.count*3||
  !(fields[1] instanceof Uint8Array)||fields[1].length!==scene.count*4||
  !(fields[2] instanceof Float32Array)||fields[2].length!==scene.count||
  !(fields[3] instanceof Float32Array)||(fields[3].length!==0&&fields[3].length!==scene.count*6))throw new Error('Invalid scene attributes for fingerprint.');
 const bytes=new Uint8Array(28+fields.reduce((n,a)=>n+a.byteLength,0)),view=new DataView(bytes.buffer);
 // Version marker and length-delimited, little-endian attribute order.
 bytes.set([83,80,76,84],0);
 view.setUint32(4,1,true);view.setUint32(8,scene.count,true);view.setUint32(12,scene.trained?1:0,true);
 view.setUint32(16,fields[0].length,true);view.setUint32(20,fields[1].length,true);view.setUint32(24,fields[3].length,true);
 let offset=28;
 for(const field of fields){
  if(field instanceof Uint8Array){bytes.set(field,offset);offset+=field.byteLength;}
  else for(const value of field){view.setFloat32(offset,value,true);offset+=4;}
 }
 const digest=await subtle.digest('SHA-256',bytes);
 return 'sha256:'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}

function hashId(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16).padStart(8,'0');}
export function captureEnvironment(gl,ext,nav=globalThis.navigator){
 // Export an opaque coarse fingerprint instead of raw UA/driver strings.
 // Not a cryptographic identifier and not proof of identical hardware.
 const values=[nav?.userAgent||'unknown',nav?.hardwareConcurrency||0];
 for(const key of ['VENDOR','RENDERER','VERSION','MAX_TEXTURE_SIZE'])try{values.push(String(gl.getParameter(gl[key])));}catch{values.push('-');}
 try{const dbg=gl.getExtension('WEBGL_debug_renderer_info');if(dbg){values.push(String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)),String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)));}}catch{}
 return {id:'browser-'+hashId(values.join('|')),timer:ext?'EXT_disjoint_timer_query_webgl2':'raf+cpu'};
}

function checkAbort(signal){if(signal?.aborted)throw new Error('Capture cancelled. Keep the tab visible and try again.');}
export function nextFrame(signal,request=(fn)=>globalThis.requestAnimationFrame(fn),cancel=(id)=>globalThis.cancelAnimationFrame(id)){
 return new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(new Error('Capture cancelled.'));return;}
  let id,timeout;const cleanup=()=>{signal?.removeEventListener('abort',onAbort);clearTimeout(timeout);};
  const onAbort=()=>{cancel(id);cleanup();reject(new Error('Capture cancelled. Keep the tab visible and try again.'));};
  signal?.addEventListener('abort',onAbort,{once:true});
  id=request(t=>{cleanup();resolve(t);});
  // Also works when a browser stops dispatching RAF without a visibility event.
  timeout=setTimeout(()=>{cancel(id);cleanup();reject(new Error('Animation frames stalled. Keep the tab visible and try again.'));},10000);
 });
}

// Only completed, non-disjoint GPU queries are returned. One query per timed
// draw and capped by the protocol's frame count; no blocking readback.
function gpuTimer(gl,ext){
 let usable=!!ext,pending=[],samples=[],active=null;
 function dispose(){if(active){try{gl.endQuery(ext.TIME_ELAPSED_EXT);}catch{}try{gl.deleteQuery(active);}catch{}active=null;}for(const q of pending)try{gl.deleteQuery(q);}catch{}pending=[];}
 function invalidate(){usable=false;samples=[];dispose();}
 return {
  start(){if(!usable)return;try{active=gl.createQuery();if(!active){invalidate();return;}gl.beginQuery(ext.TIME_ELAPSED_EXT,active);}catch{invalidate();}},
  end(){if(!usable||!active)return;try{gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push(active);active=null;}catch{invalidate();}},
  poll(){if(!usable)return;try{
   if(gl.getParameter(ext.GPU_DISJOINT_EXT)){invalidate();return;}
   while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
    const q=pending.shift(),n=gl.getQueryParameter(q,gl.QUERY_RESULT);gl.deleteQuery(q);
    if(!Number.isFinite(n)||n<0){invalidate();return;}samples.push(n/1e6);
   }
   if(gl.getParameter(ext.GPU_DISJOINT_EXT))invalidate();
  }catch{invalidate();}},
  get pending(){return pending.length;},
  result(){return usable&&samples.length?samples.slice():null;},
  dispose
 };
}

export async function captureRegression({renderer,scene,sceneName,settings,cameraFrame,editorLineage,signal,onProgress=()=>{},frame=nextFrame,clock=()=>performance.now(),navigator=globalThis.navigator}){
 if(!renderer?.gl||!renderer.draw)throw new Error('A live WebGL2 renderer is required to capture.');
 if(renderer.scene!==undefined&&renderer.scene!==scene)throw new Error('Capture scene does not match the installed renderer scene.');
 const gl=renderer.gl,autoFrame=sceneFrame(scene),chosen=validateCameraFrame(cameraFrame??autoFrame);
 const framing={target:[...chosen.target],distance:chosen.distance};
 checkAbort(signal);const fingerprint=await sceneFingerprint(scene);checkAbort(signal);
 const lineage=editorLineage===undefined?null:{...validateEditorLineage(editorLineage,{points:scene.count,fingerprint})};
 const selected={density:Number(settings.density),footprint:Number(settings.footprint),scale:Number(settings.scale),rawPoints:!!settings.rawPoints};
 if(!(selected.density>=.05&&selected.density<=1&&selected.footprint>=.65&&selected.footprint<=1.65&&selected.scale>=.35&&selected.scale<=1))throw new Error('Invalid render settings.');
 let ext=null;try{ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');}catch{}
 const environment=captureEnvironment(gl,ext,navigator),timer=gpuTimer(gl,ext),measurements={frameMs:[],cpuMs:[],gpuMs:null,storageBytes:0,submittedSplats:0},snapshots=[];
 const options={scale:selected.scale,footprint:selected.footprint*(scene.trained?1:Math.pow(1/selected.density,.29)),rawPoints:selected.rawPoints,dpr:1,cssWidth:PROTOCOL.width,cssHeight:PROTOCOL.height};
 const draw=i=>{checkAbort(signal);if(gl.isContextLost?.())throw new Error('GPU context was lost during capture.');const stats=renderer.draw(orbitPose(i,framing),options);if(!stats||!Number.isSafeInteger(stats.drawn)||stats.drawn<1||!Number.isSafeInteger(stats.estimateBytes)||stats.estimateBytes<0)throw new Error('Renderer did not return valid capture data.');return stats;};
 try{
  onProgress('Warming renderer',0,PROTOCOL.warmup);
  for(let i=0;i<PROTOCOL.warmup;i++){await frame(signal);draw(PROTOCOL.frames-PROTOCOL.warmup+i);}
  let ts=await frame(signal);
  onProgress('Measuring 60 frames',0,PROTOCOL.frames);
  for(let i=0;i<PROTOCOL.frames;i++){
   timer.poll();timer.start();
   let stats,cpu;const started=clock();try{stats=draw(i);cpu=clock()-started;}finally{timer.end();}
   const next=await frame(signal),interval=next-ts;ts=next;
   if(!Number.isFinite(interval)||interval<=0||!Number.isFinite(cpu)||cpu<0)throw new Error('Invalid browser timing sample. Try again.');
   measurements.frameMs.push(interval);measurements.cpuMs.push(cpu);
   measurements.storageBytes=Math.max(measurements.storageBytes,stats.estimateBytes);measurements.submittedSplats=stats.drawn;
   if((i+1)%15===0)onProgress('Measuring 60 frames',i+1,PROTOCOL.frames);
  }
  // Wait only asynchronously and briefly for completed results. Missing
  // samples are honest; no synthetic timings and no gl.finish.
  timer.poll();for(let i=0;i<8&&timer.pending;i++){await frame(signal);timer.poll();}
  measurements.gpuMs=timer.result();timer.dispose();
  onProgress('Capturing image samples (outside timing)',0,PROTOCOL.snapshotIndices.length);
  for(const i of PROTOCOL.snapshotIndices){
   await frame(signal);const stats=draw(i);
   const pixels=new Uint8Array(stats.width*stats.height*4);
   gl.readPixels(0,0,stats.width,stats.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   if(gl.isContextLost?.()||gl.getError()!==gl.NO_ERROR)throw new Error('Snapshot readback failed; capture was not saved.');
   snapshots.push({frame:i,rgba:downsampleRGBA(pixels,stats.width,stats.height)});
   onProgress('Capturing image samples (outside timing)',snapshots.length,PROTOCOL.snapshotIndices.length);
  }
  checkAbort(signal);
  return {schema:'splatfield.capture.v1',renderer:{...CAPTURE_RENDERER},scene:{name:(String(sceneName||scene.source||'Scene').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,100)||'Scene'),points:scene.count,cameraFrame:framing,...(fingerprint?{fingerprint}:{}),...(lineage?{editorLineage:lineage}:{})},protocol:JSON.parse(JSON.stringify(PROTOCOL)),settings:selected,measurements,snapshots,environment,capturedAt:new Date().toISOString()};
 }finally{timer.dispose();}
}
