import * as L from './load.mjs';import * as M from './model.mjs';import {F} from './feats.mjs';import {gram,sub} from './gram.mjs';
M.O.tau=.7;const only=process.argv[2]||'all';const S=M.prep(L.answers().series.filter(L.keep));if(only==='file')for(let i=S.length-1;i>=0;i--)if(S[i].basis!=='file')S.splice(i,1);
const names=Object.keys(F),fs=[],col={};for(const n of names){col[n]=[];for(const f of F[n]){col[n].push(fs.length);fs.push(f);}}const p=fs.length;const X=M.design(S,fs),zero=S.map(s=>new Float64Array(s.N));
const pick=(x,s,ix)=>{const q=ix.length,o=new Float64Array(s.N*q);for(let i=0;i<s.N;i++)for(let j=0;j<q;j++)o[i*q+j]=x[i*p+ix[j]];return o;};
const RID=.5; // weak pull to zero, in units of the columns
export function select(idx,log){ // greedy inside these series (indices)
 const users=[...new Set(idx.map(k=>S[k].user))].sort((a,b)=>a-b),r=L.mulberry(5);for(let i=users.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[users[i],users[j]]=[users[j],users[i]];}const inner=new Map(users.map((u,i)=>[u,i%5]));
 let sel=['b'],trace=[];for(;;){const ix=sel.flatMap(n=>col[n]),sx=idx.map(k=>pick(X[k],S[k],ix)),ss=idx.map(k=>S[k]);const {w,C}=M.fitShared(ss,sx,idx.map(k=>zero[k]),ix.length,{ridge:new Float64Array(ix.length).fill(RID),want:true});
  const gr=ss.map((s,a)=>{const o=M.lin(s,sx[a],w),c=C[a];for(let i=0;i<s.N;i++)o[i]+=c[s.k[i]]*(1-s.f[i])+c[s.k[i]+1]*s.f[i];return gram(s,X[idx[a]],p,o);});
  const wAll=new Float64Array(p);ix.forEach((j,a)=>wAll[j]=w[a]);
  const evalSet=set=>{const jx=set.flatMap(n=>col[n]),q=jx.length,gain=[];for(let f=0;f<5;f++){const A=new Float64Array(q*q),g=new Float64Array(q);ss.forEach((s,a)=>{if(inner.get(s.user)===f)return;const G=sub(gr[a].G,p,jx);for(let i=0;i<q*q;i++)A[i]+=G[i];for(let i=0;i<q;i++)g[i]+=gr[a].h[jx[i]];});for(let i=0;i<q;i++){A[i*q+i]+=RID;g[i]-=RID*wAll[jx[i]];}const d=M.chol(A,g,q);
    ss.forEach((s,a)=>{if(inner.get(s.user)!==f)return;const G=sub(gr[a].G,p,jx);let v=0;for(let i=0;i<q;i++){v+=d[i]*gr[a].h[jx[i]];for(let j=0;j<q;j++)v-=.5*d[i]*G[i*q+j]*d[j];}gain[a]=v/s.N;});}return gain;};
  const b0=evalSet(sel);let best=null;for(const n of names)if(!sel.includes(n)){const g=evalSet([...sel,n]);const d=M.PP(ss,g.map((v,a)=>v-b0[a])),m=d.reduce((a,b)=>a+b,0)/d.length,se=Math.sqrt(d.reduce((a,b)=>a+(b-m)**2,0)/d.length/d.length);if(!best||m>best.m)best={n,m,se};}
  trace.push(best.n+' '+best.m.toFixed(5)+' (se '+best.se.toFixed(5)+')');if(best.m<best.se||best.m<=0||sel.length>12)break;sel.push(best.n);}
 if(log)console.log(log,trace.join(' > '));return sel;}
const res={date:[],b:[],mix:[],'b+loanword':[]},au={b:[],mix:[],'b+loanword':[]};
for(let f=0;f<5;f++){const tr=S.map((s,k)=>k).filter(k=>S[k].pf!==f),te=S.map((s,k)=>k).filter(k=>S[k].pf===f);const sel=select(tr,'fold '+f);
 for(const [name,set] of [['b',['b']],['b+loanword',['b','loanword']],['mix',sel]]){const ix=set.flatMap(n=>col[n]);const {w}=M.fitShared(tr.map(k=>S[k]),tr.map(k=>pick(X[k],S[k],ix)),tr.map(k=>zero[k]),ix.length,{ridge:new Float64Array(ix.length).fill(RID)});
  for(const k of te){const o=M.lin(S[k],pick(X[k],S[k],ix),w);res[name][k]=M.meanLL(S[k],M.cvEta(S[k],o));au[name][k]=M.auc(S[k],o);}}
 for(const k of te)res.date[k]=M.meanLL(S[k],M.cvEta(S[k],zero[k]));}
for(const n of Object.keys(res))console.log(n.padEnd(12),'log loss',L.fmt(L.range(M.PP(S,res[n])),4),n!=='date'?' AUC '+L.fmt(L.range(M.PP(S,au[n]))):'',n!=='date'?' minus b: ll '+L.fmt(L.range(M.PP(S,res[n].map((v,k)=>v-res.b[k]))),4)+' auc '+L.fmt(L.range(M.PP(S,au[n].map((v,k)=>v-au.b[k])))):'');
const sel=select(S.map((s,k)=>k),'ALL PEOPLE');const ix=sel.flatMap(n=>col[n]),sx=S.map((s,k)=>pick(X[k],s,ix)),q=ix.length;const {w,C}=M.fitShared(S,sx,zero,q,{ridge:new Float64Array(q).fill(RID),want:true});
const gr=S.map((s,a)=>{const o=M.lin(s,sx[a],w),c=C[a];for(let i=0;i<s.N;i++)o[i]+=c[s.k[i]]*(1-s.f[i])+c[s.k[i]+1]*s.f[i];return gram(s,sx[a],q,o);});
const us=[...new Set(S.map(s=>s.user))],by=new Map(us.map(u=>[u,S.map((s,k)=>k).filter(k=>S[k].user===u)])),r=L.mulberry(9),B=[];for(let t=0;t<1000;t++){const A=new Float64Array(q*q),g=new Float64Array(q);for(let i=0;i<us.length;i++)for(const k of by.get(us[Math.floor(r()*us.length)])){for(let j=0;j<q*q;j++)A[j]+=gr[k].G[j];for(let j=0;j<q;j++)g[j]+=gr[k].h[j];}for(let j=0;j<q;j++){A[j*q+j]+=RID;g[j]-=RID*w[j];}B.push(M.chol(A,g,q));}
let c=0;for(const n of sel)for(const _ of F[n]){const v=B.map(b=>w[c]+b[c]).sort((a,b)=>a-b);console.log('  weight',n,w[c].toFixed(3),'['+v[50].toFixed(3)+', '+v[949].toFixed(3)+']');c++;}
