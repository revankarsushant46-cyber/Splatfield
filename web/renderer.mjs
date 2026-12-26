import {perspective,cameraPose,depthOrder,densityIndices,clamp} from './math.mjs';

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
function compile(gl,type,source){
 const s=gl.createShader(type);if(!s)throw new Error('Could not allocate shader.');
 gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){const message=gl.getShaderInfoLog(s);gl.deleteShader(s);throw new Error('GPU shader compilation failed: '+(message||'unknown error'));}return s;
}
function link(gl){
 const vertex=compile(gl,gl.VERTEX_SHADER,VERTEX),fragment=compile(gl,gl.FRAGMENT_SHADER,FRAGMENT),p=gl.createProgram();
 gl.attachShader(p,vertex);gl.attachShader(p,fragment);gl.linkProgram(p);gl.deleteShader(vertex);gl.deleteShader(fragment);
 if(!gl.getProgramParameter(p,gl.LINK_STATUS)){const message=gl.getProgramInfoLog(p);gl.deleteProgram(p);throw new Error('GPU program linking failed: '+(message||'unknown error'));}return p;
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
export class SplatRenderer {
 constructor(canvas){
  const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false,powerPreference:'low-power'});
  if(!gl)throw new Error('WebGL2 is unavailable. Enable browser hardware acceleration or try a compatible browser.');
  this.canvas=canvas;this.gl=gl;this.program=link(gl);this.vao=gl.createVertexArray();this.textures=[];
  this.uniforms=Object.fromEntries(['uView','uProjection','uGeometry','uColor','uTextureWidth','uViewport','uFootprint','uRawPoints'].map(name=>[name,gl.getUniformLocation(this.program,name)]));
  this.maxTextureSize=gl.getParameter(gl.MAX_TEXTURE_SIZE);this.scene=null;this.active=new Uint32Array();this.lastForward=null;this.density=.39;this.bytes=0;this.attributeBytes=0;this.indexBytes=0;
  this.indexBuffer=gl.createBuffer();
  if(!this.vao||!this.indexBuffer)throw new Error('GPU buffer allocation failed.');
  gl.bindVertexArray(this.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.indexBuffer);gl.enableVertexAttribArray(0);gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,0,0);gl.vertexAttribDivisor(0,1);
  gl.bindVertexArray(null);
  gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.disable(gl.DEPTH_TEST);gl.clearColor(0,0,0,0);
 }
 setScene(scene,density=.39){
  const gl=this.gl,packed=packSceneTextures(scene,this.maxTextureSize),textures=[];
  // Keep the old scene intact if an allocation fails while importing.
  try{
   gl.activeTexture(gl.TEXTURE0);textures.push(uploadTexture(gl,gl.RGBA32F,gl.RGBA,gl.FLOAT,packed.width,packed.rows,packed.geometry));
   gl.activeTexture(gl.TEXTURE1);textures.push(uploadTexture(gl,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,packed.width,packed.colorRows,packed.rgba));
  }catch(error){for(const t of textures)gl.deleteTexture(t);throw error;}
  for(const t of this.textures)gl.deleteTexture(t);this.textures=textures;
  this.scene=scene;this.textureWidth=packed.width;this.attributeBytes=packed.bytes;
  this.setDensity(density);
 }
 setDensity(density){
  this.density=clamp(density,.05,1);
  this.active=densityIndices(this.scene?.count||0,this.density);this.lastForward=null;
 }
 draw(camera,{scale=.85,footprint=1.16,rawPoints=false,dpr=1,cssWidth=this.canvas.clientWidth,cssHeight=this.canvas.clientHeight}={}){
  if(!this.scene)return null;
  const gl=this.gl,{width,height}=viewportSize(cssWidth,cssHeight,dpr,scale);
  if(this.canvas.width!==width||this.canvas.height!==height){this.canvas.width=width;this.canvas.height=height;}
  gl.viewport(0,0,width,height);gl.clear(gl.COLOR_BUFFER_BIT);
  const pose=cameraPose(camera),forward=pose.forward;
  if(!this.lastForward||forward.some((v,i)=>Math.abs(v-this.lastForward[i])>.0008)){
   const order=depthOrder(this.scene.positions,this.active,forward);
   gl.bindBuffer(gl.ARRAY_BUFFER,this.indexBuffer);gl.bufferData(gl.ARRAY_BUFFER,order,gl.DYNAMIC_DRAW);
   this.indexBytes=order.byteLength;this.lastForward=[...forward];
  }
  gl.useProgram(this.program);gl.uniformMatrix4fv(this.uniforms.uView,false,pose.view);gl.uniformMatrix4fv(this.uniforms.uProjection,false,perspective(Math.min(1.7,2*Math.atan(Math.tan(Math.PI/8)*Math.max(1,1.46/(width/height)))),width/height));
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.textures[0]);gl.uniform1i(this.uniforms.uGeometry,0);
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.textures[1]);gl.uniform1i(this.uniforms.uColor,1);
  gl.uniform1i(this.uniforms.uTextureWidth,this.textureWidth);gl.uniform2f(this.uniforms.uViewport,width,height);gl.uniform1f(this.uniforms.uFootprint,footprint);gl.uniform1i(this.uniforms.uRawPoints,rawPoints?1:0);
  gl.bindVertexArray(this.vao);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.active.length);gl.bindVertexArray(null);
  this.bytes=this.attributeBytes+this.indexBytes;
  return {width,height,drawn:this.active.length,total:this.scene.count,estimateBytes:this.bytes};
 }
 dispose(){const gl=this.gl;for(const t of this.textures)gl.deleteTexture(t);gl.deleteBuffer(this.indexBuffer);gl.deleteVertexArray(this.vao);gl.deleteProgram(this.program);}
}
