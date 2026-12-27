// Local scene editor. Stable IDs are source row indices, never draw order.
// Source arrays, editable state and materialized renderer buffers are separate.
export const EDITOR_LIMITS=Object.freeze({points:250000,historyBytes:64*1024*1024,historyEntries:64,coordinate:1000000,radius:64});
const STRIDE={positions:3,colors:4,radii:1,covariance:6,status:1};
const VISIBLE=0,HIDDEN=1,DELETED=2;
const identity=[1,0,0,0,1,0,0,0,1];
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
function vec(value,name){
 if((!Array.isArray(value)&&!ArrayBuffer.isView(value))||value.length!==3||Array.from(value).some(n=>!Number.isFinite(n)))throw new Error(name+' must have three finite numbers.');
 return Array.from(value);
}
function rgba(value,name){const v=vec(value,name);if(v.some(n=>!Number.isInteger(n)||n<0||n>255))throw new Error(name+' must use integer values 0–255.');return v;}
function validPosition(p){return p.every(n=>Number.isFinite(n)&&Math.abs(n)<=EDITOR_LIMITS.coordinate);}
function maxEigen(c){
 const [a,b,cx,d,e,f]=c;
 const off=b*b+cx*cx+e*e;
 if(off===0)return Math.max(a,d,f);
 const q=(a+d+f)/3,p=Math.sqrt(((a-q)**2+(d-q)**2+(f-q)**2+2*off)/6);
 if(!(p>0))return q;
 const [u,v,w,x,y,z]=[(a-q)/p,b/p,cx/p,(d-q)/p,e/p,(f-q)/p];
 const determinant=u*(x*z-y*y)-v*(v*z-w*y)+w*(v*y-w*x);
 return q+2*p*Math.cos(Math.acos(clamp(determinant/2,-1,1))/3);
}
function validCovariance(values){
 // Scale all principal minors by the largest entry, tolerating small
 // binary32 PSD roundoff, not arbitrary indefinite covariance matrices.
 if(values.some(v=>!Number.isFinite(v)||Math.abs(v)>EDITOR_LIMITS.radius**2*1.0001))return false;
 const s=Math.max(...values.map(Math.abs));
 if(s===0)return true;
 const [a,b,c,d,e,f]=values.map(v=>v/s),eps=2e-6;
 return Math.min(a,d,f)>=-eps&&Math.min(a*d-b*b,a*f-c*c,d*f-e*e)>=-eps&&a*(d*f-e*e)-b*(b*f-c*e)+c*(b*e-c*d)>=-eps;
}
function matVec(a,p){return [a[0]*p[0]+a[1]*p[1]+a[2]*p[2],a[3]*p[0]+a[4]*p[1]+a[5]*p[2],a[6]*p[0]+a[7]*p[1]+a[8]*p[2]];}
function transformCovariance(c,a){
 const rows=[a.slice(0,3),a.slice(3,6),a.slice(6,9)];
 const m=v=>[c[0]*v[0]+c[1]*v[1]+c[2]*v[2],c[1]*v[0]+c[3]*v[1]+c[4]*v[2],c[2]*v[0]+c[4]*v[1]+c[5]*v[2]];
 const product=(i,j)=>{const v=m(rows[j]);return rows[i][0]*v[0]+rows[i][1]*v[1]+rows[i][2]*v[2];};
 return [product(0,0),product(0,1),product(0,2),product(1,1),product(1,2),product(2,2)];
}
// Extrinsic rotation in degrees: X first, then Y, then Z (Rz Ry Rx).
function rotation(degrees){
 const [x,y,z]=degrees.map(v=>(v%360)*Math.PI/180);
 const [cx,cy,cz]=[Math.cos(x),Math.cos(y),Math.cos(z)],[sx,sy,sz]=[Math.sin(x),Math.sin(y),Math.sin(z)];
 return [cz*cy,cz*sy*sx-sz*cx,cz*sy*cx+sz*sx,sz*cy,sz*sy*sx+cz*cx,sz*sy*cx-cz*sx,-sy,cy*sx,cy*cx];
}
function selectArray(set){return Uint32Array.from([...set].sort((a,b)=>a-b));}
function copyMeta(scene){
 const meta={};
 for(const key of ['source','format','seed','trained','hasHigherSH'])if(Object.hasOwn(scene,key))meta[key]=scene[key];
 if(scene.target)meta.target=vec(scene.target,'Scene target');
 return meta;
}
// The CPU document and the browser worker use this same exact, compact
// algorithm. Input IDs correspond to visible rows in stable source order.
export function querySpatialSelection({positions,ids,colors},query){
 if(!(ids instanceof Uint32Array)||ids.length<1||ids.length>EDITOR_LIMITS.points||!(positions instanceof Float32Array)||positions.length!==ids.length*3)throw new Error('Invalid spatial preview buffers.');
 for(let i=0;i<ids.length;i++){
  if(ids[i]>=EDITOR_LIMITS.points||i>0&&ids[i]<=ids[i-1])throw new Error('Spatial IDs must be ordered and unique.');
  for(let k=0;k<3;k++)if(!Number.isFinite(positions[i*3+k])||Math.abs(positions[i*3+k])>EDITOR_LIMITS.coordinate)throw new Error('Invalid spatial preview coordinates.');
 }
 if(query?.kind==='radius')return radiusCandidates(positions,ids,query.radius,query.minNeighbors);
 if(query?.kind==='voxel'){
  if(!(colors instanceof Uint8Array)||colors.length!==ids.length*4)throw new Error('Invalid spatial preview colors.');
  return voxelCandidates(positions,ids,colors,query.cellSize);
 }
 throw new Error('Unknown spatial preview operation.');
}
function voxelCandidates(positions,ids,colors,cellSize){
 if(!Number.isFinite(cellSize)||cellSize<.0001||cellSize>1000000)throw new Error('Voxel size must be between 0.0001 and 1000000 scene units.');
 const n=ids.length,order=Uint32Array.from({length:n},(_,i)=>i),keys=new Float64Array(n*3),candidates=new Uint32Array(n);
 for(let i=0;i<n;i++)for(let k=0;k<3;k++)keys[i*3+k]=Math.floor(positions[i*3+k]/cellSize);
 const compare=(a,b)=>keys[a*3]-keys[b*3]||keys[a*3+1]-keys[b*3+1]||keys[a*3+2]-keys[b*3+2];
 order.sort((a,b)=>compare(a,b)||colors[b*4+3]-colors[a*4+3]||ids[a]-ids[b]);
 let removed=0;
 for(let i=1;i<n;i++)if(compare(order[i-1],order[i])===0)candidates[removed++]=ids[order[i]];
 return candidates.subarray(0,removed).sort();
}
// Exact bounded Euclidean neighbor counts; see radius-outlier tests.
function radiusCandidates(positions,ids,radius,minNeighbors){
  if(!Number.isFinite(radius)||radius<0.0001||radius>1000000)throw new Error('Neighbor radius must be between 0.0001 and 1000000 scene units.');
  if(!Number.isInteger(minNeighbors)||minNeighbors<1||minNeighbors>1024)throw new Error('Minimum neighbors must be an integer from 1 to 1024.');
  const n=ids.length,p=positions;
  if(n<=minNeighbors)return new Uint32Array(ids);
  const order=Uint32Array.from({length:n},(_,i)=>i),bounds=new Float32Array(n*6);
  // Each median is stored at its array offset; its left/right ranges are
  // determined without node objects. Bounds are exact binary32 extrema.
  function build(lo,hi,axis){
   if(lo>=hi)return;
   order.subarray(lo,hi).sort((a,c)=>p[a*3+axis]-p[c*3+axis]||a-c);
   const m=(lo+hi)>>>1,next=(axis+1)%3,k=m*6,id=order[m]*3;
   build(lo,m,next);build(m+1,hi,next);
   const left=lo<m?((lo+m)>>>1)*6:-1,right=m+1<hi?((m+1+hi)>>>1)*6:-1;
   for(let a=0;a<3;a++){
    const v=p[id+a];bounds[k+a]=Math.min(v,left<0?v:bounds[left+a],right<0?v:bounds[right+a]);
    bounds[k+3+a]=Math.max(v,left<0?v:bounds[left+3+a],right<0?v:bounds[right+3+a]);
   }
  }
  build(0,n,0);
  const r2=radius*radius,needed=minNeighbors+1,result=new Uint32Array(n);
  let visits=0,removed=0;
  for(let id=0;id<n;id++){
   const x=p[id*3],y=p[id*3+1],z=p[id*3+2];let count=0;
   function search(lo,hi){
    if(lo>=hi||count>=needed)return;
    if(++visits>20000000)throw new Error('Neighbor search exceeded its work budget. Try a smaller radius or fewer required neighbors.');
    const m=(lo+hi)>>>1,k=m*6;
    const dx=Math.max(bounds[k]-x,x-bounds[k+3],0),dy=Math.max(bounds[k+1]-y,y-bounds[k+4],0),dz=Math.max(bounds[k+2]-z,z-bounds[k+5],0);
    if(dx*dx+dy*dy+dz*dz>r2)return;
    const fx=Math.max(Math.abs(x-bounds[k]),Math.abs(x-bounds[k+3])),fy=Math.max(Math.abs(y-bounds[k+1]),Math.abs(y-bounds[k+4])),fz=Math.max(Math.abs(z-bounds[k+2]),Math.abs(z-bounds[k+5]));
    if(fx*fx+fy*fy+fz*fz<=r2){count+=hi-lo;return;}
    const i=order[m]*3,a=x-p[i],c=y-p[i+1],d=z-p[i+2];
    if(a*a+c*c+d*d<=r2)count++;
    search(lo,m);search(m+1,hi);
   }
   search(0,n);
   if(count<needed)result[removed++]=ids[id];
  }
  return result.subarray(0,removed);
 }

export class SceneEditor {
 #buffers;#meta;#source;#explicitCov;#count;#counts;#selection=new Set();
 #undo=[];#redo=[];#historyBytes=0;#limitBytes;#limitEntries;
 #revision=0;#cache=null;#transaction=null;
 constructor(scene,{historyBytes=EDITOR_LIMITS.historyBytes,historyEntries=EDITOR_LIMITS.historyEntries}={}){
  const {count,positions,colors,radii,covariance}=scene??{};
  if(!Number.isSafeInteger(count)||count<1||count>EDITOR_LIMITS.points||!(positions instanceof Float32Array)||positions.length!==count*3||!(colors instanceof Uint8Array)||colors.length!==count*4||!(radii instanceof Float32Array)||radii.length!==count||covariance!=null&&(!(covariance instanceof Float32Array)||covariance.length!==count*6))throw new Error('Invalid scene attribute buffers.');
  if(!Number.isSafeInteger(historyBytes)||historyBytes<1||historyBytes>EDITOR_LIMITS.historyBytes||!Number.isInteger(historyEntries)||historyEntries<1||historyEntries>EDITOR_LIMITS.historyEntries)throw new Error('Invalid editor history bounds.');
  this.#count=count;this.#counts=[count,0,0];this.#meta=copyMeta(scene);this.#explicitCov=!!covariance;this.#limitBytes=historyBytes;this.#limitEntries=historyEntries;
  const cov=covariance?new Float32Array(covariance):new Float32Array(count*6);
  for(let i=0;i<count;i++){
   const p=[positions[3*i],positions[3*i+1],positions[3*i+2]],radius=radii[i];
   if(!validPosition(p)||!Number.isFinite(radius)||radius<=0||radius>EDITOR_LIMITS.radius)throw new Error('Scene contains an out-of-range center or radius.');
   if(covariance){if(!validCovariance(Array.from(cov.subarray(i*6,i*6+6))))throw new Error('Scene contains invalid Gaussian covariance.');}
   else {const variance=radius*radius/9;cov[6*i]=cov[6*i+3]=cov[6*i+5]=variance;}
  }
  this.#buffers={positions:new Float32Array(positions),colors:new Uint8Array(colors),radii:new Float32Array(radii),covariance:cov,status:new Uint8Array(count)};
  this.#source={...copyMeta(scene),count,positions:new Float32Array(positions),colors:new Uint8Array(colors),radii:new Float32Array(radii),...(covariance?{covariance:new Float32Array(covariance)}:{})};
 }
 // Copy the actual immutable source, including its original covariance
 // convention. Saved projects never invent a source from the edited view.
 sourceSnapshot(){
  const s=this.#source;
  return {...copyMeta(s),count:s.count,positions:new Float32Array(s.positions),colors:new Uint8Array(s.colors),radii:new Float32Array(s.radii),...(s.covariance?{covariance:new Float32Array(s.covariance)}:{})};
 }
 projectState(){
  const b=this.#buffers;
  return {source:this.sourceSnapshot(),working:{positions:new Float32Array(b.positions),colors:new Uint8Array(b.colors),radii:new Float32Array(b.radii),covariance:new Float32Array(b.covariance),status:new Uint8Array(b.status)},workingExplicitCovariance:this.#explicitCov,revision:this.#revision,selected:this.selection()};
 }
 static fromProject(project,options={}){
  if(!project||typeof project.workingExplicitCovariance!=='boolean'||!Number.isSafeInteger(project.revision)||project.revision<0||project.revision>=0xffffffff||!(project.selected instanceof Uint32Array))throw new Error('Invalid project state.');
  const editor=new SceneEditor(project.source,options),n=editor.#count,w=project.working;
  if(!w||!(w.positions instanceof Float32Array)||w.positions.length!==n*3||!(w.colors instanceof Uint8Array)||w.colors.length!==n*4||!(w.radii instanceof Float32Array)||w.radii.length!==n||!(w.covariance instanceof Float32Array)||w.covariance.length!==n*6||!(w.status instanceof Uint8Array)||w.status.length!==n||project.selected.length>n)throw new Error('Invalid project array lengths.');
  if(editor.#source.covariance&&!project.workingExplicitCovariance)throw new Error('Oriented source cannot silently lose its covariance.');
  const count=[0,0,0],original=editor.#buffers;
  for(let i=0;i<n;i++){
   const p=Array.from(w.positions.subarray(i*3,i*3+3)),r=w.radii[i],cov=Array.from(w.covariance.subarray(i*6,i*6+6)),status=w.status[i];
   if(!validPosition(p)||!Number.isFinite(r)||r<=0||r>EDITOR_LIMITS.radius||!validCovariance(cov))throw new Error('Project has invalid working center, radius or covariance.');
   if(status!==VISIBLE&&status!==HIDDEN&&status!==DELETED)throw new Error('Project has invalid point visibility status.');
   count[status]++;
   if(!project.workingExplicitCovariance){
    const variance=Math.fround(r*r/9),expected=[variance,0,0,variance,0,variance];
    if(cov.some((v,k)=>!Object.is(v,expected[k])))throw new Error('Implicit covariance is inconsistent with working radius.');
   }
   if(project.revision===0){
    if(status!==VISIBLE||project.workingExplicitCovariance!==editor.#explicitCov||r!==original.radii[i]||p.some((v,k)=>!Object.is(v,original.positions[i*3+k]))||cov.some((v,k)=>!Object.is(v,original.covariance[i*6+k]))||Array.from(w.colors.subarray(i*4,i*4+4)).some((v,k)=>v!==original.colors[i*4+k]))throw new Error('Revision-zero project must retain the original scene.');
   }
  }
  if(count[VISIBLE]<1)throw new Error('Project must retain at least one visible point.');
  for(let i=0;i<project.selected.length;i++){
   const id=project.selected[i];
   if(id>=n||w.status[id]!==VISIBLE||(i&&id<=project.selected[i-1]))throw new Error('Project selection contains invalid or nonvisible stable IDs.');
  }
  // The temporary editor is independent of the active renderer. Nothing is
  // published until its complete structure has been validated.
  for(const field of Object.keys(STRIDE))editor.#buffers[field].set(w[field]);
  editor.#counts=count;editor.#selection=new Set(project.selected);editor.#explicitCov=project.workingExplicitCovariance;editor.#revision=project.revision;
  // Version one deliberately keeps no persisted history.
  return editor;
 }
 get revision(){return this.#revision;}
 stats(){
  return {total:this.#count,visible:this.#counts[VISIBLE],hidden:this.#counts[HIDDEN],deleted:this.#counts[DELETED],selected:this.#selection.size,canUndo:this.#undo.length>0,canRedo:this.#redo.length>0,undoDepth:this.#undo.length,redoDepth:this.#redo.length,historyBytes:this.#historyBytes,historyLimitBytes:this.#limitBytes,revision:this.#revision};
 }
 selection(){return selectArray(this.#selection);}
 clearSelection(){const changed=this.#selection.size>0;this.#selection.clear();return changed;}
 select(ids,{mode='replace'}={}){
  if(!['replace','add','subtract','toggle'].includes(mode)||(!Array.isArray(ids)&&!ArrayBuffer.isView(ids))||!Number.isSafeInteger(ids.length)||ids.length>this.#count)throw new Error('Invalid selection.');
  const unique=new Set();
  for(const id of ids){
   if(!Number.isSafeInteger(id)||id<0||id>=this.#count||this.#buffers.status[id]!==VISIBLE)throw new Error('Selection contains an unavailable point ID.');
   unique.add(id);
  }
  const next=mode==='replace'?new Set():new Set(this.#selection);
  for(const id of unique){
   if(mode==='subtract')next.delete(id);
   else if(mode==='toggle'){if(next.has(id))next.delete(id);else next.add(id);}
   else next.add(id);
  }
  if(next.size===this.#selection.size&&[...next].every(id=>this.#selection.has(id)))return false;
  this.#selection=next;return true;
 }
 voxelCandidates(cellSize){
  const {scene,ids}=this.snapshot();
  return querySpatialSelection({positions:scene.positions,ids,colors:scene.colors},{kind:'voxel',cellSize});
 }
 radiusOutlierCandidates(radius,minNeighbors){
  const {scene,ids}=this.snapshot();
  return querySpatialSelection({positions:scene.positions,ids},{kind:'radius',radius,minNeighbors});
 }
 // Moment-matched voxel fusion. One existing stable representative stays
 // visible per cell; its Gaussian fits the first and second moments of an
 // opacity-byte-weighted mixture of the centers and covariances. This is
 // not alpha compositing equivalence. All source rows are preserved;
 // nonrepresentatives become deleted (retained in native project/undo) in one undoable operation.
 fuseVoxels(cellSize){
  if(!Number.isFinite(cellSize)||cellSize<.0001||cellSize>1000000)throw new Error('Voxel size must be between 0.0001 and 1000000 scene units.');
  const b=this.#buffers,n=this.#counts[VISIBLE],order=new Uint32Array(n),keys=new Float64Array(this.#count*3);
  let at=0;
  for(let id=0;id<this.#count;id++)if(b.status[id]===VISIBLE){
   order[at++]=id;for(let a=0;a<3;a++)keys[id*3+a]=Math.floor(b.positions[id*3+a]/cellSize);
  }
  const cmp=(a,c)=>keys[a*3]-keys[c*3]||keys[a*3+1]-keys[c*3+1]||keys[a*3+2]-keys[c*3+2];
  order.sort((a,c)=>cmp(a,c)||b.colors[c*4+3]-b.colors[a*4+3]||a-c);
  let changed=0;for(let lo=0;lo<n;){let hi=lo+1;while(hi<n&&cmp(order[lo],order[hi])===0)hi++;if(hi-lo>1)changed+=hi-lo;lo=hi;}
  if(!changed)return false;
  const ids=new Uint32Array(changed),positions=new Float32Array(changed*3),covariance=new Float32Array(changed*6),radii=new Float32Array(changed),colors=new Uint8Array(changed*4),status=new Uint8Array(changed),retained=[];
  let j=0;
  const pairs=[[0,0],[0,1],[0,2],[1,1],[1,2],[2,2]];
  for(let lo=0;lo<n;){
   let hi=lo+1;while(hi<n&&cmp(order[lo],order[hi])===0)hi++;
   if(hi-lo===1){lo=hi;continue;}
   const rep=order[lo],alpha=b.colors[rep*4+3],mean=[0,0,0],rgb=[0,0,0],cov=[0,0,0,0,0,0];
   let total=0;
   for(let i=lo;i<hi;i++){
    const id=order[i],w=alpha===0?1:b.colors[id*4+3];total+=w;
    for(let a=0;a<3;a++){mean[a]+=w*b.positions[id*3+a];rgb[a]+=w*b.colors[id*4+a];}
   }
   for(let a=0;a<3;a++){mean[a]/=total;rgb[a]=Math.round(rgb[a]/total);}
   // Centered second pass avoids subtracting two large squared means.
   for(let i=lo;i<hi;i++){
    const id=order[i],w=(alpha===0?1:b.colors[id*4+3])/total;
    const d=[b.positions[id*3]-mean[0],b.positions[id*3+1]-mean[1],b.positions[id*3+2]-mean[2]];
    for(let k=0;k<6;k++)cov[k]+=w*(b.covariance[id*6+k]+d[pairs[k][0]]*d[pairs[k][1]]);
   }
   const c=cov.map(Math.fround),p=mean.map(Math.fround),r=Math.fround(Math.sqrt(Math.max(0,maxEigen(c)))*(this.#meta.trained?1:3));
   if(!validPosition(p)||!validCovariance(c)||!Number.isFinite(r)||r<=0||r>EDITOR_LIMITS.radius)throw new Error('A fused Gaussian would exceed supported shape limits; choose a smaller cell size.');
   retained.push(rep);
   for(let i=lo;i<hi;i++,j++){
    const id=order[i],keep=i===lo;ids[j]=id;
    positions.set(keep?p:b.positions.subarray(id*3,id*3+3),j*3);
    covariance.set(keep?c:b.covariance.subarray(id*6,id*6+6),j*6);
    colors.set(keep?[...rgb,alpha]:b.colors.subarray(id*4,id*4+4),j*4);
    radii[j]=keep?r:b.radii[id];status[j]=keep?VISIBLE:DELETED;
   }
   lo=hi;
  }
  return this.#commit(ids,{positions,covariance,radii,colors,status},{explicitAfter:true,selectionAfter:Uint32Array.from(retained.sort((a,c)=>a-c))});
 }
 selectionPivot(){
  const ids=this.selection();if(!ids.length)return null;
  const center=[0,0,0],p=this.#buffers.positions;
  for(const id of ids)for(let k=0;k<3;k++)center[k]+=p[id*3+k];
  return center.map(v=>v/ids.length);
 }
 // Consumers must treat the snapshot's typed arrays as read-only. A snapshot
 // never shares internal editable buffers and its identity is stable across
 // selection-only changes, so the renderer need not upload for selection.
 snapshot(){
  if(this.#cache)return this.#cache;
  const n=this.#counts[VISIBLE],ids=new Uint32Array(n),positions=new Float32Array(n*3),colors=new Uint8Array(n*4),radii=new Float32Array(n),covariance=this.#explicitCov?new Float32Array(n*6):null;
  const b=this.#buffers;let j=0;
  for(let i=0;i<this.#count;i++)if(b.status[i]===VISIBLE){
   ids[j]=i;positions.set(b.positions.subarray(i*3,i*3+3),j*3);colors.set(b.colors.subarray(i*4,i*4+4),j*4);radii[j]=b.radii[i];
   if(covariance)covariance.set(b.covariance.subarray(i*6,i*6+6),j*6);
   j++;
  }
  const scene={...this.#meta,...(this.#meta.target?{target:[...this.#meta.target]}:{}),count:n,positions,colors,radii,...(covariance?{covariance}:{})};
  this.#cache=Object.freeze({scene:Object.freeze(scene),ids});
  return this.#cache;
 }
 selectedIndices(){
  const ids=this.snapshot().ids,indices=[];
  for(let i=0;i<ids.length;i++)if(this.#selection.has(ids[i]))indices.push(i);
  return Uint32Array.from(indices);
 }
 #makePatch(field,ids,after){
  const target=this.#buffers[field],stride=STRIDE[field];
  if(!(after instanceof target.constructor)||after.length!==ids.length*stride)throw new Error('Invalid edit patch.');
  const before=new target.constructor(after.length);let changed=false;
  for(let i=0;i<ids.length;i++)for(let k=0;k<stride;k++){
   const j=i*stride+k;before[j]=target[ids[i]*stride+k];if(before[j]!==after[j])changed=true;
  }
  return changed?{field,before,after}:null;
 }
 #apply(record,forward){
  const b=this.#buffers;
  for(const patch of record.patches){
   const data=forward?patch.after:patch.before,target=b[patch.field],stride=STRIDE[patch.field];
   for(let i=0;i<record.ids.length;i++){
    const id=record.ids[i],offset=id*stride;
    if(patch.field==='status'){this.#counts[target[id]]--;this.#counts[data[i]]++;}
    for(let k=0;k<stride;k++)target[offset+k]=data[i*stride+k];
   }
  }
  this.#explicitCov=forward?record.explicitAfter:record.explicitBefore;
  this.#selection=new Set(forward?record.selectionAfter:record.selectionBefore);
  this.#revision++;this.#cache=null;
  if(this.#transaction)this.#transaction.actions.push({record,forward});
 }
 #commit(ids,values,{explicitAfter=this.#explicitCov,selectionAfter=this.selection()}={}){
  if(!ids.length)return false;
  const patches=Object.entries(values).map(([field,after])=>this.#makePatch(field,ids,after)).filter(Boolean);
  if(!patches.length&&explicitAfter===this.#explicitCov)return false;
  const selectionBefore=this.selection(),record={ids,patches,selectionBefore,selectionAfter,explicitBefore:this.#explicitCov,explicitAfter,
   bytes:ids.byteLength+selectionBefore.byteLength+selectionAfter.byteLength+patches.reduce((n,p)=>n+p.before.byteLength+p.after.byteLength,0)};
  if(record.bytes>this.#limitBytes)throw new Error('This edit exceeds the undo memory budget; select fewer points.');
  for(const item of this.#redo)this.#historyBytes-=item.bytes;this.#redo=[];
  while(this.#undo.length&&(this.#historyBytes+record.bytes>this.#limitBytes||this.#undo.length>=this.#limitEntries))this.#historyBytes-=this.#undo.shift().bytes;
  this.#apply(record,true);this.#undo.push(record);this.#historyBytes+=record.bytes;return true;
 }
 // Renderer upload is outside the document. Commit editor actions and
 // synchronous publisher together; a failed GPU upload restores exact
 // document history, selection, revision and cached snapshot.
 transact(action,publish){
  if(this.#transaction||typeof action!=='function'||typeof publish!=='function')throw new Error('Invalid nested editor transaction.');
  const prior={undo:this.#undo.slice(),redo:this.#redo.slice(),historyBytes:this.#historyBytes,revision:this.#revision,cache:this.#cache,selection:this.selection(),actions:[]};
  this.#transaction=prior;
  try{
   const changed=action(this);
   if(typeof changed!=='boolean')throw new Error('Editor transaction actions must be synchronous.');
   if(prior.actions.length&&!changed)throw new Error('An edited state cannot be published as unchanged.');
   if(changed){
    const result=publish(this.snapshot(),this.selection());
    if(result&&typeof result.then==='function')throw new Error('Editor publisher must be synchronous.');
   }
   this.#transaction=null;return changed;
  }catch(error){
   this.#transaction=null;
   for(let i=prior.actions.length-1;i>=0;i--){const {record,forward}=prior.actions[i];this.#apply(record,!forward);}
   this.#undo=prior.undo;this.#redo=prior.redo;this.#historyBytes=prior.historyBytes;this.#revision=prior.revision;this.#cache=prior.cache;this.#selection=new Set(prior.selection);
   throw error;
  }
 }
 undo(){
  const record=this.#undo.pop();if(!record)return false;
  this.#apply(record,false);this.#redo.push(record);return true;
 }
 redo(){
  const record=this.#redo.pop();if(!record)return false;
  this.#apply(record,true);this.#undo.push(record);return true;
 }
 #positionTransform(ids,a,pivot,delta=[0,0,0]){
  const out=new Float32Array(ids.length*3),b=this.#buffers.positions;
  for(let j=0;j<ids.length;j++){
   const i=ids[j]*3,v=matVec(a,[b[i]-pivot[0],b[i+1]-pivot[1],b[i+2]-pivot[2]]).map((x,k)=>Math.fround(x+pivot[k]+delta[k]));
   if(!validPosition(v))throw new Error('Transform would exceed the supported scene coordinate range.');
   out.set(v,j*3);
  }
  return out;
 }
 translate(delta){
  const d=vec(delta,'Translation'),ids=this.selection();
  if(d.every(v=>v===0)||!ids.length)return false;
  return this.#commit(ids,{positions:this.#positionTransform(ids,identity,[0,0,0],d)});
 }
 rotate(degrees,pivot){
  const d=vec(degrees,'Rotation'),ids=this.selection();
  if(d.some(v=>Math.abs(v)>360000))throw new Error('Rotation exceeds the supported angle range.');
  if(d.every(v=>v%360===0)||!ids.length)return false;
  const center=pivot===undefined?this.selectionPivot():vec(pivot,'Pivot'),a=rotation(d),positions=this.#positionTransform(ids,a,center);
  const values={positions};
  if(this.#explicitCov){
   const cov=new Float32Array(ids.length*6);
   for(let j=0;j<ids.length;j++){
    const start=ids[j]*6,c=transformCovariance(Array.from(this.#buffers.covariance.subarray(start,start+6)),a).map(Math.fround);
    if(!validCovariance(c))throw new Error('Rotation would produce invalid Gaussian covariance.');
    cov.set(c,j*6);
   }
   values.covariance=cov;
  }
  return this.#commit(ids,values);
 }
 scale(factors,pivot){
  const s=vec(factors,'Scale'),ids=this.selection();
  if(s.some(v=>v<.0001||v>1000))throw new Error('Scale factors must be positive, between 0.0001 and 1000.');
  if(s.every(v=>v===1)||!ids.length)return false;
  const center=pivot===undefined?this.selectionPivot():vec(pivot,'Pivot'),a=[s[0],0,0,0,s[1],0,0,0,s[2]],positions=this.#positionTransform(ids,a,center);
  const covariance=new Float32Array(ids.length*6),radii=new Float32Array(ids.length),uniform=s[0]===s[1]&&s[1]===s[2];
  const explicitAfter=this.#explicitCov||!uniform;
  for(let j=0;j<ids.length;j++){
   const id=ids[j],start=id*6;let c=transformCovariance(Array.from(this.#buffers.covariance.subarray(start,start+6)),a).map(Math.fround);
   const radius=Math.fround(uniform?this.#buffers.radii[id]*s[0]:Math.sqrt(Math.max(0,maxEigen(c)))*(this.#meta.trained?1:3));
   if(!explicitAfter){const variance=Math.fround(radius*radius/9);c=[variance,0,0,variance,0,variance];}
   if(!validCovariance(c)||!Number.isFinite(radius)||radius<=0||radius>EDITOR_LIMITS.radius)throw new Error('Scale would exceed the supported Gaussian radius or covariance range.');
   covariance.set(c,j*6);radii[j]=radius;
  }
  return this.#commit(ids,{positions,covariance,radii},{explicitAfter});
 }
 recolor(rgb){
  const color=rgba(rgb,'Color'),ids=this.selection(),colors=new Uint8Array(ids.length*4);
  for(let i=0;i<ids.length;i++){colors.set(color,i*4);colors[i*4+3]=this.#buffers.colors[ids[i]*4+3];}
  return this.#commit(ids,{colors});
 }
 setOpacity(alpha){
  if(!Number.isInteger(alpha)||alpha<0||alpha>255)throw new Error('Opacity must be an integer between 0 and 255.');
  const ids=this.selection(),colors=new Uint8Array(ids.length*4);
  for(let i=0;i<ids.length;i++){colors.set(this.#buffers.colors.subarray(ids[i]*4,ids[i]*4+4),i*4);colors[i*4+3]=alpha;}
  return this.#commit(ids,{colors});
 }
 #remove(status){
  const ids=this.selection();if(!ids.length)return false;
  if(ids.length===this.#counts[VISIBLE])throw new Error('Keep at least one visible point in the scene.');
  return this.#commit(ids,{status:new Uint8Array(ids.length).fill(status)},{selectionAfter:new Uint32Array()});
 }
 hide(){return this.#remove(HIDDEN);}
 delete(){return this.#remove(DELETED);}
 showAll(){
  const ids=[];for(let i=0;i<this.#count;i++)if(this.#buffers.status[i]===HIDDEN)ids.push(i);
  return this.#commit(Uint32Array.from(ids),{status:new Uint8Array(ids.length)});
 }
}
