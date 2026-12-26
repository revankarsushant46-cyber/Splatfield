// Synthetic comparator demo ONLY. These values are not hardware measurements.
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
const target=resolve(process.argv[2]||'regression-fixtures');
await mkdir(target,{recursive:true});
const protocol={path:'orbit-v1',frames:60,warmup:12,width:800,height:450,snapshotSize:32,snapshotIndices:[0,20,40],background:[213,202,187]};
function fixture(candidate){
 const snapshots=protocol.snapshotIndices.map(frame=>{
  const rgba=[];
  for(let y=0;y<32;y++)for(let x=0;x<32;x++){
   const d=(x-16-Math.cos(frame/60*2*Math.PI)*3)**2/90+(y-16)**2/44;
   const a=Math.exp(-d);
   const rgb=candidate?[30,64,125]:[35,82,170];
   for(let k=0;k<3;k++)rgba.push(Math.round(protocol.background[k]*(1-a)+rgb[k]*a));
   rgba.push(255);
  }
  return {frame,rgba};
 });
 return {schema:'splatfield.capture.v1',renderer:{id:'SYNTHETIC-EXAMPLE-NOT-MEASURED',version:'0.0.0-demo'},scene:{name:candidate?'Synthetic candidate (not measured)':'Synthetic baseline (not measured)',points:1000},protocol,settings:{density:candidate?.8:1,footprint:1,scale:1,rawPoints:false},measurements:{frameMs:Array.from({length:60},(_,i)=>(candidate?24:16)+(i%5)*.2),cpuMs:Array.from({length:60},(_,i)=>(candidate?4:3)+(i%4)*.1),gpuMs:null,storageBytes:candidate?96000:100000,submittedSplats:candidate?800:1000},snapshots,environment:{id:'SYNTHETIC-EXAMPLE-NOT-HARDWARE',timer:'synthetic example, not measured'},capturedAt:'2026-01-01T00:00:00.000Z'};
}
for(const [name,candidate] of [['baseline.synthetic.json',false],['candidate.synthetic.json',true]])
 await writeFile(join(target,name),JSON.stringify(fixture(candidate)),{flag:'wx'});
console.log('Synthetic examples only; generated in '+target);
