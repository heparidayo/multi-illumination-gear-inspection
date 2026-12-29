// 첫 사진의 화질 기준. 기어 영역의 밝기만 보며 정상·불량을 판정하지 않는다.
// segment, hullOfLargest, fit, ellipse, features는 팀의 기존 화질 검사 코드를 그대로 옮긴 것이다.

// 조명별 [빛 반사 상한 p95, 어두움 하한 p50, 명암 차이 하한 p95-p05]
const limits = {
  501:[229.25,37.875,209.375], 503:[221.25,29.875,193],
  505:[216.5,29.875,196.375], 507:[217,29.875,191.5],
  509:[219.5,26.875,187.875], 511:[222.5,29.875,198.375]
};
const N=512, SIZE=N*N;
function quantile(hist,n,f){
  const t=(n-1)*f;
  let a=0,sum=hist[0];
  while(sum<=Math.floor(t))sum+=hist[++a];
  let b=a;
  while(sum<=Math.ceil(t))sum+=hist[++b];
  return a+(b-a)*(t-Math.floor(t));
}
function segment(px){
  // Gaussian 5×5, BORDER_REFLECT_101, then Otsu plus a border exposure guard.
  const blur=new Uint16Array(SIZE),hist=new Uint32Array(256),rim=new Uint32Array(256);
  const ref=i=>i<0?-i:i>=N?2*N-i-2:i;
  for(let y=0;y<SIZE;y+=N)for(let x=0;x<N;x++)
    blur[y+x]=6*px[y+x]+4*(px[y+ref(x-1)]+px[y+ref(x+1)])+px[y+ref(x-2)]+px[y+ref(x+2)];
  let n=0,total=0;
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const p=y*N+x;
    const v=(6*blur[p]+4*(blur[ref(y-1)*N+x]+blur[ref(y+1)*N+x])+blur[ref(y-2)*N+x]+blur[ref(y+2)*N+x]+128)>>8;
    hist[v]++;total+=v;
    if(x<32||x>=480){rim[v]++;n++}
    if(y<32||y>=480){rim[v]++;n++}
  }
  let a=0,s=0,max=0,cut=0;
  for(let i=0;i<256;i++){
    a+=hist[i];s+=i*hist[i];
    if(!a||a===SIZE)continue;
    const score=(s*SIZE-total*a)**2/(a*(SIZE-a));
    if(score>max){max=score;cut=i}
  }
  const level=Math.max(5,quantile(rim,n,.9)+4,cut*.32),mask=new Uint8Array(SIZE);
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const p=y*N+x;
    mask[p]=((6*blur[p]+4*(blur[ref(y-1)*N+x]+blur[ref(y+1)*N+x])+blur[ref(y-2)*N+x]+blur[ref(y+2)*N+x]+128)>>8)>level;
  }
  // Binary closing with an 11×11 ellipse. Ignore pixels outside the frame.
  function morph(src,v){
    const dst=new Uint8Array(SIZE),sum=new Uint32Array((N+1)*N);
    for(let i=0,j=0;i<SIZE;i+=N,j+=N+1)for(let x=0;x<N;x++)sum[j+x+1]=sum[j+x]+(src[i+x]===v);
    for(let y=0;y<N;y++)for(let x=0;x<N;x++){
      let found=false;
      for(let k=-5;k<=5;k++){
        const j=(y+k)*(N+1);if(j<0||j>=sum.length)continue;
        const d=[5,5,5,4,3,0][Math.abs(k)];
        if(sum[j+Math.min(N,x+d+1)]>sum[j+Math.max(0,x-d)]){found=true;break}
      }
      dst[y*N+x]=found?v:1-v;
    }
    return dst;
  }
  return morph(morph(mask,1),0);
}
function hullOfLargest(mask){
  const q=new Int32Array(SIZE),points=[],dx=[1,1,0,-1,-1,-1,0,1],dy=[0,1,1,1,0,-1,-1,-1];
  let best=0;
  for(let j=0;j<SIZE;j++){
    if(mask[j]!==1)continue;
    q[0]=j;mask[j]=2;let n=1;
    for(let i=0;i<n;i++){
      const k=q[i],x=k%N,y=k>>9;
      for(let d=0;d<8;d++){
        if(x+dx[d]<0||x+dx[d]>=N)continue;
        const p=k+dx[d]+dy[d]*N;
        if(mask[p]===1){mask[p]=2;q[n++]=p}
      }
    }
    // Walk the outer boundary. The selected component maximizes contour area, not pixel count.
    let x=j%N,y=j>>9,from=4,area=0;
    const edge=[];
    for(let i=0;i<n*8;i++){
      let d=from,found=false;
      for(let z=0;z<8;z++){
        d=(d+1)&7;
        if(x+dx[d]>=0&&x+dx[d]<N&&mask[(y+dy[d])*N+x+dx[d]]){found=true;break}
      }
      if(!found)break;
      edge.push([x,y]);area+=x*dy[d]-y*dx[d];
      x+=dx[d];y+=dy[d];from=(d+4)&7;
      if(y*N+x===j)break;
    }
    if(Math.abs(area)>=best&&area){best=Math.abs(area);points.length=0;for(const p of edge)points.push(p)}
  }
  if(points.length<5)return null;
  points.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  function side(ps){
    const h=[];
    for(const p of ps){
      while(h.length>1){
        const a=h[h.length-2],b=h[h.length-1];
        if((b[0]-a[0])*(p[1]-a[1])>(b[1]-a[1])*(p[0]-a[0]))break;
        h.pop();
      }
      h.push(p);
    }
    h.pop();return h;
  }
  const hull=side(points).concat(side(points.reverse()));
  let area=0;
  for(let i=0;i<hull.length;i++){
    const [x,y]=hull[i],[u,v]=hull[(i+1)%hull.length];area+=x*v-y*u;
  }
  return hull.length>=5&&area>=.36*SIZE&&area<=1.8*SIZE?hull:null;
}
// Two-stage least squares on the convex hull, first center then axes.
function fit(rows){
  const n=rows[0].length,m=Array.from({length:n},()=>new Float64Array(n+1));
  for(const r of rows)for(let i=0;i<n;i++){
    for(let j=0;j<n;j++)m[i][j]+=r[i]*r[j];
    m[i][n]+=r[i];
  }
  for(let i=0;i<n;i++){
    for(let j=i+1;j<n;j++)if(Math.abs(m[j][i])>Math.abs(m[i][i]))[m[i],m[j]]=[m[j],m[i]];
    const f=m[i][i];if(Math.abs(f)<1e-10)return null;
    for(let j=i;j<=n;j++)m[i][j]/=f;
    for(let j=0;j<n;j++)if(j!==i){
      const a=m[j][i];for(let k=i;k<=n;k++)m[j][k]-=a*m[i][k];
    }
  }
  return m.map(r=>r[n]);
}
function ellipse(h){
  if(!h)return null;
  const u=h.reduce((s,p)=>s+p[0],0)/h.length,v=h.reduce((s,p)=>s+p[1],0)/h.length;
  const xy=h.map(([x,y])=>[(x-u)/256,(y-v)/256]);
  const first=fit(xy.map(([x,y])=>[x*x,y*y,x*y,x,y]));if(!first)return null;
  const [a,b,c,d,e]=first,det=4*a*b-c*c;
  if(!(det>1e-10))return null;
  const cx=(c*e-2*b*d)/det,cy=(c*d-2*a*e)/det;
  const second=fit(xy.map(([x,y])=>[(x-cx)**2,(y-cy)**2,(x-cx)*(y-cy)]));if(!second)return null;
  const [aa,bb,cc]=second,r=Math.hypot(aa-bb,cc);
  const major=256*Math.sqrt(2/(aa+bb-r)),minor=256*Math.sqrt(2/(aa+bb+r));
  if(!(minor>0&&major<=N))return null;
  return [u+256*cx,v+256*cy,major,minor,Math.round(.5*Math.atan2(-cc,bb-aa)*180/Math.PI)];
}
function features(px,shape){
  const [cx,cy,a,b,deg]=shape,rad=Math.PI/180,cos=Math.cos(deg*rad),sin=Math.sin(deg*rad);
  const lo=new Int32Array(N).fill(N),hi=new Int32Array(N).fill(-1);
  function point(i){
    const u=a*Math.cos(i*rad),v=b*Math.sin(i*rad);
    return [cx+u*cos-v*sin,cy+u*sin+v*cos];
  }
  function add(x,y){
    if(y>=0&&y<N){lo[y]=Math.min(lo[y],x);hi[y]=Math.max(hi[y],x)}
  }
  let [x,y]=point(0);
  for(let t=5;t<=360;t+=5){
    const [u,v]=point(t),dx=u-x,dy=v-y;
    // Subpixel edge rasterization and scan-line fill.
    const horizontal=Math.abs(dx)>Math.abs(dy);
    const len=Math.abs(horizontal?dx:dy);
    const sign=(horizontal?dx:dy)>0;
    const x0=sign?x:u,y0=sign?y:v;
    for(let k=0;k<=len;k++)add(Math.round(x0+k*(sign?dx:-dx)/len),Math.round(y0+k*(sign?dy:-dy)/len));
    add(Math.round(x),Math.round(y));
    const from=Math.round(Math.min(y,v)),to=Math.round(Math.max(y,v));
    for(let j=from;j<to;j++)add(Math.round((y<v?x:u)+(j-from)*(y<v?dx:-dx)/(to-from)),j);
    x=u;y=v;
  }
  const hist=new Uint32Array(256);let count=0;
  for(let j=0;j<N;j++)for(let i=Math.max(0,lo[j]);i<=Math.min(N-1,hi[j]);i++){hist[px[j*N+i]]++;count++}
  if(!count)return null;
  const p05=quantile(hist,count,.05),p50=quantile(hist,count,.5),p95=quantile(hist,count,.95);
  return {p05,p50,p95,contrast:p95-p05};
}

// 기어 이 검사. 이 데이터의 기어는 모두 이가 60개다. 가장자리를 따라 한 바퀴 돌며 밝기가 60번 고르게 반복되는지 본다.
// 값은 모두 0~1이고, 한 바퀴의 밝기 변화 가운데 60번 반복이 차지하는 비율이다.
// 기준은 Train과 Unannotated 사진으로 정했다. 실제 기어의 최솟값은 rim 0.46, tip 0.34, inner의 최댓값은 0.05다.
export const TEETH = Object.freeze({
  count: 60,
  rim: 0.28,   // 이 중간을 지나는 원에서 이 값 이상
  tip: 0.15,   // 바깥 끝에서도 이 값 이상. 안쪽에 눈금만 있는 시계를 거른다
  inner: 0.3,  // 이 안쪽에서는 이 값 이하. 가운데까지 이어지는 방사형 무늬를 거른다
});
const STEPS=720;
const COS=Float64Array.from({length:STEPS},(_,i)=>Math.cos(2*Math.PI*i/STEPS));
const SIN=Float64Array.from({length:STEPS},(_,i)=>Math.sin(2*Math.PI*i/STEPS));

// 원 하나를 따라 읽은 밝기. 사진 밖은 0이다.
function readRing(px,cx,cy,r){
  const ring=new Float64Array(STEPS);
  for(let i=0;i<STEPS;i++){
    const x=cx+r*COS[i],y=cy+r*SIN[i],x0=Math.floor(x),y0=Math.floor(y),u=x-x0,v=y-y0,p=y0*N+x0;
    if(x0<0||y0<0||x0>=N-1||y0>=N-1)continue;
    ring[i]=(1-v)*((1-u)*px[p]+u*px[p+1])+v*((1-u)*px[p+N]+u*px[p+N+1]);
  }
  return ring;
}
// 조명 때문에 한쪽이 어두워도 이가 똑같이 세어지도록, 이 두 개 너비마다 평균과 대비를 맞춘다.
function evenOut(ring){
  const width=2*STEPS/TEETH.count,half=width/2,out=new Float64Array(STEPS);
  let sum=0,square=0;
  for(let j=-half;j<half;j++){const z=ring[(j+STEPS)%STEPS];sum+=z;square+=z*z}
  for(let i=0;i<STEPS;i++){
    const mean=sum/width;
    out[i]=(ring[i]-mean)/Math.sqrt(Math.max(0,square/width-mean*mean)+4);
    const old=ring[(i-half+STEPS)%STEPS],next=ring[(i+half)%STEPS];
    sum+=next-old;square+=next*next-old*old;
  }
  return out;
}
// 한 바퀴에 count번 반복하는 성분의 비율
function repeat(even,count){
  let a=0,b=0,energy=0;
  for(let i=0;i<STEPS;i++){
    const j=i*count%STEPS;
    a+=even[i]*COS[j];b+=even[i]*SIN[j];energy+=even[i]*even[i];
  }
  return energy?2*(a*a+b*b)/(STEPS*energy):0;
}
export function measureTeeth(px,[cx,cy,major]){
  const share=(x,y,r)=>repeat(evenOut(readRing(px,x,y,r)),TEETH.count);
  let best={rim:-1};
  const look=(x,y,r)=>{const rim=share(x,y,r);if(rim>best.rim)best={rim,x,y,r}};
  // 어두운 쪽이 빠지면 찾은 영역의 중심이 밀리므로 주변의 중심과 반지름을 훑는다.
  for(let dy=-12;dy<=12;dy+=3)for(let dx=-12;dx<=12;dx+=3)for(let r=major-28;r<=major;r+=4)look(cx+dx,cy+dy,r);
  for(const s of [2,1]){
    const {x,y,r}=best;
    for(const dr of [-s,0,s])for(const dy of [-s,0,s])for(const dx of [-s,0,s])look(x+dx,y+dy,r+dr);
  }
  const {rim,x,y,r}=best,even=evenOut(readRing(px,x,y,r));
  // 이가 20개, 30개인 기어도 60번 성분이 조금 있다. 다른 반복이 더 강하면 60개가 아니다.
  let other=0;
  for(let k=6;k<=100;k++)if(k!==TEETH.count)other=Math.max(other,repeat(even,k));
  const mean=radius=>readRing(px,x,y,radius).reduce((s,v)=>s+v,0)/STEPS;
  const outside=mean(r+26),level=outside+.4*(mean(r-20)-outside);
  let edge=24;
  while(edge>-10&&mean(r+edge)<level)edge--;
  return {rim,other,tip:share(x,y,r+edge-1),inner:share(x,y,r-28)};
}
function hasTeeth(px,shape){
  const {rim,other,tip,inner}=measureTeeth(px,shape);
  return rim>=TEETH.rim&&rim>other&&tip>=TEETH.tip&&inner<=TEETH.inner;
}
// 기어로 보이는 둥근 영역. 없으면 null
export const findRegion=px=>ellipse(hullOfLargest(segment(px)));

export function assessQuality(gray512, light) {
  if (gray512?.length !== SIZE) throw new RangeError('화질 검사는 512×512 사진만 받습니다.');
  if (!Object.hasOwn(limits, light)) throw new RangeError(`지원하지 않는 조명 번호입니다: ${light}`);
  const region = findRegion(gray512);
  const values = region && hasTeeth(gray512, region) ? features(gray512, region) : null;
  if (!values) {
    return { roi_ok: false, p05: null, p50: null, p95: null, contrast: null, hold: true,
      reasons: [{ code: 'no-gear', text: '기어를 찾지 못했습니다' }] };
  }
  const [glare, dark, contrast] = limits[light], reasons = [];
  if (values.p95 >= glare) reasons.push({ code: 'glare', text: '빛 반사가 강합니다' });
  if (values.p50 <= dark) reasons.push({ code: 'dark', text: '사진이 어둡습니다' });
  if (values.contrast <= contrast) reasons.push({ code: 'contrast', text: '명암 차이가 약합니다' });
  return { roi_ok: true, ...values, hold: reasons.length > 0, reasons };
}
