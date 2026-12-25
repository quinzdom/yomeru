#!/usr/bin/env python3
"""Turn the user's own Japanese e-books into source rows for the sentence bank.

  python3 -I tools/book_sentences.py --scan     lists Japanese e-books in Downloads and iBooks that are not in books.json yet
  python3 -I tools/book_sentences.py            reads data/local/books/books.json, writes data/local/books/sentences.jsonl and report.md

One JSON row per sentence, in the row shape that tools/build_sentences uses for its other sources:
  {src:"book", ref:"<book>#<n>", text, segs:null, rubies:[[start,end,reading],...], head:null, sense:0, audio:"", idx:null,
   era:"modern"|"older", talk:true|false, dep:0..3, adult:true when it has sexual or violent words or an old slur}
  start/end are UTF-16 units. rubies are the furigana printed in the book. dep counts signs that the sentence leans on the one before it.
The books are data: they are read as text and never executed. Nothing here is rewritten: a sentence is kept as printed or dropped.
"""
import collections, glob, gzip, html, json, os, re, sys, time, zipfile
from concurrent.futures import ProcessPoolExecutor
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data/local/books')
O, S, E = '\ue000', '\ue001', '\ue002'      # ruby is carried in the text as O base S reading E
BLOCK = {'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'br', 'tr', 'td', 'blockquote', 'section', 'body', 'hr', 'dd', 'dt', 'title'}
KANJI = r'\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々〆ヶ'
KANA = r'ぁ-ゖァ-ヴー'


class Text(HTMLParser):
    """XHTML to paragraphs, keeping printed furigana. Pictures of characters become 〓 so that their sentence can be dropped."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip, self.ruby, self.base, self.rt = [], 0, False, '', None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ('script', 'style', 'head'): self.skip += 1
        elif tag == 'ruby': self.ruby, self.base, self.rt = True, '', None
        elif tag in ('rt', 'rtc'): self.rt = ''
        elif tag == 'rp': self.rt = self.rt if self.rt is not None else None; self.skip += 1
        elif tag in ('img', 'image', 'svg'):
            if tag != 'svg': self.put('〓' if re.search('gaiji|ext|char', ' '.join(str(v) for v in a.values()), re.I) else '\n')
        elif tag in BLOCK and not self.ruby: self.out.append('\n')

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag in ('script', 'style', 'head', 'rp'): self.skip -= 1

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'head', 'rp'): self.skip = max(0, self.skip - 1)
        elif tag == 'rt' and self.ruby:
            b, r = re.sub(r'\s+', '', self.base), re.sub(r'\s+', '', self.rt or '')
            self.out.append(f'{O}{b}{S}{r}{E}' if b else ''); self.base, self.rt = '', None
        elif tag == 'ruby': self.out.append(re.sub(r'\s+', '', self.base)); self.ruby, self.base, self.rt = False, '', None
        elif tag in BLOCK and not self.ruby: self.out.append('\n')

    def put(self, s):
        if self.ruby and self.rt is not None: self.rt += s
        elif self.ruby: self.base += s
        else: self.out.append(s)

    def handle_data(self, d):
        if not self.skip: self.put(d if self.ruby else re.sub(r'[\r\n\t]+ *', '', d))


def pages(path):
    """The book's pages in reading order."""
    if os.path.isdir(path):
        names = [os.path.relpath(f, path) for f in glob.glob(glob.escape(path) + '/**/*', recursive=True) if os.path.isfile(f)]
        read = lambda n: open(os.path.join(path, n), 'rb').read()
    else:
        z = zipfile.ZipFile(path); names = z.namelist(); read = z.read
    have = set(names); order = []
    for opf in [n for n in names if n.endswith('.opf')][:1]:
        x = read(opf).decode('utf-8', 'replace'); base = os.path.dirname(opf); item = {}
        for t in re.findall(r'<(?:\w+:)?item\s[^>]*>', x):
            i, h = re.search(r'\bid="([^"]*)"', t), re.search(r'\bhref="([^"]*)"', t)
            if i and h: item[i[1]] = os.path.normpath(os.path.join(base, html.unescape(__import__('urllib.parse').parse.unquote(h[1]))))
        order = [item[r] for r in re.findall(r'<(?:\w+:)?itemref\s[^>]*idref="([^"]*)"', x) if item.get(r) in have]
    order = order or sorted(n for n in names if n.lower().endswith(('.xhtml', '.html', '.htm')))
    seen = set()
    for n in order:
        if n not in seen and not re.search(r'(nav|toc|cover|colophon|copyright|okuduke)[^/]*$', n, re.I): seen.add(n); yield n, read(n).decode('utf-8', 'replace')


READ = {}
def big_kana(s): return s.translate(str.maketrans('ゃゅょっぁぃぅぇぉゎ', 'やゆよつあいうえおわ'))


def load_readings():
    """Kanji and word readings, to turn a printed しゆう back into しゅう."""
    raw = os.path.expanduser('~/Documents/yomu/data/raw/')
    k = gzip.open(raw + 'kanjidic2.xml.gz', 'rt', encoding='utf-8').read()
    for c in re.findall(r'<character>(.*?)</character>', k, re.S):
        w = re.search(r'<literal>(.*?)</literal>', c)[1]
        for r in re.findall(r'r_type="ja_(?:on|kun)">(.*?)<', c): READ.setdefault(w, set()).add(hira(re.sub(r'[-－]|\..*', '', r)))
    j = gzip.open(raw + 'JMdict_e.gz', 'rt', encoding='utf-8').read()
    for e in re.findall(r'<entry>(.*?)</entry>', j, re.S):
        rs = {hira(r) for r in re.findall(r'<reb>(.*?)</reb>', e)}
        for w in re.findall(r'<keb>(.*?)</keb>', e): READ.setdefault(w, set()).update(rs)


def unfold(base, r):
    """The reading with its small kana back; '' when that cannot be known (the furigana is then left out, not guessed)."""
    if not re.search('[きしちにひみりぎじぢびぴ][やゆよ]|つ(?=[かきくけこさしすせそたちつてとぱぴぷぺぽ])', r): return r
    c = {x for x in READ.get(base, ()) if big_kana(x) == r}
    if len(base) == 1:                                   # voiced and doubled forms inside a word: 所 じよ, 出 しゆつ
        for x in READ.get(base, ()):
            v = [x] + [chr(ord(x[0]) + d) + x[1:] for d in (1, 2) if x and x[0] in 'かきくけこさしすせそたちつてとはひふへほ'] + ([x[:-1] + 'っ'] if x and x[-1] in 'つくちき' else [])
            c |= {y for y in v if big_kana(y) == r}
    return c.pop() if len(c) == 1 else ''


SMALL = re.compile('[ゃゅょっャュョッ]')
def hira(s): return ''.join(chr(ord(c) - 96) if 'ァ' <= c <= 'ヴ' else c for c in s)
def u16(s): return len(s.encode('utf-16-le')) // 2


def sentences(par):
    """Split a paragraph at the end of each sentence, but never inside a quotation that belongs to a longer sentence."""
    par = par.strip(' \u3000')
    plain = re.sub(f'{S}[^{E}]*{E}|{O}', '', par)
    m = re.fullmatch(r'[「『](.*)[」』]', par, re.S)
    if m and not re.search('[「」『』]', m[1]): yield from ((x, True) for x, _ in sentences(m[1])); return
    buf, depth, i = '', 0, 0
    while i < len(par):
        c = par[i]; buf += c
        if c in '「『（(〈《【［': depth += 1
        elif c in '」』）)〉》】］': depth = max(0, depth - 1)
        elif c in '。！？!?' and depth == 0:
            while i + 1 < len(par) and par[i + 1] in '。！？!?…‥―─': i += 1; buf += par[i]
            yield buf.strip(' \u3000'), False; buf = ''
        i += 1
    if buf.strip(' \u3000'): yield buf.strip(' \u3000'), False


DEP = re.compile(r'^(?:そして|しかし|だが|だから|それで|それに|それから|そこで|すると|また|まして|でも|けれど|けど|ところが|つまり|要するに|なぜなら|ただ、|ただし|そう|こう|ああ|と、|が、|とはいえ|さらに|ついで|つづいて|その|この|あの|それ|これ|あれ|そこ|ここ|あそこ|そんな|こんな|あんな|彼|彼女|奴)')
PRON = re.compile(r'それ|これ|あれ|その|この|あの|そこ|そんな|こんな|あんな|彼女|彼')
SEX = re.compile(r'性交|性器|性欲|性行為|性的|勃起|射精|精液|陰茎|陰部|陰毛|膣|乳首|乳房|おっぱい|セックス|オナニ|自慰|自涜|手淫|強姦|レイプ|愛撫|喘ぎ声|娼婦|売春|淫|猥|童貞|処女|痴漢|コンドーム|ペニス|ヴァギナ|クリトリス|情欲|欲情|春画|遊女|女郎|イチモツ|股間|ムラムラ|むらむら|発情|エロ本|盗撮|ズリネタ|マスターベーション')   # kept, and marked adult, except in books with children or teenagers
MILD = re.compile(r'裸|下着|パンツ|パンティ|ブラジャ|犯さ|抱か|抱い|接吻|キス|変態|肉体|欲望|エロ|胸を|胸に|胸が|尻|乳')                    # the same, one sentence at a time
CLOSE = re.compile(r'肌|唇|舌|舐|しゃぶ|吸[うっいわ]|濡|脱[いがぎぐけげご]|触[れるっりら]|さわ[るっりら]|撫|抱|胸|腿|股|腰|膝枕|吐息|息づかい|体臭|寝間着|寝巻|全身|体温|性|女体|娘の[手腕首髪脚足体]|ベッド|布団|蒲団|眠[っりるら]|睡眠薬|覗[いきくか]|のぞき|スカート|ブルマ|トイレ|便所|便器|からだ|身体|[^具大全事]体[をがはにのも]|汗|匂|臭|しめり|湿|液体|縛|血[がをのにだ]|鮮血|太もも|もも|少女|女の子|男の子|娘|美女|恋人|誘惑|処置|妊娠|興奮|快感|恥ずかし|オカズ|個室|小水|尿|手にかけ|嫉妬')   # used only for books marked minors: their sexual scenes are about children or teenagers
DEATH = re.compile(r'自殺|首を吊|死体|屍|殺し|殺さ|殺す|惨殺|血まみれ|血みどろ')
SLUR = re.compile(r'気ちがい|気狂い|きちがい|白痴|めくら|つんぼ|びっこ|土人|支那人|黒んぼ|毛唐')   # old slurs: marked adult
OLDKANA = re.compile(r'[ゐゑヰヱ]|つた[。、]|つて[、。い]|やう[なにだ]|でせう|ませう|だらう[と。、]|ぢや|くわ[んい]|かへ[るりつ]|思ふ|云ふ|言ふ')


def book(job):
    b = job; n = 0; rows = []; why = collections.Counter(); rub = collections.Counter(); small = 0; seen = set(); old = kept_old = 0
    paths = [p for p in glob.glob(os.path.expanduser(b['path'])) ] or [os.path.expanduser(b['path'])]
    pars = []
    for name, x in pages(paths[0]):
        t = Text(); t.feed(x); t.close()
        pars += [p for p in ''.join(t.out).split('\n') if p.strip(' \u3000')]; pars.append('')
    allr = [r for p in pars for r in re.findall(f'{S}([^{E}]*){E}', p)]
    big = len(allr) > 100 and sum(bool(SMALL.search(r)) for r in allr) < 0.01 * len(allr)   # books that print しゆう for しゅう
    all_s = [x for p in pars for x in sentences(p)]
    near = 30 if b.get('minors') else 5 if b.get('young') else -1     # stricter for books about young people
    hot = {j for i, (x, _) in enumerate(all_s) if near > 0 and SEX.search(re.sub(f'{S}[^{E}]*{E}|{O}', '', x)) for j in range(i - near, i + near + 1)}
    if True:
        for i, (s, talk) in enumerate(all_s):
            n += 1; text, rubies, pos = '', [], 0; bad = ''
            for m in re.finditer(f'{O}([^{S}]*){S}([^{E}]*){E}|([^{O}]+)', s):
                if m[3] is not None: text += m[3]; continue
                a = u16(text); text += m[1]; r = unfold(m[1], hira(m[2])) if big else hira(m[2])
                if re.fullmatch('[ぁ-ゖー]+', r) and re.search(f'[{KANJI}]', m[1]): rubies.append([a, u16(text), r])
                elif re.search(f'[{KANJI}]', m[1]) and not re.fullmatch('[・﹅﹆、゛﹅●○◦]*', m[2]): bad = 'odd furigana'
            text = text.replace('\u00a0', ' ').strip(' \u3000'); L = len(text)
            if i in hot: bad = 'scene'
            elif near > 0 and MILD.search(text) or b.get('minors') and CLOSE.search(text): bad = 'scene'
            elif L < 8 or L > 60: bad = 'length'
            elif '〓' in text or re.search(r'[\ue000-\uf8ff�]', text): bad = 'missing character'
            elif not talk and not re.search(r'[。！？!?][」』）]*$', text): bad = 'no ending'
            elif re.search(r'[（(《〈【［\[*※＊→←↑↓■□●○◆◇△▽▲▼〔〕<>＜＞=＝]', text): bad = 'brackets or signs'
            elif text.count('「') != text.count('」') or text.count('『') != text.count('』'): bad = 'open quotation'
            elif len(re.findall(r'[A-Za-zＡ-Ｚａ-ｚ]', text)) > 6: bad = 'Latin letters'
            elif re.search(r'著作権|電子書籍|電子版|無断|転載|複製|私的利用|底本|初出|本書|本作品|文庫|刊行|発行|編集部|公式サイト|ホームページ', text): bad = 'publisher text'
            elif talk and b.get('dialect'): bad = 'dialect'
            elif re.search(r'(?:[…‥―─—～〜、・]|[…‥―─—～〜][」』])$', text): bad = 'trailing off'
            elif not re.search(f'[{KANJI}]|[ァ-ヴ]{{2}}', text): bad = 'nothing to test'
            elif re.search(r'[…‥]{3,}|[―─—ー]{3,}|(.)\1{3,}', text): bad = 'trailing off'
            elif OLDKANA.search(text): bad = 'old spelling'; old += 1
            elif re.search(r' |\u3000', text.strip()) and not re.search(r'[！？!?][ \u3000]', text): bad = 'spaces'
            key = re.sub(r'[、。！？!?「」『』・ \u3000]', '', text)
            if not bad and key in seen: bad = 'repeated'
            if bad: why[bad] += 1; continue
            seen.add(key)
            lead = len(s) - len(s.lstrip(' \u3000'))
            dep = min(3, (1 if DEP.search(text) else 0) + (1 if PRON.search(text) else 0) + (1 if re.search(r'^[^、。]{0,6}(?:のだ|のである|からだ|からである|わけだ)。$|^(?:いや|ええ|うん|はい|ああ|さあ|まあ|おい|ねえ|え、|あ、)', text) else 0))
            rows.append({'src': 'book', 'ref': f"{b['id']}#{n}", 'text': text, 'segs': None, 'rubies': rubies, 'head': None, 'sense': 0, 'audio': '', 'idx': None, 'era': b['era'], 'talk': talk, 'dep': dep, **({'adult': True} if SEX.search(text) or DEATH.search(text) or SLUR.search(text) or re.search('裸|下着|犯さ|肉体|欲望|エロ|尻|乳', text) else {})})
    oldbook = old > 0.05 * max(1, n)
    return b, ([] if oldbook else rows), n, why, big, oldbook


def scan():
    """New Japanese books, one line each, with signs that help to decide on era and use."""
    import unicodedata
    norm = lambda t: re.sub(r'[\s　・（）()［\]\[【】「」『』―—\-〜~!！?？。、,.:：]|\d|文庫|新装版|新潮|講談社|角川|文春|集英社', '', unicodedata.normalize('NFKC', t or ''))
    B = json.load(open(os.path.join(OUT, 'books.json'), encoding='utf-8')); known = [norm(t) for b in B for t in (b['title'], b.get('aka', '')) if t]; done = set()
    H = os.path.expanduser('~'); M = H + '/Library/Mobile Documents/'
    F = [f for d in (H + '/Downloads/*.epub', H + '/Downloads/*/*.epub', M + 'com~apple~CloudDocs/Downloads/*.epub', M + 'iCloud~com~apple~iBooks/Documents/*.epub') for f in glob.glob(d)]
    for f in sorted(F, key=lambda f: -os.path.getmtime(f)):
        try:
            if os.path.isdir(f): opf = next(iter(glob.glob(glob.escape(f) + '/**/*.opf', recursive=True)), None); x = open(opf, encoding='utf-8', errors='replace').read() if opf else ''
            else: z = zipfile.ZipFile(f); opf = next((n for n in z.namelist() if n.endswith('.opf')), None); x = z.read(opf).decode('utf-8', 'replace') if opf else ''
            g = lambda t: html.unescape((re.search(rf'<dc:{t}[^>]*>(.*?)</dc:{t}>', x, re.S) or [None, ''])[1]).strip()
            title, author = g('title') or os.path.basename(f), g('creator'); k = norm(title)
            if not re.search('[ぁ-ヶ一-龠]', title + os.path.basename(f)) or k in done: continue
            done.add(k)
            if any(k and (k.startswith(q) or q.startswith(k)) for q in known if q): continue
            body = ''.join(re.sub(r'<r[tp][^>]*>.*?</r[tp]>|<[^>]+>', '', t, flags=re.S) for _, t in pages(f)); n = max(1, body.count('。'))
            if len(re.findall('[ぁ-ゖ]', body)) < 0.15 * max(1, len(body)): continue
            print(f"NEW {title[:60]} | {author[:24]} | {n} sentences | sexual words {1000 * len(SEX.findall(body)) / n:.1f} per 1,000 | old spelling {1000 * len(OLDKANA.findall(body)) / n:.0f} per 1,000\n    {f}")
        except Exception as e: print('could not read', os.path.basename(f)[:60], str(e)[:60])


def main():
    if '--scan' in sys.argv: return scan()
    t0 = time.time(); B = json.load(open(os.path.join(OUT, 'books.json'), encoding='utf-8'))
    use = [b for b in B if b.get('use', True)]
    with ProcessPoolExecutor(4, initializer=load_readings) as ex: R = list(ex.map(book, use))
    tmp = os.path.join(OUT, 'sentences.jsonl.tmp'); total = 0
    with open(tmp, 'w', encoding='utf-8') as f:
        for b, rows, *_ in R:
            for r in rows: f.write(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n'); total += 1
    os.replace(tmp, os.path.join(OUT, 'sentences.jsonl'))
    L = ['# Sentences from the e-books', '', f'{total} sentences from {sum(bool(r[1]) for r in R)} books. Made by tools/book_sentences.py; the list of books is in books.json.', '', '| Book | Sentences in it | Kept | Left out, by reason |', '|---|---|---|---|']
    for b, rows, n, why, big, oldbook in R:
        L.append(f"| {b['title']} ({b['author']}, {b['era']}) | {n} | {len(rows)} | {'old spelling throughout, whole book left out' if oldbook else ', '.join(f'{k} {v}' for k, v in why.most_common(6))}{'; prints しゆう for しゅう, put right with KANJIDIC2 and JMdict' if big and not oldbook else ''} |")
    L += ['', 'Not used: ' + ('; '.join(f"{b['title']} ({b['why']})" for b in B if not b.get('use', True)) or 'none')]
    open(os.path.join(OUT, 'report.md'), 'w', encoding='utf-8').write('\n'.join(L) + '\n')
    print('\n'.join(L)); print(f'{time.time() - t0:.0f} s')


if __name__ == '__main__': main()
