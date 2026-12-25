// logit P(missed) = curve_series(position) + X w + offset. Curve: straight pieces, knot every K answers, random walk (tau) penalty.
import * as L from './load.mjs';
export const sig=x=>x>=0?1/(1+Math.exp(-x)):Math.exp(x)/(1+Math.exp(x));
export const ll=(y,e)=>y?-Math.log1p(Math.exp(-Math.min(700,Math.max(-700,e)))):-Math.log1p(Math.exp(Math.min(700,Math.max(-700,e))));
export function prep(S,K=50){const r=L.mulberry(11);for(const s of S){const N=s.y.length,M=Math.max(2,Math.round(N/K)+1);s.N=N;s.M=M;s.k=new Int32Array(N);s.f=new Float64Array(N);for(let i=0;i<N;i++){const u=i/(N-1)*(M-1),k=Math.min(M-2,Math.floor(u));s.k[i]=k;s.f[i]=u-k;}
  s.Y=Uint8Array.from(s.y);s.fold=Uint8Array.from({length:N},()=>Math.floor(r()*5));}
 const users=[...new Set(S.map(s=>s.user))],r2=L.mulberry(12);for(let i=users.length-1;i>0;i--){const j=Math.floor(r2()*(i+1));[users[i],users[j]]=[users[j],users[i]];}const pf=new Map(users.map((u,i)=>[u,i%5]));for(const s of S)s.pf=pf.get(s.user);return S;}
const P0=1/9;
// tridiagonal solve in place: d diag, e off-diag, rhs matrix B (M x q, row major)
function tri(d,e,B,M,q){for(let k=1;k<M;k++){const m=e[k-1]/d[k-1];d[k]-=m*e[k-1];for(let c=0;c<q;c++)B[k*q+c]-=m*B[(k-1)*q+c];}
 for(let c=0;c<q;c++)B[(M-1)*q+c]/=d[M-1];for(let k=M-2;k>=0;k--)for(let c=0;c<q;c++)B[k*q+c]=(B[k*q+c]-e[k]*B[(k+1)*q+c])/d[k];}
export function chol(A,b,p){const a=Float64Array.from(A),x=Float64Array.from(b);for(let i=0;i<p;i++){for(let j=0;j<=i;j++){let s=a[i*p+j];for(let k=0;k<j;k++)s-=a[i*p+k]*a[j*p+k];if(i===j){if(s<=0)throw 'not positive '+i;a[i*p+i]=Math.sqrt(s);}else a[i*p+j]=s/a[j*p+j];}}
 for(let i=0;i<p;i++){let s=x[i];for(let k=0;k<i;k++)s-=a[i*p+k]*x[k];x[i]=s/a[i*p+i];}for(let i=p-1;i>=0;i--){let s=x[i];for(let k=i+1;k<p;k++)s-=a[k*p+i]*x[k];x[i]=s/a[i*p+i];}return x;}
export function inv(A,p){const R=new Float64Array(p*p);for(let c=0;c<p;c++){const e=new Float64Array(p);e[c]=1;const x=chol(A,e,p);for(let r=0;r<p;r++)R[r*p+c]=x[r];}return R;}
export const O={tau:.3};
// curve only. off: Float64Array offset; use(i): row used in fit. returns eta for all rows
export function curve(s,off,use,it=8){const {N,M}=s,t2=1/(O.tau*O.tau);let c=s.c0&&s.c0.length===M?Float64Array.from(s.c0):new Float64Array(M);const d=new Float64Array(M),e=new Float64Array(M),g=new Float64Array(M);
 for(let q=0;q<it;q++){d.fill(0);e.fill(0);g.fill(0);for(let i=0;i<N;i++){if(use&&!use(i))continue;const k=s.k[i],f=s.f[i],h=1-f,p=sig(c[k]*h+c[k+1]*f+off[i]),w=Math.max(1e-6,p*(1-p)),r=s.Y[i]-p;g[k]+=h*r;g[k+1]+=f*r;d[k]+=w*h*h;d[k+1]+=w*f*f;e[k]+=w*h*f;}
  d[0]+=P0;g[0]-=P0*c[0];for(let k=0;k<M-1;k++){d[k]+=t2;d[k+1]+=t2;e[k]-=t2;const z=(c[k+1]-c[k])*t2;g[k]+=z;g[k+1]-=z;}
  tri(d,e,g,M,1);let m=0;for(let k=0;k<M;k++){const st=Math.max(-3,Math.min(3,g[k]));c[k]+=st;m=Math.max(m,Math.abs(st));}if(m<1e-5)break;}
 const E=new Float64Array(N);for(let i=0;i<N;i++)E[i]=c[s.k[i]]*(1-s.f[i])+c[s.k[i]+1]*s.f[i]+off[i];return {eta:E,c};}
// 5-fold inside the series: eta for each row from a curve that never saw its fold
export function cvEta(s,off){const E=new Float64Array(s.N);for(let f=0;f<5;f++){const r=curve(s,off,i=>s.fold[i]!==f);for(let i=0;i<s.N;i++)if(s.fold[i]===f)E[i]=r.eta[i];}return E;}
export const meanLL=(s,E)=>{let a=0;for(let i=0;i<s.N;i++)a+=ll(s.Y[i],E[i]);return -a/s.N;};
// shared weights: X[s] = Float64Array N*p, off[s]; ridge: precision per weight toward prior mean w0
export function fitShared(S,X,off,p,{ridge=null,w0=null,start=null,C0=null,it=12,want=false}={}){let w=start?Float64Array.from(start):new Float64Array(p);let C=C0?C0.map(c=>Float64Array.from(c)):S.map(s=>new Float64Array(s.M));const t2=1/(O.tau*O.tau);let G,H;
 const obj=(w,C)=>{let v=0;S.forEach((s,a)=>{const x=X[a],o=off[a],c=C[a];for(let i=0;i<s.N;i++){const k=s.k[i],f=s.f[i];let z=c[k]*(1-f)+c[k+1]*f+o[i];const b=i*p;for(let j=0;j<p;j++)z+=x[b+j]*w[j];v+=ll(s.Y[i],z);}v-=.5*P0*c[0]**2;for(let k=0;k<s.M-1;k++)v-=.5*t2*(c[k+1]-c[k])**2;});for(let j=0;j<p;j++)v-=.5*(ridge?ridge[j]:1e-4)*(w[j]-(w0?w0[j]:0))**2;return v;};let cur=obj(w,C);
 for(let q=0;q<it;q++){G=new Float64Array(p);H=new Float64Array(p*p);const keep=[];
  S.forEach((s,a)=>{const {N,M}=s,x=X[a],o=off[a],c=C[a],d=new Float64Array(M),e=new Float64Array(M),B=new Float64Array(M*(p+1)),A=new Float64Array(M*p),g=new Float64Array(M);
   for(let i=0;i<N;i++){const k=s.k[i],f=s.f[i],h=1-f;let z=c[k]*h+c[k+1]*f+o[i];const b=i*p;for(let j=0;j<p;j++)z+=x[b+j]*w[j];const P=sig(z),W=Math.max(1e-6,P*(1-P)),r=s.Y[i]-P;g[k]+=h*r;g[k+1]+=f*r;d[k]+=W*h*h;d[k+1]+=W*f*f;e[k]+=W*h*f;
    for(let j=0;j<p;j++){const xj=x[b+j];if(xj===0)continue;G[j]+=r*xj;const wx=W*xj;A[k*p+j]+=wx*h;A[(k+1)*p+j]+=wx*f;for(let l=0;l<=j;l++)H[j*p+l]+=wx*x[b+l];}}
   d[0]+=P0;g[0]-=P0*c[0];for(let k=0;k<M-1;k++){d[k]+=t2;d[k+1]+=t2;e[k]-=t2;const z=(c[k+1]-c[k])*t2;g[k]+=z;g[k+1]-=z;}
   for(let k=0;k<M;k++){for(let j=0;j<p;j++)B[k*(p+1)+j]=A[k*p+j];B[k*(p+1)+p]=g[k];}tri(d,e,B,M,p+1);
   for(let k=0;k<M;k++)for(let j=0;j<p;j++){const v=A[k*p+j];if(v===0)continue;G[j]-=v*B[k*(p+1)+p];for(let l=0;l<=j;l++)H[j*p+l]-=v*B[k*(p+1)+l];}keep.push(B);});
  for(let j=0;j<p;j++){for(let l=0;l<j;l++)H[l*p+j]=H[j*p+l];const R=ridge?ridge[j]:1e-4;H[j*p+j]+=R;G[j]-=R*(w[j]-(w0?w0[j]:0));}
  const dw=chol(H,G,p);const dC=S.map((s,a)=>{const B=keep[a],D=new Float64Array(s.M);for(let k=0;k<s.M;k++){let v=B[k*(p+1)+p];for(let j=0;j<p;j++)v-=B[k*(p+1)+j]*dw[j];D[k]=v;}return D;});
  let st=1,ok=false;for(let t=0;t<12;t++,st/=2){const w2=w.map((z,j)=>z+st*dw[j]),C2=C.map((c,a)=>c.map((z,k)=>z+st*dC[a][k]));const o=obj(w2,C2);if(o>=cur-1e-9){ok=o-cur>1e-4;w=w2;C=C2;cur=o;break;}}
  if(!ok)break;}
 return want?{w,H,C}:{w,H};}
export const design=(S,fs)=>S.map(s=>{const p=fs.length,x=new Float64Array(s.N*p);for(let i=0;i<s.N;i++){const w=L.words[s.word[i]];for(let j=0;j<p;j++)x[i*p+j]=fs[j](w);}return x;});
export const lin=(s,x,w)=>{const p=w.length,o=new Float64Array(s.N);for(let i=0;i<s.N;i++){let z=0;for(let j=0;j<p;j++)z+=x[i*p+j]*w[j];o[i]=z;}return o;};
export function auc(s,v,win=200){let a=0,n=0;const N=s.N;for(let i=0;i<N;i++)for(let j=i+1;j<N&&s.seq[j]-s.seq[i]<=win;j++){if(s.Y[i]===s.Y[j])continue;const d=(v[i]-v[j])*(s.Y[i]?1:-1);a+=d>0?1:d===0?.5:0;n++;}return n>=200?a/n:NaN;}
export const PP=(S,v)=>[...L.perPerson(S,v).values()];
