import test from 'node:test';import assert from 'node:assert/strict';
import {SplatRenderer,shaderSources,packSceneTextures} from '../web/renderer.mjs';import {defaultCamera,orbit,gaussianCovariance} from '../web/math.mjs';
function mockContext(){
 const calls={indexUploads:0,draws:[],shader:[],textures:[],deletedTextures:[],error:0};let n=1;const gl={NO_ERROR:0};
 for(const k of ['VERTEX_SHADER','FRAGMENT_SHADER','COMPILE_STATUS','LINK_STATUS','MAX_TEXTURE_SIZE','BLEND','SRC_ALPHA','ONE_MINUS_SRC_ALPHA','ONE','DEPTH_TEST','ARRAY_BUFFER','STATIC_DRAW','DYNAMIC_DRAW','FLOAT','UNSIGNED_BYTE','COLOR_BUFFER_BIT','UNSIGNED_INT','TRIANGLE_STRIP','TEXTURE_2D','TEXTURE0','TEXTURE1','NEAREST','TEXTURE_MIN_FILTER','TEXTURE_MAG_FILTER','TEXTURE_WRAP_S','TEXTURE_WRAP_T','CLAMP_TO_EDGE','RGBA32F','RGBA','RGBA8'])gl[k]=n++;
 for(const name of ['createShader','createProgram','createVertexArray','createBuffer','createTexture'])gl[name]=()=>({id:n++});
 for(const name of ['compileShader','deleteShader','attachShader','linkProgram','enable','blendFuncSeparate','disable','clearColor','deleteBuffer','bindVertexArray','enableVertexAttribArray','vertexAttribIPointer','vertexAttribDivisor','viewport','clear','useProgram','uniformMatrix4fv','uniform1f','uniform1i','uniform2f','deleteVertexArray','deleteProgram','bindTexture','texParameteri','activeTexture'])gl[name]=()=>{};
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
