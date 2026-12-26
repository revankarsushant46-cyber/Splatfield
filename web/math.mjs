export const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
export const add=(a,b)=>a.map((x,i)=>x+b[i]);
export const sub=(a,b)=>a.map((x,i)=>x-b[i]);
export const mul=(v,s)=>v.map(x=>x*s);
export const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
export const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const length=v=>Math.hypot(...v);
export const norm=v=>{const n=length(v);return n>1e-12?mul(v,1/n):[0,0,0];};
export function perspective(fov,aspect,near=.04,far=160){
 const f=1/Math.tan(fov/2),d=1/(near-far);
 return new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(far+near)*d,-1,0,0,2*far*near*d,0]);
}
export function lookAt(eye,target,up=[0,1,0]){
 const z=norm(sub(eye,target)),x=norm(cross(up,z)),y=cross(z,x);
 return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
}
export function cameraPose(camera){
 const {theta,elevation,distance,target}=camera;
 const eye=add(target,[distance*Math.cos(elevation)*Math.sin(theta),distance*Math.sin(elevation),distance*Math.cos(elevation)*Math.cos(theta)]);
 const forward=norm(sub(target,eye)),right=norm(cross(forward,[0,1,0])),up=norm(cross(right,forward));
 return {eye,forward,right,up,view:lookAt(eye,target)};
}
export function defaultCamera(){return {target:[0,.85,.25],theta:.67,elevation:.43,distance:18.3};}
export function orbit(camera,dx,dy){return {...camera,theta:(camera.theta-dx*.006)%(Math.PI*2),elevation:clamp(camera.elevation+dy*.006,-.16,1.34)};}
export function zoom(camera,delta){return {...camera,distance:clamp(camera.distance*Math.exp(delta*.0013),1.2,55)};}
export function pan(camera,dx,dy,height=600){
 const p=cameraPose(camera),s=camera.distance*2*Math.tan(Math.PI/8)/Math.max(height,1);
 return {...camera,target:add(camera.target,add(mul(p.right,-dx*s),mul(p.up,dy*s)))};
}
export function transformPoint(matrix,v,w=1){return [0,1,2,3].map(i=>matrix[i]*v[0]+matrix[i+4]*v[1]+matrix[i+8]*v[2]+matrix[i+12]*w);}
export function depthOrder(positions,indices,forward,bins=1024){
 // Stable back-to-front bucket sort; depth is projected along camera forward.
 if(!indices.length)return new Uint32Array();
 let min=Infinity,max=-Infinity;const depths=new Float32Array(indices.length);
 for(let i=0;i<indices.length;i++){const j=indices[i]*3,d=positions[j]*forward[0]+positions[j+1]*forward[1]+positions[j+2]*forward[2];depths[i]=d;min=Math.min(min,d);max=Math.max(max,d);}
 const counts=new Uint32Array(bins),buckets=new Uint16Array(indices.length),range=Math.max(max-min,1e-9);
 for(let i=0;i<indices.length;i++){const b=Math.min(bins-1,Math.max(0,Math.floor((depths[i]-min)/range*(bins-1))));buckets[i]=b;counts[b]++;}
 const offsets=new Uint32Array(bins);let total=0;for(let b=bins-1;b>=0;b--){offsets[b]=total;total+=counts[b];}
 const order=new Uint32Array(indices.length);for(let i=0;i<indices.length;i++)order[offsets[buckets[i]]++]=indices[i];return order;
}
export function densityIndices(count,density){
 if(!Number.isInteger(count)||count<0)throw new Error('Invalid point count');
 if(count===0)return new Uint32Array();
 const active=Math.max(1,Math.min(count,Math.floor(count*clamp(density,.01,1))));
 const out=new Uint32Array(active);for(let i=0;i<active;i++)out[i]=Math.floor((i+.5)*count/active);
 return out;
}

// Canonical quaternion order is w, x, y, z. Return symmetric covariance
// [xx, xy, xz, yy, yz, zz] of R diag(sigma^2) R^T.
export function gaussianCovariance(scales,quaternion){
 const [w0,x0,y0,z0]=quaternion,n=Math.hypot(w0,x0,y0,z0);
 if(!Number.isFinite(n)||n<1e-12||scales.length!==3||scales.some(s=>!Number.isFinite(s)||s<=0))throw new Error('Invalid Gaussian scale or rotation.');
 const w=w0/n,x=x0/n,y=y0/n,z=z0/n;
 const rows=[[1-2*(y*y+z*z),2*(x*y-w*z),2*(x*z+w*y)],
             [2*(x*y+w*z),1-2*(x*x+z*z),2*(y*z-w*x)],
             [2*(x*z-w*y),2*(y*z+w*x),1-2*(x*x+y*y)]];
 const v=scales.map(s=>s*s),c=(i,j)=>rows[i].reduce((sum,k,a)=>sum+k*v[a]*rows[j][a],0);
 return [c(0,0),c(0,1),c(0,2),c(1,1),c(1,2),c(2,2)];
}

// Reference version of GPU screen-space covariance, for deterministic math tests.
// Perspective Jacobian is expressed in camera coordinates then transformed into world.
export function projectGaussianCovariance(covariance,position,view,focalX,focalY,footprint=1,minVariance=.09){
 const [x,y,z]=transformPoint(view,position),d=-z;
 if(d<=.04||d>=160)return null;
 const jx=[focalX/d,0,focalX*x/(d*d)],jy=[0,focalY/d,focalY*y/(d*d)];
 const world=j=>[0,4,8].map(i=>view[i]*j[0]+view[i+1]*j[1]+view[i+2]*j[2]);
 const a=world(jx),b=world(jy),[xx,xy,xz,yy,yz,zz]=covariance;
 const m=t=>[xx*t[0]+xy*t[1]+xz*t[2],xy*t[0]+yy*t[1]+yz*t[2],xz*t[0]+yz*t[1]+zz*t[2]];
 const f=footprint*footprint,vx=dot(a,m(a))*f+minVariance,vy=dot(b,m(b))*f+minVariance,vxy=dot(a,m(b))*f;
 const major=Math.max(minVariance,.5*(vx+vy+Math.hypot(vx-vy,2*vxy)));
 const minor=Math.max(minVariance,(vx*vy-vxy*vxy)/major);
 const angle=.5*Math.atan2(2*vxy,vx-vy);
 return {covariance:[vx,vxy,vy],eigenvalues:[major,minor],angle};
}
