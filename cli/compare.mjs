#!/usr/bin/env node
import {open,writeFile,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {compareCaptures,reportHtml,DEFAULT_BUDGETS} from '../web/regression-compare.mjs';

const USAGE='Usage: node cli/compare.mjs baseline.json candidate.json [--budgets budgets.json] [--json report.json] [--html report.html]\nExit codes: 0 pass, 1 required budget failed/unavailable, 2 invalid input or I/O error.';
const CAPTURE_LIMIT=2*1024*1024;
const BUDGET_LIMIT=16*1024;
async function boundedJson(path,limit){
  const fd=await open(path,'r');
  try{
    const s=await fd.stat();
    if(!s.isFile()) throw new Error(path+': expected regular file');
    if(s.size>limit) throw new Error(path+': JSON file exceeds '+limit+' bytes');
    const buffer=Buffer.alloc(limit+1);
    let total=0;
    while(total<buffer.length){
      const {bytesRead}=await fd.read(buffer,total,buffer.length-total,total);
      if(!bytesRead) break;
      total+=bytesRead;
    }
    if(total>limit) throw new Error(path+': JSON file exceeds '+limit+' bytes');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,total)));
  }finally{await fd.close();}
}
async function canonical(path){try{return await realpath(path);}catch(e){if(e.code==='ENOENT')return resolve(path);throw e;}}
async function main(args){
  if(args.length===1&&(args[0]==='--help'||args[0]==='-h')){console.log(USAGE);return 0;}
  if(args.length<2||args[0].startsWith('--')||args[1].startsWith('--'))throw new Error(USAGE);
  const [baseline,candidate,...rest]=args;
  const options=Object.create(null);
  for(let i=0;i<rest.length;i+=2){
    const option=rest[i],value=rest[i+1];
    if(!['--budgets','--json','--html'].includes(option)||!value||value.startsWith('--')||Object.hasOwn(options,option))throw new Error('Invalid or duplicate option: '+option+'\n'+USAGE);
    options[option]=value;
  }
  const inputs=await Promise.all([baseline,candidate,...(options['--budgets']?[options['--budgets']]:[])].map(canonical));
  const outputs=await Promise.all(['--json','--html'].filter(key=>options[key]).map(key=>canonical(options[key])));
  if(new Set(outputs).size!==outputs.length||outputs.some(p=>inputs.includes(p)))throw new Error('Report output paths must be distinct and cannot overwrite an input');
  const [b,c,overrides]=await Promise.all([boundedJson(baseline,CAPTURE_LIMIT),boundedJson(candidate,CAPTURE_LIMIT),options['--budgets']?boundedJson(options['--budgets'],BUDGET_LIMIT):DEFAULT_BUDGETS]);
  // Explicit custom overrides inherit omitted defaults. Unknown properties are rejected by compareCaptures.
  if(overrides===null||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Budgets must be an object');
  const report=compareCaptures(b,c,{...DEFAULT_BUDGETS,...overrides});
  const json=JSON.stringify(report,null,2)+'\n';
  if(options['--json'])await writeFile(options['--json'],json,'utf-8');
  else process.stdout.write(json);
  if(options['--html'])await writeFile(options['--html'],reportHtml(report),'utf-8');
  console.error(report.passed?'PASS: required budgets met':'FAIL: required budget missed or unavailable');
  return report.passed?0:1;
}
try{process.exitCode=await main(process.argv.slice(2));}
catch(error){console.error('Splatfield comparison error: '+error.message);process.exitCode=2;}
