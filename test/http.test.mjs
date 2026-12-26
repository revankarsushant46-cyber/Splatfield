import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';
test('static loopback server returns app assets and rejects uploads',async()=>{
 const server=spawn(process.execPath,['serve.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,PORT:'0'},stdio:['ignore','pipe','pipe']});
 try{const deadline=setTimeout(()=>server.kill(),5000);const result=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw new Error('server failed');})]);clearTimeout(deadline);const url=String(result[0]).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];assert(url);
 for(const file of ['/','/app.css','/app.mjs','/scene.mjs','/math.mjs','/renderer.mjs','/ply.mjs','/atrium-reference.png']){const res=await fetch(url+file);assert.equal(res.status,200,file);if(file==='/'){const html=await res.text();assert.match(html,/connect-src 'none'/);assert.match(html,/id="scene-canvas"/);}}
 assert.equal((await fetch(url+'/',{method:'POST',body:'no upload'})).status,405);assert.equal((await fetch(url+'/package.json')).status,404);
 }finally{server.kill();await once(server,'exit').catch(()=>{});}
});
