import {add,mul,norm,cross,dot,clamp,sub,length} from './math.mjs';
export const MAX_POINTS=250000;
const SUN=norm([-.7,1,.48]);
function random(seed){let a=seed>>>0;return()=>{a+=0x6d2b79f5;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
const MATERIALS={
 plaster:[223,216,198],roof:[238,229,208],concrete:[192,183,168],stone:[164,158,144],sand:[183,165,136],
 oak:[158,108,65],walnut:[105,77,49],metal:[51,60,63],glass:[132,178,188],water:[55,142,153],
 fabric:[217,208,185],soil:[120,104,73],gravel:[166,147,119],leaf:[104,128,76],bark:[111,89,66],grass:[132,135,88],rock:[163,158,143],
 trim:[73,77,76],light:[243,215,145],pillow:[180,154,115]
};
const vec=(x,y,z)=>[x,y,z];
function groundLight(x,z){
 // Approximate directional cast shadows from the roof and the two trees.
 const rayx=x+SUN[0]/SUN[1]*2.7,rayz=z+SUN[2]/SUN[1]*2.7;
 let shade=rayx>-2.85&&rayx<3.48&&rayz>-2.84&&rayz<1.5?.57:1;
 const q=((x+3.55)/1.55)**2+((z-.55)/1.45)**2;
 if(q<1.5)shade=Math.min(shade,.62+.23*clamp(q,0,1.5));
 return shade;
}
export function buildAtriumScene({seed=7301,spacing=.066,maxPoints=MAX_POINTS}={}){
 if(!Number.isInteger(maxPoints)||maxPoints<1||maxPoints>MAX_POINTS)throw new Error('Invalid point budget');
 if(!Number.isFinite(spacing)||spacing<.035||spacing>.20)throw new Error('Spacing must be 0.035 to 0.20');
 const rand=random(seed),positions=[],radii=[],colors=[];
 const scene={positions,radii,colors};
 const jitter=()=>rand()-.5;
 function point(p,n,material,radius,alpha=1,shade=1){
  if(positions.length/3>=maxPoints)return;
  const base=MATERIALS[material]??MATERIALS.stone;
  const lit=.62+.45*Math.max(0,dot(n,SUN));
  const [x,y,z]=p;
  let texture=jitter()*9+Math.sin(x*11.1+z*6.7+y*19.3)*1.4;
  if(material==='plaster'||material==='roof')texture+=Math.sin(x*49+z*31+y*55)*1.3+Math.cos(y*24)*1.2;
  if(material==='stone'||material==='concrete'){
    const seam=Math.min(Math.abs((x+.5)%1.5),Math.abs((z+.7)%1.5));
    if(seam<.025)texture-=18;
    texture+=Math.sin(x*7+y*8)*1.8;
  }
  if(material==='oak'||material==='walnut')texture+=Math.sin(x*55+y*50+z*9)*4+Math.sin(y*14+z*6)*4;
  if(material==='water'){texture+=Math.sin(x*34+z*12)*8+Math.sin(z*27-x*8)*4;if(Math.sin(x*25+z*20)>.9)texture+=34;}
  if(material==='leaf'||material==='grass')texture+=jitter()*23+Math.max(0,n[1])*13;
  if(material==='sand'||material==='gravel')texture+=jitter()*14;
  if(material==='glass'){texture+=Math.max(0,Math.sin(x*.9+y*.9))*16;shade=1;}
  let color=base.map((c,i)=>Math.round(clamp(c*lit*shade+texture+(i===2?(1-shade)*10:0),0,255)));
  positions.push(...p);radii.push(radius);colors.push(...color,Math.round(clamp(alpha,0,1)*255));
 }
 function plane(origin,u,v,mat,{step=spacing,alpha=.94,shade=1,normal=null,skip=null,shadow=false}={}){
  const lu=length(u),lv=length(v),nu=Math.max(1,Math.ceil(lu/step)),nv=Math.max(1,Math.ceil(lv/step));const n=normal||norm(cross(u,v));
  const rad=Math.max(lu/nu,lv/nv)*.86;
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
   const p=add(origin,add(mul(u,(i+.5+jitter()*.22)/nu),mul(v,(j+.5+jitter()*.22)/nv)));
   if(skip?.(p))continue;point(p,n,mat,rad,alpha,shade*(shadow?groundLight(p[0],p[2]):1));
  }
 }
 function box(x0,x1,y0,y1,z0,z1,mat,opts={}){
  const dx=x1-x0,dy=y1-y0,dz=z1-z0;const {skipBottom=true,step=spacing,alpha=.94,shade=1}=opts;
  const base={step,alpha,shade};
  plane(vec(x0,y1,z0),vec(dx,0,0),vec(0,0,dz),mat,{...base,normal:[0,1,0]});
  if(!skipBottom)plane(vec(x0,y0,z0),vec(dx,0,0),vec(0,0,dz),mat,{...base,normal:[0,-1,0]});
  plane(vec(x0,y0,z0),vec(dx,0,0),vec(0,dy,0),mat,{...base,normal:[0,0,-1]});
  plane(vec(x0,y0,z1),vec(dx,0,0),vec(0,dy,0),mat,{...base,normal:[0,0,1]});
  plane(vec(x0,y0,z0),vec(0,dy,0),vec(0,0,dz),mat,{...base,normal:[-1,0,0]});
  plane(vec(x1,y0,z0),vec(0,dy,0),vec(0,0,dz),mat,{...base,normal:[1,0,0]});
 }
 function cylinder(a,b,r0,r1,mat,step=spacing*.78,shade=1){
  const axis=sub(b,a),len=length(axis),z=norm(axis),x=norm(cross(Math.abs(z[1])>.9?[1,0,0]:[0,1,0],z)),y=cross(z,x);
  const levels=Math.max(1,Math.ceil(len/step)),sides=Math.max(6,Math.ceil(2*Math.PI*Math.max(r0,r1)/step));
  for(let i=0;i<=levels;i++){const t=i/levels,center=add(a,mul(axis,t)),r=r0+(r1-r0)*t;for(let j=0;j<sides;j++){const ang=(j+.13*rand())/sides*2*Math.PI,n=add(mul(x,Math.cos(ang)),mul(y,Math.sin(ang)));point(add(center,mul(n,r)),n,mat,step*.85,.98,shade);}}
 }
 function sphere(center,scale,count,mat,alpha=.94,shade=1){
  const gold=Math.PI*(3-Math.sqrt(5)),rad=Math.max(...scale)*Math.sqrt(4*Math.PI/count)*.92;
  for(let i=0;i<count;i++){const yy=1-2*(i+.5)/count,rr=Math.sqrt(Math.max(0,1-yy*yy)),theta=gold*i+rand()*.12,n=[Math.cos(theta)*rr,yy,Math.sin(theta)*rr];
   const rough=mat==='leaf'? .68+.34*rand():.88+.13*rand(),p=center.map((c,j)=>c+n[j]*scale[j]*rough);point(p,n,mat,mat==='leaf'?(.045+.032*rand()):rad*(.8+.4*rand()),alpha,shade);}
 }
 // 1. Base slab, warm stone plaza and fine-grained landscaping.
 box(-6.6,6.6,-.32,-.13,-4.7,5.1,'concrete',{step:spacing*1.6});
 plane([-6.6,-.12,-4.7],[13.2,0,0],[0,0,9.8],'sand',{step:spacing*1.36,normal:[0,1,0],shadow:true});
 plane([-3.65,0,-3.3],[9.0,0,0],[0,0,7.72],'stone',{step:spacing,normal:[0,1,0],shadow:true,skip:p=>p[0]>1.73&&p[0]<4.88&&p[2]>2.04&&p[2]<4.15});
 // Floating foundation and generous front stairs.
 box(-2.79,3.45,-.02,.18,-2.82,1.48,'concrete',{step:spacing});
 box(-2.68,3.32,0,.095,1.48,1.92,'stone',{step:spacing*.95});
 // 2. Pavilion walls, dark window frames, timber and floating roof.
 box(-2.62,3.29,.17,2.63,-2.68,-2.49,'plaster');
 box(3.09,3.31,.17,2.64,-2.49,.98,'plaster');
 box(-2.62,-2.40,.17,2.64,-2.49,-.25,'plaster');
 plane([-2.41,.19,-2.48],[5.48,0,0],[0,0,3.56],'oak',{normal:[0,1,0],shade:.69});
 // Interior darkened rear panel and warm wood cabinetry.
 box(-.95,3.05,.20,2.57,-2.46,-2.36,'walnut',{shade:.65});
 box(1.2,3.0,.20,1.02,-2.32,-1.68,'walnut',{shade:.71});
 box(1.14,3.05,.99,1.08,-2.38,-1.64,'stone',{shade:.80});
 // Black aluminum framing, four large translucent window panes.
 box(-2.43,3.11,.16,.22,1.14,1.22,'metal',{step:spacing*.68});
 box(-2.43,3.11,2.49,2.58,1.14,1.22,'metal',{step:spacing*.68});
 for(const x of [-2.43,-1.04,.35,1.73,3.10]){
   box(x-.033,x+.033,.20,2.53,1.12,1.24,'metal',{step:spacing*.52});
 }
 for(const [lo,hi] of [[-2.38,-1.1],[-.99,.29],[.4,1.67],[1.79,3.03]]){
   plane([lo,.23,1.16],[hi-lo,0,0],[0,2.24,0],'glass',{step:spacing*1.2,normal:[0,0,1],alpha:.15});
 }
 // Side screen: narrow fins with light catching their edge.
 for(let x=-2.61;x<-1.57;x+=.12)box(x,x+.056,.19,2.58,1.27,1.48,'oak',{step:spacing*.72});
 // Slightly open side timber screen and floating solid cream slab roof.
 box(-2.92,3.60,2.60,2.94,-2.94,1.62,'roof',{step:spacing*.82,skipBottom:false});
 box(-2.80,3.49,2.54,2.60,-2.85,1.50,'trim',{step:spacing*1.07});
 // Rooftop skylight panels (baked apparent reflections).
 box(-1.1,.65,2.94,3.02,-1.82,-.6,'metal',{step:spacing*.83});
 plane([-1.06,3.025,-1.78],[1.67,0,0],[0,0,1.14],'glass',{normal:[0,1,0],step:spacing*.70,alpha:.96,shade:.85});
 for(const gx of [-1.08,-.22,.63])box(gx,gx+.022,3.02,3.045,-1.80,-.61,'trim',{step:spacing*.65});
 // Warm interior furniture is visible through front glass.
 box(-.9,.92,.30,.56,-.95,-.24,'fabric',{shade:.78,step:spacing*.8});
 box(-.96,-.78,.50,1.03,-.98,-.19,'fabric',{shade:.79});
 box(.78,.98,.50,1.03,-.98,-.19,'fabric',{shade:.79});
 box(-.8,.78,.55,.97,-.99,-.78,'fabric',{shade:.77});
 box(-.52,-.08,.85,1.06,-.80,-.54,'pillow',{shade:.71,step:spacing*.72});
 // Low wooden table, two outdoor concrete lounge steps and a thin pendant.
 box(-.53,.64,.44,.51,.19,.78,'oak',{shade:.8,step:spacing*.7});
 for(const x of [-.45,.55])for(const z of [.25,.72])box(x,x+.06,.19,.46,z,z+.06,'metal',{step:spacing*.57,shade:.7});
 cylinder([.55,2.57,-.35],[.55,1.86,-.35],.015,.015,'metal',spacing*.55);
 sphere([.55,1.86,-.35],[.18,.085,.18],180,'light',.98,.9);
 // 3. Reflecting pool, stone borders and planted hardscape.
 box(1.52,5.08,0,.12,1.84,2.05,'concrete',{step:spacing*.8});
 box(1.52,5.08,0,.12,4.16,4.37,'concrete',{step:spacing*.8});
 box(1.52,1.74,0,.12,2.05,4.16,'concrete',{step:spacing*.8});
 box(4.87,5.08,0,.12,2.05,4.16,'concrete',{step:spacing*.8});
 plane([1.74,.035,2.05],[3.13,0,0],[0,0,2.11],'water',{normal:[0,1,0],step:spacing*.67,shade:.94});
 plane([1.74,.047,2.09],[3.13,0,0],[0,0,2.02],'water',{normal:[0,1,0],step:spacing*.74,alpha:.3,shade:1.12,skip:p=>Math.sin(p[0]*29+p[2]*17)<.62});
 for(const z of [2.18,2.40,2.61])box(1.75,2.37,-.03,.08+(z-2.18)*.12,z,z+.19,'stone',{step:spacing*.76,shade:.88});
 // Bench and planter on the left.
 box(-3.8,-2.85,0,.30,2.12,3.67,'concrete',{step:spacing*.92});
 box(-3.85,-2.78,.30,.38,2.08,3.72,'roof',{step:spacing*.8});
 // Ornamental grasses and rocks, placed along borders.
 for(const [x,z,s] of [[-4.92,-2.7,.35],[-4.58,3.2,.36],[-4.8,4.0,.32],[5.48,-2.5,.3],[5.58,-.9,.33],[5.62,2.2,.26],[-3.42,-3.7,.24],[.1,-3.8,.27],[2.4,-3.8,.31]]){
  sphere([x,-.04,z],[s,.22,s*.7],220,'rock',.98,.9);
 }
 // 4. Original olive tree trunk/branches and multi-cluster foliage.
 const root=[-4.75,-.10,1.0];
 cylinder(root,[-4.7,1.62,.94],.125,.072,'bark',.043);
 const stems=[
  [[-4.7,.95,.98],[-5.56,2.52,1.16]], [[-4.68,1.2,.97],[-3.89,2.64,.65]],
  [[-4.69,1.5,.96],[-4.48,3.0,1.23]], [[-4.69,1.15,.97],[-5.08,2.72,.30]],
  [[-4.70,1.36,.95],[-4.14,2.52,1.56]], [[-4.70,1.3,.95],[-5.36,2.52,.61]]
 ];
 for(const [a,b] of stems)cylinder(a,b,.055,.019,'bark',.043);
 const crowns=[[-5.54,2.55,1.12],[-3.96,2.68,.66],[-4.48,2.97,1.19],[-5.08,2.73,.27],[-4.1,2.58,1.57],[-5.36,2.55,.6]];
 for(const c of crowns){
  for(let k=0;k<4;k++){
   const center=add(c,[jitter()*.72,jitter()*.48,jitter()*.75]),scale=[.38+rand()*.27,.32+rand()*.22,.35+rand()*.29];
   sphere(center,scale,420,'leaf',.84,.92+rand()*.1);
  }
 }
 // Tufts of dry lavender/grass: individual tapering, curved blades as splats.
 for(const [cx,cz] of [[-5.75,-3.2],[-5.38,-2.25],[-5.5,3.65],[-4.4,4.18],[-3.72,4.04],[-2.28,4.73],[-1.45,4.62],[.32,4.65],[5.66,3.7],[5.83,1.25],[5.69,-1.32],[4.84,-3.66],[3.55,-3.73],[-2.45,-3.87],[-3.85,-3.5],[-5.33,1.95]]){
  for(let b=0;b<35;b++){const a=rand()*Math.PI*2,d=rand()*.22,h=.16+rand()*.43;const px=cx+Math.cos(a)*d,pz=cz+Math.sin(a)*d;
   for(let j=0;j<7;j++){const t=j/6;point([px+Math.cos(a)*t*t*.23,-.09+h*t,pz+Math.sin(a)*t*t*.23],[Math.cos(a)*.25,.92,Math.sin(a)*.25],'grass',.034*(1-t*.4),.95,.93);}}
 }
 // Small pebble scatter; visible grain around architectural island.
 for(let i=0;i<900;i++){
  const x=-6.25+12.5*rand(),z=-4.35+9.0*rand();
  if(x>-3.65&&x<5.35&&z>-3.3&&z<4.42)continue;
  point([x,-.088+rand()*.035,z],[0,1,0],'gravel',.025+rand()*.021,.93,.88+rand()*.16);
 }
 return {positions:new Float32Array(positions),colors:new Uint8Array(colors),radii:new Float32Array(radii),count:radii.length,source:'Synthetic · Atrium Study',target:[0,.85,.25],seed};
}
