import json,re,html,os,zipfile,collections,math,sqlite3,glob
import fugashi
from multiprocessing import Pool
T=fugashi.Tagger(); K=re.compile('[㐀-鿿々]')
hira=lambda s:''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in s or '')
W=json.load(open('/Users/yuta/Documents/yomeru/data/build/words.json'))['words']
R={};KR={}
for i,w in enumerate(sorted(W,key=lambda w:-w['p'])):
    R.setdefault(w['w'],i)
    if not K.search(w['w']): KR.setdefault(hira(w['w']),i)
G=dict(sqlite3.connect('file:/Users/yuta/Documents/yomeru/ios/Yomeru/Resources/pack.sqlite?mode=ro',uri=True).execute('select c,grade from kanji'))
P={}
for l in open('/Users/yuta/Documents/yomeru/data/local/novel/chance.tsv'):
    w,r,p,*_=l.split('\t'); P[w]=max(P.get(w,0),float(p))
def files(p):
    if os.path.isdir(p):
        for d,_,f in os.walk(p):
            for x in f:
                if x.endswith(('html','htm')) and 'nav' not in x and 'toc' not in x: yield os.path.join(d,x),open(os.path.join(d,x),errors='ignore').read()
    else:
        z=zipfile.ZipFile(p)
        for n in z.namelist():
            if n.endswith(('html','htm')) and 'nav' not in n and 'toc' not in n: yield n,z.read(n).decode('utf8','ignore')
def clean(s):
    s=re.sub(r'(?s)<head.*?</head>|<(rt|rp)\b.*?</\1>|<style.*?</style>|<!--.*?-->','',s); s=re.sub(r'\s*[\r\n]+\s*','',s) # a line break in the file is no line of the book
    s=re.sub('<br[^>]*>|</p>|</div>|</h.>|</li>','\n',s); s=html.unescape(re.sub('<[^>]+>','',s))
    return '\n'.join(x.strip() for x in s.split('\n') if x.strip())
def text(p):
    if p.endswith('.txt'):
        s=open(p,encoding='utf-8').read(); s=re.sub('《[^》]*》|［＃[^］]*］|｜','',s); return '\n'.join(x.strip() for x in s.splitlines() if x.strip())
    o=[]
    for n,s in sorted(files(p)):
        s=clean(s)
        if len(s)>400 and sum('ぁ'<=c<='ん' for c in s)>.25*len(s): o.append(s)
    return '\n'.join(o)
def rate(b):
    try: s=text(b['path'])
    except Exception as e: return b['title'],b.get('author'),str(e)
    n=len(s); 
    if n>150000: s=s[n//10:n//10+150000]
    if len(s)<40000: return b['title'],b['author'],'short'
    tok=rare=old=0; unk=0
    for l in s.split('\n'):
        for w in T(l):
            f=w.feature
            if f.pos1 in('補助記号','空白','記号') : continue
            tok+=1
            if str(f.cType).startswith('文語'): old+=1
            if f.pos1 in('助詞','助動詞','感動詞') or f.pos2 in('固有名詞','数詞'): continue
            o=f.orthBase or w.surface; h=hira(f.kanaBase)
            c=[x for x in (R.get(o),R.get(f.lemma),KR.get(h)) if x is not None]; r=min(c) if c else 99999
            if r>=10000: rare+=1
            if K.search(w.surface): unk+=1-max(P.get(o,0),.97 if r<3000 else P.get(f.lemma,.35)*.9)
    S=sorted(len(x) for x in re.split('[。！？!?\n]',s) if len(x)>1); acc=0;half=sum(S)/2
    for x in S:
        acc+=x
        if acc>=half: break
    ch=len(s.replace('\n','')); hard=sum(1 for c in s if K.match(c) and G.get(c,8)==8)
    return b['title'],b['author'],dict(rare=1000*rare/tok,sent=x,kan=1000*hard/ch,old=1000*old/tok,unk=600*unk/ch,n=n)
if __name__=='__main__':
    B=json.load(open('/Users/yuta/Documents/yomeru/data/local/books/books.json')); B=B if isinstance(B,list) else B['books']
    r=Pool(4).map(rate,[b for b in B if b.get('path')]); json.dump(r,open('/Users/yuta/Documents/yomeru/data/local/jpdb/measures.json','w'),ensure_ascii=False)
    for t,a,d in sorted([x for x in r if isinstance(x[2],dict)],key=lambda x:x[2]['rare']): print(t[:20],a,{k:round(v,1) for k,v in d.items()})
    print([x for x in r if not isinstance(x[2],dict)])
