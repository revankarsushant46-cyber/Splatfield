#!/usr/bin/env node
import {boundedJson,writeNewOutputs} from './io.mjs';
import {compareEditQuality,editQualityReportHtml,DEFAULT_EDIT_BUDGETS} from '../web/edit-quality.mjs';
const USAGE='Usage: node cli/edit-quality.mjs original.json edited.json [--budgets budgets.json] [--json report.json] [--html report.html]\nExit codes: 0 pass, 1 image budget failed, 2 invalid/mismatched captures or I/O error. Outputs must be new paths.';
async function main(args){
 if(args.length===1&&(args[0]==='--help'||args[0]==='-h')){console.log(USAGE);return 0;}
 if(args.length<2||args[0].startsWith('--')||args[1].startsWith('--'))throw new Error(USAGE);
 const [original,edited,...rest]=args,options=Object.create(null);
 for(let i=0;i<rest.length;i+=2){
  const option=rest[i],value=rest[i+1];
  if(!['--budgets','--json','--html'].includes(option)||!value||value.startsWith('--')||Object.hasOwn(options,option))throw new Error('Invalid or duplicate option: '+option+'\n'+USAGE);
  options[option]=value;
 }
 const [a,b,overrides]=await Promise.all([boundedJson(original,2*1024*1024),boundedJson(edited,2*1024*1024),options['--budgets']?boundedJson(options['--budgets'],16*1024):DEFAULT_EDIT_BUDGETS]);
 if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw new Error('Budgets must be an object.');
 const report=compareEditQuality(a,b,{...DEFAULT_EDIT_BUDGETS,...overrides}),json=JSON.stringify(report,null,2)+'\n';
 const outputs=[];
 if(options['--json'])outputs.push({path:options['--json'],content:json});
 if(options['--html'])outputs.push({path:options['--html'],content:editQualityReportHtml(report)});
 await writeNewOutputs(outputs);
 if(!options['--json'])process.stdout.write(json);
 console.error(report.passed?'PASS: edit image budgets met':'FAIL: edit image budget missed');
 return report.passed?0:1;
}
try{process.exitCode=await main(process.argv.slice(2));}
catch(error){console.error('Splatfield edit quality error: '+error.message);process.exitCode=2;}
