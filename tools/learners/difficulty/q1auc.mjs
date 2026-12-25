import * as L from './load.mjs'; const {words:W}=L;
const S=L.answers().series.filter(L.keep);
export const cols={b:x=>x.b,'b old':x=>x.b0,frequency:x=>-x.z,rank:x=>x.rank,teachers:x=>x.tk?x.t:NaN,JLPT:x=>x.jl||NaN,'school year of word':x=>x.gk?x.g:NaN,'grade of hardest kanji':x=>x.nk?x.kg:NaN,'rarest kanji':x=>x.nk?x.kf:NaN,'grade of hardest kanji (kana words = average)':x=>x.kg,'rarest kanji (kana words = average)':x=>x.kf,'number of kanji':x=>x.nk,'share of on readings':x=>x.on,kango:x=>+(x.origin==='kango'),gairaigo:x=>+(x.origin==='gairaigo'),'length of reading':x=>x.len};
// pairs (missed, not missed) of one series at most win new cards apart; both values known. returns [share right for column, share right for b on the same pairs, pairs]
function auc(s,v,vb,win){let a=0,b=0,n=0;const N=s.y.length;for(let i=0;i<N;i++){const vi=v[i];if(vi!==vi)continue;for(let j=i+1;j<N&&s.seq[j]-s.seq[i]<=win;j++){if(s.y[i]===s.y[j])continue;const vj=v[j];if(vj!==vj)continue;const sg=s.y[i]?1:-1,d=(vi-vj)*sg,e=(vb[i]-vb[j])*sg;a+=d>0?1:d===0?.5:0;b+=e>0?1:e===0?.5:0;n++;}}return n>=200?[a/n,b/n,n]:[NaN,NaN,n];}
const share=S.map(s=>s.y.reduce((a,b)=>a+b,0)/s.y.length);
function table(S,win,names){const out=[];const vb=S.map(s=>Float64Array.from(s.word,i=>W[i].b));
 {const r=S.map((s,k)=>auc(s,Float64Array.from(s.seq),vb[k],win)[0]);out.push(['date alone',L.fmt(L.range([...L.perPerson(S,r).values()]))]);}
 for(const c of names){const r=S.map((s,k)=>auc(s,Float64Array.from(s.word,i=>cols[c](W[i])),vb[k],win));
  const p=[...L.perPerson(S,r.map(x=>x[0])).values()],q=[...L.perPerson(S,r.map(x=>x[1])).values()],d=[...L.perPerson(S,r.map(x=>x[0]-x[1])).values()];
  out.push([c,L.fmt(L.range(p)),'b same pairs '+L.range(q).mean.toFixed(3),'minus b '+L.fmt(L.range(d)),'people above b '+d.filter(x=>x>0).length+'/'+d.length]);}
 return out;}
const pr=(t,o)=>{console.log('\n'+t);for(const r of o)console.log(r.join(' | '));};
const all=Object.keys(cols);
pr('window 200, all',table(S,200,all));
pr('window 50, all',table(S,50,['b','b old','frequency','teachers','JLPT','rarest kanji','grade of hardest kanji']));
const F=S.filter(s=>s.basis==='file');pr('window 200, decks with a known front ('+F.length+' series)',table(F,200,['b','b old','frequency','teachers','JLPT','rarest kanji','grade of hardest kanji','kango']));
const M=S.filter((s,k)=>share[k]>=.2&&share[k]<=.8);pr('window 200, Again 20-80% ('+M.length+' series)',table(M,200,['b','b old','frequency','teachers','JLPT']));
