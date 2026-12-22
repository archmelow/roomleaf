import json,os,hashlib,lzma,tarfile,io,urllib.request,concurrent.futures as cf
db=json.load(open('db.json'));all_=json.load(open('../all.json'))
have={f['filename'].lstrip('/').removeprefix('texlive/') for f in all_['files']}
mirror=open('mirror').read().strip()
cols='mathscience publishers bibtexextra latexextra latexrecommended latex plaingeneric pictures langkorean xetex humanities'.split()
fonts='''bbm bbm-macros doublestroke newtx newpx newtxsf newtxtt libertine libertinust1math libertinus-type1 libertinus-fonts libertinus inconsolata stix stix2-type1 stix2-otf fontawesome fontawesome5
mathabx mathabx-type1 mnsymbol sourcesanspro sourcecodepro sourceserifpro roboto opensans lato fira firamath carlito xcharter esvect bbold bbold-type1 boondox kpfonts fourier cochineal zlmtt academicons ccicons
bera nimbus15 tex-gyre-math erewhon mlmodern cabin overlock biolinum pxtxalfa dsserif mathalpha nanumtype1 heuristica baskervillef garamondx noto-emoji comicneue montserrat raleway cm-unicode'''.split()
want=set(p for p in fonts if p in db)
for c in cols: want|={p for p in db['collection-'+c]['dep'] if p in db and not p.startswith('collection')}
for p in list(want):
    want|={q for q in db[p]['dep'] if q in db and not q.startswith(('collection','scheme')) and 'ARCH' not in q}
rel=lambda r:r.replace('RELOC/','texmf-dist/')
use=lambda r: rel(r).startswith('texmf-dist/') and not any(x in r for x in('/fonts/afm/','/scripts/','/fonts/source/','/metafont/','/tex/luatex/','/tex/context/')) and rel(r) not in have
want=sorted(p for p in want if any(use(r) for r in db[p]['run']))
print(len(want),'packages, download MB',sum(db[p]['csize'] for p in want)/1e6)
os.makedirs('dl',exist_ok=True)
def get(p):
    f=f'dl/{p}.tar.xz'
    if not os.path.exists(f):
        for a in range(3):
            try:
                b=urllib.request.urlopen(f'{mirror}/archive/{p}.tar.xz',timeout=40).read()
                if hashlib.sha512(b).hexdigest()==db[p]['sum']: open(f,'wb').write(b);break
            except Exception as e: err=e
        else: return p
bad=[x for x in cf.ThreadPoolExecutor(10).map(get,want) if x];print('failed',bad)
json.dump(want,open('want.json','w'))
