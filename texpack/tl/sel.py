import json,re
db={};cur=None;sec=None
for line in open('tlpdb',encoding='utf8'):
    line=line.rstrip('\n')
    if not line: cur=None;continue
    if line.startswith('name '): cur=line[5:];db[cur]=dict(dep=[],run=[],size=0,exec=[],sum=None,csize=0);sec=None;continue
    if cur is None: continue
    if line.startswith(' '):
        if sec=='run': db[cur]['run'].append(line.split()[0])
        continue
    k,_,v=line.partition(' ');sec=None
    if k=='depend': db[cur]['dep'].append(v)
    elif k=='runfiles': sec='run';db[cur]['size']=int(re.search(r'size=(\d+)',v)[1])*4096
    elif k=='execute': db[cur]['exec'].append(v)
    elif k=='containerchecksum': db[cur]['sum']=v
    elif k=='containersize': db[cur]['csize']=int(v)
    elif k=='category': db[cur]['cat']=v
have={f['filename'].replace('/texlive/','') for f in json.load(open('../all.json'))['files']}
print(db['00texlive.config']['dep'][:8])
import sys
tot={}
for c in sorted(x for x in db if x.startswith('collection-')):
    ps=[p for p in db[c]['dep'] if p in db and not p.startswith('collection')]
    miss=[p for p in ps if db[p]['run'] and any(r.replace('RELOC/','texmf-dist/') not in have and '/tex/' in '/'+r for r in db[p]['run'])]
    print(c,len(ps),'missing',len(miss),round(sum(db[p]['size'] for p in miss)/1e6),'MB', 'dl',round(sum(db[p]['csize'] for p in miss)/1e6))
json.dump(db,open('db.json','w'))
