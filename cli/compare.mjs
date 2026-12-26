#!/usr/bin/env node
import {boundedJson,writeNewOutputs} from './io.mjs';
import {compareCaptures,reportHtml,DEFAULT_BUDGETS} from '../web/regression-compare.mjs';

const USAGE='Usage: node cli/compare.mjs baseline.json candidate.json [--budgets budgets.json] [--json report.json] [--html report.html]\nExit codes: 0 pass, 1 required budget failed/unavailable, 2 invalid input or I/O error. Outputs must be new paths.';
const CAPTURE_LIMIT=2*1024*1024;
const BUDGET_LIMIT=16*1024;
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
  const [b,c,overrides]=await Promise.all([boundedJson(baseline,CAPTURE_LIMIT),boundedJson(candidate,CAPTURE_LIMIT),options['--budgets']?boundedJson(options['--budgets'],BUDGET_LIMIT):DEFAULT_BUDGETS]);
  // Explicit custom overrides inherit omitted defaults. Unknown properties are rejected by compareCaptures.
  if(overrides===null||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Budgets must be an object');
  const report=compareCaptures(b,c,{...DEFAULT_BUDGETS,...overrides});
  const json=JSON.stringify(report,null,2)+'\n';
  const outputs=[];
  if(options['--json'])outputs.push({path:options['--json'],content:json});
  if(options['--html'])outputs.push({path:options['--html'],content:reportHtml(report)});
  await writeNewOutputs(outputs);
  if(!options['--json'])process.stdout.write(json);
  console.error(report.passed?'PASS: required budgets met':'FAIL: required budget missed or unavailable');
  return report.passed?0:1;
}
try{process.exitCode=await main(process.argv.slice(2));}
catch(error){console.error('Splatfield comparison error: '+error.message);process.exitCode=2;}
