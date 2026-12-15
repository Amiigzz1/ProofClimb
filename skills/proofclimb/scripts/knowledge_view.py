"""Standalone, offline neighborhood viewer for a ProofClimb snapshot."""
import base64
import hashlib
import json


_HTML = """<!doctype html>
<html lang="LANGUAGE" dir="DIRECTION"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-HASH'; base-uri 'none'; form-action 'none'">
<title>ProofClimb · TITLE</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6f6;color:#142940;font:15px/1.55 system-ui,Tahoma,sans-serif}
header{background:#112942;color:#fff;border-bottom:4px solid #34c6a5}
main,header>div{max-width:1440px;margin:auto;padding:22px clamp(12px,3vw,44px)}
header>div,.row,.tabs{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.brand{font-weight:700;letter-spacing:2px;font-size:12px;color:#82f2d5}
h1,h2,h3,p{margin:0}h1{font-size:clamp(24px,3vw,33px);margin-top:4px}h2{font-size:18px}h3{font-size:15px}
.metrics{display:flex;gap:24px;color:#c5daea;font-size:13px}.metric strong{display:block;color:white;font-size:24px}
.filters,.work{display:grid;gap:14px}.filters{grid-template-columns:2fr repeat(3,1fr);margin-bottom:18px}.work{grid-template-columns:minmax(0,1.9fr) minmax(315px,1fr)}
input,select,button{font:inherit;border:1px solid #ccdade;border-radius:9px;background:white;color:#132f4b;padding:9px 11px;min-width:0}
input,select{width:100%;height:45px}label{min-width:0;display:grid;gap:5px;color:#466078;font-size:14px;font-weight:600}
button,summary{cursor:pointer;font-weight:600}button{font-size:14px;color:#0c6b62}button:hover:not(:disabled){background:#e1f4ef}
button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #2ba994;outline-offset:1px}
.card{background:white;border:1px solid #dce4e6;border-radius:16px;min-width:0;padding:18px;box-shadow:0 5px 14px #16294106}
#map{border-radius:12px;margin:12px 0;background:radial-gradient(#cbdcdf .85px,transparent .9px) 0 0/16px 16px,#f6f9fa;overflow:hidden}
svg{display:block;width:100%}svg text{font-size:13px;font-weight:600;direction:ltr}g[role]{cursor:pointer}
g[role]:hover rect,g[role]:focus rect{stroke:#142940;stroke-width:2.2}g[role]:focus{outline:none}
#details{display:flex;flex-direction:column;gap:12px;overflow-wrap:anywhere}
.note,.muted,small{color:#556e80;font-size:13px}.note{padding:14px;background:#edf3f6;border-radius:10px}
.pill{border-radius:20px;font-weight:700;background:#e5f7ef;color:#0a6e62;font-size:13px;padding:5px 11px;display:inline-block}
.disputed{background:#ffede8;color:#a6361f}.candidate{background:#fff3d7;color:#865b12}
.triple{font-size:18px;font-weight:650;line-height:1.7}.triple bdi{display:block}
.verb{color:#097161;font-size:15px}.source{border-inline-start:3px solid #51b9a9;background:#f4f8f9;padding:10px;margin:7px 0;border-radius:7px}
code,bdi{overflow-wrap:anywhere}code{color:#456079;font-size:12px;display:block;direction:ltr;unicode-bidi:isolate}
#refs{overflow:auto;max-height:420px}#refs details{font-size:13px;margin-top:7px}#refs summary{color:#156b73}
.audit{margin:16px 0}.audit[open] summary{margin-bottom:14px}.issues{max-height:310px;overflow:auto;overflow-wrap:anywhere}
.issue{padding:6px 0;border-top:1px solid #e5eced}.tabs{justify-content:flex-start}
#reset{border:none;background:none;padding:4px}#center{font-size:14px;margin:10px 0 3px}
#empty{padding:36px 18px;text-align:center}footer{display:grid;gap:5px}
@media(max-width:920px){.filters{grid-template-columns:1fr 1fr}.work{grid-template-columns:minmax(0,1fr)}.metric strong{font-size:20px}}
@media(max-width:540px){main{padding:12px 8px}.card{padding:12px}.filters{gap:8px}input,select{padding:8px 6px;font-size:14px}.metrics{gap:14px}.brand{font-size:11px}.filters label:first-child{grid-column:span 2}.filters label:last-child{grid-column:span 2}}
</style></head>
<body><header><div><div><span class="brand" dir="ltr">◩ PROOFCLIMB</span><h1>TITLE</h1></div><div class="metrics" id="metrics"></div></div></header>
<main>
<div class="filters">
<label><span data-key="search"></span><input type="search" dir="auto" id="search"></label>
<label><span data-key="kind"></span><select id="kind"></select></label>
<label><span data-key="grade"></span><select id="grade"></select></label>
<label><span data-key="date"></span><input type="date" id="date"></label>
</div>
<div class="work">
<section class="card">
<div class="row"><h2 data-key="focus"></h2><button id="reset" data-key="reset"></button></div>
<select id="center" dir="ltr"></select>
<div class="muted" id="count"></div>
<div id="map"></div>
<div class="row"><div class="tabs"><button id="prev" data-key="prev"></button><button id="next" data-key="next"></button></div><small id="range"></small></div>
</section>
<section class="card" id="details" aria-live="polite"></section>
</div>
<details class="card audit"><summary id="audit"></summary><div class="issues" id="issues"></div></details>
<footer><div class="muted" data-key="caution"></div><code id="revision"></code></footer>
</main>
<script type="application/json" id="dataset">DATA</script>
<script>CODE</script>
</body></html>"""


_JS = r"""
'use strict'
const data=JSON.parse(document.getElementById('dataset').textContent)
const ar=document.documentElement.lang==='ar'
const t=(en,arabic)=>ar?arabic:en
const $=id=>document.getElementById(id)
const words={
 search:t('Search IDs, aliases or predicates','ابحث بالمعرّف أو الاسم أو العلاقة'),
 kind:t('Entity type','نوع الكيان'),grade:t('Evidence','قوة الدليل'),date:t('As of','في تاريخ'),
 focus:t('Explore a neighborhood','استكشاف العلاقات'),reset:t('Reset','إعادة ضبط'),
 prev:t('Previous','السابق'),next:t('Next','التالي'),all:t('All','الكل'),
 candidate:t('Candidate','مقترحة'),disputed:t('Disputed','متعارضة'),
 sourced:t('Sourced','لها مصدر'),corroborated:t('Corroborated','متعددة المصادر'),
 caution:t('Local snapshot. Arrows follow assertions. Select a connection for its evidence. A source is not proof of execution.',
 'لقطة محلية. الأسهم بتوضح اتجاه العلاقة. اختر وصلة لعرض أدلتها. وجود مصدر وحده لا يثبت التنفيذ.')}
document.querySelectorAll('[data-key]').forEach(e=>e.textContent=words[e.dataset.key])
$('center').setAttribute('aria-label',words.focus)
$('revision').textContent='SHA-256  '+data.revision
function add(parent,tag,text,cls){
 const el=document.createElement(tag)
 if(cls)el.className=cls
 if(text!=null)el.textContent=text
 parent.append(el)
 return el
}
function metric(value,name){
 const m=add($('metrics'),'div',null,'metric')
 add(m,'strong',value)
 add(m,'span',name)
}
metric(data.files,t('Files','ملفات'))
metric(data.facts.length,t('Relations','علاقات'))
metric(data.conflicts.length,t('Conflicts','تعارضات'))
metric(data.held.length,t('Held','قيد المراجعة'))
for(const name of ['kind','grade'])$(name).add(new Option(words.all,''))
for(const k of Object.keys(data.schema.kinds).sort())$('kind').add(new Option(k,k))
for(const grade of ['corroborated','sourced','candidate','disputed'])$('grade').add(new Option(words[grade],grade))
const norm=s=>s.normalize('NFC').trim().toLowerCase()
const active=(x,d)=>!d||((!x.valid_from||x.valid_from<=d)&&(!x.valid_to||d<x.valid_to))
const degree=new Map(),grades=new Map()
const type=id=>id.split(':',1)[0]
let current='',page=0,choice='',near=[],names=new Map()
function update(){
 const date=$('date').value,term=norm($('search').value),kind=$('kind').value,filter=$('grade').value
 const disputed=new Set()
 for(const c of data.conflicts)if(active(c,date)){disputed.add(c.left);disputed.add(c.right)}
 degree.clear()
 names.clear()
 for(const group of Object.values(data.aliases)){
   for(const a of group)if(active(a,date)){
     if(!names.has(a.subject))names.set(a.subject,new Set())
     names.get(a.subject).add(a.object)
   }
 }
 const matching=new Set()
 if(term)for(const [id,set] of names)if([...set].some(n=>norm(n).includes(term)))matching.add(id)
 for(const f of data.facts){
   if(!active(f,date))continue
   const g=disputed.has(f.id)?'disputed':f.grade==='disputed'?(f.support>1?'corroborated':f.support?'sourced':'candidate'):f.grade
   grades.set(f.id,g)
   if(filter&&filter!==g)continue
   for(const id of new Set([f.subject,f.object])){
     if(kind&&type(id)!==kind)continue
     if(term&&!matching.has(id)&&!norm(id).includes(term)&&!norm(f.predicate).includes(term))continue
     if(!degree.has(id))degree.set(id,[])
     degree.get(id).push(f)
   }
 }
 const ids=[...degree.keys()].sort((a,b)=>degree.get(b).length-degree.get(a).length||a.localeCompare(b))
 if(!degree.has(current))current=ids[0]||''
 $('center').replaceChildren()
 for(const id of ids.slice(0,300))$('center').add(new Option(id+'   ·   '+degree.get(id).length,id))
 if(current&&!ids.slice(0,300).includes(current))$('center').add(new Option(current,current))
 $('center').value=current
 $('center').disabled=!current
 $('count').textContent=t(ids.length+' matching entities',ids.length+' كيان مطابق')+
   (ids.length>300?t(' · Showing 300, narrow the search',' · أول ٣٠٠ فقط، خصّص البحث'):'')
 near=degree.get(current)||[]
 page=0
 choice=''
 draw()
}

function source(parent,e){
 const block=add(parent,'div',null,'source')
 add(block,'bdi',e.file)
 add(block,'code',e.at+'   '+(e.method||''))
 add(block,'code',e.sha256)
 return block
}
function detail(f){
 const box=$('details')
 box.replaceChildren()
 if(!f){add(box,'p',t('No matches. Try a wider filter.','لا توجد نتائج. وسّع نطاق البحث.'),'note');return}
 const grade=grades.get(f.id)
 const head=add(box,'div',null,'row')
 add(head,'h2',t('Evidence','الأدلة'))
 add(head,'span',words[grade], 'pill '+grade)
 const trip=add(box,'div',null,'triple')
 add(trip,'bdi',f.subject)
 add(trip,'bdi',(f.negative?'!':'')+f.predicate,'verb')
 add(trip,'bdi',f.object)
 add(box,'span',[...(names.get(current)||[])].slice(0,4).join(' · '),'muted')
 if(f.valid_from||f.valid_to){
   const p=add(box,'p',t('Validity, end exclusive ','سريان حتى ما قبل تاريخ النهاية '),'note')
   add(p,'bdi','['+(f.valid_from||'−∞')+', '+(f.valid_to||'∞')+')').dir='ltr'
 }
 const other=f.subject===current?f.object:f.subject
 if(other!==current){
   const b=add(box,'button',t('Explore ','استكشف ')+other)
   b.onclick=()=>{clear();current=other;update()}
 }
 add(box,'h3',t('Source references','مراجع المصادر')+' · '+f.evidence.length)
 const refs=add(box,'div')
 refs.id='refs'
 for(const e of f.evidence.slice(0,80)){
   const block=source(refs,e)
   if(e.via?.length){
     const d=add(block,'details')
     add(d,'summary',t('Identity evidence','دليل تطابق الهوية'))
     for(const a of e.via)source(d,a)
   }
 }
 if(f.evidence.length>80)add(refs,'small',t('First 80 references shown','تظهر أول ٨٠ إحالة'))
}
const size=6
function draw(){
 const map=$('map'),start=page*size,batch=near.slice(start,start+size)
 map.replaceChildren()
 $('prev').disabled=!page
 $('next').disabled=start+size>=near.length
 $('range').textContent=near.length?(start+1)+'–'+(start+batch.length)+' / '+near.length:'0'
 const selected=batch.find(f=>f.id===choice)||batch[0]
 detail(selected)
 if(!selected){add(map,'div',t('No matching connections','لا توجد علاقات مطابقة')).id='empty';return}
 const w=Math.max(290,map.clientWidth),h=Math.max(250,batch.length*72+20),mid=h/2
 const x=Math.min(180,w*.35),y=Math.min(260,w*.48)
 const pos=ar?n=>w-n:n=>n
 function el(parent,tag,attr,value){
   const node=document.createElementNS('http://www.w3.org/2000/svg',tag)
   for(const [k,v] of Object.entries(attr))node.setAttribute(k,v)
   if(value!=null)node.textContent=value
   parent.append(node)
   return node
 }
 const svg=el(map,'svg',{viewBox:'0 0 '+w+' '+h})
 function title(parent,cx,cy,width,content,color){
   const n=Math.max(5,Math.floor((width-10)/8))
   const text=content.length>n?content.slice(0,Math.floor(n*.5))+'…'+content.slice(-Math.floor(n*.5)+1):content
   const node=el(parent,'text',{x:cx,y:cy,fill:color,'text-anchor':'middle'},text)
   if(node.getComputedTextLength()>width-8){node.setAttribute('textLength',width-8);node.setAttribute('lengthAdjust','spacingAndGlyphs')}
 }
 for(const [i,f] of batch.entries()){
   const out=current===f.subject,id=out?f.object:f.subject
   const row=(i+.5)*h/batch.length,active=selected===f,g=grades.get(f.id)
   const color=g==='disputed'?'#bc4128':g==='candidate'?'#a86c0a':'#007563'
   const group=el(svg,'g',{tabindex:0,role:'button','aria-pressed':active,'aria-label':[f.subject,f.negative?'!':'',f.predicate,f.object].join(' ')})
   el(group,'title',{},id)
   const from=x+8,to=w-8-y,half=(from+to)/2
   const edge=el(svg,'path',{d:'M'+pos(from)+' '+mid+' C'+pos(half)+' '+mid+' '+pos(half)+' '+row+' '+pos(to)+' '+row,
     stroke:color,'stroke-width':active?3:1.6,'stroke-dasharray':g==='candidate'?'4 4':'none',fill:'none',cursor:'pointer'})
   const tip=out?to:from,ty=out?row:mid,base=tip+(out?-8:8)
   el(svg,'path',{d:'M'+pos(tip)+' '+ty+' L'+pos(base)+' '+(ty-4)+' V'+(ty+4)+' Z',fill:color})
   el(group,'rect',{x:ar?8:to,y:row-27,width:y,height:54,rx:10,fill:active?color:'white',stroke:color})
   title(group,pos(to+y/2),row-4,y,id,active?'white':'#142940')
   title(group,pos(to+y/2),row+15,y,(out?'→ ':'← ')+(f.negative?'!':'')+f.predicate,active?'white':color)
   function pick(){choice=f.id;draw();map.querySelectorAll('g')[i].focus({preventScroll:true})}
   group.onclick=edge.onclick=pick
   group.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick()}}
 }
 el(svg,'rect',{x:ar?w-8-x:8,y:mid-31,width:x,height:62,rx:12,fill:'#162f4b'})
 title(svg,pos(8+x/2),mid-6,x,current,'white')
 title(svg,pos(8+x/2),mid+15,x,t(near.length+' links',near.length+' علاقة'),'#8cebd3')
}
function clear(){for(const id of ['kind','search','grade'])$(id).value=''}
$('reset').onclick=()=>{clear();$('date').value='';current='';update()}
$('prev').onclick=()=>{page--;draw()}
$('next').onclick=()=>{page++;draw()}
$('center').onchange=()=>{current=$('center').value;update()}
for(const key of ['kind','grade','date'])$(key).onchange=update
let timer
$('search').oninput=()=>{clearTimeout(timer);timer=setTimeout(update,125)}
window.addEventListener('resize',()=>{clearTimeout(timer);timer=setTimeout(update,140)})
const issues=[...data.gaps,...data.warnings,...data.held.map(h=>[h.reason,h.source.file,h.source.at])]
if(data.conflict_scan_incomplete)issues.unshift(['conflict-scan-incomplete'])
$('audit').textContent=t('Coverage gaps and held evidence','نواقص الفحص والأدلة المعلّقة')+' · '+issues.length
for(const parts of issues.slice(0,300))add($('issues'),'div',parts.join(' · '),'issue').dir='auto'
if(issues.length>300)add($('issues'),'small',t('First 300 shown','تظهر أول ٣٠٠ نتيجة'))
update()
"""


def render(snapshot, arabic=False):
    """Return an HTML string without embedding document text or unneeded claims."""
    docs = snapshot["documents"]
    data = {key: snapshot[key] for key in ("revision", "facts", "conflicts", "aliases",
                                         "schema", "held", "gaps", "conflict_scan_incomplete")}
    data["files"] = len(docs)
    data["warnings"] = [[msg, name] for name, doc in docs.items() for msg in doc["warnings"]]
    payload = json.dumps(data, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    payload = payload.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    key = base64.b64encode(hashlib.sha256(_JS.encode()).digest()).decode("ascii")
    return (_HTML.replace("LANGUAGE", "ar" if arabic else "en")
            .replace("DIRECTION", "rtl" if arabic else "ltr")
            .replace("TITLE", "خريطة المعرفة" if arabic else "Knowledge explorer")
            .replace("HASH", key).replace("CODE", _JS).replace("DATA", payload))
