/* Duholo · Browse
   Find popular downloadable models on Sketchfab, fetch your own Hyper3D Rodin models, and open GLB / glTF files.
   Everything you download is kept on this phone only (IndexedDB). Nothing is uploaded and nothing is added to the public site.
   Keys and tokens are typed on the phone and kept in this browser's localStorage; they are only ever sent to the service they belong to. */
(function(){
'use strict';
const D=()=>window.__duholo;
const $=id=>document.getElementById(id);
const toast=(m,ms)=>D()?.toast?D().toast(m,ms):console.log(m);
const log=(...a)=>D()?.log?D().log(...a):console.log('[browse]',...a);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const KEYS='duholo.keys';
const keys={get(k){try{return JSON.parse(localStorage.getItem(KEYS)||'{}')[k]||''}catch(e){return''}},
  set(k,v){let o={};try{o=JSON.parse(localStorage.getItem(KEYS)||'{}')}catch(e){}if(v)o[k]=v;else delete o[k];localStorage.setItem(KEYS,JSON.stringify(o))}};
const MAX_TRIS=1500000;

/* =====================================================================
   glTF 2.0 / GLB / zipped glTF  →  {pos,col} (non-indexed triangles, Z-up, sRGB 0..1 colours)
   ===================================================================== */
async function unzipAll(buf){const dv=new DataView(buf),u8=new Uint8Array(buf);let e=-1;
  for(let i=buf.byteLength-22;i>=Math.max(0,buf.byteLength-66000);i--)if(dv.getUint32(i,true)===0x06054b50){e=i;break}
  if(e<0)throw new Error('not a valid zip');const cnt=dv.getUint16(e+10,true);let p=dv.getUint32(e+16,true);const out={};const td=new TextDecoder();
  for(let i=0;i<cnt;i++){if(dv.getUint32(p,true)!==0x02014b50)break;const method=dv.getUint16(p+10,true),csize=dv.getUint32(p+20,true),nl=dv.getUint16(p+28,true),xl=dv.getUint16(p+30,true),cl=dv.getUint16(p+32,true),lo=dv.getUint32(p+42,true);
    const name=td.decode(u8.subarray(p+46,p+46+nl));p+=46+nl+xl+cl;if(name.endsWith('/'))continue;
    const ds=lo+30+dv.getUint16(lo+26,true)+dv.getUint16(lo+28,true);const data=u8.slice(ds,ds+csize);
    out[name]=method===0?data:method===8?()=>new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer().then(b=>new Uint8Array(b)):null}
  return out}
const isZip=u8=>u8[0]===0x50&&u8[1]===0x4b&&u8[2]===3&&u8[3]===4;
const isGLB=u8=>u8[0]===0x67&&u8[1]===0x6c&&u8[2]===0x54&&u8[3]===0x46;

/* turns any of .glb, .gltf (with side files in `files`) or a .zip into {pos,col} */
async function parseAny(buf,files){const u8=new Uint8Array(buf);
  if(isZip(u8)){const z=await unzipAll(buf);const names=Object.keys(z);
    const pick=names.find(n=>/\.glb$/i.test(n))||names.filter(n=>/\.gltf$/i.test(n)).sort((a,b)=>a.split('/').length-b.split('/').length)[0];
    if(!pick){const alt=names.find(n=>/\.(stl|3mf)$/i.test(n));if(alt)return{fallback:{name:alt.split('/').pop(),data:await read(z[alt])}};throw new Error('no glTF, GLB, STL or 3MF inside this zip')}
    const base=pick.includes('/')?pick.slice(0,pick.lastIndexOf('/')+1):'';
    const getFile=async uri=>{const k=base+decodeURIComponent(uri);const f=z[k]||z[Object.keys(z).find(n=>n.endsWith('/'+decodeURIComponent(uri))||n===decodeURIComponent(uri))];if(!f)throw new Error('missing '+uri);return read(f)};
    const data=await read(z[pick]);return/\.glb$/i.test(pick)?parseGLB(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),getFile):parseGLTF(JSON.parse(new TextDecoder().decode(data)),null,getFile)}
  if(isGLB(u8))return parseGLB(buf,files);
  return parseGLTF(JSON.parse(new TextDecoder().decode(u8)),null,files)}
async function read(f){return typeof f==='function'?await f():f}

function parseGLB(buf,getFile){const dv=new DataView(buf);if(dv.getUint32(0,true)!==0x46546c67)throw new Error('not a GLB');
  let p=12,json=null,bin=null;while(p<buf.byteLength){const len=dv.getUint32(p,true),type=dv.getUint32(p+4,true);
    if(type===0x4e4f534a)json=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,p+8,len)));else if(type===0x004e4942)bin=new Uint8Array(buf,p+8,len);p+=8+len}
  if(!json)throw new Error('GLB has no JSON');return parseGLTF(json,bin,getFile)}

const CT={5120:Int8Array,5121:Uint8Array,5122:Int16Array,5123:Uint16Array,5125:Uint32Array,5126:Float32Array};
const NC={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16};
const NORM={5120:127,5121:255,5122:32767,5123:65535};
const lin2srgb=c=>c<=.0031308?c*12.92:1.055*Math.pow(c,1/2.4)-.055;

async function parseGLTF(j,bin,getFile){
  const need=(j.extensionsRequired||[]).filter(x=>/draco|meshopt|KHR_mesh_quantization/i.test(x));
  if(need.some(x=>/draco|meshopt/i.test(x)))throw new Error('this model is compressed ('+need.join(', ')+'), which Duholo cannot read yet. Try the uncompressed GLB or STL download');
  const bufs=await Promise.all((j.buffers||[]).map(async(b,i)=>{if(b.uri==null)return bin;if(b.uri.startsWith('data:'))return new Uint8Array(await (await fetch(b.uri)).arrayBuffer());
    if(!getFile)throw new Error('this .gltf needs its .bin file; open the .glb or the whole .zip instead');return getFile(b.uri)}));
  const acc=i=>{const a=j.accessors[i],n=NC[a.type],Ty=CT[a.componentType],out=new Float32Array(a.count*n);if(a.bufferView==null)return out;
    const bv=j.bufferViews[a.bufferView],src=bufs[bv.buffer],off=(bv.byteOffset||0)+(a.byteOffset||0),es=Ty.BYTES_PER_ELEMENT,stride=bv.byteStride||es*n;
    const dv=new DataView(src.buffer,src.byteOffset+off,Math.min(src.byteLength-off,stride*(a.count-1)+es*n));const norm=a.normalized?NORM[a.componentType]:0;
    const g={5120:'getInt8',5121:'getUint8',5122:'getInt16',5123:'getUint16',5125:'getUint32',5126:'getFloat32'}[a.componentType];
    for(let k=0;k<a.count;k++)for(let c=0;c<n;c++){let v=dv[g](k*stride+c*es,true);if(norm)v=Math.max(v/norm,-1);out[k*n+c]=v}
    return out};
  const accIdx=i=>{const a=j.accessors[i],bv=j.bufferViews[a.bufferView],src=bufs[bv.buffer],Ty=CT[a.componentType];
    const off=src.byteOffset+(bv.byteOffset||0)+(a.byteOffset||0);if(off%Ty.BYTES_PER_ELEMENT===0)return new Ty(src.buffer,off,a.count);
    return new Ty(src.buffer.slice(off,off+a.count*Ty.BYTES_PER_ELEMENT))};
  /* textures → small RGBA pixel grids we can sample on the CPU */
  const texCache={};
  async function texPixels(ti){if(ti==null)return null;if(ti in texCache)return texCache[ti];
    texCache[ti]=(async()=>{try{const t=j.textures[ti];const src=t.source??t.extensions?.EXT_texture_webp?.source??t.extensions?.KHR_texture_basisu?.source;const im=j.images[src];let blob;
        if(im.bufferView!=null){const bv=j.bufferViews[im.bufferView],b=bufs[bv.buffer];blob=new Blob([b.slice((bv.byteOffset||0),(bv.byteOffset||0)+bv.byteLength)],{type:im.mimeType||'image/png'})}
        else if(im.uri.startsWith('data:'))blob=await (await fetch(im.uri)).blob();else if(getFile)blob=new Blob([await getFile(im.uri)]);else return null;
        const bmp=await createImageBitmap(blob);const k=Math.min(1,1024/Math.max(bmp.width,bmp.height));const w=Math.max(1,Math.round(bmp.width*k)),h=Math.max(1,Math.round(bmp.height*k));
        const cv=document.createElement('canvas');cv.width=w;cv.height=h;const cx=cv.getContext('2d',{willReadFrequently:true});cx.drawImage(bmp,0,0,w,h);bmp.close?.();
        return{w,h,d:cx.getImageData(0,0,w,h).data}}catch(e){log('texture skipped',e.message);return null}})();
    return texCache[ti]}
  const mats=await Promise.all((j.materials||[]).map(async m=>{const pb=m.pbrMetallicRoughness||{},sg=m.extensions?.KHR_materials_pbrSpecularGlossiness;
    const f=(sg?.diffuseFactor||pb.baseColorFactor||[1,1,1,1]).slice(0,3).map(lin2srgb);const ti=(sg?.diffuseTexture||pb.baseColorTexture);
    return{f,tex:ti?await texPixels(ti.index):null,uv:ti?.texCoord||0}}));
  const defMat={f:[.8,.8,.8],tex:null,uv:0};
  /* walk the scene graph */
  const M=()=>new Float64Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const mul=(a,b)=>{const o=new Float64Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+r]*b[c*4+k];o[c*4+r]=s}return o};
  const trs=n=>{if(n.matrix)return Float64Array.from(n.matrix);const[tx,ty,tz]=n.translation||[0,0,0],[x,y,z,w]=n.rotation||[0,0,0,1],[sx,sy,sz]=n.scale||[1,1,1];
    return new Float64Array([(1-2*(y*y+z*z))*sx,2*(x*y+z*w)*sx,2*(x*z-y*w)*sx,0,2*(x*y-z*w)*sy,(1-2*(x*x+z*z))*sy,2*(y*z+x*w)*sy,0,2*(x*z+y*w)*sz,2*(y*z-x*w)*sz,(1-2*(x*x+y*y))*sz,0,tx,ty,tz,1])};
  const draws=[];const walk=(ni,pm,depth)=>{if(depth>64)return;const n=j.nodes[ni],m=mul(pm,trs(n));if(n.mesh!=null)draws.push({mesh:n.mesh,m});for(const c of n.children||[])walk(c,m,depth+1)};
  const sc=j.scenes?.[j.scene??0];if(sc)for(const r of sc.nodes||[])walk(r,M(),0);else (j.meshes||[]).forEach((_,i)=>draws.push({mesh:i,m:M()}));
  /* count triangles first so we can allocate once */
  let total=0;const prims=[];
  for(const d of draws)for(const p of j.meshes[d.mesh].primitives){const mode=p.mode??4;if(mode!==4&&mode!==5&&mode!==6)continue;if(p.attributes.POSITION==null)continue;
    const cnt=p.indices!=null?j.accessors[p.indices].count:j.accessors[p.attributes.POSITION].count;const tris=mode===4?Math.floor(cnt/3):Math.max(0,cnt-2);total+=tris;prims.push({p,m:d.m,mode,tris})}
  if(!total)throw new Error('no triangles found in this model');
  const stride=total>MAX_TRIS?Math.ceil(total/MAX_TRIS):1;if(stride>1)log('gltf thinning',total,'tris by',stride);
  const outN=prims.reduce((s,q)=>s+Math.ceil(q.tris/stride),0);const pos=new Float32Array(outN*9),col=new Float32Array(outN*9);let o=0,coloured=false;
  for(const{p,m,mode,tris}of prims){const P=acc(p.attributes.POSITION),mat=p.material!=null?mats[p.material]:defMat;
    const C=p.attributes.COLOR_0!=null?acc(p.attributes.COLOR_0):null,cn=C?NC[j.accessors[p.attributes.COLOR_0].type]:0;
    const UV=mat.tex&&p.attributes['TEXCOORD_'+mat.uv]!=null?acc(p.attributes['TEXCOORD_'+mat.uv]):null;
    const I=p.indices!=null?accIdx(p.indices):null;const idx=k=>I?I[k]:k;
    if(C||UV||mat.f.some(v=>Math.abs(v-mat.f[0])>.02||v<.7))coloured=true;
    for(let t=0;t<tris;t+=stride){let a,b,c;if(mode===4){a=idx(t*3);b=idx(t*3+1);c=idx(t*3+2)}else if(mode===5){a=idx(t);b=idx(t%2?t+2:t+1);c=idx(t%2?t+1:t+2)}else{a=idx(0);b=idx(t+1);c=idx(t+2)}
      const tri=[a,b,c];let cu=0,cv=0;if(UV){for(const v of tri){cu+=UV[v*2];cv+=UV[v*2+1]}cu/=3;cv/=3}
      for(const v of tri){const x=P[v*3],y=P[v*3+1],z=P[v*3+2];
        const wx=m[0]*x+m[4]*y+m[8]*z+m[12],wy=m[1]*x+m[5]*y+m[9]*z+m[13],wz=m[2]*x+m[6]*y+m[10]*z+m[14];
        pos[o]=wx;pos[o+1]=-wz;pos[o+2]=wy; /* glTF is Y-up; Duholo meshes arrive Z-up like STL */
        let r=mat.f[0],g=mat.f[1],bl=mat.f[2];
        if(C){r*=lin2srgb(C[v*cn]);g*=lin2srgb(C[v*cn+1]);bl*=lin2srgb(C[v*cn+2])}
        if(UV){/* sample a little inside the triangle so corners on a UV seam do not pick up the neighbouring island */
          const u=UV[v*2]*.8+cu*.2,w=UV[v*2+1]*.8+cv*.2,T=mat.tex;let px=Math.floor((u-Math.floor(u))*T.w),py=Math.floor((w-Math.floor(w))*T.h);
          px=Math.min(T.w-1,Math.max(0,px));py=Math.min(T.h-1,Math.max(0,py));const q=(py*T.w+px)*4;r*=T.d[q]/255;g*=T.d[q+1]/255;bl*=T.d[q+2]/255}
        col[o]=r;col[o+1]=g;col[o+2]=bl;o+=3}}}
  const used=o/3;return{pos:used===outN*3?pos:pos.slice(0,o),col:coloured?(used===outN*3?col:col.slice(0,o)):null,tris:o/9,thinned:stride>1}}

/* opens a GLB / glTF / zip picked from Files */
async function openFile(f,meta){toast('Opening '+f.name+'…',20000);await new Promise(r=>setTimeout(r,50));
  try{const r=await parseAny(await f.arrayBuffer());if(r.fallback)return D().loadFile(new File([r.fallback.data],r.fallback.name));
    const name=(meta?.name||f.name).replace(/\.(glb|gltf|zip)$/i,'');await D().addParsed(name,r,meta?.credit?{credit:meta.credit,source:meta.source,url:meta.url}:{});
    if(r.thinned)toast(name+' was very detailed, so Duholo is showing every other triangle to keep it smooth.',6000);log('gltf loaded',name,r.tris)}
  catch(e){toast('Could not open that file: '+e.message,7000);log('gltf fail',e.message)}}

/* =====================================================================
   UI
   ===================================================================== */
const css=`
#browse .sheet{max-height:92%;height:92%;display:flex;flex-direction:column}
#browse .tabs{display:flex;gap:6px;margin:4px 0 10px}
#browse .tabs button{flex:1;padding:9px 6px;border-radius:12px;background:#252b40;min-height:40px;font-size:14px}
#browse .tabs button.on{background:#e9edff;color:#141a33;font-weight:700}
#browse .pane{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;user-select:text;-webkit-user-select:text}
#browse .bar{display:flex;gap:8px;margin-bottom:8px}
#browse input[type=search],#browse input[type=password],#browse input[type=text]{flex:1;min-height:44px;padding:0 14px;border-radius:14px;border:1.5px solid #3a4262;background:#0d1018;color:#eef2ff;font:inherit;font-size:16px;user-select:text;-webkit-user-select:text}
#browse .chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:6px;touch-action:pan-x}
#browse .chips button{flex:none;padding:7px 12px;border-radius:16px;background:#1f2438;font-size:13px;min-height:36px;white-space:nowrap}
#browse .chips button.on{background:#3d6bff;color:#fff}
#browse .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
#browse .tile{position:relative;border-radius:14px;overflow:hidden;background:#1f2438;text-align:left;padding:0;display:flex;flex-direction:column}
#browse .tile img{width:100%;aspect-ratio:16/10;object-fit:cover;background:#0b0d14;display:block}
#browse .tile .t{padding:7px 9px 9px;font-size:13px;line-height:1.25}
#browse .tile .t b{display:block;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#browse .tile .t span{color:#9aa6c8;font-size:12px}
#browse .muted{color:#9aa6c8;font-size:13px}
#browse .note{background:#1b2033;border-radius:14px;padding:12px 14px;margin:8px 0;font-size:14px}
#browse .note ol{margin:6px 0 0;padding-left:20px}#browse .note li{margin:4px 0}
#browse a{color:#9db4ff}
#browse .det img{width:100%;max-height:42vh;object-fit:contain;border-radius:14px;background:#0b0d14}
#browse .det h3{font-size:18px;color:#eef2ff;margin:10px 0 2px}
#browse .btn{width:100%}
#browse .credit{font-size:11px;color:#7f8ab0;text-align:center;margin:10px 0 2px}
#browse .list button.item{display:flex;justify-content:space-between;align-items:center;width:100%;padding:12px 14px;border-radius:12px;background:#1f2438;margin:6px 0;text-align:left;min-height:48px}
#browse .row2{display:flex;gap:8px}#browse .row2>*{flex:1}
`;
const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);

const layer=document.createElement('div');layer.className='layer';layer.id='browse';layer.setAttribute('role','dialog');layer.setAttribute('aria-modal','true');layer.setAttribute('aria-label','Browse models');
layer.innerHTML=`<div class="scrim" data-bclose></div><div class="sheet">
  <h2>Browse models <button class="x" data-bclose aria-label="Close">×</button></h2>
  <div class="tabs" role="tablist"><button data-tab="pop" class="on">Popular</button><button data-tab="rodin">My Rodin</button><button data-tab="more">More sites</button></div>
  <div class="pane" id="bPane"></div></div>`;
document.body.appendChild(layer);
for(const x of layer.querySelectorAll('[data-bclose]'))x.onclick=()=>layer.classList.remove('open');
for(const b of layer.querySelectorAll('[data-tab]'))b.onclick=()=>show(b.dataset.tab);
const pane=()=>$('bPane');
function open(tab){D()?.closeAll?.();layer.classList.add('open');show(tab||cur.tab)}
const cur={tab:'pop',q:'',sort:'-likeCount',cat:'',results:[],next:null,busy:false,scroll:0};
function show(tab){if(cur.tab==='pop'&&pane().querySelector('.grid'))cur.scroll=pane().scrollTop;cur.tab=tab;for(const b of layer.querySelectorAll('[data-tab]'))b.classList.toggle('on',b.dataset.tab===tab);
  ({pop:renderPop,rodin:renderRodin,more:renderMore})[tab]()}

/* hook into the existing Models sheet */
function hookLibrary(){const of=$('openFile');if(!of||$('openBrowse'))return;of.textContent='Open an STL, 3MF or GLB file';
  const b=document.createElement('button');b.className='btn';b.id='openBrowse';b.style.marginTop='14px';b.textContent='Browse popular and Rodin models';b.onclick=()=>open('pop');of.parentNode.insertBefore(b,of);of.classList.add('ghost')}
hookLibrary();

/* ---------------- Popular: Sketchfab ---------------- */
const SF='https://api.sketchfab.com/v3';
const CATS=[['','Everything'],['characters-creatures','Characters'],['animals-pets','Animals'],['cars-vehicles','Vehicles'],['science-technology','Sci-fi & tech'],['nature-plants','Nature'],['food-drink','Food'],['furniture-home','Home'],['art-abstract','Art'],['sports-fitness','Sport']];
const SORTS=[['-likeCount','Most liked'],['-viewCount','Most viewed'],['-publishedAt','Newest']];
function renderPop(){const P=pane();
  P.innerHTML=`<div class="bar"><input type="search" id="bQ" placeholder="Search Sketchfab, e.g. dragon, robot, car" enterkeyhint="search" value="${esc(cur.q)}"></div>
  <div class="chips" id="bSort">${SORTS.map(([v,l])=>`<button data-v="${v}" class="${cur.sort===v?'on':''}">${l}</button>`).join('')}</div>
  <div class="chips" id="bCat">${CATS.map(([v,l])=>`<button data-v="${v}" class="${cur.cat===v?'on':''}">${l}</button>`).join('')}</div>
  <div class="grid" id="bGrid"></div><div id="bMore" class="muted" style="text-align:center;padding:14px"></div>
  <div class="credit">Models provided by Sketchfab. Each one shows its author and licence.</div>`;
  const q=$('bQ');q.onkeydown=e=>{if(e.key==='Enter'){q.blur();cur.q=q.value.trim();search(true)}};q.onsearch=()=>{cur.q=q.value.trim();search(true)};
  for(const b of $('bSort').children)b.onclick=()=>{cur.sort=b.dataset.v;renderPop();search(true)};
  for(const b of $('bCat').children)b.onclick=()=>{cur.cat=b.dataset.v;renderPop();search(true)};
  if(cur.results.length){drawTiles(cur.results,true);pane().scrollTop=cur.scroll}else search(true);
  P.onscroll=()=>{if(cur.tab==='pop'&&!cur.busy&&cur.next&&P.scrollTop+P.clientHeight>P.scrollHeight-400)search(false)}}
async function search(fresh){if(cur.busy)return;cur.busy=true;const more=$('bMore');if(more)more.textContent='Loading…';
  try{let url=cur.next;if(fresh){cur.results=[];const p=new URLSearchParams({type:'models',downloadable:'true',sort_by:cur.sort,count:'24',max_face_count:'600000',archives_max_size:'80000000'});
      if(cur.q)p.set('q',cur.q);if(cur.cat)p.set('categories',cur.cat);if(!cur.q&&!cur.cat&&cur.sort!=='-publishedAt')p.set('staffpicked','true');url=SF+'/search?'+p}
    if(!url){cur.busy=false;return}
    const r=await fetch(url);if(!r.ok)throw new Error('Sketchfab answered '+r.status);const j=await r.json();
    cur.next=j.next||null;const items=(j.results||[]).filter(x=>x.isDownloadable!==false);cur.results.push(...items);if(cur.tab==='pop')drawTiles(fresh?cur.results:items,fresh);
    if(more)more.textContent=cur.results.length?(cur.next?'':'That is everything.'):'Nothing found. Try another word.'}
  catch(e){log('sketchfab search fail',e.message);if(more)more.innerHTML='Could not reach Sketchfab ('+esc(e.message)+'). Check the connection and try again.'}
  cur.busy=false}
function thumb(m,w){const im=(m.thumbnails?.images||[]).slice().sort((a,b)=>a.width-b.width);return(im.find(i=>i.width>=w)||im[im.length-1]||{}).url||''}
const lic=m=>m.license?.label||m.license?.slug||(typeof m.license==='string'?m.license:'')||'see Sketchfab';
const who=m=>m.user?.displayName||m.user?.username||'unknown';
const kfmt=n=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1e3?(n/1e3).toFixed(n>=1e4?0:1)+'k':String(n||0);
function drawTiles(items,fresh){const g=$('bGrid');if(!g)return;if(fresh)g.innerHTML='';
  for(const m of items){const b=document.createElement('button');b.className='tile';
    b.innerHTML=`<img loading="lazy" alt="" src="${esc(thumb(m,256))}"><div class="t"><b></b><span></span></div>`;
    b.querySelector('b').textContent=m.name;b.querySelector('span').textContent=who(m)+' · ♥ '+kfmt(m.likeCount)+' · '+kfmt(m.faceCount)+' tris';
    b.onclick=()=>detail(m);g.appendChild(b)}}
function detail(m){cur.scroll=pane().scrollTop;const P=pane();const tok=keys.get('sketchfab');
  P.innerHTML=`<div class="det"><button class="link" id="bBack" style="margin:0 0 6px">‹ Back to results</button>
    <img alt="" src="${esc(thumb(m,1024))}"><h3></h3>
    <div class="muted" id="bBy"></div>
    <div class="note" id="bLic"></div>
    <button class="btn" id="bGet">${tok?'Show it in Duholo':'Show it in Duholo (needs a free Sketchfab token)'}</button>
    <button class="btn ghost" id="bSite">Open on Sketchfab</button>
    <div id="bTok"></div></div>`;
  P.querySelector('h3').textContent=m.name;
  $('bBy').innerHTML='by <a target="_blank" rel="noopener"></a> · ♥ '+kfmt(m.likeCount)+' · '+kfmt(m.viewCount)+' views · '+kfmt(m.faceCount)+' triangles';
  const a=$('bBy').querySelector('a');a.textContent=who(m);a.href=m.user?.profileUrl||'https://sketchfab.com/'+encodeURIComponent(m.user?.username||'');
  $('bLic').textContent='Licence: '+lic(m)+'. Duholo keeps the author and licence with the model on your phone. Downloads stay on this phone and are never added to the public Duholo site.';
  $('bBack').onclick=()=>{renderPop()};$('bSite').onclick=()=>window.open(m.viewerUrl||('https://sketchfab.com/3d-models/'+m.uid),'_blank','noopener');
  $('bGet').onclick=()=>keys.get('sketchfab')?downloadSF(m):tokenForm();P.scrollTop=0}
function tokenForm(after){const box=$('bTok');if(!box)return;
  box.innerHTML=`<div class="note"><b>One-time setup: your Sketchfab token</b><ol>
    <li>Make a free account or sign in at <a href="https://sketchfab.com/signup" target="_blank" rel="noopener">sketchfab.com</a>.</li>
    <li>Open <a href="https://sketchfab.com/settings/password" target="_blank" rel="noopener">Settings › Password &amp; API</a> and copy the <b>API token</b>.</li>
    <li>Come back here and paste it below. It stays in this browser on this phone and is only ever sent to Sketchfab. Do not paste it anywhere else, including chats.</li></ol>
    <div class="bar" style="margin-top:10px"><input type="password" id="bTokIn" placeholder="Paste Sketchfab API token" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <button class="btn" id="bTokSave">Save on this phone</button></div>`;
  $('bTokSave').onclick=()=>{const v=$('bTokIn').value.trim();if(!/^[A-Za-z0-9]{20,64}$/.test(v))return toast('That does not look like a Sketchfab API token (it is a long string of letters and numbers).',5000);
    keys.set('sketchfab',v);$('bTokIn').value='';box.innerHTML='';const g=$('bGet');if(g)g.textContent='Show it in Duholo';toast('Token saved on this phone.');after?.()};
  box.scrollIntoView({behavior:'smooth',block:'nearest'})}
async function downloadSF(m){const g=$('bGet');const busy=t=>{if(g){g.disabled=!!t;g.textContent=t||'Show it in Duholo'}};
  busy('Asking Sketchfab…');let r;
  try{r=await fetch(SF+'/models/'+m.uid+'/download',{headers:{Authorization:'Token '+keys.get('sketchfab')}})}
  catch(e){busy('');log('sf download blocked',e.message);return note('Sketchfab blocked the download from inside the app. Tap Open on Sketchfab, choose Download › glTF or GLB, save it to Files, then in Duholo tap Models › Open a file.')}
  if(r.status===401){busy('');keys.set('sketchfab','');note('Sketchfab did not accept the saved token, so it has been forgotten. Paste a fresh one.');return tokenForm(()=>downloadSF(m))}
  if(!r.ok){busy('');return note('Sketchfab said no ('+r.status+'). This model may not be downloadable any more, or you may need to accept its licence on the Sketchfab page once.')}
  const j=await r.json();const f=j.glb||j.gltf;if(!f?.url){busy('');return note('Sketchfab did not offer a GLB or glTF version of this model.')}
  if(f.size>120e6){busy('');return note('This model is '+Math.round(f.size/1e6)+' MB, too big to handle well on a phone. Try another.')}
  try{const buf=await fetchProgress(f.url,f.size,p=>busy('Downloading '+p+'%'));busy('Building the hologram…');
    const credit='by '+who(m)+' ('+lic(m)+') via Sketchfab';
    await openFile(new File([buf],m.name+(j.glb?'.glb':'.zip')),{name:m.name,credit,source:'sketchfab',url:m.viewerUrl});busy('')}
  catch(e){busy('');log('sf fetch fail',e.message);note('The download failed ('+e.message+'). Try again, or use Open on Sketchfab.')}}
async function fetchProgress(url,size,cb){const r=await fetch(url);if(!r.ok)throw new Error('download '+r.status);if(!r.body||!size)return r.arrayBuffer();
  const rd=r.body.getReader(),parts=[];let got=0,last=-1;for(;;){const{done,value}=await rd.read();if(done)break;parts.push(value);got+=value.length;const p=Math.min(99,Math.floor(got/size*100));if(p!==last){last=p;cb(p)}}
  return await new Blob(parts).arrayBuffer()}
function note(t){const box=$('bTok');if(box){box.innerHTML='<div class="note"></div>';box.firstChild.textContent=t;box.scrollIntoView({behavior:'smooth',block:'nearest'})}else toast(t,7000)}

/* ---------------- My Rodin ---------------- */
const RODIN='https://api.hyper3d.com/api/v2';
function rodinList(){try{return JSON.parse(localStorage.getItem('duholo.rodin')||'[]')}catch(e){return[]}}
function rodinSave(l){localStorage.setItem('duholo.rodin',JSON.stringify(l.slice(0,60)))}
function renderRodin(){const P=pane();const has=!!keys.get('rodin');const list=rodinList();
  P.innerHTML=`<div class="note"><b>Easiest way (works today)</b><ol>
      <li>Open <a href="https://hyper3d.ai/" target="_blank" rel="noopener">hyper3d.ai</a> and sign in.</li>
      <li>Open one of your models, tap <b>Download</b> and pick <b>GLB</b> (keeps colours) or STL.</li>
      <li>Save it to Files, come back here, close this sheet and tap <b>Open an STL, 3MF or GLB file</b>.</li></ol>
      <div class="muted" style="margin-top:6px">It is then kept in My models on this phone.</div></div>
    <button class="btn" id="rOpen">Open a downloaded Rodin file</button>
    <h3 style="margin-top:22px">Fetch straight from Rodin (needs an API key)</h3>
    <div class="muted">Rodin's API can fetch a model by its task ID but cannot list your past models, so you add each one once. API use may need a Rodin plan with API access.</div>
    <div id="rKey" style="margin-top:8px"></div>
    <div class="bar" style="margin-top:8px"><input type="text" id="rId" placeholder="Task ID (uuid)" autocomplete="off" autocapitalize="off" spellcheck="false"><input type="text" id="rName" placeholder="Name" style="max-width:38%"></div>
    <button class="btn ghost" id="rAdd">Add and show it</button>
    <div class="list" id="rList">${list.map((x,i)=>`<button class="item" data-i="${i}"><span></span><span class="muted">Show ›</span></button>`).join('')}</div>`;
  $('rOpen').onclick=()=>{layer.classList.remove('open');$('file').click()};
  const k=$('rKey');
  if(has)k.innerHTML='<div class="row2"><div class="muted" style="align-self:center">Rodin key saved on this phone.</div><button class="btn ghost" id="rForget" style="margin:0">Forget key</button></div>';
  else k.innerHTML=`<div class="note">Create a key at <a href="https://hyper3d.ai/features/api" target="_blank" rel="noopener">hyper3d.ai (API page)</a> and paste it here. It stays on this phone and is only sent to Rodin. Never paste it into a chat.
    <div class="bar" style="margin-top:8px"><input type="password" id="rKeyIn" placeholder="Paste Rodin API key" autocomplete="off" autocapitalize="off" spellcheck="false"></div><button class="btn" id="rKeySave" style="margin-top:4px">Save on this phone</button></div>`;
  if(has)$('rForget').onclick=()=>{keys.set('rodin','');renderRodin();toast('Rodin key removed from this phone.')};
  else $('rKeySave').onclick=()=>{const v=$('rKeyIn').value.trim();if(v.length<16)return toast('That looks too short for a Rodin API key.');keys.set('rodin',v);renderRodin();toast('Rodin key saved on this phone.')};
  [...$('rList').children].forEach(b=>{const x=list[+b.dataset.i];b.firstChild.textContent=x.name||x.id.slice(0,8);b.onclick=()=>rodinFetch(x)});
  $('rAdd').onclick=()=>{const id=$('rId').value.trim(),name=$('rName').value.trim()||'Rodin '+id.slice(0,6);
    if(!/^[0-9a-f-]{16,64}$/i.test(id))return toast('That does not look like a Rodin task ID.');if(!keys.get('rodin'))return toast('Save your Rodin API key first.');
    const l=rodinList().filter(x=>x.id!==id);l.unshift({id,name});rodinSave(l);rodinFetch({id,name})}}
async function rodinFetch(x){toast('Asking Rodin for '+x.name+'…',15000);
  try{const r=await fetch(RODIN+'/download',{method:'POST',headers:{Authorization:'Bearer '+keys.get('rodin'),'Content-Type':'application/json'},body:JSON.stringify({task_uuid:x.id})});
    if(r.status===401||r.status===403)throw new Error('Rodin did not accept the key ('+r.status+')');if(!r.ok)throw new Error('Rodin answered '+r.status);
    const j=await r.json();if(j.error)throw new Error(String(j.error));const files=j.list||[];
    const f=files.find(f=>/\.glb(\?|$)/i.test(f.name||f.url))||files.find(f=>/\.stl(\?|$)/i.test(f.name||f.url))||files.find(f=>/\.zip(\?|$)/i.test(f.name||f.url));
    if(!f)throw new Error('no GLB or STL in that task yet. Is it finished?');
    const buf=await (await fetch(f.url)).arrayBuffer();const ext=(/\.(glb|stl|zip)/i.exec(f.name||f.url)||[,'glb'])[1].toLowerCase();
    const file=new File([buf],x.name+'.'+ext);if(ext==='stl')return D().loadFile(file);await openFile(file,{name:x.name,credit:'made with Hyper3D Rodin',source:'rodin'})}
  catch(e){log('rodin fail',e.message);toast((e instanceof TypeError?'The browser was blocked from reaching Rodin directly. Use the Download › GLB route above instead.':'Could not fetch it: '+e.message),8000)}}

/* ---------------- More sites ---------------- */
function renderMore(){pane().innerHTML=`
  <div class="note"><b>Printables</b> (Prusa) has thousands of free, popular print models. It has no public API, so browse it in Safari:<br>
    <a href="https://www.printables.com/model?ordering=-likes_count" target="_blank" rel="noopener">Most liked on Printables ›</a><br>
    Download a model's STL or 3MF to Files, then tap Open a file in Duholo.</div>
  <div class="note"><b>Thingiverse</b> is the biggest print library:<br>
    <a href="https://www.thingiverse.com/?sort=popular" target="_blank" rel="noopener">Popular on Thingiverse ›</a><br>
    Same route: Download all files, open the STL in Duholo.</div>
  <div class="note"><b>MakerWorld</b> (Bambu Lab) gives 3MF files that open in colour:<br>
    <a href="https://makerworld.com/en" target="_blank" rel="noopener">Trending on MakerWorld ›</a></div>
  <div class="note"><b>NASA 3D Resources</b> has free public-domain spacecraft and planets:<br>
    <a href="https://science.nasa.gov/3d-resources/" target="_blank" rel="noopener">NASA 3D models ›</a></div>
  <button class="btn ghost" id="mOpen">Open a downloaded file</button>
  <div class="row2" style="margin-top:14px"><button class="btn ghost" id="mForget" style="margin:0">Forget my Sketchfab token</button></div>`;
  $('mOpen').onclick=()=>{layer.classList.remove('open');$('file').click()};
  $('mForget').onclick=()=>{keys.set('sketchfab','');toast('Sketchfab token removed from this phone.')}}

window.DuholoBrowse={open,openFile,parseAny};
})();
