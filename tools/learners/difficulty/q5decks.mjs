// is a word's own difficulty (after b) the same in another deck? correlation of the word part learned from separate people on separate decks, corrected for noise
import * as L from './load.mjs';import * as M from './model.mjs';import {F} from './feats.mjs';import {fitCrowd,MIX} from './crowd.mjs';M.O.tau=.7;
const S=M.prep(L.answers().series.filter(L.keep));const fit=(T,g)=>{for(const s of T)s.c0=null;return fitCrowd(T,g,{steep:false,rounds:15});};
const rho=(t,A,B)=>{const u=new Set(A.map(s=>s.user));B=B.filter(s=>!u.has(s.user));for(const [n,g] of [['b',F.b],['mix',MIX.flatMap(k=>F[k])]]){const x=fit(A,g),y=fit(B,g),p=x.sv.all,q=y.sv.all,J=[...x.cnt.keys()].filter(j=>x.cnt[j]>=3&&y.cnt[j]>=3),R=L.mulberry(4);const one=J=>{let a=0,b=0,mx=0,my=0,wx=0;for(const j of J){mx+=x.v[j];my+=y.v[j];}mx/=J.length;my/=J.length;for(const j of J){a+=(x.v[j]-mx)*(y.v[j]-my);b+=p*q*(1-x.pv[j]/p**2)*(1-y.pv[j]/q**2);}return a/b;};
  const o=[];for(let i=0;i<500;i++)o.push(one(J.map(()=>J[Math.floor(R()*J.length)])));o.sort((a,b)=>a-b);console.log(t.padEnd(40),n.padEnd(4),'people',new Set(A.map(s=>s.user)).size,new Set(B.map(s=>s.user)).size,'words',J.length,'sd',p.toFixed(2),q.toFixed(2),'correlation',one(J).toFixed(2),'['+o[25].toFixed(2)+', '+o[474].toFixed(2)+'] (words resampled)');}};
const D=n=>S.filter(s=>s.deck.startsWith(n));const big=D('core2k6k'),us=[...new Set(big.map(s=>s.user))];
rho('6k deck, two halves of its people',big.filter(s=>us.indexOf(s.user)%2),big.filter(s=>!(us.indexOf(s.user)%2)));
rho('6k deck against core 2000',big,D('core2000'));
rho('6k and core 2000 against 2.3k',S.filter(s=>/^core2k6k|^core2000/.test(s.deck)),D('core2.3k'));
