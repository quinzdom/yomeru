import * as M from './model.mjs';import {gram} from './gram.mjs';
// population weights and the spread of each weight between people (diagonal, EM on the second-order picture around the population fit)
export function population(tr,fs){const p=fs.length,X=M.design(tr,fs),z=tr.map(s=>new Float64Array(s.N));const {w,C}=M.fitShared(tr,X,z,p,{ridge:new Float64Array(p).fill(.5),want:true});
 const U=new Map();tr.forEach((s,a)=>{const o=M.lin(s,X[a],w),c=C[a];for(let i=0;i<s.N;i++)o[i]+=c[s.k[i]]*(1-s.f[i])+c[s.k[i]+1]*s.f[i];const g=gram(s,X[a],p,o);const u=U.get(s.user);if(!u)U.set(s.user,g);else{for(let j=0;j<p*p;j++)u.G[j]+=g.G[j];for(let j=0;j<p;j++)u.h[j]+=g.h[j];}});
 let D=new Float64Array(p).fill(.09);const n=U.size;for(let q=0;q<400;q++){const E=new Float64Array(p);for(const {G,h} of U.values()){const A=Float64Array.from(G);for(let j=0;j<p;j++)A[j*p+j]+=1/D[j];const V=M.inv(A,p);for(let j=0;j<p;j++){let d=0;for(let l=0;l<p;l++)d+=V[j*p+l]*h[l];E[j]+=d*d+V[j*p+j];}}let m=0;for(let j=0;j<p;j++){const v=Math.max(1e-6,E[j]/n);m=Math.max(m,Math.abs(Math.log(v/D[j])));D[j]=v;}if(m<1e-3)break;}
 return {w,D};}
