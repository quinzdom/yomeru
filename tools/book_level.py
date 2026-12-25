import zipfile,re,html,glob,json,collections,fugashi,pickle,os
T=fugashi.Tagger(); K=re.compile('[一-鿿々〆ヶ]')
C={};CR={}
for l in open('chance.tsv'):
    w,r,p,rank,st=l.rstrip('\n').split('\t'); v=(float(p),int(rank),st,r); C.setdefault(w,[]).append(v)
hira=lambda s:''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in s or '')
def look(orth,kana,lemma):
    for o in (orth,lemma):
        if o in C:
            c=C[o]; h=hira(kana); m=[v for v in c if v[3]==h]; return (m or [max(c)])[0]
def text(p):
    z=zipfile.ZipFile(p); out=[]
    names=[i for i in z.namelist() if i.endswith(('html','htm')) and 'nav' not in i and 'toc' not in i.lower()]
    for n in sorted(names):
        s=z.read(n).decode('utf8','ignore'); rb=len(re.findall('<rt',s))
        s=re.sub(r'(?s)<head.*?</head>|<(rt|rp)\b.*?</\1>|<style.*?</style>','',s); s=re.sub('<br[^>]*>|</p>|</div>','\n',s); s=html.unescape(re.sub('<[^>]+>','',s))
        s='\n'.join(x.strip() for x in s.split('\n') if x.strip()); 
        if len(s)>2000: out.append((n,s,rb))
    return out
def stats(s):
    tok=0;known=0;kt=0;kk=0;miss=collections.Counter();ex={};nol=collections.Counter()
    for line in s.split('\n'):
        for w in T(line):
            f=w.feature
            if f.pos1 in('補助記号','空白','記号'): continue
            tok+=1; o=(f.orthBase or w.surface)
            if not K.search(w.surface) or f.pos2=='固有名詞' or f.pos2=='数詞': known+=1; continue
            v=look(o,f.kanaBase,f.lemma or ''); p=v[0] if v else None
            if v is None: 
                nol[o]+=1; p=.35 if len(o)>1 else .8
            kt+=1; known+=p; kk+=p; miss[(o,hira(f.kanaBase),v[1] if v else -1,round(p,2),v[2] if v else '-')]+=1
    sents=[x for x in re.split('[。！？\n]',s) if len(x)>1]; L=sorted(map(len,sents))
    ch=sum(L); w50=0;acc=0
    for x in L:
        acc+=x
        if acc>=ch/2: w50=x;break
    return dict(chars=len(s.replace('\n','')),tok=tok,cov=known/tok,kcov=kk/max(1,kt),med=L[len(L)//2],w50=w50,mx=L[-1],over100=sum(x for x in L if x>=100)/ch),miss,nol
if __name__=='__main__':
    p=glob.glob('/Users/yuta/Downloads/万延元年*.epub')[0]; tot=collections.Counter();NO=collections.Counter();full=''
    for n,s,rb in text(p):
        d,m,no=stats(s); tot+=m;NO+=no;full+=s+'\n'; print(n[-14:],s[:28].replace('\n','/'),rb,{k:round(v,3) for k,v in d.items()})
    d,_,_=stats(full);print('ALL',{k:round(v,3) for k,v in d.items()})
    pickle.dump((tot,NO),open('manen.pkl','wb'))
    miss=sorted(((n*(1-k[3]),n,k) for k,n in tot.items()),reverse=True); S=sum(x[0] for x in miss)
    print('types',len(tot),'expected unknown running words',round(S),'of',d['tok'],'exp unknown types',round(sum(1-k[3] for k in tot)))
    a=0
    for i,x in enumerate(miss,1):
        a+=x[0]
        if i in(100,300,500,1000,2000,3000): print(i,'words cover',round(a/S,2),'of unknown; coverage would be',round(1-(S-a)/d['tok'],4))
    print([ (k[0],n,k[3]) for _,n,k in miss[:90]]); print('not in list',len(NO),sum(NO.values()),NO.most_common(50))
    K2=dict(l.split('\t')[:2] for l in open('kchance.tsv').read().split('\n') if l)
    kc=collections.Counter(c for c in full if K.match(c)); print('kanji types',len(kc),'under50%',sum(float(K2.get(c,0))<.5 for c in kc))
