// Unpacks the LZ4 chunks of texlive-extra.data into ./all (one plain file) + index
const fs=require('fs');const s=fs.readFileSync('../vendor/busytex/texlive-extra.js','utf8')
const grab=(key)=>{const i=s.lastIndexOf(key)+key.length;let d=0,j=i,q=false;for(;;j++){const c=s[j];if(q){if(c==='\\')j++;else if(c==='"')q=false;continue}if(c==='"')q=true;else if(c==='{'||c==='[')d++;else if(c==='}'||c===']'){if(--d===0)break}}return JSON.parse(s.slice(i,j+1))}
const meta=grab('    loadPackage(');const c=grab('var compressedData = ')
const data=fs.readFileSync('../vendor/busytex/texlive-extra.data');const total=Math.max(...meta.files.map(f=>f.end));const CH=2048
const out=Buffer.alloc(total+CH)
for(let k=0;k<c.offsets.length;k++){const a=c.offsets[k],n=c.sizes[k];let o=k*CH;if(!c.successes[k]){data.copy(out,o,a,a+n);continue}
 let i=a;const e=a+n;while(i<e){const t=data[i++];let l=t>>4;if(l===15){let b;do{b=data[i++];l+=b}while(b===255)}data.copy(out,o,i,i+l);i+=l;o+=l;if(i>=e)break;const off=data[i]|data[i+1]<<8;i+=2;let m=t&15;if(m===15){let b;do{b=data[i++];m+=b}while(b===255)}m+=4;for(let x=0;x<m;x++,o++)out[o]=out[o-off]}}
fs.writeFileSync('all.bin',out.subarray(0,total));const dirs=[...s.matchAll(/FS_createPath'\]\("([^"]+)", "([^"]+)"/g)].map(m=>(m[1]==='/'?'':m[1])+'/'+m[2])
fs.writeFileSync('all.json',JSON.stringify({files:meta.files,dirs}))
const f=meta.files.find(f=>f.filename.endsWith('/booktabs.sty'));console.log(meta.files.length,dirs.length,total,out.subarray(f.start,f.start+160).toString());console.log(meta.files.filter(f=>/ls-R$/.test(f.filename)).map(f=>[f.filename,f.end-f.start]))
