import json,math,re,glob,os,numpy as np,book_measures as rate
from multiprocessing import Pool
J=json.load(open('/Users/yuta/Documents/yomeru/data/local/jpdb/novels.json'));by={d['slug']:d for d in J.values()};A=np.array([d['Average difficulty'] for d in J.values()]);A9=np.array([d['Peak difficulty (90th percentile)'] for d in J.values()])
M={'金閣寺':'kinkakuji','仮面の告白':'kamen-no-kokuhaku','潮騒':'shiosai','午後の曳航':'gogo-no-eikou','密やかな結晶':'hisoyaka-na-kesshou','古都':'koto','ようこそ実力至上主義の教室へ 2年生編4':'classroom-of-the-elite-second-year','涼宮ハルヒの憂鬱':'the-melancholy-of-haruhi-suzumiya','とらドラ！ 1':'toradora','文学少女シリーズ 01':'bungaku-shoujo'}
c=lambda x:max(0,min(10,x))
parts=lambda d:(c((d['rare']-40)/10),c(10*math.log(max(d['sent'],1)/15)/math.log(6)),c(d['kan']/2.5),c(d['old']/2))
m=lambda d:10*sum(w*x for w,x in zip((.4,.35,.15,.1),parts(d)))
def meas(s):
    rate.text=lambda _:s if len(s)>=40000 else (s+'\n')*(40000//len(s)+1)
    return rate.rate({'path':'x','title':'','author':''})[2]
def job(b):
    s=T0(b['path']); P=[];cur=''
    for l in s.split('\n'):
        cur+=l+'\n'
        if len(cur)>2000: P.append(m(meas(cur)));cur=''
    return b['title'],b['author'],len(s),meas(s),P
T0=rate.text
if __name__=='__main__':
    B=json.load(open('/Users/yuta/Documents/yomeru/data/local/books/books.json'));B=[b for b in (B if isinstance(B,list) else B['books']) if 'path' in b]
    B.append(dict(title='意味の変容',author='森敦',path=glob.glob('/Users/yuta/Downloads/Books/森敦*.txt')[0]))
    if os.path.exists('kiri.epub'): B.append(dict(title='桐島、部活やめるってよ',author='朝井リョウ',path='kiri.epub'))
    r=Pool(4).map(job,B,chunksize=1); json.dump(r,open('/Users/yuta/Documents/yomeru/data/local/jpdb/passages.json','w'),ensure_ascii=False)
    R={t:(a,n,d,P) for t,a,n,d,P in r}
    x=np.array([m(R[t][2]) for t in M]);y=np.array([by[s]['Average difficulty'] for s in M.values()]);y9=np.array([by[s]['Peak difficulty (90th percentile)'] for s in M.values()])
    print('corr',np.corrcoef(x,y)[0,1]); 
    for nm,xx in (('line',None),):
        b,a=np.polyfit(x,y,1);e=[np.polyval(np.polyfit(np.delete(x,i),np.delete(y,i),1),x[i])-y[i] for i in range(len(x))];print('fit',b,a,'LOO MAE',np.abs(e).mean(),'shift only',(y-x).mean(),np.abs(x+(y-x).mean()-y).mean())
    x9=np.array([np.quantile(R[t][3],.9) for t in M]); print('peak: corr',np.corrcoef(x9,y9)[0,1],'mine+a',np.round(a+b*x9),'jpdb',y9)
    b9,a9=np.polyfit(x9,y9,1);print('peak fit',b9,a9,np.abs(a9+b9*x9-y9).mean())
    out=[]
    for t,(au,n,d,P) in R.items():
        s=a+b*m(d);q=a9+b9*np.quantile(P,.9);out.append((s,q,t,au,n,(A<s).mean(),(A9<q).mean(),[round(v,1) for v in parts(d)],round(d['unk'],1),by[M[t]]['Average difficulty'] if t in M else None,round(d['sent'])))
    json.dump(sorted(out,key=lambda z:-z[0]),open('/Users/yuta/Documents/yomeru/data/local/jpdb/my_books.json','w'),ensure_ascii=False,default=float)
    for z in sorted(out,key=lambda z:-z[0]): print(round(z[0]),round(z[1]),f'{100*z[5]:.0f}% {100*z[6]:.0f}%',z[2],z[3],z[4],z[7],'unk',z[8],'jpdb',z[9],'sent',z[10])
