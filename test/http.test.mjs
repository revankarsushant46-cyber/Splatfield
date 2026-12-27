import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {serverConfig,loadAssets,createStaticServer} from '../serve.mjs';

function request(url,options={},body){
 return new Promise((resolve,reject)=>{
  const req=http.request(url,options,res=>{
   const chunks=[];res.on('data',b=>chunks.push(b));
   res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
   res.on('error',reject);
  });
  req.on('error',reject);req.setTimeout(3000,()=>req.destroy(new Error('request stalled')));
  req.end(body);
 });
}
async function fixture(t){
 const server=createStaticServer(await loadAssets());
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{const closed=once(server,'close');server.close();server.closeAllConnections();await closed;});
 return 'http://127.0.0.1:'+server.address().port;
}
test('explicit binding and port configuration, safe defaults and eager asset availability',async()=>{
 assert.deepEqual(serverConfig({}),{host:'127.0.0.1',port:4174});
 assert.deepEqual(serverConfig({HOST:'0.0.0.0',PORT:'3000'}),{host:'0.0.0.0',port:3000});
 assert.deepEqual(serverConfig({HOST:'::1',PORT:'0'}),{host:'::1',port:0});
 for(const env of [{HOST:'example.com'},{HOST:''},{PORT:'1.5'},{PORT:' 42'},{PORT:'65536'},{PORT:'-1'},{PORT:''}])assert.throws(()=>serverConfig(env));
 await assert.rejects(loadAssets(new URL('./missing-static-assets/',import.meta.url)),{code:'ENOENT'});
});
test('real static HTTP routes, health, security headers, HEAD and safe request rejection',async t=>{
 const url=await fixture(t);
 const app=await request(url+'/');
 assert.equal(app.status,200);
 assert.match(app.body.toString(),/id="scene-canvas"/);
 assert.match(app.body.toString(),/connect-src 'none'/);
 assert.match(app.headers['content-security-policy'],/connect-src 'none'/);
 assert.match(app.headers['content-security-policy'],/frame-ancestors 'none'/);
 assert.equal(app.headers['x-content-type-options'],'nosniff');
 assert.equal(app.headers['x-frame-options'],'DENY');
 assert.equal(app.headers['referrer-policy'],'no-referrer');
 assert.equal(app.headers['cross-origin-resource-policy'],'same-origin');
 assert.match(app.headers['permissions-policy'],/camera=\(\)/);
 assert.equal(Number(app.headers['content-length']),app.body.length);
 for(const file of ['/index.html','/app.css','/app.mjs','/scene.mjs','/math.mjs','/renderer.mjs','/ply.mjs','/atrium-reference.png','/regression-ui.mjs','/regression-capture.mjs','/regression-compare.mjs','/regression-suite.mjs','/editor.mjs','/editor-export.mjs','/editor-ui.mjs','/edit-quality.mjs','/editor-project.mjs','/pane-layout.mjs','/space-grotesk.ttf','/space-grotesk-OFL.txt','/syne.ttf','/syne-OFL.txt']){
  const r=await request(url+file);assert.equal(r.status,200,file);assert.ok(r.body.length>0,file);
 }
 const font=await request(url+'/space-grotesk.ttf');assert.equal(font.headers['content-type'],'font/ttf');assert.match(app.headers['content-security-policy'],/font-src 'self'/);assert.match(app.body.toString(),/font-src 'self'/);
 assert.match((await request(url+'/space-grotesk-OFL.txt')).body.toString(),/SIL OPEN FONT LICENSE/);
 assert.equal((await request(url+'/syne.ttf')).headers['content-type'],'font/ttf');assert.match((await request(url+'/syne-OFL.txt')).body.toString(),/SIL OPEN FONT LICENSE/);
 const head=await request(url+'/',{method:'HEAD'});
 assert.equal(head.body.length,0);assert.equal(head.headers.etag,app.headers.etag);
 assert.equal(head.headers['content-length'],app.headers['content-length']);
 const health=await request(url+'/healthz');
 assert.equal(health.status,200);assert.deepEqual(JSON.parse(health.body),{status:'ok'});
 assert.equal(health.headers['cache-control'],'no-store');
 const healthHead=await request(url+'/healthz',{method:'HEAD'});assert.equal(healthHead.body.length,0);
 const post=await request(url+'/',{method:'POST'},'no upload');assert.equal(post.status,405);assert.equal(post.headers.allow,'GET, HEAD');
 const body=await request(url+'/',{method:'GET',headers:{'Content-Length':'3'}},'abc');assert.equal(body.status,400);
 const chunked=await request(url+'/',{method:'GET',headers:{'Transfer-Encoding':'chunked'}},'abc');assert.equal(chunked.status,400);
 for(const file of ['/package.json','/%2e%2e/package.json','/app%2emjs','//app.mjs','/hidden','.git/config'])assert.equal((await request(url+(file.startsWith('/')?'':'/')+file)).status,404);
 assert.equal((await request(url+'/app.mjs?build=1')).status,200);
});
test('compressed assets negotiate safely, have distinct content validators, and support revalidation',async t=>{
 const url=await fixture(t),path=url+'/app.mjs';
 const identity=await request(path,{headers:{'Accept-Encoding':'identity'}});
 const gzip=await request(path,{headers:{'Accept-Encoding':'gzip, deflate, br'}});
 assert.equal(gzip.status,200);assert.equal(gzip.headers['content-encoding'],'gzip');
 assert.deepEqual(gunzipSync(gzip.body),identity.body);assert.ok(gzip.body.length<identity.body.length);
 assert.equal(identity.headers.vary,'Accept-Encoding');assert.equal(gzip.headers.vary,'Accept-Encoding');
 assert.equal(gzip.headers['cache-control'],'public, no-cache');
 assert.notEqual(gzip.headers.etag,identity.headers.etag);
 assert.equal(gzip.headers.etag,'"'+createHash('sha256').update(gzip.body).digest('hex')+'"');
 assert.equal(Number(gzip.headers['content-length']),gzip.body.length);
 for(const v of [gzip.headers.etag,'W/'+gzip.headers.etag,'*','"invalid", '+gzip.headers.etag]){
  const r=await request(path,{headers:{'Accept-Encoding':'gzip','If-None-Match':v}});
  assert.equal(r.status,304);assert.equal(r.body.length,0);assert.equal(r.headers.etag,gzip.headers.etag);
 }
 assert.equal((await request(path,{headers:{'Accept-Encoding':'gzip','If-None-Match':identity.headers.etag}})).status,200);
 const denied=await request(path,{headers:{'Accept-Encoding':'gzip;q=0, identity;q=0'}});
 assert.equal(denied.status,406);
 for(const h of ['gzip;q=0','gzip;q=oops','gzip;q=0.1','gzip, gzip;q=0']){
  const r=await request(path,{headers:{'Accept-Encoding':h}});assert.equal(r.status,200);assert.equal(r.headers['content-encoding'],undefined,h);
 }
 assert.equal((await request(path,{headers:{'Accept-Encoding':'*;q=0, gzip;q=1'}})).headers['content-encoding'],'gzip');
 assert.equal((await request(url+'/atrium-reference.png',{headers:{'Accept-Encoding':'gzip, identity;q=0'}})).status,406);
 const head=await request(path,{method:'HEAD',headers:{'Accept-Encoding':'gzip'}});
 assert.equal(head.headers.etag,gzip.headers.etag);assert.equal(head.headers['content-length'],gzip.headers['content-length']);assert.equal(head.body.length,0);
 });
test('CLI entrypoint listens only on loopback by default and handles clean shutdown',async()=>{
 const proc=spawn(process.execPath,['serve.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,HOST:'127.0.0.1',PORT:'0'},stdio:['ignore','pipe','pipe']});
 const exited=once(proc,'exit');
 try{
  const deadline=setTimeout(()=>proc.kill('SIGKILL'),5000);
  const result=await Promise.race([once(proc.stdout,'data'),exited.then(()=>{throw new Error('server failed');})]);
  clearTimeout(deadline);
  const url=String(result[0]).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];assert(url);
  assert.equal((await request(url+'/healthz')).status,200);
  proc.kill('SIGTERM');
  const timeout=setTimeout(()=>proc.kill('SIGKILL'),7000);
  try{const [code,signal]=await exited;assert.equal(signal,null);assert.equal(code,0);}
  finally{clearTimeout(timeout);}
 }finally{if(proc.exitCode===null&&proc.signalCode===null){proc.kill('SIGKILL');await exited;}}
});
