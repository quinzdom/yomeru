import * as L from './load.mjs';import * as M from './model.mjs';import {F} from './feats.mjs';import {fitCrowd,MIX} from './crowd.mjs';import fs from 'node:fs';
M.O.tau=.7;const f=+process.argv[2];const S=M.prep(L.answers().series.filter(L.keep));const out={};const tr=S.filter(s=>s.pf!==f),te=S.filter(s=>s.pf===f);
const sets={b:['b'],mix:MIX,short3:['b','loanword','JLPT'],short4:['b','loanword','JLPT','teachers'],short5:['b','loanword','JLPT','teachers','gradeKanji'],'b+loan':['b','loanword'],'nothing':[]};
const put=(n,s,o)=>{const E=M.cvEta(s,o);(out[n]??=[]).push({user:s.user,deck:s.deck,basis:s.basis,n:s.N,ll:M.meanLL(s,E),auc:M.auc(s,o)});};
for(const s of te)put('date',s,new Float64Array(s.N));
for(const [n,set] of Object.entries(sets)){const g=set.flatMap(k=>F[k]);if(g.length){const X=M.design(tr,g),z=tr.map(s=>new Float64Array(s.N));const {w}=M.fitShared(tr,X,z,g.length,{ridge:new Float64Array(g.length).fill(.5)});const Y=M.design(te,g);te.forEach((s,k)=>put(n,s,M.lin(s,Y[k],w)));}
 if(['b','mix','nothing','short4'].includes(n)){const gg=g.length?g:[x=>0];for(const s of S)s.c0=null;const r=fitCrowd(tr,gg,{steep:false,rounds:20});for(const s of S)s.c0=null;const Y=M.design(te,gg);te.forEach((s,k)=>{const o=M.lin(s,Y[k],r.w);for(let i=0;i<s.N;i++)o[i]+=r.v[s.word[i]];put(n+' + others',s,o);});console.log(f,n,'sd per word',r.sv.all.toFixed(3),'weights',[...r.w].map(x=>x.toFixed(3)).join(' '));}}
fs.writeFileSync('crowd_'+f+'.json',JSON.stringify(out));
