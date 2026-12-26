#!/usr/bin/env node
import {open,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {SUITE_BUDGETS,createSuite,compareSuites,suiteReportHtml,MIN_RUNS,MAX_RUNS} from '../web/regression-suite.mjs';
const USAGE='Usage:\n  node cli/suite.mjs pack run1.json run2.json run3.json [more.json ...] [--json suite.json]\n  node cli/suite.mjs compare baseline.suite.json candidate.suite.json [--budgets budgets.json] [--json report.json] [--html report.html]\nPack 3–9 independent captures. Compare equal-sized suites. Exit 0 success, 1 failed required budget, 2 invalid input or I/O error. Outputs must be new paths.';
const CAPTURE_LIMIT=2*1024*1024,SUITE_LIMIT=8*1024*1024,BUDGET_LIMIT=16*1024;
async function boundedJson(path,limit){
 const fd=await open(path,'r');
 try{
  const st=await fd.stat();if(!st.isFile())throw new Error(path+': expected regular file');
  if(st.size>limit)throw new Error(path+': JSON file exceeds '+limit+' bytes');
  const buffer=Buffer.alloc(limit+1);let total=0;
  while(total<buffer.length){const {bytesRead}=await fd.read(buffer,total,buffer.length-total,total);if(!bytesRead)break;total+=bytesRead;}
  if(total>limit)throw new Error(path+': JSON file exceeds '+limit+' bytes');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,total)));
 }finally{await fd.close();}
}
function parse(args,allowed){
 const files=[],options=Object.create(null);
 for(let i=0;i<args.length;i++){
  const arg=args[i];
  if(arg.startsWith('--')){
   const value=args[++i];
   if(!allowed.includes(arg)||!value||value.startsWith('--')||Object.hasOwn(options,arg))throw new Error('Invalid or duplicate option: '+arg);
   options[arg]=value;
  }else files.push(arg);
 }
 return {files,options};
}
// Only new files; avoids overwriting inputs or pre-existing symlink/hardlink
// aliases and avoids leaving a partial multi-file report on reservation failure.
async function writeNewOutputs(outputs){
 const paths=outputs.map(o=>resolve(o.path));
 if(new Set(paths).size!==paths.length)throw new Error('Output paths must be distinct.');
 const created=[];
 try{
  for(const o of outputs){const fd=await open(o.path,'wx');created.push({path:o.path,fd});}
  for(let i=0;i<created.length;i++)await created[i].fd.writeFile(outputs[i].content,'utf-8');
 }catch(e){
  for(const c of created){await c.fd.close().catch(()=>{});await unlink(c.path).catch(()=>{});}
  throw e;
 }
 for(const c of created)await c.fd.close();
}
async function main(args){
 if(args.length===1&&['--help','-h'].includes(args[0])){console.log(USAGE);return 0;}
 const [command,...rest]=args;
 if(command==='pack'){
  const {files,options}=parse(rest,['--json']);
  if(files.length<MIN_RUNS||files.length>MAX_RUNS)throw new Error('Pack requires 3–9 independent capture files.');
  const suite=createSuite(await Promise.all(files.map(path=>boundedJson(path,CAPTURE_LIMIT))));
  const json=JSON.stringify(suite,null,2)+'\n';if(Buffer.byteLength(json)>SUITE_LIMIT)throw new Error('Packed suite exceeds 8 MiB.');
  if(options['--json'])await writeNewOutputs([{path:options['--json'],content:json}]);else process.stdout.write(json);
  return 0;
 }
 if(command==='compare'){
  const {files,options}=parse(rest,['--budgets','--json','--html']);
  if(files.length!==2)throw new Error('Compare requires two suite files.');
  const [b,c,overrides]=await Promise.all([boundedJson(files[0],SUITE_LIMIT),boundedJson(files[1],SUITE_LIMIT),options['--budgets']?boundedJson(options['--budgets'],BUDGET_LIMIT):SUITE_BUDGETS]);
  if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Budgets must be an object.');
  const report=compareSuites(b,c,{...SUITE_BUDGETS,...overrides});
  const json=JSON.stringify(report,null,2)+'\n',outputs=[];
  if(options['--json'])outputs.push({path:options['--json'],content:json});
  if(options['--html'])outputs.push({path:options['--html'],content:suiteReportHtml(report)});
  await writeNewOutputs(outputs);
  if(!options['--json'])process.stdout.write(json);
  console.error(report.passed?'PASS: required budgets met':'FAIL: required budget missed or unavailable; review stability and quality');
  return report.passed?0:1;
 }
 throw new Error(USAGE);
}
try{process.exitCode=await main(process.argv.slice(2));}
catch(e){console.error('Splatfield suite error: '+e.message);process.exitCode=2;}
