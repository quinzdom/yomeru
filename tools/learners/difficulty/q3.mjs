// Q3 own weights after n answers. node q3.mjs [seed]   Everything about "people in general" (weights, spread between people) comes from the other 4/5 of the people.
import * as L from './load.mjs';import * as M from './model.mjs';import {F} from './feats.mjs';import {MIX} from './crowd.mjs';import {gram} from './gram.mjs';import {population} from './people.mjs';import fs from 'node:fs';M.O.tau=.7;
const S=M.prep(L.answers().series.filter(L.keep));const names=[...MIX,'rareKanji','frequency'],mixF=names.flatMap(k=>F[k]),lab=names.flatMap(k=>F[k].map((_,i)=>k+(i?' (missing)':'')));const NS=[20,60,200,1000];
const cutS=(s,ix)=>({user:s.user,N:ix.length,M:s.M,k:Int32Array.from(ix,i=>s.k[i]),f:Float64Array.from(ix,i=>s.f[i]),Y:Uint8Array.from(ix,i=>s.Y[i])});
const pickR=(x,p,ix)=>{const o=new Float64Array(ix.length*p);ix.forEach((i,a)=>{for(let j=0;j<p;j++)o[a*p+j]=x[i*p+j];});return o;};
// steepness of a finished score: spread of its multiplier between people
function steep(tr,fs,w){const X=tr.map((s,a)=>M.lin(s,M.design([s],fs)[0],w));const U=new Map();tr.forEach((s,a)=>{const r=M.curve(s,X[a]);const g=gram(s,X[a],1,r.eta);const u=U.get(s.user)||{G:0,h:0};u.G+=g.G[0];u.h+=g.h[0];U.set(s.user,u);});let D=.1;for(let q=0;q<300;q++){let e=0;for(const u of U.values()){const v=1/(u.G+1/D);e+=(v*u.h)**2+v;}D=e/U.size;}return D;}
const online=(s,c0,P0,score,from,to)=>{let c=c0,P=P0;const q=M.O.tau**2/50,E=new Float64Array(to-from);for(let i=from;i<to;i++){P+=q;const z=c+score[i],p=M.sig(z);E[i-from]=z;const V=1/(1/P+p*(1-p));c+=V*(s.Y[i]-p);P=V;}return E;};
const seed=+(process.argv[2]||1),rng=L.mulberry(100+seed),out=[],spread=[];
for(let f=0;f<5;f++){const tr=S.filter(s=>s.pf!==f),te=S.filter(s=>s.pf===f);const pm=population(tr,mixF),pb=population(tr,F.b),sm=steep(tr,mixF,pm.w),sb=steep(tr,F.b,pb.w);spread.push({w:[...pm.w],D:[...pm.D].map(Math.sqrt),b:pb.w[0],Db:Math.sqrt(pb.D[0]),sm:Math.sqrt(sm),sb:Math.sqrt(sb)});
 for(const s of te){const X=M.design([s],mixF)[0],p=mixF.length,mix=M.lin(s,X,pm.w),b=M.lin(s,M.design([s],F.b)[0],pb.w);const zero=ix=>[new Float64Array(ix.length)];
  // rivals: score after learning from rows ix; returns full-length score and the curve
  const learn=(kind,ix)=>{const t=cutS(s,ix);if(kind==='b'||kind==='mix'){const o=kind==='b'?b:mix;const c=M.curve(t,Float64Array.from(ix,i=>o[i])).c;return {o,c};}
   if(kind==='b steep'||kind==='mix steep'){const o=kind==='b steep'?b:mix,D=kind==='b steep'?sb:sm;const r=M.fitShared([t],[Float64Array.from(ix,i=>o[i])],zero(ix),1,{ridge:[1/D],w0:[1],start:[1],it:25,want:true});return {o:o.map(z=>z*r.w[0]),c:r.C[0]};}
   if(kind==='mix few'){const cs=['loanword','kanaWago','gradeKanji'].map(n=>lab.indexOf(n)),q=4,Z=new Float64Array(s.N*q);for(let i=0;i<s.N;i++){Z[i*q]=mix[i];cs.forEach((c,a)=>Z[i*q+1+a]=X[i*p+c]);}const r=M.fitShared([t],[pickR(Z,q,ix)],zero(ix),q,{ridge:[1/sm,...cs.map(c=>1/pm.D[c])],w0:[1,0,0,0],start:[1,0,0,0],it:25,want:true});return {o:M.lin(s,Z,r.w),c:r.C[0]};}
   const r=M.fitShared([t],[pickR(X,p,ix)],zero(ix),p,{ridge:Array.from(pm.D,v=>1/v),w0:pm.w,start:pm.w,it:25,want:true});return {o:M.lin(s,X,r.w),c:r.C[0]};};
  const kinds=['b','b steep','mix','mix steep','mix few','mix own'];
  for(const n of NS){ // in order: first n, then the next 200
   if(s.N>=n+200)for(const k of kinds){const r=learn(k,[...Array(n).keys()]);const i=n-1,c0=r.c[s.k[i]]*(1-s.f[i])+r.c[s.k[i]+1]*s.f[i];const E=online(s,c0,.1,r.o,n,n+200);let v=0;for(let i=0;i<200;i++)v-=M.ll(s.Y[n+i],E[i])/200;
     const t={N:200,Y:s.Y.slice(n,n+200),seq:s.seq.slice(n,n+200)};out.push({v:1,n,k,user:s.user,basis:s.basis,N:200,ll:v,auc:M.auc(t,r.o.slice(n,n+200))});}
   // spread over the whole history, tested on the rest
   if(s.N>=n+100){const all=[...Array(s.N).keys()];for(let i=0;i<n;i++){const j=i+Math.floor(rng()*(s.N-i));[all[i],all[j]]=[all[j],all[i]];}const A=all.slice(0,n).sort((x,y)=>x-y),B=all.slice(n).sort((x,y)=>x-y),t=cutS(s,B);t.fold=Uint8Array.from(B,i=>s.fold[i]);t.seq=B.map(i=>s.seq[i]);
    for(const k of kinds){const r=learn(k,A);const o=Float64Array.from(B,i=>r.o[i]);out.push({v:2,n,k,user:s.user,basis:s.basis,N:B.length,ll:M.meanLL(t,M.cvEta(t,o)),auc:M.auc(t,o)});}}}}}
fs.writeFileSync('q3_'+seed+'.json',JSON.stringify({out,spread,lab}));
