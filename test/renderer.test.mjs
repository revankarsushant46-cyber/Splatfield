import test from 'node:test';import assert from 'node:assert/strict';
import {SplatRenderer,shaderSources,editorShaderSources,packSceneTextures,restoreDocumentRenderer} from '../web/renderer.mjs';import {defaultCamera,orbit,gaussianCovariance} from '../web/math.mjs';
function mockContext(){
 const calls={indexUploads:0,draws:[],shader:[],textures:[],deletedTextures:[],error:0,uniform2:[],framebuffers:[],viewports:[],readPixel:[0,0,0,0],enabled:new Set()};let n=1;const gl={NO_ERROR:0};
 for(const k of ['VERTEX_SHADER','FRAGMENT_SHADER','COMPILE_STATUS','LINK_STATUS','MAX_TEXTURE_SIZE','BLEND','SRC_ALPHA','ONE_MINUS_SRC_ALPHA','ONE','DEPTH_TEST','ARRAY_BUFFER','STATIC_DRAW','DYNAMIC_DRAW','FLOAT','UNSIGNED_BYTE','COLOR_BUFFER_BIT','UNSIGNED_INT','TRIANGLE_STRIP','TEXTURE_2D','TEXTURE0','TEXTURE1','NEAREST','TEXTURE_MIN_FILTER','TEXTURE_MAG_FILTER','TEXTURE_WRAP_S','TEXTURE_WRAP_T','CLAMP_TO_EDGE','RGBA32F','RGBA','RGBA8','FRAMEBUFFER','COLOR_ATTACHMENT0','FRAMEBUFFER_COMPLETE','DITHER'])gl[k]=n++;
 for(const name of ['createShader','createProgram','createVertexArray','createBuffer','createTexture','createFramebuffer'])gl[name]=()=>({id:n++});
 for(const name of ['compileShader','deleteShader','attachShader','linkProgram','enable','blendFuncSeparate','disable','clearColor','deleteBuffer','bindVertexArray','enableVertexAttribArray','vertexAttribIPointer','vertexAttribDivisor','viewport','clear','useProgram','uniformMatrix4fv','uniform1f','uniform1i','uniform2f','deleteVertexArray','deleteProgram','bindTexture','texParameteri','activeTexture'])gl[name]=()=>{};
 gl.enable=k=>calls.enabled.add(k);gl.disable=k=>calls.enabled.delete(k);gl.isEnabled=k=>calls.enabled.has(k);
 gl.viewport=(...args)=>calls.viewports.push(args);gl.uniform2f=(...args)=>calls.uniform2.push(args);
 gl.bindFramebuffer=(target,fb)=>calls.framebuffers.push(fb);gl.framebufferTexture2D=()=>{};
 gl.checkFramebufferStatus=()=>gl.FRAMEBUFFER_COMPLETE;gl.deleteFramebuffer=()=>{};
 gl.readPixels=(_x,_y,_w,_h,_format,_type,pixel)=>pixel.set(calls.readPixel);
 gl.shaderSource=(_,s)=>calls.shader.push(s);gl.getShaderParameter=()=>true;gl.getProgramParameter=()=>true;gl.getUniformLocation=(_,k)=>k;gl.getParameter=()=>2048;gl.bindBuffer=()=>{};gl.bufferData=(target,data)=>{if(target===gl.ARRAY_BUFFER&&ArrayBuffer.isView(data))calls.indexUploads++;};gl.drawArraysInstanced=(...args)=>calls.draws.push(args);gl.texImage2D=(...args)=>calls.textures.push(args);gl.getError=()=>calls.error;gl.deleteTexture=t=>calls.deletedTextures.push(t);
 return {gl,calls};
}
const sample=()=>({count:4,positions:new Float32Array([0,0,0,1,1,1,2,2,2,3,3,3]),colors:new Uint8Array(16).fill(200),radii:new Float32Array(4).fill(.1)});
test('packed geometry preserves symmetric covariance and normalized colour with row padding',()=>{
 const scene=sample();scene.covariance=new Float32Array(24);for(let i=0;i<4;i++)scene.covariance.set(gaussianCovariance([i+1,2,3],[1,0,0,0]),i*6);
 const p=packSceneTextures(scene,8);assert.equal(p.width,4);assert.equal(p.rows,3);assert.equal(p.colorRows,1);assert.equal(p.bytes,208);
 assert.deepEqual([...p.geometry.slice(16,22)],[4,0,0,4,0,9]);assert.deepEqual([...p.rgba.slice(0,4)],[200,200,200,200]);
 const q=packSceneTextures(sample(),8);assert(Math.abs(q.geometry[4]-(.1*.1/9))<1e-7);assert.equal(q.geometry[4],q.geometry[7]);assert.equal(q.geometry[4],q.geometry[9]);
 assert.throws(()=>packSceneTextures(scene,2),/capacity/);
});
test('renderer submits four-vertex instances and caches sorted indices and static textures (mock GL)',()=>{
 const {gl,calls}=mockContext(),canvas={getContext:()=>gl,clientWidth:1000,clientHeight:700,width:1,height:1};const r=new SplatRenderer(canvas),s=sample();
 r.setScene(s,.5);const camera=defaultCamera(),first=r.draw(camera);assert.equal(first.drawn,2);assert.equal(first.estimateBytes,216);assert.deepEqual(calls.draws[0],[gl.TRIANGLE_STRIP,0,4,2]);assert.equal(calls.indexUploads,1);assert.equal(calls.textures.length,2);
 r.draw(camera);assert.equal(calls.indexUploads,1);r.draw(orbit(camera,20,1));assert.equal(calls.indexUploads,2);r.setDensity(1);r.draw(camera);assert.equal(calls.indexUploads,3);assert.equal(calls.draws.at(-1)[3],4);assert.equal(calls.textures.length,2);r.dispose();
 assert.match(shaderSources.fragment,/exp\(-4\.5\*r2\)/);assert.match(shaderSources.vertex,/dot\(jx,C\*jx\)/);
});
test('failed texture allocation preserves the previous displayed scene',()=>{
 const {gl,calls}=mockContext(),r=new SplatRenderer({getContext:()=>gl,clientWidth:1000,clientHeight:700,width:1,height:1});
 const scene=sample();r.setScene(scene,.5);const previous=[...r.textures];calls.error=1285;
 assert.throws(()=>r.setScene(sample(),.5),/GPU texture upload failed/);
 assert.equal(r.scene,scene);assert.deepEqual(r.textures,previous);assert(previous.every(t=>!calls.deletedTextures.includes(t)));
});
test('missing WebGL2 reports explicit fallback instead of fabricated renderer',()=>{assert.throws(()=>new SplatRenderer({getContext:()=>null}),/WebGL2 is unavailable/);});

test('editor picking preserves stable IDs and maps a CSS cursor to the original render pixel',()=>{
 const {gl,calls}=mockContext(),canvas={getContext:()=>gl,clientWidth:100,clientHeight:80,width:200,height:160},r=new SplatRenderer(canvas);
 gl.enable(gl.DITHER);
 const scene=sample(),stable=new Uint32Array([7,17,257,1001]);
 r.setScene(scene,1,stable);stable[2]=999; // renderer owns independent stable map
 calls.readPixel=[3,0,0,255];const camera=defaultCamera();
 assert.equal(r.pick(camera,{x:50,y:40,scale:1}),257);
 assert.deepEqual(calls.uniform2.find(([k])=>k==='uPickOffset'),['uPickOffset',-1,1]);
 assert.deepEqual(calls.viewports.slice(-2),[[0,0,1,1],[0,0,200,160]]);
 assert.equal(calls.framebuffers.at(-1),null);
 assert(gl.isEnabled(gl.BLEND)&&gl.isEnabled(gl.DITHER));
 assert.equal(canvas.width,200);assert.equal(canvas.height,160);
 calls.readPixel=[0,0,0,0];assert.equal(r.pick(camera,{x:50,y:40}),null);
 const previousDraws=calls.draws.length;assert.equal(r.pick(camera,{x:100,y:40}),null);assert.equal(calls.draws.length,previousDraws);
 assert.throws(()=>r.setScene(sample(),1,new Uint32Array([7,4,8,9])),/unique and sorted/);
 assert.equal(r.scene,scene);assert.deepEqual([...r.ids],[7,17,257,1001]);
 r.dispose();
});
test('selection overlay is opt-in, density-respecting, and never enters benchmark draws',()=>{
 const {gl,calls}=mockContext(),r=new SplatRenderer({getContext:()=>gl,clientWidth:200,clientHeight:100,width:1,height:1});
 r.setScene(sample(),.5,new Uint32Array([10,20,30,40]));r.setSelection([10,20,40,40,999]);
 assert.equal(r.selectionCount,3);
 const base=r.draw(defaultCamera());assert.equal(calls.draws.length,1);assert.equal(base.drawn,2);
 const augmented=r.draw(defaultCamera(),{showSelection:true});assert.equal(calls.draws.length,3);assert.equal(calls.draws.at(-1)[3],2);
 assert.deepEqual(augmented,base,'editor buffers excluded from scene statistics');
 const uploads=calls.indexUploads;r.draw(defaultCamera(),{showSelection:true});assert.equal(calls.indexUploads,uploads,'overlay index upload cached');
 r.setDensity(1);r.draw(defaultCamera(),{showSelection:true});assert.equal(calls.draws.at(-1)[3],3);
 const n=calls.draws.length;r.draw(defaultCamera());assert.equal(calls.draws.length,n+1,'capture stays overlay-free');
 r.setScene(sample(),1);assert.equal(r.selectionCount,0);
 const m=calls.draws.length;r.draw(defaultCamera(),{showSelection:true});assert.equal(calls.draws.length,m+1);
 r.dispose();
});
test('marquee selects projected submitted centers through depth, with alpha and bounds checks',()=>{
 const {gl}=mockContext(),r=new SplatRenderer({getContext:()=>gl,clientWidth:200,clientHeight:100,width:1,height:1});
 const scene=sample();scene.positions.set([-3,0,0,0,0,0,0,0,2,0,0,11]);scene.colors[11]=0;
 const cam={target:[0,0,0],theta:0,elevation:0,distance:10};
 r.setScene(scene,1,new Uint32Array([4,8,16,32]));
 const opt={x0:110,y0:55,x1:90,y1:45};
 assert.deepEqual([...r.pickRectangle(cam,opt)],[8]);
 assert.deepEqual([...r.pickRectangle(cam,{...opt,rawPoints:true})],[8,16]);
 r.setDensity(.5);assert.deepEqual([...r.pickRectangle(cam,{...opt,rawPoints:true})],[8]);
 assert.deepEqual([...r.pickRectangle(cam,{x0:-20,y0:-10,x1:-1,y1:-1})],[]);
 assert.match(editorShaderSources.pickVertex,/vId=aIndex\+1u/);
 assert.match(editorShaderSources.pickFragment,/exp\(-4\.5\*r2\)/);
 assert.match(editorShaderSources.selectionFragment,/smoothstep/);
 r.dispose();
});

test('renderer reuses sort buffers on orientation changes and rebuilds only for changed density count',()=>{
 const {gl,calls}=mockContext(),r=new SplatRenderer({getContext:()=>gl,clientWidth:1000,clientHeight:700,width:1,height:1});
 const camera=defaultCamera();r.setScene(sample(),1);r.draw(camera);
 const workspace=r.orderWorkspace;
 for(let i=1;i<=8;i++)r.draw(orbit(camera,i*20,1));
 assert.equal(r.orderWorkspace,workspace);assert.equal(calls.indexUploads,9);
 r.setScene(sample(),1);r.draw(camera);assert.equal(r.orderWorkspace,workspace);
 r.setDensity(.5);r.draw(camera);assert.notEqual(r.orderWorkspace,workspace);assert.equal(r.orderWorkspace.count,2);
 r.dispose();assert.equal(r.orderWorkspace,null);
});

test('context restoration builds an independent renderer from the CPU document and publishes only completed uploads',()=>{
 const scene=sample(),ids=Uint32Array.of(3,7,11,13),selection=Uint32Array.of(7,13),editor={snapshot:()=>({scene,ids}),selection:()=>selection};
 const calls=[];class FakeRenderer{constructor(canvas){calls.push(['constructor',canvas]);}setScene(...args){calls.push(['scene',...args]);}setSelection(ids){calls.push(['selection',ids]);}dispose(){calls.push(['dispose']);}}
 const canvas={},restored=restoreDocumentRenderer(canvas,editor,.75,FakeRenderer);
 assert(restored.renderer instanceof FakeRenderer);assert.equal(restored.scene,scene);assert.deepEqual(calls,[['constructor',canvas],['scene',scene,.75,ids],['selection',selection]]);
 class FailedRenderer extends FakeRenderer{setSelection(){throw new Error('test allocation failure');}}
 assert.throws(()=>restoreDocumentRenderer(canvas,editor,1,FailedRenderer),/test allocation failure/);assert.deepEqual(calls.at(-1),['dispose']);
});
