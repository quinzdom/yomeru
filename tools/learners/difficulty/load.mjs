// What makes a word hard for real learners: the scripts behind research/learners_difficulty.md (2026-12-23). Node 24, no packages, no network.
// Reads data/local/learners/learners.sqlite, data/build/words.json (must be the list the table was built from), data/build/RATED and the JLPT list (TMP below).
// Results are written to the current folder, so run from an empty temporary one:  T=/Users/yuta/Documents/yomeru/tools/learners/difficulty
//   Q1 which column     node $T/q1auc.mjs ; node $T/q1ll.mjs
//   Q2 best mix         node $T/q2.mjs ; for f in 0 1 2 3 4; do node $T/q2crowd.mjs $f; done; node $T/sum.mjs crowd [b file]     (file: only decks whose front is known)
//   Q3 own weights      node $T/q3.mjs 1 ; node $T/q3sum.mjs 1 [file]
//   Q5 spreads, curve   for f in 0 1 2 3 4 5; do node $T/q5a.mjs $f; done; node $T/q5shape.mjs ; node $T/q5jack.mjs b|mix [file] ; node $T/q5decks.mjs
//   Q4 kanji links      node $T/q4.mjs [file]     (needs the q5_*.json of q5a.mjs)
// q2, q3, q4, q5a 5, q5jack take 20 to 120 s of processor time each: put tools/heavy.sh in front.  model.mjs: date curve + weights; crowd.mjs: also a difficulty per word and a steepness per person.
import fs from 'node:fs'; import { DatabaseSync } from 'node:sqlite'; import crypto from 'node:crypto';
export const ROOT='/Users/yuta/Documents/yomeru/', TMP='/private/tmp/claude-501/s/011021304471/scratchpad/';
const buf=fs.readFileSync(ROOT+'data/build/words.json'); export const wordsHash=crypto.createHash('sha256').update(buf).digest('hex').slice(0,16);
const W=JSON.parse(buf).words, R=JSON.parse(fs.readFileSync(ROOT+'data/build/RATED'));
const old=R.formula.b; if(old.length!==W.length) throw 'RATED does not fit';
const isK=c=>/[\u3400-\u9fff々〆]/.test(c), hira=s=>s.replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96));
// JLPT by spelling + reading, spelling alone when unambiguous
const J=new Map(),J1=new Map(); for(const l of fs.readFileSync(TMP+'jevlist/jlpt.tsv','utf8').split('\n')){const f=l.split('\t'); if(f.length<4)continue; const n=+f[3]; if(!n)continue; const k=f[1]+'|'+hira(f[2]); if(!J.has(k)||J.get(k)<n)J.set(k,n); (J1.get(f[1])||J1.set(f[1],new Set()).get(f[1])).add(n);}
export const words=W.map((w,i)=>{const ks=[...w.w].filter(isK), on=w.comps.filter(c=>/:[ァ-ヶー]+$/.test(c)).length;
 let j=J.get(w.w+'|'+hira(w.r)); if(j===undefined){const s=J1.get(w.w); if(s&&s.size===1)j=[...s][0];}
 return {i,id:w.id,w:w.w,r:w.r,b:w.b,b0:old[i],bs:w.bs,lv:w.lv,z:w.z,rank:w.rank,t:w.x.t,tk:w.x.t!==0,g:w.x.g,gk:w.x.g!==0,kg:w.x.kg,kf:w.x.kf,xz:w.x.z,jl:j?6-j:0,nk:ks.length,uk:[...new Set(ks)],comps:w.comps,on:w.comps.length?on/w.comps.length:NaN,origin:w.origin,len:[...w.r].length,adult:!!w.adult,pos:w.pos};});
const byId=new Map(words.map(w=>[w.id,w.i]));
const db=new DatabaseSync(ROOT+'data/local/learners/learners.sqlite',{readOnly:true});
const meta=Object.fromEntries(db.prepare('select key,value from meta').all().map(r=>[r.key,r.value])); if(!meta.words_json_sha256.startsWith(wordsHash)) throw 'table was built from another words.json';
export const people=db.prepare('select p.user,use_first,use_memory,again_first,n_first from person p').all();
export function answers(where='use_first=1'){ // rows in order of study
 const q=db.prepare(`select f.user,f.word_id,f.spelling,f.deck,f.seq,m.seq_all,f.day,f.rating,f.ms,m.card_id,m.pos_in_deck,m.new_today,d.basis from first f join first_more m on m.rowid=f.rowid join person p on p.user=f.user
  left join person_deck d on d.user=f.user and d.deck=f.deck where ${where} and f.test='read' and f.word_id is not null and m.met_before=0 order by f.user,m.seq_all`);
 const S=new Map(); let drop=0;
 for(const r of q.iterate()){const i=byId.get(r.word_id); if(i===undefined||words[i].w!==r.spelling){drop++;continue;} const k=r.user+'/'+r.deck; let s=S.get(k); if(!s)S.set(k,s={user:r.user,deck:r.deck,basis:r.basis,word:[],y:[],seq:[],day:[],rating:[],ms:[],card:[],pos:[],nt:[]});
  s.word.push(i); s.y.push(r.rating===1?1:0); s.seq.push(r.seq_all); s.day.push(r.day); s.rating.push(r.rating); s.ms.push(r.ms); s.card.push(r.card_id); s.pos.push(r.pos_in_deck); s.nt.push(r.new_today);}
 return {series:[...S.values()],drop};}
export const keep=s=>{const m=s.y.reduce((a,b)=>a+b,0); return s.y.length>=150&&m>=20&&s.y.length-m>=20;};
// people-level mean and 90% range by resampling people
export function mulberry(a){return()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
export function range(v,B=2000,seed=1){v=v.filter(Number.isFinite);const n=v.length,r=mulberry(seed),m=[];const mean=v.reduce((a,b)=>a+b,0)/n;for(let k=0;k<B;k++){let s=0;for(let i=0;i<n;i++)s+=v[Math.floor(r()*n)];m.push(s/n);}m.sort((a,b)=>a-b);return {mean,lo:m[Math.floor(.05*B)],hi:m[Math.floor(.95*B)],n};}
export const fmt=(o,d=3)=>`${o.mean.toFixed(d)} [${o.lo.toFixed(d)}, ${o.hi.toFixed(d)}] n=${o.n}`;
export function perPerson(series,val){const P=new Map();series.forEach((s,k)=>{const v=val[k];if(!Number.isFinite(v))return;const p=P.get(s.user)||[0,0];p[0]+=v*s.y.length;p[1]+=s.y.length;P.set(s.user,p);});return new Map([...P].map(([u,p])=>[u,p[0]/p[1]]));}
