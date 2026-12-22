// full.bin + core.txt -> out/pack/{index,0..n}.gz
const fs=require('fs'),zlib=require('zlib'),crypto=require('crypto')
const {files,dirs}=JSON.parse(fs.readFileSync('full.json'));const all=fs.readFileSync('full.bin')
const core=new Set(fs.existsSync('core.txt')?fs.readFileSync('core.txt','utf8').split('\n').filter(Boolean):[])
const LIMIT=2e6,level=Number(process.env.LEVEL||9)
fs.rmSync('out',{recursive:true,force:true});fs.mkdirSync('out/pack',{recursive:true})
const dirSet=[...new Set(['/',...dirs,...files.map(f=>f.filename.slice(0,f.filename.lastIndexOf('/'))||'/')])].sort();const dirNo=new Map(dirSet.map((d,i)=>[d,i]))
const sorted=files.slice().sort((a,b)=>a.filename<b.filename?-1:1)
const bundles=[sorted.filter(f=>core.has(f.filename))];let cur=[],n=0
for(const f of sorted){if(core.has(f.filename))continue;const s=f.end-f.start;if(n&&n+s>LIMIT){bundles.push(cur);cur=[];n=0}cur.push(f);n+=s}if(cur.length)bundles.push(cur)
const index=[];let gz=0
const jobs=bundles.map((b,i)=>new Promise(r=>{let o=0;for(const f of b){const k=f.filename.lastIndexOf('/');index.push([dirNo.get(f.filename.slice(0,k)||'/'),f.filename.slice(k+1),f.end-f.start,i,o]);o+=f.end-f.start}
 zlib.gzip(Buffer.concat(b.map(f=>all.subarray(f.start,f.end))),{level},(e,z)=>{fs.writeFileSync(`out/pack/${i}.gz`,z);gz+=z.length;if(i===0)console.log('core raw/gz MB',o/1e6,z.length/1e6);r()})}))
Promise.all(jobs).then(()=>{const j=JSON.stringify({dirs:dirSet,files:index});const v=crypto.createHash('sha1').update(j).update(String(core.size)).digest('hex').slice(0,8);const z=zlib.gzipSync(j,{level:9});fs.writeFileSync(`out/pack/index-${v}.json.gz`,z);fs.writeFileSync('out/texlive.js',fs.readFileSync('loader.js','utf8').replaceAll('__VERSION__',v));console.log('bundles',bundles.length,'total gz MB',gz/1e6,'index KB',z.length/1e3)})
