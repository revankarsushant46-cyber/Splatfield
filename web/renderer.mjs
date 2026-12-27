import {perspective,cameraFov,cameraPose,DepthOrderWorkspace,densityIndices,clamp} from './math.mjs';

// One instanced quad per submitted Gaussian. Only the sorted uint index
// stream changes on camera rotation. Static data lives in two textures.
const VERTEX=`#version 300 es
precision highp float;
precision highp int;
layout(location=0) in uint aIndex;
uniform highp sampler2D uGeometry;
uniform highp sampler2D uColor;
uniform int uTextureWidth;
uniform mat4 uView;
uniform mat4 uProjection;
uniform vec2 uViewport;
uniform float uFootprint;
uniform int uRawPoints;
out vec2 vLocal;
flat out vec4 vColor;
vec4 geom(int i){return texelFetch(uGeometry,ivec2(i%uTextureWidth,i/uTextureWidth),0);}
vec4 color(int i){return texelFetch(uColor,ivec2(i%uTextureWidth,i/uTextureWidth),0);}
void main(){
 int i=int(aIndex),t=i*3;
 vec3 p=geom(t).xyz;
 vec4 vp=uView*vec4(p,1.0);
 float d=-vp.z;
 vec2 corner=vec2((gl_VertexID&1)==0?-1.0:1.0,(gl_VertexID&2)==0?-1.0:1.0);
 vLocal=corner;
 vColor=color(i);
 if(d<=0.04||d>=160.0||(uRawPoints==0&&vColor.a<0.008)){gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
 vec4 clip=uProjection*vp;
 vec2 px=corner;
 if(uRawPoints==0){
  vec4 a=geom(t+1),b=geom(t+2);
  // C is the world-space covariance, encoded as xx,xy,xz,yy,yz,zz.
  mat3 C=mat3(a.x,a.y,a.z,a.y,a.w,b.x,a.z,b.x,b.y);
  vec2 focal=.5*uViewport*vec2(uProjection[0][0],uProjection[1][1]);
  float d2=d*d;
  // Perspective projection derivative in pixel units, then rotate
  // each Jacobian row back into world coordinates.
  mat3 invRotation=transpose(mat3(uView));
  vec3 jx=invRotation*vec3(focal.x/d,0.0,focal.x*vp.x/d2);
  vec3 jy=invRotation*vec3(0.0,focal.y/d,focal.y*vp.y/d2);
  float f=uFootprint*uFootprint;
  float xx=max(.09,dot(jx,C*jx)*f+.09);
  float yy=max(.09,dot(jy,C*jy)*f+.09);
  float xy=dot(jx,C*jy)*f;
  // The eigenvectors/eigenvalues of J C J^T give screen axes and
  // variances. Minimum pixel variance avoids degenerate splats.
  float major=max(.09,.5*(xx+yy+length(vec2(xx-yy,2.0*xy))));
  float minor=max(.09,(xx*yy-xy*xy)/major);
  float angle=abs(xx-yy)+abs(xy)<1e-7?0.0:.5*atan(2.0*xy,xx-yy);
  vec2 e=vec2(cos(angle),sin(angle));
  vec2 axisA=e*min(768.0,3.0*sqrt(major));
  vec2 axisB=vec2(-e.y,e.x)*min(768.0,3.0*sqrt(minor));
  // Explicit 768-pixel half-axis safety cap: approximate near-plane
  // or unusually large splats rather than flooding the rasterizer.
  px=corner.x*axisA+corner.y*axisB;
 }
 clip.xy+=2.0*px/uViewport*clip.w;
 gl_Position=clip;
}
`;
const FRAGMENT=`#version 300 es
precision highp float;
precision highp int;
in vec2 vLocal;
flat in vec4 vColor;
uniform int uRawPoints;
out vec4 outColor;
void main(){
 float r2=dot(vLocal,vLocal);
 if(r2>1.0)discard;
 float opacity=uRawPoints==1?0.95:exp(-4.5*r2)*vColor.a;
 if(opacity<0.008)discard;
 outColor=vec4(vColor.rgb,min(opacity,0.999));
}
`;
export const shaderSources={vertex:VERTEX,fragment:FRAGMENT};

 // Editor shaders are independent variations of the render geometry. The
 // benchmark program remains byte-for-byte identical and overlay-free.
 const PICK_VERTEX=VERTEX
  .replace('flat out vec4 vColor;','flat out vec4 vColor;\nflat out uint vId;\nuniform vec2 uPickOffset;')
  .replace('int i=int(aIndex),t=i*3;','vId=aIndex+1u;\n int i=int(aIndex),t=i*3;')
  .replace('gl_Position=clip;','clip.xy=clip.xy*uViewport+clip.w*uPickOffset;\n gl_Position=clip;');
 const PICK_FRAGMENT=`#version 300 es
 precision highp float;
 precision highp int;
 in vec2 vLocal;
 flat in vec4 vColor;
 flat in uint vId;
 uniform int uRawPoints;
 out vec4 outColor;
 void main(){
  float r2=dot(vLocal,vLocal);
  if(r2>1.0)discard;
  float opacity=uRawPoints==1?0.95:exp(-4.5*r2)*vColor.a;
  if(opacity<0.008)discard;
  // Zero is background. Compact indices are limited to 250000.
  outColor=vec4(float(vId&255u),float((vId>>8u)&255u),float((vId>>16u)&255u),255.0)/255.0;
 }
 `;
 const SELECTION_FRAGMENT=`#version 300 es
 precision highp float;
 precision highp int;
 in vec2 vLocal;
 flat in vec4 vColor;
 uniform int uRawPoints;
 out vec4 outColor;
 void main(){
  float r2=dot(vLocal,vLocal);
  if(r2>1.0)discard;
  // Deliberate x-ray selection: show outlines of selected submitted splats,
  // even when they are behind another splat. Do not alter their real colors.
  float ring=smoothstep(0.48,0.76,r2)*(1.0-smoothstep(.92,1.0,r2));
  outColor=vec4(.10,.37,.95, mix(.12,.84,ring));
 }
 `;
 export const editorShaderSources=Object.freeze({pickVertex:PICK_VERTEX,pickFragment:PICK_FRAGMENT,selectionVertex:VERTEX,selectionFragment:SELECTION_FRAGMENT});

function compile(gl,type,source){
 const s=gl.createShader(type);if(!s)throw new Error('Could not allocate shader.');
 gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){const message=gl.getShaderInfoLog(s);gl.deleteShader(s);throw new Error('GPU shader compilation failed: '+(message||'unknown error'));}return s;
}
function link(gl,vertexSource=VERTEX,fragmentSource=FRAGMENT){
 let vertex,fragment,p;
 try{
  vertex=compile(gl,gl.VERTEX_SHADER,vertexSource);fragment=compile(gl,gl.FRAGMENT_SHADER,fragmentSource);p=gl.createProgram();
  if(!p)throw new Error('Could not allocate GPU program.');
  gl.attachShader(p,vertex);gl.attachShader(p,fragment);gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error('GPU program linking failed: '+(gl.getProgramInfoLog(p)||'unknown error'));
  return p;
 }catch(error){if(p)gl.deleteProgram(p);throw error;}
 finally{if(vertex)gl.deleteShader(vertex);if(fragment)gl.deleteShader(fragment);}
}
export function viewportSize(cssWidth,cssHeight,dpr,scale,maxPixels=2300000){
 const w=Math.max(1,cssWidth),h=Math.max(1,cssHeight),ratio=Math.min(2,Math.max(1,dpr))*clamp(scale,.35,1);
 const reduced=Math.min(ratio,Math.sqrt(maxPixels/(w*h)));
 return {width:Math.max(1,Math.round(w*reduced)),height:Math.max(1,Math.round(h*reduced))};
}
export function packSceneTextures(scene,maxTextureSize){
 const {count,positions,colors,radii,covariance}=scene||{};
 if(!Number.isInteger(count)||count<1||count>250000||positions?.length!==count*3||colors?.length!==count*4||radii?.length!==count||covariance&&covariance.length!==count*6)throw new Error('Invalid scene attribute buffers.');
 // Each Gaussian occupies 3 RGBA32F texels and 1 RGBA8 texel.
 const width=Math.min(2048,maxTextureSize,Math.max(1,count)),rows=Math.ceil(count*3/width),colorRows=Math.ceil(count/width);
 if(!Number.isInteger(width)||width<1||rows>maxTextureSize)throw new Error('GPU texture capacity is too small for this scene.');
 const geometry=new Float32Array(width*rows*4),rgba=new Uint8Array(width*colorRows*4);
 rgba.set(colors);
 for(let i=0;i<count;i++){
  const base=i*12,p=i*3;
  geometry[base]=positions[p];geometry[base+1]=positions[p+1];geometry[base+2]=positions[p+2];
  if(covariance)geometry.set(covariance.subarray(i*6,i*6+6),base+4);
  else{
   // Original isotropic radius specified a cutoff, not one standard
   // deviation. Divide by 3 to preserve the legacy scene footprint.
   const variance=radii[i]*radii[i]/9;
   geometry[base+4]=geometry[base+7]=geometry[base+9]=variance;
  }
 }
 if(geometry.some(v=>!Number.isFinite(v)))throw new Error('Non-finite Gaussian attributes.');
 return {width,rows,colorRows,geometry,rgba,bytes:geometry.byteLength+rgba.byteLength};
}
function uploadTexture(gl,internalFormat,format,type,width,height,data){
 const texture=gl.createTexture();if(!texture)throw new Error('GPU texture allocation failed.');
 gl.bindTexture(gl.TEXTURE_2D,texture);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 gl.texImage2D(gl.TEXTURE_2D,0,internalFormat,width,height,0,format,type,data);
 const error=gl.getError();if(error!==gl.NO_ERROR){gl.deleteTexture(texture);throw new Error('GPU texture upload failed (WebGL error '+error+').');}
 return texture;
}

const uniformNames=['uView','uProjection','uGeometry','uColor','uTextureWidth','uViewport','uFootprint','uRawPoints'];
function uniformsFor(gl,program,names=uniformNames){return Object.fromEntries(names.map(name=>[name,gl.getUniformLocation(program,name)]));}
function projectionFor(width,height){
 return perspective(cameraFov(width/height),width/height);
}
function stableMapping(ids,count){
 if(ids==null)return null;
 if(!(ids instanceof Uint32Array)||ids.length!==count)throw new Error('Invalid stable selection IDs.');
 for(let i=1;i<count;i++)if(ids[i]<=ids[i-1])throw new Error('Stable IDs must be unique and sorted.');
 return ids.slice();
}
function idIndex(ids,id,count){
 if(!Number.isInteger(id)||id<0||id>0xffffffff)return -1;
 if(!ids)return id<count?id:-1;
 let lo=0,hi=ids.length;
 while(lo<hi){const mid=(lo+hi)>>>1;if(ids[mid]<id)lo=mid+1;else hi=mid;}
 return ids[lo]===id?lo:-1;
}
function validWindow(cssWidth,cssHeight){return Number.isFinite(cssWidth)&&Number.isFinite(cssHeight)&&cssWidth>0&&cssHeight>0;}
export class SplatRenderer {
 constructor(canvas){
  const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false,powerPreference:'low-power'});
  if(!gl)throw new Error('WebGL2 is unavailable. Enable browser hardware acceleration or try a compatible browser.');
  this.canvas=canvas;this.gl=gl;this.program=link(gl);this.vao=gl.createVertexArray();this.textures=[];
  this.uniforms=uniformsFor(gl,this.program);
  this.maxTextureSize=gl.getParameter(gl.MAX_TEXTURE_SIZE);this.scene=null;this.active=new Uint32Array();this.lastForward=null;this.density=.39;this.bytes=0;this.attributeBytes=0;this.indexBytes=0;
  this.indexBuffer=gl.createBuffer();this.orderWorkspace=null;
  this.ids=null;this.selection=null;this.selectionDirty=true;this.selectionCount=0;this.pickResources=null;this.selectionResources=null;
  if(!this.vao||!this.indexBuffer)throw new Error('GPU buffer allocation failed.');
  gl.bindVertexArray(this.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.indexBuffer);gl.enableVertexAttribArray(0);gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,0,0);gl.vertexAttribDivisor(0,1);
  gl.bindVertexArray(null);
  gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.disable(gl.DEPTH_TEST);gl.clearColor(0,0,0,0);
 }
 setScene(scene,density=.39,ids=null){
  const gl=this.gl,packed=packSceneTextures(scene,this.maxTextureSize),mapping=stableMapping(ids,scene.count),textures=[];
  // Keep the old scene intact if an allocation fails while importing.
  try{
   gl.activeTexture(gl.TEXTURE0);textures.push(uploadTexture(gl,gl.RGBA32F,gl.RGBA,gl.FLOAT,packed.width,packed.rows,packed.geometry));
   gl.activeTexture(gl.TEXTURE1);textures.push(uploadTexture(gl,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,packed.width,packed.colorRows,packed.rgba));
  }catch(error){for(const t of textures)gl.deleteTexture(t);throw error;}
  for(const t of this.textures)gl.deleteTexture(t);this.textures=textures;
  this.scene=scene;this.textureWidth=packed.width;this.attributeBytes=packed.bytes;
  this.ids=mapping;this.selection=null;this.selectionDirty=true;this.selectionCount=0;
  this.setDensity(density);
 }
 setDensity(density){
  this.density=clamp(density,.05,1);
  this.active=densityIndices(this.scene?.count||0,this.density);this.lastForward=null;this.selectionDirty=true;
 }
 setSelection(stableIds){
  if(!this.scene)return;
  if(stableIds==null||typeof stableIds[Symbol.iterator]!=='function')throw new Error('Selection must be iterable.');
  const mask=new Uint8Array(this.scene.count);let count=0;
  for(const id of stableIds){const i=idIndex(this.ids,id,this.scene.count);if(i>=0&&!mask[i]){mask[i]=1;count++;}}
  this.selection=count?mask:null;this.selectionCount=count;this.selectionDirty=true;
 }
 _ensureOrder(forward){
  const gl=this.gl;
  if(!this.lastForward||forward.some((v,i)=>Math.abs(v-this.lastForward[i])>.0008)){
   if(this.orderWorkspace?.count!==this.active.length)this.orderWorkspace=new DepthOrderWorkspace(this.active.length);
   const order=this.orderWorkspace.sort(this.scene.positions,this.active,forward);
   gl.bindBuffer(gl.ARRAY_BUFFER,this.indexBuffer);gl.bufferData(gl.ARRAY_BUFFER,order,gl.DYNAMIC_DRAW);
   this.indexBytes=order.byteLength;this.lastForward=[...forward];
  }
 }
 _bindProgram(program,uniforms,pose,width,height,footprint,rawPoints){
  const gl=this.gl;
  gl.useProgram(program);gl.uniformMatrix4fv(uniforms.uView,false,pose.view);gl.uniformMatrix4fv(uniforms.uProjection,false,projectionFor(width,height));
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.textures[0]);gl.uniform1i(uniforms.uGeometry,0);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.textures[1]);gl.uniform1i(uniforms.uColor,1);
  gl.uniform1i(uniforms.uTextureWidth,this.textureWidth);gl.uniform2f(uniforms.uViewport,width,height);gl.uniform1f(uniforms.uFootprint,footprint);gl.uniform1i(uniforms.uRawPoints,rawPoints?1:0);
 }
 _initPick(){
  if(this.pickResources)return this.pickResources;
  const gl=this.gl;let program,texture,framebuffer;
  try{
   program=link(gl,PICK_VERTEX,PICK_FRAGMENT);
   framebuffer=gl.createFramebuffer();if(!framebuffer)throw new Error('GPU picking framebuffer allocation failed.');
   gl.activeTexture(gl.TEXTURE0);
   texture=uploadTexture(gl,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,1,1,null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('GPU picking framebuffer incomplete.');
   this.pickResources={program,texture,framebuffer,uniforms:uniformsFor(gl,program,[...uniformNames,'uPickOffset'])};
   return this.pickResources;
  }catch(error){if(framebuffer)gl.deleteFramebuffer(framebuffer);if(texture)gl.deleteTexture(texture);if(program)gl.deleteProgram(program);throw error;}
  finally{gl.bindFramebuffer(gl.FRAMEBUFFER,null);}
 }
 // Click coordinates are CSS pixels relative to the canvas (top-left).
 // Recenter only the clip-space rectangle onto a 1×1 framebuffer. This
 // preserves the original projection, sample location and Gaussian footprint.
 // The last submitted visible fragment wins, matching the renderer's actual
 // back-to-front bucket ordering (including ties); no picking-only depth sort.
 pick(camera,{x,y,scale=.85,footprint=1.16,rawPoints=false,dpr=1,cssWidth=this.canvas.clientWidth,cssHeight=this.canvas.clientHeight}={}){
  if(!this.scene||!validWindow(cssWidth,cssHeight)||!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=cssWidth||y>=cssHeight)return null;
  const gl=this.gl,{width,height}=viewportSize(cssWidth,cssHeight,dpr,scale),pose=cameraPose(camera);
  const px=Math.min(width-1,Math.floor(x*width/cssWidth)),py=height-1-Math.min(height-1,Math.floor(y*height/cssHeight));
  const resources=this._initPick(),pixel=new Uint8Array(4),blend=gl.isEnabled(gl.BLEND),dither=gl.isEnabled(gl.DITHER);
  try{
   this._ensureOrder(pose.forward);
   gl.bindFramebuffer(gl.FRAMEBUFFER,resources.framebuffer);gl.viewport(0,0,1,1);
   gl.disable(gl.BLEND);gl.disable(gl.DITHER);gl.clear(gl.COLOR_BUFFER_BIT);
   this._bindProgram(resources.program,resources.uniforms,pose,width,height,footprint,rawPoints);
   gl.uniform2f(resources.uniforms.uPickOffset,width-2*px-1,height-2*py-1);
   gl.bindVertexArray(this.vao);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.active.length);
   gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
   if(gl.isContextLost?.()||gl.getError()!==gl.NO_ERROR)throw new Error('GPU picking readback failed.');
   const index=pixel[0]+pixel[1]*256+pixel[2]*65536-1;
   return pixel[3]===255&&index>=0&&index<this.scene.count?(this.ids?this.ids[index]:index):null;
  }finally{
   gl.bindVertexArray(null);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,this.canvas.width,this.canvas.height);
   if(blend)gl.enable(gl.BLEND);else gl.disable(gl.BLEND);
   if(dither)gl.enable(gl.DITHER);else gl.disable(gl.DITHER);
  }
 }
 // Marquee selection is explicitly center-based and through-depth. It uses
 // submitted density indices to avoid invisible detail unexpectedly selected.
 pickRectangle(camera,{x0,y0,x1,y1,scale=.85,rawPoints=false,dpr=1,cssWidth=this.canvas.clientWidth,cssHeight=this.canvas.clientHeight}={}){
  if(!this.scene||!validWindow(cssWidth,cssHeight)||![x0,y0,x1,y1].every(Number.isFinite))return new Uint32Array();
  const left=Math.max(0,Math.min(x0,x1)),right=Math.min(cssWidth,Math.max(x0,x1)),top=Math.max(0,Math.min(y0,y1)),bottom=Math.min(cssHeight,Math.max(y0,y1));
  if(left>right||top>bottom)return new Uint32Array();
  const {width,height}=viewportSize(cssWidth,cssHeight,dpr,scale),pose=cameraPose(camera),projection=projectionFor(width,height);
  const view=pose.view,positions=this.scene.positions,colors=this.scene.colors,selected=new Uint32Array(this.active.length);
  let count=0;
  // Allocation-free projection per point; only the bounded output buffer.
  for(const i of this.active){
   if(!rawPoints&&colors[i*4+3]<3)continue;
   const at=i*3,px=positions[at],py=positions[at+1],pz=positions[at+2],d=-(view[2]*px+view[6]*py+view[10]*pz+view[14]);
   if(d<=.04||d>=160)continue;
   const vx=view[0]*px+view[4]*py+view[8]*pz+view[12],vy=view[1]*px+view[5]*py+view[9]*pz+view[13];
   const x=(.5+.5*vx*projection[0]/d)*cssWidth,y=(.5-.5*vy*projection[5]/d)*cssHeight;
   if(x>=left&&x<=right&&y>=top&&y<=bottom)selected[count++]=this.ids?this.ids[i]:i;
  }
  return selected.slice(0,count);
 }
 _initSelection(){
  if(this.selectionResources)return this.selectionResources;
  const gl=this.gl;let program,vao,buffer;
  try{
   program=link(gl,VERTEX,SELECTION_FRAGMENT);vao=gl.createVertexArray();buffer=gl.createBuffer();
   if(!vao||!buffer)throw new Error('GPU selection allocation failed.');
   gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.enableVertexAttribArray(0);gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,0,0);gl.vertexAttribDivisor(0,1);
   this.selectionResources={program,vao,buffer,uniforms:uniformsFor(gl,program),count:0};
   return this.selectionResources;
  }catch(error){if(vao)gl.deleteVertexArray(vao);if(buffer)gl.deleteBuffer(buffer);if(program)gl.deleteProgram(program);throw error;}
  finally{gl.bindVertexArray(null);}
 }
 _drawSelection(pose,width,height,footprint,rawPoints){
  if(!this.selection)return;
  const gl=this.gl,r=this._initSelection();
  if(this.selectionDirty){
   const selected=this.active.filter(i=>this.selection[i]);
   gl.bindBuffer(gl.ARRAY_BUFFER,r.buffer);gl.bufferData(gl.ARRAY_BUFFER,selected,gl.DYNAMIC_DRAW);r.count=selected.length;this.selectionDirty=false;
  }
  if(!r.count)return;
  this._bindProgram(r.program,r.uniforms,pose,width,height,footprint,rawPoints);
  gl.bindVertexArray(r.vao);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,r.count);gl.bindVertexArray(null);
 }
 draw(camera,{scale=.85,footprint=1.16,rawPoints=false,dpr=1,cssWidth=this.canvas.clientWidth,cssHeight=this.canvas.clientHeight,showSelection=false}={}){
  if(!this.scene)return null;
  const gl=this.gl,{width,height}=viewportSize(cssWidth,cssHeight,dpr,scale);
  if(this.canvas.width!==width||this.canvas.height!==height){this.canvas.width=width;this.canvas.height=height;}
  gl.viewport(0,0,width,height);gl.clear(gl.COLOR_BUFFER_BIT);
  const pose=cameraPose(camera);
  this._ensureOrder(pose.forward);
  this._bindProgram(this.program,this.uniforms,pose,width,height,footprint,rawPoints);
  gl.bindVertexArray(this.vao);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.active.length);gl.bindVertexArray(null);
  if(showSelection===true)this._drawSelection(pose,width,height,footprint,rawPoints);
  // The regression storage measure counts only scene attributes and submitted
  // indices. Editor-only buffers never contribute to the capture protocol.
  this.bytes=this.attributeBytes+this.indexBytes;
  return {width,height,drawn:this.active.length,total:this.scene.count,estimateBytes:this.bytes};
 }
 dispose(){
  this.orderWorkspace=null;
  const gl=this.gl;for(const t of this.textures)gl.deleteTexture(t);gl.deleteBuffer(this.indexBuffer);gl.deleteVertexArray(this.vao);gl.deleteProgram(this.program);
  if(this.pickResources){const r=this.pickResources;gl.deleteFramebuffer(r.framebuffer);gl.deleteTexture(r.texture);gl.deleteProgram(r.program);this.pickResources=null;}
  if(this.selectionResources){const r=this.selectionResources;gl.deleteBuffer(r.buffer);gl.deleteVertexArray(r.vao);gl.deleteProgram(r.program);this.selectionResources=null;}
 }
}

// Rebuild GPU resources from the existing CPU document. The caller alone
// publishes this renderer after every upload/selection operation succeeds.
export function restoreDocumentRenderer(canvas,editor,density,Renderer=SplatRenderer){
 const snapshot=editor.snapshot(),renderer=new Renderer(canvas);
 try{
  renderer.setScene(snapshot.scene,density,snapshot.ids);
  renderer.setSelection(editor.selection());
  return {renderer,scene:snapshot.scene};
 }catch(error){
  try{renderer.dispose();}catch{}
  throw error;
 }
}
