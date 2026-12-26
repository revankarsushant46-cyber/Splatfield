import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,link,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {boundedJson,writeNewOutputs} from '../cli/io.mjs';

test('bounded JSON validates byte limits, UTF-8 and descriptor type',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'splatfield-io-'));
 try{
  const f=join(dir,'data.json');await writeFile(f,'{}');
  assert.deepEqual(await boundedJson(f,2),{});
  await assert.rejects(boundedJson(f,1),/exceeds/);
  await assert.rejects(boundedJson(dir,100),/expected regular file|EISDIR/);
  await writeFile(f,Buffer.from([0xc0,0x80]));
  await assert.rejects(boundedJson(f,2),/utf-8|UTF-8/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('exclusive output reservation is safe for competing writers and duplicate aliases',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'splatfield-io-'));
 try{
  const f=join(dir,'report.json');
  const outcomes=await Promise.allSettled(['one','two'].map(content=>writeNewOutputs([{path:f,content}])));
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);
  const winner=outcomes[0].status==='fulfilled'?'one':'two';
  assert.equal(await readFile(f,'utf8'),winner);
  const alias=join(dir,'alias.json'),second=join(dir,'second.json');
  await link(f,alias);
  await assert.rejects(writeNewOutputs([{path:second,content:'partial'},{path:alias,content:'overwrite'}]),/already exists/);
  await assert.rejects(access(second),{code:'ENOENT'});
  assert.equal(await readFile(f,'utf8'),winner);
  await assert.rejects(writeNewOutputs([{path:second,content:'a'},{path:second,content:'b'}]),/distinct/);
  await assert.rejects(access(second),{code:'ENOENT'});
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('POSIX named pipe input exits rather than waiting for a writer',{skip:process.platform!=='linux'},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'splatfield-fifo-'));
 try{
  const fifo=join(dir,'pipe.json');
  const made=spawnSync('mkfifo',[fifo],{encoding:'utf8'});assert.equal(made.status,0,made.stderr);
  for(const args of [
   [fileURLToPath(new URL('../cli/compare.mjs',import.meta.url)),fifo,fifo],
   [fileURLToPath(new URL('../cli/suite.mjs',import.meta.url)),'compare',fifo,fifo],
   [fileURLToPath(new URL('../cli/suite.mjs',import.meta.url)),'pack',fifo,fifo,fifo]
  ]){
   const p=spawnSync(process.execPath,args,{encoding:'utf8',timeout:5000});
   assert.equal(p.error,undefined);
   assert.equal(p.status,2,p.stderr);assert.match(p.stderr,/expected regular file/);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
