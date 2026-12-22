# adds the downloaded packages (only files we do not have) to all.bin/all.json -> full.bin/full.json
import json,tarfile,shutil,re
db=json.load(open('db.json'));A=json.load(open('../all.json'));want=json.load(open('want.json'))
drop=set('cbfonts yinshui ciad-beamertheme utbmciad-report westlakethesis nwejm baekmuk uantwerpendocs unfonts-core unfonts-extra roboto montserrat lato raleway nunito noto-emoji zhmetrics-uptex beebe'.split())
files=A['files'];have={f['filename'] for f in files}
skip=('/fonts/afm/','/scripts/','/fonts/source/','/metafont/','/tex/luatex/','/tex/context/')
shutil.copyfile('../all.bin','../full.bin');new={};maps=[]
with open('../full.bin','r+b') as out:
    src=open('../all.bin','rb')
    out.seek(0,2)
    def add(name,data):
        s=out.tell();out.write(data);files.append({'filename':name,'start':s,'end':s+len(data)});have.add(name)
    for p in want:
        if p in drop: continue
        got=False
        for m in (t:=tarfile.open(f'dl/{p}.tar.xz')):
            if not m.isfile(): continue
            n=m.name.removeprefix('./')
            if n.startswith('tlpkg/'): continue
            n='/texlive/'+(n if n.startswith('texmf-dist/') else 'texmf-dist/'+n)
            if not n.startswith(tuple('/texlive/texmf-dist/'+k for k in('tex/','bibtex/','fonts/','makeindex/','dvips/','web2c/'))) or n in have or any(x in n for x in skip) or '..' in n: continue
            add(n,t.extractfile(m).read());new.setdefault(n.rsplit('/',1)[0],[]).append(n.rsplit('/',1)[1]);got=True
        maps+=[e.split()[1] for e in db[p]['exec'] if e.startswith(('addMap','addMixedMap'))]
    by={f['filename']:f for f in files}
    def text(n):
        f=by[n]
        with open('../full.bin','rb') as r: r.seek(f['start']);return r.read(f['end']-f['start'])
    out.flush()
    def rewrite(n,data):
        f=by[n];f['start']=out.tell();out.write(data);f['end']=out.tell()
    L='/texlive/texmf-dist/ls-R';root='/texlive/texmf-dist'
    # TeX finds files through this listing; parents must list their new folders too
    dirs={}
    for d,ns in new.items():
        dirs.setdefault(d,set()).update(ns)
        while d!=root:
            up,leaf=d.rsplit('/',1);dirs.setdefault(up,set()).add(leaf);d=up
    old=text(L)
    rewrite(L,old.rstrip()+b'\n\n'+'\n'.join('.'+d[len(root):]+':\n'+'\n'.join(sorted(n))+'\n' for d,n in sorted(dirs.items())).encode())
    mp=[n for n in by if n.endswith('/pdftex.map')];print(mp)
    where={n.rsplit('/',1)[1]:n for n in by if n.endswith('.map')}
    for M in mp:
        cur=text(M);known={l.split()[0] for l in cur.splitlines() if l.strip() and not l.startswith(b'%')};extra=[]
        for m in dict.fromkeys(maps):
            if m not in where: continue
            for l in text(where[m]).splitlines():
                k=l.split()[:1]
                if k and not l.startswith((b'%',b'#',b'*',b';')) and k[0] not in known: known.add(k[0]);extra.append(l)
        print(M,len(known),'added fonts',len(extra));rewrite(M,cur.rstrip()+b'\n'+b'\n'.join(extra)+b'\n')
json.dump({'files':files,'dirs':A['dirs']},open('../full.json','w'))
print(len(files),'files; new',sum(map(len,new.values())),round(sum(f['end']-f['start'] for f in files)/1e6),'MB')
