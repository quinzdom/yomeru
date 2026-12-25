import * as L from './load.mjs';import * as M from './model.mjs';import {F} from './feats.mjs';
// population weights + a difficulty per word v ~ N(0, sv^2) + (optional) steepness per person a ~ N(1, sa^2). Block by block; variances by EM.
export const MIX=['b','loanword','JLPT','teachers','school','gradeKanji','kanaWago','kango','verb','length'];
export function fitCrowd(S,fs,{steep=true,words=true,rounds=25,svBy=null,sv0=.8,sa0=.35}={}){const p=fs.length,X=M.design(S,fs),nW=L.words.length;const v=new Float64Array(nW),pv=new Float64Array(nW);const kinds=svBy?[...new Set(L.words.map(svBy))]:['all'],kind=svBy?L.words.map(x=>kinds.indexOf(svBy(x))):new Uint8Array(nW);let sv=kinds.map(()=>words?sv0:0),sa=steep?sa0:0;
 const users=[...new Set(S.map(s=>s.user))],a=new Map(users.map(u=>[u,1])),cnt=new Int32Array(nW);for(const s of S)for(const i of s.word)cnt[i]++;let w=new Float64Array(p),C;const byU=new Map(users.map(u=>[u,S.map((_,k)=>k).filter(k=>S[k].user===u)]));
 for(let q=0;q<rounds;q++){ // 1 weights and curves, with the person's steepness multiplying the columns
  const Xa=S.map((s,k)=>{const t=a.get(s.user);return t===1?X[k]:X[k].map(z=>z*t);}),off=S.map(s=>{const t=a.get(s.user);return Float64Array.from(s.word,i=>v[i]*t);});
  const r=M.fitShared(S,Xa,off,p,{ridge:new Float64Array(p).fill(.5),start:w,C0:C,it:q<1?12:3,want:true});w=r.w;C=r.C;S.forEach((s,k)=>s.c0=C[k]);
  const base=S.map((s,k)=>M.lin(s,X[k],w));
  if(words){for(let t=0;t<3;t++){const g=new Float64Array(nW),h=new Float64Array(nW);S.forEach((s,k)=>{const c=C[k],A=a.get(s.user);for(let i=0;i<s.N;i++){const j=s.word[i],z=c[s.k[i]]*(1-s.f[i])+c[s.k[i]+1]*s.f[i]+A*(base[k][i]+v[j]),P=M.sig(z);g[j]+=A*(s.Y[i]-P);h[j]+=A*A*P*(1-P);}});
    for(let j=0;j<nW;j++)if(cnt[j]){const T=1/sv[kind[j]]**2;pv[j]=1/(h[j]+T);v[j]+=Math.max(-1,Math.min(1,(g[j]-T*v[j])*pv[j]));}}
   // exact joint move: total difficulty of each word stays, its split between columns and word part is redone by least squares over words
   {const Q=p+1,A=new Float64Array(Q*Q),bb=new Float64Array(Q),xw=new Float64Array(Q);for(let j=0;j<nW;j++)if(cnt[j]){const W=L.words[j],T=1/sv[kind[j]]**2;for(let l=0;l<p;l++)xw[l]=fs[l](W);xw[p]=1;for(let l=0;l<Q;l++){bb[l]+=T*xw[l]*v[j];for(let m=0;m<Q;m++)A[l*Q+m]+=T*xw[l]*xw[m];}}
    for(let l=0;l<Q;l++)A[l*Q+l]+=1e-6;const dw=M.chol(A,bb,Q);for(let j=0;j<nW;j++)if(cnt[j]){let z=dw[p];for(let l=0;l<p;l++)z+=fs[l](L.words[j])*dw[l];v[j]-=z;}
    w=w.map((z,l)=>z+dw[l]);S.forEach((s,k)=>{const A=a.get(s.user);C[k]=C[k].map(z=>z+A*dw[p]);for(let i=0;i<s.N;i++)base[k][i]=0;const nb=M.lin(s,X[k],w);base[k].set(nb);});}
   sv=kinds.map((_,kk)=>{let s=0,n=0;for(let j=0;j<nW;j++)if(cnt[j]&&kind[j]===kk){s+=v[j]**2+pv[j];n++;}return n?Math.sqrt(s/n):sv0;});}
  if(steep){let ss=0;const T=1/sa**2;for(const u of users){const ks=byU.get(u),es=ks.map(k=>Float64Array.from({length:S[k].N},(_,i)=>base[k][i]+v[S[k].word[i]]));
    const R=M.fitShared(ks.map(k=>S[k]),es,ks.map(k=>new Float64Array(S[k].N)),1,{ridge:[T],w0:[1],start:[a.get(u)],C0:ks.map(k=>C[k]),it:q<3?6:3,want:true});ks.forEach((k,i)=>C[k]=R.C[i]);a.set(u,R.w[0]);ss+=(R.w[0]-1)**2+1/R.H[0];}sa=Math.sqrt(ss/users.length);
   const m=users.reduce((x,u)=>x+a.get(u),0)/users.length;for(const u of users)a.set(u,a.get(u)/m);w=w.map(z=>z*m);for(let j=0;j<nW;j++)v[j]*=m;}
 if(process.env.TRACE&&q%5===4)console.log(q,[...w].map(z=>z.toFixed(3)).join(' '),'sv',sv.map(z=>z.toFixed(3)).join(' '),'sa',sa.toFixed(3));}
 return {w,v,pv,cnt,a,sv:Object.fromEntries(kinds.map((k,i)=>[k,sv[i]])),sa,X,C};}
// slope of the outcome on eta with the date curve eliminated: score and information at steepness A
export function gram1(s,eta,c,A){const m=s.M,t2=1/(M.O.tau**2),d=new Float64Array(m),e=new Float64Array(m),q=new Float64Array(m);let g=0,h=0;for(let i=0;i<s.N;i++){const k=s.k[i],f=s.f[i],u=1-f,P=M.sig(c[k]*u+c[k+1]*f+A*eta[i]),W=Math.max(1e-6,P*(1-P)),x=eta[i];g+=(s.Y[i]-P)*x;h+=W*x*x;d[k]+=W*u*u;d[k+1]+=W*f*f;e[k]+=W*u*f;q[k]+=W*u*x;q[k+1]+=W*f*x;}
 d[0]+=1/9;for(let k=0;k<m-1;k++){d[k]+=t2;d[k+1]+=t2;e[k]-=t2;}const b=Float64Array.from(q);for(let k=1;k<m;k++){const r=e[k-1]/d[k-1];d[k]-=r*e[k-1];b[k]-=r*b[k-1];}b[m-1]/=d[m-1];for(let k=m-2;k>=0;k--)b[k]=(b[k]-e[k]*b[k+1])/d[k];for(let k=0;k<m;k++)h-=q[k]*b[k];return [g,h];}
