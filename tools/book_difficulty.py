import json,math,re,glob,numpy as np,book_measures as rate
J=json.load(open('/Users/yuta/Documents/yomeru/data/local/jpdb/novels.json'));by={d['slug']:d for d in J.values()};A=np.array([d['Average difficulty'] for d in J.values()])
R={t:d for t,a,d in json.load(open('/Users/yuta/Documents/yomeru/data/local/jpdb/measures.json')) if isinstance(d,dict)}
M={'金閣寺':'kinkakuji','仮面の告白':'kamen-no-kokuhaku','潮騒':'shiosai','午後の曳航':'gogo-no-eikou','密やかな結晶':'hisoyaka-na-kesshou','古都':'koto','ようこそ実力至上主義の教室へ 2年生編4':'classroom-of-the-elite-second-year','涼宮ハルヒの憂鬱':'the-melancholy-of-haruhi-suzumiya','とらドラ！ 1':'toradora','文学少女シリーズ 01':'bungaku-shoujo'}
c=lambda x:max(0,min(10,x))
def m(d): return 10*(.4*c((d['rare']-40)/10)+.35*c(10*math.log(max(d['sent'],1)/15)/math.log(6))+.15*c(d['kan']/2.5)+.1*c(d['old']/2))
x=np.array([m(R[t]) for t in M]);y=np.array([by[s]['Average difficulty'] for s in M.values()])
b,a=np.polyfit(x,y,1);e=[]
for i in range(len(x)):
    k=np.arange(len(x))!=i;q=np.polyfit(x[k],y[k],1);e.append(np.polyval(q,x[i])-y[i])
print('slope',b,a,'LOO MAE',np.abs(e).mean(),np.round(e))
S=lambda d:a+b*m(d)
for t,s in sorted(((t,S(d)) for t,d in R.items()),key=lambda z:-z[1]): print(round(s),t[:20],by[M[t]]['Average difficulty'] if t in M else '')
o=S(R['万延元年のフットボール']);print('percentile',(A<o).mean(),'top now',(A>=o).sum())
# chapters
import tempfile
p=glob.glob('/Users/yuta/Downloads/万延元年*.epub')[0]
i=0
def sc(s):
    f=tempfile.mktemp(suffix='.html'); 
    old=rate.text; rate.text=lambda _:s if len(s)>=40000 else (s+'\n')*(40000//len(s)+1)
    r=rate.rate({'path':'x','title':'','author':''}); rate.text=old; return r[2]
P=[]
for n,h in sorted(rate.files(p)):
    s=re.sub(r'(?s)<head.*?</head>|<(rt|rp)\b.*?</\1>','',h); s=re.sub('<br[^>]*>|</p>|</div>','\n',s); s=re.sub('<[^>]+>','',s); s='\n'.join(l.strip() for l in s.split('\n') if l.strip())
    if len(s)<2000: continue
    i+=1; d=sc(s); print('ch',i,round(S(d)),{k:round(v,1) for k,v in d.items() if k in('rare','sent','kan','old')})
    L=s.split('\n');cur=''
    for l in L:
        cur+=l+'\n'
        if len(cur)>2000: P.append((S(sc(cur)),i,cur[:30]));cur=''
v=sorted(z[0] for z in P);print(len(v),'passages mean',np.mean(v),'p10',np.quantile(v,.1),'p90',np.quantile(v,.9));print(sorted(P,reverse=True)[:4],sorted(P)[:4])
