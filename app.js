function loadLS(k,d){try{const v=localStorage.getItem(k);return v?JSON.parse(v):d;}catch(e){return d;}}
const CRIT_KEYS = /^gc_(bank|history|settings|notes|tombs)$/;
let _saveWarnAt = 0;
function saveFailed(e){
  const now = Date.now(); if(now - _saveWarnAt < 30000) return; _saveWarnAt = now;
  try{ logIssue('storage-save-failed', errBrief(e), String(e&&e.name)); }catch(x){}   // one warning per 30 s, not one per write
  const txt = String((e&&e.message)||''), code = String((e&&e.code)||'');
  const quota = !!e && (e.name==='QuotaExceededError' || /quota|resource-exhausted/i.test(txt+' '+code));
  const cloud = !!e && (e.name==='FirebaseError' || /^(resource-exhausted|unavailable|permission-denied|invalid-argument|unauthenticated|deadline-exceeded|failed-precondition|aborted)$/.test(code));
  let why=''; try{ why=' ('+String((e&&e.name)||'Error')+(code?' '+code:'')+(txt?': '+txt.slice(0,100):'')+')'; }catch(x){}
  let msg;
  if(cloud && quota) msg='Your online account has hit its usage limit, so your last change may not be saved yet. This is not your device or Google Drive storage. Make a backup file now.';
  else if(cloud) msg='Could not save your last change to your online account. Check your internet, make a backup file now, then reload the app.';
  else if(quota) msg='Device storage is full, so your last change may not be saved. Free up space, then make a backup.';
  else msg='Could not save your last change on this device. Make a backup file now, then reload the app.';
  const go=extra=>showToast(msg+why+(extra||''), 'error');
  if(quota && navigator.storage && navigator.storage.estimate){     // say how much of the browser's storage this app really uses, so "full" can be checked
    Promise.race([navigator.storage.estimate(), new Promise(r=>setTimeout(()=>r(null),1500))]).then(est=>{
      const mb=n=>Math.round(n/1048576).toLocaleString('en-IN');
      go(est && est.quota ? ' [App storage used: '+mb(est.usage||0)+' MB of '+mb(est.quota)+' MB]' : '');
    }).catch(()=>go());
  } else go();
}
function saveLS(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){ if(CRIT_KEYS.test(k)) saveFailed(e); }}
var _uidLast=0;   // ids always grow, even inside one save: every question in a batch used to get the same millisecond, so topics saved together lost their book order (they fell back to A-Z)
function uid(){ let t=Date.now(); if(t<=_uidLast) t=_uidLast+1; _uidLast=t; return 'q'+t+Math.random().toString(36).slice(2,7);}
function accColor(a){ return a>=80?'var(--green)':(a>=60?'var(--orange)':'var(--red)'); }
function esc(s){ return String(s).replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

/* ---------- IndexedDB: much larger local quota than localStorage, used when not signed into a Claude account ---------- */
const IDB_NAME='gc_local_db', IDB_STORE='kv', IDB_Q='q', IDB_CQ='cq', IDB_CH='ch', IDB_OB='ob', IDB_LX='lx', IDB_LC='lc', IDB_TX='tx';   // lx/lc: one small record per question (device bank / online-bank copy), cq/ch: device copy of the online bank, ob: changes not yet saved online
let _idb=null;
function idbOpen(){
  if(_idb) return _idb;
  return _idb = new Promise((resolve,reject)=>{
    if(!('indexedDB' in window)){ reject(new Error('no-idb')); return; }
    const req = indexedDB.open(IDB_NAME,6);
    req.onupgradeneeded = e=>{ const d=e.target.result;
      if(!d.objectStoreNames.contains(IDB_STORE)) d.createObjectStore(IDB_STORE);
      if(!d.objectStoreNames.contains(IDB_Q)) d.createObjectStore(IDB_Q,{keyPath:'id'});
      if(!d.objectStoreNames.contains(IDB_CQ)){ const s=d.createObjectStore(IDB_CQ,{keyPath:'id'}); s.createIndex('bid','_batchId'); }
      if(!d.objectStoreNames.contains(IDB_CH)) d.createObjectStore(IDB_CH);
      if(!d.objectStoreNames.contains(IDB_OB)) d.createObjectStore(IDB_OB);
      if(!d.objectStoreNames.contains(IDB_LX)) d.createObjectStore(IDB_LX,{keyPath:'id'});
      if(!d.objectStoreNames.contains(IDB_LC)) d.createObjectStore(IDB_LC,{keyPath:'id'});
      if(!d.objectStoreNames.contains(IDB_TX)) d.createObjectStore(IDB_TX,{keyPath:'id'});   // text of the questions this device has used (online accounts)
      try{ const lcS=e.target.transaction.objectStore(IDB_LC); if(!lcS.indexNames.contains('bid')) lcS.createIndex('bid','_batchId'); }catch(x){} };
    req.onsuccess = ()=>{ const d=req.result; d.onclose=()=>{ _idb=null; }; d.onversionchange=()=>{ try{ d.close(); }catch(e){} _idb=null; }; resolve(d); };   // Safari can drop the connection in the background: open a fresh one next time
    req.onerror = ()=>{ _idb=null; reject(req.error); };
  });
}
/* Working memory: every question is its own record, so saving/flagging one question writes one small record (not the whole bank). */
/* iPad/iPhone home-screen apps lose their storage connection when the app goes to the background. Open a fresh one every time the app comes back. */
function idbFresh(){ const o=_idb; _idb=null; if(o) o.then(d=>{ try{ d.close(); }catch(e){} }).catch(()=>{}); }
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) idbFresh(); });
window.addEventListener('pageshow',e=>{ if(e.persisted) idbFresh(); });
async function idbQ(puts, delIds, _retried){
  /* What is written is decided NOW (before the database is opened), from the questions as they are at this moment. */
  let jobs;
  if(_retried && _retried.jobs) jobs=_retried.jobs;
  else jobs=(puts||[]).map(q=>{
    if(LEAN.has(q)) return {lean:stripInternal(q), light:lightOf(q), id:q.id};   // not (fully) loaded: its small fields are merged into the saved full record
    qDerive(q); return {full:stripInternal(q), light:lightOf(q)};
  });
  try{
    const db = await idbOpen();
    return await new Promise((resolve,reject)=>{
      const tx = db.transaction([IDB_Q,IDB_LX],'readwrite'), s = tx.objectStore(IDB_Q), lx = tx.objectStore(IDB_LX);
      jobs.forEach(j=>{
        if(j.full){ s.put(j.full); lx.put(j.light); return; }
        const r=s.get(j.id);
        r.onsuccess=()=>{ const f=r.result; if(f && typeof f.text==='string'){ s.put(mergeIntoFull(f,j.lean)); lx.put(j.light); } else { try{ logIssue('lean-save-skipped', 'no saved copy of '+j.id, 'ls'); }catch(e){} } };
      });
      (delIds||[]).forEach(id=>{ s.delete(id); lx.delete(id); });
      tx.oncomplete = ()=>resolve(true); tx.onerror = ()=>reject(tx.error); tx.onabort = ()=>reject(tx.error || new Error('Save was cancelled by the browser'));
    });
  }catch(e){
    if(!(_retried&&_retried.again) && /InvalidState|Unknown|closing|closed|lost|Transaction/i.test(String((e&&e.name)||'')+' '+String((e&&e.message)||''))){ _idb=null; return idbQ(puts, delIds, {again:true, jobs}); }   // the browser dropped the connection: reconnect once and try again
    throw e;
  }
}
const _tick = () => new Promise(r=>setTimeout(r,0));
/* Reads a store whose records are keyed by "id" a slice at a time, so 50,000 questions never arrive as one frozen block: the page stays responsive between slices. */
async function idbAllChunked(store, slice, onSlice, mapFn){
  const out = []; let last = null;
  for(;;){
    const db = await idbOpen();   // asked again for each slice: a phone may have dropped the connection in between
    const part = await new Promise((resolve,reject)=>{
      const r = db.transaction(store,'readonly').objectStore(store).getAll(last===null ? null : IDBKeyRange.lowerBound(last,true), slice);
      r.onsuccess = ()=>resolve(r.result); r.onerror = ()=>reject(r.error);
    });
    if(!part.length) break;
    for(let i=0;i<part.length;i++) out.push(mapFn ? mapFn(part[i]) : part[i]);
    last = part[part.length-1].id;
    if(onSlice){ try{ onSlice(out.length); }catch(e){} }
    if(part.length<slice) break;
    await _tick();
  }
  return out;
}
async function idbAllQ(){ return idbAllChunked(IDB_Q, 4000); }
/* ===== Lean bank =====
   The whole bank stays in this device's database (IndexedDB). Memory holds ONE SMALL RECORD per question ("light": subject, topic, answer key, flags,
   counts, review dates, exam tags and a few fingerprints) and the full question (text, options, explanation) is read from the database only when a
   screen or an operation really needs it: the questions of a test, the page of a list that is on screen, a question being edited.
   Rules that keep this safe:
   1. A light record can never overwrite a full one: every save of a light record is merged into the stored full record (idbQ / the device copy).
   2. Anything that reads the text of questions first loads them with  await qHydrate(list).  A light record that is read by mistake answers with an
      empty text, loads itself in the background and the screen is redrawn (and, in the test build, the slip is recorded).
   3. If the device database cannot be used, or  localStorage gc_lean_off=1,  the app keeps the whole bank in memory exactly as before. */
const LEAN_OK = (()=>{ try{ return localStorage.getItem('gc_lean_off')!=='1'; }catch(e){ return true; } })();
const LX_V = 4;                                  // bump when the fingerprints in the light records change: every light store is rebuilt once
const HEAVY = ['text','options','explanation'];
const LEAN = new WeakSet();                      // questions whose full content is NOT in memory
const LEAN_STATS = {miss:0, hydrated:0, evicted:0, reads:0};
const HYD_FAIL = new WeakSet();                  // questions whose full content could not be read (never retried in a loop)
let LEAN_ACTIVE = false;                         // true once the bank was loaded as light records
const _missQ = new Set(); let _missT = null;
const LeanProto = {};
HEAVY.forEach(k=>{
  Object.defineProperty(LeanProto, k, {configurable:true, enumerable:false,
    get(){ if(LEAN.has(this)) leanMissed(this,k); return k==='text' ? '' : (k==='options' ? [] : undefined); },
    set(v){ Object.defineProperty(this, k, {value:v, writable:true, enumerable:true, configurable:true}); } });
});
function leanMissed(q,k){
  LEAN_STATS.miss++;
  if(HYD_FAIL.has(q)) return;
  if(window.__leanStrict){ (window.__leanMisses=window.__leanMisses||[]).push(k+' '+q.id+' @ '+String(new Error().stack).split('\n').slice(3,7).map(s=>s.trim().replace(/^at /,'')).join(' < ')); }
  _missQ.add(q);
  if(!_missT) _missT=setTimeout(async()=>{ _missT=null; const l=[..._missQ]; _missQ.clear(); try{ await qHydrate(l); leanRefresh(); }catch(e){} },0);
}
function leanRefresh(){
  try{
    const tab=document.body.dataset.tab;
    if(typeof session!=='undefined' && session && !session.done && document.body.classList.contains('t-run')) renderRunning();
    else if(tab==='bank') renderBank(); else if(tab==='test') renderTestIdle(); else if(tab==='home') renderHome(); else if(tab==='history') renderHistory();
  }catch(e){}
}
const _intern = new Map();
function I(s){ if(typeof s!=='string' || s.length>90) return s; let v=_intern.get(s); if(v===undefined){ _intern.set(s,s); v=s; } return v; }
function recToLean(rec){
  const q=Object.create(LeanProto);
  for(const k in rec){ const v=rec[k]; q[k]=(k==='subject'||k==='topic'||k==='sourceTag'||k==='correctKey') ? I(v) : v; }
  LEAN.add(q); return q;
}
function lightOf(q){ const o={}; for(const k of Object.keys(q)){ if(k==='text'||k==='options'||k==='explanation') continue; o[k]=q[k]; } return o; }
/* 52-bit fingerprint of a string (collisions are practically impossible, and the places that act on a match check the real text first) */
function h52(s){ let a=2166136261, b=5381; for(let i=0;i<s.length;i++){ const c=s.charCodeAt(i); a^=c; a=Math.imul(a,16777619); b=Math.imul(b,33)^c; } return (a>>>0)*2097152 + ((b>>>0)&2097151); }
function sigKey(q){ const s=importSig(q); return s ? h52(s) : 0; }
/* Fingerprints worked out from the full question and kept in its light record, so repeats and "can the options be hidden" can be judged without loading the text. */
const lcd=q=>h52(JSON.stringify([q.correctKey,q.subject,q.topic,q.sourceTag||null,q.num||'']));
function hasExpl(q){ return (LEAN.has(q) && q._he!==undefined && !Object.prototype.hasOwnProperty.call(q,'explanation')) ? q._he===1 : !!q.explanation; }
function qDerive(q){
  q._g0 = sigKey(q);                                   // same text, options and answer (duplicate cleaner, imports)
  q._g1 = h52(qSig(q)+'~'+qAnsSig(q));                 // same question after tidying (tests skip repeats)
  const s2=qSig2(q); q._g2 = s2 ? h52(s2) : 0;         // same text and answer even if a wrong option was reworded
  q._cm = canMaskFull(q) ? 1 : 0;                      // options can be hidden
  q._lcd = lcd(q);                                     // the small content fields as they were when the content stamp was last worked out
  q._he = q.explanation ? 1 : 0;                       // has an explanation
  q._cc = csig(q);                                     // content signature of the full question (online accounts: has the content changed since it was loaded?)
  q._qb = qBytesFull(q);                               // size of the saved question (fills the batches)
  q._sg = sgPack(q);                                   // word signature: reworded repeats can be found without loading the text
  q._kw = kwPack(q);                                   // the words of the question and its options: focus keywords can be matched without loading the text
  return q;
}
let _kSeq=0;   // a light record without its fingerprints can never be judged "the same" as another one
function qKey0(q){ let v=q._g0; if(v===undefined){ if(LEAN.has(q)) return 0; v=sigKey(q); q._g0=v; } return v; }
function qKey1(q){ let v=q._g1; if(v===undefined){ if(LEAN.has(q)) return -(++_kSeq); v=h52(qSig(q)+'~'+qAnsSig(q)); q._g1=v; } return v; }
function qKey2(q){ let v=q._g2; if(v===undefined){ if(LEAN.has(q)) return 0; const s2=qSig2(q); v=s2 ? h52(s2) : 0; q._g2=v; } return v; }
function lightRec(q){ if(!LEAN.has(q)) qDerive(q); return lightOf(q); }
const hasOwn=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const DERIVED=['_g0','_g1','_g2','_cm','_lcd','_he','_cc','_qb','_sg','_kw'];
function noDerived(q){ const o={}; for(const k of Object.keys(q)){ if(DERIVED.indexOf(k)<0) o[k]=q[k]; } return o; }
/* The record kept in the device copy of an online bank: the full question (a question that is not loaded takes its text from the stored record) */
function cqRecord(q, stored){
  if(LEAN.has(q) && !hasOwn(q,'text')){
    if(!stored || typeof stored.text!=='string') return null;
    const o=noDerived(lightOf(q)); HEAVY.forEach(k=>{ if(stored[k]!==undefined) o[k]=stored[k]; }); return o;
  }
  return noDerived(q);
}
/* Online accounts: has this question's content changed since it was loaded? A question that is not loaded answers from its saved signature. */
function csigC(q){
  if(LEAN.has(q) && !hasOwn(q,'text') && q._cc!==undefined) return q._lcd===lcd(q) ? q._cc : '!'+lcd(q);
  return csig(q);
}
/* The whole bank as plain records (for a safety copy): read a slice at a time */
async function bankFullItems(){
  const out=[]; await qEach(bank.slice(), 1000, part=>{ part.forEach(q=>{ if(LEAN.has(q)) throw new Error('could not read question '+q.id+' from this device'); out.push(stripInternal(q)); }); });
  return out;
}
/* A saved full record + a changed light record = the full record with the new light fields (heavy fields that the light record carries itself win) */
function mergeIntoFull(full, q){ const out={}; HEAVY.forEach(k=>{ if(full[k]!==undefined) out[k]=full[k]; }); return Object.assign(out, stripInternal(q)); }

/* ---- reading a slice of a store, counting, reading many by id ---- */
async function idbIds(store){ const db=await idbOpen(); return new Promise((res,rej)=>{ const r=db.transaction(store,'readonly').objectStore(store).getAllKeys(); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
async function idbCount(store){ const db=await idbOpen(); return new Promise((res,rej)=>{ const r=db.transaction(store,'readonly').objectStore(store).count(); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
async function idbGetMany(store, ids, _retried){
  try{
    const db=await idbOpen();
    return await new Promise((res,rej)=>{
      const tx=db.transaction(store,'readonly'), s=tx.objectStore(store), out=new Array(ids.length); let left=ids.length;
      if(!left){ res(out); return; }
      tx.onabort=()=>rej(tx.error||new Error('read cancelled'));
      ids.forEach((id,i)=>{ const r=s.get(id); r.onsuccess=()=>{ out[i]=r.result; if(--left===0) res(out); }; r.onerror=()=>rej(r.error); });
    });
  }catch(e){
    if(!_retried && /InvalidState|Unknown|closing|closed|lost|Transaction/i.test(String((e&&e.name)||'')+' '+String((e&&e.message)||''))){ _idb=null; return idbGetMany(store, ids, true); }
    throw e;
  }
}
/* ---- loading the full content of the questions a screen needs ---- */
const _hyd = new Map();                              // id -> question: questions whose full content is in memory (oldest first)
const NOEVICT = new WeakSet();                       // changed in memory and not yet saved in the database: never dropped from memory
const _pinIds = new Map();                           // screens that keep questions on show: name -> Set(ids)
function qPin(name, ids){ if(ids && ids.size) _pinIds.set(name,ids); else _pinIds.delete(name); }
let HYD_CAP = (navigator.deviceMemory && navigator.deviceMemory<=2) ? 1500 : 4000;
function fullStoreName(){ return dbNS ? IDB_CQ : IDB_Q; }
/* ===== Question text on this device (online accounts) =====
   The text of a question (text, options, explanation) is kept in its own store the first time it is read from the online database. The next test, revision or list that needs it
   reads it from the phone: no download, no Firestore reads. A saved text is used only if its content stamp equals the one in the question's small record; otherwise the question is read online
   again and the saved text is replaced. Switch off in Storage ("online database only"): the store is emptied and nothing is written or read. */
let _cqChain=Promise.resolve(), _cqBad=false, _cqEstAt=0;
function textCacheOn(){ try{ return LEAN_OK && localStorage.getItem('gc_textcache')!=='0'; }catch(e){ return false; } }
function cqRec(q, cc){ return {id:q.id, _batchId:q._batchId, text:q.text, options:q.options, explanation:q.explanation, cc:cc}; }
function cqWrite(recs){
  if(!recs || !recs.length || !dbNS || !textCacheOn() || _cqBad) return _cqChain;
  return _cqChain=_cqChain.then(async()=>{
    try{
      if(Date.now()-_cqEstAt>30000){ _cqEstAt=Date.now(); if(!(navigator.storage && navigator.storage.estimate)){ _cqBad=true; return; } const e=await navigator.storage.estimate(); if((e.quota||0)-(e.usage||0) < 300*1048576){ _cqBad=true; return; } }   // a browser that cannot report free space (older iPadOS) gets no text copy   // under about 300 MB free: no text copy, the app loads from the online database as before
      for(let i=0;i<recs.length;i+=300){ const part=recs.slice(i,i+300); await idbRun([IDB_TX],st=>{ part.forEach(r=>st[IDB_TX].put(r)); }); if(recs.length>600) await _tick(); }
    }catch(e){ _cqBad=true; }   // any write problem: stop writing for this session, the online database still serves everything
  });
}
async function setTextCache(on){
  try{ localStorage.setItem('gc_textcache', on?'1':'0'); }catch(e){}
  _cqBad=false;
  if(!on){ try{ await idbRun([IDB_TX],st=>{ st[IDB_TX].clear(); }); }catch(e){} }
  try{ showToast(on?'Question text will be kept on this device':'Questions now load from the online database only','info'); }catch(e){}
  try{ renderStorageSheet(); }catch(e){}
}
async function tcFill(){
  const el=document.getElementById('tcStat'); if(!el) return;
  try{ const n=await idbCount(IDB_TX); let mb=''; try{ const e=await navigator.storage.estimate(); mb=' \u00b7 this app uses about '+Math.round((e.usage||0)/1048576)+' MB on this device'; }catch(x){} el.textContent=n+' question'+(n===1?'':'s')+' saved on this device'+mb; }catch(e){ el.textContent=''; }
}
function applyHeavy(q, r){
  HEAVY.forEach(k=>{ if(!Object.prototype.hasOwnProperty.call(q,k) && r[k]!==undefined) Object.defineProperty(q,k,{value:r[k], writable:true, enumerable:true, configurable:true}); });
  LEAN.delete(q); _hyd.delete(q.id); _hyd.set(q.id,q); LEAN_STATS.hydrated++;
}
async function qHydrate(list, fg){
  if(!LEAN_OK || !list || !list.length) return;
  const need=[]; for(let i=0;i<list.length;i++){ const q=list[i]; if(q && LEAN.has(q)) need.push(q); }
  if(!need.length){ list.forEach(q=>{ if(q && _hyd.has(q.id)){ _hyd.delete(q.id); _hyd.set(q.id,q); } }); return; }
  let miss=[];
  for(let i=0;i<need.length;i+=300){
    const part=need.slice(i,i+300); LEAN_STATS.reads+=part.length;
    let recs;
    try{
      if(!dbNS) recs = await idbGetMany(fullStoreName(), part.map(q=>q.id));
      else if(textCacheOn() && !_cqBad){   // a saved text counts only if it is the same content version as the question's small record
        recs = await idbGetMany(IDB_TX, part.map(q=>q.id));
        recs = recs.map((r,j)=> (r && typeof r.text==='string' && r.cc!==undefined && part[j]._cc!==undefined && r.cc===part[j]._cc) ? r : undefined);
        LEAN_STATS.cacheHit=(LEAN_STATS.cacheHit||0)+recs.filter(Boolean).length;
      } else recs=[];
    }catch(e){ recs=[]; }
    part.forEach((q,j)=>{ const r=recs[j]; if(r && typeof r.text==='string' && LEAN.has(q)) applyHeavy(q,r); else if(LEAN.has(q)) miss.push(q); });
    if(need.length>600) await _tick();
  }
  if(miss.length && typeof hydrateFromCloud==='function'){ const bar=cloudBar(miss.length, !!fg); try{ await hydrateFromCloud(miss, bar.set); }catch(e){} finally{ bar.close(); } }
  miss.forEach(q=>{ if(LEAN.has(q)) HYD_FAIL.add(q); });
  qEvictExtra(new Set(list.map(q=>q&&q.id)));
}
function qEvictExtra(protect){
  if(_hyd.size<=HYD_CAP) return;
  const pin=new Set(protect||[]);
  try{ if(typeof session!=='undefined' && session) session.questions.forEach(x=>pin.add(x.id)); }catch(e){}
  try{ if(typeof editDraft!=='undefined' && editDraft) pin.add(editDraft.id); }catch(e){}
  _pinIds.forEach(s=>s.forEach(id=>pin.add(id)));
  for(const [id,q] of _hyd){
    if(_hyd.size<=HYD_CAP) break;
    if(pin.has(id) || NOEVICT.has(q)) continue;
    qEvict(q);
  }
}
function qEvict(q){
  if(Object.getPrototypeOf(q)!==LeanProto) Object.setPrototypeOf(q, LeanProto);
  HEAVY.forEach(k=>{ delete q[k]; });
  LEAN.add(q); _hyd.delete(q.id); LEAN_STATS.evicted++;
}
/* A question that was saved in the database may leave memory (its full content is read back when needed) */
function qSaved(q){ if(!LEAN_OK) return; NOEVICT.delete(q); if(!LEAN.has(q)){ _hyd.delete(q.id); _hyd.set(q.id,q); } }
/* Draw a list: if some of its questions are not loaded yet, load them and call `again` (the renderer) when they are. Returns true when the caller must stop now. */
function leanGuard(list, again){
  if(!LEAN_ACTIVE) return false;
  let need=false; for(let i=0;i<list.length;i++){ const q=list[i]; if(q && LEAN.has(q) && !HYD_FAIL.has(q)){ need=true; break; } }
  if(!need) return false;
  qHydrate(list).then(()=>{ try{ again(); }catch(e){} }, ()=>{ try{ list.forEach(q=>{ if(q && LEAN.has(q)) HYD_FAIL.add(q); }); again(); }catch(e){} });
  return true;
}
function qLeanify(list){ if(!LEAN_OK) return; const pin=new Set(); try{ if(session) session.questions.forEach(x=>pin.add(x.id)); }catch(e){} list.forEach(q=>{ if(q && !LEAN.has(q) && !NOEVICT.has(q) && !pin.has(q.id)) qEvict(q); }); }
/* Question text for a whole list, loaded a slice at a time (for exports, backups): calls fn(slice) with every slice loaded, then lets the slice go */
async function qEach(list, size, fn){
  for(let i=0;i<list.length;i+=size){
    const part=list.slice(i,i+size), was=part.filter(q=>q && LEAN.has(q));
    await qHydrate(part); await fn(part);
    if(LEAN_OK) qLeanify(was);
    await _tick();
  }
}
/* Light records of a whole store, one slice at a time. Used when the light store is missing or out of step (first start after this update): the full
   records are read once, slice by slice, so the full bank is never in memory at the same time. */
async function rebuildLight(full, light, onProg){
  await idbRun([light], st=>{ st[light].clear(); });
  const out=[]; let last=null, n=0; const voc=new Set();
  const grab=t=>{ const m=String(t||'').toLowerCase().match(/[a-z]{3,}/g); if(m) m.forEach(w=>voc.add(w)); };
  for(;;){
    const db=await idbOpen();
    const part=await new Promise((res,rej)=>{ const r=db.transaction(full,'readonly').objectStore(full).getAll(last===null?null:IDBKeyRange.lowerBound(last,true), 600); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
    if(!part.length) break;
    part.forEach(rec=>{ grab(rec.text); (rec.options||[]).forEach(o=>grab(o&&o.text)); });
    const lights=part.map(rec=>{ if(rec.u===undefined){ rec.u=0; rec.s=0; rec.cs=csig(rec); rec.ss=ssig(rec); } qDerive(rec); return lightOf(rec); });
    await idbRun([light], st=>{ lights.forEach(l=>st[light].put(l)); });
    lights.forEach(l=>out.push(recToLean(l)));
    last=part[part.length-1].id; n+=part.length; if(onProg){ try{ onProg(n); }catch(e){} }
    if(part.length<600) break;
    await _tick();
  }
  try{ await idbSet('gc_vocab',[...voc]); }catch(e){}
  return out;
}
let _leanVocab=null;
async function leanLoadVocab(){ try{ const a=await idbGet('gc_vocab'); _leanVocab=new Set(Array.isArray(a)?a:[]); }catch(e){ _leanVocab=new Set(); } }
function leanVocab(){
  const v=_leanVocab||(_leanVocab=new Set());
  const grab=t=>{ const m=String(t||'').toLowerCase().match(/[a-z]{3,}/g); if(m) m.forEach(w=>v.add(w)); };
  for(const q of _hyd.values()){ if(LEAN.has(q)) continue; grab(q.text); (q.options||[]).forEach(o=>grab(o&&o.text)); }
  return v;
}
/* Progress while questions are downloaded from the online database (shown only if it takes more than a moment) */
function cloudBar(total, fg){
  /* fg = the person is waiting for these questions to go on (starting or resuming a test, opening one question): a centred box.
     Everything else (lists, backups, saving, results screen) downloads quietly: a small pill that never covers or blocks the screen. */
  let el=null, bg=!fg, last=[0,total], dead=false;
  const t=setTimeout(()=>{ if(dead||el) return; make(); }, fg?350:900);
  const make=()=>{
    el=document.createElement('div'); el.id='cloudBar';
    if(bg){
      el.style.cssText='position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:99996;pointer-events:none;background:#1e293b;color:#fff;padding:8px 14px;border-radius:999px;font-size:12.5px;box-shadow:0 2px 10px rgba(0,0,0,.3);white-space:nowrap;';
      el.innerHTML='<span id="cloudBarTxt"></span>';
    } else {
      el.style.cssText='position:fixed;inset:0;z-index:99997;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
      el.innerHTML='<div style="position:relative;background:#1e293b;color:#fff;border-radius:14px;padding:18px 20px;width:min(340px,100%);box-shadow:0 8px 30px rgba(0,0,0,.35);font-size:14px;"><button type="button" id="cloudBarX" aria-label="Close" title="Keep downloading in the background" style="position:absolute;top:8px;right:8px;width:28px;height:28px;min-height:0;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;font-size:14px;line-height:1;">\u2715</button><div style="font-weight:600;margin:0 30px 10px 0;">Downloading your questions\u2026</div><div style="height:8px;border-radius:6px;background:rgba(255,255,255,.2);overflow:hidden;"><div id="cloudBarFill" style="height:100%;width:0;background:#38bdf8;transition:width .2s;"></div></div><div id="cloudBarTxt" style="margin-top:8px;font-size:12px;opacity:.85;"></div></div>';
    }
    document.body.appendChild(el);
    const x=el.querySelector('#cloudBarX'); if(x) x.onclick=()=>{ el.remove(); el=null; bg=true; make(); };   // the cross: carry on in the background
    draw();
  };
  const draw=()=>{ if(!el) return; const [d,n]=last, p=n?Math.min(100,Math.round(d*100/n)):0, f=el.querySelector('#cloudBarFill'), x=el.querySelector('#cloudBarTxt');
    if(f) f.style.width=p+'%';
    if(x) x.textContent = el.style.pointerEvents==='none' ? ('Downloading your questions in the background\u2026 '+p+'%') : (d+' of '+n+' ('+p+'%)'); };
  return { set:(d,n)=>{ last=[d,n||total]; draw(); }, close:()=>{ dead=true; clearTimeout(t); if(el){ el.remove(); el=null; } } };
}
let _busyEl=null, _busyT=null;
function leanBusy(msg){
  clearTimeout(_busyT); _busyT=setTimeout(()=>{ if(!_busyEl){ _busyEl=document.createElement('div'); _busyEl.style.cssText='position:fixed;left:50%;bottom:76px;transform:translateX(-50%);z-index:99998;background:#1e293b;color:#fff;padding:9px 16px;border-radius:999px;font-size:13px;box-shadow:0 2px 10px rgba(0,0,0,.3);'; document.body.appendChild(_busyEl); } _busyEl.textContent=msg; },250);
  return ()=>{ clearTimeout(_busyT); if(_busyEl){ _busyEl.remove(); _busyEl=null; } };
}
function leanProgress(total){
  if(total<3000) return null;
  return n=>{ let el=document.getElementById('leanPrep'); if(!el){ el=document.createElement('div'); el.id='leanPrep'; el.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#1e293b;color:#fff;padding:10px 14px;font-size:13px;text-align:center;'; document.body.appendChild(el); } el.textContent='Preparing your library for faster starts (one time only)… '+n.toLocaleString('en-IN')+' of '+total.toLocaleString('en-IN'); if(n>=total) setTimeout(()=>{ const e=document.getElementById('leanPrep'); if(e) e.remove(); },600); };
}
/* Online accounts: questions that are not on this device's copy are fetched from the online database, one batch (about 30 questions) at a time */
async function hydrateFromCloud(miss, onProg){
  if(!dbNS || typeof firebase==='undefined' || !_psOn()) return;
  const by=new Map(); miss.forEach(q=>{ if(!q._batchId) return; let m=by.get(q._batchId); if(!m){ m=new Map(); by.set(q._batchId,m); } m.set(q.id,q); });
  const got=[], _cqNew=[];
  let _bd=0, _qd=0; await runPool([...by.keys()], 6, async bid=>{
    try{ const d=await dbNS.collection('qbatches').doc(bid).get(); if(!d.exists) return; const m=by.get(bid);
      ((d.data()||{}).items||[]).forEach(it=>{ const q=m.get(it.id); if(q && LEAN.has(q) && typeof it.text==='string'){ const cc0=q._cc; applyHeavy(q,it); got.push(q); if(cc0!==undefined && csig(q)===cc0) _cqNew.push(cqRec(q,cc0)); } }); }catch(e){} finally{ _bd++; _qd+=(by.get(bid)||new Map()).size; if(onProg){ try{ onProg(_qd, miss.length); }catch(x){} } }
  });
  cqWrite(_cqNew);
}
/* After the device copy of an online bank is complete, the full questions leave memory: only the small records stay. */
async function leanifyBank(){
  if(!LEAN_OK) return;
  const pin=new Set(); try{ if(session) session.questions.forEach(x=>pin.add(x.id)); }catch(e){}
  const voc=new Set(), grab=t=>{ const m=String(t||'').toLowerCase().match(/[a-z]{3,}/g); if(m) m.forEach(w=>voc.add(w)); };
  for(let i=0;i<bank.length;i++){
    const q=bank[i];
    if(!LEAN.has(q) && !NOEVICT.has(q) && !pin.has(q.id) && !(q._batchId && pendB(q._batchId)) && !pendP(q.id)){
      grab(q.text); (q.options||[]).forEach(o=>grab(o&&o.text));
      if(q._lcd===undefined) qDerive(q);
      qEvict(q);
    }
    if(i%2000===1999) await _tick();
  }
  LEAN_ACTIVE=true;
  try{ const v=_leanVocab||(_leanVocab=new Set()); voc.forEach(w=>v.add(w)); await idbSet('gc_vocab',[...v]); }catch(e){}
}
/* The light records of the bank on this device */
async function loadBankLocal(){
  if(!LEAN_OK) return await idbAllQ();
  try{
    const [nq,nl,v]=await Promise.all([idbCount(IDB_Q), idbCount(IDB_LX), idbGet('gc_lx_v')]);
    if(v===LX_V && nl===nq){ const o=await idbAllChunked(IDB_LX, 4000, null, recToLean); LEAN_ACTIVE=true; await leanLoadVocab(); return o; }
    const out=await rebuildLight(IDB_Q, IDB_LX, leanProgress(nq));
    await idbSet('gc_lx_v', LX_V);
    LEAN_ACTIVE=true; await leanLoadVocab();
    return out;
  }catch(e){
    try{ logIssue('lean-load-failed', errBrief(e), String(e&&e.name)+String(e&&e.message).slice(0,40)); }catch(x){}
    return await idbAllQ();   // anything unexpected: the whole bank in memory, as before
  }
}

async function idbGetAllValues(store){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{ const r = db.transaction(store,'readonly').objectStore(store).getAll(); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
}
/* One IndexedDB transaction over several stores. fn(stores) queues the requests; the promise settles when the whole transaction has been committed (or fails as a whole). */
async function idbRun(names, fn, _retried){
  try{
    const db = await idbOpen();
    return await new Promise((resolve,reject)=>{
      const tx = db.transaction(names,'readwrite'); let out;
      tx.oncomplete = ()=>resolve(out); tx.onerror = ()=>reject(tx.error); tx.onabort = ()=>reject(tx.error || new Error('Save was cancelled by the browser'));
      const st = {}; names.forEach(n=>{ st[n] = tx.objectStore(n); });
      try{ out = fn(st, tx); }catch(e){ try{ tx.abort(); }catch(x){} reject(e); }
    });
  }catch(e){
    if(!_retried && /InvalidState|Unknown|closing|closed|lost|Transaction/i.test(String((e&&e.name)||'')+' '+String((e&&e.message)||''))){ _idb=null; return idbRun(names, fn, true); }
    throw e;
  }
}
async function idbGet(key){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(IDB_STORE,'readonly');
    const r = tx.objectStore(IDB_STORE).get(key);
    r.onsuccess = ()=>resolve(r.result);
    r.onerror = ()=>reject(r.error);
  });
}
async function idbSet(key,val){
  const db = await idbOpen();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(IDB_STORE,'readwrite');
    tx.objectStore(IDB_STORE).put(val,key);
    tx.oncomplete = ()=>resolve(true);
    tx.onerror = ()=>reject(tx.error);
  });
}
/* Cross-tab toast: unlike the exportStatus line (only visible on the Questions tab), this floats
   over whichever screen you're on, so a backup that fires after a test still gets seen. */
function showToast(msg, type){
  const root = document.getElementById('toastRoot');
  if(!root || !msg) return;
  const el = document.createElement('div');
  el.className = 'toast toast-'+(type||'info');
  const tx=document.createElement('span'); tx.className='tx'; tx.textContent=msg;
  const x=document.createElement('button'); x.className='tc'; x.type='button'; x.textContent='✕'; x.setAttribute('aria-label','Close message');
  x.onclick=e=>{ e.stopPropagation(); el.remove(); };
  el.append(tx,x);
  el.onclick = ()=>el.remove();
  root.appendChild(el);
  setTimeout(()=>{ el.classList.add('toast-out'); setTimeout(()=>el.remove(), 300); }, type==='error'?5500:(type==='warn'?4800:3200));
}

/* Briefly glows a required field red and clears itself the moment the person types */
function flagFieldError(el){
  if(!el) return;
  el.classList.remove('field-error');
  void el.offsetWidth;
  el.classList.add('field-error');
  el.addEventListener('input', function clear(){ el.classList.remove('field-error'); }, {once:true});
}

/* Server button: choose where the single backup file lives (this device folder or Google Drive) */
function escH(x){ return String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function openStorage(){ renderStorageSheet(); document.getElementById('storageOverlay').classList.add('open'); }
function closeStorage(){ document.getElementById('storageOverlay').classList.remove('open'); }
function refreshStorageSheet(){ const o = document.getElementById('storageOverlay'); if(o && o.classList.contains('open')) renderStorageSheet(); }
function fmtStamp(ms){ const d=new Date(ms); return d.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'})+', '+d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}); }
function renderStorageSheet(){
  const box = document.getElementById('storageBody'); if(!box) return;
  const lb = Date.parse(settings.lastBackupAt||'') || 0;
  let h = '';
  if(inClaudeViewer()){
    h += '<div class="st-status">Folder backups work in your normal browser (Chrome, Edge, Safari).</div>';
    box.innerHTML = h; return;
  }
  // Account: sign in / sign out is always here, first thing in the sheet (build index-59)
  if(acctMode()==='in') h += '<div class="st-acct"><div class="st-ae">\u2601\uFE0F <b>'+escH(syncEmail())+'</b></div><div class="row pair" style="margin:0;"><button class="secondary" onclick="refreshFromCloud(true)">Refresh</button><button class="secondary" onclick="googleSyncSignOut()">Sign out</button></div></div>';
  else h += '<div class="st-acct"><div class="st-ae">Not signed in</div><button class="primary" onclick="acctSignInTap()">Sign in with Google</button></div>';
  h += '<label class="st-sw"><input type="checkbox" id="autoBackupChk" class="sw"'+(autoBackupOn?' checked':'')+' onchange="toggleAutoBackup(this.checked)">Auto backup</label>';
  // Where: a folder on this device (Google Drive backup is switched off in the code)
  if(canPickFolder()){
    const nm = backupDirHandle ? '<b>'+escH(backupDirHandle.name||'folder')+'</b>'+(folderPerm==='granted' ? '' : ' \u2014 <a href="#" onclick="allowFolder();return false;">allow</a>') : 'No folder';
    h += '<div class="row" style="align-items:center;justify-content:space-between;margin:6px 0;"><span class="s">'+nm+'</span><button class="secondary" onclick="chooseBackupFolder()">'+(backupDirHandle?'Change':'Choose folder')+'</button></div>';
  }
  if(storageMode==='cloud'){
    const tcOn=textCacheOn();
    h += '<label class="st-sw" style="margin-top:6px;"><input type="checkbox" class="sw"'+(tcOn?' checked':'')+' onchange="setTextCache(this.checked)">Keep questions on this device</label><div class="st-status" id="tcStat" style="margin:0 0 6px;"></div>';
  }
  h += '<div class="st-status">Last backup: <b>'+(lb ? fmtStamp(lb) : 'none yet')+'</b></div>';
  if(bkLastError) h += '<div class="st-status err">'+escH(bkLastError)+'</div>';
  h += '<div class="row pair" style="justify-content:flex-start;margin-top:8px;"><button class="secondary" onclick="performBackup(\'manual\')">Back up now</button><button class="secondary" onclick="restoreFromBackup()">Restore</button></div><div class="muted" style="font-size:12px;margin:6px 0 0;"><a href="#" onclick="document.getElementById(\'importFileInput\').click();return false;">Restore from a file</a></div>';
  if(storageMode==='cloud') h += '<label class="st-sw" style="margin-top:10px;"><input type="checkbox" class="sw"'+(loadLS('tm_pool_auto',true)?' checked':'')+' onchange="setPoolAuto(this.checked)">Share how a book is laid out</label>'+(poolAdmin()?'<div class="row" style="justify-content:flex-start;"><button class="secondary" onclick="openPoolAdmin()">Shared pool (admin)</button></div>':'');
  h += '<div class="st-status" id="stCheck" style="margin-top:10px;"></div>';
  box.innerHTML = h;
  try{ tcFill(); }catch(e){}
  try{ fillStorageCheck(); }catch(e){}
}

let useIdb = false;
async function saveLocal(key,val){
  if(useIdb){ try{ await idbSet(key,val); return; }catch(e){} }
  saveLS(key,val);
}

let bank = [];
let history = [];
let parsedBatch = [];
let session = null;
let timerInt = null;
let dbNS = null;
let historyView = {level:'subjects', subject:null};
let expandedFlagKey = null;
let expandedLogKey = null;
let expandedBankSubject = null;
let bankOpenTopic = null, bankOpenMenu = null;   // the topic whose buttons are open, and the subject whose 3-dots menu is open
let pendingDelete = null;
let settings = {target:500, examDate:null};
let testMode = 'practice';
let testMixFlagged = false;   // true = add every flagged question (any subject) to the test pool
let testFilterSel = null; // null = all subjects & topics; else {subject: 'all'|Set(topics)}
let testUnatt = false, testConfPref = true, testTL = {on:false, min:0}, testRd = {on:false, n:3, m:[55,35,30]};   // testRd: Exam mode, solve in 3 rounds, minutes per round
/* placeholder-rd */   // More options (this screen only): only never-attempted questions / confidence marking for this test / time limit in minutes
let kwList = [];          // focus keywords for the next test, e.g. ["Article 21"]; kept while the app is open
let filterPickerOpen = false;
let expandedFilterSubjects = new Set();
let serSel = new Set();   // build index-88: coaching tests ticked in Exam & year > Test series (by test name)
let examSel = new Set(), yearFrom = null, yearTo = null, examPickerOpen = false;   // exam & year filter for "Choose your own" (empty set / null = any)
const examLabels = new Map(), _tagC = new Map(), _serC = new Map();
/* ---------- Theme: manual override persisted in settings; falls back to system preference ---------- */
/* Light/Dark is chosen per device ('gc_theme'), so one device can never flip the other. */
function themePref(){ let t=null; try{ t=localStorage.getItem('gc_theme'); if(!t){ const c=JSON.parse(localStorage.getItem('gc_settings_cache')||localStorage.getItem('gc_settings')||'null'); t=(c&&c.theme)||settings.theme||'auto'; localStorage.setItem('gc_theme',t); } }catch(e){} return (t==='dark'||t==='light')?t:'auto'; }
function saveThemePref(k){ try{ localStorage.setItem('gc_theme',k); }catch(e){} }
function effectiveTheme(){
  if(themePref()!=='auto') return themePref();
  return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';   // Auto (the default): follow the device
}
/* Look (build index-55): 'new' is the default, 'classic' is the old appearance. Chosen in Profile > Appearance, saved in settings.look. */
function applyLook(){ let l=null; try{ if(settings && (settings.look==='classic'||settings.look==='new')) l=settings.look; }catch(e){} if(!l){ try{ l=(localStorage.getItem('gc_look2')==='new')?'new':'classic'; }catch(e){ l='classic'; } } document.documentElement.setAttribute('data-look',l); try{ localStorage.setItem('gc_look2',l); }catch(e){} }
function applyTheme(){
  const eff = effectiveTheme();
  document.documentElement.setAttribute('data-theme', eff);
  applyLook();
  const btn = document.getElementById('themeToggleBtn');
  if(btn) btn.textContent = eff==='dark' ? '☀️' : '🌙';
}
function toggleTheme(){
  settings.theme = (effectiveTheme()==='dark') ? 'light' : 'dark'; saveThemePref(settings.theme);
  persistSettings();
  applyTheme();
}
function setTestMode(m){ try{ renderSrcRow(); }catch(e){}
  testMode = m; try{ renderRdRow(); }catch(e){}
  document.getElementById('modePractice').classList.toggle('active-mode', m==='practice');
  document.getElementById('modeExam').classList.toggle('active-mode', m==='exam');
  document.getElementById('markingRow').style.display = '';
  updateSapHint(); try{ updateFilterSummary(); }catch(e){}
}
/* Gentle nudge: SAP picks better questions for practice, so warn (don't block) when it is switched off in Practice mode */
function updateSapHint(){
  const t=document.getElementById('sapToggle'), hint=document.getElementById('sapHint'); if(!t||!hint) return;
  hint.style.display = (!t.checked && testMode==='practice') ? 'block' : 'none';
}
function onSapChange(){
  updateSapHint();
  const t=document.getElementById('sapToggle');
  if(t && !t.checked && testMode==='practice') showToast('SAP is off. For practice, keeping it on gives you better questions.','warn');
}
function fmtM(n){ return String(Math.round(n*100)/100); }
/* Marking schemes of the main exams (objective / MCQ papers), checked against the current notifications and exam guides.
   r = marks for a right answer, w = marks cut for a wrong one. Exact fractions are kept (e.g. 200 marks / 150 questions), so a full paper adds up to exactly the paper's total. */
const MARK_PRESETS = [
  {id:'uppcs',      g:'Civil services', name:'UPPCS Prelims \u00B7 GS Paper 1',       r:200/150, w:200/150/3, note:'150 questions, 200 marks: +1.33 right, one-third of that (\u22120.44) for each wrong answer.'},
  {id:'uppcs_csat', g:'Civil services', name:'UPPCS Prelims \u00B7 CSAT (Paper 2)',   r:2,       w:2/3,       note:'100 questions, 200 marks: +2 right, \u22120.67 (one-third) wrong. Qualifying paper: 33% needed.'},
  {id:'upsc',       g:'Civil services', name:'UPSC CSE Prelims \u00B7 GS Paper 1',    r:2,       w:2/3,       note:'100 questions, 200 marks: +2 right, \u22120.67 (one-third) wrong.'},
  {id:'upsc_csat',  g:'Civil services', name:'UPSC CSE Prelims \u00B7 CSAT (Paper 2)', r:2.5,     w:2.5/3,     note:'80 questions, 200 marks: +2.5 right, \u22120.83 (one-third) wrong. Qualifying paper: 33% needed.'},
  {id:'bpsc',       g:'Civil services', name:'BPSC Prelims',                          r:1,       w:0.25,      note:'150 questions, 150 marks: +1 right, \u22120.25 wrong.'},
  {id:'ssc',        g:'Other exams',    name:'SSC CGL / CHSL \u00B7 Tier 1',           r:2,       w:0.5,       note:'100 questions, 200 marks: +2 right, \u22120.5 wrong.'},
  {id:'bank',       g:'Other exams',    name:'Banking \u00B7 IBPS / SBI Prelims',      r:1,       w:0.25,      note:'100 questions, 100 marks: +1 right, \u22120.25 wrong.'},
  {id:'jee',        g:'Other exams',    name:'JEE Main \u00B7 MCQ',                    r:4,       w:1,         note:'+4 right, \u22121 wrong for MCQs. (Numerical-answer questions have no negative marking.)'},
  {id:'neet',       g:'Other exams',    name:'NEET UG',                               r:4,       w:1,         note:'180 questions, 720 marks: +4 right, \u22121 wrong.'}
];
let markPreset = null;
const fmtIn = n => String(Math.round(n*100)/100);
function fillMarkPresetMenu(){
  const sel = document.getElementById('markPreset'); if(sel){
    let h = '<option value="">Custom marking</option>';
    [...new Set(MARK_PRESETS.map(x=>x.g))].forEach(g=>{ h += '<optgroup label="'+g+'">'+MARK_PRESETS.filter(x=>x.g===g).map(x=>'<option value="'+x.id+'">'+x.name+'</option>').join('')+'</optgroup>'; });
    sel.innerHTML = h; }
  renderMarkList();
}
/* Each exam is a tappable row with its marks in small text underneath. The Right / Wrong boxes show only for "Custom marking". */
let markOpen = false;   // the exam list is closed by default and shows only the chosen exam
function openMarkList(){ markOpen = !markOpen; renderMarkList(); }
function renderMarkList(){
  const box = document.getElementById('markList'); if(!box) return;
  const cur = markPreset ? markPreset.id : '';
  const row = (id,name)=>'<button type="button" class="mk-opt'+(cur===id&&markOpen?' on':'')+'" onclick="applyMarkPreset(\''+id+'\')">'+name+'</button>';
  let h = '';
  if(!markOpen){   // closed: just the chosen exam, tap to change
    const nm = markPreset ? markPreset.name : 'Custom marking';
    h = '<button type="button" class="mk-opt on" onclick="openMarkList()"><span style="display:flex;justify-content:space-between;gap:8px;"><span>'+nm+'</span><span class="muted" style="font-size:11.5px;font-weight:600;white-space:nowrap;">Change \u25BE</span></span></button>';
  } else {
    [...new Set(MARK_PRESETS.map(x=>x.g))].forEach(g=>{ h += '<div class="mk-grp">'+g+'</div>'+MARK_PRESETS.filter(x=>x.g===g).map(x=>row(x.id,x.name)).join(''); });
    h += '<div class="mk-grp">Your own</div>'+row('','Custom marking');
  }
  box.innerHTML = h;
  const cu = document.getElementById('markCustom'); if(cu) cu.style.display = (!markPreset && !markOpen) ? 'flex' : 'none';
}
function applyMarkPreset(id){
  const p = MARK_PRESETS.find(x=>x.id===id), note = document.getElementById('markNote'), sel = document.getElementById('markPreset');
  markPreset = p || null;
  if(sel) sel.value = p ? p.id : '';
  if(note) note.textContent = '';
  if(p){ document.getElementById('mRight').value = fmtIn(p.r); document.getElementById('mWrong').value = fmtIn(p.w); }
  markOpen = false;
  renderMarkList();
  saveMarking();
}
/* Typing in either box means "custom" again, unless the numbers still match the chosen exam */
function onMarkInput(){
  if(markPreset){
    const r = parseFloat(document.getElementById('mRight').value), w = parseFloat(document.getElementById('mWrong').value);
    if(r!==parseFloat(fmtIn(markPreset.r)) || w!==parseFloat(fmtIn(markPreset.w))) applyMarkPreset('');
  }
  saveMarking();
}
function getMarking(){
  const r = Math.abs(parseFloat(document.getElementById('mRight').value)), w = Math.abs(parseFloat(document.getElementById('mWrong').value));
  if(markPreset && r===parseFloat(fmtIn(markPreset.r)) && w===parseFloat(fmtIn(markPreset.w))) return {r: markPreset.r, w: markPreset.w};   // exact values, not the rounded ones shown in the boxes
  return {r: isFinite(r)?r:1, w: isFinite(w)?w:0};
}
let _prefApply=false, _mkT=null;
/* Preferences that used to live only on this device now live in `settings`, so they follow the account to every device.
   Never write settings online before they have been read once (it would overwrite the online copy with defaults). */
function prefPersist(){ if(dbNS && !_setBase) return; persistSettings(); }
/* Shuffle the on-screen ORDER of the options of questions attempted before (Profile switch, off by default).
   Option letters never change, so "option B is correct" in an explanation stays true and scoring is untouched.
   The order is chosen the first time a question is shown in a test and kept in session.ord (saved with the test). */
const OPT_POSITIONAL=/\b(?:above|below|these|them|previous|preceding)\b/i;   // "All of the above", "None of these" ... depend on position
function optShuffleOk(q){ const o=q && q.options; return Array.isArray(o) && o.length>=2 && !o.some(x=>OPT_POSITIONAL.test(String((x&&x.text)||''))); }
function shufKeys(q){
  const keys=q.options.map(o=>o.key); let p, n=0;
  do{ p=keys.slice(); for(let i=p.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); const t=p[i]; p[i]=p[j]; p[j]=t; } n++; }while(p.every((k,i)=>k===keys[i]) && n<30);
  return p.every((k,i)=>k===keys[i]) ? 0 : p;
}
function ordOpts(q){
  if(!session || !q || !Array.isArray(q.options)) return (q&&q.options)||[];
  const ord=session.ord||(session.ord={});
  if(ord[q.id]===undefined) ord[q.id]=(settings.shuffleOpts===true && q.attemptCount>0 && optShuffleOk(q)) ? shufKeys(q) : 0;
  const k=ord[q.id]; if(!k) return q.options;
  const m=new Map(q.options.map(x=>[x.key,x])), r=k.map(x=>m.get(x)).filter(Boolean);
  return r.length===q.options.length ? r : q.options;
}
function setShuffle(v){ settings.shuffleOpts=!!v; prefPersist(); }
function saveMarking(){
  const m=getMarking(), pid=markPreset ? markPreset.id : '';
  saveLS('gc_marking', m); saveLS('gc_marking_preset', pid);
  if(_prefApply) return;
  settings.marking={r:m.r,w:m.w}; settings.markPreset=pid;
  clearTimeout(_mkT); _mkT=setTimeout(prefPersist,1500);
}
let _notSimSig=null;
function notSimApply(){
  const cl=Array.isArray(settings.notSim) ? settings.notSim.filter(k=>typeof k==='string') : null, sig=JSON.stringify(cl);
  if(_notSimSig===null){   // first look: this device's list and the online one are joined
    (cl||[]).forEach(k=>NOTSIM.add(k)); _notSimSig=sig; _bankRev++;
    if(NOTSIM.size && (!cl || NOTSIM.size>cl.length) && _setBase){ settings.notSim=[...NOTSIM]; _notSimSig=JSON.stringify(settings.notSim); prefPersist(); }
  } else if(sig!==_notSimSig){   // changed on another device (or cleared there)
    NOTSIM.clear(); (cl||[]).forEach(k=>NOTSIM.add(k)); _notSimSig=sig; _bankRev++;
    try{ idbSet('gc_notsim',[...NOTSIM]); }catch(e){}
  }
}
/* Copies the synced settings into the places the rest of the app reads them from. Safe to call any time. */
function syncPrefsFromSettings(){
  try{ histApplyDel(); }catch(e){}
  _prefApply=true;
  try{
    const m=settings.marking;
    if(m && typeof m==='object' && isFinite(m.r) && isFinite(m.w)){
      const pid=settings.markPreset||'', cur=getMarking();
      if(cur.r!==m.r || cur.w!==m.w || (markPreset?markPreset.id:'')!==pid){
        if(pid && MARK_PRESETS.some(x=>x.id===pid)) applyMarkPreset(pid);
        else { if(markPreset) applyMarkPreset(''); document.getElementById('mRight').value=fmtIn(m.r); document.getElementById('mWrong').value=fmtIn(m.w); }
        saveMarking();
      }
    }
  }catch(e){}
  try{ if(typeof settings.simOn==='boolean') saveLS('gc_similar',settings.simOn); }catch(e){}
  try{ if(typeof settings.remOff==='boolean') saveLS('gc_rem_off',settings.remOff); }catch(e){}
  try{ if(settings.welcomed===true) saveLS('gc_welcomed',true); }catch(e){}
  try{ notSimApply(); }catch(e){}
  _prefApply=false;
}
(function(){
  _prefApply=true;
  fillMarkPresetMenu();
  const m = loadLS('gc_marking',{r:1,w:0}); document.getElementById('mRight').value = fmtIn(m.r); document.getElementById('mWrong').value = fmtIn(m.w);
  const pid = loadLS('gc_marking_preset','');
  if(pid && MARK_PRESETS.some(x=>x.id===pid)) applyMarkPreset(pid);
  _prefApply=false;
})();
function marksHtml(m,x){
  if(!(x>0)) return '';
  const pct = Math.max(0, Math.round(m/x*100));
  return '<span class="muted" style="font-size:11px;">Marks </span><b style="color:'+accColor(pct)+';font-size:13px;">'+fmtM(m)+'/'+fmtM(x)+'</b>';
}

/* ---------- Firebase: optional anonymous cloud sync, no sign-in screen -----------------------------
   Setup (one-time, in the Firebase console for the project whose database you created):
   1. Build › Authentication › Sign-in method → enable "Anonymous". This is what gives each browser
      a unique ID silently — no email, password or login screen is ever shown to the user.
   2. Project settings (gear icon) › General › "Your apps" → add a Web app (</> icon) if you haven't
      already → copy the firebaseConfig object it shows you → paste its values below.
   3. Build › Firestore Database › Rules → replace the rules with:
        rules_version = '2';
        service cloud.firestore {
          match /databases/{database}/documents {
            match /users/{uid}/{document=**} {
              allow read, write: if request.auth != null && request.auth.uid == uid;
            }
          }
        }
      This is what keeps one anonymous ID from reading or writing another one's data.
      The FULL, current rules (student data, bug reports, visitor counts, admin read access) are in the separate file
      firestore.rules — paste that whole file into Firestore › Rules instead of the short version above.
   Leaving apiKey as the placeholder below keeps the app on this browser's local storage, unchanged. */
const firebaseConfig = {
  apiKey: "AIzaSyBarq1AvclwJ-fm3FU4JSagohfWVk4MAXg",
  authDomain: "test-maker-50246.firebaseapp.com",
  projectId: "test-maker-50246",
  storageBucket: "test-maker-50246.firebasestorage.app",
  messagingSenderId: "1048658659017",
  appId: "1:1048658659017:web:9e521480b569f18692ef18"
};
const POOL_ADMIN_EMAIL = 'rk7533920@gmail.com';   // shows the shared-pool admin panel to this Google account only. The real lock is isPoolAdmin() in the Firestore rules.
let fbUid = null;   // this browser's Firebase ID, once signed in (anonymous, or the Google account if the student chose to sync)
let syncAccount = false;   // true when signed in with Google, so the same data can be opened on several devices
function makeNs(uid){
  const root = firebase.firestore().collection('users').doc(uid);   // everything below this doc belongs to this one ID
  return {
    collection: name => root.collection(name),
    doc: path => { const parts = path.split('/'); let ref = root; for(let i=0;i<parts.length;i+=2) ref = ref.collection(parts[i]).doc(parts[i+1]); return ref; }
  };
}
/* ---------- Signed out of the Google account: tell the student and ask to sign in again (build index-38) ----------
   Before, a device that lost its Google sign-in (browser cleared it, a long break, an expired session) quietly started a NEW empty anonymous account,
   and students thought their data was gone. Now the device remembers that it had a Google account (gc_gsync); if that sign-in is missing at start,
   or disappears while the app is open, a notice asks to sign in again first. "Not now" starts a temporary empty session and the notice returns next time. */
const GS_KEY='gc_gsync';
function gsMark(email, uid){ try{ localStorage.setItem(GS_KEY, JSON.stringify({email:email||'', uid:uid||'', at:Date.now()})); }catch(e){} }
function gsMarker(){ try{ const t=localStorage.getItem(GS_KEY); return t ? (JSON.parse(t)||null) : null; }catch(e){ return null; } }
function gsClear(){ try{ localStorage.removeItem(GS_KEY); }catch(e){} }
let _gsAsking=false, _gsWatching=false;
function askSignInAgain(mk, midSession){
  return new Promise(resolve=>{
    if(document.getElementById('reSignIn')){ resolve(null); return; }
    _gsAsking=true;
    mk = mk || {};
    const o=document.createElement('div'); o.id='reSignIn';
    o.style.cssText='position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit;';
    o.innerHTML='<div style="position:relative;background:var(--card,#fff);color:var(--text,#111);border-radius:18px;max-width:400px;width:100%;padding:20px 20px 18px;box-shadow:0 10px 40px rgba(0,0,0,.35);">'
      +'<button type="button" id="rsX" aria-label="Close" style="position:absolute;top:10px;right:10px;width:30px;height:30px;min-height:0;padding:0;border:0;border-radius:50%;background:var(--bg,#eee);color:inherit;font-size:14px;line-height:1;">\u2715</button>'
      +'<h3 style="margin:0 30px 8px 0;font-size:18px;">You have been signed out</h3>'
      +'<p style="margin:0 0 10px;font-size:14px;line-height:1.5;"><b>Your questions and progress are not lost.</b> They are safe in your Google account'+(mk.email?' (<b>'+escH(mk.email)+'</b>)':'')+'. Sign in again to get them back'+(midSession?' before you carry on':'')+'.</p>'
      +'<p id="rsMsg" class="muted" style="margin:0 0 10px;font-size:12.5px;min-height:0;"></p>'
      +'<div style="display:flex;flex-direction:column;gap:8px;"><button type="button" class="primary" id="rsGo">Sign in with Google</button><button type="button" class="secondary" id="rsLater">Not now</button></div>'
      +'</div>';
    document.body.appendChild(o);
    const msg=t=>{ const m=o.querySelector('#rsMsg'); if(m) m.textContent=t||''; };
    const done=u=>{ _gsAsking=false; o.remove(); resolve(u||null); };
    o.querySelector('#rsX').onclick=()=>done(null);
    o.querySelector('#rsLater').onclick=()=>done(null);
    const go=o.querySelector('#rsGo');
    go.onclick=async()=>{
      go.disabled=true; msg('Opening Google\u2026');
      try{
        const r=await firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider());
        const em=String(r.user.email||'').toLowerCase();
        if(mk.email && em && em!==String(mk.email).toLowerCase()){
          msg('That was a different Google account ('+em+'). Please sign in with '+mk.email+'.');
          try{ await firebase.auth().signOut(); }catch(e){}
          go.disabled=false; return;
        }
        done(r.user);
      }catch(e){
        const c=e&&e.code;
        msg(c==='auth/popup-closed-by-user'||c==='auth/cancelled-popup-request' ? 'Sign-in was cancelled. Tap the button to try again.'
          : c==='auth/popup-blocked' ? 'The sign-in pop-up was blocked. Allow pop-ups and try again.'
          : c==='auth/network-request-failed' ? 'No internet connection. Check it and try again.'
          : (c==='auth/operation-not-supported-in-this-environment'||c==='auth/web-storage-unsupported') ? 'Sign-in does not work inside this view. Open Test Maker in Chrome or Safari.'
          : 'Sign-in failed. Please try again.');
        go.disabled=false;
      }
    };
  });
}
/* While the app is open: if the Google sign-in disappears, ask again (and again when the student comes back to the app, if still signed out). */
async function gsCheckSignedOut(){
  try{
    if(_gsAsking || typeof firebase==='undefined' || !gsMarker() || firebase.auth().currentUser) return;
    const mk=gsMarker(), u=await askSignInAgain(mk, true);
    if(u){ if(u.uid!==fbUid){ location.reload(); return; } syncAccount=true; gsMark(u.email||mk.email, u.uid); try{ showToast('Signed in again \u2713','info'); }catch(e){} try{ refreshFromCloud(false); }catch(e){} }
  }catch(e){}
}
function gsWatch(){
  if(_gsWatching) return; _gsWatching=true;
  try{ firebase.auth().onAuthStateChanged(u=>{ if(!u) setTimeout(gsCheckSignedOut, 300); }); }catch(e){}
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) setTimeout(gsCheckSignedOut, 400); });
}
async function initFirebase(){
  if(!firebaseConfig.apiKey || firebaseConfig.apiKey==='PASTE_YOUR_API_KEY') return null;   // not configured yet
  try{
    firebase.initializeApp(firebaseConfig);
    let user = await Promise.race([
      new Promise((resolve,reject)=>{
        const stop = firebase.auth().onAuthStateChanged(u=>{ stop(); if(u) resolve(u); else if(gsMarker()) resolve(null); else firebase.auth().signInAnonymously().catch(reject); }, reject);   // this device had a Google account: do NOT quietly start a new empty one
      }),
      new Promise((_,reject)=>setTimeout(()=>reject(new Error('firebase-timeout: sign-in took too long, check that Anonymous sign-in is enabled')), 8000))
    ]);
    if(!user){   // signed out of the Google account: say so and ask to sign in again first, then carry on
      user = await askSignInAgain(gsMarker(), false);
      if(!user){ user = (await firebase.auth().signInAnonymously()).user; try{ showToast('You are not signed in. Your saved questions will not show until you sign in.','warn'); }catch(e){} }
    }
    fbUid = user.uid; syncAccount = !user.isAnonymous;
    if(syncAccount){ gsMark(user.email || (user.providerData[0] && user.providerData[0].email) || '', user.uid); gsWatch(); }
    setTimeout(()=>{ try{ flushIssues(); }catch(e){} }, 0);
    return makeNs(fbUid);
  }catch(e){ console.warn('Firebase unavailable this session, using local storage instead', e); return null; }
}

/* ---------- Storage: db capability, questions batched ~50/doc, with localStorage fallback ---------- */
const BATCH_SIZE = 30;        // questions per saved batch (was 50)
const BATCH_BYTES = 400000;   // ...and a batch is also closed at about this many bytes, so long explanations can never push one past the 1 MB limit
const _qBytes = new WeakMap();
function qBytes(q){ if(LEAN.has(q) && q._qb!==undefined && !Object.prototype.hasOwnProperty.call(q,'text')) return q._qb; return qBytesFull(q); }
function qBytesFull(q){ let b=_qBytes.get(q); if(b==null){ try{ b=new TextEncoder().encode(JSON.stringify(stripInternal(q))).length; }catch(e){ b=3000; } _qBytes.set(q,b); } return b; }
let openBatchId = null;
/* How full the batch being filled is. It is counted once and then kept up to date as questions are added.
   Before, every added question re-counted the WHOLE bank (50,000 questions = 2.5 billion steps for one import: the app froze). */
let _openStat = {bid:null, n:0, bytes:0};
function newBatchId(){ return 'b'+Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function openStat(){
  if(_openStat.bid!==openBatchId){
    let n=0, b=0;
    if(openBatchId){ for(let i=0;i<bank.length;i++){ const x=bank[i]; if(x._batchId===openBatchId){ n++; b+=qBytes(x); } } }
    _openStat = {bid:openBatchId, n, bytes:b};
  }
  return _openStat;
}
/* Firestore cannot store an array inside an array, and refuses undefined values. Each attempt entry [day, right, seconds, mask] in q.h is saved as the text "day,right,seconds,mask"
   and read back by hRows(). Before this, every save of a batch holding a question that had been answered in a test was rejected, so progress never reached the cloud. */
function stripInternal(q){
  const {_batchId, _g0, _g1, _g2, _cm, _lcd, _he, _cc, _qb, _sg, _kw, ...rest} = q;
  if(_psReady && _psOn()) PROG_DROP.forEach(k=>{ delete rest[k]; });   // progress now lives in qprog, not in the question batches
  if(Array.isArray(rest.h)) rest.h = rest.h.map(e=>Array.isArray(e) ? e.join(',') : e);
  Object.keys(rest).forEach(k=>{ if(rest[k]===undefined) delete rest[k]; });
  return rest;
}
/* The backup FILE must carry each question's progress (flags, issue, attempts, review schedule, archive, attempt history, smart values). stripInternal() drops them when the
   online progress split is on, because the batches do not hold them: right for the online database, wrong for a file the student restores from. (Not a parameter of stripInternal:
   it is used as qs.map(stripInternal), where the second argument would be the array index.) */
function stripForBackup(q){
  const o=stripInternal(q);
  PROG_DROP.forEach(k=>{ if(q[k]!==undefined) o[k] = (k==='h' && Array.isArray(q.h)) ? q.h.map(e=>Array.isArray(e)?e.join(','):e) : q[k]; });
  return o;
}
function hRows(q){ return (q && Array.isArray(q.h) ? q.h : []).map(e=>Array.isArray(e) ? e : String(e).split(',').map(Number)); }
/* The questions of several batches, found in ONE pass over the bank (asking batch by batch meant 50,000 x (number of batches) comparisons). */
function batchMembers(ids){
  const want = ids instanceof Set ? ids : new Set(ids), out = new Map();
  want.forEach(b=>out.set(b,[]));
  for(let i=0;i<bank.length;i++){ const q=bank[i], a=out.get(q._batchId); if(a) a.push(q); }
  return out;
}
function batchItems(bid){ return (batchMembers([bid]).get(bid)||[]).map(stripInternal); }
/* Runs fn over list with at most n running at the same time (1,667 saves one after another took minutes; a few at once is quick and still gentle). */
async function runPool(list, n, fn){
  let i=0;
  await Promise.all(Array.from({length:Math.min(n,list.length)}, async ()=>{ while(i<list.length){ const x=list[i++]; await fn(x); } }));
}

/* ===== Question batches: what is waiting to be saved =====
   _dirtyB: changed, waiting for the next save.  _inflB: being saved right now.  _failB: the save failed and is no longer retried this session.
   All three are also copied to this device (the "safety copy" below), so a change is never only in memory. */
const _dirtyB = new Set(), _inflB = new Set(), _failB = new Set(); let _bTimer = null;
const _retryN = {};
const pendB = b => _dirtyB.has(b) || _inflB.has(b) || _failB.has(b);
function markB(bid){ if(!bid) return; _dirtyB.add(bid); obMark('b',bid); }

/* ===== Content / progress split (cloud). Question text lives in qbatches and is rewritten only when a question is added or edited.
   Progress (flag, issue, attempts, wrong count, review schedule, attempt history) lives in qprog, written with a merge, so finishing a test saves only what changed.
   Switched on per account by meta/psplit, after every progress value has been copied and read back.
   v1 used 16 documents (about 3,100 questions each at 50,000 questions: close to the 1 MB limit of one document).
   v2 uses 256 documents named g0..g255 (about 200 questions each). The old p0..p15 documents are no longer read once v2 is set; they stay as a spare copy. ===== */
const SMART_KEYS = ['w','rv','rc','cf','gd'];   // Smart revision memory of a question: wait time, reviews, recalls, confidence, graduated. It is saved with the progress record (the question's own record is not rewritten when only these change)
const PROG_DROP = ['flagged','issue','attemptCount','wc','rs','ls','sr','s','ss','arch','h'].concat(SMART_KEYS);
const PSHARDS = 256;
let _psReady = false, _psVer = 0, _lastP = 0, _psMig = false, _pTimer = null, _pRetry = 0;
const _dirtyP = new Set(), _cs = new Map();
const _delP = new Set();                      // progress entries of deleted questions, to be removed from qprog
const _inflP = new Set(), _inflD = new Set(); // being saved right now
const _psOn = () => !!(dbNS && fbUid && typeof firebase!=='undefined' && firebase.firestore && firebase.firestore.FieldValue);
const psh = id => parseInt(String(fnv(String(id))).split('.')[0],36) % PSHARDS;
const hasProg = p => !!(p[0]||p[1]||p[2]||p[3]||p[7]||p[8]||p[9]||p[10]);
const pendP = id => _dirtyP.has(id) || _inflP.has(id);
function markP(id){ _delP.delete(id); _dirtyP.add(id); obMark('p',id); }
function progOf(q){ const h=Array.isArray(q.h)&&q.h.length ? q.h.map(e=>Array.isArray(e)?e.join(','):e).join(';') : null;
  const x={}; SMART_KEYS.forEach(k=>{ if(q[k]) x[k]=q[k]; });   // a map, not a list: Firestore does not allow a list inside a list
  return [q.flagged?1:0, q.issue?1:0, q.attemptCount||0, q.s||0, q.wc||0, q.rs||0, q.ls||0, srClean(q.sr)||null, q.arch||null, h, Object.keys(x).length ? x : null]; }
function applyProg(q,p){ q.flagged=!!p[0]; q.issue=!!p[1]; q.attemptCount=p[2]||0; q.s=p[3]||0; q.wc=p[4]||0; q.rs=p[5]||0; q.ls=p[6]||0; q.sr=srClean(p[7]);
  if(p[8]) q.arch=p[8]; else delete q.arch; if(p[9]) q.h=String(p[9]).split(';').map(e=>e.split(',').map(Number)); else delete q.h;
  if(p.length>10){ const x=p[10]||{}; SMART_KEYS.forEach(k=>{ if(x[k]) q[k]=x[k]; else delete q[k]; }); }   // a record written before this existed (10 values) leaves the question's own smart values alone
  q.ss=ssig(q); }
/* a is kept; b only wins where it is clearly newer: a higher attempt count brings its counts and schedule, a newer flag stamp brings its flags */
function mergeProg(a,b){ const r=a.slice(); if((b[3]||0)>(a[3]||0)){ r[0]=b[0]; r[1]=b[1]; r[3]=b[3]; r[8]=b[8]; } if((b[2]||0)>(a[2]||0)){ r[2]=b[2]; r[4]=b[4]; r[5]=b[5]; r[6]=b[6]; r[7]=b[7]; r[9]=b[9]; if(b.length>10) r[10]=b[10]; } if(a.length<=10 && b.length>10) r[10]=b[10]; return r; }   // smart values come with the newer attempts; a record without them never erases values that exist
function schedP(){ clearTimeout(_pTimer); _pTimer=setTimeout(flushProgress,700); }
/* A question that was deleted must not leave its progress behind in qprog (it would only grow the documents). */
function progForget(ids){
  if(!dbNS || !_psOn() || !_psReady) return;
  let any=false; ids.forEach(id=>{ _dirtyP.delete(id); _delP.add(id); obMark('d',id); obMark('p',id); any=true; });
  if(any) schedP();
}
/* Reads a collection in slices of `size` documents (ordered by id) instead of one giant reply: less memory, and one slice that fails is retried alone.
   range = [from, to) limits it to document ids in that span. */
async function fsPaged(colName, size, onDocs, range, onCount){
  const FP = firebase.firestore.FieldPath; let last=null, total=0;
  for(;;){
    let q = dbNS.collection(colName).orderBy(FP.documentId());
    if(range) q = q.where(FP.documentId(),'>=',range[0]).where(FP.documentId(),'<',range[1]);
    q = q.limit(size); if(last) q = q.startAfter(last);
    let snap = null;
    for(let t=0;;t++){ try{ snap = await q.get(); break; }catch(e){ if(t>=2) throw e; await new Promise(r=>setTimeout(r,700*(t+1))); } }
    if(!snap.docs.length) break;
    onDocs(snap.docs); total += snap.docs.length; if(onCount){ try{ onCount(total); }catch(e){} }
    last = snap.docs[snap.docs.length-1];
    if(snap.docs.length<size) break;
    await _tick();
  }
  return total;
}
async function writeShard(sh,m,dels,byId){
  const ref=dbNS.collection('qprog').doc('g'+sh), FV=firebase.firestore.FieldValue;
  const delMap=()=>{ const o={}; (dels||[]).forEach(id=>{ o[id]=FV.delete(); }); return o; };
  try{
    if(syncAccount && Object.keys(m).length){   // two devices: never let an older copy lower the other device's counts
      try{ await firebase.firestore().runTransaction(async t=>{ const sn=await t.get(ref), old=(sn.exists&&sn.data().m)||{}, out={};
          for(const id in m) out[id]=old[id] ? mergeProg(m[id],old[id]) : m[id];
          t.set(ref,{m:{...out,...delMap()},u:FV.serverTimestamp()},{merge:true});
          for(const id in out){ const q=byId&&byId.get(id); if(q && !_dirtyP.has(id)) applyProg(q,out[id]); } });
        return true; }catch(e){ return false; }   // two devices: never fall back to a blind write (offline, or a busy moment). It would replace the other device's higher counts with this device's older ones. The values stay waiting on this device and are saved again shortly (and when the connection returns).
    }
    await ref.set({m:{...m,...delMap()},u:FV.serverTimestamp()},{merge:true}); return true;
  }catch(e){ saveFailed(e); return false; }
}
/* One save at a time: a second call waits for the running one, then saves what is still waiting. */
let _pRun=null;
async function flushProgress(){
  while(_pRun) await _pRun;
  _pRun=flushProgressNow();
  try{ await _pRun; } finally{ _pRun=null; }
}
async function flushProgressNow(){
  clearTimeout(_pTimer); if((!_dirtyP.size && !_delP.size) || !_psReady || !_psOn()) return;
  const ids=[..._dirtyP], dels=[..._delP]; _dirtyP.clear(); _delP.clear();
  ids.forEach(id=>_inflP.add(id)); dels.forEach(id=>_inflD.add(id));
  const byId=new Map(); for(let i=0;i<bank.length;i++) byId.set(bank[i].id,bank[i]);   // built once per save, not once per shard
  const by={}, del={}, settle=[];
  ids.forEach(id=>{ const q=byId.get(id); if(!q){ _inflP.delete(id); settle.push(['p',id]); return; } const s=psh(id); (by[s]=by[s]||{})[id]=progOf(q); });
  dels.forEach(id=>{ if(byId.has(id)){ _inflD.delete(id); settle.push(['d',id]); return; } const s=psh(id); (del[s]=del[s]||[]).push(id); });   // an id that is back in the bank (restore) is not deleted
  const shards=[...new Set([...Object.keys(by),...Object.keys(del)])];
  let fail=false;
  /* ids that needed no upload are cleared from the safety copy at once; then 8 groups are uploaded at a time and each group's
     safety copy is cleared as soon as that group is saved, so closing the app half way keeps the progress made */
  const clear=list=>{ list.forEach(([k,id])=>obMark(k,id)); if(list.length) obRun(); };
  clear(settle);
  await runPool(shards, 8, async sh=>{
    const m=by[sh]||{}, d=del[sh]||[];
    if(await writeShard(sh,m,d,byId)){ const done=[]; Object.keys(m).forEach(id=>{ _inflP.delete(id); done.push(['p',id]); }); d.forEach(id=>{ _inflD.delete(id); done.push(['d',id]); }); clear(done); }
    else { fail=true; Object.keys(m).forEach(id=>{ _inflP.delete(id); _dirtyP.add(id); }); d.forEach(id=>{ _inflD.delete(id); _delP.add(id); }); }
  });
  if(fail){ _pRetry++; if(_pRetry<=3){ clearTimeout(_pTimer); _pTimer=setTimeout(flushProgress,8000*_pRetry); } } else _pRetry=0;
}
/* Copies every progress value into the 256 shards, reads them back, and only then switches the account to v2.
   Used for a brand-new account (progress still inside the batches) and to move an account from the old 16 documents. */
async function psMigrate(){
  if(_psMig || !_psOn() || !bank.length) return; _psMig=true;
  try{
    await flushProgress();
    const FV=firebase.firestore.FieldValue, by={}; let n=0;
    bank.forEach(q=>{ const p=progOf(q); if(hasProg(p)){ const s=psh(q.id); (by[s]=by[s]||{})[q.id]=p; n++; } });
    for(const sh of Object.keys(by)) await dbNS.collection('qprog').doc('g'+sh).set({m:by[sh],u:FV.serverTimestamp()},{merge:true});
    const back=new Map();
    await fsPaged('qprog',64,docs=>docs.forEach(d=>{ Object.entries((d.data()||{}).m||{}).forEach(([id,p])=>back.set(id,p)); }),['g','h']);
    let missing=0; Object.values(by).forEach(m=>Object.keys(m).forEach(id=>{ const b=back.get(id); if(!b || (b[2]||0)<(m[id][2]||0)) missing++; }));
    if(missing===0){ await dbNS.doc('meta/psplit').set({v:2,at:FV.serverTimestamp(),n}); _psReady=true; _psVer=2; }   // only now do question batches stop carrying progress
  }catch(e){}
  _psMig=false;
}
/* Content signatures are worked out a slice at a time after loading (50,000 at once froze the start-up). A question whose signature is not ready yet is simply saved with its whole batch. */
let _csJob = 0;
function csBaseline(){
  const job=++_csJob; let i=0;
  const step=()=>{ if(job!==_csJob) return; const end=Math.min(bank.length,i+1500); for(;i<end;i++){ const q=bank[i]; if(!_cs.has(q.id)) _cs.set(q.id,csigC(q)); } if(i<bank.length) setTimeout(step,0); };
  step();
}
function psAfter(ok){ csBaseline(); if(ok===false) return; if(!_psReady || _psVer<2) psMigrate(); else if(_dirtyP.size || _delP.size) schedP(); }
async function psLoad(){
  if(!_psOn()) return;
  let ok=true;
  try{
    const ms = await dbNS.doc('meta/psplit').get(), ver = ms.exists ? ((ms.data()||{}).v||1) : 0;
    const sm=new Map(), lg=new Map(); let mx=0;
    await fsPaged('qprog',64,docs=>docs.forEach(d=>{ const x=d.data()||{}; if(x.u&&x.u.seconds>mx) mx=x.u.seconds; const t=/^p\d+$/.test(d.id)?lg:sm; Object.entries(x.m||{}).forEach(([id,p])=>{ const o=t.get(id); t.set(id,o?mergeProg(o,p):p); }); }), ver>=2 ? ['g','h'] : null);
    lg.forEach((p,id)=>{ const o=sm.get(id); sm.set(id,o?mergeProg(o,p):p); });
    bank.forEach(q=>{ const sp=sm.get(q.id); if(sp){ const lgp=progOf(q), m=mergeProg(sp,lgp); applyProg(q,m); const was=sp.length<11 ? sp.concat(Array(11-sp.length).fill(null)) : sp; if(JSON.stringify(m)!==JSON.stringify(was)) markP(q.id); }   // an older, shorter record with nothing new in it is not a change
      else { q.flagged=!!q.flagged; q.issue=!!q.issue; q.attemptCount=q.attemptCount||0; } });   // an older version of the app may still have written progress into the batch: the merge keeps the higher count
    _lastP=mx; _psReady=ms.exists; _psVer=ver;
  }catch(e){ ok=false; }
  psAfter(ok);
}
async function flushBatches(){
  clearTimeout(_bTimer); const ids=[..._dirtyB]; if(!ids.length) return;
  ids.forEach(b=>{ _dirtyB.delete(b); _inflB.add(b); });
  const mm=batchMembers(new Set(ids));
  await runPool(ids, 4, async b=>{
    const ok = await rewriteBatch(b, mm.get(b)||[]);
    if(ok===false){ _retryN[b]=(_retryN[b]||0)+1; if(_retryN[b]<=3){ _failB.delete(b); markB(b); clearTimeout(_bTimer); _bTimer=setTimeout(flushBatches, 8000*_retryN[b]); } }   // try again shortly: a dropped connection should not lose the change
    else delete _retryN[b];
  });
}
document.addEventListener('visibilitychange',()=>{ if(document.hidden){ flushBatches(); flushProgress(); obRun(); if(_ccBatches.size||_ccPut.size||_ccHist.size) cacheNow(); } });
window.addEventListener('pagehide',()=>{ flushBatches(); flushProgress(); obRun(); if(_ccBatches.size||_ccPut.size||_ccHist.size) cacheNow(); });
/* Saves one batch (<=30 questions) to the online database. Whatever happens, the batch stays in the safety copy until the save has worked. */
async function rewriteBatch(bid, mem){
  if(!dbNS || !bid) return;
  const qs = mem || bank.filter(q=>q._batchId===bid);
  _inflB.add(bid); _failB.delete(bid); obMark('b',bid);
  let res = false;
  try{
    if(LEAN_ACTIVE && qs.some(q=>LEAN.has(q))){ await qHydrate(qs); if(qs.some(q=>LEAN.has(q))) throw new Error('could not load the questions of this batch to save them'); }   // a batch is written with the full text of every question in it
    res = await rewriteBatchNow(bid, qs);
  }catch(e){ saveFailed(e); res=false; }
  _inflB.delete(bid);
  if(res===false) _failB.add(bid);
  obMark('b',bid);
  return res;
}
async function rewriteBatchNow(bid, qs){
  const items = qs.map(stripInternal), ref = dbNS.collection('qbatches').doc(bid);
  try{
    if(_psReady && _psOn() && items.length){ let any=false; qs.forEach(q=>{ if(hasProg(progOf(q))){ markP(q.id); any=true; } }); if(any) schedP(); }   // whoever rewrites a batch, no progress can be lost: it is saved to qprog too (questions with no progress yet have nothing to save)
    if(items.length===0){ await ref.delete(); tombWrite(bid); cacheBatchGone(bid); return true; }   // a removed batch is invisible to "changed since": the device copy is told directly
    if(!syncAccount || (_psReady && _psOn())){   // one device only (or content-only batches: nothing to merge), so no other device can hold newer counts: a plain save is 1 write and 0 reads (the check below costs 1 read + 1 write)
      await ref.set({items,u:firebase.firestore.FieldValue.serverTimestamp()}); return true;
    }
    /* Two devices on one account: never let a stale copy lower the other device's attempt counts. Inside one transaction the saved batch is read
       first and the HIGHER attempt count wins per question (flags and text stay last-writer-wins). If the transaction cannot run (offline), the plain save is used. */
    let ok=false;
    try{
      await firebase.firestore().runTransaction(async t=>{
        const s = await t.get(ref);
        if(s.exists){ const rm=new Map((s.data().items||[]).map(x=>[x.id,x]));
          items.forEach(it=>{ const r=rm.get(it.id); if(r && (r.attemptCount||0)>(it.attemptCount||0)){ it.attemptCount=r.attemptCount; it.wc=r.wc||0; it.rs=r.rs||0; it.ls=r.ls||0; it.sr=srClean(r.sr); } }); }
        t.set(ref,{items,u:firebase.firestore.FieldValue.serverTimestamp()});
      });
      ok=true;
    }catch(e){ ok=false; }
    if(!ok) await ref.set({items,u:firebase.firestore.FieldValue.serverTimestamp()});
    const by=new Map(items.map(i=>[i.id,i]));
    qs.forEach(q=>{ const i=by.get(q.id); if(i && (i.attemptCount||0)>(q.attemptCount||0)){ q.attemptCount=i.attemptCount; q.wc=i.wc; q.rs=i.rs; q.ls=i.ls; q.sr=srClean(i.sr); } });
  }catch(e){ saveFailed(e); return false; }
  return true;
}
function assignBatch(q){
  let s = openBatchId ? openStat() : null;
  if(!openBatchId || s.n>=BATCH_SIZE || s.bytes>=BATCH_BYTES){
    openBatchId = newBatchId(); _openStat = {bid:openBatchId, n:0, bytes:0}; s = _openStat;
  }
  q._batchId = openBatchId; s.n++; s.bytes += qBytes(q);
}

/* ===== Safety copy of changes that have not reached the online database yet =====
   Every change waiting to be saved is also kept on this device and sent again the next time the app opens.
   Before, a change lived only in memory until the upload worked: a dropped connection or a used-up daily limit lost it when the app was closed.
   Records (store "ob"): b:<batch id> = the batch's questions (or null = batch removed), p:<question id> = its progress, d:<question id> = progress to delete. */
const _obMark = {b:new Set(), p:new Set(), d:new Set()}; let _obT = null, _obBusy = false;
const _obOn = () => !!(dbNS && fbUid);
function obMark(kind,id){ if(!_obOn()) return; _obMark[kind].add(id); clearTimeout(_obT); _obT=setTimeout(obRun,600); }
async function obRun(){
  clearTimeout(_obT);
  if(_obBusy){ _obT=setTimeout(obRun,400); return; }
  const mb=[..._obMark.b], mp=[..._obMark.p], md=[..._obMark.d];
  _obMark.b.clear(); _obMark.p.clear(); _obMark.d.clear();
  if(!_obOn() || !(mb.length||mp.length||md.length)) return;
  _obBusy=true;
  try{
    const ops=[];   // [key, value or null = remove]
    const wantB=mb.filter(pendB), mem=wantB.length ? batchMembers(new Set(wantB)) : new Map();
    if(LEAN_ACTIVE){ const lean=[]; mem.forEach(a=>a.forEach(q=>{ if(LEAN.has(q)) lean.push(q); })); if(lean.length){ try{ await qHydrate(lean); }catch(e){} } }
    mb.forEach(b=>{ if(pendB(b)){ const a=mem.get(b)||[]; if(a.some(q=>LEAN.has(q))) return;   /* not readable right now: the older safety record stays */ ops.push(['b:'+b,{k:'b',u:fbUid,bid:b,items:a.length ? a.map(q=>({...q})) : null}]); } else ops.push(['b:'+b,null]); });
    let byId=null;
    if(mp.some(pendP)){ byId=new Map(); for(let i=0;i<bank.length;i++) byId.set(bank[i].id,bank[i]); }
    mp.forEach(id=>{ const q=pendP(id) && byId.get(id); ops.push(['p:'+id, q ? {k:'p',u:fbUid,id,p:progOf(q)} : null]); });
    md.forEach(id=>{ ops.push(['d:'+id, (_delP.has(id)||_inflD.has(id)) ? {k:'d',u:fbUid,id} : null]); });
    for(let i=0;i<ops.length;i+=500){
      const part=ops.slice(i,i+500);
      await idbRun([IDB_OB],st=>{ part.forEach(([k,v])=>{ if(v===null) st[IDB_OB].delete(k); else st[IDB_OB].put(v,k); }); });
      if(ops.length>500) await _tick();
    }
  }catch(e){ /* the safety copy is an extra: it must never get in the way of saving */ }
  _obBusy=false;
}
/* On start-up: anything the last session did not manage to save is put back into the bank and saved now. */
async function obReplay(){
  if(!_obOn()) return 0;
  let recs=[];
  try{ recs = (await idbGetAllValues(IDB_OB)).filter(r=>r && r.u===fbUid); }catch(e){ return 0; }
  if(!recs.length) return 0;
  let nb=0, np=0, nd=0;
  const bRecs=recs.filter(r=>r.k==='b'), pRecs=recs.filter(r=>r.k==='p'), dRecs=recs.filter(r=>r.k==='d'), hRecs=recs.filter(r=>r.k==='h');
  if(bRecs.length){
    const want=new Set(bRecs.map(r=>r.bid)), olds=batchMembers(want);
    bank = bank.filter(q=>!want.has(q._batchId));
    bRecs.forEach(r=>{
      const om=new Map((olds.get(r.bid)||[]).map(q=>[q.id,q]));
      (r.items||[]).forEach(it=>{
        const nq={...it,_batchId:r.bid}, o=om.get(it.id);
        if(o && _psReady) PROG_DROP.forEach(k=>{ if(o[k]!==undefined) nq[k]=o[k]; });   // progress already loaded from qprog is kept; its own safety records (p:) come next
        bank.push(nq); if(_psOn()) _cs.set(nq.id,csig(nq));
      });
      markB(r.bid); nb++;
    });
  }
  if(pRecs.length || dRecs.length){
    const byId=new Map(); for(let i=0;i<bank.length;i++) byId.set(bank[i].id,bank[i]);
    pRecs.forEach(r=>{ const q=byId.get(r.id); if(!q) return; applyProg(q, mergeProg(r.p, progOf(q))); markP(r.id); np++; });
    dRecs.forEach(r=>{ if(!byId.has(r.id)){ _delP.add(r.id); nd++; } });
  }
  let nh=0;
  hRecs.forEach(r=>{   // finished tests whose save never got confirmed: saved again (same document name, so no copies) and shown now. Not awaited: offline, the save simply waits.
    try{
      if(!r.id || !r.rec) return;
      dbNS.collection('history').doc(r.id).set({...r.rec, u:firebase.firestore.FieldValue.serverTimestamp()}).then(()=>hbDel(r.id)).catch(()=>{});
      const k=HK(r.rec); if(!history.some(h=>HK(h)===k)){ history.push(r.rec); _ccHist.set(k,r.rec); nh++; }
    }catch(e){}
  });
  if(nh){ history.sort((a,b)=>String(a.date).localeCompare(String(b.date))); try{ cacheSoon(); }catch(e){} try{ renderHistory(); }catch(e){} }
  recs.filter(r=>r.k!=='h').forEach(r=>obMark(r.k, r.k==='b' ? r.bid : r.id));   // each record is kept again if still waiting, or removed
  if(nb||np||nd){
    try{ showToast('Recovered '+(nb+np+nd)+' change'+((nb+np+nd)===1?'':'s')+' that had not been saved last time. Saving now.','info'); }catch(e){}
    try{ renderBank(); }catch(e){}
    flushBatches(); schedP();
  }
  return nb+np+nd+nh;
}

async function persistQuestion(q){
  if(!dbNS){ persistLocalQs([q]); return; }
  if(_psReady && _psOn() && q._batchId && _cs.get(q.id)===csigC(q)){ markP(q.id); schedP(); scheduleBackup(); return; }   // only progress changed: one small save, the question batch is not rewritten. The backup is told something changed (flags.json carries progress), without re-reading the topic's questions
  markDirty(q);   // content changed: this topic's backup files are rewritten and the backup is scheduled (online mode used to skip this, so edits waited for the weekly full pass)
  if(!LEAN.has(q)) NOEVICT.add(q);   // changed content: stays in memory for this session (the device copy is refreshed from the online database at the next start)
  if(_psOn()){ _cs.set(q.id,csigC(q)); markP(q.id); schedP(); }
  if(!q._batchId) assignBatch(q);
  markB(q._batchId); clearTimeout(_bTimer); _bTimer=setTimeout(flushBatches,700);
}
async function persistNewQuestions(newQs){
  if(!dbNS){ persistLocalQs(newQs); return; }
  newQs.forEach(markDirty);   // new questions must reach the folder backup now, not at the next weekly full pass
  const affected = new Set();
  newQs.forEach(q=>{ assignBatch(q); affected.add(q._batchId); if(_psOn()) _cs.set(q.id,csig(q)); });
  const ids=[...affected]; ids.forEach(b=>{ _inflB.add(b); obMark('b',b); });
  const mm=batchMembers(affected);
  await runPool(ids, 4, async bid=>{ await rewriteBatch(bid, mm.get(bid)||[]); });
  const failed=ids.filter(b=>_failB.has(b));   // a failed save is tried again shortly (it used to be forgotten)
  if(failed.length){ failed.forEach(b=>{ _failB.delete(b); markB(b); }); clearTimeout(_bTimer); _bTimer=setTimeout(flushBatches,8000); }
}
function deleteQuestion(id){
  const q = bank.find(x=>x.id===id);
  const bid = q && q._batchId;
  bank = bank.filter(x=>x.id!==id);
  if(dbNS){ if(bid) rewriteBatch(bid); progForget([id]); noteRemoved(q?[q]:[]); } else { persistLocalQs([], q?[q]:[]); }
  renderBank(); renderHistory();
}
/* A deleted question must leave a tombstone (and mark its topic for the next Drive/folder backup) in EVERY storage mode. With an online account this
   was skipped, so the next merge from Drive (for example after reconnecting Drive) brought the old copies back from the backup as new questions. */
function noteRemoved(qs){
  if(!qs || !qs.length) return;
  qs.forEach(q=>{ tombs[q.id]=tick(); });
  saveLocal('gc_tombs',tombs);
  qs.forEach(markDirty);
}
/* A test is saved under an id made from its own date, so saving the same test again (a second device, a re-merge, a restore) replaces it instead of adding a copy. */
function histDocId(h){ const d=String((h&&h.date)||'').replace(/[^0-9A-Za-z]/g,''); return d ? 'h'+d+'x'+String((h&&h.mode)||'').replace(/[^0-9A-Za-z]/g,'')+(h.total||0)+'x'+(h.correct||0) : null; }
function dedupeHistoryList(list){ const seen=new Set(), out=[]; (list||[]).forEach(h=>{ if(!h||!h.date){ out.push(h); return; } const k=HK(h); if(seen.has(k)) return; seen.add(k); out.push(h); }); return out; }
/* One-off tidy of copies that older versions saved: keeps one document per test and deletes the extra ones */
async function purgeHistoryDuplicates(){
  if(!dbNS) return 0;
  const snap=await dbNS.collection('history').get(), seen=new Set(); let n=0;
  for(const d of snap.docs){ const h=d.data(); if(!h||!h.date) continue; const k=HK(h); if(seen.has(k)){ try{ await d.ref.delete(); n++; }catch(e){} } else seen.add(k); }
  return n;
}
/* A finished test is kept on this device (outbox record h:<id>) until the online database confirms the save. If the app is closed first (offline, used-up limit), it is saved again at the next start. */
function hbPut(id,entry){ if(!_obOn()) return; try{ idbRun([IDB_OB],st=>{ st[IDB_OB].put({k:'h',u:fbUid,id,rec:JSON.parse(JSON.stringify(entry))},'h:'+id); }).catch(()=>{}); }catch(e){} }
function hbDel(id){ try{ idbRun([IDB_OB],st=>{ st[IDB_OB].delete('h:'+id); }).catch(()=>{}); }catch(e){} }
function persistHistoryEntry(entry){
  if(dbNS){ const col=dbNS.collection('history'), id=histDocId(entry); const rec={...entry, u:firebase.firestore.FieldValue.serverTimestamp()}; if(id){ hbPut(id,entry); col.doc(id).set(rec).then(()=>hbDel(id)).catch(saveFailed); } else col.add(rec).catch(saveFailed); }
  else saveLocal('gc_history', history);
}
/* Writes many history records at once (in batches of 400) and returns how many were really saved. */
async function persistHistoryBulk(list){
  if(!list || !list.length) return 0;
  if(!dbNS){ await saveLocal('gc_history', history); return list.length; }
  if(typeof firebase==='undefined' || !firebase.firestore){ list.forEach(h=>persistHistoryEntry(h)); return list.length; }
  let saved = 0;
  for(let i=0;i<list.length;i+=400){
    const part = list.slice(i,i+400);
    try{
      const batch = firebase.firestore().batch();
      part.forEach(h=>{ const col=dbNS.collection('history'), id=histDocId(h); batch.set(id ? col.doc(id) : col.doc(), {...JSON.parse(JSON.stringify(h)), u:firebase.firestore.FieldValue.serverTimestamp()}); });
      await batch.commit(); saved += part.length;
    }catch(e){ console.warn('History batch not saved', e); saveFailed(e); }
  }
  return saved;
}
/* ===== Settings that hold COUNTS or a PLAN are merged, never overwritten (build index-33) =====
   dayLog (questions per day: new / revised) and planner (the study plan and today's counters) used to be saved as one value, so when two devices
   changed them the same day, one device's numbers replaced the other's, and a subject removed from the plan came back from the online copy.
   dayLog: every device only adds to its own counter (d[device]); a day's total is the sum, merged by taking each device's highest value.
   planner: three-way merge against what this device last saw online (base), with today's counters merged by the highest value. */
const SP_KEYS = ['dayLog','planner'];
function canon(x){ if(x===undefined) return 'u'; if(x===null || typeof x!=='object') return JSON.stringify(x); if(Array.isArray(x)) return '['+x.map(canon).join(',')+']'; return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}'; }
function dlNorm(x){ if(!x) return {b:[0,0],d:{}}; if(x.d || x.b) return {b:[(x.b&&x.b[0])||0,(x.b&&x.b[1])||0], d:x.d||{}}; return {b:[x.n||0,x.r||0], d:{}}; }   // an old day {n,r} becomes the starting amount
function dlSum(e){ let n=(e.b&&e.b[0])||0, r=(e.b&&e.b[1])||0; const d=e.d||{}; Object.keys(d).forEach(k=>{ n+=(d[k]&&d[k][0])||0; r+=(d[k]&&d[k][1])||0; }); e.n=n; e.r=r; return e; }
function dlMergeDay(a,b){
  const A=dlNorm(a), B=dlNorm(b), out={b:[Math.max(A.b[0],B.b[0]),Math.max(A.b[1],B.b[1])], d:{}};
  new Set([...Object.keys(A.d),...Object.keys(B.d)]).forEach(k=>{ const x=A.d[k]||[0,0], y=B.d[k]||[0,0]; out.d[k]=[Math.max(x[0]||0,y[0]||0), Math.max(x[1]||0,y[1]||0)]; });
  return dlSum(out);
}
function dlMerge(l,r){
  l=l||{}; r=r||{}; const out={};
  new Set([...Object.keys(l),...Object.keys(r)]).forEach(k=>{ out[k]=dlMergeDay(l[k],r[k]); });
  const keys=Object.keys(out).sort(); if(keys.length>400) keys.slice(0,keys.length-400).forEach(k=>{ delete out[k]; });
  return out;
}
function plTodayMerge(a,b){
  if(!a) return b||null; if(!b) return a;
  if(a.d!==b.d) return String(a.d)>String(b.d) ? a : b;   // the newer day
  const out={d:a.d, q:{...(b.q||{}),...(a.q||{})}, c:{}};
  new Set([...Object.keys(a.c||{}),...Object.keys(b.c||{})]).forEach(sj=>{ const x=(a.c||{})[sj]||{}, y=(b.c||{})[sj]||{}; out.c[sj]={f:Math.max(x.f||0,y.f||0), r:Math.max(x.r||0,y.r||0)}; });
  return out;
}
function plMerge3(L,R,B){
  if(!R) return L; if(!L) return R;
  const eq=(x,y)=>canon(x)===canon(y);
  if(B && eq(L,B)) return R;   // nothing changed here: take the online copy
  if(B && eq(R,B)) return L;   // nothing changed there: keep this device's
  const out={...R,...L};   // both changed: a plain setting changed here stays, one changed only there is taken
  Object.keys(R).forEach(k=>{ if(k==='subs'||k==='today') return; if(B && eq(L[k],B[k]) && !eq(R[k],B[k])) out[k]=R[k]; });
  const ls=L.subs||{}, rs=R.subs||{}, bs=(B&&B.subs)||{}, subs={};
  new Set([...Object.keys(ls),...Object.keys(rs)]).forEach(sj=>{
    const l=ls[sj], r=rs[sj], b=bs[sj];
    if(l && r) subs[sj] = (b && eq(l,b)) ? r : l;                     // edited here: ours; edited only there: theirs
    else if(l){ if(!b || !eq(l,b)) subs[sj]=l; }                      // added here, or removed there but edited here: kept; removed there, untouched here: gone
    else if(r){ if(!b || !eq(r,b)) subs[sj]=r; }                      // added there, or removed here but edited there: kept; removed here, untouched there: gone
  });
  out.subs=subs;
  ['brk','tst'].forEach(K=>{   // breaks and test days (build index-57): union by id; one removed on one device and untouched on the other is gone
    if(!(L[K]||R[K]||(B&&B[K]))) return;
    const lb=L[K]||[], rb=R[K]||[], bb=(B&&B[K])||[], m=new Map();
    lb.forEach(x=>m.set(x.id,x)); rb.forEach(x=>{ if(!m.has(x.id)) m.set(x.id,x); });
    bb.forEach(x=>{ const a=lb.find(y=>y.id===x.id), c=rb.find(y=>y.id===x.id); if(!a&&c&&eq(c,x)) m.delete(x.id); if(!c&&a&&eq(a,x)) m.delete(x.id); });
    out[K]=Array.from(m.values());
  });
  if(L.log||R.log){   // daily target log: per day and subject the highest planned and done values
    const lg={}, a0=L.log||{}, b0=R.log||{};
    new Set([...Object.keys(a0),...Object.keys(b0)]).forEach(d=>{ const a=a0[d]||{}, b=b0[d]||{}, o={}; new Set([...Object.keys(a),...Object.keys(b)]).forEach(s=>{ const x=a[s]||{}, y=b[s]||{}; o[s]={p:Math.max(x.p||0,y.p||0),d:Math.max(x.d||0,y.d||0)}; }); lg[d]=o; });
    out.log=lg; const lf=[L.logFrom,R.logFrom].filter(Boolean).sort(); if(lf.length) out.logFrom=lf[0];
  }
  out.today = (L.today==null && B && B.today!=null) ? null : plTodayMerge(L.today, R.today);   // a plan edit here asked for today's quotas to be rebuilt
  return out;
}
const SP_MERGE = { dayLog:(l,r)=>dlMerge(l,r), planner:(l,r,b)=>plMerge3(l,r,b) };
const _spBusy={}, _spAgain={};
async function spSync(k){
  if(!dbNS || !_setBase || typeof firebase==='undefined' || !firebase.firestore || !SP_MERGE[k]) return false;
  if(_spBusy[k]){ _spAgain[k]=true; return false; }
  _spBusy[k]=true; let ok=false;
  try{
    const ref=dbNS.doc('meta/settings'); let merged, base;
    const startJ=canon(settings[k]), startClone=settings[k]===undefined ? undefined : JSON.parse(JSON.stringify(settings[k]));
    try{ base = _setBase[k]===undefined ? undefined : JSON.parse(_setBase[k]); }catch(e){ base=undefined; }
    await firebase.firestore().runTransaction(async t=>{
      const sn=await t.get(ref), rem=sn.exists ? sn.data()[k] : undefined;
      merged = SP_MERGE[k](startClone, rem, base);
      if(merged===undefined || merged===null) return;
      merged = JSON.parse(JSON.stringify(merged));
      if(canon(merged)!==canon(rem)) t.set(ref,{[k]:merged},{mergeFields:[k]});   // only this setting is replaced, by a value that already holds both sides
    });
    if(merged!==undefined && merged!==null){
      if(canon(settings[k])===startJ) settings[k]=merged;
      else { settings[k]=SP_MERGE[k](settings[k], merged, startClone); _spAgain[k]=true; }   // changed again while saving: merged once more, saved again
      _setBase[k]=JSON.stringify(merged);
      try{ localStorage.setItem('gc_settings_cache', JSON.stringify(settings)); }catch(e){}
    }
    ok=true;
  }catch(e){}
  _spBusy[k]=false; if(_spAgain[k]){ _spAgain[k]=false; spSync(k).catch(()=>{}); }
  return ok;
}
/* After the online settings were read afresh: counts this device had not saved yet are not thrown away */
function keepLocalSp(prev){
  try{
    if(prev && prev.dayLog) settings.dayLog=dlMerge(prev.dayLog, settings.dayLog||{});
    if(prev && prev.planner && prev.planner.today && settings.planner) settings.planner.today=plTodayMerge(prev.planner.today, settings.planner.today);
  }catch(e){}
}
let _setBase=null, _setRead=false;   // _setRead: the online settings were read successfully in this session (even if the document did not exist yet)   // each setting as the online copy last held it (JSON text), so only real changes are written
function setBaseFrom(o){ _setBase={}; Object.keys(o||{}).forEach(k=>{ try{ _setBase[k]=JSON.stringify(o[k]); }catch(e){} }); try{ localStorage.setItem('gc_settings_sig', setSig(o)); }catch(e){} }   // what was just read is not a change made here
/* ===== Progress merge for restore and for combining devices (build index-36) =====
   Same rules as everywhere else (mergeProg): flags follow the newer flag stamp, attempts, attempt history and smart values follow the higher attempt count.
   Added: a flag that was never stamped on either side is not dropped, and a newer flag change brings its review schedule when the attempts are not fewer. */
function mergeProgKeep(a,p){
  const m=mergeProg(a,p);
  if(!(a[3]>0) && !(p[3]>0)){ if(p[0] && !m[0]) m[0]=1; if(p[1] && !m[1]) m[1]=1; }
  if((p[3]||0)>(a[3]||0) && (p[2]||0)>=(a[2]||0)) m[7]=srClean(p[7]);
  return m;
}
/* pairs = [[question in the app (or waiting to be added), record from the backup]]. Returns how many questions changed. */
function restoreProgressInto(pairs){
  const inBank=new Set(bank); let n=0;
  (pairs||[]).forEach(([l,r])=>{
    try{
      const a=progOf(l), before=canon(a);
      applyProg(l, mergeProgKeep(a, progOf(r)));
      if(canon(progOf(l))!==before){ n++; if(inBank.has(l)) persistQuestion(l); }
    }catch(e){}
  });
  return n;
}
/* ===== Settings date (build index-36) =====
   settings.sAt = when a person last changed a setting here or on another device. Not counted as a change: the backup time stamps, and dayLog / planner
   (they merge by themselves). A restore compares it with the date of the backup and keeps the more recent value of each setting. */
const SET_VOL = ['sAt','lastBackupAt','lastFullAt'];
function setSig(o){ const c={}; Object.keys(o||{}).forEach(k=>{ if(SET_VOL.indexOf(k)<0 && SP_KEYS.indexOf(k)<0 && o[k]!==undefined) c[k]=o[k]; }); return canon(c); }
function setSigSave(){ try{ localStorage.setItem('gc_settings_sig', setSig(settings)); }catch(e){} }
/* bs = settings from a backup (or from this device before it signed in); exportedAt = the date of that backup (used when the settings carry no date of their own).
   Key by key: only on one side -> kept; same -> kept; one side empty -> the other; different -> the more recent side. The day counts are added together, not replaced. */
function mergeRestoredSettings(bs, exportedAt){
  const L=settings||{}, B=bs||{};
  const bAt=(typeof B.sAt==='number' && B.sAt>0) ? B.sAt : (Date.parse(exportedAt||'')||0);
  const lAt=(typeof L.sAt==='number' && L.sAt>0) ? L.sAt : 0, bNew=bAt>lAt;
  const blank=v=>v===undefined||v===null||v===''||(Array.isArray(v)&&!v.length)||(typeof v==='object'&&!Array.isArray(v)&&!Object.keys(v).length);
  const out={};
  new Set([...Object.keys(L),...Object.keys(B)]).forEach(k=>{
    const lv=L[k], bv=B[k];
    if(k==='sAt'){ const m=Math.max(lAt,(typeof B.sAt==='number'&&B.sAt>0)?B.sAt:0); if(m>0) out.sAt=m; return; }
    if(k==='lastFullAt'){ if(lv!==undefined) out[k]=lv; return; }
    if(k==='lastBackupAt'){ const a=Date.parse(lv||'')||0, b=Date.parse(bv||'')||0; if(a||b) out[k]=(a>=b)?lv:bv; return; }
    if(k==='dayLog'){ try{ out[k]=dlMerge(lv,bv); }catch(e){ out[k]=(lv!==undefined)?lv:bv; } return; }
    if(k==='notSim'){ out[k]=[...new Set([...(Array.isArray(lv)?lv:[]),...(Array.isArray(bv)?bv:[])])]; return; }
    if(k==='histDel'){ out[k]={...((bv&&typeof bv==='object')?bv:{}),...((lv&&typeof lv==='object')?lv:{})}; return; }
    if(k==='tpos'){ const m={...(bv||{})}; Object.entries(lv||{}).forEach(([kk,v])=>{ const o=m[kk]; if(!o || !v || o.b!==v.b || v.p<o.p) m[kk]=v; }); out[k]=m; return; }
    if(bv===undefined){ out[k]=lv; return; }
    if(lv===undefined){ out[k]=bv; return; }
    if(canon(lv)===canon(bv)){ out[k]=lv; return; }
    if(blank(lv)){ out[k]=bv; return; }
    if(blank(bv)){ out[k]=lv; return; }
    out[k]=bNew ? bv : lv;
  });
  if(out.target===undefined) out.target=500;
  if(out.examDate===undefined) out.examDate=null;
  return out;
}
function persistSettings(){
  try{ const ps=localStorage.getItem('gc_settings_sig'), cs=setSig(settings); if(ps!==null && ps!==cs && !_prefApply) settings.sAt=Date.now(); localStorage.setItem('gc_settings_sig', cs); }catch(e){}   // a real change of a setting: date it
  try{ localStorage.setItem('gc_settings_cache', JSON.stringify(settings)); }catch(e){}
  if(!dbNS){ saveLocal('gc_settings', settings); return; }
  if(!_setBase && !_setRead) return;   // the online settings could not be read this session (offline or failed start): a full write now would replace newer settings from another device. They stay in this device's copy; the next successful load reads the online ones.
  if(!_setBase || typeof firebase==='undefined' || !firebase.firestore || !firebase.firestore.FieldValue){ dbNS.doc('meta/settings').set(settings).catch(saveFailed); return; }
  const FV=firebase.firestore.FieldValue, diff={}, sent={}; let n=0;
  const sp=[];
  Object.keys(settings).forEach(k=>{ if(settings[k]===undefined) return; let j; try{ j=JSON.stringify(settings[k]); }catch(e){ return; } if(SP_KEYS.indexOf(k)>=0){ if(_setBase[k]!==j) sp.push(k); return; } if(_setBase[k]!==j){ diff[k]=settings[k]; sent[k]=j; n++; } });
  Object.keys(_setBase).forEach(k=>{ if(SP_KEYS.indexOf(k)>=0) return; if(settings[k]===undefined){ diff[k]=FV.delete(); sent[k]=null; n++; } });
  sp.forEach(k=>{ spSync(k).catch(()=>{}); });   // counts and the plan are merged with the online copy, not overwritten
  if(!n) return;
  dbNS.doc('meta/settings').set(diff,{merge:true}).then(()=>{ Object.keys(sent).forEach(k=>{ if(sent[k]===null) delete _setBase[k]; else _setBase[k]=sent[k]; }); }).catch(saveFailed);
}
/* Another device may have changed a setting since this one loaded. Anything changed there and not here is taken over; if both changed the same setting, this device's value stays and is saved. */
async function settingsPull(){
  if(!dbNS || !_setBase) return;
  const s=await dbNS.doc('meta/settings').get(); if(!s.exists) return;
  const c={target:500,examDate:null,...s.data()}; let took=false, kept=false;
  Object.keys(c).forEach(k=>{
    if(SP_KEYS.indexOf(k)>=0) return;   // merged by spSync below
    let cj; try{ cj=JSON.stringify(c[k]); }catch(e){ return; }
    const bj=_setBase[k]; if(bj===cj) return;
    let lj; try{ lj=JSON.stringify(settings[k]); }catch(e){ lj=undefined; }
    if(lj===bj || lj===cj){ if(lj!==cj){ settings[k]=c[k]; took=true; } _setBase[k]=cj; }
    else if(k==='notSim'){ settings.notSim=[...new Set([...(Array.isArray(c.notSim)?c.notSim:[]),...(Array.isArray(settings.notSim)?settings.notSim:[])])]; _setBase.notSim=cj; kept=true; }
    else if(k==='histDel'){ settings.histDel={...(c.histDel||{}),...(settings.histDel||{})}; _setBase.histDel=cj; kept=true; }
    else if(k==='tpos'){ const m={...(c.tpos||{})}; Object.entries(settings.tpos||{}).forEach(([kk,v])=>{ const o=m[kk]; if(!o || !v || o.b!==v.b || v.p<o.p) m[kk]=v; }); settings.tpos=m; _setBase.tpos=cj; kept=true; }
    else { _setBase[k]=cj; kept=true; }
  });
  if(took){ try{ localStorage.setItem('gc_settings_cache', JSON.stringify(settings)); applyTheme(); }catch(e){} if(!kept) setSigSave(); }
  if(took || kept){ try{ syncPrefsFromSettings(); }catch(e){} }
  if(kept) persistSettings();
  for(const k of SP_KEYS){ try{ await spSync(k); }catch(e){} }
}
async function loadFromLocal(){
  try{
    await idbOpen();
    useIdb = true;
    let qs = await loadBankLocal(), h = await idbGet('gc_history'), s = await idbGet('gc_settings');
    if(!qs.length){
      let old = await idbGet('gc_bank');            // V3 kept the whole bank as one value: split it into records once
      if(!(old && old.length)){ const lb = loadLS('gc_bank', null); if(lb && lb.length) old = lb; }
      if(old && old.length){ await idbQ(old); qs = old; await idbSet('gc_bank', null); await idbSet('gc_lx_v', LX_V); }
    }
    if(h===undefined){ const lh = loadLS('gc_history', null); if(lh){ h = lh; await idbSet('gc_history', h); } }
    if(s===undefined){ const ls = loadLS('gc_settings', null); if(ls){ s = ls; await idbSet('gc_settings', s); } }
    bank = qs; history = dedupeHistoryList(h || []); if(h && history.length<h.length){ try{ await idbSet('gc_history', history); }catch(e){} } settings = s || {target:500, examDate:null};
    tombs = (await idbGet('gc_tombs')) || {}; conflicts = (await idbGet('gc_conflicts')) || [];
    bank.forEach(q=>{ if(q.u===undefined){ q.u=0; q.s=0; q.cs=csig(q); q.ss=ssig(q); } });
    try{ if(navigator.storage && navigator.storage.persist) navigator.storage.persist(); }catch(e){}
  }catch(e){
    useIdb = false;
    try{ logIssue('storage-idb-unavailable', errBrief(e), String(e&&e.name)); }catch(x){}
    bank = loadLS('gc_bank', []);
    history = loadLS('gc_history', []);
    settings = loadLS('gc_settings', {target:500, examDate:null});
  }
}
async function migrateIntoBatches(items){
  bank = [];
  openBatchId = null;
  for(let i=0;i<items.length;i+=BATCH_SIZE){
    const chunk = items.slice(i, i+BATCH_SIZE).map(q=>({...q}));
    const bid = 'b'+Date.now().toString(36)+Math.random().toString(36).slice(2,7)+'_'+i;
    chunk.forEach(q=>{ q._batchId=bid; bank.push(q); });
    await dbNS.collection('qbatches').doc(bid).set({items:chunk.map(stripInternal),u:firebase.firestore.FieldValue.serverTimestamp()}).catch(()=>{});
  }
  if(bank.length){
    const lastBid = bank[bank.length-1]._batchId;
    if(bank.filter(q=>q._batchId===lastBid).length < BATCH_SIZE) openBatchId = lastBid;
  }
}
var _lastU = null, _lastHist = '', _lastHU = 0, _lastFull = 0;   // cursors for "load only what changed since last time"
/* ===== Device copy of the cloud bank: opens fast, then asks the cloud only what changed =====
   Safe by design: it is disposable (any doubt = throw it away and load from the cloud), tied to one account, thrown away on sign-out,
   and never written when the device is short on space (the app needs about 3x the copy's size free), so it can never push a phone into "storage full".
   v3: one small record per question (stores "cq" and "ch"), written a slice at a time. v2 kept the whole bank as ONE value (about 100 MB at 50,000 questions),
   which froze the app while it was written and could crash a phone. It is now used for every online account, not only Google sign-ins:
   without it, every app start read the whole bank again (about 1,700 reads of the 50,000 allowed per day for the whole project). */
const CACHE_V = 3;
const CC_META = 'gc_cc_meta';
let _cacheT = null, _cacheFullPending = false, _cacheQ = Promise.resolve();
const _ccBatches = new Map(), _ccPut = new Map(), _ccHist = new Map();   // changes since the device copy was last written
const cacheEligible = () => !!(fbUid && dbNS && !(loadLS('gc_cache_off',0)>Date.now()));
/* How long the device copy is trusted before one full reload. The full reload is what notices a batch removed from another device. */
function tombOk(){ try{ return localStorage.getItem('gc_tomb_ok')==='1'; }catch(e){ return false; } }
function fullEvery(n){ const big=(n||bank.length)>=5000; return syncAccount ? (tombOk() ? (big?14:7) : (big?3:1))*864e5 : 7*864e5; }   // removed batches are announced in 'qtomb' once that works for this account: the full reload is then only a safety net
async function tombWrite(bid){ try{ await dbNS.collection('qtomb').doc(String(bid)).set({u:firebase.firestore.FieldValue.serverTimestamp()}); }catch(e){ try{ localStorage.removeItem('gc_tomb_ok'); }catch(x){} } }
async function tombProbe(){   // once per device: can this account write and read 'qtomb'? If not, the daily full reload stays
  try{ if(!dbNS || typeof firebase==='undefined' || tombOk()) return;
    await dbNS.collection('qtomb').doc('_probe').set({u:firebase.firestore.FieldValue.serverTimestamp()});
    await dbNS.collection('qtomb').where('u','>',firebase.firestore.Timestamp.fromMillis(0)).limit(1).get();
    localStorage.setItem('gc_tomb_ok','1');
  }catch(e){}
}
function cacheDrop(){
  try{ localStorage.removeItem('gc_boot'); }catch(e){}   // a different account or a rebuilt copy: the saved Home numbers are not valid any more
  _cacheFullPending=false; _ccBatches.clear(); _ccPut.clear(); _ccHist.clear();
  return _cacheQ = _cacheQ.then(()=>idbRun([IDB_STORE,IDB_CQ,IDB_CH,IDB_LC,IDB_TX],st=>{ st[IDB_STORE].delete(CC_META); st[IDB_STORE].delete('gc_cloudcache'); st[IDB_CQ].clear(); st[IDB_CH].clear(); st[IDB_LC].clear(); st[IDB_TX].clear(); })).catch(()=>{});
}
function cacheSoon(full){ if(full) _cacheFullPending=true; clearTimeout(_cacheT); _cacheT = setTimeout(()=>{ (window.requestIdleCallback||(fn=>fn()))(()=>{ cacheSave(); }); }, 4000); }
function cacheNow(){ clearTimeout(_cacheT); return cacheSave(); }
function cacheSave(){ return _cacheQ = _cacheQ.then(cacheSaveNow).catch(()=>{}); }
/* A batch that no longer exists online: its questions leave the device copy straight away, so they cannot come back at the next start. */
function cacheBatchGone(bid){ if(!cacheEligible()) return; _ccBatches.set(bid,[]); cacheNow(); }
async function cacheSaveNow(){
  try{
    if(!cacheEligible()) return;
    if(_cacheFullPending){
      _cacheFullPending=false;
      if(!bank.length) return;
      if(navigator.storage && navigator.storage.estimate){
        const e = await navigator.storage.estimate(), free = (e.quota||0)-(e.usage||0);
        const smp = bank.slice(0,40), per = JSON.stringify(smp).length/Math.max(1,smp.length), need = per*bank.length*1.5;
        if(!free || need*3 > free) return;   // not enough room to be comfortable: skip the copy, the app simply loads from the cloud as before
      } else return;
      _ccBatches.clear(); _ccPut.clear(); _ccHist.clear();
      const snapB = bank.slice(), snapH = history.slice(), meta0 = {v:CACHE_V, uid:fbUid, full:_lastFull, lastU:_lastU, lastP:_lastP, lastHist:_lastHist, lastHU:_lastHU, psv:_psVer};
      await idbRun([IDB_STORE,IDB_CQ,IDB_CH,IDB_LC],st=>{ st[IDB_STORE].put({...meta0, ok:false}, CC_META); st[IDB_STORE].delete('gc_cloudcache'); st[IDB_CQ].clear(); st[IDB_CH].clear(); st[IDB_LC].clear(); });   // "not finished" until the last line below
      for(let i=0;i<snapB.length;i+=600){
        const part = snapB.slice(i,i+600);
        await idbRun([IDB_LC],st=>{ part.forEach(q=>{ st[IDB_LC].put(lightRec(q)); }); });
        await _tick();   // the page stays responsive between slices
      }
      await idbRun([IDB_CH],st=>{ snapH.forEach(h=>st[IDB_CH].put(h, HK(h))); });
      await idbRun([IDB_STORE],st=>{ st[IDB_STORE].put({...meta0, ok:true, n:snapB.length, lx:LX_V}, CC_META); });
      try{ await leanifyBank(); }catch(e){}   // the copy is complete: from now on only small records stay in memory
      return;
    }
    if(!_ccBatches.size && !_ccPut.size && !_ccHist.size) return;
    const bs=[..._ccBatches], ps=[..._ccPut.values()], hs=[..._ccHist];
    _ccBatches.clear(); _ccPut.clear(); _ccHist.clear();
    const m = await idbGet(CC_META);
    if(!m || !m.ok || m.uid!==fbUid || m.v!==CACHE_V) return;   // no complete copy to extend: the next full load writes a new one
    const inBs = new Set(bs.map(x=>x[0])), psOk = ps.filter(q=>!inBs.has(q._batchId));   // a changed batch brings its own questions
    const cqNewRecs=[];
    await idbRun([IDB_STORE,IDB_CQ,IDB_CH,IDB_LC],st=>{
      const lc=st[IDB_LC], idx=lc.index('bid');
      const putQ=q=>{ lc.put(lightRec(q)); if(!LEAN.has(q) && typeof q.text==='string') cqNewRecs.push(cqRec(q,q._cc)); };
      const putAll=()=>{
        bs.forEach(([bid,members])=>members.forEach(putQ));
        psOk.forEach(putQ);
        hs.forEach(([k,h])=>st[IDB_CH].put(h,k));
        const cr=lc.count();
        cr.onsuccess=()=>{ st[IDB_STORE].put({...m, ok:true, n:cr.result, lastU:_lastU, lastP:_lastP, lastHist:_lastHist, lastHU:_lastHU, psv:_psVer}, CC_META); };
      };
      let left=bs.length;
      if(!left) putAll();
      else bs.forEach(([bid])=>{ const rq=idx.openKeyCursor(IDBKeyRange.only(bid)); rq.onsuccess=()=>{ const c=rq.result; if(c){ lc.delete(c.primaryKey); c.continue(); } else if(--left===0) putAll(); }; });
    });
    cqWrite(cqNewRecs);
    try{ bs.forEach(([b,ms])=>qLeanify(ms)); qLeanify(psOk); }catch(x){}   // changed batches that came in full leave memory again
  }catch(e){ cacheDrop(); saveLS('gc_cache_off',Date.now()+30*864e5); }   // any write problem: remove the copy and do not try again for a month
}
async function loadCloudFast(){
  let m = null, qs = null, hs = null;
  try{ m = await idbGet(CC_META); }catch(e){ m = null; }
  let good = !!(m && m.v===CACHE_V && m.ok && m.uid===fbUid && m.n>0 && (Date.now()-(m.full||0)) < fullEvery(m.n));
  if(good){
    try{
      let leanOk=false;
      if(LEAN_OK){
        try{
          const nlc=await idbCount(IDB_LC);
          if(m.lx===LX_V && nlc===m.n) qs = await idbAllChunked(IDB_LC, 4000, null, recToLean);
          else {   // first start with this version (or the index is out of step): the small records are made once from the device copy, a slice at a time
            const ncq=await idbCount(IDB_CQ); if(ncq!==m.n) throw new Error('device copy incomplete');
            qs = await rebuildLight(IDB_CQ, IDB_LC, leanProgress(ncq));
            await idbRun([IDB_STORE],st=>{ st[IDB_STORE].put({...m, lx:LX_V}, CC_META); }); m.lx=LX_V;
          }
          LEAN_ACTIVE=true; leanOk=true; await leanLoadVocab();
        }catch(e){ qs=null; LEAN_ACTIVE=false; try{ logIssue('lean-load-failed', errBrief(e), 'cl'); }catch(x){} }
      }
      if(!leanOk) qs = await idbAllChunked(IDB_CQ, 4000);
      hs = await idbGetAllValues(IDB_CH);
    }catch(e){ good=false; }
    if(good && (!qs || qs.length!==m.n || !qs[0] || !qs[0].id)) good=false;   // the copy must be complete, or it is not used
  }
  if(!good){ cacheDrop(); return loadFromDb(); }
  if(LEAN_ACTIVE) cqCleanup();
  bank = qs; { const hb=hs.length; history = dedupeHistoryList(hs); window.__histHadDup = history.length<hb; }
  _lastU = m.lastU||0; _lastP = m.lastP||0; _lastHist = m.lastHist||''; _lastHU = m.lastHU||0; _lastFull = m.full; openBatchId = null; _openStat = {bid:null, n:0, bytes:0};
  if(!syncAccount){   // one device: keep filling a batch that still has room, so no tiny batch is started every session
    const cnt={}; bank.forEach(q=>{ cnt[q._batchId]=(cnt[q._batchId]||0)+1; });
    openBatchId = Object.keys(cnt).find(b=>cnt[b]<BATCH_SIZE) || null;
  }
  try{ renderHomeQuick(); }catch(e){}
  try{ navRestore(); }catch(e){}                      // the page, sub-page and scroll position from before the reload (gc_nav)
  try{ anRestoreView().catch(()=>{}); }catch(e){}   // Detailed analysis was open when the app was closed: open it again (see anRestoreView)
  // the bank and history are in memory now: Home does not wait for the online reads below
  let psOk = true;
  try{ const s = await dbNS.doc('meta/settings').get(); _setRead=true; if(s.exists){ const _prev=settings; settings = {target:500, examDate:null, ...s.data()}; setBaseFrom(settings); keepLocalSp(_prev); try{ syncPrefsFromSettings(); }catch(e){} } }catch(e){}
  try{ const pm = await dbNS.doc('meta/psplit').get(); _psReady = pm.exists; _psVer = pm.exists ? ((pm.data()||{}).v||1) : 0; }
  catch(e){ _psVer = m.psv||0; _psReady = _psVer>0; psOk = false; }   // offline: keep the mode the copy was made in, and do not start a migration
  try{ await loadDelta(); }catch(e){}
  psAfter(psOk);   // offline or slow: the saved copy is used as it is
  if(window.__histHadDup){ window.__histHadDup=false; purgeHistoryDuplicates().catch(()=>{}); }
}
async function cqCleanup(){ try{ if(await idbCount(IDB_CQ)===0) return; if(await idbCount(IDB_OB)>0) return; await idbRun([IDB_CQ],st=>{ st[IDB_CQ].clear(); }); }catch(e){} }
async function loadDelta(){
  const ts = firebase.firestore.Timestamp.fromMillis(Math.max(0,(_lastU||0)-5)*1000), tsP = firebase.firestore.Timestamp.fromMillis(Math.max(0,(_lastP||0)-5)*1000);   // a few seconds of overlap, so nothing slips between two reads
  const tsH = firebase.firestore.Timestamp.fromMillis(Math.max(0,(_lastHU||0)-5)*1000);   // history is also asked by WRITE time: a test finished offline on another device has an older date than the newest one here and was missed by the date cursor alone
  const [qs,hs,ps,tb,hu] = await Promise.all([ dbNS.collection('qbatches').where('u','>',ts).get(), dbNS.collection('history').where('date','>',_lastHist).get(), _psReady ? dbNS.collection('qprog').where('u','>',tsP).get() : null,
    tombOk() ? dbNS.collection('qtomb').where('u','>',ts).get().catch(()=>{ try{ localStorage.removeItem('gc_tomb_ok'); }catch(e){} return null; }) : null,
    dbNS.collection('history').where('u','>',tsH).get().catch(()=>null) ]);
  const changed = new Map();
  qs.docs.forEach(d=>{
    const bid=d.id, data=d.data()||{}; if(data.u && data.u.seconds>_lastU) _lastU=data.u.seconds;
    if(pendB(bid)) return;   // this device has newer unsaved changes in that batch: keep them
    changed.set(bid,data);
  });
  if(tb){   // batches removed on another device: their questions leave this one (a batch that was recreated afterwards comes back through 'changed' below)
    const gone=new Set(); tb.docs.forEach(d=>{ const x=d.data()||{}; if(x.u && x.u.seconds>_lastU) _lastU=x.u.seconds; if(d.id!=='_probe' && !pendB(d.id) && !changed.has(d.id)) gone.add(d.id); });
    if(gone.size){ bank = bank.filter(q=>!gone.has(q._batchId)); gone.forEach(b=>_ccBatches.set(b,[])); }
  }
  if(changed.size){   // all changed batches are swapped in ONE pass over the bank (one pass per batch was 50,000 x batches steps)
    const olds=new Map();
    for(let i=0;i<bank.length;i++){ const q=bank[i]; if(changed.has(q._batchId)){ let m=olds.get(q._batchId); if(!m){ m=new Map(); olds.set(q._batchId,m); } m.set(q.id,q); } }
    bank = bank.filter(q=>!changed.has(q._batchId));
    changed.forEach((data,bid)=>{
      const om=olds.get(bid)||new Map(), members=[];
      (data.items||[]).forEach(it=>{ const nq={...it,_batchId:bid}, o=om.get(it.id); if(o && _psReady) PROG_DROP.forEach(k=>{ if(o[k]!==undefined) nq[k]=o[k]; }); bank.push(nq); members.push(nq); if(_psReady) _cs.set(nq.id,csig(nq)); });
      _ccBatches.set(bid,members);
    });
  }
  if(ps){ const byId=new Map(); for(let i=0;i<bank.length;i++) byId.set(bank[i].id,bank[i]);
    ps.docs.forEach(d=>{ const x=d.data()||{}; if(x.u && x.u.seconds>_lastP) _lastP=x.u.seconds;
      Object.entries(x.m||{}).forEach(([id,p])=>{ if(pendP(id)) return; const q=byId.get(id); if(q){ applyProg(q, mergeProg(p, progOf(q))); _ccPut.set(id,q); } }); }); }
  const have = new Set(history.map(h=>h.date));
  const hDocs = hs.docs.concat(hu ? hu.docs : []); let hNew = 0;
  hDocs.forEach(d=>{ const h=d.data(); if(h && h.u && h.u.seconds>_lastHU) _lastHU=h.u.seconds; if(h) delete h.u; if(!h) return; if(String(h.date||'')>_lastHist) _lastHist=String(h.date); if(!have.has(h.date) && !histIsDeleted(h)){ history.push(h); have.add(h.date); _ccHist.set(HK(h),h); hNew++; } });
  if(qs.docs.length||hNew||(ps&&ps.docs.length)) cacheSoon();
}
async function loadFromDb(){
  const nb = []; let mxU = 0;
  const histP = dbNS.collection('history').get();
  histP.catch(()=>{});   // read together with the batches; a failure is raised below
  await fsPaged('qbatches', 150, docs=>{   // 150 batches at a time (about 9 MB), not one reply of 100 MB
    const _cqPage=[]; docs.forEach(d=>{ const data=d.data()||{}; if(data.u && data.u.seconds>mxU) mxU=data.u.seconds; (data.items||[]).forEach(item=>{ const q={...item,_batchId:d.id}; if(LEAN_OK && _psOn()){ try{ const v=_leanVocab||(_leanVocab=new Set()); const g=t=>{ const m=String(t||'').toLowerCase().match(/[a-z]{3,}/g); if(m) m.forEach(w=>v.add(w)); }; g(q.text); (q.options||[]).forEach(o=>g(o&&o.text)); qDerive(q); if(typeof q.text==='string') _cqPage.push(cqRec(q,q._cc)); qEvict(q); }catch(e){} } nb.push(q); }); }); cqWrite(_cqPage);
  });
  const hSnap = await histP;
  bank = nb; LEAN_ACTIVE=!!(LEAN_OK && _psOn() && nb.length && LEAN.has(nb[0])); _hyd.clear();   // full questions (they become small records again once the device copy has been written)
  const batchCounts = {};
  bank.forEach(q=>{ batchCounts[q._batchId]=(batchCounts[q._batchId]||0)+1; });
  const withRoom = Object.keys(batchCounts).find(bid=>batchCounts[bid]<BATCH_SIZE);
  openBatchId = syncAccount ? null : (withRoom || null);   // synced accounts: every session starts its own batch, so two devices never overwrite each other's new questions
  _openStat = {bid:null, n:0, bytes:0};
  { const seenH=new Set(), extra=[]; history=[]; hSnap.docs.forEach(d=>{ const h=d.data(); if(h && h.u){ if(h.u.seconds>_lastHU) _lastHU=h.u.seconds; delete h.u; } if(h && h.date){ const k=HK(h); if(seenH.has(k)){ extra.push(d.ref); return; } seenH.add(k); } history.push(h); }); extra.forEach(r=>r.delete().catch(()=>{})); }   // copies saved by older versions are dropped (and deleted) here
  _lastU = mxU;
  _lastHist = history.reduce((m,h)=>String(h.date||'')>m?String(h.date):m,'');
  _lastFull = Date.now();
  try{ tombProbe(); }catch(e){}
  try{
    const sSnap = await dbNS.doc('meta/settings').get(); _setRead=true;
    if(sSnap.exists){ const _prev=settings; settings = {target:500, examDate:null, ...sSnap.data()}; setBaseFrom(settings); keepLocalSp(_prev); try{ syncPrefsFromSettings(); }catch(e){} }
  }catch(e){}
  if(bank.length===0){
    // migrate from the old one-document-per-question layout, if any, then reclaim that capacity
    let legacySnap = null;
    try{ legacySnap = await dbNS.collection('questions').get(); }catch(e){}
    if(legacySnap && legacySnap.docs.length){
      const legacyItems = legacySnap.docs.map(d=>({id:d.id, ...d.data()}));
      await migrateIntoBatches(legacyItems);
      legacySnap.docs.forEach(d=>dbNS.collection('questions').doc(d.id).delete().catch(()=>{}));
    } else {
      const localBank = loadLS('gc_bank', []);
      if(localBank.length) await migrateIntoBatches(localBank);
    }
    const localHist = loadLS('gc_history', []);
    if(history.length===0 && localHist.length){ history = localHist; await Promise.all(localHist.map(h=>{ const col=dbNS.collection('history'), id=histDocId(h); return (id ? col.doc(id).set(h) : col.add(h)).catch(()=>{}); })); }
  } else {
    try{
      const mSnap = await dbNS.doc('meta/state').get();
      if(mSnap.exists && mSnap.data().weak && mSnap.data().weak.length){
        const legacy = mSnap.data().weak;
        bank.forEach(q=>{ if(legacy.includes(q.id) && !q.flagged){ q.flagged=true; persistQuestion(q); } });
      }
    }catch(e){}
  }
  await psLoad();
  cacheSoon(true);
}
/* The old format kept the whole bank in the browser's localStorage (only about 5 MB is allowed there). After the move to the new storage that old copy was never removed,
   so it kept using most of that allowance. It is removed ONLY when every question in it is already in the live bank AND really saved in the new storage
   (this device's IndexedDB, or the online database). If even one is missing, it is kept untouched. The same rule applies to the old history copy. */
async function cleanLegacyCopy(){
  if(!(useIdb || dbNS) || !bank.length) return null;
  const res={at:Date.now(), bank:0, history:0, kept:0, bytes:0};
  let raw=null; try{ raw=localStorage.getItem('gc_bank'); }catch(e){}
  if(raw){
    let old=null; try{ old=JSON.parse(raw); }catch(e){}
    if(Array.isArray(old)){
      const live=new Set(bank.map(q=>q.id)); let stored=live;
      if(!dbNS && useIdb){ try{ stored=new Set(await idbIds(IDB_Q)); }catch(e){ stored=null; } }   // device storage: confirm they are really saved there, not only in memory
      const gone = id => !!(tombs && tombs[id]);    // deleted on purpose: nothing to keep
      const missing=old.filter(q=>!q || (!gone(q.id) && (!live.has(q.id) || !stored || !stored.has(q.id)))).length;
      if(missing===0){ res.bytes+=raw.length; res.bank=old.length; try{ localStorage.removeItem('gc_bank'); }catch(e){} } else res.kept+=missing;
    } else res.kept+=1;
  }
  let hraw=null; try{ hraw=localStorage.getItem('gc_history'); }catch(e){}
  if(hraw){
    let old=null; try{ old=JSON.parse(hraw); }catch(e){}
    if(Array.isArray(old)){
      const have=new Set(history.map(HK)); const missing=old.filter(h=>!h || !have.has(HK(h))).length;
      if(missing===0){ res.bytes+=hraw.length; res.history=old.length; try{ localStorage.removeItem('gc_history'); }catch(e){} } else res.kept+=missing;
    } else res.kept+=1;
  }
  if(res.bank || res.history || res.kept){ try{ localStorage.setItem('gc_legacy_clean',JSON.stringify(res)); }catch(e){} }
  try{ refreshStorageSheet(); }catch(e){}
  return res;
}
/* Read-only summary shown at the bottom of Backup & storage */
async function fillStorageCheck(){
  const el=document.getElementById('stCheck'); if(!el) return;
  const mb=n=>(n/1048576).toFixed(n<1048576*10?1:0)+' MB';
  const act=bank.filter(q=>!q.arch).length, arc=bank.length-act, L=[];
  L.push('Questions: <b>'+fmtN(act)+'</b>'+(arc?' \u00B7 '+fmtN(arc)+' archived':''));
  try{ if(navigator.storage && navigator.storage.estimate){ const e=await navigator.storage.estimate(); if(e && e.usage!=null) L.push('On this device: <b>'+mb(e.usage)+'</b>'); } }catch(e){}
  let ls=0; try{ for(const k of Object.keys(localStorage)) ls+=k.length+(localStorage.getItem(k)||'').length; }catch(e){}
  if(ls>4*1048576) L.push('Old browser storage is nearly full ('+mb(ls)+' of about 5 MB)');
  el.innerHTML = L.map(x=>'<div>'+x+'</div>').join('');
}
function localStatusMsg(){ return useIdb ? 'idb' : 'local'; }
let storageMode = 'local';
async function initApp(){
  try{ const sc=JSON.parse(localStorage.getItem('gc_settings_cache')||'null'); if(sc && typeof sc==='object'){ settings={...settings,...sc}; applyTheme(); } }catch(e){}
  try{ navEarly(); }catch(e){}    // the page you were on is shown at once (its content follows when the data is in)
  try{ bootPaint(); }catch(e){}   // Home numbers from the last session (gc_boot), shown at once, before sign-in and the question bank have loaded
  try{ dbNS = (typeof claude!=='undefined' && claude.use) ? await claude.use('db') : null; }catch(e){ dbNS = null; }
  if(dbNS){
    try{ await loadFromDb(); storageMode = 'account'; }
    catch(e){ dbNS=null; await loadFromLocal(); storageMode = localStatusMsg(); }
  } else {
    dbNS = await initFirebase();
    poolLoadCache();
    if(dbNS){ pingVisit(); setTimeout(poolSync,1500); }
    if(dbNS){
      try{ await loadCloudFast(); storageMode = 'cloud'; _lastCloudLoad = Date.now(); await finishPendingMerge(); try{ await obReplay(); }catch(e){} }
      catch(e){ dbNS=null; await loadFromLocal(); storageMode = localStatusMsg(); }
    } else { await loadFromLocal(); storageMode = localStatusMsg(); }
  }
  if(storageMode==='cloud') HYD_CAP=Math.min(HYD_CAP,(navigator.deviceMemory && navigator.deviceMemory<=2)?200:400);
  try{ if(localStorage.getItem('gc_settings_sig')===null) setSigSave(); }catch(e){}   // from here on a changed setting is dated (settings.sAt)
  const sb = document.getElementById('storageBtn'); if(sb) sb.classList.toggle('storage-connected', storageMode==='cloud');
  applyTheme();
  if(window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', ()=>{ if(themePref()==='auto') applyTheme(); });
  if(dbNS){ try{ const t=loadLS('gc_tombs',null); if(t && typeof t==='object') tombs={...t,...tombs}; }catch(e){} }   // deletions remembered on this device (online-account mode)
  await restoreBackupHandle();
  try{ dirty = new Set((await idbGet('gc_dirty'))||[]); }catch(e){}
  try{ notes=(useIdb?await idbGet('gc_notes'):loadLS('gc_notes',null))||[]; }catch(e){ notes=loadLS('gc_notes',[]); } refreshNotesBtn(); notesCloudSoon(1200);
  try{ opIdxLoad(); setTimeout(()=>{ opCloudSync(true).catch(()=>{}); seenCloudSync(true).catch(()=>{}); },3500); }catch(e){}
  initSuggest(); backupSince(); ['pdfStatus','parseMsg','exportStatus'].forEach(addStatusClose);
  try{ const ss=await loadSavedSession(); if(ss && bank.length && !session) askResumeTest(ss); }catch(e){}
  document.addEventListener('visibilitychange',()=>{ if(document.hidden && dirty.size) performBackup('auto'); else if(!document.hidden && syncAccount && Date.now()-_lastCloudLoad>120000) refreshFromCloud(false); });
  try{ srEnsure(); }catch(e){}
  renderBank();
  try{ navRestore(); }catch(e){}                      // same, when the early call above did not run
  try{ anRestoreView().catch(()=>{}); }catch(e){}   // same, when the early call above had nothing loaded yet
  try{ navRefresh(); }catch(e){}
  checkBackupReminder();
  noticeRun();   // start-up notices now, as soon as everything is loaded
  setTimeout(()=>{ Promise.resolve(ncertSeed()).catch(()=>{}); }, 3500);
  setTimeout(()=>{ cleanLegacyCopy().catch(e=>console.warn(e)); }, 5000);
  setTimeout(()=>{ repairSplitWords(); }, 1500);
  setTimeout(()=>{ dailyBackup(); }, 6000);
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) setTimeout(dailyBackup, 3000); });   // the app stayed open past midnight
}
/* One automatic backup per day, when the app is first opened that day (only when a folder or Google Drive is already set up; nothing else is asked). */
let _dailyBusy=false;
async function dailyBackup(){
  try{
    if(_dailyBusy || !autoBackupOn || !silentBackupReady() || !(bank.length||history.length||notes.length)) return;
    const today=localDayStr(); let seen=''; try{ seen=localStorage.getItem('gc_daily_backup')||''; }catch(e){}
    if(seen===today) return;
    if(session && !session.done) return;   // not in the middle of a test: it runs when the test is over
    _dailyBusy=true;
    await performBackup('auto');
    const lb=Date.parse(settings.lastBackupAt||'');
    if(lb && localDayStr(new Date(lb))===today){ try{ localStorage.setItem('gc_daily_backup',today); }catch(e){} }
  }catch(e){} finally{ _dailyBusy=false; }
}
/* ----- choose a backup folder (or files) in Google Drive ----- */
function loadPicker(){
  return new Promise((res,rej)=>{
    if(window.google && google.picker){ res(); return; }
    const go=()=>gapi.load('picker',{callback:res, onerror:()=>rej(new Error('picker'))});
    if(window.gapi && gapi.load){ go(); return; }
    const s=document.createElement('script'); s.src='https://apis.google.com/js/api.js'; s.onload=go; s.onerror=()=>rej(new Error('picker')); document.head.appendChild(s);
  });
}
async function driveChoose(){
  await driveGetToken(true); await loadPicker();
  return new Promise(resolve=>{
    const view=new google.picker.DocsView(google.picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(true);
    new google.picker.PickerBuilder().addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED).setOAuthToken(driveToken).setDeveloperKey(firebaseConfig.apiKey).setAppId(String(firebaseConfig.messagingSenderId)).setTitle('Choose the backup folder, or backup files')
      .setCallback(d=>{ if(d.action==='picked') resolve(d.docs||[]); else if(d.action==='cancel') resolve(null); }).build().setVisible(true);
  });
}
async function driveList(parent){
  const out=[]; let tok='';
  do{
    const q=encodeURIComponent("'"+parent+"' in parents and trashed=false");
    const r=await driveApi('https://www.googleapis.com/drive/v3/files?q='+q+'&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000'+(tok?'&pageToken='+tok:''));
    if(!r.ok) throw new Error('drive '+r.status);
    const j=await r.json(); (j.files||[]).forEach(f=>out.push(f)); tok=j.nextPageToken||'';
  }while(tok);
  return out;
}
async function driveFileText(id){ const r=await driveApi('https://www.googleapis.com/drive/v3/files/'+id+'?alt=media'); if(!r.ok) throw new Error('drive '+r.status); return await r.text(); }
async function restoreFromDriveFolder(){
  if(!driveReady()){ showToast('Google Drive is not available here.','info'); return; }
  let docs; try{ docs=await driveChoose(); }catch(e){ showToast('Could not open the Google Drive chooser. Check your internet connection.','error'); return; }
  if(!docs || !docs.length) return;
  const FOLDER='application/vnd.google-apps.folder', saved={...driveState};
  let files=docs.filter(d=>d.mimeType!==FOLDER), n0=bank.length;
  try{
    for(const fo of docs.filter(d=>d.mimeType===FOLDER)){
      let kids=await driveList(fo.id), root=fo.id;
      const inner=kids.find(k=>k.mimeType===FOLDER && k.name===DRIVE_FOLDER);   // the parent of "Test Maker Backups" was chosen
      if(inner && !kids.some(k=>k.name==='manifest.json')){ root=inner.id; kids=await driveList(root); }
      if(kids.some(k=>k.name==='manifest.json')){
        driveState={connected:true, folderId:root, fileId:'x', dirs:{}, files:{}};   // read through the same code as a normal sync: ids, flags and progress are kept, nothing is added twice
        const sink=driveSink(), man=JSON.parse(await sink.read('manifest.json'));
        if(!bank.length && !history.length) await restoreFromSink(sink,'drive-pick'); else await mergeRemote(sink, man, {}, 0);
      } else kids.filter(k=>/\.json(\.gz)?$/i.test(k.name) && /^(questions - |Test-Maker_backup)/.test(k.name)).forEach(k=>files.push(k));
    }
  }catch(e){ try{ logIssue('restore-drive-pick', errBrief(e), 'rdp'); }catch(x){} showToast('Could not read that folder. Google lets this app open only folders and files it created itself, or ones you pick here.','error'); }
  finally{ driveState=saved; saveLS('gc_drive',driveState); }
  let done=0;
  for(const f of files){
    try{ await importFromText(await driveFileText(f.id)); done++; }catch(e){ showToast('Could not read '+(f.name||'a file')+'.','error'); }
  }
  if(files.length>1) showToast(done+' of '+files.length+' files restored. Repeated questions were skipped.','success');
  try{ renderBank(); renderHistory(); renderHome(); }catch(e){}
  if(!files.length && bank.length===n0 && !docs.some(d=>d.mimeType===FOLDER)) showToast('Nothing to restore in that choice.','info');
}
/* After reopening the app the page can have no focused element (or a stray input holding focus), so the 1-5 / arrow / Space / E keys do nothing until the first tap. Give the test screen focus whenever the app comes back. */
function ensureKeys(){
  try{
    const sc=document.getElementById('screen-test');
    if(!session||session.done||!sc||!sc.classList.contains('active')) return;
    const a=document.activeElement; if(a&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) a.blur();
    window.focus();
    if(!sc.hasAttribute('tabindex')) sc.setAttribute('tabindex','-1');
    sc.style.outline='none'; sc.focus({preventScroll:true});
  }catch(e){}
}
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) setTimeout(ensureKeys,60); });
window.addEventListener('focus',()=>setTimeout(ensureKeys,60));
window.addEventListener('pageshow',()=>setTimeout(ensureKeys,60));
function switchTab(name){
  anViewTab(name);   // remembers whether the Detailed analysis is on screen (it survives a reload only while the Test tab is showing)
  navSaveSoon(300);  // and which page this is (gc_nav)
  ['home','bank','test','history','planner','profile'].forEach(n=>{
    const sc=document.getElementById('screen-'+n); if(sc) sc.classList.toggle('active', n===name);
    const tb=document.getElementById('tabbtn-'+n); if(tb) tb.classList.toggle('active', n===name || (n==='home' && (name==='profile'||name==='bank')));
  });
  document.getElementById('footerBar').style.display = (name==='test' && session && !session.done) ? 'flex' : 'none';
  if(name==='bank') renderBank();
  if(name==='test' && !session) renderTestIdle();
  if(name==='test') setTimeout(ensureKeys,30);
  if(name==='history'){ renderProgress(); renderHistory(); }
  if(name==='home') renderHome();
  if(name==='planner') plRender();
  if(name==='profile') renderProfile();
  if(session && !session.done){ if(name==='test') unpauseTest(); else pauseTest(); }
  syncBody();
  if(name==='home'||name==='profile') window.scrollTo(0,0);
  updateSaveFab();
}

/* ---------- PDF upload (real text layer only, not scans) ---------- */
let pdfjsReady = null;
function ensurePdfJs(){
  if(pdfjsReady) return pdfjsReady;
  pdfjsReady = new Promise((resolve,reject)=>{
    if(window.pdfjsLib){ resolve(window.pdfjsLib); return; }
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.11.338/pdf.min.js';
    s.onload = async ()=>{
      try{
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.11.338/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      }catch(e){ pdfjsReady = null; reject(e); }
    };
    s.onerror = ()=>{ pdfjsReady = null; reject(new Error('load-failed')); };
    document.head.appendChild(s);
  });
  return pdfjsReady;
}
function pdfErrText(e){
  if(e && e.message==='load-failed') return 'Could not load the PDF reader — check your internet connection, or paste the text manually instead.';
  if(e && e.name==='PasswordException') return 'This PDF is password-protected — remove the password, or paste the text manually instead.';
  if(e && e.name==='InvalidPDFException') return 'This file is not a valid PDF — paste the text manually instead.';
  const why = e && e.message ? String(e.message).replace(/\s+/g,' ').slice(0,90) : '';
  return 'Could not read that PDF'+(why?' ('+why+')':'')+' — paste the text manually instead.';
}
function toggleSolutionsBox(){
  const box = document.getElementById('solutionsBox');
  const show = box.style.display==='none';
  box.style.display = show ? 'block' : 'none';
  document.getElementById('toggleSolBtn').textContent = show ? '– Hide solutions box' : '+ Add solutions / explanations PDF (optional)';
}
async function handlePdfUpload2(ev){
  const file = ev.target.files[0];
  if(!file) return;
  const statusEl = document.getElementById('pdfStatus2');
  statusEl.textContent = 'Loading PDF engine…';
  try{
    const pdfjsLib = await ensurePdfJs();
    statusEl.textContent = 'Reading PDF…';
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({data:buf, verbosity:0}).promise;
    const fromP = 1;
    const toP = pdf.numPages;
    const startP = Math.max(1, Math.min(fromP, pdf.numPages));
    const endP = Math.max(startP, Math.min(toP, pdf.numPages));
    if(endP-startP+1 > PDF_WHOLE_MAX){ statusEl.textContent = 'This solutions PDF is big ('+pdf.numPages+' pages). This answer key is too big. Paste the answers below instead.'; ev.target.value=''; return; }
    let text = await pdfPagesToText(pdf, startP, endP, m=>{ statusEl.textContent = m; });
    if(!text.trim()){ statusEl.textContent = 'No selectable text found — this looks like a scanned PDF. Paste the text manually instead.'; logIssue('pdf-no-text', 'pages '+startP+'-'+endP+' of '+pdf.numPages+', file '+Math.round(file.size/1024)+' KB', 'nt'+pdf.numPages+'-'+file.size); ev.target.value=''; return; }
    document.getElementById('solutionsArea').value = text.trim();
    statusEl.textContent = `Extracted pages ${startP}-${endP}. Review/edit below.`;
  }catch(e){
    console.warn('PDF read failed',e); statusEl.textContent = pdfErrText(e); logIssue('pdf-error', (e && (e.name+': '+e.message))+' | file '+Math.round(file.size/1024)+' KB', e && (e.name+e.message));
  }
  ev.target.value = '';
}
/* Options are always lowercase (a)-(e); uppercase (A)/(R)/(I)/(II) inside assertion-reason,
   statement or list-type questions are left untouched so those formats stay intact. */
/* Generic header/footer/watermark removal for PDFs: any line in the top/bottom 8% of a page that repeats on >=40%
   of the pages (digits ignored, so page numbers don't matter) is dropped. Body text is never touched. */
/* Builds the text lines of each page. Every line also remembers its dominant font size (size), whether it was
   rotated (rot, e.g. diagonal watermarks) and whether it sits in the header/footer zone (edge). */
/* Reading order for two-column pages. Many books are typeset in two columns and some PDFs store the RIGHT column before the left one
   (or mix them), so reading the text in file order scrambles the question numbers (Q28, Q29, Q30 ... then Q26, Q27). This finds the
   gutter between the columns and puts the items in true reading order: left column top-to-bottom, then right column. Items that
   cross the gutter (full-width headings) split the page into bands that are read one after the other; header/footer strips stay
   where they were. The order INSIDE a column is never changed, so line building is exactly as before. A page that is not clearly
   two-column is returned untouched. */
const PDF_QSTART=/^(?:(?:Q(?:uestion)?\.?\s*)?\d{1,3}\s*[.)]\s*\S|\(?[a-eA-E]\)\s*\S)/;   // a line that starts like a question ("13. Which") or an option ("(d) None"): never a header or footer
function pdfOrderColumns(items, v){
  const x0=v[0], y0=v[1], W=v[2]-v[0], H=v[3]-v[1];
  const info=[];
  items.forEach((it,k)=>{
    if(!it || !it.transform || typeof it.str!=='string') return;
    const t=it.transform, rot=Math.abs(t[1])>0.1*(Math.abs(t[0])||1) || Math.abs(t[2])>0.1*(Math.abs(t[3])||1);
    info.push({it, k, x:t[4], x1:t[4]+(it.width||0), y:t[5], txt:!!it.str.trim(), rot});
  });
  if(info.length!==items.length) return items;
  let top=y0+H*0.92; const bot=y0+H*0.08;
  { /* (build index-46) A text line inside the top 8% strip that sits one normal line step above the first body line is body text, not a header. Before this the first line of
       each column of such a page was taken for a header, glued together with the other column's first line, and the "Ans: (a) ..." printed there was lost. */
    const ys=[]; info.forEach(o=>{ if(o.txt && !o.rot && o.y>=bot) ys.push(Math.round(o.y/3)*3); });
    const rowsAll=Array.from(new Set(ys)).sort((a,b)=>b-a), inStrip=rowsAll.filter(y=>y>top), below=rowsAll.filter(y=>y<=top);
    if(inStrip.length && inStrip.length<=2 && below.length>3){ const gaps=[]; for(let i=1;i<Math.min(below.length,60);i++){ const g=below[i-1]-below[i]; if(g>=7) gaps.push(g); } gaps.sort((a,b)=>a-b);   // full line steps only (sub- and superscript rows sit closer)
      const sp=gaps[Math.floor(gaps.length/2)]||12; if(inStrip[inStrip.length-1]-below[0]<=sp*1.8) top=1e9; }
  }
  const body=info.filter(o=>o.txt && !o.rot && o.y<=top && o.y>=bot);
  if(body.length<24) return items;
  let bestC=1e9, lo=0, hi=0;
  for(let g=x0+W*0.30; g<=x0+W*0.70; g+=1){
    let c=0; for(const o of body) if(o.x<g-1 && o.x1>g+1) c++;
    if(c<bestC){ bestC=c; lo=hi=g; } else if(c===bestC && g-hi<=1.01) hi=g;
  }
  const gut=(lo+hi)/2;
  const left=body.filter(o=>(o.x+o.x1)/2<gut), right=body.filter(o=>(o.x+o.x1)/2>=gut);
  const rows=a=>new Set(a.map(o=>Math.round(o.y/3))).size;
  if(bestC>Math.max(2,body.length*0.05) || left.length<body.length*0.2 || right.length<body.length*0.2 || rows(left)<10 || rows(right)<10) return items;
  const spanY=[]; body.forEach(o=>{ if(o.x<gut-1 && o.x1>gut+1) spanY.push(o.y); });
  spanY.sort((a,b)=>b-a);
  const rowsY=[]; spanY.forEach(y=>{ if(!rowsY.length || rowsY[rowsY.length-1]-y>2.5) rowsY.push(y); });
  const stripBody=new Set();   /* (build index-56) A question or option line that sits inside the top or bottom 8% strip is body text, not a header/footer: the last option "(d) ..." of a column often ends there. Left and right column used to be glued into ONE line ("(d) 1, 2 and 3 (d) None") and kept after the whole page. Each side of the gutter is read on its own, and a row that starts like a question or an option keeps its place in its column. */
  { const rs={}; info.forEach(o=>{ if(!o.txt || o.rot || !(o.y>top || o.y<bot)) return; const k=(((o.x+o.x1)/2<gut)?0:1)+'|'+Math.round(o.y/3); (rs[k]=rs[k]||[]).push(o); });
    Object.keys(rs).forEach(k=>{ const a=rs[k].sort((p,q)=>p.x-q.x); if(PDF_QSTART.test(a.map(o=>o.it.str).join(' ').trim())) a.forEach(o=>stripBody.add(o)); }); }
  const hang=new Set();   /* (build index-56) A question number or option letter that hangs out into the gap between the columns (\"99.\" printed left of its text) belongs to the column of the text that follows it on the same line. Without this the number of the first question of a right column fell on the left side and ended up at the end of the page, so the question lost its number. */
  info.forEach(o=>{ if(!o.txt || o.rot || (o.x+o.x1)/2>=gut || !/^\s*(?:Q\.?\s*)?\(?(?:\d{1,3}|[a-eA-E])[.)]?\s*$/.test(o.it.str)) return;
    if(info.some(p=>p!==o && p.txt && !p.rot && Math.abs(p.y-o.y)<2.5 && p.x>=o.x1-2 && p.x-o.x1<=30 && (p.x+p.x1)/2>=gut)) hang.add(o); });
  const keyOf=o=>{
    if(o.y>top && !stripBody.has(o)) return [-1,0];           // header strip stays first
    if(o.y<bot && !stripBody.has(o)) return [1e6,0];          // footer strip stays last
    const above=rowsY.filter(y=>y>o.y+1.5).length;
    if(o.txt && !o.rot && o.x<gut-1 && o.x1>gut+1) return [above,2];   // full-width line: after the columns of its band
    return [above, ((o.x+o.x1)/2<gut && !hang.has(o)) ? 0 : 1];
  };
  info.forEach(o=>{ o.key=keyOf(o); });
  return info.slice().sort((a,b)=>a.key[0]-b.key[0] || a.key[1]-b.key[1] || a.k-b.k).map(o=>o.it);
}
/* Diagonal watermarks ("Join @..." stamped corner to corner) are real glyph runs set at a slant. Each letter lands on whatever text line it crosses, so it ends up INSIDE questions and
   options ("sowedpthe A n of separatism"). Runs set at a clearly slanted angle (between about 5 and 85 degrees; upright text, 90-degree margin labels and skewed/italic letters
   are not touched) are dropped, but only when they are a small minority of the page's text: a page whose text is all slanted is real content and is kept untouched. */
function pdfDropSlanted(items){
  let tot=0, sl=0; const flag=items.map(it=>{
    if(!it || !it.transform || typeof it.str!=='string' || !it.str.trim()) return false;
    const A=Math.abs(it.transform[0]), B=Math.abs(it.transform[1]), n=it.str.trim().length; tot+=n;
    const s=B>0.087*A && A>0.087*B; if(s) sl+=n; return s;
  });
  if(!sl || sl>tot*0.25) return items;
  return items.filter((it,k)=>!flag[k]);
}
/* ---------- Tables in PDFs (build index-41) ----------
   While a page is read, every line also remembers its cells: pieces of text separated by a clearly wide gap (more than 1.2 times the font size; a normal
   word space is about a quarter of that). Two or more consecutive lines with the same number of cells (2 to 8) whose columns sit under each other are a
   table. The line text l.t is NEVER changed (heading detection, repeated-line removal and everything else read exactly what they read before). A table row
   only gets l.tb = "| cell | cell |", and a wrapped second line of a cell is folded into its row (l.tbx = true, left out when the text is joined).
   Rows that start an option "(a) .. (b) .." and match-the-following rows "A. ..  1. .." are never table rows: they keep their own layouts. */
function pdfCellAdd(cur, it, x, gap, fs){
  const t=it.str.trim(); if(!t) return;
  const cs=cur.cells, last=cs[cs.length-1], sp=/\s$/.test(cur.t) || /^\s/.test(it.str) || gap>fs*0.1;
  if(!last || cur.brk || gap>fs*1.2){ cs.push({x:x, e:x+(it.width||0), t:t}); cur.brk=false; }
  else { last.t+=(sp?' ':'')+t; last.e=x+(it.width||0); }
}
function pdfMarkTables(lines){
  try{
    const MK=/^\(?[a-eA-E]\)/, LET=/^[A-Za-z]\.\s/, NUM=/^(?:\d{1,2}|[ivxIVX]{1,4})[.)]\s/;
    const KEYC=/^(?:\d{1,3}|\(?[A-Ea-e*]\)?|\d{1,3}\s*\(?[A-Ea-e*]\)?|Q\.?\s*(?:No\.?)?|Que\.?\s*No\.?|Ans(?:wer)?\.?|Key|Sl\.?\s*No\.?|Qs?\.?\s*No\.?)$/i;
    const ok=l=>{ const c=l.cells; if(!c || c.length<2 || c.length>8 || l.edge || l.rot) return false;
      if(c.some(z=>MK.test(z.t))) return false;
      if(c.every(z=>KEYC.test(z.t))) return false;   // an answer grid (\"1 B   31 A\" / \"Q. No.  Ans.\") is read by keyTables, never turned into a table
      if(LET.test(c[0].t) && NUM.test(c[1].t)) return false;
      if(c.some(z=>/^\(\s*(?:19|20)\d{2}\s*\)$/.test(z.t)) || /^\d{1,3}\s*[.)]\s+.*[:?]$/.test(c[0].t)) return false;   // a question line with its year at the right margin "131. Consider the following pairs :   (2014)"
      if(c.filter(z=>/^\d{1,2}[.)]\s*\S/.test(z.t)).length>=2) return false;   // statements printed in two columns ("1. Albania   2. Bosnia") are a list, not a table
      return true; };
    const ov=(a,b,fs)=>Math.min(a.e,b.e)-Math.max(a.x,b.x)>0 || Math.abs(a.x-b.x)<=fs*1.5;
    const fsOf=l=>l.size||10, clean=t=>String(t).replace(/\|/g,'/').replace(/\s+/g,' ').trim();
    for(let i=0;i<lines.length;i++){
      if(!ok(lines[i])) continue;
      const rows=[{l:lines[i], c:lines[i].cells.map(z=>({x:z.x,e:z.e,t:clean(z.t)}))}], n=lines[i].cells.length, cont=[]; let j=i+1;
      while(j<lines.length){
        const nx=lines[j], prev=rows[rows.length-1], fs=fsOf(prev.l), dy=prev.l.y-nx.y;
        if(ok(nx) && nx.cells.length===n && dy>0 && dy<=fs*3 && nx.cells.every((z,k)=>ov(prev.c[k],z,fs))){ rows.push({l:nx, c:nx.cells.map(z=>({x:z.x,e:z.e,t:clean(z.t)}))}); j++; continue; }
        if(nx.cells && nx.cells.length>=1 && nx.cells.length<n && !nx.edge && !nx.rot && dy>0 && dy<=fs*2.2 && !MK.test(nx.cells[0].t) && !NUM.test(nx.cells[0].t) && !/[?:]$/.test(nx.cells[nx.cells.length-1].t)){
          // a wrapped second line of a cell starts at its column's left edge and is no wider than that cell; a question line printed under the table is wider
          const at=nx.cells.map(z=>prev.c.findIndex(q=>Math.abs(q.x-z.x)<=fs && z.e<=q.e+fs*0.5));
          if(at.every(k=>k>=0)){
            nx.cells.forEach((z,m)=>{ const q=prev.c[at[m]]; q.t=(q.t+' '+clean(z.t)).trim(); });
            cont.push(nx); j++; continue; }
        }
        break;
      }
      if(rows.length>=3){   // a header and at least two rows: shorter runs are far more often layout than tables
        rows.forEach(r=>{ r.l.tb='| '+r.c.map(z=>z.t).join(' | ')+' |'; });
        cont.forEach(l=>{ l.tbx=true; });
        i=j-1;
      }
    }
  }catch(e){ /* tables are a refinement: never let one stop a PDF from loading */ }
}
/* the text of a line when pages are joined: a table row is written with pipes, the folded-in second line of a cell is left out */
function pdfLineOut(pg){ return pg.filter(l=>!l.tbx).map(l=>(l.tb!==undefined?l.tb:l.t)); }
async function pdfBuildPages(pdf, startP, endP, setStatus){
  const pages=[];
  for(let p=startP; p<=endP; p++){
    setStatus(`Reading page ${p} of ${endP}\u2026`);
    const page=await pdf.getPage(p), v=page.view, H=v[3]-v[1];
    const content=await page.getTextContent(), lines=[]; let cur=null, lastY=null, lastEnd=0;
    try{ content.items=pdfDropSlanted(content.items); }catch(e){ /* a refinement: never let it stop a PDF from loading */ }
    try{ content.items=pdfOrderColumns(content.items, v); }catch(e){ /* reading order is a refinement: never let it stop a PDF from loading */ }
    const note=it=>{ const rot=Math.abs(it.transform[1])>0.1*(Math.abs(it.transform[0])||1) || Math.abs(it.transform[2])>0.1*(Math.abs(it.transform[3])||1);
      if(rot){ cur.rot=true; return; }
      const sz=Math.round((Math.abs(it.transform[3])||it.height||0)*2)/2; cur.sz[sz]=(cur.sz[sz]||0)+it.str.trim().length; };
    /* PDFs often split one word into several text fragments (ligatures "fi"/"fl", drop caps, kerning), e.g.
       "fi"+"rst" or "N"+"ow". Joining fragments with a blind space produced "fi rst" / "N ow". A space is now
       added only when there is a real horizontal gap between the fragments (or a fragment is itself a space). */
    content.items.forEach(it=>{
      const y=it.transform[5], x=it.transform[4];
      if(cur && lastY!==null && Math.abs(y-lastY)<=2){
        if(!it.str) return;                                   // empty fragment: nothing to add
        if(!it.str.trim()){ if(!/\s$/.test(cur.t)) cur.t+=' '; if((it.width||0)>(Math.abs(it.transform[0])||it.height||10)*1.2) cur.brk=true; lastEnd=x+(it.width||0); return; }   // explicit space fragment (a very wide one is a column gap)
        note(it);
        const fs=Math.abs(it.transform[0])||it.height||10, gap=x-lastEnd;
        pdfCellAdd(cur, it, x, gap, fs);
        if(/\s$/.test(cur.t) || /^\s/.test(it.str) || gap>fs*0.1) cur.t+=(/\s$/.test(cur.t)||/^\s/.test(it.str)?'':' ')+it.str;
        else cur.t+=it.str;                                   // touching/overlapping fragments = same word
      } else { cur={t:it.str, y, x, sz:{}, rot:false, cells:[], brk:false}; lines.push(cur); if(it.str.trim()){ note(it); cur.cells.push({x:x, e:x+(it.width||0), t:it.str.trim()}); } }
      lastY=y; lastEnd=x+(it.width||0);
    });
    lines.forEach(l=>{ l.edge = (l.y > v[1]+H*0.92 || l.y < v[1]+H*0.08) && !PDF_QSTART.test(l.t.trim()); let best=0, bc=-1; for(const k in l.sz) if(l.sz[k]>bc){ bc=l.sz[k]; best=+k; } l.size=best; });
    pdfMarkTables(lines);
    pages.push(lines);
  }
  return pages;
}
/* ---------- Source memory ----------
   (1) Furniture: a line that sits at the SAME spot (same height and indent) on >=40% of the pages, any page zone, is a header, footer or
   watermark. Position is what separates it from real content: a phrase that merely recurs in the topic moves around the page.
   (2) Source profiles: the repeated lines found in a verified-complete read are remembered. A later upload that contains >=2 of them
   (or one long distinctive one) is the same source: its known lines are removed even with too few pages to detect them, and the reading
   style that worked is tried first. Only EXACT remembered lines are ever removed, so other sources are untouched.
   (4) Regression: each new/changed profile is first run against every saved test; if any layout would read differently it is not kept. */
const FURN_MARK=/^\s*(?:[Qq]\.?\s*)?\d{1,3}\s*[.)]|^\s*\(?[a-eA-E]\)|^\s*[a-eA-E]\.\s|^\s*(?:Correct\s+)?Ans/;   // question, option and answer lines are never furniture
const normFurn=t=>String(t).toLowerCase().replace(/\d+/g,'#').replace(/\s+/g,'');
function loadArr(k){ const v=loadLS(k,[]); return Array.isArray(v)?v:[]; }
let parseProfiles=loadArr('tm_parse_profiles'), parseFixtures=loadArr('tm_parse_fixtures');
let pendingFurniture=new Set(), matchedProfiles=new Set(), gateExtra=null;
function profReset(fn){ pendingFurniture=new Set(); matchedProfiles=new Set(); prettyOf={}; if(fn) lastParseFn=fn; }
let poolProfiles=[], disablePool=false, lastParseFn=null, prettyOf={}, inGate=false;
function activeProfiles(){ const a=disablePool ? parseProfiles : parseProfiles.concat(poolProfiles); return gateExtra ? a.concat([gateExtra]) : a; }
function poolMatched(){ return Array.from(matchedProfiles).filter(id=>String(id).charAt(0)==='s'); }
function profApplies(p, present){ let h=0; for(const k of p.junk) if(present.has(k)) h++; return h>=2 || (h===1 && p.junk.length===1 && p.junk[0].length>=15) || (h>=1 && p.pool && !inGate && bookMatches(p))
  || (!!(p.drop && p.drop.length) && (inGate || (p.pool && bookMatches(p)))); }   /* drop-patterns (rules files only): an entry is switched on by the book name, and the regression gate runs it against EVERY saved layout. Old entries have no .drop, so nothing changes for them */
/* ----- Book identity: the file name / PDF title is compared with the book names the admin approved ----- */
function bookWords(s){ return Array.from(new Set(String(s||'').toLowerCase().replace(/\.pdf$/i,'').split(/[^a-z0-9\u0900-\u097F]+/).filter(w=>w.length>=3))); }
function bookMatches(p){
  if(!p || !p.name) return false;
  const have=new Set(bookWords((typeof pickedPdfName==='string'?pickedPdfName:'')+' '+(typeof pickedPdfTitle==='string'?pickedPdfTitle:'')));
  const hit=nm=>{
    const want=bookWords(String(nm).split(/\s[\u2014|\-]\s/)[0]);   // the part before the dash is the book name; after it comes the publisher
    if(want.length<2) return false;   // a one-word name is too generic to trust
    let h=0; want.forEach(w=>{ if(have.has(w)) h++; });
    return h/want.length>=0.6;
  };
  if(hit(p.name)) return true;
  return Array.isArray(p.aka) && p.aka.some(hit);   // other names the same book goes by (rules files only; old entries have none)
}
function bookHint(){   // what is sent with a shared profile so the admin can name the book: subject you typed + PDF title or file name, with e-mails, links and long numbers removed
  const g=id=>{ const e=document.getElementById(id); return e&&e.value?String(e.value).trim():''; };
  const subj=g('batchSubj')||g('msSubject');
  const base=(typeof pickedPdfTitle==='string'&&pickedPdfTitle) || (typeof pickedPdfName==='string'?pickedPdfName.replace(/\.pdf$/i,''):'');
  return ((subj?subj.slice(0,30)+' | ':'')+base).replace(/\S*@\S*|https?:\S+|www\.\S+|\d{8,}/g,'').trim().slice(0,80);
}
function recogNote(){
  if(!matchedProfiles.size) return '';
  const names=poolProfiles.filter(p=>matchedProfiles.has(p.id) && p.name).map(p=>String(p.name).split(/\s[\u2014|\-]\s/)[0]);
  return names.length ? 'Recognised book: '+escH(names.slice(0,2).join(', '))+' \u2014 its known headers and footers were removed.' : 'Recognised a source you have read before: its known headers and footers were removed.';
}
function profileJunk(present){ const junk=new Set(); activeProfiles().forEach(p=>{ if(profApplies(p,present)){ matchedProfiles.add(p.id); p.junk.forEach(k=>junk.add(k)); } }); return junk; }
function applyProfileJunk(text){
  if(!activeProfiles().length) return text;
  const lines=text.split('\n'), present=new Set(); lines.forEach(l=>{ const k=normFurn(l); if(k) present.add(k); });
  const junk=profileJunk(present), dr=profileDrops(); if(!junk.size && !dr.length) return text;
  return lines.filter(l=>!(junk.has(normFurn(l)) && !FURN_MARK.test(l)) && !dropHit(dr,l)).join('\n');
}
/* ----- Drop-patterns: full-line patterns from a checked rules file, used only for the book they belong to ----- */
function profileDrops(){ const out=[]; activeProfiles().forEach(p=>{ if(p.drop && p.drop.length && matchedProfiles.has(p.id)) p.drop.forEach(r=>{ const re=dropCompile(r); if(re) out.push(re); }); }); return out; }
const _dropCache=new Map();
function dropCompile(src){ if(_dropCache.has(src)) return _dropCache.get(src); let re=null; if(dropSafe(src)){ try{ re=new RegExp(src,'i'); }catch(e){ re=null; } } _dropCache.set(src,re); return re; }
function dropHit(dr,line){ if(!dr.length) return false; const t=String(line).trim(); if(!t || t.length>160 || FURN_MARK.test(t)) return false; for(const re of dr) if(re.test(t)) return true; return false; }
const DROP_PROBES=['1. The unit of force is :','Q.2) Capital of India?','(a) Newton (b) Joule','a) Ganga','Ans. (a)','Answer: (b)','Correct Ans. (c)','Explanation: Paris is the capital.','Assertion (A): The sky is blue.','Statement 1 is correct.','Which of the following is correct?','Tag: UPSC CSE 2021','Notes','Question Bank','Answer Key','U.P.P.C.S. (Pre) 2012'];
function dropSafe(src){   // a pattern must cover one WHOLE line, be simple, and never match anything that looks like question content
  if(typeof src!=='string' || src.length<6 || src.length>100) return false;
  if(src.charAt(0)!=='^' || src.charAt(src.length-1)!=='$') return false;
  if(/\\[1-9k]|\(\?[<=!]/.test(src)) return false;                                   // no back-references or look-behind
  if(/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*{]/.test(src)) return false;       // no nested repeats (runaway matching)
  let re; try{ re=new RegExp(src,'i'); }catch(e){ return false; }
  if(re.test('') || /^\^\.[*+]\$$/.test(src)) return false;
  if((src.replace(/\\./g,'').match(/[A-Za-z]/g)||[]).length<3) return false;          // needs some real letters to anchor on
  return !DROP_PROBES.some(t=>re.test(t));
}
function profileOrder(text){
  if(activeProfiles().length){ const present=new Set(); String(text).split('\n').forEach(l=>{ const k=normFurn(l); if(k) present.add(k); }); profileJunk(present); }
  let hint=null; activeProfiles().forEach(p=>{ if(!hint && p.strategy && matchedProfiles.has(p.id)) hint=p.strategy; });
  const first=hint && PARSE_STRATEGIES.find(x=>x[0]===hint);
  return first ? [first].concat(PARSE_STRATEGIES.filter(x=>x!==first)) : PARSE_STRATEGIES;
}
/* (build index-56) Bilingual test booklets (Next IAS) alternate a Hindi page and an English page, and the Hindi pages are set in an old font (Walkman Chanakya, Kruti Dev), so their text layer is Latin-looking gibberish (\"dsjy xqtjkr\"). Single words of it cannot be told apart line by line, and the stray \"(a) dsjy (b) xqtjkr\" lines took the place of the real options of the English question printed just before the Hindi page. A page whose text has almost no English function words AND where many lines are recognised as old-font Hindi is dropped as a whole. English pages (function words are 25% or more of their words) and mixed pages are never touched. */
function pdfDropLegacyPages(pages){
  if(PARSE_LANG!=='en') return pages;
  try{
    return pages.map(pg=>{
      const L=pg.filter(l=>!l.edge && l.t.trim());
      if(L.length<12) return pg;
      let words=0, stop=0, flagged=0;
      L.forEach(l=>{ const w=l.t.match(/[A-Za-z]{2,}/g)||[]; words+=w.length; stop+=w.filter(x=>EN_STOP.has(x.toLowerCase())).length; if(w.length && legacyHindiLine(l.t)==='') flagged++; });
      return (words>=60 && stop/words<0.12 && flagged>=L.length*0.35) ? [] : pg;
    });
  }catch(e){ return pages; }
}
function pdfDropRunning(pages){
  const total=pages.length;
  if(activeProfiles().length){   // a remembered source: drop its known lines first (works even on a 1-2 page range)
    const present=new Set(); pages.forEach(pg=>pg.forEach(l=>{ const k=normFurn(l.t); if(k) present.add(k); }));
    const junk=profileJunk(present), dr=profileDrops();
    if(junk.size || dr.length) pages=pages.map(pg=>pg.filter(l=>!(junk.has(normFurn(l.t)) && !FURN_MARK.test(l.t)) && !dropHit(dr,l.t)));
  }
  const cnt={}, pos={}, posKey=l=>normFurn(l.t)+'@'+Math.round(l.y/4)+'/'+Math.round((l.x||0)/24);
  pages.forEach(pg=>{ const seen=new Set(), seenP=new Set(); pg.forEach(l=>{
    const k=normFurn(l.t); if(!k) return;
    if(l.edge){ if(!seen.has(k)){ seen.add(k); cnt[k]=(cnt[k]||0)+1; } return; }
    const t=l.t.trim(); if(k.length<4 || t.length>140 || FURN_MARK.test(t)) return;
    const pk=posKey(l); if(!seenP.has(pk)){ seenP.add(pk); pos[pk]=(pos[pk]||0)+1; } }); });
  const need=Math.max(2,Math.ceil(total*0.4)), needBody=Math.max(3,Math.ceil(total*0.4));
  return pdfDropLegacyPages(pages.map(pg=>pg.filter(l=>{
    const k=normFurn(l.t); if(!k) return true;
    const drop = l.edge ? cnt[k]>=need : (pos[posKey(l)]||0)>=needBody && l.t.trim().length<=140 && k.length>=4 && !FURN_MARK.test(l.t.trim());
    if(drop && k.length>=4 && k.length<=140 && !FURN_MARK.test(l.t.trim())){ pendingFurniture.add(k); prettyOf[k]=l.t.trim().slice(0,140); }
    return !drop; })));
}
function hashStr(s){ let h=5381; for(let i=0;i<s.length;i++) h=((h<<5)+h+s.charCodeAt(i))|0; return (h>>>0).toString(36); }
function parseSig(found){ return found.length+'|'+found.map(q=>q.correctKey||'-').join('')+'|'+hashStr(found.map(q=>q.text+'\u00a7'+q.options.map(o=>o.text).join('\u00a4')+'\u00a6'+(q.explanation||'')).join('\n')); }
function saveFixture(name, text){
  text=String(text||''); if(text.length>40000){ const c=text.lastIndexOf('\n\n',40000); text=text.slice(0,c>5000?c:40000); }
  const h=hashStr(text); if(parseFixtures.some(f=>f.h===h)) return false;
  const sd=lastParseDiag, sm=matchedProfiles; matchedProfiles=new Set(); let found,d;
  try{ found=parseSmart(text,''); d=lastParseDiag; }catch(e){ return false; }
  finally{ matchedProfiles=sm; lastParseDiag=sd; }
  if(found.length<3 || parseNeedsMore(found,d)) return false;   // only a sample that reads completely on its own can vouch for the parser
  parseFixtures.push({name:String(name||'Saved layout').slice(0,60), h, text, sig:parseSig(found), ts:Date.now()});
  while(parseFixtures.length>25) parseFixtures.shift();
  saveLS('tm_parse_fixtures',parseFixtures); return true;
}
function allParseTests(){
  return PARSER_TESTS.map(t=>({name:t.name,text:t.text,sol:t.sol||'',pass:f=>f.length===t.count && f.map(q=>q.correctKey||'-').join('')===t.keys}))
    .concat(parseFixtures.map(f=>({name:'Saved: '+f.name,text:f.text,sol:'',pass:fo=>parseSig(fo)===f.sig})));
}
function gateCandidate(cand){   // names of tests that would START failing if cand were kept (a test not containing cand's lines cannot change)
  const fails=[], sm=matchedProfiles, sd=lastParseDiag; inGate=true;
  allParseTests().forEach(t=>{
    const present=new Set(); t.text.split('\n').forEach(l=>{ const k=normFurn(l); if(k) present.add(k); });
    if(!profApplies(cand,present)) return;
    let ok=false, base=true; matchedProfiles=new Set();
    try{ gateExtra=cand; ok=t.pass(parseSmartCore(t.text,t.sol)); }catch(e){ ok=false; } finally{ gateExtra=null; }
    if(!ok){ try{ disablePool=true; base=t.pass(parseSmartCore(t.text,t.sol)); }catch(e){ base=false; } finally{ disablePool=false; } if(base) fails.push(t.name); }
  });
  matchedProfiles=sm; lastParseDiag=sd; inGate=false; return fails;
}
function learnFromUpload(){
  const junk=Array.from(pendingFurniture).slice(0,30), used=(checkAgg&&checkAgg.used)||{}, sample=checkAgg&&checkAgg.sample;
  let strat=null, bc=0; for(const k in used) if(used[k]>bc){ bc=used[k]; strat=k; }
  const pr=prettyOf; prettyOf={}; pendingFurniture=new Set(); matchedProfiles=new Set();
  if(!junk.length) return null;
  const set=new Set(junk); let base=null, bh=0;
  parseProfiles.forEach(p=>{ const h=p.junk.filter(k=>set.has(k)).length; if(h>bh && h>=Math.min(2,p.junk.length)){ bh=h; base=p; } });
  const merged=base ? Array.from(new Set(base.junk.concat(junk))).slice(0,30) : junk, strategy=strat||(base&&base.strategy)||null;
  if(base && merged.length===base.junk.length && strategy===base.strategy){ base.uses=(base.uses||0)+1; base.ts=Date.now(); saveLS('tm_parse_profiles',parseProfiles); return {kind:'known'}; }
  const cand={id:base?base.id:'p'+Date.now().toString(36), junk:merged, strategy, pretty:Object.assign({}, base&&base.pretty, pr), uses:(base&&base.uses||0)+1, ts:Date.now()};
  const fails=gateCandidate(cand); if(fails.length) return {kind:'rejected', fails};
  if(base) parseProfiles[parseProfiles.indexOf(base)]=cand; else parseProfiles.push(cand);
  lastLearnedProfile=cand; lastHint=bookHint();
  if(parseProfiles.length>40){ parseProfiles.sort((x,y)=>y.ts-x.ts); parseProfiles.length=40; }
  saveLS('tm_parse_profiles',parseProfiles);
  return {kind:base?'updated':'new', lines:merged.length, fixture: sample ? saveFixture('Learned '+new Date().toISOString().slice(0,10)+' ('+merged.length+' lines)', sample) : false};
}
/* ---------- Shared pool: read (everyone), contribute (opt-in), review (admin) ---------- */
function fbOk(){ return typeof firebase!=='undefined' && !!fbUid; }
function poolAdmin(){ try{ const u=firebase.auth().currentUser; return !!(u && !u.isAnonymous && u.email && POOL_ADMIN_EMAIL.indexOf('@')>0 && u.email.toLowerCase()===POOL_ADMIN_EMAIL.toLowerCase()); }catch(e){ return false; } }
function poolClean(junk){ return junk.filter(k=>k.length>=4 && k.length<=140 && !/@|https?:|www\./.test(k) && !/#{6,}/.test(k) && (k.match(/[a-z]/g)||[]).length>=3).slice(0,30); }   // no e-mails, links or phone-number lines: those are personal watermarks
async function poolSync(){
  if(!fbOk()) return;
  try{
    const c=loadLS('tm_pool',{since:0,items:[],bad:[]}), fs=firebase.firestore();
    const snap=await fs.collection('sourcePool').where('ts','>',firebase.firestore.Timestamp.fromMillis(c.since||0)).orderBy('ts').limit(300).get();
    let since=c.since||0; const by=new Map((c.items||[]).map(p=>[p.id,p])), bad=new Set(c.bad||[]);
    snap.docs.forEach(d=>{
      const v=d.data(), id='s'+d.id; since=Math.max(since, v.ts&&v.ts.toMillis?v.ts.toMillis():0); by.delete(id); bad.delete(id);
      if(v.off || !Array.isArray(v.junk)) return;
      const cand={id, pool:true, name:String(v.name||'').slice(0,80), junk:poolClean(v.junk.map(String)), strategy:typeof v.strategy==='string'?v.strategy:null};
      if(Array.isArray(v.aka)) cand.aka=v.aka.map(x=>String(x).slice(0,80)).filter(Boolean).slice(0,5);
      if(Array.isArray(v.drop)) cand.drop=v.drop.map(String).filter(dropSafe).slice(0,20);
      if(!cand.junk.length && !(cand.drop && cand.drop.length)) return;
      let fails=[]; try{ fails=gateCandidate(cand); }catch(e){ fails=['x']; }   // every shared profile must pass this device's regression tests before it is used
      if(fails.length) bad.add(id); else by.set(id,cand);
    });
    saveLS('tm_pool',{since, items:Array.from(by.values()), bad:Array.from(bad)});
    poolProfiles=Array.from(by.values());
  }catch(e){ console.warn('Shared pool unavailable',e); poolProfiles=loadLS('tm_pool',{items:[]}).items||[]; }
}
function poolLoadCache(){ poolProfiles=(loadLS('tm_pool',{items:[]}).items||[]).filter(p=>p&&Array.isArray(p.junk)); }
async function poolSubmit(prof, hint){
  if(!fbOk()) return 'offline';
  const junk=poolClean(prof.junk.slice().sort()); if(junk.length<2) return 'few';
  const day=new Date().toISOString().slice(0,10); let q=loadLS('tm_pool_q',{day,n:0}); if(q.day!==day) q={day,n:0};
  if(q.n>=5) return 'limit';
  const h=hashStr(junk.join('|'));
  try{
    await firebase.firestore().collection('sourceSubmissions').doc(fbUid+'_'+h).set({uid:fbUid, h, junk, strategy:prof.strategy||null, pretty:junk.map(k=>String((prof.pretty&&prof.pretty[k])||k).slice(0,140)), hint:String(hint||'').slice(0,80), createdAt:firebase.firestore.FieldValue.serverTimestamp()});
    q.n++; saveLS('tm_pool_q',q); return 'ok';
  }catch(e){ console.warn('Share failed',e); return 'fail'; }
}
let lastLearnedProfile=null, lastHint='';
async function shareLearned(btn){
  if(!lastLearnedProfile) return; btn.disabled=true;
  const r=await poolSubmit(lastLearnedProfile,lastHint);
  btn.parentNode.textContent = r==='ok' ? 'Shared \u2713 Thank you \u2014 it helps students using the same book once the admin has checked it.' : r==='limit' ? 'Daily share limit reached. Try tomorrow.' : r==='few' ? 'Nothing distinctive enough to share from this book.' : 'Could not share right now (check your connection).';
}
function setPoolAuto(on){ saveLS('tm_pool_auto',!!on); }
function rereadWithoutPool(){ disablePool=true; const fn=lastParseFn; if(!fn){ disablePool=false; return; } Promise.resolve().then(()=>fn()).finally(()=>{ disablePool=false; }); }
/* ----- Admin panel: review what students sent, publish, remove ----- */
let PA={clusters:[],pool:[]};
const paTop=o=>Object.keys(o).sort((a,b)=>o[b]-o[a])[0]||'';
const paStrat=n=>PARSE_STRATEGIES.some(x=>x[0]===n)?n:null;
function paEl(){ let o=document.getElementById('poolAdminOv'); if(!o){ o=document.createElement('div'); o.id='poolAdminOv'; o.style.cssText='position:fixed;left:0;right:0;top:0;bottom:0;z-index:9000;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;'; o.onclick=e=>{ if(e.target===o) o.remove(); }; document.body.appendChild(o); } return o; }
const PA_SHEET='background:var(--card);color:var(--text);border-radius:14px 14px 0 0;max-width:640px;width:100%;max-height:88vh;overflow:auto;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));box-sizing:border-box;';
function paCluster(subs){
  const cl=[];
  subs.forEach(s=>{ const J=new Set(s.junk||[]);
    let c=cl.find(c=>{ let h=0; J.forEach(k=>{ if(c.set.has(k)) h++; }); return h>=2 || (h===1 && J.size===1 && c.set.size===1); });
    if(!c){ c={set:new Set(), subs:[], uids:new Set(), pretty:{}, hints:{}, strat:{}}; cl.push(c); }
    J.forEach(k=>c.set.add(k)); c.subs.push(s.id); c.uids.add(s.uid);
    (s.junk||[]).forEach((k,i)=>{ if(s.pretty && s.pretty[i]) c.pretty[k]=s.pretty[i]; });
    if(s.hint) c.hints[s.hint]=(c.hints[s.hint]||0)+1; if(s.strategy) c.strat[s.strategy]=(c.strat[s.strategy]||0)+1; });
  cl.forEach(c=>{ c.keys=Array.from(c.set); });
  return cl;
}
async function openPoolAdmin(){
  if(!poolAdmin()){ showToast('Sign in with the admin Google account first.','error'); return; }
  try{ closeStorage(); }catch(e){}
  const o=paEl(); o.innerHTML='<div style="'+PA_SHEET+'">Loading\u2026</div>';
  try{
    const fs=firebase.firestore();
    const [sub,pool]=await Promise.all([ fs.collection('sourceSubmissions').orderBy('createdAt','desc').limit(150).get(), fs.collection('sourcePool').get() ]);
    PA.clusters=paCluster(sub.docs.map(d=>Object.assign({id:d.id},d.data())));
    PA.pool=pool.docs.map(d=>Object.assign({id:d.id},d.data())).filter(p=>!p.off);
    paRender();
  }catch(e){ o.firstChild.textContent='Could not load: '+((e&&e.message)||e)+' \u2014 check that the pool rules are published.'; }
}
function paRender(){
  const o=paEl(); let h='<div style="'+PA_SHEET+'"><div style="display:flex;justify-content:space-between;align-items:center;"><b style="font-size:16px;">Shared source pool</b><button class="secondary" onclick="document.getElementById(\'poolAdminOv\').remove()">Close</button></div>';
  h+='<div class="card" style="margin:10px 0;padding:10px;"><b>Teach the parser</b><div class="row" style="justify-content:flex-start;"><button class="primary sm" onclick="ptOpen()">Train from PDFs</button><button class="secondary sm" onclick="pkOpen()">Check a rules file</button></div></div>';
  h+='<div class="muted" style="margin:6px 0;">Waiting for review: <b>'+PA.clusters.length+'</b>. </div>';
  PA.clusters.forEach((c,i)=>{
    h+='<div class="card" style="margin:10px 0;padding:10px;"><div><b>'+c.uids.size+' device'+(c.uids.size===1?'':'s')+'</b> \u00b7 '+c.subs.length+' submission'+(c.subs.length===1?'':'s')+(paTop(c.strat)?' \u00b7 style: '+escH(paTop(c.strat)):'')+'</div>';
    const hints=Object.keys(c.hints); if(hints.length) h+='<div class="muted" style="font-size:12px;">Files: '+escH(hints.slice(0,4).join(' | '))+'</div>';
    c.keys.forEach((k,j)=>{ h+='<label style="display:block;font-size:12px;margin:3px 0;word-break:break-word;"><input type="checkbox" data-c="'+i+'" data-k="'+j+'" checked> '+escH(c.pretty[k]||k)+'</label>'; });
    h+='<input id="paName'+i+'" type="text" maxlength="80" placeholder="Book name \u2014 Publisher, e.g. Ghatnachakra General Science \u2014 Ghatnachakra Publications" value="'+escH(paTop(c.hints))+'" style="width:100%;box-sizing:border-box;margin:6px 0;">'
     +'<div class="row" style="justify-content:flex-start;"><button onclick="paApprove('+i+')">Approve</button><button class="secondary" onclick="paReject('+i+')">Reject</button></div></div>';
  });
  h+='<div style="margin-top:14px;"><b>Your learned books on this device</b></div>';
  if(!parseProfiles.length) h+='<div class="muted">None yet. Upload a book and let it read completely.</div>';
  parseProfiles.forEach((p,i)=>{ h+='<div class="card" style="margin:8px 0;padding:10px;"><div class="muted" style="font-size:12px;">'+p.junk.length+' repeated lines \u00b7 '+escH(p.strategy||'standard style')+'</div><input id="paLoc'+i+'" type="text" maxlength="80" placeholder="Book name" style="width:100%;box-sizing:border-box;margin:6px 0;"><button class="secondary" onclick="paPublishLocal('+i+')">Publish to pool</button></div>'; });
  h+='<div style="margin-top:14px;"><b>Live in the pool ('+PA.pool.length+')</b></div>';
  PA.pool.forEach((p,i)=>{ h+='<div class="card" style="margin:8px 0;padding:10px;display:flex;justify-content:space-between;gap:8px;align-items:center;"><div style="min-width:0;"><b>'+escH(p.name||'(no name)')+'</b><div class="muted" style="font-size:12px;">'+(p.junk||[]).length+' lines'+(p.drop&&p.drop.length?' \u00b7 '+p.drop.length+' pattern(s)':'')+' \u00b7 '+(p.subs||1)+' device(s)</div></div><button class="secondary" onclick="paRemove('+i+')">Remove</button></div>'; });
  o.innerHTML=h+'</div>';
}
async function paDo(fn, okMsg){ try{ await fn(); showToast(okMsg,'info'); await openPoolAdmin(); poolSync(); }catch(e){ showToast('Failed: '+((e&&e.message)||e),'error'); } }
function paApprove(i){
  const c=PA.clusters[i], keys=c.keys.filter((k,j)=>{ const el=document.querySelector('#poolAdminOv input[data-c="'+i+'"][data-k="'+j+'"]'); return el && el.checked; });
  const name=(document.getElementById('paName'+i).value||'').trim().slice(0,80);
  if(!name){ showToast('Give the book a name first.','error'); return; }
  if(!poolClean(keys).length){ showToast('Nothing safe to publish in the ticked lines.','error'); return; }
  paDo(async()=>{ const fs=firebase.firestore(), b=fs.batch();
    b.set(fs.collection('sourcePool').doc(), {name, junk:poolClean(keys), strategy:paStrat(paTop(c.strat)), subs:c.uids.size, v:1, off:false, ts:firebase.firestore.FieldValue.serverTimestamp()});
    c.subs.forEach(id=>b.delete(fs.collection('sourceSubmissions').doc(id))); await b.commit(); }, 'Approved \u2713 Students get it on their next start.');
}
function paReject(i){ const c=PA.clusters[i]; if(!confirm('Reject and delete these '+c.subs.length+' submission(s)?')) return;
  paDo(async()=>{ const fs=firebase.firestore(), b=fs.batch(); c.subs.forEach(id=>b.delete(fs.collection('sourceSubmissions').doc(id))); await b.commit(); }, 'Rejected.'); }
function paPublishLocal(i){
  const p=parseProfiles[i], name=(document.getElementById('paLoc'+i).value||'').trim().slice(0,80); if(!name){ showToast('Give the book a name first.','error'); return; }
  const junk=poolClean(p.junk); if(!junk.length){ showToast('Nothing safe to publish from this profile.','error'); return; }
  paDo(async()=>{ await firebase.firestore().collection('sourcePool').doc().set({name, junk, strategy:paStrat(p.strategy), subs:1, v:1, off:false, ts:firebase.firestore.FieldValue.serverTimestamp()}); }, 'Published \u2713');
}
function paRemove(i){ const p=PA.pool[i]; if(!confirm('Remove "'+(p.name||'this entry')+'" from the pool? Students stop using it on their next start.')) return;
  paDo(async()=>{ await firebase.firestore().collection('sourcePool').doc(p.id).update({off:true, ts:firebase.firestore.FieldValue.serverTimestamp()}); }, 'Removed.'); }
/* ===== Teach the parser (admin only) =====
   A) Train from PDFs: up to 10 books, read page range by page range for as long as it takes. A part that reads COMPLETELY (every printed answer
      matched) teaches the app that book's repeated header/footer lines and best reading style, exactly like a normal upload does. Nothing reaches
      students until the admin publishes it, and nothing is kept unless it passes ALL saved test layouts.
   B) Rules file: ONE JSON file (made by Claude from PDFs) holding per-book rules. Every book is checked here before it can be published: it must
      pass all saved test layouts (so the old rules cannot change) and, if it carries a sample, it must make that sample read as promised.
   Rules are DATA only (exact lines, full-line patterns, a reading style, other names): nothing in a file is ever run as code. */
const PT_MAX=10, PK_FORMAT='testmaker-parser-rules';
let PT={files:[], rows:[], running:false, cancel:false}, PK={res:[], note:''};
const ptTick=()=>new Promise(r=>setTimeout(r,0));
const JUNK_STRUCT=/^(?:explanations?|solutions?|answers?|answerkey|notes?|questionbank|statements?|options?|assertion|reason|hence|therefore|source|tag|exam|question|questions)$/;   // structural words are never header/footer lines
function ptSheet(inner){ const o=paEl(); o.onclick=e=>{ if(e.target===o && !PT.running) o.remove(); }; o.innerHTML='<div style="'+PA_SHEET+'">'+inner+'</div>'; return o; }
function ptHead(title, backFn){ return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><b style="font-size:16px;">'+title+'</b><button class="secondary sm" onclick="'+backFn+'">Back</button></div>'; }
function ptGuessName(fn){ return String(fn||'').replace(/\.pdf$/i,'').replace(/\S*@\S*|https?:\S+|www\.\S+|\d{8,}/g,'').replace(/[_]+/g,' ').replace(/\s+/g,' ').trim().slice(0,70); }
function ptNewRow(f){ return {file:f, state:'wait', msg:'Waiting', err:'', pages:0, q:0, win:0, okWin:0, badWin:0, noText:0, prof:null, profs:{}, known:false, rejected:null, problems:[], name:ptGuessName(f.name), pub:true, off:new Set()}; }

/* ---------- A) Train from PDFs ---------- */
function ptOpen(){
  if(!poolAdmin()){ showToast('Sign in with the admin Google account first.','error'); return; }
  PT.files=[]; PT.rows=[]; PT.cancel=false; ptDraw();
}
function ptDraw(){
  ptSheet(ptHead('Teach the parser \u2014 from PDFs','ptBack()')
    +''
   +'<div class="row" style="margin:8px 0;"><button class="secondary sm" id="ptPick" onclick="document.getElementById(\'ptFile\').click()">Choose PDFs</button><button class="primary sm" id="ptStart" onclick="ptRun()" disabled>Start</button><button class="secondary sm" id="ptStop" onclick="ptStop()" style="display:none;">Stop</button><span class="muted" id="ptCount"></span></div>'
   +'<input type="file" id="ptFile" accept="application/pdf,.pdf" multiple style="display:none;" onchange="ptPicked(this)">'
   +'<div id="ptList"></div><div id="ptFoot"></div>');
  ptList();
}
function ptBack(){
  if(PT.running){ if(!confirm('Stop reading? PDFs that are not finished will be skipped.')) return; ptStop(); return; }
  paRender();
}
function ptStop(){ PT.cancel=true; const b=document.getElementById('ptStop'); if(b){ b.disabled=true; b.textContent='Stopping\u2026'; } }
function ptPicked(inp){
  const fs=Array.from(inp.files||[]).filter(f=>/\.pdf$/i.test(f.name) || f.type==='application/pdf'); inp.value='';
  if(PT.running || !fs.length) return;
  const fresh=PT.rows.some(r=>r.state!=='wait');   // after a run, a new choice starts a new batch
  let all=(fresh?[]:PT.files).concat(fs); const seen=new Set();
  all=all.filter(f=>{ const k=f.name+'|'+f.size; if(seen.has(k)) return false; seen.add(k); return true; });
  if(all.length>PT_MAX){ showToast('Only '+PT_MAX+' PDFs at a time \u2014 the first '+PT_MAX+' were kept.','info'); all=all.slice(0,PT_MAX); }
  PT.files=all; PT.rows=all.map(ptNewRow); ptList();
}
function ptRowHtml(r,i){
  const icon={wait:'\u23F3',run:'\u23F3',taught:'\u2705',known:'\u2705',rejected:'\u26A0\uFE0F',problem:'\u26A0\uFE0F',none:'\u2796',error:'\u274C'}[r.state]||'';
  let h='<div class="card" id="ptRow'+i+'" style="margin:8px 0;padding:10px;"><div style="display:flex;gap:8px;align-items:flex-start;"><div style="font-size:18px;line-height:1.2;">'+icon+'</div><div style="flex:1;min-width:0;"><div style="font-size:13.5px;font-weight:700;word-break:break-word;">'+escH(r.file.name)+'</div><div class="muted" style="font-size:12px;" id="ptMsg'+i+'">'+escH(r.msg)+'</div></div></div>';
  if(r.state==='taught' && r.prof){
    h+='<input type="text" maxlength="80" placeholder="Book name \u2014 Publisher" value="'+escH(r.name)+'" oninput="PT.rows['+i+'].name=this.value" style="width:100%;box-sizing:border-box;margin:8px 0 4px;">'
     +'<div class="muted" style="font-size:11.5px;">Name it like <b>Book name \u2014 Publisher</b>: the part before the dash is matched against file names.</div>'
     +'<details style="margin-top:6px;"><summary style="cursor:pointer;font-size:13px;">Learned lines ('+r.prof.junk.length+') \u2014 untick any that could be real content</summary>'
     +r.prof.junk.map((k,j)=>'<label style="display:block;font-size:12px;margin:3px 0;word-break:break-word;"><input type="checkbox" '+(r.off.has(k)?'':'checked')+' onchange="ptLine('+i+','+j+',this.checked)"> '+escH((r.prof.pretty&&r.prof.pretty[k])||k)+'</label>').join('')+'</details>'
     +'<label style="display:block;font-size:12.5px;margin-top:6px;"><input type="checkbox" '+(r.pub!==false?'checked':'')+' onchange="PT.rows['+i+'].pub=this.checked"> Include when I publish</label>';
  }
  if(r.problems.length){
    const items=[]; r.problems.forEach(p=>p.items.forEach(it=>items.push(Object.assign({pages:p.pages},it))));
    h+='<details style="margin-top:6px;"><summary style="cursor:pointer;font-size:13px;">What did not read ('+r.problems.reduce((n,p)=>n+(p.missed||0),0)+')</summary><div style="font-size:12px;line-height:1.5;margin-top:4px;">'
     +r.problems.map(p=>'<div style="padding:3px 0;border-top:1px solid var(--border);"><b>Pages '+escH(p.pages)+'</b> \u2014 '+escH(p.sum)+'</div>').join('')
     +(items.length?items.slice(0,15).map(it=>'<div class="muted" style="font-size:11.5px;">Q'+escH(it.num)+' (pages '+escH(it.pages)+') \u2014 '+escH(CHECK_WHY[it.kind]||'')+'</div>').join(''):'')+'</div></details>';
  }
  return h+'</div>';
}
function ptRefreshRow(i){ const e=document.getElementById('ptRow'+i); if(e && PT.rows[i]) e.outerHTML=ptRowHtml(PT.rows[i],i); }
function ptLine(i,j,on){ const r=PT.rows[i]; if(!r||!r.prof) return; const k=r.prof.junk[j]; if(on) r.off.delete(k); else r.off.add(k); }
function ptList(){
  const host=document.getElementById('ptList'); if(!host) return;
  host.innerHTML=PT.rows.length ? PT.rows.map(ptRowHtml).join('') : '<div class="muted" style="margin:8px 0;">No PDFs chosen yet.</div>';
  const c=document.getElementById('ptCount'); if(c) c.textContent=PT.rows.length ? PT.rows.length+' of '+PT_MAX : '';
  const st=document.getElementById('ptStart'); if(st) st.disabled=PT.running || !PT.rows.some(r=>r.state==='wait');
  const sp=document.getElementById('ptStop'); if(sp){ sp.style.display=PT.running?'':'none'; sp.disabled=false; sp.textContent='Stop'; }
  const pk=document.getElementById('ptPick'); if(pk) pk.disabled=PT.running;
  ptFoot();
}
function ptFoot(){
  const host=document.getElementById('ptFoot'); if(!host) return;
  const taught=PT.rows.filter(r=>r.state==='taught'), prob=PT.rows.filter(r=>r.problems.length || r.state==='error' || r.state==='none');
  if(PT.running || (!taught.length && !prob.length)){ host.innerHTML=''; return; }
  let h='<div class="row" style="margin-top:10px;justify-content:flex-start;">';
  if(taught.length) h+='<button class="primary sm" onclick="ptPublish()">Publish '+taught.length+' book'+(taught.length===1?'':'s')+' to everyone</button><button class="secondary sm" onclick="ptDownloadRules()">Download rules file</button>';
  if(prob.length) h+='<button class="secondary sm" onclick="ptDownloadReport()">Download problem report</button>';
  host.innerHTML=h+'</div>';
}
async function ptRun(){
  if(PT.running) return;
  const todo=PT.rows.filter(r=>r.state==='wait'); if(!todo.length) return;
  PT.running=true; PT.cancel=false; ptList();
  const keep={n:pickedPdfName, t:pickedPdfTitle, agg:checkAgg, diag:lastParseDiag, ll:lastLearnedProfile, lh:lastHint, pe:pendingFurniture, mp:matchedProfiles, po:prettyOf};
  let lock=null; try{ if(navigator.wakeLock) lock=await navigator.wakeLock.request('screen'); }catch(e){}
  try{
    const lib=await ensurePdfJs();
    for(const r of todo){ if(PT.cancel) break; await ptOne(lib,r); ptRefreshRow(PT.rows.indexOf(r)); }
  }catch(e){ todo.forEach(r=>{ if(r.state==='wait' || r.state==='run'){ r.state='error'; r.err=pdfErrText(e); r.msg=r.err; } }); }
  finally{
    pickedPdfName=keep.n; pickedPdfTitle=keep.t; checkAgg=keep.agg; lastParseDiag=keep.diag; lastLearnedProfile=keep.ll; lastHint=keep.lh; pendingFurniture=keep.pe; matchedProfiles=keep.mp; prettyOf=keep.po;
    if(lock){ try{ lock.release(); }catch(e){} }
    PT.running=false; PT.rows.forEach((r,i)=>ptRefreshRow(i)); ptList();
    if(!PT.cancel) showToast('Finished reading '+todo.length+' PDF'+(todo.length===1?'':'s')+'.','info');
  }
}
async function ptOne(lib,row){
  const i=PT.rows.indexOf(row), say=m=>{ row.msg=m; const e=document.getElementById('ptMsg'+i); if(e) e.textContent=m; };
  row.state='run'; say('Opening\u2026'); ptRefreshRow(i);
  let pdf;
  try{ pdf=await lib.getDocument({data:await row.file.arrayBuffer(), verbosity:0}).promise; }
  catch(e){ row.state='error'; row.err=pdfErrText(e).replace(/ \u2014 paste the text manually instead\.?/,'.'); row.msg=row.err; return; }
  const N=pdf.numPages; row.pages=N;
  let title=''; try{ const m=await pdf.getMetadata(); const t=String((m&&m.info&&m.info.Title)||'').trim(); if(t.length>=4 && !/^(microsoft word|untitled|document\d*)/i.test(t) && !/\.(docx?|pdf|indd|pages)$/i.test(t)) title=t.slice(0,80); }catch(e){}
  if(title) row.name=ptGuessName(title);
  pickedPdfName=row.file.name; pickedPdfTitle=title;
  let nextS=1, resume=null;
  for(let s=1; s<=N; s=nextS){
    if(PT.cancel){ Object.assign(row, ptNewRow(row.file)); row.msg='Stopped. Tap Start to read it again.'; try{ pdf.destroy(); }catch(e){} return; }
    const e2=Math.min(N,s+PDF_RANGE_MAX-1), rs=resume; let tag=s+'\u2013'+e2; resume=null; nextS=e2+1;
    profReset(null); checkAgg={expected:0, found:0, items:[], samples:[], used:{}, sample:null};
    let r;
    try{ r=await pdfPagesToSegments(pdf,s,e2,m=>say(m.replace(/ of \d+/,' of '+N)), rs?{skipTo:rs.h0}:null); }
    catch(e){ row.win++; row.badWin++; row.problems.push({pages:tag, sum:'could not be read ('+String((e&&e.message)||e).slice(0,60)+')', items:[], missed:0, sample:''}); continue; }
    if(!r.segs.some(x=>x.text.trim())){ row.noText++; await ptTick(); continue; }
    { const cut=(e2<N) ? pdfCutLast(r,s) : null; if(cut){ nextS=cut.at; resume={h0:cut.h0}; tag=s+'\u2013'+(cut.at-1); } }   // a topic is never split between two windows
    row.win++;
    say('Finding questions on pages '+tag+' of '+N+'\u2026');
    const whole=r.segs.map(x=>(x.title?x.title+'\n':'')+x.text).join('\n\n');
    const fail=(label,why)=>checkAgg.items.push({label, num:'?', kind:'unread', head:why});
    try{
      if(r.headCount){
        for(let k=0;k<r.segs.length;k++){
          const sg=r.segs[k], lab=sg.title||('Part '+(k+1));
          try{ const f=parseSmart(sg.text,''); checkAdd(lab, f, lastParseDiag, sg.text); }catch(e){ fail(lab,'parser error: '+String((e&&e.message)||e).slice(0,60)); }
          await ptTick();
        }
      } else { const f=parseSmart(whole,''); checkAdd('Pages '+tag, f, lastParseDiag, whole); }
    }catch(e){ fail('Pages '+tag,'parser error: '+String((e&&e.message)||e).slice(0,60)); }
    const a=checkAgg, gap=Math.max(0,a.expected-a.found), ok=a.found>0 && gap===0 && !a.items.length;
    row.q+=a.found;
    if(ok){
      row.okWin++;
      let lr=null; try{ lr=learnFromUpload(); }catch(e){ console.warn('learn failed',e); }
      if(lr && (lr.kind==='new' || lr.kind==='updated') && lastLearnedProfile){ row.profs[lastLearnedProfile.id]=lastLearnedProfile; }
      else if(lr && lr.kind==='rejected') row.rejected=lr.fails;
      else if(lr && lr.kind==='known') row.known=true;
    } else {
      pendingFurniture=new Set(); row.badWin++;
      const sm=a.samples[0];
      row.problems.push({pages:tag, sum:'read '+a.found+' question'+(a.found===1?'':'s')+(gap?'; the pages show about '+a.expected+' answers':'')+(a.items.length?'; '+a.items.length+' not read':''), items:a.items.slice(0,25), missed:Math.max(gap,a.items.length), sample:(row.problems.length<3 && sm) ? String(sm.text).slice(0,25000) : ''});
    }
    await ptTick();
  }
  try{ pdf.destroy(); }catch(e){}
  const ps=Object.values(row.profs);
  if(ps.length){   // one entry per book: the lines of every part, with the first reading style found
    const junk=Array.from(new Set([].concat(...ps.map(p=>p.junk)))).slice(0,30), pretty=Object.assign({}, ...ps.map(p=>p.pretty||{}));
    row.prof={junk, pretty, strategy:(ps.find(p=>p.strategy)||{}).strategy||null};
  }
  const bad=row.problems.reduce((n,p)=>n+(p.missed||0),0), qs=row.q+' question'+(row.q===1?'':'s')+' in '+N+' page'+(N===1?'':'s');
  if(!row.win){ row.state='none'; row.msg='No selectable text \u2014 this looks like a scanned PDF.'; }
  else if(row.prof){ row.state='taught'; row.msg='Read '+qs+'. Learned '+row.prof.junk.length+' repeated header/footer line'+(row.prof.junk.length===1?'':'s')+'.'+(row.badWin?' '+row.badWin+' part'+(row.badWin===1?'':'s')+' did not read completely.':''); }
  else if(row.rejected && !row.problems.length){ row.state='rejected'; row.msg='Read '+qs+'. What it learned would change how '+row.rejected.length+' saved layout'+(row.rejected.length===1?'':'s')+' read, so it was not kept.'; }
  else if(row.problems.length){ row.state='problem'; row.msg='Read '+qs+'. '+row.badWin+' part'+(row.badWin===1?'':'s')+' did not read completely ('+bad+' question'+(bad===1?'':'s')+' missing or unread) \u2014 nothing learned from it.'; }
  else { row.state='known'; row.msg='Read '+qs+' completely. '+(row.known?'Already known to the app':'No repeated header/footer lines found')+' \u2014 nothing new to learn.'; }
}
function ptPackBooks(onlyTicked){
  return PT.rows.filter(r=>r.state==='taught' && r.prof && (!onlyTicked || r.pub!==false)).map(r=>({
    name:String(r.name||'').replace(/\s+/g,' ').trim().slice(0,80), r,
    junkKeys:poolClean(r.prof.junk.filter(k=>!r.off.has(k))), strategy:paStrat(r.prof.strategy)}));
}
async function ptPublish(){
  const bs=ptPackBooks(true);
  if(!bs.length){ showToast('Nothing ticked to publish.','info'); return; }
  for(const b of bs){
    if(!b.name){ showToast('Give \u201c'+b.r.file.name+'\u201d a book name first.','error'); return; }
    if(b.junkKeys.length<2){ showToast('\u201c'+b.name+'\u201d has too few ticked lines left to share.','error'); return; }
  }
  if(!confirm('Publish '+bs.length+' book'+(bs.length===1?'':'s')+' to all students? You can remove any entry later.')) return;
  await paPublishAndReturn(bs.map(b=>({name:b.name, junk:b.junkKeys, strategy:b.strategy, aka:[], drop:[]})));
}
function ptDownloadRules(){
  const bs=ptPackBooks(false); if(!bs.length) return;
  const pack={format:PK_FORMAT, version:1, created:new Date().toISOString().slice(0,10), note:'Made by Train from PDFs.',
    books:bs.map(b=>({name:b.name||ptGuessName(b.r.file.name), junk:b.junkKeys.map(k=>String((b.r.prof.pretty&&b.r.prof.pretty[k])||k)), strategy:b.strategy||undefined}))};
  shareFile(JSON.stringify(pack,null,1),'testmaker-parser-rules-'+pack.created+'.json');
}
function ptReportText(){
  const L=['TEST MAKER PARSER TRAINING REPORT','Build: '+APP_BUILD+' | '+new Date().toISOString(),'PDFs read: '+PT.rows.length,''];
  PT.rows.forEach(r=>{
    L.push('=== '+r.file.name+' ('+r.pages+' pages) ===','Result: '+r.msg);
    if(r.prof) L.push('Learned header/footer lines: '+r.prof.junk.map(k=>(r.prof.pretty&&r.prof.pretty[k])||k).join(' | ')+(r.prof.strategy?' | reading style: '+r.prof.strategy:''));
    r.problems.forEach(p=>{
      L.push('', '-- Pages '+p.pages+': '+p.sum);
      p.items.forEach(it=>L.push('   Q'+it.num+' ('+(it.label||'')+') \u2014 '+(CHECK_WHY[it.kind]||'')+(it.head?' | starts: '+String(it.head).slice(0,100):'')));
      if(p.sample) L.push('<text-sample pages="'+p.pages+'">', p.sample, '</text-sample>');
    });
    L.push('');
  });
  return L.join('\n');
}
function ptDownloadReport(){ shareFile(ptReportText(),'parser-training-report-'+new Date().toISOString().slice(0,10)+'.txt'); }

/* ---------- Publishing (shared by both ways in): additive, and an existing entry is only ever EXTENDED ---------- */
async function paPublishBooks(books){
  const fs=firebase.firestore(), col=fs.collection('sourcePool'), TS=firebase.firestore.FieldValue.serverTimestamp();
  const snap=await col.get(), live=snap.docs.map(d=>Object.assign({id:d.id},d.data())).filter(p=>!p.off && Array.isArray(p.junk));
  const batch=fs.batch(); let added=0, updated=0, same=0;
  books.forEach(bk=>{
    const J=new Set(bk.junk), hit=live.find(p=>{ const pj=new Set(p.junk.map(String)); let h=0; J.forEach(k=>{ if(pj.has(k)) h++; }); return h>=2 || (h===1 && J.size===1 && pj.size===1); });
    if(hit){
      const old=hit.junk.map(String), junk=Array.from(new Set(old.concat(bk.junk))).slice(0,30);
      const drop=Array.from(new Set((hit.drop||[]).concat(bk.drop||[]))).slice(0,20), aka=Array.from(new Set((hit.aka||[]).concat(bk.aka||[]))).slice(0,5);
      if(junk.length===old.length && drop.length===(hit.drop||[]).length && aka.length===(hit.aka||[]).length && (!bk.strategy || bk.strategy===hit.strategy)){ same++; return; }
      const upd={junk, ts:TS}; if(bk.strategy) upd.strategy=bk.strategy; if(drop.length) upd.drop=drop; if(aka.length) upd.aka=aka;
      batch.update(col.doc(hit.id), upd); updated++;
    } else {
      const doc={name:bk.name, junk:bk.junk, strategy:bk.strategy||null, subs:1, v:1, off:false, ts:TS};   // the same shape the pool has always had; the two extra fields appear only when used
      if(bk.drop && bk.drop.length) doc.drop=bk.drop; if(bk.aka && bk.aka.length) doc.aka=bk.aka;
      batch.set(col.doc(), doc); added++;
    }
  });
  if(added || updated) await batch.commit();
  return {added, updated, same};
}
async function paPublishAndReturn(books){
  try{
    const r=await paPublishBooks(books), bits=[]; if(r.added) bits.push(r.added+' new'); if(r.updated) bits.push(r.updated+' extended'); if(r.same) bits.push(r.same+' already there');
    showToast('Published \u2713 '+bits.join(', ')+'. Students get it on their next start.','info');
    await openPoolAdmin(); poolSync();
  }catch(e){ showToast('Failed: '+((e&&e.message)||e)+' \u2014 if it says permission denied, publish the latest Firestore rules.','error'); }
}

/* ---------- B) Rules file ---------- */
const PK_SPEC=`You are helping me improve the PDF reader (the "parser") of my study app, Test Maker. Study the PDFs I attach (up to 10) and give me ONE JSON file named testmaker-parser-rules.json that I will upload in the app's admin section. Reply with the file (as a download, or one code block) and a short list of anything you could not handle.

The file holds rules for one or more books. Rules are DATA only, never code. This is the exact format:

{
  "format": "testmaker-parser-rules",
  "version": 1,
  "note": "optional, a few words",
  "books": [
    {
      "name": "Ghatnachakra Indian Polity \u2014 Ghatnachakra Publications",
      "aka": ["polity ghatnachakra part 4"],
      "junk": ["Ghatnachakra Indian Polity and Governance", "Page 12"],
      "dropLines": ["^visit our website for more .{0,40}$"],
      "strategy": "standard",
      "sample": {
        "text": "1. The unit of force is :\\n(a) Newton (b) Joule\\n(c) Watt (d) Pascal\\nAns. (a)\\nForce is measured in newton.\\n2. ...",
        "count": 5,
        "keys": "abcda",
        "forbid": ["Ghatnachakra Indian Polity"]
      }
    }
  ]
}

Field rules:
- name: "Book name \u2014 Publisher". The part before the dash needs at least 2 real words that also appear in the PDF's file name or title (the app recognises a book by them).
- aka (optional): up to 5 other names the same book goes by in file names.
- junk: lines that print again and again \u2014 running headers, footers, page labels, watermarks \u2014 copied EXACTLY as they appear in the extracted text. Digits may differ from page to page (the app ignores digits). Maximum 30 lines per book. Never include a question line, an option line, an answer line, an explanation, a heading that is real content, or a single structural word such as "Explanation" or "Notes". No e-mail addresses or web links here.
- dropLines (optional, maximum 20): full-line patterns for noise whose wording varies. Each is a JavaScript regular expression source that must start with ^ and end with $, with no back-references, no look-behind and no nested repeats. They are only used for this book. Use them sparingly.
- strategy (optional): one of "original rules", "standard", "notes kept", "no old-font filter", "one sequence", "plain". Only if you are sure the book reads better that way.
- sample (strongly recommended): 3 to 8 consecutive questions copied as plain text from the PDF, including the repeated lines that sit between them. "count" is how many questions the sample holds; "keys" is the correct option letter of each, in order (a-e; use - when none). "forbid" (optional) lists texts that must NOT survive inside any question, option or explanation once the rules are applied (for example the header text). The app refuses a book whose rules do not make the sample read exactly as promised.

How to find the junk: look at the text page by page; a line at the same place on at least 40% of the pages is a header, footer or watermark.

Do not invent rules for deeper problems (questions not recognised at all, answers not matched to questions, options that are pictures, scanned pages). Describe them in "note" and in your reply instead: those need a change to the app's code, not a rules file.`;
function pkCopySpec(btn){ copyText(PK_SPEC).then(ok=>{ showToast(ok?'Instructions copied \u2713 Paste them into a Claude chat together with your PDFs.':'Could not copy automatically.', ok?'info':'error'); }); }
function pkOpen(){
  if(!poolAdmin()){ showToast('Sign in with the admin Google account first.','error'); return; }
  PK={res:[], note:''}; pkDraw();
}
function pkDraw(){
  ptSheet(ptHead('Teach the parser \u2014 rules file','paRender()')
    +''
   +'<textarea id="pkText" placeholder="Paste the rules file here\u2026" style="min-height:110px;margin:6px 0;"></textarea>'
   +'<div class="row" style="justify-content:flex-start;"><button class="primary sm" onclick="pkCheck()">Check rules</button><button class="secondary sm" onclick="document.getElementById(\'pkFile\').click()">Choose file</button><button class="secondary sm" onclick="pkCopySpec(this)">Copy instructions for Claude</button></div>'
   +'<input type="file" id="pkFile" accept=".json,.txt,application/json,text/plain" style="display:none;" onchange="pkLoadFile(this)">'
   +'<div id="pkOut"></div>');
}
async function pkLoadFile(inp){
  const f=inp.files&&inp.files[0]; inp.value=''; if(!f) return;
  try{ document.getElementById('pkText').value=await f.text(); pkCheck(); }catch(e){ showToast('Could not read that file.','error'); }
}
function pkParse(text){
  let t=String(text||'').replace(/^\uFEFF/,'').trim(); const m=/^```[A-Za-z]*\s*\n([\s\S]*?)\n?```\s*$/.exec(t); if(m) t=m[1];
  if(!t) return {error:'Nothing to check \u2014 paste the rules file or choose it.'};
  if(t.length>2500000) return {error:'The file is too big (over 2.5 MB).'};
  let j; try{ j=JSON.parse(t); }catch(e){ return {error:'The text is not valid JSON ('+String((e&&e.message)||e).slice(0,70)+'). Ask Claude to send the file again.'}; }
  if(!j || typeof j!=='object' || j.format!==PK_FORMAT) return {error:'This is not a Test Maker rules file (it should say \u201cformat\u201d: \u201c'+PK_FORMAT+'\u201d).'};
  if(Number(j.version)!==1) return {error:'This rules file version is not supported by the app.'};
  if(!Array.isArray(j.books) || !j.books.length) return {error:'The file has no books in it.'};
  if(j.books.length>40) return {error:'Too many books in one file (maximum 40).'};
  return {pack:j};
}
function pkVerify(cand, s, name){
  const sm=matchedProfiles, sd=lastParseDiag, sp=disablePool, sg=gateExtra, sn=pickedPdfName, st=pickedPdfTitle, out={};
  const sig=f=>f.length+' question'+(f.length===1?'':'s')+', answers '+(f.map(q=>q.correctKey||'-').join('')||'none');
  const dump=f=>f.map(q=>q.text+'\n'+q.options.map(o=>o.text).join('\n')+'\n'+(q.explanation||'')).join('\n').toLowerCase();
  const dirty=(f,fb)=>fb.filter(x=>dump(f).indexOf(x.toLowerCase())>=0);
  try{
    disablePool=true; pickedPdfName=name; pickedPdfTitle='';   // the book is "opened" under its own name, exactly as a student's file would be
    gateExtra=null; matchedProfiles=new Set(); const b=parseSmart(s.text,'');
    gateExtra=cand; matchedProfiles=new Set(); const a=parseSmart(s.text,'');
    out.applied=matchedProfiles.has(cand.id);
    out.before=sig(b); out.after=sig(a); out.beforeDirty=dirty(b,s.forbid); out.afterDirty=dirty(a,s.forbid);
    out.ok=a.length===s.count && a.map(q=>q.correctKey||'-').join('')===s.keys && !out.afterDirty.length;
  }catch(e){ out.error=String((e&&e.message)||e).slice(0,80); }
  finally{ matchedProfiles=sm; lastParseDiag=sd; disablePool=sp; gateExtra=sg; pickedPdfName=sn; pickedPdfTitle=st; }
  return out;
}
const pkNameOk=n=>bookWords(String(n).split(/\s[\u2014|\-]\s/)[0]).length>=2;
function pkBook(b,i){
  const r={name:'', ok:false, why:[], warn:[], cand:null, ver:null, inc:true};
  if(!b || typeof b!=='object' || Array.isArray(b)){ r.name='Book '+(i+1); r.why.push('this entry is not a book'); return r; }
  const name=String(b.name||'').replace(/\s+/g,' ').trim().slice(0,80); r.name=name;
  if(!name) r.why.push('it has no name');
  // junk lines: exact printed lines, compared the way the app always compares header/footer lines (case, spaces and digits ignored)
  const keys=[], seen=new Set(); let skipped=0;
  (Array.isArray(b.junk)?b.junk:[]).forEach(x=>{
    const t=String(x==null?'':x).trim(); if(!t || t.length>200 || FURN_MARK.test(t)){ skipped++; return; }
    const k=normFurn(t); if(seen.has(k)) return; seen.add(k); if(JUNK_STRUCT.test(k)){ skipped++; return; } keys.push(k);
  });
  const junk=poolClean(keys); skipped+=keys.length-junk.length;
  if(skipped) r.warn.push(skipped+' junk line'+(skipped===1?' was':'s were')+' left out (question/option/answer-looking, a structural word, too short or long, containing a link or e-mail, or beyond 30)');
  const drop=[], dseen=new Set();
  (Array.isArray(b.dropLines)?b.dropLines:[]).forEach(x=>{ const s=String(x==null?'':x); if(dseen.has(s)) return; dseen.add(s); if(dropSafe(s) && drop.length<20) drop.push(s); else r.warn.push('pattern not accepted: '+s.slice(0,50)); });
  let strategy=null; if(b.strategy!=null && b.strategy!==''){ if(PARSE_STRATEGIES.some(x=>x[0]===b.strategy)) strategy=b.strategy; else r.warn.push('unknown reading style \u201c'+String(b.strategy).slice(0,30)+'\u201d ignored'); }
  const aka=(Array.isArray(b.aka)?b.aka:[]).map(x=>String(x==null?'':x).replace(/\s+/g,' ').trim().slice(0,80)).filter(Boolean).slice(0,5);
  if(!junk.length && !drop.length) r.why.push('it has no usable junk lines or patterns');
  if(drop.length && !junk.length && !(pkNameOk(name) || aka.some(pkNameOk))) r.why.push('it has only line patterns, so its name needs at least 2 real words before any dash');
  else if(!(pkNameOk(name) || aka.some(pkNameOk))) r.warn.push('the name has fewer than 2 words before the dash, so the book can only be recognised by its repeated lines');
  let samp=null;
  if(b.sample!=null){
    const s=b.sample, fb=Array.isArray(s&&s.forbid)?s.forbid.map(x=>String(x==null?'':x)).filter(x=>x.length>=3&&x.length<=80).slice(0,10):[];
    if(s && typeof s.text==='string' && s.text.length>=40 && s.text.length<=60000 && Number.isInteger(s.count) && s.count>=1 && s.count<=300 && typeof s.keys==='string' && /^[a-e*\-]+$/i.test(s.keys) && s.keys.length===s.count) samp={text:s.text, count:s.count, keys:s.keys.toLowerCase(), forbid:fb};
    else r.warn.push('the sample is not usable (it needs text, a count and one answer letter per question), so the rules are not verified on text');
  }
  if(r.why.length) return r;
  r.cand={id:'k'+Date.now().toString(36)+i, pool:true, name, junk, strategy};
  if(drop.length) r.cand.drop=drop; if(aka.length) r.cand.aka=aka;
  let fails=[]; try{ fails=gateCandidate(r.cand); }catch(e){ fails=['(the check crashed)']; }
  if(fails.length) r.why.push('it would change how '+fails.length+' saved test layout'+(fails.length===1?'':'s')+' read ('+fails.slice(0,3).join('; ')+')');
  else if(samp){
    r.ver=pkVerify(r.cand, samp, name);
    if(r.ver.error) r.why.push('the sample check crashed ('+r.ver.error+')');
    else{
      if(!r.ver.ok) r.why.push('with the rules the sample reads as '+r.ver.after+(r.ver.afterDirty.length?' and still contains \u201c'+r.ver.afterDirty[0].slice(0,40)+'\u201d':'')+', not '+samp.count+' questions with answers '+samp.keys);
      if(!r.ver.applied) r.warn.push('the rules did not switch on for the sample \u2014 it should include the repeated lines');
    }
  } else r.warn.push('no sample, so the rules were tested against the saved layouts only');
  r.ok=!r.why.length; return r;
}
async function pkCheck(){
  const out=document.getElementById('pkOut'); if(!out) return;
  const p=pkParse(document.getElementById('pkText').value);
  if(p.error){ PK.res=[]; out.innerHTML='<div class="card" style="margin:10px 0;padding:10px;"><b>Cannot use this file</b><div style="font-size:13px;margin-top:4px;color:var(--red);">'+escH(p.error)+'</div></div>'; return; }
  const bs=p.pack.books; PK.note=String(p.pack.note||'').slice(0,300); PK.res=[];
  out.innerHTML='<div class="muted" id="pkProg" style="margin:10px 0;">Checking\u2026</div>';
  for(let i=0;i<bs.length;i++){ const e=document.getElementById('pkProg'); if(e) e.textContent='Checking book '+(i+1)+' of '+bs.length+' against all saved test layouts\u2026'; await ptTick(); PK.res.push(pkBook(bs[i],i)); }
  pkShow();
}
function pkShow(){
  const out=document.getElementById('pkOut'); if(!out) return;
  const ok=PK.res.filter(r=>r.ok);
  let h='<div style="margin:10px 0 4px;font-size:13.5px;"><b>'+ok.length+' of '+PK.res.length+' book'+(PK.res.length===1?'':'s')+' passed.</b></div>'+(PK.note?'<div class="muted" style="font-size:12px;">Note in the file: '+escH(PK.note)+'</div>':'');
  PK.res.forEach((r,i)=>{
    const c=r.cand;
    h+='<div class="card" style="margin:8px 0;padding:10px;"><div style="display:flex;gap:8px;align-items:flex-start;"><div style="font-size:18px;line-height:1.2;">'+(r.ok?'\u2705':'\u274C')+'</div><div style="flex:1;min-width:0;"><div style="font-size:13.5px;font-weight:700;word-break:break-word;">'+escH(r.name||('Book '+(i+1)))+'</div>'
     +(c?'<div class="muted" style="font-size:12px;">'+c.junk.length+' repeated line'+(c.junk.length===1?'':'s')+(c.drop?' \u00b7 '+c.drop.length+' pattern'+(c.drop.length===1?'':'s'):'')+' \u00b7 style: '+escH(c.strategy||'standard')+(c.aka?' \u00b7 '+c.aka.length+' other name'+(c.aka.length===1?'':'s'):'')+'</div>':'')+'</div></div>';
    if(r.ver && !r.ver.error) h+='<div style="font-size:12.5px;margin-top:6px;">Sample: without the rules <b>'+escH(r.ver.before)+'</b>'+(r.ver.beforeDirty.length?' (header text inside the questions)':'')+' \u2192 with the rules <b>'+escH(r.ver.after)+'</b> '+(r.ver.ok?'\u2713':'\u2717')+'</div>';
    r.why.forEach(w=>{ h+='<div style="font-size:12.5px;margin-top:4px;color:var(--red);">Not accepted: '+escH(w)+'.</div>'; });
    r.warn.forEach(w=>{ h+='<div class="muted" style="font-size:12px;margin-top:3px;">'+escH(w)+'.</div>'; });
    if(r.ok){
      h+='<input type="text" maxlength="80" value="'+escH(r.name)+'" placeholder="Book name \u2014 Publisher" oninput="PK.res['+i+'].name=this.value" style="width:100%;box-sizing:border-box;margin:8px 0 4px;">'
       +'<details style="margin-top:4px;"><summary style="cursor:pointer;font-size:13px;">See the lines and patterns</summary>'+c.junk.map(k=>'<div style="font-size:12px;margin:3px 0;word-break:break-word;">'+escH(k)+'</div>').join('')+(c.drop||[]).map(k=>'<div style="font-size:12px;margin:3px 0;word-break:break-word;">pattern: '+escH(k)+'</div>').join('')+'</details>'
       +'<label style="display:block;font-size:12.5px;margin-top:6px;"><input type="checkbox" '+(r.inc?'checked':'')+' onchange="PK.res['+i+'].inc=this.checked"> Include when I publish</label>';
    }
    h+='</div>';
  });
  if(ok.length) h+='<div class="row" style="margin-top:10px;justify-content:flex-start;"><button class="primary sm" onclick="pkPublish()">Publish passed books to everyone</button></div>';
  out.innerHTML=h;
}
async function pkPublish(){
  const rs=PK.res.filter(r=>r.ok && r.inc), books=[];
  if(!rs.length){ showToast('Nothing ticked to publish.','info'); return; }
  for(const r of rs){
    const name=String(r.name||'').replace(/\s+/g,' ').trim().slice(0,80), c=r.cand;
    if(!name){ showToast('Every book you publish needs a name.','error'); return; }
    if(!c.junk.length && !(pkNameOk(name) || (c.aka||[]).some(pkNameOk))){ showToast('\u201c'+name+'\u201d has only line patterns, so its name needs at least 2 real words before any dash.','error'); return; }
    books.push({name, junk:c.junk, strategy:c.strategy, aka:c.aka||[], drop:c.drop||[]});
  }
  if(!confirm('Publish '+books.length+' book'+(books.length===1?'':'s')+' to all students? You can remove any entry later.')) return;
  await paPublishAndReturn(books);
}
function learnNoteText(r){
  if(!r || r.kind==='known') return '';
  if(r.kind==='rejected') return 'Source layout not saved: it would have changed how '+r.fails.length+' saved test layout(s) read.';
  return 'Learned this source: '+r.lines+' repeated header/footer line(s) will be removed automatically next time.'+(r.fixture?' Saved as a regression test.':'');
}
async function pdfPagesToText(pdf, startP, endP, setStatus){
  const pages=pdfDropRunning(await pdfBuildPages(pdf, startP, endP, setStatus));
  return pages.map(pg=>pdfLineOut(pg).join('\n')).join('\n\n');
}
/* ---------- Heading detection (multi-topic import) ----------
   A heading is a short, upright, mostly-letters line printed clearly BIGGER than the body text of the chosen pages (>= 1.3x the
   commonest font size), that is not a watermark and does not repeat page after page. "I. Ancient History of India" style lines
   (Roman numeral + title) are SUBJECT headings; every other heading starts a new TOPIC. Consecutive heading lines are one wrapped title. */
const HEAD_BAD=/(?:free\s?pdf|@|click here|search on|telegram|www\.|https?:)/i;
const HEAD_ROMAN=/^(?:I{1,3}|IV|VI{0,3}|IX|X)\.\s+[A-Za-z]/;
function pdfFindHeadings(pages){
  const freq={}; pages.forEach(pg=>pg.forEach(l=>{ if(!l.rot && l.size) freq[l.size]=(freq[l.size]||0)+l.t.trim().length; }));
  let body=0, bc=-1; for(const k in freq) if(freq[k]>bc){ bc=freq[k]; body=+k; }
  const norm=t=>t.toLowerCase().replace(/\d+/g,'#').replace(/\s+/g,''), rep={};
  const big=l=>!l.rot && !l.edge && l.size>=body*1.3;      // repeats are counted among big lines only: a body line that merely says "Buddhism" is not a running header
  pages.forEach((pg,pi)=>{ const seen=new Set(); pg.forEach(l=>{ if(!big(l)) return; const k=norm(l.t); if(k && !seen.has(k)){ seen.add(k); (rep[k]=rep[k]||[]).push(pi); } }); });
  /* A RUNNING header (same words at the top of page after page) is not a heading. A chapter title that simply comes back later in the book
     ("Miscellaneous" ends Physics, Chemistry and Biology) is: so only a line seen on neighbouring pages, or on a large share of the pages, counts as running. */
  const running=k=>{ const a=rep[k]; if(!a || a.length<2 || pages.length<3) return false; if(a.length>=Math.max(4,pages.length*0.5)) return true; let st=1, mx=1; for(let i=1;i<a.length;i++){ st = (a[i]-a[i-1]===1) ? st+1 : 1; if(st>mx) mx=st; } return mx>=3 || (mx===2 && pages.length<6); };   /* a title on exactly TWO neighbouring pages of a longer import is a chapter opener printed twice, not a running header (3 or more pages in a row is) */
  pages.forEach(pg=>{ let prev=null; pg.forEach(l=>{
    const t=l.t.trim(), letters=(t.match(/[A-Za-z]/g)||[]).length, numeral=/^(?:I{1,3}|IV|VI{0,3}|IX|X)\.$/.test(t);
    const wrapped = prev && prev.head && prev.size===l.size && /^[a-z]/.test(t) && !/^\(?[a-eA-E]\)/.test(t) && t.length<=60;   // "VI. Deficiency, Non-Contagious" / "and Other Diseases"
    l.head = body>0 && !l.rot && !l.edge && l.size>=body*1.3 && t.length<=110 && !HEAD_BAD.test(t) && !(running(norm(l.t))) && !/^\(?[a-eA-E]\)/.test(t)
      && (numeral || (t.length>=3 && letters>=t.replace(/\s/g,'').length*0.6 && (/^[A-Z0-9]/.test(t) || wrapped) && !/[\u00C0-\u00FF$~\u0900-\u097F]/.test(t)));
    prev=l;
  }); });
  /* "I. Physics" is a SUBJECT heading only when it is printed clearly bigger than the chapter titles. "I. Skeletal and Muscle System" under the chapter
     "Human Anatomy and Physiology" is printed at chapter size: it is a TOPIC of that chapter, and must split the chapter like any other heading. */
  const hf={}; pages.forEach(pg=>pg.forEach(l=>{ if(l.head && !HEAD_ROMAN.test(l.t.trim()) && !/^(?:I{1,3}|IV|VI{0,3}|IX|X)\.?$/.test(l.t.trim())) hf[l.size]=(hf[l.size]||0)+1; }));
  let topic=0, tc=-1; for(const k in hf) if(hf[k]>tc){ tc=hf[k]; topic=+k; }
  pages.forEach(pg=>pg.forEach(l=>{ if(l.head && (HEAD_ROMAN.test(l.t.trim()) || /^(?:I{1,3}|IV|VI{0,3}|IX|X)\.?$/.test(l.t.trim()))) l.subj = !topic || l.size>=topic*1.25; }));
  return body;
}
function pdfSegmentPages(pages){
  const segs=[]; let cur={title:'',subject:'',lines:[]}, subject='', headCount=0, lastHead=false, romanOnly=false, parent='';
  const hasText=()=>cur.lines.some(x=>x.trim());
  const flush=()=>{ cur.text=cur.lines.join('\n').trim(); delete cur.lines; if(cur.text||cur.title) segs.push(cur); };
  const ROM=/^(?:I{1,3}|IV|VI{0,3}|IX|X)\.\s+/, LET=/^[A-Z]\.\s+(?=\S)/;
  const childOf=(par,kid)=>par ? par+' \u2013 '+kid : kid;
  pages.forEach((pg,pi)=>{
    if(pi>0) cur.lines.push('');                                  // keep the blank line between pages
    pg.forEach(l=>{
      let t=l.t.trim();
      if(l.head){
        headCount++;
        const numeralOnly=/^(?:I{1,3}|IV|VI{0,3}|IX|X)\.?$/.test(t);
        if(numeralOnly && l.subj!==false){ romanOnly=true; return; }                      // the numeral "I." printed as its own item, the title follows
        if(romanOnly){ t='I. '+t; romanOnly=false; }
        if(HEAD_ROMAN.test(t) && l.subj!==false){                                         // SUBJECT heading: names the subject, never splits or starts a topic
          subject=t.replace(/^[IVX]+\.\s*/,'').trim(); cur.subject=subject;                // (pdf.js can deliver it after the first topic's title and notes, so it must not cut that topic)
          return;
        }
        const kid = ROM.test(t) || (parent && LET.test(t));                               // "II. Digestive System" / "B. Hydrogen and its Compounds": a topic INSIDE the chapter above
        if(kid){
          const name=t.replace(ROM,'').replace(LET,'').trim();
          if(lastHead && !hasText() && cur.kind==='chapter'){ cur.title=childOf(cur.title,name); cur.kind='kid'; return; }   // chapter title straight followed by its first topic
          flush(); cur={title:childOf(parent,name),subject,lines:[],kind:'kid',pgi:pi,h0:t}; lastHead=true; return;
        }
        if(lastHead && !hasText()){ cur.title=(cur.title?cur.title+' ':'')+t; if(cur.kind!=='kid') parent=cur.title; return; }   // wrapped title, or the title right under a subject heading
        if(cur.kind==='chapter' && cur.page===pi-1 && cur.title.toLowerCase().replace(/[^a-z0-9]/g,'')===t.toLowerCase().replace(/[^a-z0-9]/g,'')){ return; }   // the same chapter title printed again on the very next page: the chapter goes on, it does not start again
        flush(); cur={title:t,subject,lines:[],kind:'chapter',page:pi,pgi:pi,h0:t}; parent=t; lastHead=true; return;
      }
      lastHead=false; romanOnly=false; if(!l.tbx) cur.lines.push(l.tb!==undefined?l.tb:l.t);
    });
  });
  flush();
  segs.forEach(sg=>{ delete sg.kind; delete sg.page; });
  return {segs, headCount};
}
async function pdfPagesToSegments(pdf, startP, endP, setStatus, opts){
  const pages=pdfDropRunning(await pdfBuildPages(pdf, startP, endP, setStatus));
  pdfFindHeadings(pages);
  if(opts && opts.skipTo && pages.length){   // an automatic window that carries on from the last one starts at that topic's heading: what is printed above it on this first page was already read with the previous window
    const nk=t=>String(t).trim().toLowerCase().replace(/\d+/g,'#').replace(/\s+/g,''), k=nk(opts.skipTo), i=pages[0].findIndex(l=>l.head && nk(l.t)===k);
    if(i>0) pages[0]=pages[0].slice(i);
  }
  return pdfSegmentPages(pages);
}
/* Automatic page windows: the topic that is still running at the end of the window is left out, and the next window starts at its heading, so a topic is never split between two windows.
   Returns {at: page where the next window starts, h0: its heading, title} (and removes that topic from r.segs), or null when nothing can be cut. */
function pdfCutLast(r, startP){
  const segs=r.segs, last=segs[segs.length-1];
  if(!r.headCount || segs.length<2 || !last || last.pgi==null || !last.h0 || !segs.slice(0,-1).some(x=>x.text.trim())) return null;
  const at=startP+last.pgi; if(at<=startP) return null;   // always moves forward
  segs.pop(); return {at, h0:last.h0, title:last.title||last.h0};
}
function tagKeywordOk(namePart){
  const compact = namePart.replace(/[.\s]/g,'').toUpperCase();
  const hasKeyword = /(PRE|PRELIM|MAINS?|EXAM|PCS|PSC|IAS|UPSC|BPSC|RAS|RTS|CDS|NDA|SSC|SPL|GIC)/.test(compact);
  const hasRO = /[.\s]A?\.?R\.?O\.?(?:[.\s\/]|$)/i.test(' '+namePart+' ');
  return hasKeyword || hasRO;
}
function extractExamTag(line){
  const trimmed = line.trim();
  if(!trimmed) return null;
  const m = trimmed.match(/^((?:\d{1,3}(?:st|nd|rd|th)\s+)?.*?)\s*[-.]?\s*((?:19|20)\d{2})\s*$/i);
  if(!m) return null;
  const namePart = m[1].trim();
  const year = m[2];
  if(!namePart || namePart.length>70) return null;
  if(!/^[A-Z0-9]/i.test(namePart)) return null;
  if(/[?]/.test(namePart)) return null;
  if(!tagKeywordOk(namePart)) return null;
  return (namePart + ' ' + year).replace(/\s+/g,' ').trim();
}
/* A tag stuck onto the end of the last option's own text with no line break before it — how a
   BPSC-style "42nd BPSC 2024" tag was slipping into option (d)/(e)'s text. */
function extractTrailingTag(str){
  if(!str) return null;
  const m = str.match(/[,;]?\s*((?:\d{1,3}(?:st|nd|rd|th)\s+)?[A-Z][A-Za-z.\/&]*(?:\s+[A-Za-z.\/&()]+){0,3})\s*[-,]?\s*((?:19|20)\d{2})\s*\)?\s*$/);
  if(!m) return null;
  const namePart = m[1].trim();
  const year = m[2];
  if(!tagKeywordOk(namePart)) return null;
  return {tag:(namePart+' '+year).replace(/\s+/g,' ').trim(), stripLen:m[0].length};
}
/* "Match the following" rows carry their own reliable signal, verified against 197 pages of a
   real exam PDF (266 genuine rows, zero false positives): the left list is always a bare letter
   marker ("A."), the right list a number OR roman numeral, either in "(1)"/"(i)" parenthesised
   form or "1."/"i." period form -- both ending up on the same merged line ("A. Nevasa (1)
   Rajasthan", "A. Rig Veda i. Gopatha"). Requiring the text right after the marker to start with
   a capital letter (as every real example does) screens out incidental digits/initials in normal
   prose (e.g. "H. Mackay in 1935-36...", "A. H. Longhurst, Robert Sewell...") without missing any
   genuine row. Force a clear gap right at that boundary. */
function spaceOutMatchingLists(text){
  const MARKER = '(?:\\((\\d{1,2}|[ivxIVX]{1,4})\\)|(\\d{1,2}|[ivxIVX]{1,4})\\.)';
  const re = new RegExp('^([A-Za-z])\\.\\s*([^\\d(]*?)\\s+' + MARKER + '\\s*(?=[A-Z])(.+)$');
  return text.split('\n').map(line=>{
    const m = line.match(re);
    if(!m) return line;
    const letter = m[1], leftText = m[2], marker = m[3]||m[4], rightText = m[5];
    if(!leftText.trim() || !rightText.trim()) return line;
    return `${letter}. ${leftText.trim()}     ${marker}. ${rightText.trim()}`;
  }).join('\n');
}
/* ---------- Split-word repair ----------
   Old PDF imports left gaps inside words: ligatures ("fi rst", "of fi cials", "ef fi cient") and drop caps ("N ow").
   New imports are already read correctly; this repairs text that is already saved, and any pasted text. It only joins
   when the result is a word we know (a built-in list of common words, or a word that already appears elsewhere in the
   bank), so ordinary text such as "A man" or "the first" is never touched. (No regex look-behind: older iPhones reject it.) */
const MEND_KNOWN = new Set(('first firstly official officials officer officers office offices financial finance final finally find finding findings fine fire firm fiscal fish fit fitted fix fixed flag flags flat flight flood floor flow flows flora fluid effect effects effective effectively efficient efficiency difference differences different differently difficult difficulty affect affected affairs afford offer offered offering suffer sufficient sufficiently traffic benefit benefits profit profits profile scientific scientist specific specifically artificial conflict conflicts influence influenced inflation reflect reflection confirm confirmed define defined definition refine refined certified notified identified classified modified justified qualified amplified ratified verified unified fifth fifty fifteen fibre fiber fiction field fields figure figures file filed filing film filter fight fighter fund funds fulfil fulfilled inflow outflow overflow workflow staff stiff stuff cliff cuff diffuse diffusion effort efforts offset offence offense official\'s buffer buffet coefficient proficient deficit deficiency proficiency insufficient inefficient signi ficant significant significance magnificent sacrifice sacrificed superficial suffix prefix affix fixture ultimatum flexible flexibility flourish flavour flavor flock flame flash flaw fleet flesh flew flies flint fluctuate fluctuation fluent fluoride flush flute flux fly flying floated floating flooded flowing flowering').split(/\s+/));
const MEND_STOP = new Set('a an and are as at be but by for from had has have her his how i if in is it its no not of on or our so that the their them then there they this to was we were what when which who why will with you your all any can did do does he me my one out she us up'.split(' '));
let _mendVocab = null, _mendVocabN = -1;
function mendVocab(){
  if(LEAN_ACTIVE) return leanVocab();   // words of the whole bank were collected once when the library index was built
  if(_mendVocab && _mendVocabN===bank.length) return _mendVocab;
  const v = new Set();
  for(const q of bank){
    const grab = t => { const m = String(t||'').toLowerCase().match(/[a-z]{3,}/g); if(m) m.forEach(w=>v.add(w)); };
    grab(q.text); (q.options||[]).forEach(o=>grab(o.text));
  }
  _mendVocab = v; _mendVocabN = bank.length; return v;
}
const MEND_LIG = /(^|[^A-Za-z])(?:([A-Za-z]{1,6}) )?([Ff]fi|[Ff]fl|[Ff]f|[Ff]i|[Ff]l) ([a-z]+)(?![A-Za-z-])/g;
const MEND_CAP = /(^|[^A-Za-z0-9.'\u2019(])([A-Z]) ([a-z]{2,})(?![A-Za-z-])/g;
const MEND_SUSPECT = /(?:^|[^A-Za-z])(?:[Ff]fi|[Ff]fl|[Ff]f|[Ff]i|[Ff]l) [a-z]|(?:^|[^A-Za-z0-9.'\u2019(])[A-Z] [a-z]{2,}(?![A-Za-z-])/;
function mendSplitWords(text, known){
  let t = String(text==null?'':text);
  if(!MEND_SUSPECT.test(t)) return t;
  const isWord = w => MEND_KNOWN.has(w) || MEND_STOP.has(w) || (known && known.has(w));
  // 1) ligature fragments: "fi rst" -> "first"; "of fi cials" -> "officials" (also joins the piece before it if that makes a known word)
  t = t.replace(MEND_LIG, (m, b, pre, lig, rest)=>{
    const base = lig+rest;
    if(pre){
      const joined = pre+base;
      if(isWord(joined.toLowerCase())) return b+joined;
      if(pre.length<=4 && !isWord(pre.toLowerCase())) return b+joined;   // "ef" + "fi" + "cient": the piece before is not a word by itself
      return b+pre+' '+base;
    }
    return b+base;
  });
  // 2) drop caps: "N ow" -> "Now" (only when the joined word is known and the rest is not a real word of its own, so "A man" stays)
  t = t.replace(MEND_CAP, (m, b, c, rest)=>{
    const joined = (c+rest).toLowerCase();
    if(!isWord(joined)) return m;
    if(rest.length>2 && isWord(rest)) return m;
    return b+c+rest;
  });
  return t;
}
function mendQuestion(q, known){
  let n = 0;
  const fix = v => { const r = mendSplitWords(v, known); if(r!==v) n++; return r; };
  q.text = fix(q.text);
  if(Array.isArray(q.options)) q.options.forEach(o=>{ o.text = fix(o.text); });
  if(q.explanation) q.explanation = fix(q.explanation);
  return n;
}
/* One quiet pass after the bank loads; repeats only if the repair rules change (bump MEND_VERSION). */
const MEND_VERSION = 'v2';
async function repairSplitWords(){
  try{
    const key = 'tm_mend_'+MEND_VERSION+'_'+(fbUid||'local');
    if(localStorage.getItem(key)) return;
    const isSus = q=>MEND_SUSPECT.test(q.text||'') || (q.options||[]).some(o=>MEND_SUSPECT.test(o.text||'')) || MEND_SUSPECT.test(q.explanation||'');
    let suspects;
    if(LEAN_ACTIVE){ suspects=[]; await qEach(bank.slice(), 1000, part=>{ part.forEach(q=>{ if(!LEAN.has(q) && isSus(q)) suspects.push(q); }); }); await qHydrate(suspects); suspects=suspects.filter(q=>!LEAN.has(q)); }
    else suspects = bank.filter(isSus);
    if(suspects.length){
      const known = mendVocab(), changed = [];
      suspects.forEach(q=>{ if(mendQuestion(q, known)) changed.push(q); });
      if(changed.length){
        changed.forEach(q=>NOEVICT.add(q));   // fixed in memory, not saved yet: must not leave memory
        changed.forEach(stamp);
        if(dbNS){ const bids = new Set(changed.map(q=>q._batchId).filter(Boolean)), mm = batchMembers(bids); for(const bid of bids) await rewriteBatch(bid, mm.get(bid)); }
        else persistLocalQs(changed);
        changed.forEach(q=>{ try{ qSaved(q); }catch(e){} });
        renderBank();
        showToast('Fixed split words in '+changed.length+' question'+(changed.length===1?'':'s')+' (like \u201Cfi rst\u201D \u2192 \u201Cfirst\u201D).', 'info');
      }
    }
    localStorage.setItem(key, '1');
  }catch(e){ try{ logIssue('mend-split-words', errBrief(e), String(e&&e.message).slice(0,60)); }catch(x){} }
}
/* Question text keeps a "\n" for every line of the source PDF, and .qhead/.pq-text use white-space:pre-wrap, so each
   of those breaks was shown as a hard line break -- on a wide screen (iPad) lines stopped early and wrapped to the
   next line before the row was full. reflowQ() runs at display time (so questions already in the bank are fixed too):
   it joins soft line breaks into spaces and keeps a break only where the text is really structured -- blank lines,
   numbered/lettered/roman list items, bullets, match-the-following rows, Assertion/Reason/Statement/Codes lines, and
   a line that follows one ending in ":" or "?". */
const REFLOW_KEEP=/^(?:\||\(?(?:[ivxIVX]{1,4}|[a-eA-E]|\d{1,2})[.)]\s|\((?:[ivxIVX]{1,4}|\d{1,2})\)|[A-Z]\.\s|[\u2022\u25CF\u25AA\-\u2013]\s|(?:Assertion|Reason|Statement|Codes?|Select|Choose|Consider|Match|List|Column|Read|Which|How many|Identify|Arrange|In (?:the )?(?:context|light|view)|In respect|With (?:reference|regard)|On the basis|Based on|Given below|Of the (?:above|statements?)|Using the|Use the|What)\b)/;
const AR_LEADIN=/^(?:Assertion|Statement)\s*\(?[A-Za-z]?\)?\s+and\s+(?:the\s+)?(?:other|another)\b/i;
function reflowQ(t){
  return String(t==null?'':t).split(/\n{2,}/).map(par=>{
    const out=[];
    par.split('\n').forEach(raw=>{
      const line=raw.trim(); if(!line) return;
      const prev=out.length?out[out.length-1]:null;
      if(prev===null || (REFLOW_KEEP.test(line) && !AR_LEADIN.test(line)) || prev.charAt(0)==='|' || /[:?]$/.test(prev) || /\s{3,}/.test(line) || /\s{3,}/.test(prev)) out.push(line);
      else out[out.length-1]=prev+' '+line;
    });
    return out.join('\n');
  }).join('\n\n');
}
/* Match-the-following display. Rows like "A. Birth     1. Sarnath" become a two-column grid: list 1 in the left
   column, list 2 in the right, one grid row per pair, so the pairs line up horizontally. Long text wraps INSIDE
   its own column (with a hanging indent under the marker), so list-2 overflow stays under list 2, never list 1.
   A stray line right after a row (a wrapped cell in the PDF) is attached to that row's list-2 cell. A
   "Schedule - I  Schedule - II" / "List-I List-II" line becomes the column headers. Text with no such rows is
   returned exactly as reflowQ() gives it. */
const MROW_RE=/^([A-Za-z])\.\s*(.+?)\s{3,}(\d{1,2}|[ivxIVX]{1,4})\.\s*(.+)$/;
const MHEAD_RE=/^(.*?)[\s\-\u2013:]*\b((?:List|Schedule|Column|Group|Set)[\s\-\u2013.]*(?:I|1|A))\s+((?:List|Schedule|Column|Group|Set)[\s\-\u2013.]*(?:II|2|B))\s*$/i;
/* ===== Tables (build index-41) =====
   A table is written as pipe rows, one row per line:  | Column I | Column II |   (the first row is the header; a row like |---|---| is optional and ignored).
   The PDF reader writes detected tables this way, the AI prompt asks for it, and it can be typed by hand when editing a question.
   Questions, explanations, flagged review and duel review all show it as a real table. */
const TBL_ROW=/^\s*\|.*\|\s*$/, TBL_SEP=/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
function tblIsRow(l){ return TBL_ROW.test(l) && !/^\s*\|\s*\|?\s*$/.test(l); }
function tblCells(l){ let t=String(l).trim(); t=t.replace(/^\|/,'').replace(/\|$/,''); return t.split('|').map(c=>c.trim()); }
function tblHtml(rows){
  const body=rows.filter(r=>!TBL_SEP.test(r.join('|'))); if(!body.length) return '';
  const n=Math.max.apply(null,body.map(r=>r.length)), cell=(tag,t)=>'<'+tag+'>'+escH(t||'')+'</'+tag+'>';
  const row=(r,tag)=>{ let h=''; for(let i=0;i<n;i++) h+=cell(tag,r[i]); return '<tr>'+h+'</tr>'; };
  return '<div class="qtw"><table class="qtbl"><thead>'+row(body[0],'th')+'</thead><tbody>'+body.slice(1).map(r=>row(r,'td')).join('')+'</tbody></table></div>';
}
/* Plain text (an explanation) with table rows shown as tables; text without any table row comes out exactly as escH() gave it. */
function tblText(text){
  const t=String(text==null?'':text); if(t.indexOf('|')<0) return escH(t);
  const L=t.split('\n'); if(!L.some(tblIsRow)) return escH(t);
  let out='', txt=[], rows=null;
  const flushT=()=>{ if(txt.length){ out+=escH(txt.join('\n')); txt=[]; } }, flushR=()=>{ if(rows){ out+=tblHtml(rows); rows=null; } };
  L.forEach(l=>{ if(tblIsRow(l)){ flushT(); (rows=rows||[]).push(tblCells(l)); } else { flushR(); txt.push(l); } });
  flushT(); flushR(); return out;
}
/* option label as printed in the UPSC paper: (a) (b) (c) (d) */
function optLbl(k){ return '('+String(k==null?'':k).toLowerCase()+')'; }
function qHtml(text, prefix){
  try{ return qHtmlCore(text, prefix); }
  catch(e){ logIssue('render-question', errBrief(e), String(e&&e.message).slice(0,60)); return (prefix||'')+escH(String(text==null?'':text)); }   // a layout bug must never hide a question
}
function qHtmlCore(text, prefix){
  prefix=prefix||'';
  if(/Assertion\s*\(A\)\s*:/i.test(text)) text=String(text).replace(/([.?!;])[ \t]+(Reason\s*\(R\)\s*:)/g,'$1\n$2');   // "Assertion (A): ... Reason (R): ..." run together: Reason goes on its own line
  const L=reflowQ(text).split('\n'), segs=[]; let txt=null, grid=null, tbl=null;
  const endGrid=()=>{ grid=null; }, addTxt=l=>{ tbl=null; if(!txt){ txt={t:'txt',lines:[]}; segs.push(txt); } txt.lines.push(escH(l)); };
  const cell=(mk,t)=>'<div class="mc"><span class="mk">'+escH(mk)+'</span><span class="mt">'+escH(t)+'</span></div>';
  let any=false;
  for(let i=0;i<L.length;i++){
    let line=L[i], m=line.match(MROW_RE);
    if(tblIsRow(line)){ endGrid(); txt=null; if(!tbl){ tbl={t:'tbl',rows:[]}; segs.push(tbl); } tbl.rows.push(tblCells(line)); any=true; continue; }
    if(!m){
      const h=line.match(MHEAD_RE), nx=L[i+1]||'';
      if(h && MROW_RE.test(nx)){
        if(h[1].trim()){ endGrid(); addTxt(h[1].trim()); }
        txt=null; if(!grid){ grid={t:'grid',cells:[]}; segs.push(grid); }
        grid.cells.push('<div class="mh">'+escH(h[2].replace(/\s+/g,' '))+'</div>','<div class="mh">'+escH(h[3].replace(/\s+/g,' '))+'</div>'); any=true; continue;
      }
    }
    if(m){
      txt=null; tbl=null; if(!grid){ grid={t:'grid',cells:[]}; segs.push(grid); }
      grid.cells.push(cell(m[1]+'.',m[2].trim()), cell(m[3]+'.',m[4].trim())); grid.last=m[4].trim(); grid.mk=m[3]+'.'; any=true; continue;
    }
    if(grid && line.trim() && !REFLOW_KEEP.test(line) && !/^[A-E](?:\s+[A-E]){2,}\s*$/.test(line.trim()) && line.length<=80 && !/[:?]$/.test(line.trim()) && grid.last!==undefined){
      grid.last+=' '+line.trim(); grid.cells[grid.cells.length-1]=cell(grid.mk,grid.last); continue;   // wrapped list-2 text
    }
    endGrid(); addTxt(line);
  }
  if(!any) return prefix+escH(reflowQ(text));
  if(segs[0].t==='txt') segs[0].lines[0]=prefix+segs[0].lines[0]; else segs.unshift({t:'txt',lines:[prefix]});
  return segs.map(g=>g.t==='grid'?'<div class="mgrid">'+g.cells.join('')+'</div>':(g.t==='tbl'?tblHtml(g.rows):'<div>'+g.lines.join('\n')+'</div>')).join('');
}
/* Finds the option run a,b,c,(d,e) in ANY marker style: "(a)", "a)", "A." (line start) or "(A)". The LAST complete run wins,
   so a "match the following" list (A. B. C. D.) before "a) b) c) d)" options is left in the question text. */
/* Marker tidy-up: "( b)" / "(b )" -> "(b)" (PDF text often puts a stray space inside the brackets). */
function repairOptionMarkers(t){   // a PDF typo such as "(b 750" for "(b) 750": repaired only when the previous option letter just before it is properly bracketed
  const L=t.split('\n');
  for(let i=0;i<L.length;i++){
    let line=L[i]; if(line.indexOf('(')<0) continue;
    for(const k of ['b','c','d','e']){
      if(line.indexOf('('+k+')')>=0) continue;
      const m=new RegExp('\\('+k+'[ \\t]+(?!(?:and|or|to)\\b|[,;)])').exec(line); if(!m) continue;
      const p=String.fromCharCode(k.charCodeAt(0)-1);
      const ctx=L.slice(Math.max(0,i-4),i).join('\n')+'\n'+line.slice(0,m.index);
      if(ctx.indexOf('('+p+')')>=0) line=line.slice(0,m.index)+'('+k+') '+line.slice(m.index+m[0].length);
    }
    L[i]=line;
  }
  return L.join('\n');
}
function tidyMarkers(t){ t = repairOptionMarkers(t); return t.replace(/\(([AR])\)(?=(?:is|are|and|but|was|were|true|false)\b)/g,'($1) ').replace(/\(\s+([a-eA-E])\s*\)/g,'($1)').replace(/\(([a-eA-E])\s+\)/g,'($1)'); }
/* Exam booklets open with a cover page + numbered instructions. Everything up to "DO NOT OPEN THIS BOOKLET..." is dropped. */
function stripPreamble(t){ const m=/DO\s*NOT\s*OPEN\s*THIS\s*(?:TEST\s*)?BOOKLET[^\n]*\n/i.exec(t); return (m && m.index<9000) ? t.slice(m.index+m[0].length) : t; }
/* Some PDFs carry a hidden stray fragment like "(C) ( ii) ( iv) (D) (i), (ii), (iii) ( iv)" after many options. */
const STRAY_TAIL=/(?:\s*\(\s*[A-D]\s*\)\s*(?:\(\s*[ivxIVX]{1,4}\s*\)\s*[,;]?\s*)+)+\s*$/;
function romanOnly(s){ return /^[\s,;.&()ivxIVX]*$/.test(s.replace(/\band\b/gi,'')); }
function findOptionRun(body){
  const styles=[[/\(([a-eA-E])\)/g,3],[/(?:^|\s)([a-eA-E])\)(?=\s|$)/g,2],[/(?:^|\n)[ \t]*([a-eA-E])\.(?=\s)/g,2]];
  const runs=[];
  styles.forEach(([re,len])=>{
    const ms=[]; let m; re.lastIndex=0;
    while((m=re.exec(body))){ const end=m.index+m[0].length; ms.push({k:m[1].toLowerCase(), u:m[1]!==m[1].toLowerCase(), start:end-len, end}); }   // u: written as a capital letter
    const cand=[];   // every (a) and the run that starts there
    for(let i=0;i<ms.length;i++){
      if(ms[i].k!=='a') continue;
      const run=[ms[i]]; let want='b', from=ms[i].end;
      while(want<='e'){ let nx=ms.find(x=>x.k===want && x.u===ms[i].u && x.start>=from);
        if(!nx && PARSE_OPTS.fx!==false && run.length>=2){ const dup=ms.find(x=>x.start>=from); if(dup && dup.k===run[run.length-1].k && dup.u===ms[i].u) nx=Object.assign({},dup,{k:want}); }   /* printed twice by mistake ("(b) ... (b) ..."): the repeat is the next letter */
        if(!nx) break;   /* one letter case per run: in Assertion-Reason options "(a) Both (A) and (R) ... explanation of (A)" the (A) must never pair with (b)(c)(d) */ run.push(nx); from=nx.end; want=String.fromCharCode(want.charCodeAt(0)+1); }
      cand.push(run);
    }
    /* Normally the LAST (a) that starts a run wins (a stem may mention "(a)" and "(b)" earlier). But an (a) sitting inside (or mid-line right after)
       an earlier, longer run is just a cross-reference in an option ("(c) Both (a) and (b)", "(d) None of (a) and (b)"): skip it. */
    for(let c=cand.length-1;c>=0;c--){
      const run=cand[c]; if(run.length<2) continue;
      const atLineStart=/(?:^|\n)[ \t]*$/.test(body.slice(0,run[0].start));
      const inside=cand.slice(0,c).some(o=>(PARSE_OPTS.fx!==false ? o.length>=run.length : o.length>run.length) && o[0].start<run[0].start && (o[o.length-1].start>run[0].start || !atLineStart));   // between an earlier run's options, or mid-line after its last one
      if(inside) continue;
      runs.push(run); break;
    }
  });
  if(!runs.length) return null;
  // a run whose options are only roman numerals is the stray fragment above -- ignore it when a real run exists
  const real=runs.filter(r=>!r.every((x,i)=>romanOnly(body.slice(x.end, r[i+1]?r[i+1].start:body.length))));
  const pool=real.length?real:runs; let best=pool[0];
  pool.forEach(r=>{ if(r[0].start>best[0].start) best=r; });
  let canon='';
  /* "(a)" / "(b)" written INSIDE an option's text ("(c) Both (a) and (b)", "(d) None of (a), (b) and (c)") are cross-references, not
     new options: protect them so parseBlock does not split there (restored to plain "(a)" once the options are split). An
     "Ans. (a)" left in the text is not protected -- parseBlock relies on it. */
  const protect=t=>t.replace(/\(([a-e])\)/g,(m,k,off,str)=>/Ans(?:wer)?\s*[.:\-\u2013]?\s*$/i.test(str.slice(Math.max(0,off-12),off)) ? m : '\u0001'+k+'\u0002');
  best.forEach((r,i)=>{ canon+='('+r.k+')'+protect(body.slice(r.end, best[i+1]?best[i+1].start:body.length)); });
  return {start:best[0].start, canon};
}
/* Text printed after the answer line with no "Explanation:" label (e.g. Ghatnachakra): everything up to the next question
   is that question's explanation. Page headers/footers, an exam-tag line and junk lines are left out; words broken by a
   line-end hyphen are rejoined. Capped at 4000 characters. */
const PAGE_FURNITURE = new RegExp(/^(?:[A-Z]{1,2}\s?[\u2013\u2212-]\s?\d{1,4}\s+)?(?:General Studies|Indian History|Geography|Indian Polity(?:\s+and\s+Governance)?|Economy|Science)(?:\s+(?:General Studies|Indian History|Geography|Indian Polity\s+and\s+Governance))*(?:\s+[A-Z]{1,2}\s?[\u2013\u2212-]\s?\d{1,4})?\s*$/i.source+'|^(?:PTS\\s*\\(GS\\)\\s*:\\s*C\\s?S\\s?E\\s*\\d{4}\\b.*|n{3,}|Test\\s+Code\\s*:\\s*\\w+|\\u00A9\\s*Copyright\\s*:.*)\\s*$','i');   /* (build index-56) Next IAS running header ("PTS (GS): C S E 2026"), its end-of-paper mark (a row of squares that the font maps to "nnnn"), "Test Code: ..." and the copyright line */
/* Explanation helpers shared by every layout. WM_FRAG: scattered watermark fragments ("Jo", "in @Indian History", "dfs"...) that
   land between explanation lines. reflowExpl: joins wrapped lines and rejoins line-end hyphens, but keeps bullets, numbered points
   and "Statement 1 / Option (a) / Hence..." on their own lines so a long explanation stays readable. */
const WM_FRAG=/^(?:(?:n?dfs|pdfs|fs|nap|Jo|Ap|na|pn|pd|nd|in|d|p|a|l)(?:\s+|$)|(?:in\s*)?@[\w .]*$)+$/;
const EX_BRK=/^(?:(?:Fact Box|Source|Subject|Topic|Subtopic|Additional Standard Book|Page Reference)\s*:|Key Concept\b|\u2013\s|[\u2022\u25CF\u25AA\u25E6\u2023\u27A2\u2192\u2713\u2714*]\s|\d{1,2}[.)]\s|\([a-e]\)\s|\([ivx]{1,4}\)\s|(?:Statement|Pair|Option|Assertion|Reason|Column|List)\b)/;
const EX_SENT=/^(?:Hence|Therefore|Thus|Note|Important|Source|However|Whereas)\b/;
function reflowExpl(lines){
  let t='';
  lines.forEach(l=>{
    if(!t){ t=l; return; }
    if(l.charAt(0)==='|' || t.slice(t.lastIndexOf('\n')+1).charAt(0)==='|') t+='\n'+l;   // table rows (| a | b |) keep their own lines
    else if(/[A-Za-z]-$/.test(t) && /^[a-z]/.test(l)) t=t.slice(0,-1)+l;
    else if(EX_BRK.test(l) || (EX_SENT.test(l) && /[.!?:]$/.test(t)) || /(?:^|\n)(?:Key Concept|Fact Box:?|Page Reference:?)$/.test(t)) t+='\n'+l;   // a heading line such as "Key Concept" keeps its paragraph on the next line
    else t+=' '+l;
  });
  return t.replace(/[ \t]{2,}/g,' ').trim();
}
function cleanExpl(s){ return reflowExpl(String(s).split('\n').map(l=>l.trim()).filter(l=>l && !WM_FRAG.test(l) && !PAGE_FURNITURE.test(l))).slice(0,4000); }
function unlabeledExplanation(tail){
  const lines = String(tail||'').split('\n').map(l=>l.trim()).filter(l=>l && !PAGE_FURNITURE.test(l) && !WM_FRAG.test(l) && !/^[A-Z]{1,2}\s?[\u2013\u2212-]\s?\d{1,4}$/.test(l));
  if(!lines.length) return null;
  { const k = lines.findIndex(l=>/\*\s?[A-Z]/.test(l));   // the next chapter's notes use "*" bullets; its title line is the cut point
    if(k>0){ for(let i=k-1;i>=1;i--){ if(lines[i].length<=50 && /^[A-Z][^.!?]*$/.test(lines[i]) && /[.!?)"'\u2019\u201D]$/.test(lines[i-1])){ lines.length = i; break; } } } }
  let t = reflowExpl(lines).replace(/^[\s.:)\-\u2013]+/,'').trim();
  const see = /^(\(?\s*(?:see|refer(?:\s+to)?)\s+(?:the\s+)?(?:explanation|solution)\s+(?:of|to|for)\s+(?:the\s+)?(?:(?:above|previous|preceding|last)\s+question|q(?:uestion)?\.?\s*(?:no\.?)?\s*\d{1,3})\s*\.?\s*\)?)/i.exec(t);
  if(see) return see[1].trim();   // a reference stands alone; whatever follows on the page belongs to something else
  if(t.length<15 || extractExamTag(t) || /^[\d\s.,()]+$/.test(t)) return null;
  return t.slice(0,4000);
}
function parseBlock(num, raw){
  raw = raw.replace(/\r/g,'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n');
  let tagLine=null;   // "Tag: UPSC CSE 2021" line (Gemini format)
  raw = raw.replace(/^[ \t]*(?:Tag|Source|Exam)[ \t]*[:\-\u2013][ \t]*(.+)$/gim,(m,g)=>{ tagLine=g.trim(); return ''; });
  if(!/\([a-e]\)/.test(raw)) raw = raw.replace(/(^|\s)([a-e])\)(?=\s)/g,'$1($2)');   // options written "a) text" become "(a) text"; text like "(Rome)" is never touched
  let ansMatch = null;   // the answer line; but "...select the correct answer:" / "choose the right answer (a)..." in the QUESTION is not one
  { const are=/(?:^|[^A-Za-z])((?:(?:Correct|Right)[ \t]+)?Ans(?:wer)?\s*\.?|(?:Correct|Right)[ \t]+(?:Option|Choice)|Sol(?:ution)?(?=\s*[:\-\u2013]\s*\(?[a-e]\))|उत्तर)\s*[:\-–]?\s*\(?([a-e*])\)?(?![A-Za-z])/gi; let am;
    while((am=are.exec(raw))){
      const before=raw.slice(0, am.index+(am[0].length-am[0].replace(/^[^A-Za-z]/,'').length));
      if(/(?:^|\n)\s*$/.test(before) || !/\b(?:correct|right|appropriate|suitable|best|following|given|above|the|an|one|your|this)\s*$/i.test(before)){
        if(PARSE_OPTS.fx!==false && /\n/.test(am[0].replace(/^[^A-Za-z]/,'')) && /\S/.test(raw.slice(am.index+am[0].length).split('\n')[0].replace(/^[.)\s]+/,''))) continue;   // "...select the correct" / "answer." / "(a) option text": the stem wrapped, and "(a)" opens the first option, it is not an answer key
        ansMatch=am;
        const pre=/^[^A-Za-z]?((?:Correct|Right)[ \t]+)(?=Ans)/i.exec(am[0]);   // "... R is correct Ans. (d)" on one line: "correct" belongs to the option, not to the label
        if(pre && !/(?:^|\n)[ \t]*$/.test(raw.slice(0, am.index+am[0].indexOf(pre[1])))){ const cut=am[0].indexOf(pre[1])+pre[1].length; ansMatch=Object.assign([am[0].slice(cut), am[1].slice(pre[1].length), am[2]],{index:am.index+cut}); }
        break; }
    } }
  let ansKey = ansMatch ? ansMatch[2].toLowerCase() : null;
  let body = ansMatch ? raw.slice(0, ansMatch.index) : raw;
  let expl = null;   // "Explanation: ..." right after the answer line
  if(ansMatch){ const em = raw.slice(ansMatch.index+ansMatch[0].length).match(/^[\s.]*(?:Detailed\s+Solution|Explanation|Exp|Solution|Sol|Reasoning|Reason|Rationale|Elaboration|Hint)\s*(?:[:.\-\u2013)]\s*|\n\s*)([\s\S]+)$/i); if(em) expl = cleanExpl(em[1]) || null; }
  if(ansMatch && !expl) expl = unlabeledExplanation(raw.slice(ansMatch.index+ansMatch[0].length));   // books print the explanation straight after "Ans. (b)", with no label
  const run = findOptionRun(body);
  let firstOpt = run ? null : body.match(/\(([a-e])\)/);
  let qTextRaw = run ? body.slice(0, run.start) : (firstOpt ? body.slice(0, firstOpt.index) : body);
  let optsRaw = run ? run.canon : (firstOpt ? body.slice(firstOpt.index) : '');
  let qText = spaceOutMatchingLists(qTextRaw.trim().split('\n').map(l=>l.trim()).join('\n'));
  qText = qText.replace(STRAY_TAIL,'').trim();
  let tags = [];
  let optLines = optsRaw.split('\n');
  let li = optLines.length - 1;
  while(li >= 0){
    let cand = optLines[li].trim();
    if(!cand){ optLines.splice(li,1); li--; continue; }
    const tag = extractExamTag(cand);
    if(tag){ tags.unshift(tag); optLines.splice(li,1); li--; continue; }
    // a bare ordinal like "39th" sometimes lands on its own line (its superscript
    // throws off the PDF's line-break detection) — reattach it to the tag it precedes
    const ordMatch = cand.match(/^(\d{1,3}(?:st|nd|rd|th))\.?$/i);
    if(ordMatch && tags.length){ tags[0] = ordMatch[1] + ' ' + tags[0]; optLines.splice(li,1); li--; continue; }
    break;
  }
  optsRaw = optLines.join('\n');
  let parts = optsRaw.split(/\(([a-e])\)/);
  let opts = [];
  for(let i=1;i<parts.length;i+=2){
    let key = parts[i].toLowerCase();
    let text = (parts[i+1]||'').trim().replace(/\s+/g,' ').replace(/\u0001([a-e])\u0002/g,'($1)');   // cross-references protected in findOptionRun
    if(text) opts.push({key,text});
  }
  const ANS_TAIL=/\s*\bAns(?:wer)?\b\s*[.:\-]?\s*$/i;
  for(let i=1;i<opts.length;i++){   // option letters must keep rising; a repeat (e.g. "Ans . (a) explanation...") is explanation text, not an option
    if(opts[i].key<=opts[i-1].key){ if(!ansKey && ANS_TAIL.test(opts[i-1].text)) ansKey=opts[i].key; opts=opts.slice(0,i); break; }
  }
  if(opts.length) opts[opts.length-1].text = opts[opts.length-1].text.replace(ANS_TAIL,'').replace(STRAY_TAIL,'').trim();
  if(opts.length){
    const last = opts[opts.length-1];
    let guard=0;
    while(guard<4){
      const tail = extractTrailingTag(last.text);
      if(!tail) break;
      tags.unshift(tail.tag);
      last.text = last.text.slice(0, last.text.length - tail.stripLen).trim();
      guard++;
    }
  }
  let sourceTag = tags.length ? tags.join(', ') : null;
  return {num, text:qText, options:opts, correctKey:ansKey, sourceTag: tagLine||sourceTag, explanation:expl};
}
/* Strip watermark/promo noise: @handles, links, and "search on/join ..." phrasing. A frequency-based
   "this line repeats a lot, must be a watermark" rule was tried and dropped — a genuinely recurring
   phrase (e.g. a civilisation or event name common across many questions in the same topic) would
   trip it just as easily as an actual watermark, corrupting real content. @-handles and links are a
   much safer signal since real question text essentially never contains them. */
/* Coaching-site junk. In papers like this ForumIAS/UPPSC PTS one, every page carries a header, a 3-line address/phone/
   email footer and a "Shared Freely..." watermark. The PDF text layer puts them at the page break, so they got glued onto
   the LAST option of the last question on the page (and the next "Q.25)" with it). Matching ignores stray spaces because
   the PDF splits words ("UPP SC", "36103 8"). To handle another institute, add its phrase/regex here. */
function looseRe(str){ return new RegExp(str.replace(/\s+/g,'').split('').map(c=>c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s*'),'gi'); }
/* Some PDFs hand over a table column by column. A code table such as
     a) b) c) d)   then   A 1 2 1 4   then   B 2 1 3 2 ...
   (markers first, then each column A, B, C, D with one value per marker) is put back into rows: "A B C D" and "a) 1 2 3 4" ...
   Only that exact shape is touched; anything else is left as it was. */
function rejoinSplitCodeTable(t){
  const L=t.split('\n'), out=[], BARE=/^[ \t]*[a-e]\)[ \t]*$/, HEAD=/^[ \t]*[A-E][ \t]*$/, VAL=/^[ \t]*[\w.,+&\-– ]{1,16}[ \t]*$/;
  let i=0;
  while(i<L.length){
    if(BARE.test(L[i]) && L[i].trim().charAt(0)==='a'){
      let j=i; const marks=[];
      while(j<L.length && BARE.test(L[j]) && L[j].trim().charAt(0)===String.fromCharCode(97+marks.length)){ marks.push(L[j].trim()); j++; }
      if(marks.length>=3){
        let k=j; const cols=[], skip=()=>{ while(k<L.length && !L[k].trim()) k++; };
        for(;;){
          skip(); if(k>=L.length || !HEAD.test(L[k])) break;
          const head=L[k].trim(), vals=[]; let kk=k+1;
          while(vals.length<marks.length){ while(kk<L.length && !L[kk].trim()) kk++; if(kk>=L.length || HEAD.test(L[kk]) || BARE.test(L[kk]) || !VAL.test(L[kk])) break; vals.push(L[kk].trim()); kk++; }
          if(vals.length!==marks.length) break;
          cols.push({head,vals}); k=kk;
        }
        if(cols.length>=3){
          out.push(cols.map(c=>c.head).join(' '));
          marks.forEach((m,r)=>out.push(m+' '+cols.map(c=>c.vals[r]).join(' ')));
          i=k; continue;
        }
      }
    }
    out.push(L[i]); i++;
  }
  return out.join('\n');
}
function normalizeQMarkers(t){
  return t.replace(/([^\n])[ \t]+(Q\.\s?\d{1,3}\s?\))/g,'$1\n$2')                        // "...academy Q.25 )" -> new line before the question
          .replace(/(^|\n)([ \t]*[Qq]\.?[ \t]*\d{1,3})[ \t]+([.)])/g,'$1$2$3');            // "Q.25 )" -> "Q.25)"
}
function stripCoachingJunk(t){
  return t.replace(/\n[ \t]*[A-D][ \t]*(?=\n[ \t]*Shared\s*Freely)/g,'')                   // booklet-series letter printed just before the watermark
    .replace(looseRe('Shared Freely in UPSC Test Series Zone'),' ')
    .replace(/[A-Z]{3,8}\s*PTS\s*\d{4}\s*\|(?:\s*[A-Za-z ]{3,14}\|)?\s*Test\s*Code\s*:\s*[\d ]+\|?/gi,' ')   // also the solutions header "UPPSC PTS 2026 | Solution | Test Code : 361038 |"
    .replace(/(?:^|\n)[ \t\f]*\[[A-Z]{1,4}-?\d+-\d+\][ \t]*\d{6,8}[ \t]*\(\d+[ \t]*[\u2013\u2212-][ \t]*[A-Z]\)[ \t]*(?=\n|$)/g,'\n')   // page code "[UP-1-25] 08062025 (2 - A)"
    .replace(/\n[ \t]*Prelims\s+Test\s+Series\s*\(PTS\)[ \t]*(?=\n)/gi,'')
    .replace(/Forum\s*Learning\s*Centre[\s\S]{0,900}?helpdesk\s*@?[\w.\s]{0,30}?academy/gi,' ')
    .replace(/\bT\.?\s?B\.?\s?C\.?\s*:\s*[A-Z0-9-]+/g,' ')
    .replace(/Copyright\s*\u00A9[\s\S]{0,450}?without\s+prior\s+permission\s+of\s+[A-Za-z .]{2,30}\./gi,' ')
    .replace(/Copyright\s*\u00A9\s*by\s+[A-Za-z]+(?:\s+[A-Za-z]+)?[ \t]*(?=\n|$)/g,' ')   // first line of the closing copyright box, when the rest of the box is far away   // "Copyright (c) by Vision IAS ... " closing box
    .replace(/[ \t]*\bDark horse\b/g,'');   // reseller watermark; add other institutes' watermarks here
}
/* Bilingual papers repeat every question in Hindi. For now only English is kept: Hindi-only lines are dropped,
   and Hindi words sharing a line with English are stripped. Set PARSE_LANG to anything else to switch this off
   (a language picker can drive it later). */
let PARSE_LANG = 'en';
/* Some PDFs store Hindi in an old font (Kruti Dev etc.), so the text layer is Latin-looking gibberish such as
   "uhps fn, x, dksM dk mi;ksx djds lgh Øe pqusa%". It is not Unicode Devanagari, so it is spotted by its tell-tale
   marks: accented Latin letters (Ø ç è •), capitals inside words (dksM, vkSj), ; " [ ] inside words, and common
   legacy words (dsoy, ugha, esa...). Such lines are dropped; number-only lines like "1] 2] 3] 4" are kept as "1, 2, 3, 4". */
const EN_STOP=new Set('the of and to in is are was were a an by for with on as at from that this these those which following statements statement correct only not be it its under into or also has have had can may will shall if than then who what when where all none both either neither above below given select choose using code answer'.split(' '));
const LEG_TOK=new Set('dsoy ugha vkSj esa ls ds dk dh gS gSa ij dks rFkk fdlh lHkh bl ml ;g Hkh gh lgh xyr ftlds og'.split(' '));
function legacyHindiLine(line){
  const body=line.replace(/^\s*(?:[Qq]\.?\s*)?(?:\d{1,3}(?:[.)]|\s+[-\u2013]\s)|\([a-eA-E]\)|[a-eA-E][.)])\s*/,'');
  const words=body.match(/[A-Za-z]{2,}/g)||[];
  if(!words.length) return line.replace(/(\d)\][ \t]*/g,'$1, ').replace(/,\s*$/,'');
  const toks=body.split(/\s+/), eng=words.filter(w=>EN_STOP.has(w.toLowerCase())).length/words.length;
  /* Units and symbols are written with a capital inside the word (dB, kW, mA, pH, kHz, MHz, mV, kWh, mL): they are not Kruti Dev. A capital
     inside a word only counts for words of 4+ letters, and a line of fewer than 3 words is judged only by the hard signs (legacy words, odd marks). */
  const hard=(toks.some((t,i)=>LEG_TOK.has(t) && !(i>0 && /^[\d.,]+$/.test(toks[i-1])))?2:0)+   /* "500 ml": a unit after a number, not the old-font word "ml" */
    /* (build index-56) real accented letters inside a word (Ni\u00F1o, caf\u00E9, Z\u00FCrich) are not old-font Hindi */ (line.replace(/([A-Za-z])[\u00F1\u00E9\u00F3\u00E1\u00ED\u00FA\u00FC\u00F6\u00E4\u00E3\u00F4\u00E7\u00EA\u00EF](?=[A-Za-z])/g,'$1').match(/[\u00C0-\u00FF\u2022\u0152\u0153\u0192\u02C6\u02DC\u2039\u203A]/g)||[]).length+(/[a-z][;\[\]{}@%^~`\\"][a-z]/.test(line)?2:0);
  const camel=toks.filter(t=>t.length>=4 && /[a-z][A-Z]/.test(t) && !/^[a-z]{0,3}[A-Z][a-z]{0,3}$/.test(t)).length;
  const score=hard+((words.length>=3 && camel>=3 && camel>=toks.length*0.5)?camel:0);   // product names such as "WannaCry", "EternalBlue", "GSLV-MkIII" have capitals inside too: only a line DENSE with them counts
  return (score>=2 && eng<0.4) ? '' : line;
}
function dropOtherLanguage(text){
  if(PARSE_LANG!=='en') return text;
  return text.replace(/उत्तर\s*कुंजी/g,'Answer Key').split('\n').map(line=>{
    const dev=(line.match(/[\u0900-\u097F]/g)||[]).length; if(!dev) return PARSE_OPTS.legacy ? legacyHindiLine(line) : line;
    line=line.replace(/उत्तर(?=\s*[:\-\u2013.]?\s*\(?[a-eA-E*]\)?(?![A-Za-z]))/g,'Ans');   // keep Hindi "उत्तर (b)" answer lines
    const lat=(line.replace(/^\s*(?:[Qq]\.?\s*)?(?:\d{1,3}(?:[.)]|\s+[-\u2013]\s)|\([a-eA-E]\)|[a-eA-E][.)])\s*/,'').replace(/\((?:[ivxIVX]+|[a-eA-E])\)/g,'').match(/[A-Za-z]/g)||[]).length;
    const isAns=/(^|[^A-Za-z])Ans\b/.test(line);
    if(!isAns && (lat<3 || dev>2*lat)) return '';
    return line.replace(/[\u0900-\u097F]+/g,' ').replace(/[ \t]{2,}/g,' ').trimEnd();
  }).join('\n');
}
function dropJunkLines(t){
  const J=/https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[a-z]{2,}|\bt\.me\/|@[A-Za-z0-9_]{4,}|\b\d{10}\b|\b(?:join|follow|subscribe(?:\s+to)?|search|visit|click|open)\s+(?:us\s+|our\s+|the\s+|on\s+)?(?:whatsapp|telegram|youtube|instagram|channel|group)\b|\b(?:whatsapp|telegram|youtube|instagram)\s+(?:channel|group|link|id)\b|\bpaid group\b|\bjoin (?:us|our|group|channel)\b|\bFOR MORE FREE TEST SERIES\b|\bCLICK HERE\b/i;   /* a lone word such as \"telegram\" (\"letter, postcard or telegram\") is real content: only call-to-action phrases count */
  return t.split('\n').filter(l=>!PAGE_FURNITURE.test(l.trim())).filter(l=>!J.test(l) || /^\s*(?:[Qq]\.?\s*)?(?:\d{1,3}[.)]|\(?[a-eA-E][.)])/.test(l)).join('\n');   // marker-led lines are kept (junk was glued on; inline cleaner strips it)
}
function cleanWatermarkNoise(text){
  return dropOtherLanguage(dropJunkLines(stripCoachingJunk(normalizeQMarkers(tidyMarkers(stripPreamble(text))))))
    .replace(/\b(?:search|join|follow|subscribe)\s+(?:on|us|now)?\s*[-:]*\s*(?:telegram|tg|whatsapp|instagram|youtube)\b[\s\-:]*/gi, ' ')
    .replace(/@[A-Za-z0-9_]{3,}/g, ' ')
    .replace(/\bt\.me\/\S+/gi, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.[A-Za-z0-9.\-\/]+/gi, ' ');
}
const HEAD_RE=/(?:^|\n)[ \t]*Q\.?[ \t]*(\d{1,3})[ \t]*[.:)\-\u2013]?[ \t]*\(?([A-Ea-e*])\)?[ \t]*(?=\n|$)/g;
/* \"12. (b)\" / \"12) (b)\" on a line of its own: the answer-first heading some institutes print above each explanation. Only used
   for the solutions part (a question's own option lines are never alone on a line after a bare number). */
function seqFix(n, prev){ n=String(n); if(prev==null) return n; const want=String(prev+1); return (n!=='1' && +n<=prev && want.length>n.length && want.startsWith(n)) ? want : n; }   /* (build index-56) a 1 after 100 is the list starting again (answer key, then the explanations), never a dropped digit of 101 */   // dropped-digit typo in a printed list
const HEAD_NUM_RE=/(?:^|\n)[ \t]*(\d{1,3})[ \t]*[.:)\-\u2013][ \t]*\(([A-Ea-e*])\)?[ \t]*(?=\n|$)/g;   // solution headings like "Q 12.C"
/* Answer TABLE printed after the last question (build index-37). Test-series papers list every answer in a grid, several question numbers per row:
     Q. No. Ans. Q. No. Ans. Q. No. Ans.      <- header (optional)
     1 B 31 A 61 C                             <- number, letter, number, letter ...
   The grid is read row by row (the way the PDF reader hands it over). A header line such as \"Q. No. Ans.\" makes the rows below it a table; without a
   header it takes 4+ rows of 2+ pairs, or a shorter grid whose 5+ numbers are all different and run from 1 or 2 without big gaps (a lone \"1 B\" is never a key).
   Returns [{start,end,pairs}] (character offsets in the text). The first question block uses it to stop before the table, buildAnswerMap to read it. */
const KEY_HEAD=/^[ \t]*(?:(?:(?:Q(?:ue(?:s(?:tion)?)?)?|Sr|Sl)\.?[ \t]*)?(?:No\.?|Num(?:ber)?\.?)?[ \t]*[-:|]?[ \t]*(?:Ans(?:wer)?|Key)\.?[ \t|]*)+$/i;
const KEY_ROW=/^[ \t]*(?:\d{1,3}[ \t|]*[-\u2013:.)]?[ \t|]*\(?[A-Ea-e*]\)?(?![A-Za-z0-9])[ \t,;|]*)+$/;
const KEY_PAIR=/(\d{1,3})[ \t|]*[-\u2013:.)]?[ \t|]*\(?([A-Ea-e*])\)?(?![A-Za-z0-9])/g;
function keyTables(text){
  const L=String(text||'').split('\n'), offs=[]; let o=0; L.forEach(l=>{ offs.push(o); o+=l.length+1; });
  const rowPairs=l=>{ if(l.length>220 || !KEY_ROW.test(l)) return null; const a=[]; let m; const re=new RegExp(KEY_PAIR.source,'g'); while((m=re.exec(l))) a.push([m[1],m[2].toLowerCase()]); return a.length ? a : null; };
  const out=[]; let i=0;
  while(i<L.length){
    const head = L[i].length<=200 && /\S/.test(L[i]) && KEY_HEAD.test(L[i]);
    let j = head ? i+1 : i; const pairs=[]; let rows=0, multi=0, last=head ? i : -1, gap=0;
    for(; j<L.length; j++){
      if(!/\S/.test(L[j])){ if(++gap>2) break; continue; }   // a blank line or two (page break) does not end the table
      const rp=rowPairs(L[j]); if(!rp) break;
      gap=0; rows++; if(rp.length>=2) multi++; rp.forEach(x=>pairs.push(x)); last=j;
    }
    const nums=pairs.map(x=>+x[0]).sort((a,b)=>a-b), uniq=new Set(nums).size===nums.length;
    const dense=uniq && nums.length>=5 && nums[0]<=2 && (nums[nums.length-1]-nums[0]+1)<=nums.length*1.25;   /* no header: a short grid still counts when its numbers are all different and run 1,2,3... without big gaps (a 10-question quiz is just 2 rows) */
    if(rows && ((head && pairs.length>=1) || (rows>=4 && multi>=4 && pairs.length>=8) || (dense && (multi>=1 || rows>=8)))){
      out.push({start:offs[i], end:last+1<L.length ? offs[last+1] : text.length, pairs});
      i=Math.max(j, i+1);
    } else i++;
  }
  return out;
}
function buildAnswerMap(t, keyRegionOnly){
  t = dropOtherLanguage(t);
  const map = {}, set=(n,k)=>{ if(!map[n]) map[n]=k.toLowerCase(); };
  let m;
  keyTables(t).forEach(b=>b.pairs.forEach(x=>set(x[0],x[1])));   // answer grid after the questions ("1 B 31 A 61 C")
  const rh=new RegExp(HEAD_RE.source,'g'); while((m=rh.exec(t))) set(m[1],m[2]);
  if(!keyRegionOnly){ const rq=new RegExp(EHEAD_QLET.source,'g'); while((m=rq.exec(t))) set(m[1],m[2]); }   // "Q 12. B text ..." (answer letter inside the heading line)
  if(!keyRegionOnly){ const rn=new RegExp(HEAD_NUM_RE.source,'g'); while((m=rn.exec(t))) set(m[1],m[2]); }
  const r1=/(?:^|\n)[ \t]*(?:Q\.?[ \t]*)?(\d{1,3})[ \t]*[-\u2013.)]?\s*(?:Correct[ \t]+)?Ans(?:wer)?\b[ \t]*[-:.)]*[ \t]*\(?([a-e*])\)?(?![A-Za-z])/gi;
  while((m=r1.exec(t))) set(m[1],m[2]);
  const tab=/(?:^|[\s,;])(\d{1,3})\s*[-\u2013.)]\s*\(?([a-e*])\)?(?=[\s,;.]|$)/gi;
  const scan=seg=>{ let x, last=null; tab.lastIndex=0; while((x=tab.exec(seg))){ const n=seqFix(x[1],last); last=+n; set(n,x[2]); } };
  if(!keyRegionOnly) scan(t);
  else { const h=/answer\s*key|\u0909\u0924\u094D\u0924\u0930\s*\u0915\u0941\u0902\u091C\u0940/gi; let k;
    while((k=h.exec(t))){ let seg=t.slice(k.index, k.index+4000); const e=seg.search(/answer\s*with|explanation/i); if(e>0) seg=seg.slice(0,e); scan(seg); } }
  return map;
}
/* Solutions PDFs with "Q 12.C" headings: everything under a heading is that question's explanation. */
/* Solutions / explanation headings seen in coaching material: "Q 12.C" | "12. Ans (b)" / "Q.12) Answer: B" (answer in the heading) |
   "Solution 12." / "Q12. Explanation:" (number only). The style that finds the most headings wins. */
const EHEAD_QLET=/(?:^|\n)[ \t]*Q[ \t]*\.?[ \t]*(\d{1,3})[ \t]*[.:)\-\u2013][ \t]*\(?([A-E*])\)?(?=[ \t]+\S|[ \t]*(?:\n|$))/g;
const EHEADS=[HEAD_RE, HEAD_NUM_RE,
 /(?:^|\n)[ \t]*(?:Q(?:uestion)?\.?[ \t]*)?(\d{1,3})[ \t]*[.:)\-\u2013]?\s*(?:Correct[ \t]+)?Ans(?:wer)?[ \t]*[-:.)]*[ \t]*\(?[a-e*]\)?(?![A-Za-z])[ \t]*(?:\n|(?=\S))/gi,
 /(?:^|\n)[ \t]*(?:(?:Sol(?:ution)?|Exp(?:lanation)?)\.?[ \t]*(?:to[ \t]+)?(?:Q(?:uestion)?\.?[ \t]*)?(\d{1,3})|Q(?:uestion)?\.?[ \t]*(\d{1,3})[ \t]*[.:)\-\u2013]?[ \t]*(?:Sol(?:ution)?|Exp(?:lanation)?))[ \t]*[.:)\-\u2013]*[ \t]*(?:\n|(?=\S))/gi,
 EHEAD_QLET];   /* (build index-56) \"Q 12. B The text of the explanation ...\": number, answer letter, and the explanation starts on the SAME line (Vision IAS). Only a line that begins with Q + number counts, and the letter must be A-E followed by a space or the end of the line. */
/* A heading like "Answers with Explanations" / "Detailed Solutions" after the last question, in the same pasted text. */
const INLINE_SOL=/\n[ \t]*(?:answers?(?:\s+key)?\s*(?:with|&|and|\/)\s*(?:detailed\s+)?(?:explanations?|solutions?)|detailed\s+(?:solutions?|explanations?)|hints?\s*(?:&|and)\s*solutions?)[ \t]*(?=\n)/i;
function buildExplMap(t){
  t = fixLineHyphens(cleanWatermarkNoise(t));
  let best=[];
  EHEADS.forEach(r0=>{ const re=new RegExp(r0.source,'gi'), hs=[]; let m;
    let lastN=null; while((m=re.exec(t))){ const n=seqFix(m[1]||m[2], lastN); lastN=+n; hs.push({n, e:re.lastIndex, s:m.index}); }
    if(hs.length>best.length) best=hs; });
  const out={};
  best.forEach((h,i)=>{
    const lines=t.slice(h.e, i+1<best.length?best[i+1].s:t.length).split('\n').map(l=>l.replace(/^[ \t]*[\u2022\u25CF\u25AA][ \t]+/,'\u2022 ').replace(/^[ \t]*[>o\u25E6\u25CB][ \t]+(?=\S)/,'\u2013 ').trim()).filter(l=>l && !WM_FRAG.test(l) && !PAGE_FURNITURE.test(l));
    const x=reflowExpl(lines).replace(/^(?:Detailed\s+Solution|Explanation|Exp|Solution|Sol|Reasoning|Reason|Rationale)\s*[:.\-\u2013)]\s*/i,'').replace(/^(?:Option\s*)?\(?[a-e]\)?\s+is\s+the\s+correct\s+(?:answer|option)\.?\s*/i,'');
    /* (build index-56) The first heading of a number wins, unless what it holds is only a few leftover words (a page header between the answer-key table and the first explanation: \"PTS (GS) ... Test Code\") and a later heading of the same number holds real English text. */
    const thin=v=>!v || (v.length<60 && (v.match(/[A-Za-z]{2,}/g)||[]).filter(w=>EN_STOP.has(w.toLowerCase())).length<2);
    if(x && (!out[h.n] || (thin(out[h.n]) && !thin(x) && x.length>out[h.n].length))) out[h.n]=x.slice(0,3500);
  });
  return out;
}
/* A word broken at a line end ("expla-" / "nation", "Indi-" / "an", "Non-" / "cooperation"). The joined word is kept when it is a word we have seen
   (in this text, the built-in list or the bank); a compound that appears with its hyphen elsewhere ("Non-cooperation") keeps the hyphen; otherwise
   a hyphen before a lowercase letter is a syllable break. Before a capital ("Indo-" / "Pak") the hyphen stays. */
function fixLineHyphens(text){
  const BRK=/([A-Za-z]+)-[ \t]*\n[ \t]*([a-z][A-Za-z]*)/g;
  const intact=text.replace(BRK,' ');   // words as printed in one piece (the broken halves are not evidence of a word)
  const plain=new Set(), comp=new Set();
  (intact.match(/[A-Za-z]+(?:-[A-Za-z]+)+/g)||[]).forEach(w=>comp.add(w.toLowerCase()));
  (intact.match(/[A-Za-z]{3,}/g)||[]).forEach(w=>plain.add(w.toLowerCase()));
  let v=null; try{ v=mendVocab(); }catch(e){}
  const known=w=>plain.has(w) || MEND_KNOWN.has(w) || (v && v.has(w));
  return text.replace(BRK,(m,a,b)=>{
    const j=(a+b).toLowerCase(), c=(a+'-'+b).toLowerCase();
    if(comp.has(c) && !plain.has(j)) return a+'-'+b;
    return a+b;
  }).replace(/([A-Za-z]{2,})-[ \t]*\n[ \t]*([A-Z][a-z])/g,'$1-$2')
    /* some PDFs lose the hyphen glyph itself: "expla" / "nation". Joined only when the first half is NOT a word anywhere and the whole is. */
    .replace(/(^|[^A-Za-z])([a-z]{3,})[ \t]*\n[ \t]*([a-z]{2,})(?![A-Za-z])/g,(m,pre,a,b)=>(!known(a) && known(a+b)) ? pre+a+b : m);
}
/* Study books print the theory as "Notes" and the questions under a "Question Bank" label, chapter after chapter. The notes are full of numbered
   lists ("1. Dynamo ... 2. Electric motor ...") that look exactly like questions, and the last notes lines used to be glued to the question before them.
   Everything from a "Notes" label up to the next "Question Bank" label is dropped; text before the first "Question Bank" label is dropped too when it holds no
   answers. A region that contains printed answers (two or more "Ans." lines) is never dropped: it must be real questions, so a mis-read label can not delete any. */
const NOTES_LABEL=/^(?:(?:study|short|quick|chapter)\s+)?notes\s*[:\-\u2013]?$/i;
const QBANK_LABEL=/^(?:question\s*bank|questions?\s*bank|practice\s+(?:questions?|set|mcqs?|exercise)|previous\s+years?(?:\u2019s|'s)?\s+questions?|mcq\s*bank)\s*[:\-\u2013]?$/i;
const ANS_ONE=/(?:^|\n)[ \t]*(?:(?:Correct|Right)[ \t]+)?Ans(?:wer)?\s*\.?\s*[:\-\u2013]?\s*\(?[a-e*]\)?(?![A-Za-z])/i;   // the same line pattern, but safe to .test() repeatedly
const ANS_LINE=/(?:^|\n)[ \t]*(?:(?:Correct|Right)[ \t]+)?Ans(?:wer)?\s*\.?\s*[:\-\u2013]?\s*\(?[a-e*]\)?(?![A-Za-z])/gi;
function stripNotes(text){
  if(!PARSE_OPTS.notes) return String(text);
  const L=String(text).split('\n'), n=L.length, drop=new Array(n).fill(false);
  const ansIn=(a,b)=>(L.slice(a,b).join('\n').match(ANS_LINE)||[]).length;
  let notesAt=-1, prevQB=-1, labels=0;
  for(let i=0;i<n;i++){
    const t=L[i].trim();
    if(!t) continue;
    if(QBANK_LABEL.test(t)){
      labels++;
      const from = notesAt>=0 ? notesAt : (prevQB<0 ? 0 : i);      // a Question Bank with no "Notes" label before it: only the text before the FIRST one counts as notes
      if(from<i && ansIn(from,i)<2){ for(let k=from;k<=i;k++) drop[k]=true; } else drop[i]=true;
      notesAt=-1; prevQB=i; continue;
    }
    if(NOTES_LABEL.test(t)) notesAt=i;
  }
  return labels ? L.filter((_,i)=>!drop[i]).join('\n') : String(text);
}
/* ---------- Parser safety net ----------
   1) parseSmart: reads the text with the standard rules first. Only when the result looks incomplete (fewer questions than printed answers, skipped
      numbers, blocks that could not be read) does it ALSO try four other reading styles, and keeps whichever scores best. A style that suits one
      book therefore can never lose questions in another: it only wins when it finds more, with fewer problems.
   2) The completeness check compares the questions found with the answers printed in the pages and lists exactly what is missing and why.
   3) PARSER_TESTS / runParserSelfTest: a built-in set of sample layouts that must keep parsing the same after any change. */
let PARSE_OPTS={notes:true, legacy:true, multi:true, figures:true};
const PARSE_STRATEGIES=[
  ['original rules',    {notes:true,  legacy:true,  multi:true,  figures:true,  fx:false}],   // exactly how files were read before the newer boundary rules: a file this reads completely is never touched by them
  ['standard',          {notes:true,  legacy:true,  multi:true,  figures:true}],
  ['notes kept',        {notes:false, legacy:true,  multi:true,  figures:true}],
  ['no old-font filter',{notes:true,  legacy:false, multi:true,  figures:true}],
  ['one sequence',      {notes:true,  legacy:true,  multi:false, figures:false}],
  ['plain',             {notes:false, legacy:false, multi:false, figures:false}]
];
function scoreParse(found, d){
  const long=found.filter(q=>q.text.length>1500 || q.options.some(o=>o.text.length>500)).length;
  const miss=new Set(d.missingNums.map(String)), lost=d.missingNums.length + d.rejected.filter(r=>!miss.has(String(r.num))).length;   // a skipped question counts once, not twice
  let sc=found.length*3 - 2*lost - 4*long - 3*(d.merged||[]).length;
  if(d.expected>0 && found.length>d.expected+2) sc-=6*(found.length-d.expected);   // far more "questions" than printed answers = false finds
  return sc;
}
function parseNeedsMore(found, d){ return d.expected>found.length || d.missingNums.length>0 || d.rejected.length>0 || (d.merged||[]).length>0; }
function parseSmartCore(text, solutionsText){
  const saved=PARSE_OPTS; let best=null; const tried=[];
  try{
    for(const [name,o] of profileOrder(text)){
      PARSE_OPTS=Object.assign({},o);
      let found, d;
      try{ found=parseFullText(text, solutionsText); d=lastParseDiag; }
      catch(e){ if(!best) throw e; continue; }
      tried.push(name+': '+found.length);
      const sc=scoreParse(found,d);
      if(!best || sc>best.sc) best={name,found,d,sc};
      if(!parseNeedsMore(found,d)) break;
    }
  } finally { PARSE_OPTS=saved; }
  best.d.strategy=best.name; best.d.tried=tried; lastParseDiag=best.d;
  return best.found;
}
function parseSmart(text, solutionsText){
  const found=parseSmartCore(text, solutionsText);
  if(disablePool || !poolMatched().length || !parseNeedsMore(found,lastParseDiag)) return found;
  const d1=lastParseDiag, ids=poolMatched().join(','), sm=matchedProfiles;   // shared knowledge was used and the read is still incomplete: try once without it
  disablePool=true; let f2=null, d2=null;
  try{ matchedProfiles=new Set(); f2=parseSmartCore(text, solutionsText); d2=lastParseDiag; } catch(e){ f2=null; } finally{ disablePool=false; matchedProfiles=sm; }
  if(f2 && scoreParse(f2,d2)>scoreParse(found,d1)){ d2.poolOff=true; lastParseDiag=d2; try{ logIssue('pool-worse','profiles '+ids,'pool'+ids); }catch(e){} return f2; }
  lastParseDiag=d1; return found;
}
/* ---- completeness check: one summary for everything read in this upload ---- */
let checkAgg=null;
function checkHide(){ const c=document.getElementById('checkCard'); if(c) c.style.display='none'; }
function checkReset(){ checkAgg={expected:0, found:0, items:[], samples:[], used:{}, sample:null}; checkHide(); }
function checkAdd(label, found, d, text){
  if(!checkAgg) checkReset();
  if(!d || (!found.length && !d.expected)) return;   // a part with no questions and no answers is notes only
  if(text && !checkAgg.sample && found.length>=3 && !d.rejected.length && !d.missingNums.length) checkAgg.sample=String(text);
  checkAgg.found+=found.length; checkAgg.expected+=Math.max(d.expected||0, found.length);
  const rej=new Set(d.rejected.map(r=>String(r.num)));
  d.rejected.forEach(r=>checkAgg.items.push({label, num:r.num, kind:r.fig?'figure':'unread', head:r.head, raw:r.raw}));
  d.missingNums.forEach(n=>{ if(!rej.has(String(n))) checkAgg.items.push({label, num:n, kind:'absent', head:''}); });
  (d.merged||[]).forEach(n=>checkAgg.items.push({label, num:n, kind:'merged', head:''}));
  if(d.strategy && d.strategy!=='standard') checkAgg.used[d.strategy]=(checkAgg.used[d.strategy]||0)+1;
  if(text && (d.rejected.length || d.missingNums.length || d.expected>found.length)) checkAgg.samples.push({label, text:String(text).slice(0,250000)});
}
const CHECK_WHY={figure:'its options are probably pictures or a diagram, which cannot be read as text',unread:'the text was found but the options could not be read',absent:'this number is not in the PDF text (it may be an image, or a page the PDF reader skipped)',merged:'may have another question stuck to it'};
function renderCheck(){
  const c=document.getElementById('checkCard'); if(!c || !checkAgg) return;
  const a=checkAgg, gap=Math.max(0,a.expected-a.found), n=a.items.length;
  if(!a.found && !n){ c.style.display='none'; return; }
  const ok=gap===0 && !n;
  const used=Object.keys(a.used);
  let h='<div style="display:flex;gap:8px;align-items:flex-start;"><div style="font-size:20px;line-height:1.2;">'+(ok?'\u2705':'\u26A0\uFE0F')+'</div><div style="flex:1;min-width:0;">'
   +'<div style="font-weight:700;font-size:14px;">'+(ok ? 'All '+a.found+' questions read \u2014 this matches the answers printed in the PDF.'
      : 'Read '+a.found+' question'+(a.found===1?'':'s')+(gap?'; the pages show about '+a.expected+' answers, so '+gap+' may be missing.':'.'))+'</div>'
   +(used.length?'<div class="muted" style="font-size:11.5px;margin-top:2px;">Extra reading style used: '+escH(used.join(', '))+' (it found more).</div>':'')
   +'</div></div>';
  if(n){
    h+='<details style="margin-top:8px;"><summary style="cursor:pointer;font-size:13px;">See what was not read ('+n+')</summary><div style="margin-top:6px;font-size:12px;line-height:1.5;">';
    a.items.slice(0,40).forEach(it=>{ h+='<div style="padding:4px 0;border-top:1px solid var(--border);"><b>Q'+escH(it.num)+'</b> <span class="muted">('+escH(it.label||'')+')</span> \u2014 '+CHECK_WHY[it.kind]+'.'+(it.head?'<div class="muted" style="font-size:11px;">'+escH(String(it.head).slice(0,110))+'\u2026</div>':'')+'</div>'; });
    if(n>40) h+='<div class="muted">\u2026and '+(n-40)+' more.</div>';
    h+='</div></details>'
     +'<div class="row" style="margin-top:8px;"><button class="secondary" onclick="checkCopyMissed()">Copy missed text</button>'
     +(a.samples.length?'<button class="secondary" onclick="checkSaveSample()">Save problem sample</button>':'')+'</div>'
     ;
  }
  h+='<div id="learnNote" class="muted" style="font-size:11.5px;margin-top:6px;">'+recogNote()+'</div>';
  c.innerHTML=h; c.style.background=ok?'var(--green-bg)':'var(--warn-bg)'; c.style.display='block';
  if(!ok && poolMatched().length){ const el0=document.getElementById('learnNote'); if(el0) el0.innerHTML='Shared knowledge for this book was used but some questions are still missing. <a href="#" onclick="rereadWithoutPool();return false;">Read again without it</a>'; try{ logIssue('pool-incomplete','profiles '+poolMatched().join(','),'pool'+poolMatched().join(',')); }catch(e){} }
  if(ok) setTimeout(()=>{ let r=null; try{ r=learnFromUpload(); }catch(e){ console.warn('learn failed',e); } const el=document.getElementById('learnNote'); if(!el || !r) return;
    if(learnNoteText(r)) el.textContent=learnNoteText(r);
    if((r.kind==='new'||r.kind==='updated') && lastLearnedProfile && fbOk()){
      if(loadLS('tm_pool_auto',true)) poolSubmit(lastLearnedProfile,lastHint).then(x=>{ if(x==='ok') el.textContent+=' Shared with other students.'; });
      else { const b=document.createElement('div'); b.style.marginTop='6px'; b.innerHTML='Help other students preparing with this book? Only the repeated header/footer lines are shared \u2014 never your questions. <button class="secondary" style="margin-left:4px;" onclick="shareLearned(this)">Share</button>'; el.appendChild(b); }
    } },0);
  else pendingFurniture=new Set();   // only a verified-complete read is allowed to teach the app
}
function checkCopyMissed(){
  const t=(checkAgg?checkAgg.items:[]).filter(i=>i.raw).map(i=>'Q'+i.num+'. '+i.raw).join('\n\n');
  if(!t){ showToast('Nothing to copy: the missed questions have no readable text.','info'); return; }
  copyText(t).then(ok=>showToast(ok?'Missed text copied \u2713':'Could not copy automatically.', ok?'info':'error'));
}
function checkSaveSample(){
  if(!checkAgg || !checkAgg.samples.length) return;
  const t='# Test Maker parser sample \u2014 text of the parts that were not fully read ('+new Date().toISOString().slice(0,10)+')\n\n'+checkAgg.samples.map(x=>'### '+x.label+'\n'+x.text).join('\n\n');
  shareFile(t, 'parser-sample-'+new Date().toISOString().slice(0,10)+'.txt');
}
/* ---- built-in regression set: every layout here must keep parsing exactly like this ---- */
const PARSER_TESTS=[
  {name:'Plain Q1. / Ans: format', count:3, keys:'aaa', text:'Q1. Which is the capital of France?\n(a) Paris\n(b) Rome\n(c) Berlin\n(d) Madrid\nAns: (a)\nExplanation: Paris is the capital.\nTag: UPSC CSE 2021\n\nQ2. Consider the statements:\n1. Sun is a star.\n2. Moon is a planet.\nWhich is correct?\n(a) 1 only\n(b) 2 only\n(c) Both\n(d) None\nAns: (a)\nExplanation: Moon is a satellite.\n\nQ3. The unit of power is\n(a) Watt\n(b) Joule\n(c) Newton\n(d) Pascal\nAns: (a)'},
  {name:'Book layout: two options per line, Ans. line', count:3, keys:'aab', text:'1. The unit of force is :\n(a) Newton (b) Joule\n(c) Watt (d) Pascal\nU.P.P.C.S. (Pre) 2012\nAns. (a)\nForce is measured in newton.\n2. Unit of work is :\n(a) Joule (b) Watt\n(c) Pascal (d) Tesla\nI.A.S. (Pre) 2010\nAns. (a)\nWork is measured in joule.\n3. Noise level of a library is about\n(a) 10 dB (b) 20 dB\n(c) 60 dB (d) 100 dB\nAns. (b)\nSound.'},
  {name:'Notes with numbered list before Question Bank', count:2, keys:'ba', text:'Notes\n\u2022 Mechanics is science.\n1. Dynamo Conversion A\n2. Motor Conversion B\n3. Mic Conversion C\nQuestion Bank\n1. A simple machine helps in doing :\n(a) Less work\n(b) Same work with less force\n(c) Slow\n(d) Fast\nI.A.S. (Pre) 1996\nAns. (b)\nMachines help.\n2. Unit of power?\n(a) Watt (b) Joule\n(c) N (d) Pa\nAns. (a)\nPower.'},
  {name:'Two topics, each numbered from 1', count:6, keys:'abcdab', text:'1. A?\n(a) x (b) y\n(c) z (d) w\nAns. (a)\nex1\n2. B?\n(a) x (b) y\n(c) z (d) w\nAns. (b)\nex2\n3. C?\n(a) x (b) y\n(c) z (d) w\nAns. (c)\nex3\n1. D?\n(a) x (b) y\n(c) z (d) w\nAns. (d)\nex4\n2. E?\n(a) x (b) y\n(c) z (d) w\nAns. (a)\nex5\n3. F?\n(a) x (b) y\n(c) z (d) w\nAns. (b)\nex6'},
  {name:'Names like WannaCry / GSLV-MkIII are not old-font Hindi', count:2, keys:'cb', text:"1. The terms 'WannaCry, Petya and EternalBlue'\nare related to :\n(a) Exoplanets (b) Cryptocurrency\n(c) Cyberattacks (d) Mini satellites\nAns. (c)\nCyberattacks.\n2. Which vehicle launched Chandrayaan-2?\n(a) GSLV-MkIII-M1 (b) GSLV-MkII-M2\n(c) GSLV-MkIV-M8 (d) GSLV-MkV-M4\nAns. (b)\nGSLV."},
  {name:'Missing bracket typo (b 750', count:2, keys:'ca', text:'1. How many watts are there in a horsepower?\n(a) 1000 (b 750\n(c) 746 (d) 748\nAns. (c)\nHorse power.\n2. Unit of work is :\n(a) Joule (b) Watt\n(c) Pascal (d) Tesla\nAns. (a)\nJoule.'},
  {name:'Units after numbers (500 ml)', count:2, keys:'ba', text:'1. Blood in an adult is about :\n(a) 6000 ml (b) 5000 ml\n(c) 4000 ml (d) 3000 ml\nAns. (b)\nBlood.\n2. Dose of vaccine is :\n(a) 0.5 ml (b) 1 ml\n(c) 2 ml (d) 3 ml\nAns. (a)\nDose.'},
  {name:'Q.1) style with answer key at the end', count:2, keys:'aa', text:'Q.1) Which of the following is a river?\na) Ganga\nb) Mount\nc) Lake\nd) Sea\nQ.2) Capital of India?\na) Delhi\nb) Mumbai\nc) Pune\nd) Goa\n\nAnswer Key\n1-a, 2-a'},
  {name:'Answer grid at the end (Q. No. Ans. rows)', count:4, keys:'bcad', text:'Q1. Capital of India?\n(a) Mumbai\n(b) Delhi\n(c) Pune\n(d) Goa\nQ2. Which is a river?\n(a) Hill\n(b) Lake\n(c) Ganga\n(d) Sea\nQ3. Unit of force?\n(a) Newton\n(b) Joule\n(c) Watt\n(d) Pascal\nQ4. Largest planet?\n(a) Mars\n(b) Venus\n(c) Earth\n(d) Jupiter\n5 | P a g e\nQ. No. Ans. Q. No. Ans.\n1 B 3 A\n2 C 4 D'},
  {name:'Assertion and Reason', count:2, keys:'ba', text:'1. Assertion (A): The sky is blue.\nReason (R): Light scatters.\n(a) Both A and R are true and R explains A\n(b) Both A and R are true but R does not explain A\n(c) A is true but R is false\n(d) A is false but R is true\nAns. (b)\nex\n2. Unit of force is\n(a) Newton (b) Joule\n(c) Watt (d) Pascal\nAns. (a)\nex'},
  {name:'A question with picture options is reported, not lost silently', count:2, keys:'ab', text:'1. The unit of force is :\n(a) Newton (b) Joule\n(c) Watt (d) Pascal\nAns. (a)\nex1\n2. Which graph shows free fall?\nAns. (c)\nex2\n3. Unit of work is :\n(a) Joule (b) Watt\n(c) Pascal (d) Tesla\nAns. (b)\nex3'}
];
function runParserSelfTest(){
  const saved=lastParseDiag, out=[], savedPool=disablePool; disablePool=true;
  PARSER_TESTS.forEach(t=>{
    let ok=false, got='';
    try{ const f=parseSmart(t.text, t.sol||''); const k=f.map(q=>q.correctKey||'-').join(''); got=f.length+' questions, answers '+k; ok=f.length===t.count && k===t.keys; }
    catch(e){ got='crashed: '+(e&&e.message); }
    out.push({name:t.name, ok, got, want:t.count+' questions, answers '+t.keys});
  });
  const sm=matchedProfiles; matchedProfiles=new Set();
  parseFixtures.forEach(f=>{ let got=''; try{ got=parseSig(parseSmart(f.text,'')); }catch(e){ got='crashed'; } out.push({name:'Saved: '+f.name, ok:got===f.sig, got, want:f.sig}); });
  matchedProfiles=sm; lastParseDiag=saved; disablePool=savedPool; return out;
}
function parserSelfTestUi(){
  const r=runParserSelfTest(), bad=r.filter(x=>!x.ok), el=document.getElementById('selfTestMsg');
  if(el) el.textContent = bad.length ? '\u2717 '+bad.length+' of '+r.length+' failed: '+bad.map(b=>b.name).join('; ') : '\u2713 all '+r.length+' sample layouts read correctly';
}
function parseFullText(text, solutionsText){
  text = String(text||'').replace(PARSE_OPTS.fx!==false ? /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/g : /(?!)/g,'').replace(/\uFB00/g,'ff').replace(/\uFB01/g,'fi').replace(/\uFB02/g,'fl').replace(/\uFB03/g,'ffi').replace(/\uFB04/g,'ffl').replace(/[\uFB05\uFB06]/g,'st');   // typographic ligatures (\uFB01 etc.) -> plain letters
  text = rejoinSplitCodeTable(stripNotes(fixLineHyphens(cleanWatermarkNoise(applyProfileJunk(text.replace(/\r/g,''))))));
  const boundaries = findQBoundaries(text);
  let out = [];
  const diag = {merged:[], ts:new Date().toISOString(), textLen:text.length, solLen:(solutionsText||'').trim().length, boundaries:boundaries.length, rejected:[], head: boundaries.length ? '' : text.replace(/\s+/g,' ').trim().slice(0,150)};
  for(let i=0;i<boundaries.length;i++){
    const bodyStart = boundaries[i].bodyStart;
    let bodyEnd = (i+1<boundaries.length) ? boundaries[i+1].start : text.length;
    if(i+1===boundaries.length){ const cut=text.slice(bodyStart).search(/\n[ \t]*(?:answer\s*key\b|answers?\s+(?:with|&|and)\s+explanations?\b|(?:detailed\s+)?(?:solutions?|explanations?)(?:\s*(?:&|and)\s*(?:solutions?|explanations?|answers?))?[ \t]*(?=\n|$))/i); if(cut>0) bodyEnd=bodyStart+cut; { const kt=keyTables(text.slice(bodyStart, bodyEnd)); if(kt.length) bodyEnd=bodyStart+kt[0].start; } }   /* an answer grid ("Q. No. Ans." + rows of number/letter pairs) must not become the last option */   /* only a heading ON ITS OWN LINE ends the last question: an option that wraps onto a line starting "explanation of (A)." must not */   // last question must not swallow the answer section
    const q = parseBlock(String(boundaries[i].num), text.slice(bodyStart, bodyEnd));
    q.run = boundaries[i].run||0;
    if(q.options.length>=2 && q.text){ out.push(q); if((text.slice(bodyStart, bodyEnd).match(ANS_LINE)||[]).length>=2) diag.merged.push(boundaries[i].num); }
    else { const raw=text.slice(bodyStart, bodyEnd);
      diag.rejected.push({num:boundaries[i].num, fig: !q.options.length && /(?:^|\n)[ \t]*(?:Correct[ \t]+)?Ans/i.test(raw), raw: raw.trim().slice(0,900), why: !q.text ? 'no question text' : (q.options.length+' option(s) found, need 2+'), head: raw.replace(/\s+/g,' ').trim().slice(0,90),
        tail: diagVis(raw.slice(-70)), len: raw.length, lines: raw.split('\n').map(l=>l.trim()).filter(Boolean).slice(0,8).map(l=>l.slice(0,14))}); }
  }
  const map = Object.assign({}, buildAnswerMap(text, true));
  let ex = {};
  if(solutionsText && solutionsText.trim()){ const sol=solutionsText.replace(/\r/g,''); Object.assign(map, buildAnswerMap(sol, false)); ex = buildExplMap(sol); }
  else { const base = boundaries.length ? boundaries[boundaries.length-1].bodyStart : 0, k = text.slice(base).search(INLINE_SOL); if(k>0) ex = buildExplMap(text.slice(base+k)); }   // explanations printed after the last question
  const oneRun = !out.some(q=>q.run!==out[0].run);   // answer keys and explanation lists are looked up by number, which is only safe while the numbers are not repeated by a second topic
  out.forEach(q=>{ if(!oneRun) return; if(!q.correctKey && map[q.num]) q.correctKey = map[q.num]; if(!q.explanation && ex[q.num]) q.explanation = ex[q.num]; });
  { const known = mendVocab(); out.forEach(q=>mendQuestion(q, known)); }   // no gaps inside words ("fi rst", "N ow")
  {   // "See the explanation of above question." -> the real text of that earlier question (repeats of one question share one explanation)
    const SEE = /^\(?\s*(?:see|refer(?:\s+to)?)\s+(?:the\s+)?(?:explanation|solution)\s+(?:of|to|for)\s+(?:the\s+)?(?:(above|previous|preceding|last)\s+question|q(?:uestion)?\.?\s*(?:no\.?)?\s*(\d{1,3}))\s*\.?\s*\)?$/i;
    out.forEach((q,i)=>{
      const m = q.explanation ? SEE.exec(q.explanation.trim()) : null; if(!m) return;
      const src = m[1] ? out[i-1] : out.find(x=>String(x.num)===m[2] && x.run===q.run);
      const SH=/^\[Shared with [^\]]*\]\s*/;
      q.explanation = (src && src.explanation && !SEE.test(src.explanation.trim())) ? '[Shared with '+(m[1] ? 'the question above' : 'question '+m[2])+'] '+src.explanation.replace(SH,'') : null;   // the book prints one explanation for several questions: it is labelled, so it is not mistaken for this question's own
    });
  }
  const nums = out.map(q=>parseInt(q.num,10)).filter(n=>!isNaN(n));
  diag.parsed = out.length; diag.runs = new Set(out.map(q=>q.run)).size; diag.alt = lastAltRuns.slice(0,8);
  diag.noAnswer = out.filter(q=>!q.correctKey).map(q=>q.num);
  diag.noExpl = out.filter(q=>!q.explanation).map(q=>q.num);
  diag.disputed = out.filter(q=>q.correctKey==='*').map(q=>q.num);
  diag.missingNums = []; diag.dupNums = [];
  { const byRun={}; out.forEach(q=>{ (byRun[q.run||0]=byRun[q.run||0]||[]).push(parseInt(q.num,10)); });
    Object.values(byRun).forEach(arr=>{ arr=arr.filter(n=>!isNaN(n)); if(!arr.length) return; const set=new Set(arr); for(let n=Math.min(...arr); n<=Math.max(...arr); n++) if(!set.has(n)) diag.missingNums.push(n); const seen=new Set(); arr.forEach(n=>{ if(seen.has(n)) diag.dupNums.push(n); seen.add(n); }); }); }
  diag.ansLines = (text.match(/\bAns(?:wer)?\b/gi)||[]).length;
  diag.expected = Math.max((text.match(ANS_LINE)||[]).length, Object.keys(map).length);   // answers printed in these pages / the key: what the parser should have found
  diag.gaps = [];
  diag.missingNums.slice(0,4).forEach(n=>{
    let k=-1; for(let i=0;i<boundaries.length;i++){ if(boundaries[i].num<n && (i+1>=boundaries.length || boundaries[i+1].num>n)){ k=i; break; } }
    if(k<0) return;
    const a=boundaries[k], b=boundaries[k+1], seg=text.slice(a.bodyStart, b ? b.start : Math.min(text.length, a.bodyStart+6000));
    const re=new RegExp('(?:^|[^\\d])'+n+'(?!\\d)','g'), hits=[]; let m;
    while(hits.length<3 && (m=re.exec(seg))){
      const at=m.index+m[0].length-String(n).length, nx=seg.charAt(at+String(n).length), code=nx && nx.charCodeAt(0)>127 ? ' [next char U+'+nx.charCodeAt(0).toString(16).toUpperCase()+']' : '';
      hits.push(diagVis(seg.slice(Math.max(0,at-25), at+String(n).length+25))+code);
    }
    diag.gaps.push({n, after:a.num, before:b?b.num:null, len:seg.length, end:diagVis(seg.slice(-70)), hits});
  });
  lastParseDiag = diag;
  return out;
}
/* ---------- Parse report: a short, text-only summary of what the parser found and what it could not read.
   Students tap the button and send it to the app owner; it holds no question bank, no answers and no personal data. ---------- */
const APP_BUILD = 'index-88';
let lastParseDiag = null;
/* Shows whitespace in a report: line breaks as a pilcrow, invisible characters as <U+code>, so the layout around a failure is visible. */
function diagVis(t){ return String(t).replace(/[\u00A0\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]/g,c=>'<U+'+c.charCodeAt(0).toString(16).toUpperCase()+'>').replace(/[ \t]+/g,' ').replace(/\s*\n\s*/g,' \u00B6 ').trim(); }   // odd invisible characters are spelled out
function buildParseReport(issue){
  const d = lastParseDiag, L = [];
  const list = (a,max)=> a.length ? (a.slice(0,max).join(', ') + (a.length>max ? ' \u2026(+'+(a.length-max)+' more)' : '')) : 'none';
  L.push('TEST MAKER PARSE REPORT');
  if(issue) L.push('Issue: '+issue);
  L.push('Build: '+APP_BUILD+' | '+new Date().toISOString());
  L.push('Device: '+navigator.userAgent.slice(0,160)+' | screen '+screen.width+'x'+screen.height);
  const ps = document.getElementById('pdfStatus'), ps2 = document.getElementById('pdfStatus2');
  if(ps && ps.textContent.trim()) L.push('PDF status: '+ps.textContent.trim().slice(0,160));
  if(ps2 && ps2.textContent.trim()) L.push('Solutions PDF status: '+ps2.textContent.trim().slice(0,160));
  if(!d){ L.push('', 'No parse has been run yet in this session.'); return L.join('\n'); }
  L.push('', 'Text length: '+d.textLen+' chars | Solutions text: '+d.solLen+' chars | "Ans" mentions: '+d.ansLines);
  L.push('Question markers found: '+d.boundaries+' | Questions parsed: '+d.parsed);
  if(!d.boundaries) L.push('No question numbers detected. Text starts with: "'+d.head+'"');
  L.push('Missing numbers in sequence: '+list(d.missingNums,40));
  if(d.gaps && d.gaps.length){
    L.push('', 'Where the missing numbers should be:');
    d.gaps.forEach(g=>{
      L.push('  Q'+g.n+' - between Q'+g.after+' and '+(g.before!=null?'Q'+g.before:'the end')+' ('+g.len+' chars) | that block ends: "'+g.end+'"');
      L.push(g.hits.length ? '      "'+g.n+'" appears inside it as: '+g.hits.map(h=>'"'+h+'"').join('  ') : '      no trace of "'+g.n+'" in that block, so it may simply be absent from the paper');
    });
    L.push('');
  }
  L.push('Duplicate numbers: '+list(d.dupNums,20));
  if(d.alt && d.alt.length) L.push('Other question runs ignored: '+d.alt.map(a=>'Q'+a.from+'-Q'+a.to+' ('+a.n+')').join(', ')+' (usually the previous chapter\u2019s last questions on a shared page)');
  L.push('Parsed but no answer: '+list(d.noAnswer,40));
  L.push('Parsed but no explanation: '+list(d.noExpl||[],40));
  L.push('Disputed (*): '+list(d.disputed,20));
  if(d.rejected.length){
    L.push('', 'Blocks skipped ('+d.rejected.length+'):');
    d.rejected.slice(0,12).forEach(r=>{ L.push('  Q'+r.num+' - '+r.why+' | '+(r.len||0)+' chars | starts: "'+r.head+'"'); if(r.tail) L.push('      ends: "'+r.tail+'"'); if(r.lines && r.lines.length) L.push('      line starts: '+r.lines.map(x=>'['+x+']').join(' ')); });
    if(d.rejected.length>12) L.push('  \u2026(+'+(d.rejected.length-12)+' more)');
  }
  L.push('', 'Now in preview: '+parsedBatch.length+' question(s), '+parsedBatch.filter(q=>!q.correctKey).length+' without an answer.');
  return L.join('\n');
}
/* ---------- Sync across devices: optional Google sign-in ----------
   Students normally get a silent anonymous ID (no login). Signing in with Google LINKS that ID to the Google account, so
   nothing moves. On a second device the account already owns data, so this device's own data is merged into it. ---------- */
const HK = h => [h.date,h.mode,h.total,h.correct].join('|');
async function mergeLocalIntoAccount(pend){
  const byId = new Map(bank.map(q=>[q.id,q])), cnt = {};
  if(LEAN_ACTIVE){ const need=[]; (pend.bank||[]).forEach(r=>{ const l=byId.get(r.id); if(l && LEAN.has(l) && (r.u||0)>(l.u||0)) need.push(l); }); if(need.length) await qHydrate(need); need.forEach(q=>NOEVICT.add(q)); }
  bank.forEach(q=>{ cnt[q._batchId] = (cnt[q._batchId]||0)+1; });
  const changed = new Set(); let added = 0, updated = 0, hist = 0;
  const newBatch = () => 'b'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
  for(const r of (pend.bank||[])){
    const l = byId.get(r.id);
    if(!l){
      const {_batchId:_o0,_g0:_o1,_g1:_o2,_g2:_o3,_cm:_o4,_lcd:_o5,_he:_o6,_cc:_o7,_qb:_o8,_sg:_o9,_kw:_o10,...n} = r;   // keeps the question's progress too (stripInternal would drop flags and attempts when progress is stored separately)
      if(!openBatchId || (cnt[openBatchId]||0)>=BATCH_SIZE) openBatchId = newBatch();
      n._batchId = openBatchId; cnt[openBatchId] = (cnt[openBatchId]||0)+1;
      bank.push(n); byId.set(n.id,n); changed.add(n._batchId); added++; continue;
    }
    let ch = false;   // same question on both sides: the newer edit wins, flags follow the newer flag stamp, attempts keep the higher count
    if((r.u||0)>(l.u||0)){ ['text','options','correctKey','subject','topic','sourceTag','num','explanation'].forEach(k=>{ l[k]=r[k]; }); l.u=r.u; l.cs=csig(l); ch=true; }
    { const a=progOf(l), before=canon(a); applyProg(l, mergeProgKeep(a, progOf(r))); if(canon(progOf(l))!==before) ch=true; }   // flags follow the newer flag stamp; attempts, attempt history, archive and smart values follow the higher attempt count
    if(ch){ changed.add(l._batchId); updated++; }
  }
  { const mm = batchMembers(changed); for(const bid of changed) await rewriteBatch(bid, mm.get(bid)); }
  const have = new Set(history.map(HK)), fresh = [];
  for(const h of (pend.history||[])){ if(!have.has(HK(h))){ history.push(h); have.add(HK(h)); fresh.push(h); } }
  hist = await persistHistoryBulk(fresh);
  history.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  return {added, updated, hist};
}
async function finishPendingMerge(){
  try{
    const pend = await idbGet('tm_pending_merge');
    if(!pend || !syncAccount || pend.from===fbUid) return;
    const r = await mergeLocalIntoAccount(pend);
    await idbSet('tm_pending_merge', null);
    try{ if(pend.settings && typeof pend.settings==='object'){ settings=mergeRestoredSettings(pend.settings); persistSettings(); try{ syncPrefsFromSettings(); }catch(e){} } }catch(e){}   // settings of this device that the account does not have yet are added; the more recent value wins
    try{ opCloudSync(true).catch(()=>{}); seenCloudSync(true).catch(()=>{}); notesCloudSoon(800); }catch(e){}   // one-pagers, planner 'seen' set and notes of this device join the account
    showToast('Devices combined: +'+r.added+' new question(s), '+r.updated+' updated'+(r.hist?', +'+r.hist+' test result(s)':'')+'.', 'info');
    renderBank(); renderHistory();
  }catch(e){ console.warn('Merge after sign-in not finished, will retry next start', e); }
}
function syncEmail(){ const u = firebase.auth().currentUser; return u ? (u.email || (u.providerData[0] && u.providerData[0].email) || '') : ''; }
async function googleSyncSignIn(){
  const user = firebase.auth().currentUser; if(!user || !user.isAnonymous) return;
  const provider = new firebase.auth.GoogleAuthProvider();
  try{
    await user.linkWithPopup(provider);   // first device: this browser's ID becomes the Google account's ID, no data moves
    syncAccount = true; gsMark(syncEmail(), fbUid); gsWatch();
    showToast('Signed in \u2713 Your data now follows your Google account.', 'info');
    renderStorageSheet();
  }catch(e){
    if(e && e.code==='auth/credential-already-in-use' && e.credential){
      if((bank.length || history.length) && !confirm('This Google account already has saved data (from another device).\n\nCombine the data on this device with it? Nothing on either side is deleted.')) return;
      try{
        showToast('Combining\u2026 please keep the app open.', 'info');
        const pend = {from: fbUid, at: new Date().toISOString(), bank: await bankFullItems(), history: history.slice(), settings: JSON.parse(JSON.stringify(settings))};
        await idbSet('tm_pending_merge', pend);   // safety copy: if anything is interrupted, the merge is finished on the next start
        const cred = await firebase.auth().signInWithCredential(e.credential);
        fbUid = cred.user.uid; syncAccount = true; gsMark(cred.user.email||syncEmail(), fbUid); gsWatch(); dbNS = makeNs(fbUid); setTimeout(()=>{ try{ flushIssues(); }catch(e){} }, 0);
        await loadFromDb();
        await finishPendingMerge();
        pingVisit(); renderBank(); renderHistory(); renderStorageSheet();
      }catch(err){
        console.warn('Sync sign-in failed', err);
        showToast('Could not finish signing in. Please try again.', 'error');
      }
    } else if(e && (e.code==='auth/popup-closed-by-user' || e.code==='auth/cancelled-popup-request')){ /* cancelled */ }
    else if(e && e.code==='auth/popup-blocked') showToast('The sign-in pop-up was blocked. Allow pop-ups and try again.', 'error');
    else if(e && e.code==='auth/unauthorized-domain') showToast('This web address is not authorised for sign-in yet. Ask the admin.', 'error');
    else if(e && e.code==='auth/operation-not-allowed') showToast('Google sign-in is not switched on yet. Ask the admin.', 'error');
    else if(e && e.code==='auth/network-request-failed') showToast('No internet connection. Check it and try again.', 'error');
    else if(e && (e.code==='auth/operation-not-supported-in-this-environment' || e.code==='auth/web-storage-unsupported')) showToast('Sign-in does not work inside this view. Open Test Maker in Chrome or Safari.', 'error');
    else showToast('Sign-in failed. Please try again.', 'error');
  }
}
async function googleSyncSignOut(){
  showToast('Saving your latest changes\u2026','info');
  try{ await flushBatches(); }catch(e){}
  try{ await flushProgress(); }catch(e){}
  try{ await notesCloudSync(); }catch(e){}
  try{ await opCloudSync(true); }catch(e){}
  await new Promise(r=>setTimeout(r,900));
  try{ await obRun(); }catch(e){}
  let waiting=0; try{ waiting=await idbCount(IDB_OB); }catch(e){}   // whatever is still in the safety copy has not reached the account
  const msg = waiting
    ? 'Some of your latest changes ('+waiting+') have not reached your account yet, probably because there is no connection.\n\nIf you sign out now they will be lost. Sign out anyway?'
    : 'Sign out on this device?\n\nThis device will start empty. Your data stays safe in your Google account: sign in again to get it back.';
  if(!confirm(msg)) return;
  try{ await cacheDrop(); }catch(e){}
  try{ await idbRun([IDB_OB],st=>{ st[IDB_OB].clear(); }); }catch(e){}   // nothing of this account stays on the device
  gsClear();   // a deliberate sign-out: the device must not ask to sign in again
  try{ await firebase.auth().signOut(); }catch(e){}
  location.reload();
}
let _lastCloudLoad = Date.now();
let _rfBusy=null;   // build index-87: a refresh that is already running is shared, never doubled
function refreshFromCloud(manual){ if(_rfBusy && !manual) return _rfBusy; const p=refreshFromCloudRun(manual); if(!manual){ _rfBusy=p; const done=()=>{ if(_rfBusy===p) _rfBusy=null; }; p.then(done,done); } return p; }
async function refreshFromCloudRun(manual){
  if(!dbNS || !syncAccount) return;
  if(session && !session.done){ if(manual) showToast('Finish or leave the running test first.', 'info'); return; }
  try{
    if(manual || _lastU===null || Date.now()-_lastFull>fullEvery()) await loadFromDb(); else { await loadDelta(); try{ await settingsPull(); }catch(e){} }
    try{ await notesCloudSync(); }catch(e){}
    try{ await opCloudSync(!!manual); }catch(e){} try{ await seenCloudSync(!!manual); }catch(e){}   // full reload on tap or once a day (catches removed batches); otherwise only what changed
    _lastCloudLoad = Date.now();
    renderBank(); renderHistory(); renderStorageSheet(); try{ if(isHomeOn()) renderHome(); }catch(e){}
    if(manual) showToast('Up to date \u2713', 'info');
  }catch(e){ if(manual) showToast('Could not refresh. Check your internet connection.', 'error'); }
}
/* Anonymous usage numbers for the admin dashboard: one small visitor record per student (first/last seen, visit count,
   device type, app build) and one tiny record per student per day. No name, email or study data. Runs once a day per student. */
function localDayStr(d){ d=d||new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function pingVisit(){
  try{
    if(typeof firebase==='undefined' || !fbUid) return;
    const day = localDayStr(), mark = day+'_'+fbUid;
    if(localStorage.getItem('tm_ping')===mark) return;
    const fs = firebase.firestore(), FV = firebase.firestore.FieldValue, now = FV.serverTimestamp();
    const ua = navigator.userAgent, platform = /iPhone|iPad|iPod/i.test(ua) ? 'ios' : /Android/i.test(ua) ? 'android' : 'desktop';
    const vref = fs.collection('visitors').doc(fbUid);
    vref.update({lastSeen:now, sessions:FV.increment(1), build:APP_BUILD, platform})
      .catch(e=>{ if(e && e.code==='not-found') return vref.set({uid:fbUid, firstSeen:now, lastSeen:now, sessions:1, build:APP_BUILD, platform}); throw e; })
      .catch(e=>console.warn('Visit not recorded', e));
    fs.collection('dailyActive').doc(mark).set({uid:fbUid, day})
      .then(()=>{ try{ localStorage.setItem('tm_ping', mark); }catch(e){} })
      .catch(e=>console.warn('Daily activity not recorded', e));
  }catch(e){ /* usage numbers must never break the app */ }
}
/* Background problem reports: sent silently to the admin through Firebase (collection "bugReports", write-only for students).
   Guard rails: same problem only once per session, at most 5 per device per day, never blocks or slows the app, never shows an error. */
const _sentIssues = new Set(), _pendingIssues = [];
/* Areas: the part of the kind before the first "-". pdf-* and parse-* are the parsing area; backup-*, restore-*, storage-*, crash-*,
   render-* and import-* are the others. Quota: 5 reports per area and 12 in total per device per day, so one noisy area (say an
   error loop) can never use up the allowance of the others. Reports raised before sign-in finishes wait in a short queue. */
function issueArea(kind){ const a = String(kind).split('-')[0]; return (a==='pdf') ? 'parse' : a; }
function flushIssues(){ while(_pendingIssues.length){ const x = _pendingIssues.shift(); logIssue(x[0], x[1], x[2]); } try{ flushQuestionIssues(); }catch(e){} }
/* Lean report for every area except parsing: counts and settings only, never question text, answers, history or notes. */
function buildIssueReport(issue){
  const L = [], age = lastBackupMs() ? ageText(Date.now()-lastBackupMs()) : 'never';
  const tab = ['bank','test','history'].filter(n=>{ const e=document.getElementById('screen-'+n); return e && e.classList.contains('active'); })[0] || '?';
  L.push('TEST MAKER PROBLEM REPORT');
  L.push('Issue: '+issue);
  L.push('Build: '+APP_BUILD+' | '+new Date().toISOString());
  L.push('Device: '+navigator.userAgent.slice(0,160)+' | screen '+screen.width+'x'+screen.height+' | online '+navigator.onLine);
  L.push('Data: '+bank.length+' questions, '+history.length+' history records, '+notes.length+' notes | storage '+storageMode+(useIdb?' (IndexedDB)':' (localStorage)'));
  L.push('Backup: '+(backupTarget==='drive' && driveState.connected ? 'Google Drive' : (backupDirHandle ? 'folder ('+folderPerm+')' : 'no location chosen'))+' | auto '+(autoBackupOn?'on':'off')+' | last '+age+' | error: '+String(bkLastError||'none').slice(0,120));
  L.push('Screen: '+tab+(session && !session.done ? ' | test running, question '+((session.currentIdx|0)+1)+' of '+session.questions.length+', mode '+session.testMode : ''));
  return L.join('\n');
}
function logIssue(kind, detail, sig){
  try{
    if(typeof firebase==='undefined' || !fbUid){ if(_pendingIssues.length<10 && !_pendingIssues.some(x=>x[0]===kind && x[2]===sig)) _pendingIssues.push([kind,detail,sig]); return; }
    const area = issueArea(kind);
    if(area!=='parse' && /Failed to fetch|NetworkError|Load failed/i.test(String(detail))) return;   // dropped connections are not app bugs
    if((area==='backup' || area==='restore') && !navigator.onLine) return;
    const key = kind+'|'+(sig||detail||'');
    if(_sentIssues.has(key)) return;
    const day = new Date().toISOString().slice(0,10);
    let rec = {}; try{ rec = JSON.parse(localStorage.getItem('tm_issue_quota')||'{}'); }catch(e){}
    if(rec.day!==day || typeof rec.n!=='number' || !rec.a) rec = {day, n:0, a:{}};
    if(rec.n>=12 || (rec.a[area]||0)>=5) return;   // (question issues are counted separately, see sendQuestionIssue)
    _sentIssues.add(key); rec.n++; rec.a[area]=(rec.a[area]||0)+1;
    try{ localStorage.setItem('tm_issue_quota', JSON.stringify(rec)); }catch(e){}
    const isParse = area==='parse', d = isParse ? lastParseDiag : null, issue = kind+(detail?' \u2014 '+String(detail).slice(0,300):'');
    firebase.firestore().collection('bugReports').add({
      uid: fbUid, kind, build: APP_BUILD, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      ua: navigator.userAgent.slice(0,160), report: (isParse ? buildParseReport(issue) : buildIssueReport(issue)).slice(0,9000),
      parsed: d ? d.parsed : null, markers: d ? d.boundaries : null, skipped: d ? d.rejected.length : null, missing: d ? d.missingNums.length : null
    }).catch(e=>console.warn('Problem report not sent', e));
  }catch(e){ /* reporting must never break the app */ }
}
/* Errors nobody planned for, anywhere in the app. Browser-extension and cross-origin noise is ignored. */
function errBrief(e){ try{ const m=String((e && ((e.name?e.name+': ':'')+(e.message||'')))||e||'unknown').slice(0,320); const st=String((e&&e.stack)||'').split('\n').slice(1,3).map(x=>x.replace(/https?:\/\/[^\s)]*\//g,'').trim()).join(' | ').slice(0,200); return st ? m+' @ '+st : m; }catch(x){ return 'unknown'; } }
window.addEventListener('error', ev=>{
  const m=String(ev && ev.message || ''); if(!m || /^Script error|ResizeObserver/i.test(m) || /extension:\/\//.test(String(ev.filename||''))) return;
  logIssue('crash-js', m.slice(0,160)+' @ '+String(ev.filename||'').split('/').pop().slice(0,40)+':'+ev.lineno, m.slice(0,80)+ev.lineno);
});
window.addEventListener('unhandledrejection', ev=>{
  const b=errBrief(ev && ev.reason); if(/extension:\/\//.test(b)) return;
  logIssue('crash-promise', b, b.slice(0,80));
});
/* ===== A question marked with the "⚠ Issue" button during a test is sent to the admin automatically =====
   The report holds that question (text, options, answer key, subject/topic/tag) plus automatic checks that point at the likely fault
   (missing option, mixed Hindi text, cut-off wording, split words ...), and where in the test it was marked. It is the one report that
   contains question text -- the student chose to flag exactly this question. Reports wait in local storage until they are really sent
   (no internet, or sign-in not finished yet), at most 20 waiting and 40 sent per device per day. */
function questionChecks(q){
  const c=[], opts=q.options||[], t=String(q.text||'').trim(), all=[t].concat(opts.map(o=>String(o.text||''))).join(' '), n=opts.length;
  if(n!==4) c.push(n+' option(s) (usually 4)');
  if(!q.correctKey) c.push('no answer key'); else if(!opts.some(o=>o.key===q.correctKey)) c.push('answer key "'+q.correctKey+'" matches no option');
  if(/[\u0900-\u097F]/.test(all)) c.push('Hindi (Devanagari) text mixed in');
  if(t.length<25) c.push('very short question text ('+t.length+' characters)');
  if(n && !/[?:.)!\u0964"'\u2019\u201D]$/.test(t)) c.push('question text does not end with punctuation (may be cut off)');
  opts.forEach(o=>{ const x=String(o.text||'').trim(); if(!x) c.push('option '+o.key+' is empty'); else if(x.length>160) c.push('option '+o.key+' is very long ('+x.length+' characters, may contain other text)'); });
  if(/\b(?:Ans(?:wer)?\s*[:.]|Q\.?\s*\d+\s*[.)]|Explanation\s*:)/.test(all)) c.push('answer or next-question text inside the question or options');
  if(/\b(?:fi|fl|ff|ffi) [a-z]{2,}/.test(all)) c.push('possible split word (like "fi rst")');
  const lo=opts.map(o=>String(o.text||'').trim().toLowerCase()); if(new Set(lo).size<lo.length) c.push('two options are identical');
  return c;
}
function buildQuestionIssueReport(q){
  const L=[], opts=q.options||[], ck=questionChecks(q);
  L.push('TEST MAKER QUESTION ISSUE');
  L.push('Marked with the Issue button' + (session && !session.done ? ' during a test (question '+((session.currentIdx|0)+1)+' of '+session.questions.length+', mode '+session.testMode+')' : ''));
  L.push('Subject: '+(q.subject||'General')+' | Topic: '+(q.topic||'General')+' | Source tag: '+(q.sourceTag||'none')+' | Number in paper: '+(q.num||'?')+' | id: '+q.id);
  L.push('Answer key: '+(q.correctKey||'none')+' | options: '+opts.length+' | times attempted: '+(q.attemptCount||0));
  if(q.issueReasons && q.issueReasons.length) L.push('Problem picked by the student: '+q.issueReasons.join('; '));
  L.push('Automatic checks: '+(ck.length ? ck.join('; ') : 'nothing obviously wrong'));
  L.push('', 'QUESTION:', String(q.text||'').slice(0,1500));
  opts.forEach(o=>L.push('('+o.key+') '+String(o.text||'').slice(0,400)+(o.key===q.correctKey?'   <- marked correct':'')));
  if(q.explanation) L.push('', 'Explanation: '+String(q.explanation).slice(0,400));
  L.push('', 'Build: '+APP_BUILD+' | '+new Date().toISOString());
  L.push('Device: '+navigator.userAgent.slice(0,160)+' | screen '+screen.width+'x'+screen.height);
  return L.join('\n').slice(0,9000);
}
const _qSending = new Set();
function sendQuestionIssue(q){
  try{
    let queue=[]; try{ queue=JSON.parse(localStorage.getItem('tm_qissue_queue')||'[]'); }catch(e){}
    if(!queue.some(x=>x.id===q.id)){ queue.push({id:q.id, at:Date.now(), report:buildQuestionIssueReport(q)}); queue=queue.slice(-20); try{ localStorage.setItem('tm_qissue_queue', JSON.stringify(queue)); }catch(e){} }
    flushQuestionIssues();
  }catch(e){ /* reporting must never break the test */ }
}
function flushQuestionIssues(){
  try{
    if(typeof firebase==='undefined' || !fbUid) return;
    let queue=[]; try{ queue=JSON.parse(localStorage.getItem('tm_qissue_queue')||'[]'); }catch(e){}
    queue.forEach(item=>{
      if(_qSending.has(item.id)) return;
      const day=new Date().toISOString().slice(0,10); let rec={}; try{ rec=JSON.parse(localStorage.getItem('tm_issue_quota')||'{}'); }catch(e){}
      if(rec.day!==day || typeof rec.n!=='number' || !rec.a) rec={day, n:0, a:{}};
      if((rec.a.question||0)>=40) return;
      _qSending.add(item.id);
      firebase.firestore().collection('bugReports').add({
        uid: fbUid, kind:'question-issue', build: APP_BUILD, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        ua: navigator.userAgent.slice(0,160), report: item.report, parsed:null, markers:null, skipped:null, missing:null
      }).then(()=>{
        _qSending.delete(item.id);
        let cur=[]; try{ cur=JSON.parse(localStorage.getItem('tm_qissue_queue')||'[]'); }catch(e){}
        try{ localStorage.setItem('tm_qissue_queue', JSON.stringify(cur.filter(x=>x.id!==item.id))); }catch(e){}
        let r2={}; try{ r2=JSON.parse(localStorage.getItem('tm_issue_quota')||'{}'); }catch(e){}
        if(r2.day!==day || !r2.a) r2={day, n:(r2.n||0), a:{}}; r2.a.question=(r2.a.question||0)+1;
        try{ localStorage.setItem('tm_issue_quota', JSON.stringify(r2)); }catch(e){}
      }).catch(()=>{ _qSending.delete(item.id); });   // stays queued; tried again later
    });
  }catch(e){}
}
window.addEventListener('online', ()=>{ try{ flushQuestionIssues(); }catch(e){}
  try{ SP_KEYS.forEach(k=>{ spSync(k).catch(()=>{}); }); }catch(e){}
  try{ _pRetry=0; if(_dirtyP.size||_delP.size) schedP(); if(_dirtyB.size){ clearTimeout(_bTimer); _bTimer=setTimeout(flushBatches,900); } }catch(e){}   // anything that could not be saved while offline is saved now
});
setTimeout(()=>{ try{ flushQuestionIssues(); }catch(e){} }, 6000);

/* ---------- Auto-detect chapters from the book's contents page ---------- */
let autoPdf=null, autoChapters=[];
const AC_RANGE='([A-Za-z]{0,2})\\s?[\u2013-]?\\s?(\\d{1,4})\\s?[\u2013-]\\s?([A-Za-z]{0,2})\\s?[\u2013-]?\\s?(\\d{1,4})';
const AC_ENTRY=new RegExp('(?:^|\\s)(\\d{1,2})\\.\\s+(.+?)\\s+'+AC_RANGE+'(?=\\s|$)','g');
const AC_ORPHAN=new RegExp('^\\s*'+AC_RANGE+'\\s*$');
function acEsc(s){return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');}
function acParseRows(rows){   // rows: text lines of possible contents pages -> {heads, entries}
  const heads=[], entries=[]; let pending=null;
  rows.forEach(r=>{
    let m, rest=r; AC_ENTRY.lastIndex=0;
    const hm=r.match(/^\s*(I{1,3}|IV|VI{0,3}|IX|X)\.\s+([A-Za-z][^\d]*?)\s*(?=\d{1,2}\.\s|$)/);
    if(hm && !AC_ENTRY.test(hm[0])) heads.push(hm[2].trim());
    AC_ENTRY.lastIndex=0;
    while((m=AC_ENTRY.exec(r))){ entries.push({n:+m[1], title:m[2].trim(), s:+m[4], e:+m[6]}); rest=rest.replace(m[0],' '); }
    const om=rest.match(AC_ORPHAN);
    if(om && pending){ entries.push({n:pending.n, title:pending.title, s:+om[2], e:+om[4]}); pending=null; }
    else { const pm=rest.match(/(\d{1,2})\.\s+([A-Za-z][^\d]*)$/); if(pm && !hm) pending={n:+pm[1], title:pm[2].trim()}; }
  });
  return {heads, entries};
}
function acBuild(parsed){
  const list=parsed.entries.slice().sort((a,b)=>a.s-b.s||a.n-b.n);
  let sec=0, prev=0; const out=[];
  list.forEach((c,i)=>{
    if(i>0 && c.n<=prev) sec++;
    prev=c.n;
    out.push({sec, subject:parsed.heads[sec]||('Section '+(sec+1)), topic:c.title, s:c.s, e:c.e, on:true});
  });
  return out;
}
async function acPageRows(page){
  const tc=await page.getTextContent(), its=tc.items.filter(i=>i.str.trim()).map(i=>({x:i.transform[4],y:i.transform[5],t:i.str}));
  its.sort((a,b)=>b.y-a.y||a.x-b.x);
  const rows=[]; let cur=null;
  its.forEach(i=>{ if(cur && Math.abs(cur.y-i.y)<=3) cur.a.push(i); else { cur={y:i.y,a:[i]}; rows.push(cur); } });
  return rows.map(r=>r.a.sort((a,b)=>a.x-b.x).map(i=>i.t).join(' ').replace(/\s+/g,' '));
}
async function acPageOffset(pdf, skip){   // printed page label (e.g. "B\u2013300") vs real PDF page number
  const N=pdf.numPages, votes={};
  for(let k=1;k<=10;k++){
    const p=Math.round(skip+(N-skip)*k/11); if(p<1||p>N) continue;
    const tc=await (await pdf.getPage(p)).getTextContent();
    const low=tc.items.filter(i=>i.transform[5]<60).sort((a,b)=>a.transform[4]-b.transform[4]).map(i=>i.str).join(' ');
    const m=low.match(/(?:^|\s)[A-Za-z]{1,2}\s?[\u2013-]\s?(\d{1,4})(?=\s|$)/)||low.match(/(?:^|\s)(\d{1,4})(?=\s|$)/);
    if(m){ const o=p-parseInt(m[1],10); votes[o]=(votes[o]||0)+1; }
  }
  let best=0, bc=1; Object.keys(votes).forEach(o=>{ if(votes[o]>bc){ bc=votes[o]; best=+o; } });
  return best;
}
/* Looks for a contents page in the first 30 pages. Returns true (and shows the topic list) when one is found. */
async function acFromPdf(pdf, st){
  autoPdf=pdf; st.textContent='Looking for the contents page\u2026';
  const rows=[]; let hits=0, lastHit=0;
  for(let p=1;p<=Math.min(30,pdf.numPages);p++){
    const r=await acPageRows(await pdf.getPage(p)), n=acParseRows(r).entries.length;
    if(n>=3){ rows.push(...r); hits++; lastHit=p; } else if(hits) break;
  }
  const parsed=acParseRows(rows);
  if(parsed.entries.length<2) return false;
  const off=await acPageOffset(pdf,lastHit), N=pdf.numPages;
  autoChapters=acBuild(parsed).map(c=>{ const f=Math.min(N,Math.max(1,c.s+off)); return {...c, from:f, to:Math.min(N,Math.max(f,(c.e||c.s)+off))}; });
  st.textContent=autoChapters.length+' topics found.';
  document.getElementById('chapterCard').style.display='block'; renderChapterReview();
  document.getElementById('chapterCard').scrollIntoView({behavior:'smooth',block:'start'});
  return true;
}
function renderChapterReview(){
  const el=document.getElementById('chapterList'); el.innerHTML=''; let last=-1;
  autoChapters.forEach((c,i)=>{
    if(c.sec!==last){ last=c.sec; const h=document.createElement('div'); h.className='row'; h.style.cssText='margin:12px 0 4px;align-items:center;flex-wrap:nowrap;';
      h.innerHTML=`<input type="checkbox" ${autoChapters.filter(x=>x.sec===c.sec).every(x=>x.on)?'checked':''} onchange="acToggleSec(${c.sec},this.checked)"><input type="text" class="tag-input" style="flex:1;min-width:0;font-weight:700;" value="${acEsc(c.subject)}" oninput="acRenameSec(${c.sec},this.value)">`; el.appendChild(h); }
    const d=document.createElement('div'); d.className='row'; d.style.cssText='margin:3px 0;align-items:center;flex-wrap:nowrap;';
    d.innerHTML=`<input type="checkbox" ${c.on?'checked':''} onchange="autoChapters[${i}].on=this.checked"><input type="text" class="tag-input" style="flex:1;min-width:0;" value="${acEsc(c.topic)}" oninput="autoChapters[${i}].topic=this.value"><input type="number" class="num-input" style="width:56px;" value="${c.from}" onchange="autoChapters[${i}].from=+this.value"><input type="number" class="num-input" style="width:56px;" value="${c.to}" onchange="autoChapters[${i}].to=+this.value">`; el.appendChild(d);
  });
}
function acToggleSec(sec,on){ autoChapters.forEach(c=>{ if(c.sec===sec) c.on=on; }); renderChapterReview(); }
function acRenameSec(sec,v){ autoChapters.forEach(c=>{ if(c.sec===sec) c.subject=v; }); }
function acCancel(){ document.getElementById('chapterCard').style.display='none'; autoChapters=[]; autoPdf=null; document.getElementById('pdfStatus').textContent=''; }
async function parseSelectedChapters(){
  profReset(parseSelectedChapters);
  const sel=autoChapters.filter(c=>c.on);
  if(!sel.length){ showToast('Tick at least one topic.','error'); return; }
  if(sel.some(c=>!c.subject.trim()||!c.topic.trim())){ showToast('Subject & Topic names cannot be empty.','error'); return; }
  const st=document.getElementById('pdfStatus'), all=[]; checkReset();
  for(let i=0;i<sel.length;i++){
    const c=sel[i], from=Math.max(1,c.from||1), to=Math.min(autoPdf.numPages,Math.max(from,c.to||from));
    const text=await pdfPagesToText(autoPdf,from,to,m=>{ st.textContent='Topic '+(i+1)+'/'+sel.length+': '+m; });
    let found=[]; try{ found=parseSmart(text,''); checkAdd(c.topic, found, lastParseDiag, text); }catch(e){ console.warn('Parse failed for',c.topic,e); }
    found.forEach(q=>all.push({...q, tempId:uid(), subject:c.subject.trim(), sj:true, topic:c.topic.trim(), bk:bookKey(pickedPdfName), bp:from}));
    await new Promise(r=>setTimeout(r,0));
  }
  st.textContent='';
  if(!all.length){ document.getElementById('parseMsg').textContent='No questions detected in the selected pages.'; return; }
  parsedBatch=all; document.getElementById('chapterCard').style.display='none'; renderCheck();
  document.getElementById('parseMsg').textContent=all.length+' question(s) found in '+sel.length+' topic(s)';
  document.getElementById('previewCard').style.display='block'; renderPreview();
}

/* ---------- Multi-topic import: one page range -> several topics, split at the headings found in the PDF ---------- */
let multiSegs=[];
/* ---------- PDF flow: 1) Choose your PDF  2) Pages  3) Create questions ----------
   - PDF up to 150 pages: the page boxes may stay empty (whole PDF is read).
   - PDF over 150 pages: a page range is required, 100 pages at most per go (1-100, then 101-200, ...).
   - A typed range can never be more than 100 pages. */
const PDF_WHOLE_MAX=150, PDF_RANGE_MAX=100;
let addMode='pdf';
function setAddMode(m){
  addMode=m; const pdfy=(m==='pdf'||m==='series');
  document.querySelectorAll('#addTabs button').forEach(b=>b.classList.toggle('on',b.dataset.m===m));
  [['addPdfTop',pdfy],['addPdfBottom',pdfy],['addSol',m==='series'],['addPaste',m==='paste'],['addAi',m==='ai']].forEach(([id,on])=>{ $id(id).style.display=on?'':'none'; });
  $id('addSeriesNote').style.display=m==='series'?'block':'none';
  $id('pdfPagesBox').style.display=m==='series'?'none':'';
  $id('pdfPickBtn').textContent = m==='series' ? 'Choose question paper PDF' : 'Choose your PDF';
}
let pickedPdf=null, pickedPdfName='', pickedPdfTitle='', lastRangeEnd=0, pdfAuto=false, pdfResume=null;   // pdfAuto: the page boxes were filled by the app (not typed); pdfResume: where the next automatic window must start
const $id=id=>document.getElementById(id);
function bigPdfExample(from){ from=from||1; return from+'-'+(from+PDF_RANGE_MAX-1); }
async function handlePdfPick(ev){
  const file=ev.target.files[0]; if(!file) return;
  const st=$id('pdfStatus'); st.textContent='Opening PDF\u2026';
  $id('parseBtn').disabled=true;
  try{
    const lib=await ensurePdfJs();
    const pdf=await lib.getDocument({data:await file.arrayBuffer(), verbosity:0}).promise;
    pickedPdf=pdf; pickedPdfName=file.name; lastRangeEnd=0; pickedPdfTitle=''; pdfAuto=false; pdfResume=null;
    try{ const m=await pdf.getMetadata(); const t=String((m&&m.info&&m.info.Title)||'').trim(); if(t.length>=4 && !/^(microsoft word|untitled|document\d*)/i.test(t) && !/\.(docx?|pdf|indd|pages)$/i.test(t)) pickedPdfTitle=t.slice(0,80); }catch(e){}
    $id('pdfFileName').textContent=file.name+' \u00b7 '+pdf.numPages+' pages'; $id('pdfClearBtn').style.display='inline-block';
    $id('pdfFrom').value=''; $id('pdfTo').value=''; st.textContent='';
    syncPdfUi();
  }catch(e){
    console.warn('PDF read failed',e); pickedPdf=null; st.textContent=pdfErrText(e); syncPdfUi();
    logIssue('pdf-error',(e && (e.name+': '+e.message))+' | file '+Math.round(file.size/1024)+' KB', e && (e.name+e.message));
  }
  ev.target.value='';
}
function clearPdf(){
  pickedPdf=null; pickedPdfName=''; pickedPdfTitle=''; lastRangeEnd=0; pdfAuto=false; pdfResume=null; $id('pdfFileName').textContent=''; $id('pdfClearBtn').style.display='none';
  $id('pdfFrom').value=''; $id('pdfTo').value=''; $id('pdfStatus').textContent=''; syncPdfUi();
}
/* Updates the hint under the page boxes, the big-PDF note and the Parse button. */
function syncPdfUi(){
  const hint=$id('pdfRangeHint'), note=$id('bigPdfNote'), btn=$id('parseBtn'), ph=$id('parseHint');
  if(!pickedPdf){
    hint.textContent='';
    note.style.display='none'; btn.disabled=true; if(ph) ph.textContent=''; return;
  }
  const N=pickedPdf.numPages; btn.disabled=false; if(ph) ph.textContent='';
  if(N>PDF_WHOLE_MAX){
    hint.textContent=N+' pages, up to '+PDF_RANGE_MAX+' at a time';
    note.style.display='none';
    if(!$id('pdfFrom').value && !$id('pdfTo').value){ $id('pdfFrom').value=1; $id('pdfTo').value=PDF_RANGE_MAX; pdfAuto=true; pdfResume=null; }
  } else {
    hint.textContent=N+' pages';
    note.style.display='none';
  }
}
/* Works out the page range to read. Returns {startP,endP} or null (with a friendly message shown). */
function pdfResolveRange(){
  const st=$id('pdfStatus'), N=pickedPdf.numPages;
  const fv=parseInt($id('pdfFrom').value,10), tv=parseInt($id('pdfTo').value,10), hasRange=!!(fv||tv);
  const bad=m=>{ st.textContent=m; showToast(m,'error'); return null; };
  if(addMode==='series'){ if(N>PDF_WHOLE_MAX) return bad('This PDF is too big for a test paper. Use the PDF tab and pick pages.'); return {startP:1,endP:N}; }
  if(!hasRange){
    if(N>PDF_WHOLE_MAX) return bad('Your PDF is big. Please pick '+PDF_RANGE_MAX+' pages or less, like '+bigPdfExample(1)+'.');
    return {startP:1,endP:N};
  }
  const from=fv||1;
  if(from<1 || from>N) return bad('Your PDF has only '+N+' pages.');
  let to=tv||(N>PDF_WHOLE_MAX ? from+PDF_RANGE_MAX-1 : N);
  if(to<from) return bad('The last page must come after the first page.');
  if(to-from+1>PDF_RANGE_MAX) return bad('That is too many pages. Please pick '+PDF_RANGE_MAX+' pages or less, like '+bigPdfExample(from)+'.');
  return {startP:from,endP:Math.min(to,N)};
}
async function doParsePdf(){
  if(!pickedPdf){ showToast('Choose a PDF first.','error'); return; }
  const rg=pdfResolveRange(); if(!rg) return;
  profReset(doParsePdf);
  const {startP,endP}=rg, pdf=pickedPdf, st=$id('pdfStatus'), btn=$id('parseBtn');
  btn.disabled=true; st.textContent='Reading pages '+startP+'-'+endP+'\u2026';
  try{
    const noText=()=>{ st.textContent='No selectable text found \u2014 this looks like a scanned PDF. Try the \u2728 AI help tab.'; logIssue('pdf-no-text','pages '+startP+'-'+endP+' of '+pdf.numPages,'nt'+pdf.numPages+'-'+pickedPdfName.length); };
    const resume=(pdfAuto && pdfResume && pdfResume.page===startP) ? pdfResume : null;   // this window carries on where the last automatic one stopped
    if(!resume) pdfResume=null;
    const r=await pdfPagesToSegments(pdf,startP,endP,m=>{ st.textContent=m; }, resume?{skipTo:resume.h0}:null);
    if(!r.segs.some(x=>x.text.trim())){ noText(); return; }
    let cut=null; if(pdfAuto && addMode!=='series' && endP<pdf.numPages && !$id('solutionsArea').value.trim()) cut=pdfCutLast(r,startP);   // only for automatic pages: typed pages are read exactly as typed
    if(cut) pdfResume={page:cut.at, h0:cut.h0};
    lastRangeEnd=cut?cut.at-1:endP;
    const endShown=lastRangeEnd, cutNote=cut?' The topic \u201c'+cut.title+'\u201d starts on page '+cut.at+', so it is left for the next go.':'';
    const whole=r.segs.map(x=>(x.title?x.title+'\n':'')+x.text).join('\n\n');
    multiSegs=[]; checkReset();
    const hasSol=!!$id('solutionsArea').value.trim();
    if(r.headCount && !hasSol){
      for(let i=0;i<r.segs.length;i++){
        const sg=r.segs[i]; let found=[];
        st.textContent='Finding questions '+(i+1)+'/'+r.segs.length+'\u2026';
        try{ found=parseSmart(sg.text,''); checkAdd(sg.title||('Part '+(i+1)), found, lastParseDiag, sg.text); }catch(e){ console.warn('Parse failed for',sg.title,e); }
        if(found.length) multiSegs.push({title:sg.title||'', subject:sg.subject||'', found, on:true, pg:startP+(sg.pgi||0)});   // pieces with no questions (pure notes) are left out
        await new Promise(res=>setTimeout(res,0));
      }
    }
    if(multiSegs.length>=2){
      const total=multiSegs.reduce((n,x)=>n+x.found.length,0);
      st.textContent=total+' question(s) found in '+multiSegs.length+' topics.'+cutNote;
      { const ss=[...new Set(multiSegs.map(x=>x.subject).filter(Boolean))], named=multiSegs.every(x=>x.subject);   // the book names the subject: show it, so it is visible and can be changed
        $id('msSubject').value = (ss.length===1 && named) ? ss[0] : ''; $id('msSubject').placeholder = named ? 'Subject (blank = use the book\u2019s headings)' : 'Subject (required)'; }
      renderMultiSegs(); renderCheck(); $id('msCard').style.display='block';
      $id('msCard').scrollIntoView({behavior:'smooth',block:'start'});
    } else {   // one topic (or no headings): parse straight to the review list
      let subject='', topic='';
      if(multiSegs.length===1){ subject=multiSegs[0].subject||''; topic=multiSegs[0].title||''; }
      if(addMode==='series'){ subject=subject||'Test series'; topic=topic||pickedPdfName.replace(/\.pdf$/i,''); }
      lastParseDiag=null; let found=[];
      try{ checkReset(); found=parseSmart(whole, $id('solutionsArea').value); checkAdd('Pages '+startP+'\u2013'+endShown, found, lastParseDiag, whole); renderCheck(); }
      catch(e){ console.warn('Parse crashed',e); logIssue('parse-crash', e && e.message, e && e.message); st.textContent='Something went wrong while parsing \u2014 the admin has been notified.'; return; }
      if(!found.length){ st.textContent=/[\u0900-\u097F]/.test(whole) ? 'No English questions detected \u2014 Hindi text is ignored for now.' : 'No questions found in pages '+startP+'-'+endShown+'. Check the page range.'; return; }
      st.textContent=found.length+' question(s) found in pages '+startP+'-'+endShown+'. Check them below, then Save.'+cutNote;
      parsedBatch=found.map(q=>({...q, tempId:uid(), subject:subject||'General', sj:!!subject, topic:topic||'General', bk:(addMode==='series'?'':bookKey(pickedPdfName)), bp:(multiSegs.length===1&&multiSegs[0].pg)||startP}));   // sj: the subject was really named (by the book's heading), not the 'General' placeholder
      $id('previewCard').style.display='block'; renderPreview();
      $id('previewCard').scrollIntoView({behavior:'smooth',block:'start'});
    }
  }catch(e){
    console.warn('PDF read failed',e); st.textContent=pdfErrText(e); logIssue('pdf-error',(e && (e.name+': '+e.message))+' | pages '+startP+'-'+endP, e && (e.name+e.message));
  }finally{ btn.disabled=false; }
}
/* After saving, big PDFs get the next range filled in, ready to Parse. */
function suggestNextRange(){
  if(!pickedPdf || !lastRangeEnd) return;
  const N=pickedPdf.numPages;
  if(lastRangeEnd>=N){ $id('pdfStatus').textContent='\u2705 All '+N+' pages are done!'; $id('pdfFrom').value=''; $id('pdfTo').value=''; lastRangeEnd=0; pdfAuto=false; pdfResume=null; return; }
  const f=lastRangeEnd+1, t=Math.min(N,lastRangeEnd+PDF_RANGE_MAX);
  $id('pdfFrom').value=f; $id('pdfTo').value=t;
  if(!pdfAuto) pdfResume=null; pdfAuto=true;
  $id('pdfStatus').textContent='Saved! Next pages '+f+'-'+t+' are ready'+((pdfResume && pdfResume.page===f)?' (they start where the last topic was cut off)':'')+'. Tap Create questions.';
}
function renderMultiSegs(){
  const el=document.getElementById('msList'); el.innerHTML='';
  multiSegs.forEach((c,i)=>{
    const d=document.createElement('div'); d.className='filter-topic'; d.style.paddingLeft='0';
    d.innerHTML=`<input type="checkbox" ${c.on?'checked':''} ${c.found.length?'':'disabled'} onchange="multiSegs[${i}].on=this.checked;syncMsBtn()">`
      +`<input type="text" class="tag-input" style="flex:1;min-width:0;" placeholder="Topic name" list="${topicDL()}" value="${acEsc(c.title)}" oninput="multiSegs[${i}].title=this.value">`
      +`<span class="muted" style="font-size:12px;white-space:nowrap;">${c.found.length} Q</span>`
      +(i>0?`<button class="secondary" style="padding:4px 9px;" title="Merge into the topic above" onclick="msMerge(${i})">\u2191</button>`:'');
    el.appendChild(d);
  });
  syncMsBtn();
}
/* The Add button stays off while no subject is named: typed in the box, or given by the book's own subject heading for every ticked topic. */
function syncMsBtn(){
  const b=document.getElementById('msAddBtn'), m=document.getElementById('msSubject'); if(!b||!m) return;
  b.disabled = !m.value.trim() && multiSegs.some(c=>c.on && c.found.length && !c.subject);
}
function msMerge(i){   // fold topic i into the one above it (for chapters that are not worth splitting)
  const a=multiSegs[i-1], b=multiSegs[i]; if(!a||!b) return;
  a.found=a.found.concat(b.found); a.on=a.on||b.on; if(!a.title.trim()) a.title=b.title; if(!a.subject) a.subject=b.subject;
  multiSegs.splice(i,1); renderMultiSegs();
}
function msCancel(){ multiSegs=[]; checkHide(); document.getElementById('msCard').style.display='none'; document.getElementById('pdfStatus').textContent=''; }
function msAdd(){
  const sel=multiSegs.filter(c=>c.on && c.found.length);
  if(!sel.length){ showToast('Tick at least one topic.','error'); return; }
  const subjAll=document.getElementById('msSubject').value.trim();
  if(sel.some(c=>!(subjAll||c.subject))){ showToast('Type the subject name first.','error'); flagFieldError(document.getElementById('msSubject')); return; }   // a subject is required: typed here, or named by the book's own subject heading
  if(sel.some(c=>!c.title.trim())){ showToast('Give every ticked topic a name.','error'); return; }
  const all=[]; sel.forEach(c=>c.found.forEach(q=>all.push({...q, tempId:uid(), subject:subjAll||c.subject, sj:true, topic:c.title.trim(), bk:bookKey(pickedPdfName), bp:c.pg||0})));
  parsedBatch=all; document.getElementById('msCard').style.display='none'; multiSegs=[];
  document.getElementById('pdfStatus').textContent=all.length+' question(s) in '+sel.length+' topic(s). Check them below, then Save.';
  document.getElementById('parseMsg').textContent='';
  document.getElementById('previewCard').style.display='block'; renderPreview();
  document.getElementById('previewCard').scrollIntoView({behavior:'smooth',block:'start'});
}

function doParse(){
  profReset(doParse);
  const text = document.getElementById('pasteArea').value;
  const subject = 'General', topic = 'General';
  lastParseDiag = null;
  let found;
  try{ checkReset(); found = parseSmart(text, document.getElementById('solutionsArea') ? document.getElementById('solutionsArea').value : ''); checkAdd('Pasted text', found, lastParseDiag, text); renderCheck(); }
  catch(e){ console.warn('Parse crashed', e); logIssue('parse-crash', e && e.message, e && e.message); document.getElementById('parseMsg').textContent = 'Something went wrong while parsing \u2014 the admin has been notified.'; return; }
  { const d = lastParseDiag;
    if(d && (!found.length || d.rejected.length || d.missingNums.length || (found.length && d.noAnswer.length > found.length*0.5)))
      logIssue(found.length ? 'parse-incomplete' : 'parse-empty', '', JSON.stringify([d.parsed, d.boundaries, d.missingNums.slice(0,10), d.rejected.map(r=>r.num).slice(0,10)])); }
  document.getElementById('parseMsg').textContent = found.length ? (found.length+' question(s) found') : (/[\u0900-\u097F]/.test(text) ? 'No English questions detected — Hindi text is ignored for now.' : 'No questions detected — check the format.');
  if(!found.length) return;
  parsedBatch = found.map(q=>({...q, tempId: uid(), subject, topic}));
  document.getElementById('previewCard').style.display = 'block';
  renderPreview();
  document.getElementById('previewCard').scrollIntoView({behavior:'smooth',block:'start'});
}
/* A question can only be saved under a real subject name: typed by the student, or named by the book's own subject heading ('General' is only the placeholder). */
const subjOk=q=>!!(q && String(q.subject||'').trim() && (q.subject!=='General' || q.sj));
function syncSaveBtn(){ const b=document.getElementById('saveBatchBtn'); if(b) b.disabled = parsedBatch.some(q=>!subjOk(q)); }
/* ===== Topics & subtopics a test covers (build index-50) =====
   Typed on the "Check your questions" card before saving; kept on every saved question as q.tt (a short list of names). History > All my tests searches them,
   together with the subjects and topics each test used, and each test can be attempted again from there. */
var coversList=[], coversSeen=new Set();
function coversSuggest(){
  const out=new Set(), D=window.PYQ_DATA;
  if(D && D.themes) D.themes.forEach(t=>{ out.add(t[0]); out.add(t[0]+' \u203A '+t[1]); });
  const m=settings.myTopics||{}; Object.keys(m).forEach(s=>{ out.add(s); (m[s]||[]).forEach(t=>out.add(s+' \u203A '+t)); });
  const seenS=new Set(); bank.forEach(q=>{ if(q.subject && !seenS.has(q.subject)){ seenS.add(q.subject); out.add(q.subject); } if(Array.isArray(q.tt)) q.tt.forEach(x=>out.add(x)); });
  return [...out].sort((a,b)=>a.localeCompare(b));
}
function coversAdd(v){
  v=String(v||'').replace(/\s+/g,' ').trim(); if(!v || v.length>90 || coversList.length>=20) return;
  if(coversList.some(x=>x.toLowerCase()===v.toLowerCase())) return;
  coversList.push(v); renderCovers();
}
function coversDel(i){ coversList.splice(i,1); renderCovers(); }
function renderCovers(){
  const el=document.getElementById('coversChips'); if(!el) return;
  el.innerHTML=coversList.map((t,i)=>'<span class="cvchip">'+escH(t)+'<button type="button" aria-label="Remove" onclick="coversDel('+i+')">\u2715</button></span>').join('');
}
function coversSync(){   // a new batch starts with an empty list; the same batch (after a removal or a partial save) keeps it
  const ids=parsedBatch.map(q=>q.tempId); if(!ids.length) return;
  if(!ids.some(i=>coversSeen.has(i))){ coversList=[]; coversSeen=new Set(ids); }
  renderCovers();
}
function coversInit(){
  attachSuggest('coversIn',coversSuggest,null);
  const ci=document.getElementById('coversIn'); if(!ci || ci.dataset.cv) return; ci.dataset.cv='1';
  const take=()=>{ coversAdd(ci.value); ci.value=''; };
  ci.addEventListener('change',take);
  ci.addEventListener('keydown',e=>{ if(e.key==='Enter' || e.key===','){ e.preventDefault(); take(); } });
}
/* History: which questions a finished test had, the topics it covered, and a search over them */
function histIds(h){
  if(Array.isArray(h.qi) && h.qi.length) return h.qi;
  if(Array.isArray(h.qr) && h.qr.length) return h.qr.map(r=>r && r.i).filter(Boolean);
  return [];
}
function histTags(h,byId){   // names this test covers: saved with the test, plus what its questions carry now
  const out=new Set(Array.isArray(h.tp)?h.tp:[]);
  histIds(h).forEach(id=>{ const q=byId.get(id); if(q && Array.isArray(q.tt)) q.tt.forEach(x=>out.add(x)); });
  return [...out];
}
function histHay(h,byId,tags){
  const out=[]; Object.keys(h.topicBreakdown||{}).forEach(k=>out.push(k.split('|||').join(' \u203A ')));
  tags.forEach(x=>out.push(x));
  const seen=new Set(); histIds(h).concat(Array.isArray(h.wi)?h.wi:[]).forEach(id=>{ const q=byId.get(id); if(q) tagParts(q.sourceTag).forEach(x=>seen.add(x)); });
  seen.forEach(x=>out.push(x));
  return out.join(' \n ').toLowerCase();
}
function histRetake(date){
  const h=(history||[]).find(x=>x && String(x.date)===date); if(!h) return;
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  const byId=new Map(liveBank().map(q=>[q.id,q])), L=histIds(h).map(id=>byId.get(id)).filter(Boolean);
  if(!L.length){ showToast('Those questions are no longer in your bank.','info'); return; }
  testMode = h.tm==='exam' ? 'exam' : 'practice'; try{ setTestMode(testMode); }catch(e){}
  switchTab('test'); beginSession(L,'retest');   // the same questions in the same order
}
function atSearchInput(){ const l=$h('allTestsList'); if(l && l.style.display==='none' && ($h('atSearch').value||'').trim()) atToggleAll(); else renderAllTests(); }
function renderBatchTags(){
  const row=document.getElementById('batchTagRow'), hint=document.getElementById('batchTagHint'); if(!row) return;
  const subs=new Set(parsedBatch.map(q=>q.subject)), tops=new Set(parsedBatch.map(q=>q.topic));
  const one = parsedBatch.length && tops.size===1;   // several topics (from the merge screen) keep their own names
  row.style.display = hint.style.display = one ? '' : 'none';
  if(one){ const sv=document.getElementById('batchSubj'), tv=document.getElementById('batchTopic');
    if(document.activeElement!==sv) sv.value = (subs.size===1 && parsedBatch.every(subjOk)) ? [...subs][0] : '';
    if(document.activeElement!==tv) tv.value = [...tops][0]; }
}
function onBatchTag(){   // optional Subject / Topic typed above the review list: applies to every question in this batch
  const sRaw=document.getElementById('batchSubj').value.trim(), s=sRaw||'General', t=document.getElementById('batchTopic').value.trim()||'General';
  parsedBatch.forEach(q=>{ q.subject=s; q.topic=t; q.sj=!!sRaw; });
  document.querySelectorAll('#previewList .pq-tag').forEach(el=>{ el.textContent=s+' › '+t; });
  syncSaveBtn();
}
function renderPreview(){
  renderBatchTags(); renderBatchTest(); try{ coversSync(); }catch(e){}
  const el = document.getElementById('previewList');
  el.innerHTML = importSummary(parsedBatch)+newTopicNote(parsedBatch);
  parsedBatch.forEach(q=>{
    const div = document.createElement('div');
    div.className = 'pq';
    const optsHtml = q.options.map(o=>
      `<button class="${o.key===q.correctKey?'sel':''}" onclick="setBatchAnswer('${q.tempId}','${o.key}')">${escH(o.key.toUpperCase())}. ${escH(o.text)}</button>`
    ).join('');
    const explHtml = q.explanation ? `<div class="muted" style="font-size:11.5px;margin-top:6px;font-style:italic;white-space:pre-line;">💡 ${escH(q.explanation)}</div>` : '';
    div.innerHTML = `<div class="muted pq-tag" data-id="${q.tempId}" style="font-size:11px;margin-bottom:2px;">${escH(q.subject)} › ${escH(q.topic)}</div>
      <div class="pq-text">${qHtml(q.text,'<strong>'+q.num+'.</strong> ')}</div>
      <div class="pq-opts">${optsHtml}</div>
      ${explHtml}
      <div class="pq-foot">
        <input type="text" class="tag-input qtag" style="flex:1 1 170px;max-width:100%;" placeholder="Test / exam name (optional)" value="${q.sourceTag?escH(q.sourceTag):''}" oninput="setBatchTag('${q.tempId}', this.value)">
        <span class="flag">${q.correctKey ? (q.correctKey==='*' ? '⚠ Ans. (*) — disputed, any option scored correct' : '') : '⚠ select the correct answer'}</span>
        <button class="del-x" onclick="removeBatchItem('${q.tempId}')">✕</button>
      </div>`;
    el.appendChild(div);
  });
  syncSaveBtn();
}
/* One "Test name" box for the whole batch (build index-75): typing there sets the tag of every question; each question's own box can still be changed after that. */
function renderBatchTest(){
  const el=document.getElementById('batchTest'); if(!el || document.activeElement===el) return;
  const tags=new Set(parsedBatch.map(q=>q.sourceTag||''));
  if(tags.size===1){ el.value=[...tags][0]; el.placeholder='e.g. Vision IAS Test 1 (6310)'; }
  else { el.value=''; el.placeholder='Different names — type one here to use it for all'; }
}
function onBatchTest(){
  const v=(document.getElementById('batchTest').value||'').trim()||null;
  parsedBatch.forEach(q=>{ q.sourceTag=v; });
  document.querySelectorAll('#previewList input.qtag').forEach(i=>{ i.value=v||''; });
}
function setBatchAnswer(tempId,key){ const q=parsedBatch.find(x=>x.tempId===tempId); if(q) q.correctKey=key; renderPreview(); }
function setBatchTag(tempId,val){ const q=parsedBatch.find(x=>x.tempId===tempId); if(q) q.sourceTag = val.trim()||null; }
function removeBatchItem(tempId){
  parsedBatch = parsedBatch.filter(x=>x.tempId!==tempId);
  renderPreview();
  if(!parsedBatch.length) document.getElementById('previewCard').style.display='none';
}
/* Build index-74: when Save skips repeated questions, say WHERE the copies already in the app are (read-only). The repeat check looks at text, options and answer only, and it also
   counts archived questions and questions under another Subject > Topic, so a re-import under new names can add nothing while the old copies sit somewhere else. */
function dupeWhere(hits){
  if(!hits || !hits.length) return;
  const live=new Map(), arch=new Set(); let same=0, hid=0;
  hits.forEach(h=>{
    if(!h.mine){ same++; return; }
    const q=h.hit; if(q.arch){ arch.add(q); return; }
    const k=(q.subject||'General')+' \u203A '+(q.topic||'General'); live.set(k,(live.get(k)||0)+1);
    try{ if(!qIsSeries(q)) hid++; }catch(e){}
  });
  const old=document.getElementById('dupWhereOv'); if(old) old.remove();
  const o=document.createElement('div'); o.id='dupWhereOv';
  o.style.cssText='position:fixed;left:0;right:0;top:0;bottom:0;z-index:9200;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;';
  const rows=[...live.entries()].sort((a,b)=>b[1]-a[1]);
  let h='<div style="'+PA_SHEET+'"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><b style="font-size:16px;">'+hits.length+' question'+(hits.length===1?'':'s')+' not added: already in your app</b><button class="secondary sm" id="dwX" aria-label="Close">\u2715</button></div>'
    +'<p class="muted" style="margin:8px 0 6px;font-size:13px;">The same question (text, options and answer) was found, so it was not saved again. Here is where the existing copies are:</p><ul style="margin:0 0 10px 18px;padding:0;font-size:13.5px;">';
  rows.slice(0,12).forEach(r=>{ h+='<li>'+escH(r[0])+' <span class="muted">\u00B7 '+r[1]+'</span></li>'; });
  if(rows.length>12) h+='<li class="muted">and '+(rows.length-12)+' more topic'+(rows.length-12===1?'':'s')+'</li>';
  if(arch.size) h+='<li><b>Archived</b> <span class="muted">\u00B7 '+arch.size+' (hidden from the Library and from tests)</span></li>';
  if(same) h+='<li>Repeated inside this same file <span class="muted">\u00B7 '+same+'</span></li>';
  h+='</ul>';
  h+='<p class="muted" style="margin:0 0 10px;font-size:12.5px;">The existing copies keep their old Subject / Topic unless you move them.</p>';
  const mv=hits.filter(x=>x.mine && x.q && x.q.sj!==false && x.q.topic && x.q.topic!=='General' && (x.q.subject!==x.hit.subject || x.q.topic!==x.hit.topic));
  if(mv.length) h+='<button class="primary" id="dwMove" style="width:100%;margin-bottom:8px;">Move '+mv.length+' to the new Subject / Topic</button>';
  if(arch.size) h+='<button class="primary" id="dwRestore" style="width:100%;margin-bottom:8px;">Restore the '+arch.size+' archived question'+(arch.size===1?'':'s')+'</button>';
  h+='<button class="secondary" id="dwOk" style="width:100%;">OK</button></div>';
  o.innerHTML=h; document.body.appendChild(o);
  const shut=()=>{ o.remove(); };
  o.onclick=e=>{ if(e.target===o) shut(); };
  o.querySelector('#dwX').onclick=shut; o.querySelector('#dwOk').onclick=shut;
  const mb=o.querySelector('#dwMove');
  if(mb) mb.onclick=async()=>{ mb.disabled=true; for(const x of mv){ x.hit.subject=x.q.subject; x.hit.topic=x.q.topic; qInvalidate(x.hit); await persistQuestion(x.hit); } shut(); try{ renderBank(); }catch(e){} showToast('Moved '+mv.length+' question'+(mv.length===1?'':'s')+'. Flags and history are kept.','success'); };
  const rb=o.querySelector('#dwRestore');
  if(rb) rb.onclick=()=>{ let n=0; arch.forEach(q=>{ if(q.arch){ try{ restoreQ(q); n++; }catch(e){} } }); shut(); try{ renderBank(); }catch(e){} showToast('Restored '+n+' question'+(n===1?'':'s')+'. They are back in the Library and in tests.','success'); };
}
function saveBatch(){
  if(parsedBatch.some(q=>!subjOk(q))){ showToast('Type the subject name first.','error'); flagFieldError(document.getElementById('batchSubj')); return; }   // nothing is saved without a subject
  const ready = parsedBatch.filter(q=>q.correctKey);
  const skipped = parsedBatch.length - ready.length;
  const allNew = ready.map(q=>({id:uid(), num:q.num, subject:q.subject, topic:q.topic, text:q.text, options:q.options, correctKey:q.correctKey, sourceTag:q.sourceTag||null, explanation:q.explanation||null, flagged:false, issue:false, attemptCount:0, ...(coversList.length?{tt:coversList.slice()}:{})}));
  const _hits=[], _inB=new Set(bank);
  const dd = dedupeIncoming(allNew, (hit,q)=>{ _hits.push({hit:hit, mine:_inB.has(hit), q:q}); }), newQs = dd.fresh;   // questions already in the bank (same text, options and answer) are not added again; _hits = where the existing copies are
  newQs.forEach(newQ=>bank.push(newQ));
  { let _tp=false; ready.forEach(q=>{ if(q.bk && q.bp && tposNote(q.subject,q.topic,q.bk,q.bp)) _tp=true; }); if(_tp) persistSettings(); }   // book position of each topic, so later sessions slot in at the right place
  if(newQs.length) persistNewQuestions(newQs);
  try{ rememberTopics(ready); }catch(e){}
  parsedBatch = parsedBatch.filter(q=>!q.correctKey);
  if(newQs.length || dd.dupes){   // saved ones (and skipped repeats) leave the paste box; questions still missing an answer stay in it (nothing left -> empty box)
    document.getElementById('pasteArea').value = parsedBatch.map(q=>q.num+'. '+q.text+'\n'+q.options.map(o=>'('+o.key+') '+o.text).join('\n')).join('\n\n');
  }
  if(!parsedBatch.length){ const _sa=document.getElementById('solutionsArea'); if(_sa) _sa.value=''; document.getElementById('pasteArea').value=''; }
  document.getElementById('parseMsg').textContent = newQs.length+' saved'+(dd.dupes?', '+dupeNote(dd):'')+(skipped?(', '+skipped+' still need an answer selected'):'.');
  if(dd.dupes) showToast(dupeNote(dd)+(newQs.length?'':' — nothing new to save'),'info');
  if(dd.dupes){ try{ dupeWhere(_hits); }catch(e){} }   // read-only: says where the existing copies are
  if(parsedBatch.length){ renderPreview(); } else { document.getElementById('previewCard').style.display='none'; checkHide(); suggestNextRange(); }
  renderBank();
  if(newQs.length) performBackup('save');
  if(newQs.length){ try{ slAsk(newQs); }catch(e){} }   // Shared library: nothing is shared by itself; the student is asked (Yes / No) once for this upload
}
function discardBatch(){
  checkHide();
  parsedBatch = [];
  document.getElementById('previewCard').style.display='none';
  document.getElementById('pasteArea').value='';
  document.getElementById('parseMsg').textContent='';
}

/* ---------- Gemini helper: a ready-made prompt students paste into Gemini (or any AI app) together with their PDF.
   The AI replies in the plain "Q1. ... (a) ... Ans: (b)" layout that the normal Parse button reads. ---------- */
const GEMINI_PROMPT = `You are an expert exam-paper digitizer. I have attached a PDF of an exam paper, test or book with multiple-choice questions (the questions, and maybe an answer key / solutions). Convert EVERY multiple-choice question in it into the plain-text format below, so I can paste it straight into my practice app.

FORMAT (one question after another, blank line between questions):

Q1. Full question text. Keep any statements exactly as printed, each on its own line (1. 2. 3. or I. II. III.).
(a) first option
(b) second option
(c) third option
(d) fourth option
Ans: (b)
Explanation: the printed explanation as one paragraph (leave this line out only if the paper has none)
Tag: exam name and year, or the test name, e.g. UPSC CSE 2021 or Vision IAS Test 5 (leave this line out if not shown)

RULES:
1. Number the questions Q1., Q2., Q3. ... following the paper's own numbering. Never skip a question and never invent one.
2. Options are always lowercase in brackets: (a) (b) (c) (d), and (e) only if the paper really has five. One option per line. If the paper labels the options A-D, 1-4 or (i)-(iv), convert them to (a)-(d) and write the Ans letter with the converted label.
3. Copy the question and option text exactly. Only repair line-breaks and hyphenation caused by the PDF layout. Do not reword, shorten or correct anything. If a word cannot be read (a scan or blurry PDF), write [unclear] instead of guessing it.
4. Match-the-following: if the paper prints it as a table, write it as pipe rows (rule 8); if it prints two lists, keep both lists as printed (A. ... B. ... and 1. ... 2. ...). Then give the option lines.
5. Answer: take it ONLY from the PDF itself: a key table at the end (match by question number), an "Ans." line after the question, or a marked / ticked option. Write Ans: (x). If the paper marks it disputed or cancelled, write Ans: (*). If no answer is given anywhere, leave the Ans line out completely. Never guess and never use your own knowledge.
5a. Explanations: give an Explanation line for EVERY question that has one printed, copied as one paragraph. If the paper says something like "See the explanation of above question", copy the full text of that earlier explanation instead of the sentence.
6. If the paper is bilingual (English and Hindi), output the English version only.
7. Skip headers, footers, watermarks, page numbers, general exam instructions, advertisements and social-media handles. But if several questions share a passage, data set or directions (for example "Read the passage and answer Q5-7"), repeat that full passage / directions at the start of every question that uses it.
8. If a question depends on a figure or map, describe it briefly in square brackets, e.g. [Figure: ...]. Write every TABLE as pipe rows, one row per line, header row first, placed in the question text before the options, e.g.\n| Column I | Column II |\n| A. Aihole | 1. Karnataka |\nDo not describe a table in words and do not turn it into a list.
9. Put your answer in ONE plain-text code block so I can copy it with one tap. No greeting and no comments outside the block, except the short notes described in rule 10.
10. There is NO limit on the number of questions: give ALL the questions of the paper in one reply. Only if you truly run out of space, stop after a complete question (never in the middle of one) and write, outside the code block, one line: "Done up to Q<number>. Reply continue." When I reply "continue", carry on from the next question in a new code block in the same format, with no repeats. When the last question is done, write, outside the code block, one line: "All done. Total questions: N".

Start now.`;
/* Fixed chapter list (owner approved). One name per chapter; a topic outside it is flagged to the student. */
const CHAPTERS={
'Polity':"Historical Background|Making of the Constitution|Features of the Constitution|Preamble|Union & its Territory|Citizenship|Fundamental Rights|DPSP|Fundamental Duties|Amendment of the Constitution|Basic Structure Doctrine|Emergency Provisions|Federalism & Centre–State Relations|Inter-State Relations|Special Provisions for States|Scheduled & Tribal Areas|President|Vice President|Prime Minister|Council of Ministers & Cabinet Committees|Governor|Chief Minister & State Council of Ministers|Parliament: Houses & Presiding Officers|Legislative Procedure & Budget|Parliamentary Committees & Forums|State Legislature|Supreme Court|High Courts & Subordinate Courts|Judicial Review|Judicial Activism & PIL|Tribunals & Alternate Dispute Resolution|Panchayati Raj|Urban Local Government|Constitutional Bodies|Non-Constitutional & Statutory Bodies|Elections & Representation of People's Act|Political Parties & Pressure Groups|Anti-Defection Law|Political Systems & Political Theory|Language Provisions|Cooperative Societies|Rights & Liabilities of Government|Contempt of Court & Legal Profession|Finance Commission|Parliamentary Procedures & Devices|Writs",
'Governance':"Good Governance|e-Governance|RTI|Citizen's Charter & Social Audit|Anti-Corruption|Civil Society & People's Participation|Administrative Reforms|Police Reforms|Judicial & Electoral Reforms|Public Policy & Public Sector|PPP|Rights Issues & Welfare Laws|Social Sector Schemes|Government Programmes & Portals|Criminal Laws, Police & Prisons|Defence & Internal Security|Health Schemes & Policy|Social Security, Insurance & Pension|Ethics & Integrity Case Studies",
'Economics':"National Income Accounting|Money & Money Supply|Banking & Reforms|Monetary Policy & RBI|Inflation|Unemployment|Poverty|Inclusive Growth|Human Development|Budget|Fiscal Policy & Deficits|Taxation & GST|Balance of Payments|Exchange Rate|International Trade & WTO|IMF|World Bank & Others|Capital Markets|Industry|MSME|Services|Infrastructure|Planning & Five Year Plans|Economic Reforms since 1991|IPR|Bonds & Financial Instruments|Digital Economy & Payments|Sectors & Basic Economic Concepts",
'Agriculture':"Crops & Cropping Pattern|Land Reforms & Land Use|Irrigation|Green Revolution & Research|Agricultural Marketing & MSP|Animal Husbandry|Fisheries|Food Processing|PDS|Farm Schemes & Subsidies|Farming Techniques & Sustainable Agriculture",
'Geography':"Universe, Solar System & Earth|Latitude, Longitude & Time|Earth's Interior & Rocks|Landforms|Atmosphere & Temperature|Pressure & Winds|Precipitation & Cyclones|Ocean Waters & Relief|Currents, Tides & Waves|World Soils|Natural Hazards & Disasters|Continents & World Physical Features|World Climate & Vegetation|India: Location & Physiography|Indian Drainage|Indian Monsoon & Climate|Indian Soils|Natural Vegetation|Mineral Resources|Energy Resources|Water Resources|Population|Settlement|Migration|Industries|Transport|Trade|World Economic Geography|Map-based Questions",
'Modern History':"18th Century India & European Advent|British Conquest & Expansion Policies|Constitutional Developments (Acts 1773–1947)|Economic Impact & British Policies|Education|Press|Socio-Religious Reform Movements|Revolt of 1857|Rise of Nationalism & Moderates|Extremist Phase & Partition of Bengal|Revolutionary Movements|Non-Cooperation & Khilafat|Civil Disobedience & Round Table Conferences|Quit India & WWII|INA|Towards Independence & Partition|Tribal Movements|Peasant Movements|Labour Movements|Women's Movements|Dalit Movements|Princely States",
'Ancient History':"Prehistoric|Harappan|Vedic Age|Mahajanapadas|Buddhism, Jainism & Religious Reforms|Mauryan|Post-Mauryan|Sangam Age|Gupta & Post-Gupta|Ancient Science",
'Medieval History':"Early Medieval (North & South)|Delhi Sultanate|Vijayanagar & Bahmani|Mughal Empire|Marathas & Regional Kingdoms|Bhakti Movement|Sufi Movement|Medieval Science",
'Arts & Culture':"Architecture|Sculpture|Paintings|Religions|Philosophy|Music|Dance|Theatre|Puppetry|Cinema & Circus|Literature|Languages|Fairs & Festivals|Crafts|Heritage Sites|Cultural Institutions",
'Environment':"Ecology & Ecosystems|Biodiversity Basics|Flora & Fauna|Protected Areas|India's Conservation Initiatives|International Conventions|Climate Change|Air Pollution|Water Pollution|Soil, Noise & Radioactive Pollution|Solid & E-Waste|Ozone, Acidification & Eutrophication|Environmental Laws & Institutions|EIA & Sustainable Development|Renewable Energy & Conservation|Disaster Management|Animals: Characteristics & Behaviour|Plants & Fungi|Species Habitat & Distribution|Chemical & Plastic Pollutants",
'Science & Tech':"Mechanics & Heat|Sound & Optics|Electricity & Magnetism|Atomic & Nuclear Physics|Chemistry Basics|Everyday Chemistry|Cell Biology & Life Processes|Human Physiology & Nutrition|Diseases & Defence Mechanisms|Genetics & Evolution|Plant Biology|Biotechnology|Space & Astronomy|Defence Technology|IT & Electronics|Telecom|Nano|Robotics|Nuclear Energy|AI, Blockchain & Quantum|Energy Technologies (Hydrogen, Storage, Fuel Cells)",
'International Relations':"India & Neighbours|Bilateral Relations|Regional Groupings|UN & International Organisations|Global Reports & Indices|Treaties & Conventions|Conflicts & Diaspora|Connectivity Projects & Choke Points",
'Current Affairs':"Polity and Governance|Economy|International Relations|Environment and Ecology|Science and Technology|Defence and Security|Social Issues and Schemes|Reports and Indices|Awards, Sports and Persons|Places in News|Culture in News"
};
function chapterKey(s){ const x=String(s||'').trim().toLowerCase(); return Object.keys(CHAPTERS).find(k=>k.toLowerCase()===x); }
function chapterTopicsFor(s){ const k=chapterKey(s); if(k) return CHAPTERS[k].split('|'); return String(s||'').trim() ? [] : Object.values(CHAPTERS).join('|').split('|'); }
/* ===== Name matching for imported files (build index-79) =====
   A subject / topic in an imported file is matched to the standard spelling in CHAPTERS (case, & / and, dashes, apostrophes and "the / of" are ignored), so "Union and its Territory" or
   "Federalism & Centre-State Relations" land in the chapter that already exists instead of making a second, near-identical topic.
   Subjects without fixed chapters (CH_FREE) accept any topic name. A topic the student already added earlier (settings.myTopics) counts as known.
   st: 'ok' (standard or earlier-accepted name) | 'new' (known subject, topic not in its list) | 'unknown' (subject is not standard and not in the bank) | 'free'. */
const CH_FREE=['Ethics','Indian Society','Uttar Pradesh Special','Aptitude & Reasoning','Off Topic'];
const CH_SUBJ_ALIAS={'economy':'Economics','science and technology':'Science & Tech','art and culture':'Arts & Culture','up special':'Uttar Pradesh Special','international relation':'International Relations'};
function chNorm(x){ return String(x==null?'':x).toLowerCase().replace(/&/g,' and ').replace(/['\u2019`]/g,'').replace(/[^a-z0-9]+/g,' ').replace(/\b(the|of)\b/g,' ').replace(/\s+/g,' ').trim(); }
function chapterSubject(name){ const k=chNorm(name); if(!k) return null; if(CH_SUBJ_ALIAS[k]) return CH_SUBJ_ALIAS[k]; return Object.keys(CHAPTERS).concat(CH_FREE).find(x=>chNorm(x)===k)||null; }
function chapterSnap(sj,tp,known){
  const raw=String(sj==null?'':sj).trim(), sc=chapterSubject(raw), tt=String(tp==null?'':tp).replace(/\s+/g,' ').trim();
  if(!sc) return {s:raw, t:tt, st:(!raw || (known && known.has(raw.toLowerCase()))) ? 'free' : 'unknown'};
  const list=CHAPTERS[sc] ? CHAPTERS[sc].split('|') : null; if(!list || !tt) return {s:sc, t:tt, st:'free'};
  const k=chNorm(tt), hit=list.find(x=>chNorm(x)===k); if(hit) return {s:sc, t:hit, st:'ok'};
  const mine=myTopicsFor(sc).find(x=>chNorm(x)===k); if(mine) return {s:sc, t:mine, st:'ok'};
  return {s:sc, t:tt, st:'new'};
}
function knownSubjects(){ try{ return new Set(Object.keys(getSubjectTopicsMap()).map(x=>x.toLowerCase())); }catch(e){ return new Set(); } }
/* build index-75: a long coaching tag such as "Vision IAS GENERAL STUDIES (P) 2026 – Test – 6310" becomes "Vision IAS Test 6310" (coaching name + Test + number).
   Only tags that end in "Test <number>" are shortened; every other tag (exam + year, "PYQ Paper UPSC CSE 2021", a short name) is kept exactly as written. */
function tidyTestTag(t){
  t=String(t==null?'':t).replace(/\s+/g,' ').trim(); if(!t) return null;
  if(t.length<=30) return t;
  const m=t.match(/^(.*?)[\s,\-–—:|]*\b(?:mock\s+)?test\b[\s\-–—:#.]*(?:no\.?\s*)?(\d{1,6})\s*$/i); if(!m) return t;
  let head=m[1].replace(/\bgeneral\s+studies\b/ig,' ').replace(/\(\s*(?:p|m|prelims?|mains?)\s*\)/ig,' ').replace(/\b(?:19|20)\d{2}\b/g,' ').replace(/\b(?:prelims?|mains?|test\s+series|series|gs|csat|paper[\s-]*[ivx\d]+)\b/ig,' ')
    .replace(/[()]/g,' ').replace(/\s+/g,' ').replace(/^[\s,\-–—:|]+|[\s,\-–—:|]+$/g,'');
  return (head?head+' ':'')+'Test '+m[2];
}
/* Subject-wise summary of a batch: one row per subject with its question count; the topics stay folded under it until the student opens them. */
var impOpen=new Set();
function impToggle(k,on){ if(on) impOpen.add(k); else impOpen.delete(k); }
function impGroups(list){
  const subs=new Map();
  list.forEach(q=>{ const s=String(q.subject||'General').replace(/\s+/g,' ').trim()||'General', t=String(q.topic||'General').replace(/\s+/g,' ').trim()||'General';
    let o=subs.get(s); if(!o){ o={n:0,tops:new Map()}; subs.set(s,o); } o.n++; o.tops.set(t,(o.tops.get(t)||0)+1); });
  return [...subs.entries()].sort((a,b)=>b[1].n-a[1].n||a[0].localeCompare(b[0]));
}
function impRows(groups,ns){
  ns=ns||'';   // ns keeps the open/closed state of the review list apart from the Share pop-up
  return groups.map(([s,o])=>'<details class="imp-row" data-k="'+escH(ns+s)+'"'+(impOpen.has(ns+s)?' open':'')+' ontoggle="impToggle(this.getAttribute(\'data-k\'),this.open)"><summary><span class="nm">'+escH(s)+'</span><span class="ct">'+o.n+'</span><span class="chev" aria-hidden="true"></span></summary>'
    +'<div class="imp-tops">'+[...o.tops.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([t,n])=>'<div class="imp-trow"><span>'+escH(t)+'</span><span>'+n+'</span></div>').join('')+'</div></details>').join('');
}
function importSummary(list){
  if(!list || !list.length) return '';
  const g=impGroups(list), nt=g.reduce((a,x)=>a+x[1].tops.size,0);
  if(g.length<2 && nt<2) return '';   // one subject and one topic: nothing to summarise
  return '<div class="imp-sum"><div class="imp-head"><b>What is in this file</b><span>'+list.length+' question'+(list.length===1?'':'s')+' · '+g.length+' subject'+(g.length===1?'':'s')+'</span></div>'+impRows(g)+'<p class="imp-tip">Tap a subject to see its topics.</p></div>';
}
function newTopicNote(list){
  const m=new Map(), known=knownSubjects();
  list.forEach(q=>{ const t=String(q.topic||'').trim(), sj=String(q.subject||'').trim(); if(!t || !sj || (sj==='General' && !q.sj)) return;
    const r=chapterSnap(sj,t,known); if(r.st!=='new' && !(r.st==='unknown' && q.aif)) return;   // an unknown subject is reported only for files made by Claude (other uploads use their own subject names)
    const k=r.s+'\u0001'+t; if(!m.has(k)) m.set(k,{s:r.s,t:t,u:r.st==='unknown'}); });
  if(!m.size) return '';
  const n=m.size, us=Array.from(new Set(Array.from(m.values()).filter(x=>x.u).map(x=>x.s)));
  return '<div class="imp-note"><div class="imp-note-h"><span class="imp-plus" aria-hidden="true">+</span><b>'+n+' new topic'+(n===1?'':'s')+' will be added to your list</b></div>'
    +'<p>'+(n===1?'This one isn’t':'These aren’t')+' in your chapter list yet, so we’ll create '+(n===1?'it':'them')+' for you when you save. Nothing to fix.</p>'
    +(us.length?'<p>'+us.map(escH).join(', ')+(us.length===1?' isn’t one of your standard subjects, so it is':' aren’t standard subjects, so they are')+' created as new too.</p>':'')
    +'<div class="imp-chips">'+Array.from(m.values(),x=>'<span class="imp-chip">'+escH(x.t)+'<i>'+escH(x.s)+(x.u?' · new subject':'')+'</i></span>').join('')+'</div></div>';
}
const CLAUDE_FILE_PROMPT = `You are an exam-paper digitizer. Turn EVERY multiple-choice question in the attached PDF(s) into ONE file questions.json (UTF-8) for my practice app. Accuracy matters more than speed: one wrong key or broken file costs me a whole attempt.\n\nHOW TO WORK (this saves tokens, follow it strictly):\nA. Do NOT type questions, options or explanations by hand. Read the PDF text with code (pdftotext -raw, per page) and PARSE it with a Python script. Only your judgment fields (subject, topic) may be typed, as a short list/dict by question number.\nB. If the paper is bilingual (English + Hindi) in ONE PDF, do not ask me to split it. Detect the layout yourself (English and Hindi may alternate by page, or sit side by side in columns), skip any line containing Devanagari characters (ऀ-ॿ), and parse only the English. Watch for numbered statements inside a question (1. 2. 3.) being mistaken for the next question number: a new question starts only after the previous one's option (d) has ended. If questions and solutions are in separate PDFs, get text/options from the question paper and correctKey/explanation from the solutions, matched by question number.\nC. Look at the PDF structure first (pdfinfo, page 1-2 text, last page) with small reads. Do not read the whole PDF into the chat.\nD. If there are more than 60 questions, still make ONE file, but build it in code in one pass, not in batches typed by hand.\nE. Do not announce plans at length or repeat my prompt. Keep messages short.\nF. Never write any question, option, key or explanation from memory or assumption. Every piece of content must come from text you have actually extracted from the PDF in this chat.\nG. Before building the full file, test your parser on the first 5 questions and the last 5 questions and print them next to the PDF text. Only continue when they match (text, options, key). This catches layout mistakes (wrong pages, shifted key rows, statements mistaken for question numbers) while they are still cheap to fix.\nH. If anything in the file is not yet verified against the PDF, say so plainly in your message. Never present unchecked content as finished.\n\nFILE FORMAT (valid JSON, nothing else in the file; write it with json.dump(data, f, ensure_ascii=False, indent=1)):\n{"book":"name of the book or test series, if shown","items":[\n{"num":"1","subject":"...","topic":"...","text":"...","options":[{"key":"a","text":"..."},{"key":"b","text":"..."},{"key":"c","text":"..."},{"key":"d","text":"..."}],"correctKey":"b","explanation":"...","sourceTag":"...","page":12}\n]}\n\nRULES:\n1. num: the paper's own question number, as text. Never skip or invent one.\n2. SUBJECT: if I type a subject name in my message, use it for every question. Otherwise give EACH question its own subject, ONLY from: Polity, Economics, Geography, Agriculture, Modern History, Arts & Culture, Ancient History, Medieval History, Environment, International Relations, Governance, Science & Tech, Ethics, Indian Society, Uttar Pradesh Special, Aptitude & Reasoning, Current Affairs, Off Topic.\n3. TOPIC: use the PREFERRED NAMES list at the end, copied character by character. Never abbreviate. A heading like Test 5 or Section A is not a topic. Only if NOTHING fits, create a full standard syllabus name (Title Case, no abbreviations) and use the identical spelling everywhere.\n4. CURRENT AFFAIRS: if the answer depends on a recent event or news item, use subject "Current Affairs" with ONE topic exactly from: Polity and Governance; Economy; International Relations; Environment and Ecology; Science and Technology; Defence and Security; Social Issues and Schemes; Reports and Indices; Awards, Sports and Persons; Places in News; Culture in News. A static concept stays in its normal subject.\n5. options: keys lowercase a, b, c, d (e only if the paper has five). Convert A-D, 1-4, (i)-(iv) to a-d.\n6. text and options: copy exactly, only repair PDF line breaks and hyphenation. Never reword or correct. Unreadable word: [unclear].\n7. Statements (1. 2. 3. or I. II. III.) stay inside "text", each on its own line (\\n).\n8. Tables: write inside "text" as pipe rows, one per line, header first. Two lists: keep as lines.\n9. Shared passage/directions: repeat in the text of every question that uses it.\n10. Figure or map in a question: describe briefly in [Figure: ...].\n11. correctKey: ONLY from the answer key/solutions in the PDF, lowercase letter. Disputed/cancelled: "*". Not printed: "". Never guess. Match by question number.\n12. explanation: the printed explanation as one paragraph ("" if none). "See above" -> copy the earlier one in full.\n13. sourceTag: coaching/publisher name + "Test" + the number printed on the paper (both serial number and code if both shown, e.g. "Vision IAS Test 1 (6310)"), at most about 30 characters, same on every question. No exam type, subject words or years. Never only an exam name plus a year; for real exam papers use "PYQ Paper UPSC CSE 2021". If no test name is printed, the file name without extension. Book with no test name: "".\n14. page: PDF page number (first page = 1) where the question starts.\n15. English only. Skip headers, footers, watermarks, page numbers, ads, social handles.\n\nBEFORE YOU DELIVER (in code):\n- json.load the file; count questions vs highest printed number and vs the answer key count.\n- Every question: non-empty text, at least 2 options, unique lowercase keys, correctKey is an option key or "*" or "", unique num, non-empty subject and topic, no leftover header/footer/Hindi text.\n- Print every subject > topic pair with its count and flag names not in the lists below.\n- Print 3 random questions next to the PDF text to confirm them.\n\nREPLY ONLY WITH: the file link; total questions; count per subject and topic; NEW topic/subject names (or "none"); number of empty correctKeys; question numbers not read cleanly. Nothing else.`;
let curPromptKind='text';
/* Names to prefer (not a limit): the standard chapter list (CHAPTERS) plus the student's own topics. */
function preferredNames(){
  const m=new Map(), add=(sj,t)=>{ if(!m.has(sj)) m.set(sj,new Set()); m.get(sj).add(t); };
  try{ Object.keys(CHAPTERS).forEach(k=>chapterTopicsFor(k).forEach(t=>add(k,t))); Object.keys(settings.myTopics||{}).forEach(k=>(settings.myTopics[k]||[]).forEach(t=>add(k,t))); }catch(e){}
  return m.size ? '\n\nPREFERRED NAMES (subject: topics):\n'+Array.from(m,([sj,t])=>sj+': '+Array.from(t).join('; ')).join('\n') : '';
}
function curPrompt(){ return curPromptKind==='file' ? CLAUDE_FILE_PROMPT+preferredNames() : GEMINI_PROMPT; }
function openGeminiPrompt(kind){
  curPromptKind = kind==='file' ? 'file' : 'text';
  document.getElementById('promptText').value = curPrompt();
  const t=document.getElementById('promptTitle'), b=document.getElementById('promptOpenBtn');
  if(t) t.textContent = curPromptKind==='file' ? 'Ask Claude for a question file' : 'Turn any coaching PDF into questions with AI';
  if(b) b.textContent = curPromptKind==='file' ? 'Open Claude' : 'Open Gemini';
  document.getElementById('promptOverlay').classList.add('open'); document.getElementById('promptBody').scrollTop = 0;
}
function openPromptApp(){ window.open(curPromptKind==='file' ? 'https://claude.ai/new' : 'https://gemini.google.com/app','_blank','noopener'); }
function closeGeminiPrompt(){ document.getElementById('promptOverlay').classList.remove('open'); }
/* ===== Import AI file (build index-68) =====
   Claude makes a questions.json file (CLAUDE_FILE_PROMPT); this reads it, checks every question, and shows the usual "Check your questions" list instead of saving straight away.
   Accepted: {"items":[...]} / {"questions":[...]} / {"bank":[...]} / a bare list. Per question: text, options [{key,text}] (or plain strings), correctKey, and optionally num, subject, topic,
   explanation, sourceTag, page. Subject and topic can differ question by question, so a whole multi-topic book comes in at once. A question with no usable text or fewer than 2 options is
   skipped and counted; a missing or unknown answer simply shows "select the correct answer" in the list. Nothing is saved here: the normal Save button (duplicates, book order, backup) does that. */
const AIF_KEYS='abcdefgh';
async function aiFileImport(ev){
  const inp=ev.target, file=inp.files && inp.files[0]; inp.value='';
  const msg=document.getElementById('aiFileMsg'), say=t=>{ if(msg) msg.textContent=t; };
  if(!file) return;
  if(file.size>25*1024*1024){ say('That file is too big (over 25 MB). Ask Claude for smaller files.'); return; }
  let data;
  try{
    let txt=String(await file.text()).replace(/^\uFEFF/,'').trim();
    const fence=txt.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i); if(fence) txt=fence[1];
    data=JSON.parse(txt);
  }catch(e){ say('This is not a valid JSON file ('+String(e&&e.message||'').slice(0,80)+'). Nothing was imported. Ask Claude to check the file and send it again.'); try{ logIssue('ai-file-invalid-json', errBrief(e), 'aij'); }catch(x){} return; }
  const list = Array.isArray(data) ? data : (data && (Array.isArray(data.items) ? data.items : Array.isArray(data.questions) ? data.questions : Array.isArray(data.bank) ? data.bank : [])) || [];
  if(!list.length){ say('No questions found in that file.'); return; }
  const dS=String(data&&data.subject||'').trim(), dT=String(data&&data.topic||'').trim(), bk=bookKey((data&&data.book)||file.name);
  const out=[]; let skipped=0, noAns=0; const knownS=knownSubjects();
  list.forEach((q,i)=>{
    if(!q || typeof q!=='object'){ skipped++; return; }
    const text=String(q.text==null?'':q.text).replace(/\r\n?/g,'\n').trim();
    let opts=q.options;
    if(opts && !Array.isArray(opts) && typeof opts==='object') opts=Object.keys(opts).map(k=>({key:k,text:opts[k]}));
    if(!text || !Array.isArray(opts)){ skipped++; return; }
    const seen=new Set(), os=[];
    opts.forEach((o,j)=>{
      let key, t;
      if(o && typeof o==='object'){ key=String(o.key==null?'':o.key); t=o.text; } else { key=''; t=o; }
      key=key.replace(/[^a-zA-Z]/g,'').toLowerCase().slice(0,1);
      if(!key || seen.has(key)) key=AIF_KEYS.charAt(j);
      t=String(t==null?'':t).replace(/\r\n?/g,'\n').trim();
      if(!t || !key || seen.has(key)) return;
      seen.add(key); os.push({key:key, text:t});
    });
    if(os.length<2){ skipped++; return; }
    let ck=String(q.correctKey==null ? (q.answer==null?'':q.answer) : q.correctKey).replace(/[^a-zA-Z*]/g,'').toLowerCase().slice(0,1);
    if(ck!=='*' && !seen.has(ck)) ck='';
    if(!ck) noAns++;
    const sRaw=String(q.subject||dS||'').trim(), tRaw=String(q.topic||dT||'').trim(), pg=parseInt(q.page,10), snap=sRaw?chapterSnap(sRaw,tRaw,knownS):null;
    const it={tempId:uid(), num:String(q.num!=null && String(q.num)!=='' ? q.num : (i+1)), subject:snap?snap.s:'General', topic:(snap&&snap.t)||tRaw||'General', sj:!!sRaw, aif:true, text:text, options:os, correctKey:ck,
      sourceTag:tidyTestTag(q.sourceTag||q.tag), explanation:String(q.explanation||'').trim()||null};
    if(pg>0){ it.bk=bk; it.bp=pg; }
    out.push(it);
  });
  if(!out.length){ say('No usable questions in that file ('+skipped+' skipped: no text or fewer than 2 options).'); return; }
  const tops=new Set(out.map(q=>q.subject+'\u0001'+q.topic));
  if(tops.size>1 && out.some(q=>!q.sj)){ say('The file has several topics but some questions have no subject. Nothing was imported. Ask Claude to give every question a subject and send the file again.'); return; }
  parsedBatch=out;
  say(out.length+' question'+(out.length===1?'':'s')+' loaded'+(skipped?', '+skipped+' skipped (no text or fewer than 2 options)':'')+(noAns?', '+noAns+' still need an answer selected':'')+'. Check them below, then Save.');
  document.getElementById('previewCard').style.display='block';
  renderPreview();
  try{ document.getElementById('previewCard').scrollIntoView({behavior:'smooth',block:'start'}); }catch(e){}
}

function copyGeminiPrompt(){
  copyText(curPrompt()).then(ok=>{
    if(ok) showToast(curPromptKind==='file' ? 'Prompt copied \u2713 Paste it in Claude, attach your PDF. Type a subject name only if the whole paper is one subject.' : 'Prompt copied \u2713 Now paste it in Gemini and attach your PDF.', 'info');
    else { showToast('Could not copy automatically \u2014 tap the box, Select all, Copy.', 'error'); const t=document.getElementById('promptText'); t.focus(); t.select(); }
  });
}
function copyText(text){
  if(navigator.clipboard && navigator.clipboard.writeText){
    return navigator.clipboard.writeText(text).then(()=>true).catch(()=>copyTextFallback(text));
  }
  return Promise.resolve(copyTextFallback(text));
}
function copyTextFallback(text){
  try{
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position='fixed'; ta.style.opacity='0'; ta.style.left='-9999px';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }catch(e){ return false; }
}
/* Question boundaries. Numbers alone are ambiguous: statements inside a question are also "1. 2. 3.", and booklets
   start with numbered instructions. So a candidate "N." only counts as question N+1 if the text between it and
   the previous question contains a full option run (a)(b)(c).. -- statements come BEFORE the options, so they never
   qualify. "Q5." style markers are unambiguous and always accepted. */
let lastAltRuns=[];
function findQBoundaries(text){
  const specs=[[/(?:^|\n)[ \t]*[Qq]\.?[ \t]*(\d{1,3})[ \t]*[.)][ \t]*/g,1],[/(?:^|\n)[ \t]*(\d{1,3})[ \t]+[-\u2013\u2014][ \t]+(?!Ans)/g,0],PARSE_OPTS.fx!==false ? [/(?:^|\n)[ \t]*(\d{1,3})[.)](?=\s)/g,0,1] : [/(?:^|\n)[ \t]*(\d{1,3})[.)]\s+/g,0],[/(?:^|\n)[ \t]*(\d{1,3})[.)](?=[A-Z])/g,0]];   // last: "144.What was common..." (no space after the dot; still needs an option run before the next number)
  const map=new Map();
  specs.forEach(([re,q,ws])=>{ let m; while((m=re.exec(text))){ const p=map.get(m.index); let bs=re.lastIndex; if(ws) while(bs<text.length && /\s/.test(text.charAt(bs))) bs++;   /* the blanks after the number are skipped here, not matched: a line holding only "368." must not swallow the line break the NEXT line's "78." needs */
      if(!p||q>p.q) map.set(m.index,{num:parseInt(m[1],10), q, start:m.index, bodyStart:bs}); } });
  const C=[...map.values()].sort((a,b)=>a.start-b.start);
  const WIN=14000, hasRun=(a,b)=>!!findOptionRun(text.slice(a,b));
  /* A question whose options are PICTURES has no (a)(b)(c)(d) text, so the "option run" test above can never see it and the chain of question numbers broke there.
     Such a block is still recognised when it is a complete question (an answer line before the next number) and the next number is itself followed by its own answer line.
     A numbered statement inside a question never has an answer line before it, so it can not pass this test. */
  const figureNext=(i,j)=>PARSE_OPTS.figures && ANS_ONE.test(text.slice(C[i].bodyStart,C[j].start)) && ANS_ONE.test(text.slice(C[j].bodyStart,C[j].bodyStart+900));
  const nextFrom=i=>{
    for(let d=1; d<=3; d++){
      if(C[i].q) for(let j=i+1;j<C.length && C[j].start-C[i].start<WIN;j++){   // "Q.3)" labels: a plain list item "3. Pondicherry" inside a match-the-list table must not take the number of the real "Q.3)" further down
        if(C[j].num===C[i].num+d && C[j].q) return j;
      }
      for(let j=i+1;j<C.length && C[j].start-C[i].start<WIN;j++){
        if(C[j].num===C[i].num+d && (C[j].q || hasRun(C[i].bodyStart,C[j].start) || figureNext(i,j))) return j;
      }
    }
    return -1;
  };
  /* Several question sequences can exist in one text: a page range usually opens with the last few questions of the PREVIOUS chapter
     (111,112,113,114), then the chapter's own 1,2,3... begin. Taking the first sequence found threw the whole chapter away, so every
     possible start is measured and the LONGEST sequence wins (the earliest one on a tie, as before). */
  const NX=new Array(C.length).fill(undefined), nxt=i=>{ if(NX[i]===undefined) NX[i]=nextFrom(i); return NX[i]; };
  const LEN=new Array(C.length).fill(0);
  for(let i=C.length-1;i>=0;i--){ const j=nxt(i); LEN[i]= j<0 ? 0 : 1+LEN[j]; }
  /* A numbered statement inside one question ("1. It provided ...") can chain to a real "2." many questions further on, because options exist in between. Such a link jumps over
     whole printed questions (3 or more answer lines between two consecutive numbers), which a genuine link never does, so a start whose first link does that is not a start. */
  const hijack=i=>{ if(PARSE_OPTS.fx===false) return false; let k=i; for(let n=0;n<3;n++){ const j=nxt(k); if(j<0) return false; if((text.slice(C[k].bodyStart,C[j].start).match(ANS_LINE)||[]).length>=2) return true; k=j; } return false; };   // the first 3 links are checked: a statement in one question can chain through a second statement before it jumps
  let first=-1, nx=-1, bestLen=0, bestScore=0;
  for(let i=0;i<C.length;i++){ if(LEN[i]<1 || hijack(i)) continue; const sc=LEN[i]+(C[i].num===1?2:0); if(sc>bestScore){ bestScore=sc; bestLen=LEN[i]; first=i; } }   // a run that starts at Q1 edges out an equally long run that starts mid-way (the previous chapter's tail)
  lastAltRuns=[];
  if(first<0) return [];
  /* Where a run really starts. Instructions like "1. Check the booklet" must not become Q1, and neither must the head of a long numbered list in the NOTES
     ("1. Dynamo ... 7. Filament bulb" before the Question Bank): the real question number is the one just before the options, and a statement list inside a
     question is short (up to 5-6 items), so a number that starts a list of 7 or more is skipped. */
  const fixStart=f=>{
    const n2=nxt(f); if(n2<0) return f;
    const run=findOptionRun(text.slice(C[f].bodyStart, C[n2].start)); if(!run) return f;
    const O=C[f].bodyStart+run.start;
    for(let c=f;c<n2;c++){
      if(C[c].num!==C[f].num || C[c].start<O-1800) continue;
      let list=0; for(let d=1; d<=7; d++){ if(C.some(x=>x.start>C[c].start && x.start<O && x.num===C[c].num+d)) list++; else break; }
      if(list>=6) continue;
      return c;
    }
    return f;
  };
  first=fixStart(first);
  const chainFrom=(s0,used)=>{ const ids=[s0]; let k=s0; for(;;){ const j=nxt(k); if(j<0 || used.has(j)) break; ids.push(j); k=j; } return ids; };
  const used=new Set(), mainIds=chainFrom(first,used); mainIds.forEach(x=>used.add(x));
  const runs=[mainIds];
  /* A chapter, a page range or a pasted text can hold SEVERAL question sequences: topic after topic, each numbered from 1 again. Taking only the longest one threw
     the others away. Every further sequence of 3+ questions is kept too -- but only when the questions print their own answer ("Ans. (b)") the way the main
     sequence does. That is what separates a real topic from a numbered statement list inside a question ("Consider: 1. ... 2. ... 3. ..."), which never does. */
  const ansRe=/(?:^|\n)[ \t]*(?:(?:Correct|Right)[ \t]+)?Ans(?:wer)?\s*\.?\s*[:\-\u2013]?\s*\(?[a-e*]\)?(?![A-Za-z])/i;
  const ansShare=ids=>{ let n=0; ids.forEach((id,ix)=>{ const a=C[id].bodyStart, b=ix+1<ids.length ? C[ids[ix+1]].start : Math.min(text.length,a+4000); if(ansRe.test(text.slice(a,b))) n++; }); return n/ids.length; };
  const mainShare=ansShare(mainIds), seen=new Set(mainIds);
  /* A numbered STATEMENT inside a question ("30. Consider: 1. ... 2. ...") looks like the start of another topic when the next question number is nearby. A real
     topic start comes after the previous question's answer line; a candidate that sits inside an accepted question, before that question printed its answer, is a statement. */
  const insideUsed=s=>{ let u=-1; used.forEach(id=>{ if(C[id].start<C[s].start && (u<0 || C[id].start>C[u].start)) u=id; }); return u>=0 && C[s].start-C[u].start<6000 && !ansRe.test(text.slice(C[u].bodyStart, C[s].start)); };
  for(let s0=0;s0<C.length;s0++){
    if(seen.has(s0) || LEN[s0]<2) continue;
    if(hijack(s0)) continue;
    if(PARSE_OPTS.fx!==false && PARSE_OPTS.multi && mainShare>=0.6 && insideUsed(s0)) continue;
    let ids=chainFrom(s0,used);
    ids.forEach(x=>seen.add(x));
    if(ids.length<3) continue;
    if(PARSE_OPTS.multi && mainShare>=0.6 && ansShare(ids)>=0.6){
      const f2=fixStart(ids[0]);
      if(f2!==ids[0] && !used.has(f2)){ ids=chainFrom(f2,used); if(PARSE_OPTS.fx!==false && ids.length<3) continue; }   // the re-started chain must still be a real sequence, not 2 numbered points
      ids.forEach(x=>used.add(x)); runs.push(ids);
    } else lastAltRuns.push({from:C[ids[0]].num, to:C[ids[ids.length-1]].num, n:ids.length});
  }
  runs.sort((a,b)=>C[a[0]].start-C[b[0]].start);
  const out=[]; runs.forEach((ids,r)=>ids.forEach(id=>{ out.push(Object.assign({}, C[id], {run:r})); }));
  /* A block that holds as many answer lines as numbers it skips has swallowed whole questions, and one of them can simply have lost the dot after its number in the
     print ("44 Consider the following statements:"). Each missing number is looked for as a line starting with it, after the previous question's answer and ahead of an
     option run and an answer line of its own. All of them must be found, or the block is left exactly as it was. */
  if(PARSE_OPTS.fx!==false) runs.forEach((ids,r)=>{ for(let k=0;k+1<ids.length;k++){
    const a=C[ids[k]], b=C[ids[k+1]], gap=b.num-a.num; if(gap<2 || gap>3) continue;
    if((text.slice(a.bodyStart,b.start).match(ANS_LINE)||[]).length<gap) continue;
    const add=[]; let pos=a.bodyStart;
    for(let m=a.num+1;m<b.num;m++){
      const re=new RegExp('(?:^|\\n)[ \\t]*'+m+'[ \\t]+(?=[A-Z])','g'); re.lastIndex=pos; let x, hit=null;
      while((x=re.exec(text)) && x.index<b.start){
        if(ANS_ONE.test(text.slice(pos,x.index)) && findOptionRun(text.slice(re.lastIndex,b.start)) && ANS_ONE.test(text.slice(re.lastIndex,b.start))){ hit={num:m,q:0,start:x.index,bodyStart:re.lastIndex,run:r}; break; }
      }
      if(!hit) break; add.push(hit); pos=hit.bodyStart;
    }
    if(add.length===gap-1) add.forEach(h=>out.push(h));
  } });
  out.sort((a,b)=>a.start-b.start);
  return out;
}

/* ---------- Share a subject or topic as a standalone JSON a friend can Import ---------- */
function stripPersonal(q){ const {_batchId, _g0, _g1, _g2, _cm, _lcd, _he, _cc, _qb, _sg, _kw, flagged, issue, attemptCount, wc, rs, ls, sr, u, s, cs, ss, ...rest} = q; return rest; }
function sanitizeFilename(s){ return String(s).trim().replace(/[^A-Za-z0-9]+/g,'-').replace(/^-+|-+$/g,'') || 'questions'; }
async function buildSharePayload(items, label){
  // deliberately no history/settings, so importing this never touches the recipient's own progress or preferences
  const b=[]; await qEach(items, 1000, part=>{ part.forEach(q=>{ if(LEAN.has(q)) throw new Error('could not read question '+q.id+' from this device'); b.push(stripPersonal(q)); }); }); return JSON.stringify({app:'ghatnachakra-test-maker', version:2, exportedAt:new Date().toISOString(), shared:label, sum:fnv(JSON.stringify(b)), bank:b}, null, 2);
}
async function shareFile(text, fname){
  if(typeof claude!=='undefined' && claude.use){
    try{ const dl = await claude.use('downloads'); await dl.save({filename:fname, data:text}); notify('Share file ready ✓ '+fname,'success'); }
    catch(e){ if(!(e && e.code==='declined')) notify('Could not create the share file — try again.','error'); }
    return;
  }
  try{ triggerFileDownload(text, fname); notify('Share file downloaded ✓ '+fname,'success'); }
  catch(e){ notify('Could not create the share file — try again.','error'); }
}
async function shareSubject(s){
  const items = bank.filter(q=>(q.subject||'General')===s);
  if(!items.length) return;
  await shareFile(await buildSharePayload(items, s), 'ghatnachakra-'+sanitizeFilename(s)+'.json');
}
async function shareTopic(s,t){
  const items = bank.filter(q=>(q.subject||'General')===s && (q.topic||'General')===t);
  if(!items.length) return;
  await shareFile(await buildSharePayload(items, s+' - '+t), 'ghatnachakra-'+sanitizeFilename(s)+'-'+sanitizeFilename(t)+'.json');
}

/* ---------- Save a backup / Import ----------
   A web page can never write to a folder silently on its own (browsers and Claude's viewer require approval).
   So: desktop Chrome/Edge -> pick a folder ONCE, then every backup is silent (folders + dated file names auto-created).
   Everywhere else (no folder/Drive chosen) -> a full backup file is downloaded automatically now and then (see autoDownloadBackup), and "Back up now" makes one on demand. */
let backupDirHandle = null;
let autoBackupOn = loadLS('gc_autobackup', true);
let bkLastError = '', driveAuthLost = false;
let lastAutoBackupAt = 0;
function toggleAutoBackup(v){ autoBackupOn = v; saveLS('gc_autobackup', v); if(v && dirty.size) scheduleBackup(); }
async function backupPayload(noOp){
  const parts=[];
  await qEach(bank.slice(), 1000, part=>{ part.forEach(q=>{ if(LEAN.has(q)) throw new Error('could not read question '+q.id+' from this device'); parts.push(JSON.stringify(stripForBackup(q))); }); });
  const bs='['+parts.join(',')+']';
  let ops=''; if(!noOp){ try{ const o=await opBackupFiles(), v=Object.values(o.files); if(v.length) ops=',"onepagers":['+v.join(',')+']'; }catch(e){ try{ logIssue('backup-onepager-failed', errBrief(e), 'obf'); }catch(x){} } }   // one-pagers travel in the backup file too
  return '{"app":"ghatnachakra-test-maker","version":2,"exportedAt":'+JSON.stringify(new Date().toISOString())+',"sum":'+JSON.stringify(fnv(bs))+',"bank":'+bs+',"history":'+JSON.stringify(history)+',"settings":'+JSON.stringify(settings)+',"notes":'+JSON.stringify(notes)+ops+'}';
}
function stampNow(){ return new Date().toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'}) + ', ' + new Date().toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}); }
function pad2(n){ return String(n).padStart(2,'0'); }
function triggerFileDownload(text, fname){
  const blob = (text instanceof Blob) ? text : new Blob([text], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 4000);
}
function inClaudeViewer(){ return typeof claude!=='undefined' && !!claude.use; }
function canPickFolder(){ return ('showDirectoryPicker' in window) && !inClaudeViewer(); }
/* Failures show a banner (and stay in the log). Successes never pop up: they only update the quiet written notes in the Questions tab and the storage sheet. */
function notify(msg, type){
  const st = document.getElementById('exportStatus'); if(st) st.textContent = msg||'';
  if(type==='error'){ bkLastError = msg; showToast(msg, type); refreshStorageSheet(); }
}
/* Where the single backup file lives.  'local' = folder on this device (or Downloads on phones), 'drive' = Google Drive.  Per-device choice. */
let backupTarget = loadLS('gc_backup_target','local');
if(backupTarget==='drive'){ backupTarget='local'; saveLS('gc_backup_target','local'); }
function setTarget(t){ backupTarget = t; saveLS('gc_backup_target', t); refreshStorageSheet(); }

/* Folder layout created automatically:  <chosen folder>/Test Maker Backups/Test-Maker_backup.json
   ONE file, rewritten in full on every backup (questions, history, progress/settings). The browser writes to a temporary copy
   and only swaps it in when the write finishes, so an interrupted backup can never leave a half-written file. */
async function writeBackupToFolder(dir, text){
  const root = await dir.getDirectoryHandle('Test Maker Backups', {create:true});
  const fh = await root.getFileHandle('Test-Maker_backup.json', {create:true});
  const w = await fh.createWritable();
  await w.write(text); await w.close();
  return 'Test Maker Backups/Test-Maker_backup.json';
}
let folderPerm = 'unknown';   // 'granted' | 'prompt' | 'denied' | 'unknown': the browser asks again after a refresh, so the sheet shows an Allow button
async function restoreBackupHandle(){
  if(!canPickFolder()) return;   // NOTE: the handle lives in IndexedDB whatever the data mode (cloud or this device), so it is restored in both
  try{ const h = await idbGet('gc_backup_dir'); if(h){ backupDirHandle = h; try{ folderPerm = await h.queryPermission({mode:'readwrite'}); }catch(e){} } }catch(e){}
}
async function allowFolder(){
  if(!backupDirHandle) return;
  if(await folderReady()){ folderPerm = 'granted'; await performBackup('manual'); }
  else showToast('Access was not allowed. Tap Allow again, or choose the folder again.','error');
  refreshStorageSheet();
}
async function chooseBackupFolder(){
  if(!canPickFolder()){ showToast('This browser can\'t pick a folder. Use Google Drive, or Back up now.','info'); return; }
  try{
    const h = await window.showDirectoryPicker({id:'test-maker-backup', mode:'readwrite'});
    backupDirHandle = h; setTarget('local');
    try{ await idbSet('gc_backup_dir', h); folderPerm = 'granted'; }catch(e){ console.warn('Could not remember the backup folder', e); }
    await idbSet('gc_man_folder', null); await performBackup('manual');
  }catch(e){
    if(e && e.name!=='AbortError') showToast('That folder can\'t be used. Make a new folder (e.g. inside Documents) and pick that.','error');
  }
  refreshStorageSheet();
}
function saveLastBackup(){ lastAutoBackupAt = Date.now(); bkLastError = ''; settings.lastBackupAt = new Date().toISOString(); persistSettings(); checkBackupReminder(); refreshStorageSheet(); }
/* Returns true if the folder is writable now (may re-ask permission once per browser session; needs the tap that triggered the backup) */
async function folderReady(){
  if(!backupDirHandle) return false;
  try{
    let p = await backupDirHandle.queryPermission({mode:'readwrite'});
    if(p!=='granted') p = await backupDirHandle.requestPermission({mode:'readwrite'});
    folderPerm = p;
    return p==='granted';
  }catch(e){ return false; }
}

/* ===== DRIVE BEGIN =====
   Google Drive backup. Needs a free Google OAuth "Web client ID" (see the setup note). Uses the narrow drive.file scope:
   the app can only see files/folders it created itself. One folder "Test Maker Backups", one file "Test-Maker_backup.json", replaced each time. */
const GOOGLE_CLIENT_ID = '1048658659017-tb6omd320g242hshtfd9293m180v52ij.apps.googleusercontent.com';   // <-- paste your OAuth Web client ID here (looks like 123456-abc.apps.googleusercontent.com)
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_FOLDER = 'Test Maker Backups', DRIVE_FILE = 'Test-Maker_backup.json';
let driveState = loadLS('gc_drive', {connected:false, folderId:null, fileId:null});
let driveToken = null, driveTokenExp = 0;
function driveReady(){ return false; }   // Google Drive backup was removed: the online database is the storage
function loadGis(){
  return new Promise((resolve,reject)=>{
    if(window.google && google.accounts && google.accounts.oauth2){ resolve(); return; }
    const sc = document.createElement('script');
    sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
    sc.onload = ()=>resolve(); sc.onerror = ()=>reject(new Error('gis'));
    document.head.appendChild(sc);
  });
}
/* Google sign-in tokens last about an hour. Renewal happens quietly in the background (prompt:'none'), so students never have to
   press Reconnect. Only if Google itself needs the person to sign in again does the storage sheet offer a "Sign in again" button. */
let driveTokenPromise = null, driveSilentPromise = null, driveNextSilent = 0;
/* Quiet renewal: asks Google for a fresh token with no screen (prompt:'none'). Works while the student is still signed in to Google in this browser.
   If it fails, it is not retried for 30 minutes and the once-a-day "Reconnect" bar takes over. */
function driveSilentRenew(){
  if(driveSilentPromise) return driveSilentPromise;
  if(Date.now() < driveNextSilent || !driveReady()) return Promise.resolve(false);
  const p = (async()=>{
    try{ await loadGis(); }catch(e){ return false; }
    return await new Promise(resolve=>{
      let done = false; const fin = v=>{ if(done) return; done = true; clearTimeout(tm); resolve(v); };
      const tm = setTimeout(()=>fin(false), 15000);
      try{
        const client = google.accounts.oauth2.initTokenClient({
          client_id: GOOGLE_CLIENT_ID, scope: DRIVE_SCOPE,
          callback: resp=>{ if(resp && resp.access_token){ driveToken = resp.access_token; driveTokenExp = Date.now() + ((+resp.expires_in||3600)*1000); driveAuthLost = false; fin(true); } else fin(false); },
          error_callback: ()=>fin(false)
        });
        client.requestAccessToken({prompt:'none'});
      }catch(e){ fin(false); }
    });
  })().then(ok=>{ driveNextSilent = ok ? 0 : Date.now()+30*60000; return ok; });
  driveSilentPromise = p; p.then(()=>{ driveSilentPromise = null; }, ()=>{ driveSilentPromise = null; });
  return p;
}
function driveGetToken(interactive){
  if(driveToken && Date.now() < driveTokenExp-60000) return Promise.resolve(driveToken);
  if(!interactive){   // renew quietly first; a Google window is never opened for the student without a tap
    return driveSilentRenew().then(ok=>{ if(ok && driveToken) return driveToken; driveAuthLost = true; try{ checkBackupReminder(); }catch(e){} throw new Error('auth'); });
  }
  if(driveTokenPromise) return driveTokenPromise;
  driveTokenPromise = (async()=>{
    try{ await loadGis(); }catch(e){ throw new Error('auth'); }
    return await new Promise((resolve,reject)=>{
      let done = false;
      const finish = (fn,v)=>{ if(done) return; done = true; clearTimeout(tm); fn(v); };
      const tm = interactive ? 0 : setTimeout(()=>finish(reject,new Error('auth')), 20000);
      const client = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID, scope: DRIVE_SCOPE,
        callback: resp=>{
          if(resp && resp.access_token){ driveToken = resp.access_token; driveTokenExp = Date.now() + ((+resp.expires_in||3600)*1000); driveAuthLost = false; finish(resolve,driveToken); }
          else finish(reject,new Error(interactive ? ((resp && resp.error) || 'denied') : 'auth'));
        },
        error_callback: err=>finish(reject,new Error(interactive ? ((err && err.type) || 'popup') : 'auth'))
      });
      client.requestAccessToken({prompt: interactive ? '' : 'none'});
    });
  })();
  const p = driveTokenPromise;
  p.then(()=>{ driveTokenPromise = null; }, ()=>{ driveTokenPromise = null; });
  return p;
}
/* Keeps the token fresh while the app is open; retries when the app comes back to the foreground. */
async function driveKeepAlive(){
  if(!(backupTarget==='drive' && driveState.connected) || !driveReady()) return;
  const was = driveAuthLost;
  if(!(driveToken && Date.now() < driveTokenExp-10*60000)) await driveSilentRenew();   // renew in the background before it runs out
  driveAuthLost = !(driveToken && Date.now() < driveTokenExp-60000);
  if(was !== driveAuthLost) refreshStorageSheet();
  try{ checkBackupReminder(); }catch(e){}
}
setInterval(driveKeepAlive, 5*60*1000);
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) driveKeepAlive(); });
window.addEventListener('load',()=>setTimeout(driveKeepAlive, 2500));
async function driveApi(url, opts){
  const tok = await driveGetToken(false);
  const o = opts || {};
  const r = await fetch(url, {...o, headers:{...(o.headers||{}), 'Authorization':'Bearer '+tok}});
  if(r.status===401){ driveToken = null; driveTokenExp = 0; throw new Error('auth'); }
  return r;
}
async function ensureDriveIds(){
  if(!driveState.folderId){
    const q = encodeURIComponent("name='"+DRIVE_FOLDER+"' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    let r = await driveApi('https://www.googleapis.com/drive/v3/files?q='+q+'&fields=files(id)&pageSize=1');
    if(!r.ok) throw new Error('drive '+r.status);
    let j = await r.json();
    if(j.files && j.files[0]) driveState.folderId = j.files[0].id;
    else{
      r = await driveApi('https://www.googleapis.com/drive/v3/files?fields=id', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({name:DRIVE_FOLDER, mimeType:'application/vnd.google-apps.folder'})});
      if(!r.ok) throw new Error('drive '+r.status);
      j = await r.json(); driveState.folderId = j.id;
    }
  }
  if(!driveState.fileId){
    const q = encodeURIComponent("name='"+DRIVE_FILE+"' and '"+driveState.folderId+"' in parents and trashed=false");
    const r = await driveApi('https://www.googleapis.com/drive/v3/files?q='+q+'&fields=files(id)&pageSize=1');
    if(!r.ok) throw new Error('drive '+r.status);
    const j = await r.json();
    if(j.files && j.files[0]) driveState.fileId = j.files[0].id;
  }
  saveLS('gc_drive', driveState);
}
async function writeBackupToDrive(text, retried){
  await ensureDriveIds();
  let r;
  if(driveState.fileId){
    r = await driveApi('https://www.googleapis.com/upload/drive/v3/files/'+driveState.fileId+'?uploadType=media&fields=id', {method:'PATCH', headers:{'Content-Type':'application/json'}, body:text});
    if(r.status===404 && !retried){ driveState.folderId = null; driveState.fileId = null; saveLS('gc_drive', driveState); return writeBackupToDrive(text, true); }
  } else {
    const boundary = 'tm_'+Math.random().toString(36).slice(2);
    const meta = JSON.stringify({name:DRIVE_FILE, parents:[driveState.folderId], mimeType:'application/json'});
    const body = '--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+meta+'\r\n--'+boundary+'\r\nContent-Type: application/json\r\n\r\n'+text+'\r\n--'+boundary+'--';
    r = await driveApi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {method:'POST', headers:{'Content-Type':'multipart/related; boundary='+boundary}, body});
    if(r.ok){ const j = await r.json(); driveState.fileId = j.id; saveLS('gc_drive', driveState); }
  }
  if(!r.ok) throw new Error('drive '+r.status);
  return 'Google Drive → '+DRIVE_FOLDER+'/'+DRIVE_FILE;
}
async function readBackupFromDrive(){
  await ensureDriveIds();
  if(!driveState.fileId) return null;
  const r = await driveApi('https://www.googleapis.com/drive/v3/files/'+driveState.fileId+'?alt=media');
  if(!r.ok) throw new Error('drive '+r.status);
  return await r.text();
}
async function connectDrive(){
  if(!driveReady()){ refreshStorageSheet(); return; }
  try{
    await driveGetToken(true);
    driveState = {connected:true, folderId:null, fileId:null}; saveLS('gc_drive', driveState);
    setTarget('drive');
    try{ await idbSet('gc_man_drive', null); }catch(e){}
    await performBackup('manual');
  }catch(e){ showToast('Google Drive was not connected.','error'); }
  refreshStorageSheet();
}
async function driveSignIn(){
  try{ await driveGetToken(true); driveAuthLost = false; bkLastError = ''; await performBackup('manual'); }
  catch(e){ showToast('Google sign-in did not finish.','error'); }
  refreshStorageSheet();
}
function disconnectDrive(){
  try{ if(driveToken && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(driveToken, ()=>{}); }catch(e){}
  driveToken = null; driveTokenExp = 0; driveAuthLost = false; bkLastError = '';
  driveState = {connected:false, folderId:null, fileId:null}; saveLS('gc_drive', driveState);
  setTarget('local');
  showToast('Google Drive disconnected. Your file stays in Drive.','info');
}
/* ===== DRIVE END ===== */

/* ===== Layered backup =====
   Working memory = IndexedDB (one record per question). Long-term backup, in a folder on this device or Google Drive:
     Test Maker Backups/            (ONE folder, no sub-folders)
        questions - <Subject> - <Topic> - <n>.json   (max 500 questions per file)
        history - <YYYY-MM>.json   notes.json   flags.json   deleted.json   conflicts.json   progress.json   manifest.json
   Only files whose content changed since the last manifest are rewritten. Older versions used sub-folders (questions/, state/, history/ ...):
   those are still read, and removed once the flat files are written. */
const CHUNK = 500;
const TK = q => (q.subject||'General')+'|||'+(q.topic||'General');
const fn = s => {   // safe file/folder name: no forbidden characters, no trailing dot/space, no reserved Windows names, max 80 chars
  let x = String(s).replace(/[\u0000-\u001f\\\/:*?"<>|]/g,'-').replace(/^\.+/,'').trim().slice(0,80).replace(/[. ]+$/,'').trim();
  if(!x) x = 'General';
  if(/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(x)) x = '_'+x;
  return x;
};
let tombs = {}, conflicts = [];
let dirty = new Set(), dTimer = null, bkTimer = null, bkBusy = false, bkAgain = false;
function markDirty(q){ dirty.add(TK(q)); clearTimeout(dTimer); dTimer = setTimeout(()=>saveLocal('gc_dirty',[...dirty]),500); scheduleBackup(); }
function scheduleBackup(){ saveLS('gc_lastchg',Date.now()); clearTimeout(bkTimer); bkTimer = setTimeout(()=>performBackup('auto'),300); }
function persistLocalQs(changed, removed){
  removed = removed || [];
  if(LEAN_ACTIVE){
    const lazy=[];
    changed=changed.filter(q=>{ if(LEAN.has(q) && !Object.prototype.hasOwnProperty.call(q,'text') && q._lcd!==undefined && q._lcd!==lcd(q)){ lazy.push(q); return false; } return true; });
    if(lazy.length){   // tag / topic / answer of a question that is not loaded changed: load it so its content stamp is worked out from the real text, then save it
      lazy.forEach(q=>NOEVICT.add(q));
      qHydrate(lazy).then(()=>{ lazy.forEach(q=>NOEVICT.delete(q)); const ok=lazy.filter(q=>!LEAN.has(q)); if(ok.length) persistLocalQs(ok,[]); if(ok.length<lazy.length){ try{ logIssue('lean-stamp-failed', (lazy.length-ok.length)+' question(s) could not be loaded to save a change', 'lsf'); }catch(e){} } });
    }
  }
  changed.forEach(q=>{ if(LEAN.has(q) && !Object.prototype.hasOwnProperty.call(q,'text')){ const s=ssig(q); if(q.ss!==s){ q.ss=s; q.s=tick(); } } else stamp(q); });
  if(removed.length){ removed.forEach(q=>{ tombs[q.id]=tick(); }); saveLocal('gc_tombs',tombs); }
  if(useIdb){ changed.forEach(q=>NOEVICT.add(q)); idbQ(changed, removed.map(q=>q.id)).then(()=>{ changed.forEach(qSaved); qEvictExtra(); }, saveFailed); } else saveLS('gc_bank', bank);
  changed.concat(removed).forEach(markDirty);
}
function fnv(s){ let h=2166136261; for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619); } return (h>>>0).toString(36)+'.'+s.length.toString(36); }
async function pool(items,n,work){ let i=0; await Promise.all(Array.from({length:Math.min(n,items.length)},async()=>{ while(i<items.length){ await work(items[i++]); } })); }
/* One file group per folder/file NAME as the disk sees it (case-insensitive, unsafe characters replaced). Subjects/topics that spell
   differently but land on the same name ("Polity"/"polity", "A/B"/"A-B") share one group, so no topic's file is ever overwritten by another.
   Each question record still carries its own exact subject and topic, so restore puts every question back where it belonged. */
const LAYOUT = 5;
const fnb = s => { let x=fn(s), out='', n=0; for(const c of x){ const b=unescape(encodeURIComponent(c)).length; if(n+b>60) break; out+=c; n+=b; } return out.replace(/[. ]+$/,'').trim() || 'General'; };   // at most 60 bytes each, so the whole file name stays under the 255-byte limit even in Hindi
const gidOf = (s,t) => (fnb(s)+' - '+fnb(t)).toLowerCase();
const gidOfPath = p => p.replace(/^questions - /,'').replace(/ - \d+\.json$/,'').toLowerCase();
/* Works for the new flat names AND the old sub-folder names, so an older backup can still be merged or restored. */
const pathKind = p => /^questions( - |\/)/.test(p) ? 'q' : /^history( - |\/)/.test(p) ? 'h' : /^onepager - /.test(p) ? 'op' : ({'flags.json':'flags','state/flags.json':'flags','deleted.json':'deleted','state/deleted.json':'deleted','notes.json':'notes','notes/notes.json':'notes','conflicts.json':'conflicts','state/conflicts.json':'conflicts','progress.json':'progress','progress/progress.json':'progress'})[p] || null;
const oldPath = p => /^(questions|state|notes|progress|history|_snapshots)\//.test(p);
const OLD_DIRS = ['questions','state','notes','progress','history','_snapshots'];
const keyGids = keys => keys ? new Set([...keys].map(k=>{ const i=k.indexOf('|||'); return gidOf(k.slice(0,i),k.slice(i+3)); })) : null;
async function buildFilesA(keys, onFile){
  const dg=keyGids(keys), by={};
  bank.forEach(q=>{ const g=gidOf(q.subject||'General',q.topic||'General'); if(dg && !dg.has(g)) return; (by[g]=by[g]||[]).push(q); });
  for(const g of Object.keys(by)){
    const arr=by[g].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const name=[...new Set(arr.map(q=>fnb(q.subject||'General')+' - '+fnb(q.topic||'General')))].sort()[0];
    for(let i=0;i<arr.length;i+=CHUNK){
      const part=i/CHUNK+1, sl=arr.slice(i,i+CHUNK), was=sl.filter(q=>LEAN.has(q));
      await qHydrate(sl);
      const bad=sl.find(q=>LEAN.has(q)); if(bad) throw new Error('could not read question '+bad.id+' from this device');
      onFile('questions - '+name+' - '+part+'.json', JSON.stringify({subject:arr[0].subject,topic:arr[0].topic,part,items:sl.map(q=>({id:q.id,num:q.num,subject:q.subject,topic:q.topic,text:q.text,options:q.options,correctKey:q.correctKey,sourceTag:q.sourceTag||null,u:q.u||0,...(q.explanation?{explanation:q.explanation}:{}),...(Array.isArray(q.tt)&&q.tt.length?{tt:q.tt}:{})}))}));
      qLeanify(was);
      if(was.length) await _tick();
    }
  }
}
function buildMeta(){
  const flags={}; bank.forEach(q=>{ const p=progOf(q); if(hasProg(p)) flags[q.id]=p; });   // progOf: the same 8 values as before, then archive, attempt history and smart values (older readers use the first 8 only)
  const {lastBackupAt,lastFullAt,...ps}=settings;
  const cut=Date.now()-90*864e5; Object.keys(tombs).forEach(k=>{ if(tombs[k]<cut) delete tombs[k]; });
  const out={'notes.json':JSON.stringify(notes),'flags.json':JSON.stringify(flags),'deleted.json':JSON.stringify(tombs),'conflicts.json':JSON.stringify(conflicts.slice(-200)),'progress.json':JSON.stringify(ps)}, mo={};
  history.forEach(h=>{ const k=String(h.date||'').slice(0,7)||'undated'; (mo[k]=mo[k]||[]).push(h); });
  Object.keys(mo).forEach(k=>{ out['history - '+k+'.json']=JSON.stringify(mo[k]); });
  return out;
}
/* ===== Test auto-save: the running test is saved as you go, so a refresh or crash loses nothing =====
   Only question IDs + answers are stored (small). Written synchronously to localStorage (survives a sudden close) and to IndexedDB when available. */
const SESS_KEY='gc_session'; let _sessAt=0, _sessT=null;
function sessSnapshot(){
  if(!session || session.done) return null;
  return {v:1, ord:session.ord||{}, ids:session.questions.map(q=>q.id), answers:session.answers, cur:session.currentIdx, elapsed:Math.floor(((session.pausedAt||Date.now())-session.startTime)/1000), qt:(qBank(),session.qt), mode:session.mode, testMode:session.testMode, marking:session.marking||null, am:session.arch||{}, bmk:session.bm||{}, mk:session.mask||{}, cf:session.conf||{}, rn:session.rsn||{}, co:(session.cfOn===undefined?undefined:(session.cfOn?1:0)), lm:session.lim||0, ql:session.ql||0, tk:Object.keys(session.tsk||{}), rd:session.rd||null, pc:session.pc||null, pv:Object.keys(session.pv||{}), rc:session.rc||0, ra:session.ra||[0], rw:session.rdWarn||{}, ro:session.rdOf||{}, src:session.src||null, rm:session.recallMiss||{}, pf:Object.keys(session.pendFlag||{}), lf:Object.keys(session.liveFlag||{}), savedAt:Date.now()};
}
function saveSession(){
  anViewClear();   // a test is running: the analysis of an earlier one is no longer the screen to come back to
  clearTimeout(_sessT); _sessAt=Date.now();
  const s=sessSnapshot(); if(!s) return;
  try{ localStorage.setItem(SESS_KEY,JSON.stringify(s)); }catch(e){}
  if(useIdb) idbSet(SESS_KEY,s).catch(()=>{});
}
function saveSessionSoon(){ clearTimeout(_sessT); _sessT=setTimeout(saveSession,250); }
function clearSession(){
  clearTimeout(_sessT);
  try{ localStorage.removeItem(SESS_KEY); }catch(e){}
  if(useIdb) idbSet(SESS_KEY,null).catch(()=>{});
}
async function loadSavedSession(){
  let a=loadLS(SESS_KEY,null), b=null;
  if(useIdb){ try{ b=await idbGet(SESS_KEY); }catch(e){} }
  const s=(a&&b) ? (a.savedAt>=b.savedAt?a:b) : (a||b);
  return (s && s.v===1 && Array.isArray(s.ids) && s.ids.length) ? s : null;
}
function askResumeTest(s){
  const answered=Object.keys(s.answers||{}).length, when=new Date(s.savedAt).toLocaleString(undefined,{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
  const o=document.createElement('div'); o.id='resumeBox';
  o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;';
  o.innerHTML='<div class="card" style="max-width:380px;text-align:center;"><h3 style="margin:0 0 6px;">Unfinished test</h3><p style="margin:0 0 4px;">'+answered+' of '+s.ids.length+' answered</p><p class="muted" style="margin:0 0 14px;font-size:12px;">Last saved '+when+'</p><div class="row pair" style="justify-content:center;gap:8px;"><button class="primary" id="resumeYes">Resume</button><button class="secondary" id="resumeNo">Discard</button></div></div>';
  document.body.appendChild(o);
  document.getElementById('resumeYes').onclick=()=>{ o.remove(); resumeSession(s); };
  document.getElementById('resumeNo').onclick=()=>{ o.remove(); let n=0; try{ n=settleSnapshot(s); }catch(e){ console.warn(e); } clearSession(); if(n) showToast('Counted '+n+' answered question'+(n===1?'':'s')+' from that test.','info'); };
}
/* Discarding an unfinished test throws away the test itself (no result, no history entry) but still counts the questions you answered. */
function settleSnapshot(s){
  if(!s || !Array.isArray(s.ids) || !bank.length) return 0;
  const byId=new Map(bank.map(q=>[q.id,q])), qs=[], map={};
  s.ids.forEach((id,i)=>{ const q=byId.get(id); if(q){ map[i]=qs.length; qs.push(q); } });
  const ans={}; Object.keys(s.answers||{}).forEach(i=>{ if(map[i]!==undefined) ans[map[i]]=s.answers[i]; });
  const n=Object.keys(ans).length;
  try{ const qtm={}; Object.keys(s.qt||{}).forEach(i=>{ if(map[i]!==undefined) qtm[map[i]]=s.qt[i]; }); plAfterTest({questions:qs,answers:ans,qt:qtm},true); }catch(e){ console.warn(e); }
  if(!n) return 0;
  const sess={questions:qs,answers:ans,marking:null,mask:{},recallMiss:{},flagTouched:{},liveFlag:{},pendFlag:{},testMode:s.testMode||'practice'};
  Object.keys(s.mk||{}).forEach(i=>{ if(map[i]!==undefined) sess.mask[map[i]]=s.mk[i]; });
  Object.keys(s.rm||{}).forEach(i=>{ if(map[i]!==undefined) sess.recallMiss[map[i]]=1; });
  (s.pf||[]).forEach(id=>{ const q=byId.get(id); if(q){ if(!q.flagged){ q.flagged=true; srOnFlag(q,true); } sess.pendFlag[id]=1; } });
  (s.lf||[]).forEach(id=>{ sess.liveFlag[id]=1; });
  const R=applyAttempts(sess,0);
  try{ recordDay(R.dayNew,R.dayRev); }catch(e){}
  try{ renderBank(); renderHome(); }catch(e){}
  try{ performBackup('test'); }catch(e){}
  return n;
}
async function resumeSession(s){
  if(LEAN_ACTIVE){ const byId=new Map(bank.map(q=>[q.id,q])), need=(s.ids||[]).map(id=>byId.get(id)).filter(Boolean), d=leanBusy('Loading your test\u2026'); try{ await qHydrate(need, true); } finally{ d(); } }
  return resumeSession0(s);
}
function resumeSession0(s){
  const byId=new Map(bank.map(q=>[q.id,q])), qs=[], map={};
  s.ids.forEach((id,i)=>{ const q=byId.get(id); if(q){ map[i]=qs.length; qs.push(q); } });   // questions deleted since are dropped
  if(!qs.length){ clearSession(); showToast('That test can no longer be resumed — its questions were removed.','info'); return; }
  const ans={}; Object.keys(s.answers||{}).forEach(i=>{ if(map[i]!==undefined) ans[map[i]]=s.answers[i]; });
  let cur=map[s.cur]; if(cur===undefined) cur=Math.min(qs.length-1,Math.max(0,s.cur|0));
  testMode=s.testMode||'practice';
  session={questions:qs,answers:ans,startTime:Date.now()-(s.elapsed||0)*1000,mode:s.mode,testMode,done:false,currentIdx:cur,marking:s.marking||null,qt:{},qAt:null,arch:s.am||{},bm:s.bmk||{},mask:{}};
  session.ord=(s.ord && typeof s.ord==='object') ? s.ord : {};
  Object.keys(s.mk||{}).forEach(i=>{ if(map[i]!==undefined) session.mask[map[i]]=s.mk[i]; });
  session.recallMiss={}; Object.keys(s.rm||{}).forEach(i=>{ if(map[i]!==undefined) session.recallMiss[map[i]]=1; });
  session.conf={}; Object.keys(s.cf||{}).forEach(i=>{ if(map[i]!==undefined) session.conf[map[i]]=s.cf[i]; }); session.src=s.src||null;
  session.rsn={}; Object.keys(s.rn||{}).forEach(i=>{ if(map[i]!==undefined) session.rsn[map[i]]=s.rn[i]; });   // build index-88: reasons picked during Practice
  session.cfOn = (s.co===undefined) ? anOn('cm') : !!s.co; session.lim = s.lm||0; session.ql = s.ql||0; session.tsk = {}; (s.tk||[]).forEach(i=>{ const j=map[i]; session.tsk[j!==undefined?j:i]=1; });
  session.pc=s.pc||null; session.pv={}; (s.pv||[]).forEach(i=>{ const j=map[i]; if(j!==undefined) session.pv[j]=1; });
  session.rd=s.rd||null; session.rdOf={}; Object.keys(s.ro||{}).forEach(i=>{ if(map[i]!==undefined) session.rdOf[map[i]]=s.ro[i]; }); if(session.rd){ const m=session.rd.m, el=s.elapsed||0;
    if(s.rc===undefined){ const c=Math.min(m.length-1, el<m[0] ? 0 : (el<m[0]+(m[1]||0) ? 1 : 2)); session.rc=c; session.ra=[0,m[0],m[0]+(m[1]||0)].slice(0,c+1); }   // a test saved before rounds were manual
    else { session.rc=s.rc; session.ra=s.ra||[0]; }
    session.rdWarn=s.rw||{}; }
  session.rdShown=session.rd?rdCur():0;
  session.pendFlag={}; (s.pf||[]).forEach(id=>{ const q=byId.get(id); if(q){ if(!q.flagged){ q.flagged=true; srOnFlag(q,true); } session.pendFlag[id]=1; } });   // flags raised during the test but not yet saved online
  session.liveFlag={}; (s.lf||[]).forEach(id=>{ session.liveFlag[id]=1; });
  Object.keys(s.qt||{}).forEach(i=>{ if(map[i]!==undefined) session.qt[map[i]]=s.qt[i]; }); qResume();   // time spent away is not counted
  switchTab('test');
  document.getElementById('testIdle').style.display='none';
  document.getElementById('testResults').style.display='none';
  document.getElementById('testRunning').style.display='block';
  document.getElementById('footerBar').style.display='flex';
  renderRunning(); updateFooter();
  if(timerInt) clearInterval(timerInt);
  timerInt=setInterval(updateFooter,1000);
  saveSession(); showToast('Test resumed','success');
}
document.addEventListener('visibilitychange',()=>{ if(document.hidden) saveSession(); });
window.addEventListener('pagehide',saveSession);
/* ===== Backup reminder: after 2 days without a backup (and changes since), a banner appears. It can be dismissed for a day or switched off for good;
   the "Last backup" line in the Questions tab always stays. ===== */
const REMIND_AFTER = 2*864e5, REMIND_AFTER_MANUAL = 864e5;
/* Two kinds of user. "Silent": a folder (with permission) or Google Drive is chosen, so backups happen by themselves ~8 s after a change
   and never bother anyone. Everyone else has to tap/download: they get at most about one backup a day plus a once-a-day nudge that
   also recommends choosing where to save. */
function silentBackupReady(){ return (backupTarget==='drive' && driveState.connected) || (!!backupDirHandle && folderPerm==='granted'); }
function canChooseLocation(){ return canPickFolder() || driveReady(); }
function lastBackupMs(){ return Date.parse(settings.lastBackupAt||'') || 0; }
function backupSince(){ let b=loadLS('gc_since',0); if(!b){ b=Date.now(); saveLS('gc_since',b); } return b; }
function backupOverdue(){
  if(!bank.length && !history.length) return false;
  const lb=Math.max(lastBackupMs(), loadLS('gc_lastdl',0));                 // an automatic download counts as "just tried" for reminders (not as a confirmed backup)
  if(lb && loadLS('gc_lastchg',0) <= lb) return false;                     // nothing new since the last backup
  return Date.now()-Math.max(lb, backupSince()) > (silentBackupReady() ? REMIND_AFTER : REMIND_AFTER_MANUAL);   // manual-backup users: reminded after a day
}
function ageText(ms){ const d=Math.floor(ms/864e5); if(d>=1) return d+' day'+(d===1?'':'s')+' ago'; const h=Math.floor(ms/36e5); return h>=1 ? h+' hour'+(h===1?'':'s')+' ago' : 'just now'; }
function updateBackupStatus(){
  const el=document.getElementById('bkStatus'); if(!el) return;
  const lb=lastBackupMs(), od=backupOverdue();
  el.style.color = od ? 'var(--warn)' : '';
  el.style.fontWeight = od ? '600' : '';
  if(!bank.length && !history.length){ el.textContent=''; return; }
  el.textContent = (od?'⚠️ ':'🛟 ') + (lb ? 'Last backup: '+fmtStamp(lb) : 'No backup yet') + (od ? ' — please back up your data' : '');
}
/* Weekly tip for people who have not chosen where backups go (no folder, no Google Drive): one short note, closable, shown at most once a week.
   Skipped while the backup reminder is showing, and for people with nothing saved yet or whose browser can't pick a folder or use Drive. */
function checkLocationNote(){
  return;   // the weekly backup-location tip was removed
  const n=document.getElementById('locNote'); if(!n) return;
  const bk=document.getElementById('bkBanner');
  const want = (bank.length || history.length) && !backupDirHandle && !(backupTarget==='drive' && driveState.connected)
    && canChooseLocation() && Date.now() > loadLS('gc_loc_next',0) && !(bk && bk.style.display==='flex');
  if(!want){ if(n.dataset.shown==='1' && bk && bk.style.display==='flex'){ n.dataset.shown=''; } n.style.display='none'; return; }   // hidden (not snoozed) while the backup reminder shows
  if(n.dataset.shown==='1') return;
  n.dataset.shown='1'; n.className='locn'; n.style.display='flex';
  n.innerHTML='<span class="lt">💡 Tip: choose where to save your backup and it will happen automatically.</span><button class="secondary" id="locGo">Choose</button><button class="lx" id="locX" aria-label="Close" title="Close">✕</button>';
  const done=()=>{ saveLS('gc_loc_next',Date.now()+7*864e5); n.dataset.shown=''; n.style.display='none'; };   // asks again in a week
  document.getElementById('locGo').onclick=()=>{ done(); openStorage(); };
  document.getElementById('locX').onclick=done;
}
function checkBackupReminder(){ checkBackupReminderCore(); checkLocationNote(); }
function checkBackupReminderCore(){
  updateBackupStatus();
  const b=document.getElementById('bkBanner'); if(!b) return;
  /* Google Drive chosen, but its sign-in ran out and quiet renewal did not work: ask for ONE tap, at most once a day */
  if(backupTarget==='drive' && driveState.connected && driveAuthLost){
    if(b.dataset.drv==='1' && b.style.display==='flex') return;
    if(Date.now()-loadLS('gc_drive_ask',0) >= 864e5){
      saveLS('gc_drive_ask',Date.now()); b.dataset.drv='1'; b.className='bkb'; b.style.display='flex';
      b.innerHTML='<span class="bkt">Google Drive backup is paused. One tap to reconnect and carry on.</span><span class="bkbtns"><button class="primary" id="bkGo">Reconnect</button><button class="secondary" id="bkLater">Later</button></span>';
      document.getElementById('bkGo').onclick=async()=>{ b.style.display='none'; b.dataset.drv='0'; await driveSignIn(); checkBackupReminder(); };
      document.getElementById('bkLater').onclick=()=>{ b.style.display='none'; b.dataset.drv='0'; };
      return;
    }
    b.style.display='none'; return;
  }
  if(b.dataset.drv==='1'){ b.dataset.drv='0'; b.style.display='none'; }
  /* Signed in with Google = every change is already saved to the cloud automatically, so there is nothing to remind about.
     Not signed in (and no folder/Drive set up) = the data lives only in this browser, so the one nudge is: sign in once. */
  if(syncAccount){ b.style.display='none'; return; }
  { const u=(typeof firebase!=='undefined'&&firebase.auth)?firebase.auth().currentUser:null;
    if(u && u.isAnonymous && !silentBackupReady() && (bank.length||history.length)){
      const due = Date.now()-loadLS('gc_nudge_at',0) >= 7*864e5;   // shown once a week
      if(b.dataset.nudge==='1' && b.style.display==='flex') return;
      if(!due){ b.style.display='none'; return; }
      saveLS('gc_nudge_at',Date.now()); b.dataset.nudge='1';
      b.className='bkb'; b.style.display='flex';
      b.innerHTML='<span class="bkt">Your data is only on this device.</span><span class="bkbtns"><button class="primary" id="bkGo">Sign in with Google</button><button class="secondary" id="bkLater">Not now</button></span>';
      document.getElementById('bkGo').onclick=async()=>{ b.style.display='none'; b.dataset.nudge='0'; await googleSyncSignIn(); checkBackupReminder(); };
      document.getElementById('bkLater').onclick=()=>{ b.style.display='none'; b.dataset.nudge='0'; };
      return; } }
  const show = backupOverdue() && !loadLS('gc_rem_off',false) && Date.now() > loadLS('gc_rem_snooze',0);
  if(!show){ b.style.display='none'; return; }
  if(b.style.display==='flex') return;
  const lb=lastBackupMs();
  b.className='bkb'; b.style.display='flex';
  const needAllow = !silentBackupReady() && !!backupDirHandle, canSet = needAllow;
  b.innerHTML='<span class="bkt">'+(lb ? 'Your last backup was '+ageText(Date.now()-lb)+'.' : 'You have not backed up your data yet.')+' Back up so nothing is lost if browser data is cleared.'
    +(needAllow ? ' Allow your backup folder to make backups automatic.' : '')+'</span>'
    +'<button class="primary" id="bkGo">Back up now</button>'
    +(canSet ? '<button class="secondary" id="bkSet">Allow folder</button>' : '')
    +'<button class="secondary" id="bkLater">Not now</button><button class="secondary" id="bkOff">Never show again</button>';
  document.getElementById('bkGo').onclick=async()=>{ b.style.display='none'; await performBackup('manual'); checkBackupReminder(); };
  const setBtn=document.getElementById('bkSet'); if(setBtn) setBtn.onclick=async()=>{ b.style.display='none'; if(needAllow){ await allowFolder(); checkBackupReminder(); } else openStorage(); };
  document.getElementById('bkLater').onclick=()=>{ saveLS('gc_rem_snooze',Date.now()+864e5); b.style.display='none'; };   // asks again after a day
  document.getElementById('bkOff').onclick=()=>{ saveLS('gc_rem_off',true); settings.remOff=true; prefPersist(); b.style.display='none'; };
}
setInterval(checkBackupReminder, 30*60*1000);
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) checkBackupReminder(); });

/* ===== Enter / Next moves to the next box (computer keyboard, and the Next key on Android/iPad keyboards) =====
   Enter in a one-line box jumps to the next visible box in the same card or dialog; Shift+Enter goes back. In the last box it closes the
   keyboard. Multi-line boxes keep Enter for a new line, buttons and checkboxes keep their own behaviour, and a box that already handles
   Enter itself (Subject/Topic suggestions) is left alone. On Android the key is labelled "Next" (or "Done" on the last box). */
const ENTER_FIELDS='input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=range]):not([type=color]), textarea, select';
function enterFieldsFor(el){
  const scope = el.closest('.card, [role=dialog], .modal, .sheet, #storageSheet, #editBox') || document.body;
  return [...scope.querySelectorAll(ENTER_FIELDS)].filter(f=>!f.disabled && !f.readOnly && f.getClientRects().length && getComputedStyle(f).visibility!=='hidden');
}
document.addEventListener('keydown', e=>{
  if(e.key!=='Enter' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
  const el=e.target; if(!el || !el.matches || !el.matches('input, select') || !el.matches(ENTER_FIELDS)) return;
  const list=enterFieldsFor(el), i=list.indexOf(el); if(i<0) return;
  const to = e.shiftKey ? list[i-1] : list[i+1];
  e.preventDefault();
  if(to){ to.focus(); if(to.select && to.tagName==='INPUT' && !/^(date|number)$/.test(to.type)) try{ to.select(); }catch(x){} if(to.scrollIntoView) to.scrollIntoView({block:'nearest'}); }
  else if(!e.shiftKey) el.blur();
});
let _ehT=null;
function hintFor(el){
  if(!el.matches(ENTER_FIELDS) || el.tagName==='SELECT') return;
  const list=enterFieldsFor(el), i=list.indexOf(el);
  if(i<0) return;   // not visible right now: its label is set when it appears
  el.setAttribute('enterkeyhint', i===list.length-1 ? 'done' : 'next');
}
function applyEnterHints(){ document.querySelectorAll('input').forEach(hintFor); }
function scheduleEnterHints(){ clearTimeout(_ehT); _ehT=setTimeout(applyEnterHints,250); }
new MutationObserver(scheduleEnterHints).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class']});   // also when a tab or section is shown
document.addEventListener('focusin', e=>{ if(e.target && e.target.matches && e.target.matches('input')){ hintFor(e.target); scheduleEnterHints(); } });
scheduleEnterHints();

/* ===== Suggestions for Subject / Topic (replaces the browser's own list, which made the cursor jump on iPad) ===== */
function attachSuggest(inputId, getList, nextId){
  const inp=document.getElementById(inputId); if(!inp || inp.dataset.sg) return;
  inp.dataset.sg='1'; inp.removeAttribute('list'); inp.setAttribute('autocomplete','off');
  const wrap=document.createElement('div'); wrap.className='sgw'; inp.parentNode.insertBefore(wrap,inp); wrap.appendChild(inp);
  const box=document.createElement('div'); box.className='sgl'; box.style.display='none'; wrap.appendChild(box);
  const hide=()=>{ box.style.display='none'; };
  const show=()=>{
    const v=inp.value.trim().toLowerCase();
    let items=getList().filter(x=>x.toLowerCase()!==v && (!v || x.toLowerCase().includes(v)));
    items.sort((a,b)=>(b.toLowerCase().startsWith(v)-a.toLowerCase().startsWith(v)) || a.localeCompare(b));
    items=items.slice(0,6);
    box.textContent='';                                      // only the list is redrawn, never the input, so the cursor stays put
    if(!items.length){ hide(); return; }
    items.forEach(x=>{ const d=document.createElement('div'); d.textContent=x;
      d.addEventListener('pointerdown',e=>{ e.preventDefault(); inp.value=x; hide(); inp.dispatchEvent(new Event('change',{bubbles:true})); });   // preventDefault keeps focus in the input
      d.addEventListener('mousedown',e=>e.preventDefault());
      box.appendChild(d); });
    box.style.display='block';
  };
  inp.addEventListener('input',show); inp.addEventListener('focus',show);
  inp.addEventListener('blur',()=>setTimeout(hide,150));
  inp.addEventListener('keydown',e=>{
    if(e.key==='Escape') hide();
    else if(e.key==='Enter'){ e.preventDefault(); hide(); if(nextId){ const n=document.getElementById(nextId); if(n) n.focus(); } }
  });
}
function initSuggest(){
  const uniq=a=>[...new Set(a.filter(Boolean))].sort((x,y)=>x.localeCompare(y));
  attachSuggest('batchSubj',()=>uniq(bank.map(q=>q.subject).concat(pyqSubjects(), Object.keys(settings.myTopics||{}))), 'batchTopic');
  attachSuggest('batchTopic',()=>{
    const s=(document.getElementById('batchSubj').value||'').trim().toLowerCase();
    const inSubj=s ? bank.filter(q=>(q.subject||'').toLowerCase()===s) : [];
    return uniq((inSubj.length ? inSubj : bank).map(q=>q.topic).concat(chapterTopicsFor(s), myTopicsFor(s)));
  }, null);
  ['batchSubj','batchTopic'].forEach(id=>{ const el=document.getElementById(id); if(el) ['input','change'].forEach(ev=>el.addEventListener(ev,onBatchTag)); });
  try{ coversInit(); }catch(e){}
  ['pdfFrom','pdfTo'].forEach(id=>{ const el=document.getElementById(id); if(el) el.addEventListener('input',()=>{ pdfAuto=false; pdfResume=null; const st=document.getElementById('pdfStatus'); if(st && /pages|page range|PDF/.test(st.textContent) && pickedPdf) st.textContent=''; }); });
  syncPdfUi();
}
/* Long review lists: a floating button appears while the Save button is below the screen and scrolls to it. */
function updateSaveFab(){
  const f=document.getElementById('saveFab'), pc=document.getElementById('previewCard'), row=document.getElementById('saveRow'), scr=document.getElementById('screen-bank');
  if(!f) return;
  let show=false;
  if(pc && row && scr && pc.style.display!=='none' && scr.classList.contains('active')) show = row.getBoundingClientRect().top > window.innerHeight - 60;
  f.style.display = show ? 'flex' : 'none';
}
function jumpToSave(){ const row=document.getElementById('saveRow'); if(row) row.scrollIntoView({behavior:'smooth',block:'center'}); }   // stops with the Save button in the middle of the screen
(function(){
  let t=null; const soon=()=>{ if(t) return; t=requestAnimationFrame(()=>{ t=null; updateSaveFab(); }); };
  window.addEventListener('scroll',soon,{passive:true}); window.addEventListener('resize',soon);
  window.addEventListener('load',()=>{
    const mo=new MutationObserver(soon), pc=document.getElementById('previewCard'), pl=document.getElementById('previewList');
    if(pc) mo.observe(pc,{attributes:true,attributeFilter:['style']}); if(pl) mo.observe(pl,{childList:true});
  });
})();
/* Inline status lines (PDF reading, parsing, backup) get a ✕ that appears whenever there is a message. */
function addStatusClose(id){
  const el=document.getElementById(id); if(!el || el.dataset.xc) return; el.dataset.xc='1';
  const b=document.createElement('button'); b.type='button'; b.className='stx'; b.textContent='✕'; b.setAttribute('aria-label','Dismiss message'); b.style.display='none';
  b.onclick=()=>{ el.textContent=''; b.style.display='none'; };
  el.insertAdjacentElement('afterend',b);
  const sync=()=>{ b.style.display = el.textContent.trim() ? 'inline-block' : 'none'; };
  new MutationObserver(sync).observe(el,{childList:true,characterData:true,subtree:true}); sync();
}
/* ===== Notes: written by the student, tied to a subject or topic, tagged, backed up and merged like everything else ===== */
const RECALL_ICON='<svg class="nsvg" aria-hidden="true"><use href="#ico-recall"/></svg>';
const LINE_ICON=n=>'<svg class="bico" aria-hidden="true"><use href="#ico-'+n+'"/></svg>';
function flagInner(on){ return '<svg class="bico flg" aria-hidden="true"><use href="#ico-flag"/></svg><span>'+(on?'Flagged':'Flag')+'</span>'; }
const NOTE_ICON='<svg class="nsvg" aria-hidden="true"><use href="#ico-notes"/></svg>';
const NOTE_TAGS={'Weak area':'#c0392b','To revise':'#d68910','Remember':'#2e86c1','Mistake pattern':'#8e44ad','Tip':'#229954'};
let notes=[], notesCtx=null, panelOpts=[];
let draftTags=[], tagInputOpen=false, tagLeft=[];
const TAG_PAL=['#16a085','#2980b9','#c0392b','#8e44ad','#d35400','#27ae60','#7f8c8d','#b9770e'];
function tagColor(t){ if(NOTE_TAGS[t]) return NOTE_TAGS[t]; let h=0; for(const c of t) h=(h*31+c.charCodeAt(0))>>>0; return TAG_PAL[h%TAG_PAL.length]; }
function allTagChoices(){ return [...Object.keys(NOTE_TAGS), ...(Array.isArray(settings.customTags)?settings.customTags:[])]; }
function noteTagsOf(n){ return Array.isArray(n.tags) ? n.tags : (n.tag ? [n.tag] : []); }
function addDraftTag(t){
  t=String(t||'').trim().replace(/\s+/g,' ').slice(0,20); if(!t) return;
  const ex=allTagChoices().find(x=>x.toLowerCase()===t.toLowerCase());
  if(ex) t=ex; else { settings.customTags=[...(Array.isArray(settings.customTags)?settings.customTags:[]),t].slice(-20); persistSettings(); }   // a new custom tag is remembered for next time
  if(!draftTags.includes(t) && draftTags.length<5) draftTags.push(t);
  tagInputOpen=false; drawTagUi();
}
function drawTagUi(){
  const a=document.getElementById('ntagArea'), p=document.getElementById('ntagPick'); if(!a||!p) return;
  a.innerHTML=draftTags.map((t,i)=>'<span class="ntag nb" style="background:'+tagColor(t)+'">'+escH(t)+'<button type="button" class="nbx" data-rm="'+i+'" aria-label="Remove tag '+escH(t)+'">\u00d7</button></span>').join('');
  a.style.display=draftTags.length?'flex':'none';
  tagLeft=allTagChoices().filter(t=>!draftTags.includes(t));
  p.innerHTML = draftTags.length>=5 ? ''
    : tagLeft.map((t,i)=>'<button type="button" class="ntp" data-add="'+i+'">+ '+escH(t)+'</button>').join('')
      + (tagInputOpen ? '<span class="ntp ntpin"><input id="ntagNew" maxlength="20" placeholder="New tag" autocomplete="off"><button type="button" data-ok="1">Add</button></span>' : '<button type="button" class="ntp" data-new="1">+ New tag</button>');
  a.onclick=e=>{ const b=e.target.closest('[data-rm]'); if(!b) return; draftTags.splice(+b.dataset.rm,1); drawTagUi(); };
  p.onclick=e=>{ const b=e.target.closest('button'); if(!b) return;
    if(b.dataset.add!==undefined) addDraftTag(tagLeft[+b.dataset.add]);
    else if(b.dataset.new){ tagInputOpen=true; drawTagUi(); const i=document.getElementById('ntagNew'); if(i) i.focus(); }
    else if(b.dataset.ok){ addDraftTag((document.getElementById('ntagNew')||{}).value); } };
  const inp=document.getElementById('ntagNew'); if(inp) inp.onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); addDraftTag(inp.value); } };
}
function validNote(n){ return !!n && typeof n==='object' && typeof n.id==='string' && n.id.length<=60 && typeof n.subject==='string' && n.subject.length<=300 && (n.topic==null || (typeof n.topic==='string' && n.topic.length<=300)) && (Object.prototype.hasOwnProperty.call(NOTE_TAGS,n.tag) || (Array.isArray(n.tags) && n.tags.length<=5 && n.tags.every(t=>typeof t==='string' && t.length>0 && t.length<=20))) && typeof n.text==='string' && n.text.length<=2000 && typeof n.u==='number'; }
/* ===== Notes in the online account: kept in meta/notes1, notes2 ... (80 notes per document) and merged by edit time, so every device ends up with the same notes ===== */
const NOTE_CHUNK=80;
let _nBusy=false, _nAgain=false, _nTimer=null;
function notesCloudOn(){ return !!(dbNS && fbUid && typeof firebase!=='undefined' && firebase.firestore); }
function notesCloudSoon(ms){ if(!notesCloudOn()) return; clearTimeout(_nTimer); _nTimer=setTimeout(()=>{ notesCloudSync().catch(()=>{}); }, ms||2500); }
async function notesCloudSync(){
  if(!notesCloudOn()) return false;
  if(_nBusy){ _nAgain=true; return false; }
  _nBusy=true; let ok=false;
  try{
    do{
      _nAgain=false;
      const remote=[]; let rc=0;
      for(let i=1;i<=60;i++){ const d=await dbNS.doc('meta/notes'+i).get(); if(!d.exists) break; rc=i; const it=(d.data()||{}).items; if(Array.isArray(it)) remote.push(...it); }
      const cut=Date.now()-90*864e5, rmap=new Map(), bad=[];
      remote.forEach(r=>{ if(validNote(r)){ if(!(r.del && r.u<cut)) rmap.set(r.id,r); } else bad.push(r); });
      const nm=new Map(notes.map(n=>[n.id,n])); let pulled=false, push=false;
      rmap.forEach((r,id)=>{ if(r.u>CLK) CLK=r.u; const l=nm.get(id); if(!l || r.u>l.u){ nm.set(id,r); pulled=true; } });
      nm.forEach((n,id)=>{ const r=rmap.get(id); if(!r || n.u>r.u) push=true; });
      if(rc>0 && remote.length!==rmap.size+bad.length) push=true;
      if(pulled){ notes=[...nm.values()]; await saveLocal('gc_notes',notes); saveLS('gc_clk',CLK); refreshNotesBtn(); try{ refreshNotesFab(); }catch(e){} try{ renderBank(); }catch(e){} }
      if(push){
        const all=[...nm.values()].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).concat(bad), k=Math.max(1,Math.ceil(all.length/NOTE_CHUNK));
        for(let i=0;i<k;i++) await dbNS.doc('meta/notes'+(i+1)).set({items:JSON.parse(JSON.stringify(all.slice(i*NOTE_CHUNK,(i+1)*NOTE_CHUNK))),u:firebase.firestore.FieldValue.serverTimestamp()});
        for(let i=k+1;i<=rc;i++) await dbNS.doc('meta/notes'+i).delete();
      }
    }while(_nAgain);
    ok=true;
  }catch(e){ console.warn('Notes sync',e); }
  _nBusy=false; return ok;
}
function saveNotes(sched){
  const cut=Date.now()-90*864e5; notes=notes.filter(n=>!n.del || n.u>cut);
  saveLocal('gc_notes',notes); if(sched!==false) scheduleBackup();
  refreshNotesBtn(); try{ refreshNotesFab(); }catch(e){} renderBank(); if(document.getElementById('notesPanel')) drawNotes();
  notesCloudSoon();
}
function notesForScopes(sc){ return notes.filter(n=>!n.del && sc.some(x=>n.subject===x.subject && (x.topic==null || n.topic==null || n.topic===x.topic))).sort((a,b)=>b.u-a.u); }
function testScopes(){
  if(testFilterSel===null) return [...new Set(liveBank().map(q=>q.subject||'General'))].map(s=>({subject:s,topic:null}));
  const out=[]; if(testMixFlagged) bank.forEach(q=>{ if(q.flagged) out.push({subject:q.subject||'General',topic:q.topic||'General'}); });
  Object.keys(testFilterSel).forEach(s=>{ const c=testFilterSel[s]; if(c==='all') out.push({subject:s,topic:null}); else if(c && c.forEach) c.forEach(t=>out.push({subject:s,topic:t})); });
  return out;
}
/* Notes belong to a subject: wherever the notes are opened from (a topic, a question, the test set-up), every note of that subject is reachable, so nothing written under another topic gets forgotten. */
function subjScopes(sc){ return [...new Set((sc||[]).map(x=>x.subject))].map(s=>({subject:s,topic:null})); }
function refreshNotesBtn(){ const el=document.getElementById('notesTestCount'); if(el) el.textContent=notesForScopes(subjScopes(testScopes())).length; }
function nIcon(s,t){
  const c=notes.filter(n=>!n.del && n.subject===s && (t==null || n.topic===t)).length;
  return c ? '<span class="nicon" onclick="event.stopPropagation();openNotes([{subject:\''+esc(s)+'\',topic:'+(t==null?'null':'\''+esc(t)+'\'')+'}])" title="'+c+' note'+(c===1?'':'s')+'">'+NOTE_ICON+'<span class="ncnt">'+c+'</span></span>' : '';
}
function scopeOptions(scopes){
  const out=[], seen=new Set(), add=(s,t)=>{ const k=s+'|||'+(t||''); if(!seen.has(k)){ seen.add(k); out.push({subject:s,topic:t}); } };
  scopes.forEach(sc=>{ if(sc.topic!=null) add(sc.subject,sc.topic); else { add(sc.subject,null); [...new Set(liveBank().filter(q=>(q.subject||'General')===sc.subject).map(q=>q.topic||'General'))].sort().forEach(t=>add(sc.subject,t)); } });
  return out;
}
function openTestNotes(){ const sc=testScopes(); if(!sc.length){ showToast('Choose at least one subject or topic first.','info'); return; } openNotes(sc); }
function openNotesAfterTest(){
  const sc=[], seen=new Set();
  ((session && session.questions) || []).forEach(q=>{ const s=q.subject||'General', t=q.topic||'General', k=s+'|||'+t; if(!seen.has(k)){ seen.add(k); sc.push({subject:s,topic:t}); } });
  openNotes(sc);
}
let noteEdit=null, noteDraft='', notesResume=false;
/* "My recall was wrong": shown after a question the student said they recalled (R) and then answered RIGHT. They tap it when what they had in mind was wrong
   and the options helped. It flags the question and counts as half a miss. */
function recallFabHtml(idx){
  if(!session || session.done || session.testMode!=='practice') return '';
  const q=session.questions[idx]; if(!q || !session.answers[idx] || session.answers[idx]!==q.correctKey || !session.mask || session.mask[idx]!=='rec') return '';
  const on=!!(session.recallMiss && session.recallMiss[idx]);
  return '<button type="button" id="recallFab" class="secondary explfab'+(on?' on':'')+'" onclick="toggleRecallMiss('+idx+')" title="My recall was wrong" aria-label="My recall was wrong. I used the options to get it right.">'+RECALL_ICON+'</button>';
}
function syncRecallFab(idx){
  const wrap=document.querySelector('#qc-'+idx+' .explwrap')||document.querySelector('.explwrap'); if(!wrap) return;
  const old=document.getElementById('recallFab'); if(old) old.remove();
  const h=recallFabHtml(idx); if(h) wrap.insertAdjacentHTML('beforeend',h);
}
function toggleRecallMiss(idx){
  if(!session || session.done || session.testMode!=='practice') return;
  const q=session.questions[idx];
  if(!q || !session.answers[idx] || session.answers[idx]!==q.correctKey || !session.mask || session.mask[idx]!=='rec') return;
  const rm=(session.recallMiss=session.recallMiss||{}), was=(session.recallWas=session.recallWas||{});
  if(rm[idx]){
    delete rm[idx];
    if(idx in was){ q.flagged=!!was[idx]; srOnFlag(q,q.flagged); delete was[idx]; if(!q.flagged && session.pendFlag) delete session.pendFlag[q.id]; }
    showToast('Mark removed.','info');
  } else {
    rm[idx]=1; was[idx]=!!q.flagged;
    if(!q.arch){ if(!q.flagged){ q.flagged=true; srOnFlag(q,true); (session.pendFlag=session.pendFlag||{})[q.id]=1; } (session.flagTouched=session.flagTouched||{})[q.id]=1; }   // saved online when the test ends
    showToast('Marked. The question is flagged and will come back sooner.','info');
  }
  const fb=document.getElementById('flagBtn'); if(fb){ fb.classList.toggle('on',!!q.flagged); fb.innerHTML=flagInner(q.flagged); }
  syncRecallFab(idx); saveSessionSoon();
}
function noteCountForQ(q){ return notesForScopes(subjScopes([{subject:q.subject||'General',topic:q.topic||'General'}])).length; }
function refreshNotesFab(){ const b=document.getElementById('notesFab'); if(!b||!session||session.done) return; const q=session.questions[session.currentIdx]; if(q) b.dataset.n=noteCountForQ(q); }
/* From a question: all the notes of its subject open here (the question's own topic first), so a note made under any topic can be added to or edited from any question of that subject. The test clock stops while the panel is open. */
function openQuestionNotes(idx, viaKey){
  if(!session || session.done || session.testMode==='exam') return;
  const q=session.questions[idx]; if(!q) return;
  if(!document.getElementById('notesPanel')){ const was=!!session.pausedAt; pauseTest(); notesResume=!was; }
  openNotes([{subject:q.subject||'General',topic:q.topic||'General'}],{addSubject:true,focus:!!viaKey});
}
function openNotes(scopes,opts){
  const pref=(scopes||[]).filter(x=>x.topic!=null);   // the topic(s) it was opened from: listed first and preselected when adding
  notesCtx={scopes:subjScopes(scopes), pref, addSubject:!!(opts&&opts.addSubject), focus:!!(opts&&opts.focus)}; noteEdit=null;
  let p=document.getElementById('notesPanel');
  if(!p){ noteDraft=''; p=document.createElement('div'); p.id='notesPanel'; p.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;overflow:auto;padding:12px;'; p.onclick=e=>{ if(e.target===p) closeNotes(); }; document.body.appendChild(p); }
  drawNotes();
}
function closeNotes(){
  if(!noteEdit){ try{ addNote(true); }catch(e){} }      // a note typed but not saved is saved when the panel is closed
  const p=document.getElementById('notesPanel'); if(p) p.remove();
  noteEdit=null; if(notesResume){ notesResume=false; try{ unpauseTest(); }catch(e){} }
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape' || !document.getElementById('notesPanel')) return;
  const t=document.getElementById('noteText'), te=document.getElementById('noteEditText');
  if(te){ if(document.activeElement&&document.activeElement.blur) document.activeElement.blur(); showToast('Save or cancel your edit first.','info'); return; }
  closeNotes();
});
function noteCount(){
  const t=document.getElementById('noteEditText'), l=document.getElementById('noteLeft'); if(!t||!l) return;
  const max=+t.maxLength; l.textContent = max<=0 ? 'This note is full (2000 characters). Start a new note for the rest.' : (max-t.value.length)+' characters left';
}
function drawNotes(){
  const p=document.getElementById('notesPanel'); if(!p || !notesCtx) return;
  const prev=document.getElementById('noteText'); if(prev) noteDraft=prev.value;
  { const ps=document.getElementById('noteScope'); if(ps && panelOpts && panelOpts[+ps.value]) notesCtx.sel=panelOpts[+ps.value]; }   // keep the topic chosen for a new note across redraws
  const sc=notesCtx.scopes, list=notesForScopes(sc), opts=scopeOptions(sc);
  if(notesCtx.pref && notesCtx.pref.length){ const rk=n=>notesCtx.pref.some(x=>x.subject===n.subject && x.topic===n.topic) ? 0 : (n.topic==null ? 1 : 2); list.sort((a,b)=>rk(a)-rk(b)); }   // stable: newest first inside each group
  if(notesCtx.addSubject) [...new Set(sc.map(x=>x.subject))].forEach(sj=>{ if(!opts.some(o=>o.subject===sj && o.topic==null)) opts.push({subject:sj,topic:null}); });
  panelOpts=opts;
  if(noteEdit && !list.some(n=>n.id===noteEdit.id)) noteEdit=null;
  const fd=t=>new Date(t).toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'});
  const meta=n=>noteTagsOf(n).map(t=>'<span class="ntag" style="background:'+tagColor(t)+';margin-right:4px;">'+escH(t)+'</span>').join('')+' <span class="muted" style="font-size:11px;">'+escH(n.subject+(n.topic?' › '+n.topic:''))+' · '+fd(n.at||n.u)+(n.ed?' · edited '+fd(n.ed):'')+'</span>';
  const card=n=>{
    const id=escH(n.id);
    if(noteEdit && noteEdit.id===n.id){
      const add=noteEdit.mode==='add', left=add?Math.max(0,2000-n.text.length-2):2000;
      return '<div class="hrow" style="align-items:flex-start;"><div style="min-width:0;flex:1;">'+meta(n)
        + (add ? '<div class="muted" style="font-size:12.5px;margin:6px 0;white-space:pre-wrap;word-break:break-word;">'+escH(n.text)+'</div>' : '')
        + '<div class="nbox">'+(add?'':'<div id="ntagArea"></div>')+'<textarea id="noteEditText" rows="'+(add?3:5)+'" maxlength="'+left+'" oninput="noteCount()" placeholder="'+(add?'Add more to this note…':'Edit your note')+'"></textarea></div>'
        + (add?'':'<div id="ntagPick"></div>')
        + '<div class="muted" id="noteLeft" style="font-size:11.5px;margin-top:4px;"></div>'
        + '<div class="row pair" style="margin-top:8px;"><button class="primary" onclick="noteEditSave()">Save</button><button class="secondary" onclick="noteEditCancel()">Cancel</button></div></div></div>';
    }
    return '<div class="hrow" style="align-items:flex-start;"><div style="min-width:0;flex:1;">'+meta(n)+'<div style="white-space:pre-wrap;margin-top:4px;word-break:break-word;">'+escH(n.text)+'</div>'
      + '<div class="row nacts"><button class="secondary sm" data-id="'+id+'" onclick="noteEditStart(this.dataset.id,\'edit\')">Edit</button></div></div>'
      + '<button class="del-x" data-id="'+id+'" onclick="deleteNote(this.dataset.id)" title="Delete note">🗑</button></div>';
  };
  p.innerHTML='<div class="card" style="max-width:640px;margin:0 auto;"><div class="row" style="justify-content:space-between;align-items:center;"><h3 style="margin:0;">'+NOTE_ICON+' Notes</h3><button class="secondary" onclick="closeNotes()">Close</button></div>'
    + (list.length ? list.map(card).join('') : '<p class="empty">No notes for this yet.</p>')
    + ((opts.length && !noteEdit) ? '<div style="margin-top:10px;"><select id="noteScope">'+opts.map((o,i)=>'<option value="'+i+'">'+escH(o.subject+(o.topic?' › '+o.topic:' (whole subject)'))+'</option>').join('')+'</select><div class="nbox"><div id="ntagArea"></div><textarea id="noteText" rows="4" maxlength="2000" placeholder="e.g. Too many Indus Valley sites wrong — revise the sites and where they are today"></textarea></div><div id="ntagPick"></div><div class="row" style="margin-top:6px;"><button class="primary" onclick="addNote()">Save note</button></div></div>' : '')
    + '</div>';
  const cur = noteEdit ? list.find(n=>n.id===noteEdit.id) : null;
  draftTags = (cur && noteEdit.mode==='edit') ? noteTagsOf(cur).slice() : []; tagInputOpen=false; drawTagUi();
  const nt=document.getElementById('noteText'); if(nt) nt.value=noteDraft;
  { const ns=document.getElementById('noteScope'), want=notesCtx.sel || (notesCtx.pref && notesCtx.pref[0]);
    if(ns && want){ const i=panelOpts.findIndex(o=>o.subject===want.subject && o.topic===want.topic); if(i>=0) ns.value=String(i); } }
  const et=document.getElementById('noteEditText'); if(et && cur && noteEdit.mode==='edit') et.value=cur.text;
  noteCount();
  setTimeout(()=>{ const f=et || (notesCtx && notesCtx.focus ? nt : null); if(!f) return; f.focus(); try{ f.setSelectionRange(f.value.length,f.value.length); }catch(e){} if(notesCtx) notesCtx.focus=false; },30);
}
function addNote(auto){      // auto = true when the panel is being closed with text still in the box
  const box=document.getElementById('noteText'), sc=document.getElementById('noteScope'); if(!box || !sc) return false;
  const t=(box.value||'').trim(), o=panelOpts[+sc.value];
  if(!t || !o){ if(auto!==true) showToast('Write something first.','info'); return false; }
  notes.push({id:'n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),subject:o.subject,topic:o.topic,tags:draftTags.slice(),text:t.slice(0,2000),at:new Date().toISOString(),u:tick()});
  box.value=''; noteDraft=''; draftTags=[];     // empty the box first: drawNotes() reads the box back into the draft, so it must already be empty
  saveNotes(); showToast('Note saved','success'); return true;
}
function noteEditStart(id,mode){ const t=document.getElementById('noteText'); if(t) noteDraft=t.value; noteEdit={id,mode}; drawNotes(); }
function noteEditCancel(){ noteEdit=null; drawNotes(); }
/* "Edit" changes the whole text and the tags (the cursor starts at the end, so adding more is just typing). The note is stamped newer, so it wins when devices sync. */
function noteEditSave(){
  const n=noteEdit && notes.find(x=>x.id===noteEdit.id && !x.del), box=document.getElementById('noteEditText');
  if(!n || !box){ noteEdit=null; drawNotes(); return; }
  const v=box.value.trim();
  if(noteEdit.mode==='add'){
    if(!v){ showToast('Write something to add first.','info'); return; }
    const joined=n.text.replace(/\s+$/,'')+'\n\n'+v;
    if(joined.length>2000){ showToast('This note is full (2000 characters). Start a new note for the rest.','info'); return; }
    n.text=joined;
  } else {
    if(!v){ showToast('A note cannot be empty. Use the bin to delete it.','info'); return; }
    n.text=v.slice(0,2000); n.tags=draftTags.slice(); delete n.tag;
  }
  n.u=tick(); n.ed=new Date().toISOString(); noteEdit=null; saveNotes(); showToast('Note updated','success');
}
function deleteNote(id){ const n=notes.find(x=>x.id===id); if(n){ n.del=true; n.text=''; n.u=tick(); saveNotes(); } }
/* ===== V4.1: import checks, per-question timestamps, merge-before-upload ===== */
const DEVICE = (()=>{ let d=loadLS('gc_dev',null); if(!d){ d='d'+Math.random().toString(36).slice(2,9); saveLS('gc_dev',d); } return d; })();
let CLK = loadLS('gc_clk',0);
function tick(){ CLK=Math.max(Date.now(),CLK+1); saveLS('gc_clk',CLK); return CLK; }   // never older than anything this device has already seen
const csig = q => (LEAN.has(q) && q.cs && !Object.prototype.hasOwnProperty.call(q,'text')) ? q.cs : fnv(JSON.stringify([q.text,q.options,q.correctKey,q.subject,q.topic,q.sourceTag||null,q.num||'',q.explanation||'']));
const ssig = q => (q.flagged?1:0)+','+(q.issue?1:0);
function stamp(q){ const c=csig(q), s=ssig(q); if(q.cs!==c){ q.cs=c; q.u=tick(); } if(q.ss!==s){ q.ss=s; q.s=tick(); } }
const BAD_HTML = /<\s*(script|iframe|object|embed|link|meta|style|svg|img)\b[^>]*>|<[^>]+\son\w+\s*=|javascript\s*:/i;
function checkBank(items){
  const errs=[], ids=new Set();
  if(!Array.isArray(items)) return ['the question list is missing or damaged'];
  items.forEach((q,i)=>{
    if(errs.length>=20) return;
    if(!q || typeof q!=='object' || Array.isArray(q)){ errs.push('Question '+(i+1)+': not a valid question record'); return; }
    const w='Question '+(i+1)+(q.num?' (#'+q.num+')':'')+': ';
    if(typeof q.text!=='string' || !q.text.trim()) errs.push(w+'question text is missing');
    else if(q.text.length>5000) errs.push(w+'question text is unusually long');
    const o=q.options;
    if(!Array.isArray(o) || o.length<2 || o.length>8) errs.push(w+'needs 2 to 8 options');
    else{
      const keys=new Set();
      o.forEach(x=>{
        if(!x || typeof x.key!=='string' || !x.key || typeof x.text!=='string' || x.text.length>2000) errs.push(w+'an option is malformed');
        else{ if(keys.has(x.key)) errs.push(w+'duplicate option "'+x.key+'"'); keys.add(x.key); }
      });
      if(typeof q.correctKey!=='string' || (q.correctKey!=='*' && !keys.has(q.correctKey))) errs.push(w+'the correct answer does not match any option');
    }
    ['subject','topic','sourceTag'].forEach(k=>{ if(q[k]!=null && (typeof q[k]!=='string' || q[k].length>300)) errs.push(w+k+' is invalid'); });
    if(q.id!==undefined){ if(typeof q.id!=='string' || ids.has(q.id)) errs.push(w+'duplicate or invalid id'); ids.add(q.id); }
    if(BAD_HTML.test(JSON.stringify([q.text,q.options,q.subject,q.topic,q.sourceTag]))) errs.push(w+'contains script-like or unsafe content');
  });
  return errs;
}
/* Pull in what another device changed. Per question: newer content stamp wins (the loser is kept in the conflict log),
   flags follow the newer state stamp, attempt counts take the higher value, history is combined, deletions win over older edits. */
/* Archive, attempt history and smart values from a flags.json record (positions 8, 9, 10 of progOf). Archive follows the newer flag stamp or higher attempt count; history and smart values follow the higher attempt count.
   A record with only 8 values (older backups) leaves them alone. */
function flagExtras(l,f,stampWins,attWins){
  if(!f || f.length<9) return false;
  let ch=false;
  if(stampWins || attWins){ if(f[8]){ if(l.arch!==f[8]){ l.arch=f[8]; ch=true; } } else if(l.arch){ delete l.arch; ch=true; } }
  if(attWins){
    if(f[9]) l.h=String(f[9]).split(';').map(e=>e.split(',').map(Number)); else delete l.h;
    if(f.length>10){ const x=f[10]||{}; SMART_KEYS.forEach(k=>{ if(x[k]) l[k]=x[k]; else delete l[k]; }); }
    ch=true;
  }
  return ch;
}
let SKIPPED_REMOTE='';
async function mergeRemote(sink,rman,known,base){
  const paths=Object.keys(rman.files).filter(p=>rman.files[p]!==known[p]);
  if(!paths.length) return;
  const rq=[], rh=[], rop=[]; let rf={}, rt={}, rn=[];
  await pool(paths, sink.par||3, async p=>{
    const d=JSON.parse(await sink.read(p));
    const k=pathKind(p);
    if(k==='q') rq.push(...d.items);
    else if(k==='flags') rf=d;
    else if(k==='deleted') rt=d;
    else if(k==='notes') rn=d;
    else if(k==='op') rop.push(d);
    else if(k==='h') rh.push(...d);
  });
  /* The files on Drive/the folder are checked record by record. A few bad or repeated records are skipped (they stay untouched here and
     are listed in the message); only a remote that is mostly bad is refused, since that means the backup itself is damaged. */
  { const good=[], byIdR=new Map(), why=[]; let bad=0;
    rq.forEach((r,i)=>{ const e=checkBank([r]); if(e.length){ bad++; if(why.length<3) why.push(e[0].replace(/^Question 1/,'Question #'+((r&&r.num)||(i+1)))); return; }
      const prev=byIdR.get(r.id); if(prev){ if((r.u||0)>(prev.u||0)) good[good.indexOf(prev)]=r, byIdR.set(r.id,r); return; }   // same id in two files: keep the newer
      byIdR.set(r.id,r); good.push(r); });
    if(bad && (bad>25 && bad>rq.length*0.3)){ const er=new Error('remote-invalid'); er.detail=bad+' of '+rq.length+' records: '+why.join('; '); throw er; }
    if(bad){ SKIPPED_REMOTE = bad+' question(s) on the backup were skipped because they look damaged ('+why[0]+')'; try{ logIssue('backup-remote-skipped', bad+' of '+rq.length+': '+why.join('; '), 'rs'+bad); }catch(e){} }
    rq.length=0; rq.push(...good); }
  if(bank.length){ try{ await idbSet('gc_premerge', await backupPayload(true)); }catch(e){} }   // safety copy of this device's data, kept on this device only (no longer uploaded: it was the whole bank on every merge)
  const byId=new Map(bank.map(q=>[q.id,q])), put=[], del=[], delQs=[]; let added=0, updated=0, clash=0;
  const seen=t=>{ if(t>CLK) CLK=t; };
  Object.keys(rt).forEach(id=>{ seen(rt[id]); if(!(tombs[id]>=rt[id])) tombs[id]=rt[id]; });
  const keep=x=>({text:x.text,options:x.options,correctKey:x.correctKey,subject:x.subject,topic:x.topic});
  /* Same question (text, options and answer) already here under a DIFFERENT id: do not add a second copy. Its progress and exam tags are folded
     into the copy that is already here. (The backup is then rewritten without the extra copy.) */
  const sigMap=new Map(); let skippedTwin=0;
  bank.forEach(q=>{ const k=qKey0(q); if(k && !sigMap.has(k)) sigMap.set(k,q); });
  const foldTwin=(l,n)=>{
    let ch=false;
    if((n.attemptCount||0)>(l.attemptCount||0)){ l.attemptCount=n.attemptCount; l.wc=n.wc||0; l.rs=n.rs||0; l.ls=n.ls||0; l.sr=srClean(n.sr); ch=true; }
    if(n.flagged && !l.flagged){ l.flagged=true; try{ if(!srClean(l.sr)) srOnFlag(l,true); }catch(e){} ch=true; }
    if(n.issue && !l.issue){ l.issue=true; ch=true; }
    const have=tagParts(l.sourceTag), low=new Set(have.map(x=>x.toLowerCase())), add=tagParts(n.sourceTag).filter(x=>!low.has(x.toLowerCase()));
    if(add.length){ l.sourceTag=have.concat(add).join(', '); ch=true; }
    if(!l.explanation && n.explanation){ l.explanation=n.explanation; ch=true; }
    if(ch) stamp(l);
    return ch;
  };
  if(LEAN_ACTIVE){   // questions that will be rewritten or compared word for word are loaded first
    const need=[];
    rq.forEach(r=>{ if(tombs[r.id]>=(r.u||0)) return; const l=byId.get(r.id);
      if(!l){ const sg=sigKey(r), tw=sg?sigMap.get(sg):null; if(tw && LEAN.has(tw)) need.push(tw); return; }
      if(LEAN.has(l) && ((r.u||0)>(l.u||0) || (csig(r)!==l.cs && (l.u||0)>base && (r.u||0)>base))) need.push(l); });
    if(need.length) await qHydrate(need);
    need.forEach(q=>NOEVICT.add(q));
  }
  rq.forEach(r=>{
    const f=rf[r.id]||[0,0,0,0]; seen(r.u||0); seen(f[3]||0);
    if(tombs[r.id]>=(r.u||0)) return;
    const l=byId.get(r.id);
    if(!l){
      const n={...r,flagged:!!f[0],issue:!!f[1],attemptCount:f[2]||0,s:f[3]||0,wc:f[4]||0,rs:f[5]||0,ls:f[6]||0,sr:srClean(f[7])}; n.cs=csig(n); n.ss=ssig(n); flagExtras(n,f,true,true);
      const sg=sigKey(n); let twin=sg ? sigMap.get(sg) : null;
      if(twin && LEAN.has(twin)) twin=null;   // could not be loaded to compare: keep the new one
      if(twin && importSig(twin)!==importSig(n)) twin=null;
      if(twin){ skippedTwin++; if(foldTwin(twin,n)) put.push(twin); return; }
      bank.push(n); byId.set(n.id,n); put.push(n); added++; if(sg) sigMap.set(sg,n); return; }
    let ch=false;
    if(csig(r)!==l.cs && (l.u||0)>base && (r.u||0)>base){ conflicts.push({id:l.id,lost:keep((r.u||0)>(l.u||0)?l:r),at:new Date().toISOString(),dev:DEVICE}); clash++; }
    if((r.u||0)>(l.u||0)){ ['text','options','correctKey','subject','topic','sourceTag','num'].forEach(k=>{ l[k]=r[k]; }); l.u=r.u; l.cs=csig(l); ch=true; }
    const sw=(f[3]||0)>(l.s||0), aw=(f[2]||0)>(l.attemptCount||0);
    if(sw){ l.flagged=!!f[0]; l.issue=!!f[1]; l.s=f[3]; l.ss=ssig(l); if((f[2]||0)>=(l.attemptCount||0)) l.sr=srClean(f[7]); ch=true; }
    if(aw){ l.attemptCount=f[2]; l.wc=f[4]||0; l.rs=f[5]||0; l.ls=f[6]||0; l.sr=srClean(f[7]); ch=true; }
    if(flagExtras(l,f,sw,aw)) ch=true;
    if(ch){ put.push(l); updated++; }
  });
  { const inRq=new Set(rq.map(r=>r.id));   // flags & attempt counts live in flags.json: apply them to questions whose content file was unchanged too
    bank.forEach(l=>{ if(inRq.has(l.id)) return; const f=rf[l.id]; if(!f) return; let ch=false; seen(f[3]||0);
      const sw=(f[3]||0)>(l.s||0), aw=(f[2]||0)>(l.attemptCount||0);
      if(sw){ l.flagged=!!f[0]; l.issue=!!f[1]; l.s=f[3]; l.ss=ssig(l); if((f[2]||0)>=(l.attemptCount||0)) l.sr=srClean(f[7]); ch=true; }
      if(aw){ l.attemptCount=f[2]; l.wc=f[4]||0; l.rs=f[5]||0; l.ls=f[6]||0; l.sr=srClean(f[7]); ch=true; }
      if(flagExtras(l,f,sw,aw)) ch=true;
      if(ch){ put.push(l); updated++; } }); }
  bank=bank.filter(q=>{ if(tombs[q.id]>=(q.u||0)){ del.push(q.id); delQs.push(q); return false; } return true; });
  const hk=h=>[h.date,h.mode,h.total,h.correct].join('|'), have=new Set(history.map(hk)), newH=[];
  rh.forEach(h=>{ if(!have.has(hk(h))){ history.push(h); newH.push(h); have.add(hk(h)); } });
  if(rop.length){ try{ await opRestoreItems(rop); }catch(e){ try{ logIssue('backup-onepager-merge-failed', errBrief(e), 'omf'); }catch(x){} } }   // one-pagers from the other device: the newer one is kept
  if(Array.isArray(rn)){ const nm=new Map(notes.map(n=>[n.id,n])); rn.filter(validNote).forEach(r=>{ seen(r.u); const l=nm.get(r.id); if(!l||r.u>l.u) nm.set(r.id,r); }); notes=[...nm.values()]; await saveLocal('gc_notes',notes); }
  history.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  /* With an online account the merged questions belong in the online database. Writing the whole bank into the browser's localStorage (about 5 MB)
     is what produced "storage is full" once the bank grew to thousands of questions. */
  if(dbNS){
    put.forEach(q=>{ if(!q._batchId) assignBatch(q); markB(q._batchId); });
    delQs.forEach(q=>{ if(q._batchId) markB(q._batchId); });
    progForget(del);
    if(_dirtyB.size) await flushBatches();
    if(_dirtyP.size) await flushProgress();
    if(newH.length) await persistHistoryBulk(newH);
  } else if(useIdb){ put.forEach(q=>NOEVICT.add(q)); await idbQ(put,del); put.forEach(qSaved); } else saveLS('gc_bank',bank);
  if(!dbNS) await saveLocal('gc_history',history);   // with an online account the history lives in the online database
  await saveLocal('gc_tombs',tombs); await saveLocal('gc_conflicts',conflicts.slice(-200)); saveLS('gc_clk',CLK);
  if(added||updated||del.length||clash||skippedTwin){ showToast('Merged from '+(sink.par===3?'Drive':'the folder')+': +'+added+' new, '+updated+' updated, '+del.length+' removed'+(skippedTwin?' · '+skippedTwin+' repeated cop'+(skippedTwin===1?'y':'ies')+' not added':'')+(clash?' · '+clash+' conflict(s) saved to the conflict log':''),'info'); renderBank(); renderHistory(); }
}
async function runSync(sink,tkey){
  let man=null; try{ man=await idbGet('gc_man_'+tkey); }catch(e){}
  let known=(man&&man.files)||{}, rev=(man&&man.rev)||0, rman=null;
  let full = !man || man.layout!==LAYOUT || Date.now()-(settings.lastFullAt||0) > 7*864e5;   // a layout change forces one full pass that also removes old-named files
  try{ rman=JSON.parse(await sink.read('manifest.json')); }
  catch(e){   // "not there yet" is normal on a first backup. An index that exists but cannot be read or parsed (still syncing, damaged) must NOT be treated as "nobody else changed anything": that skipped the merge and overwrote the other device's newer files
    if(!(e && (e.name==='NotFoundError' || e.message==='missing'))){ const er=new Error('manifest-unreadable'); er.detail=errBrief(e); throw er; }
  }
  if(rman && rman.files && (!man || rman.rev!==man.rev)){   // another device synced since this one last did: merge first, upload second
    await mergeRemote(sink,rman,known,(man&&man.clk)||0); known=rman.files; rev=rman.rev||0; full=true;
  }
  const snap=[...dirty]; dirty.clear();
  try{
    const keys = full ? null : new Set(snap);
    const files={}, hs={}, allP=new Set(), put=(p,t)=>{ allP.add(p); const h=fnv(t); hs[p]=h; if(known[p]!==h) files[p]=t; };   // only the files that changed are kept in memory
    await buildFilesA(keys, put);
    { const mt=buildMeta(); Object.keys(mt).forEach(p=>put(p,mt[p])); }
    let opBad=false;   // one-pagers: one file each. If they cannot be read right now, their existing backup files are left alone (never removed because of a failed read)
    try{ const ob=await opBackupFiles(); Object.keys(ob.files).forEach(p=>put(p,ob.files[p])); ob.keep.forEach(p=>allP.add(p)); }
    catch(e){ opBad=true; try{ logIssue('backup-onepager-failed', errBrief(e), 'obf'); }catch(x){} }
    const dg = keyGids(keys);
    const inScope = p => oldPath(p) || p.startsWith('history - ') || (p.startsWith('onepager - ') && !opBad) || (dg ? (p.startsWith('questions - ') && dg.has(gidOfPath(p))) : p.startsWith('questions - '));   // old sub-folder files are always cleared out
    const stale = Object.keys(known).filter(p=>!allP.has(p) && inScope(p));
    const todo = Object.keys(files);
    if(!todo.length && !stale.length && rman){ try{ await idbSet('gc_man_'+tkey,{...rman,clk:CLK,layout:LAYOUT}); }catch(e){} saveLocal('gc_dirty',[...dirty]); return 0; }
    let r2=null; try{ r2=JSON.parse(await sink.read('manifest.json')); }catch(e){}
    if((r2?r2.rev:0)!==(rman?rman.rev:0)) throw new Error('conflict');   // someone synced while we were preparing: start over
    const next={...known}; let n=0;
    await pool(todo, sink.par||3, async p=>{ await sink.write(p,files[p]); next[p]=hs[p]; n++; });
    for(const p of stale){ await sink.remove(p); delete next[p]; n++; }
    const nm={app:'test-maker',version:3,chunk:CHUNK,at:new Date().toISOString(),rev:rev+1,dev:DEVICE,clk:CLK,layout:LAYOUT,questions:bank.length,history:history.length,files:next};
    await sink.write('manifest.json', JSON.stringify(nm));
    try{ await idbSet('gc_man_'+tkey, nm); }catch(e){}
    if(full && sink.cleanup && (Object.keys(known).some(oldPath) || man&&man.layout<LAYOUT)){ try{ await sink.cleanup(OLD_DIRS); }catch(e){} }   // the flat files are safely written: remove the now-empty old sub-folders
    if(full) settings.lastFullAt = Date.now();
    saveLocal('gc_dirty',[...dirty]);
    return n;
  }catch(e){ snap.forEach(k=>dirty.add(k)); throw e; }
}
function folderSink(root){
  const split = path => { const a=('Test Maker Backups/'+path).split('/'); return [a.slice(0,-1), a[a.length-1]]; };
  const walk = async (parts,create)=>{ let d=root; for(const p of parts) d=await d.getDirectoryHandle(p,{create}); return d; };
  return { par:4,
    async write(path,text){ const [a,f]=split(path), d=await walk(a,true), w=await (await d.getFileHandle(f,{create:true})).createWritable(); await w.write(text); await w.close(); },
    async remove(path){ const [a,f]=split(path); try{ await (await walk(a,false)).removeEntry(f); }catch(e){} },
    async read(path){ const [a,f]=split(path), fh=await (await walk(a,false)).getFileHandle(f); return await (await fh.getFile()).text(); },
    async cleanup(names){ let r; try{ r=await root.getDirectoryHandle('Test Maker Backups'); }catch(e){ return; } for(const n of names){ try{ await r.removeEntry(n,{recursive:true}); }catch(e){} } }
  };
}
function driveSink(){
  const API='https://www.googleapis.com/drive/v3/files', UP='https://www.googleapis.com/upload/drive/v3/files', J={'Content-Type':'application/json'};
  const find = async (name,parent,isDir)=>{
    const q=encodeURIComponent("name='"+name.replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"' and '"+parent+"' in parents and trashed=false"+(isDir?" and mimeType='application/vnd.google-apps.folder'":''));
    const r=await driveApi(API+'?q='+q+'&fields=files(id)&pageSize=1'); if(!r.ok) throw new Error('drive '+r.status);
    const j=await r.json(); return (j.files&&j.files[0]) ? j.files[0].id : null;
  };
  let dq=Promise.resolve();   // folders are created one at a time so parallel uploads never create duplicates
  const dir = (parts,create)=>{ const p=dq.then(async()=>{
    await ensureDriveIds(); let id=driveState.folderId, key=''; driveState.dirs=driveState.dirs||{};
    for(const nm of parts){ key+='/'+nm; let c=driveState.dirs[key];
      if(!c){ c=await find(nm,id,true);
        if(!c && create){ const r=await driveApi(API+'?fields=id',{method:'POST',headers:J,body:JSON.stringify({name:nm,mimeType:'application/vnd.google-apps.folder',parents:[id]})}); if(!r.ok) throw new Error('drive '+r.status); c=(await r.json()).id; }
        if(!c) return null; driveState.dirs[key]=c; }
      id=c; }
    saveLS('gc_drive',driveState); return id; }); dq=p.catch(()=>{}); return p; };
  const idOf = async (path,create)=>{ driveState.files=driveState.files||{}; if(driveState.files[path]) return driveState.files[path];
    const a=path.split('/'), f=a.pop(), d=await dir(a,create); if(!d) return null;
    const id=await find(f,d,false); if(id) driveState.files[path]=id; return id; };
  return { par:3,
    async write(path,text,retried){
      const id=await idOf(path,true);
      if(!id){ const a=path.split('/'), f=a.pop(), d=await dir(a,true), b='tm_'+Math.random().toString(36).slice(2);
        const body='--'+b+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify({name:f,parents:[d],mimeType:'application/json'})+'\r\n--'+b+'\r\nContent-Type: application/json\r\n\r\n'+text+'\r\n--'+b+'--';
        const r=await driveApi(UP+'?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body}); if(!r.ok) throw new Error('drive '+r.status);
        driveState.files[path]=(await r.json()).id; saveLS('gc_drive',driveState); return; }
      const r=await driveApi(UP+'/'+id+'?uploadType=media&fields=id',{method:'PATCH',headers:J,body:text});
      if(r.status===404 && !retried){ delete driveState.files[path]; return this.write(path,text,true); }
      if(!r.ok) throw new Error('drive '+r.status);
    },
    async remove(path){ const id=await idOf(path,false); if(!id) return; await driveApi(API+'/'+id,{method:'PATCH',headers:J,body:JSON.stringify({trashed:true})}); delete driveState.files[path]; },
    async read(path){ const id=await idOf(path,false); if(!id) throw new Error('missing'); const r=await driveApi(API+'/'+id+'?alt=media'); if(!r.ok) throw new Error('drive '+r.status); return await r.text(); },
    async cleanup(names){   // old sub-folders go to Drive's Trash (recoverable)
      await ensureDriveIds();
      for(const n of names){ const id=await find(n, driveState.folderId, true); if(id) await driveApi(API+'/'+id,{method:'PATCH',headers:J,body:JSON.stringify({trashed:true})}); }
      driveState.dirs={}; driveState.files={}; saveLS('gc_drive',driveState);
    }
  };
}
async function restoreFromSink(sink,tkey){
  const man=JSON.parse(await sink.read('manifest.json')), items=[], hist=[], ops=[]; let flags={}, prog=null;
  await pool(Object.keys(man.files), sink.par||3, async p=>{
    const d=JSON.parse(await sink.read(p));
    const k=pathKind(p);
    if(k==='q') items.push(...d.items);
    else if(k==='flags') flags=d;
    else if(k==='deleted') tombs={...tombs,...d};
    else if(k==='notes') notes=Array.isArray(d)?d.filter(validNote):[];
    else if(k==='conflicts') conflicts=d;
    else if(k==='progress') prog=d;
    else if(k==='op') ops.push(d);
    else if(k==='h') hist.push(...d);
  });
  { const byId=new Map(); items.forEach(q=>{ const o=byId.get(q.id); if(!o || (q.u||0)>(o.u||0)) byId.set(q.id,q); }); items.length=0; byId.forEach(v=>items.push(v)); }
  items.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0); hist.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const errs=checkBank(items); if(errs.length){ const m='Restore blocked — the backup has '+errs.length+' problem(s): '+errs.slice(0,3).join('; '); notify(m,'error'); return; }
  const qs=items.map(q=>{ const f=flags[q.id]||[0,0,0,0], o={...q,flagged:!!f[0],issue:!!f[1],attemptCount:f[2]||0,wc:f[4]||0,rs:f[5]||0,ls:f[6]||0,sr:srClean(f[7]),u:q.u||0,s:f[3]||0}; flagExtras(o,f,true,true); o.cs=csig(o); o.ss=ssig(o); return o; });   // original IDs are kept
  qs.forEach(q=>bank.push(q)); await persistNewQuestions(qs);
  { const haveH = new Set(history.map(HK)), freshH = hist.filter(h=>!haveH.has(HK(h)) && !histIsDeleted(h)); freshH.forEach(h=>history.push(h)); await persistHistoryBulk(freshH); }
  if(prog){ settings=mergeRestoredSettings(prog, man.at); persistSettings(); try{ syncPrefsFromSettings(); }catch(e){} renderProgress(); }
  if(ops.length){ try{ await opRestoreItems(ops); }catch(e){ try{ logIssue('restore-onepager-failed', errBrief(e), 'orf'); }catch(x){} } }
  if(!dbNS){ try{ await idbSet('gc_man_'+tkey, man); }catch(e){} }
  dirty.clear(); saveLocal('gc_dirty',[]); saveLocal('gc_tombs',tombs); saveLocal('gc_conflicts',conflicts); saveLocal('gc_notes',notes); clearTimeout(bkTimer); clearTimeout(dTimer);
  const ok = qs.length===man.questions, m='Restored '+qs.length+' question(s) and '+hist.length+' history record(s)'+(ok?' ✓':' — expected '+man.questions+', some files may be missing');
  notify(m, ok?'success':'error'); showToast(m, ok?'success':'error'); renderBank(); renderHistory();
}
/* Restore reads the layered backup by itself (no file picking). Only into an empty bank so nothing is doubled. Older single-file (V3) backups still restore. */
async function restoreFromBackup(){
  const useDrive = backupTarget==='drive' && driveState.connected;
  if(!useDrive && !(backupDirHandle && await folderReady())){ document.getElementById('importFileInput').click(); return; }   // no folder or Drive: restore from a backup file
  if(bank.length || history.length){ showToast('Restore works only on an empty app. This one already has questions.','info'); return; }
  try{ await restoreFromSink(useDrive?driveSink():folderSink(backupDirHandle), useDrive?'drive':'folder'); }
  catch(e){
    try{
      let text=null;
      if(useDrive) text=await readBackupFromDrive();
      else { const root=await backupDirHandle.getDirectoryHandle('Test Maker Backups'); text=await (await (await root.getFileHandle('Test-Maker_backup.json')).getFile()).text(); }
      if(!text) throw new Error('none');
      await importFromText(text);
    }catch(e2){ if(e2 && e2.name!=='NotFoundError' && e2.message!=='none') logIssue('restore-failed', errBrief(e2), String(e2&&e2.name)+String(e2&&e2.message).slice(0,40)); showToast('No backup found there yet.','error'); }
  }
  refreshStorageSheet();
}
async function gzipBlob(text){ if(typeof CompressionStream==='undefined') return null; return await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob(); }
/* Manual "complete backup": one portable file (gzip-compressed where the browser supports it). */
/* "Last backup" must only change when a backup file was REALLY saved. saveBackupFile() returns 'saved' or 'cancelled':
   1. desktop Chrome/Edge: the Save dialog -- it only finishes once the file is written; cancelling = not saved.
   2. iPhone/iPad: the Share sheet (Save to Files) -- it only finishes when the person completes it; dismissing = not saved.
   3. anything else: a plain download cannot be confirmed by a web page, so the person is asked ("Did the file save?"). */
function isIOSDevice(){ return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1); }
function askFileSaved(name){
  return new Promise(res=>{
    const old=document.getElementById('bkAsk'); if(old) old.remove();
    const bar=document.createElement('div'); bar.id='bkAsk'; bar.className='bkb';
    bar.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:2000;border-top:1px solid var(--border);padding-bottom:calc(8px + env(safe-area-inset-bottom,0px));box-shadow:0 -2px 10px rgba(0,0,0,.25);';   // stays on screen wherever the page is scrolled
    bar.innerHTML='<span class="bkt">Did the backup file <b></b> save on this device? "Last backup" updates only when you confirm.</span><span class="bkbtns"><button class="primary" id="bkAskY">Yes, it saved</button><button class="secondary" id="bkAskN">No</button></span>';
    bar.querySelector('b').textContent=name;
    document.body.appendChild(bar);
    let t=null; const done=v=>{ clearTimeout(t); bar.remove(); res(v); };
    bar.querySelector('#bkAskY').onclick=()=>done(true); bar.querySelector('#bkAskN').onclick=()=>done(false);
    t=setTimeout(()=>done(false), 180000);   // no answer = not confirmed
  });
}
async function saveBackupFile(data, name){
  const blob = (data instanceof Blob) ? data : new Blob([data], {type:'application/json'});
  if('showSaveFilePicker' in window){
    try{
      const h = await window.showSaveFilePicker({suggestedName:name, types:[{description:'Test Maker backup', accept:{'application/octet-stream':[name.endsWith('.gz')?'.gz':'.json']}}]});
      const w = await h.createWritable(); await w.write(blob); await w.close(); return 'saved';
    }catch(e){ if(e && e.name==='AbortError') return 'cancelled'; /* other errors: try the next way */ }
  }
  if(isIOSDevice() && navigator.canShare && navigator.share){
    try{
      const f = new File([blob], name, {type: blob.type || 'application/octet-stream'});
      if(navigator.canShare({files:[f]})){ await navigator.share({files:[f], title:'Test Maker backup'}); return 'saved'; }
    }catch(e){ if(e && e.name==='AbortError') return 'cancelled'; }
  }
  triggerFileDownload(blob, name);
  return (await askFileSaved(name)) ? 'saved' : 'cancelled';
}
async function downloadFullBackup(){
  const text=await backupPayload(), day=new Date().toISOString().slice(0,10);
  if(inClaudeViewer()){
    try{ const dl=await claude.use('downloads'); await dl.save({filename:'Test-Maker_full_'+day+'.json',data:text}); saveLastBackup(); notify('','success'); }
    catch(e){ if(e && e.code==='declined') return; notify('Backup failed — could not save the file.','error'); }
    return;
  }
  try{
    let blob=null, name='Test-Maker_full_'+day+'.json';
    try{ blob=await gzipBlob(text); if(blob) name+='.gz'; }catch(e){ blob=null; }
    const res = await saveBackupFile(blob||text, name);
    if(res==='saved'){ saveLastBackup(); notify('','success'); }
    else showToast('The backup file was not saved, so "Last backup" was not updated.','info');
  }catch(e){ notify('Backup failed — could not create the file.','error'); }
}
/* No folder or Drive chosen (or the folder needs re-allowing): save a full backup file to the device's Downloads folder.
   Only after a finished test, saved questions, or right before a delete, and only if something changed since the last backup. */
function changedSinceBackup(){ return loadLS('gc_lastchg',0) > Math.max(Date.parse(settings.lastBackupAt||'')||0, loadLS('gc_lastdl',0)); }
async function autoDownloadBackup(trigger){
  try{
    if(inClaudeViewer() || (!bank.length && !history.length && !notes.length)) return false;
    if(!changedSinceBackup()) return false;                                             // nothing new since the last backup
    if(Date.now()-Math.max(lastBackupMs(), loadLS('gc_lastdl',0)) < 24*36e5) return false;   // no folder/Drive chosen: at most ONE automatic download per 24 hours, whatever the trigger (save, finished test or before a delete). "Back up now" always works.
    const text=await backupPayload(), d=new Date(), pad=n=>String(n).padStart(2,'0');
    let name='Test-Maker_backup.json', blob=null;   // same name every time (a folder or Google Drive replaces the file in place; a plain download can only be renamed by the browser)
    try{ blob=await gzipBlob(text); if(blob) name+='.gz'; }catch(e){ blob=null; }
    triggerFileDownload(blob||text, name);
    saveLS('gc_lastdl', Date.now());   // an automatic download can't be confirmed, so it is NOT shown as "Last backup" -- it only limits automatic downloads to one a day
    return true;
  }catch(e){ return false; }
}
/* trigger: 'manual' (button), 'save' (questions saved), 'test' (test finished), 'safety' (before a delete), 'auto' (quiet, after edits / app hidden) */
async function performBackup(trigger){
  const manual = trigger==='manual', quiet = trigger==='auto';
  if(!manual && !autoBackupOn) return;
  const useDrive = backupTarget==='drive' && driveState.connected;
  const useFolder = !useDrive && await folderReady();
  if(useDrive || useFolder){
    if(bkBusy){ bkAgain=true; return; }
    bkBusy=true;
    try{
      const n = await runSync(useDrive?driveSink():folderSink(backupDirHandle), useDrive?'drive':'folder');
      saveLastBackup(); notify('','success');   // success is silent: only the "Last backup" lines update
      if(SKIPPED_REMOTE){ const m=SKIPPED_REMOTE; SKIPPED_REMOTE=''; showToast(m+'. The rest synced normally.','info'); }
    }catch(e){
      if(e && e.message==='conflict'){ scheduleBackup(); }
      else if(e && e.message==='remote-invalid' && (logIssue('backup-remote-invalid', errBrief(e)+(e&&e.detail?' | '+e.detail:''), 'ri')||true)) notify('Sync paused — the backup on '+(useDrive?'Drive':'the folder')+' has problems, so nothing was changed.'+(e&&e.detail?' ('+e.detail+')':''),'error');
      else if(e && e.message==='manifest-unreadable'){ try{ logIssue('backup-manifest-unreadable', errBrief(e)+(e.detail?' | '+e.detail:''), 'mu'); }catch(x){} notify('Backup paused — the backup index in the folder could not be read (it may still be syncing). Nothing was changed. It will try again after your next save.','error'); }
      else if(useDrive && e && e.message==='auth'){ driveAuthLost=true; bkLastError='Google Drive backup paused: tap Reconnect to carry on.'; try{ checkBackupReminder(); }catch(e2){} }
      else if(useDrive && (logIssue('backup-drive-failed', errBrief(e), String(e&&e.message))||true)) notify('Google Drive backup didn\'t go through. It will try again after your next save.','error');
      else if(e && e.name==='NotFoundError'){ backupDirHandle=null; try{ await idbSet('gc_backup_dir', null); }catch(e2){} notify('The backup folder was moved or deleted. Open Backup & storage and choose it again.','error'); }
      else if(e && ['NotAllowedError','SecurityError'].includes(e.name)){ folderPerm='prompt'; notify('The browser needs your permission again for the backup folder. Open Backup & storage and tap Allow.','error'); }
      else if(logIssue('backup-failed', errBrief(e), String(e&&e.name)+String(e&&e.message).slice(0,40))||true) notify('Backup did not go through this time (disk full, or a file in use?). Your data is safe on this device; it will try again after your next save.','error');
    }
    bkBusy=false; if(bkAgain){ bkAgain=false; scheduleBackup(); }
    refreshStorageSheet(); return;
  }
  if(manual){ await downloadFullBackup(); return; }
  if(trigger==='save' || trigger==='test' || trigger==='safety'){
    if(await autoDownloadBackup(trigger)){
      notify('','success'); return;
    }
  }
  if(trigger==='save' || trigger==='test'){
    notify((storageMode==='account'?'Saved to your account':'Saved on this device')+' · '+stampNow(),'success');   // quiet note only
  }
}
async function exportBackup(){ await performBackup('manual'); }
/* ---------- Duplicate guard for imports ----------
   Two questions count as the SAME only when ALL of these match: the question text, every option's text (order ignored,
   so a shuffled copy is still caught) and the correct answer's TEXT. Case, extra spaces, and quote styles are ignored;
   symbols, numbers and words are NOT (so "A > B" and "A < B" stay different). Anything that differs in any of these is
   kept: when unsure, the question is kept, never dropped. Subject/topic/number/explanation are not compared. */
function impNorm(x){
  return String(x==null?'':x).normalize('NFKC').toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B\u2032`]/g,"'").replace(/[\u201C\u201D\u201E\u2033]/g,'"')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g,'').replace(/\s+/g,' ').trim();
}
function importSig(q){
  if(!q || typeof q.text!=='string' || !Array.isArray(q.options) || !q.options.length) return null;
  const t=impNorm(q.text); if(!t) return null;
  const opts=q.options.map(o=>impNorm(o&&o.text));
  const loose=()=>'\u0003'+t+'\u0001'+opts.join('\u0002')+'\u0001'+String(q.correctKey);   // exact copy only
  if(opts.some(o=>!o)) return loose();
  const ck=q.correctKey;
  let ans;
  if(ck==='*') ans='*';
  else{ const c=q.options.find(o=>o&&o.key===ck); if(!c) return loose(); ans=impNorm(c.text); }
  return t+'\u0001'+opts.slice().sort().join('\u0002')+'\u0001'+ans;
}
function tagParts(t){ return String(t||'').split(',').map(x=>x.trim()).filter(Boolean); }
/* Returns {fresh, dupes, tagged}. fresh = questions to add; dupes = how many were skipped; tagged = existing questions that
   gained a new exam/year tag from a skipped repeat (so no exam information is lost). */
function dedupeIncoming(list, onHit){
  const seen=new Map();                                   // signature -> question already in the bank (or already accepted)
  bank.forEach(q=>{ const k=qKey0(q); if(k && !seen.has(k)) seen.set(k,q); });
  const fresh=[]; let dupes=0; const tagged=new Set();
  list.forEach(q=>{
    const k=qKey0(q);
    if(!k){ fresh.push(q); return; }
    const hit=seen.get(k);
    if(!hit){ seen.set(k,q); fresh.push(q); return; }
    dupes++;
    if(onHit){ try{ onHit(hit,q); }catch(e){} }   // the caller can still use the repeated record (restore: its progress)
    const have=tagParts(hit.sourceTag), low=new Set(have.map(x=>x.toLowerCase())), add=tagParts(q.sourceTag).filter(x=>!low.has(x.toLowerCase()));
    if(add.length){ hit.sourceTag=have.concat(add).join(', '); tagged.add(hit); }
    if(Array.isArray(q.tt) && q.tt.length){ const h0=Array.isArray(hit.tt)?hit.tt:[], lw=new Set(h0.map(x=>String(x).toLowerCase())), ad=q.tt.filter(x=>!lw.has(String(x).toLowerCase())); if(ad.length){ hit.tt=h0.concat(ad).slice(0,30); tagged.add(hit); } }
  });
  if(tagged.size){ const inBank=new Set(bank); tagged.forEach(q=>{ if(inBank.has(q)) persistQuestion(q); }); }   // tags on questions still waiting in this batch are saved with the batch
  return {fresh, dupes, tagged:tagged.size};
}
function dupeNote(r){ return r.dupes ? r.dupes+' repeated question'+(r.dupes===1?'':'s')+' skipped'+(r.tagged?' ('+r.tagged+' got an extra exam tag)':'') : ''; }
async function importFromText(text, quiet, quietFail){   // returns {added, dupes} when it worked, null when it failed (quietFail: no error toast, the caller reports it)
  try{
    const data = JSON.parse(text);
    const items = Array.isArray(data.bank) ? data.bank : Array.isArray(data.items) ? data.items.map(q=>({subject:data.subject,topic:data.topic,...q})) : Array.isArray(data) ? data : [];
    const incomingHistory = Array.isArray(data.history) ? data.history : [];
    if(!items.length && !incomingHistory.length){ if(!quietFail) notify('Restore failed — no questions or history found in that file.','error'); return null; }
    const newQs = [];
    items.forEach(q=>{
      if(!q || !q.text || !Array.isArray(q.options) || !q.correctKey) return;
      newQs.push({id:uid(), num:q.num||'', subject:q.subject||'General', topic:q.topic||'General', text:q.text, options:q.options, correctKey:q.correctKey, sourceTag:q.sourceTag||null, explanation:q.explanation||null, flagged:!!q.flagged, issue:!!q.issue, attemptCount:q.attemptCount||0, wc:q.wc||0, rs:q.rs||0, ls:q.ls||0, sr:srClean(q.sr), s:q.s||0, ...(Array.isArray(q.tt)&&q.tt.length?{tt:q.tt.slice(0,30)}:{})});
      const nq=newQs[newQs.length-1];   // archive, attempt history and smart values that the file carries
      if(q.arch) nq.arch=q.arch;
      if(Array.isArray(q.h) && q.h.length) nq.h=hRows(q);
      SMART_KEYS.forEach(k=>{ if(q[k]) nq[k]=q[k]; });
    });
    const ph=[]; const dd=dedupeIncoming(newQs,(hit,q)=>ph.push([hit,q])); newQs.length=0; dd.fresh.forEach(q=>newQs.push(q));
    newQs.forEach(newQ=>bank.push(newQ));
    await persistNewQuestions(newQs);
    const prN=restoreProgressInto(ph);   // questions that were already here are not added twice, but their flags, attempts and schedules come back
    const haveH = new Set(history.map(HK)), freshH = incomingHistory.filter(h=>h && typeof h==='object' && !haveH.has(HK(h)));
    freshH.forEach(h=>history.push(h));
    const savedH = await persistHistoryBulk(freshH);
    history.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    if(Array.isArray(data.notes)){ const have=new Map(notes.map(n=>[n.id,n])); data.notes.filter(validNote).forEach(n=>{ const l=have.get(n.id); if(!l) notes.push(n); else if(n.u>l.u) Object.assign(l,n); }); saveNotes(false); }
    if(data.settings && typeof data.settings==='object'){
      settings = mergeRestoredSettings(data.settings, data.exportedAt);   // the more recent value of each setting wins; nothing is deleted because the backup lacks it
      persistSettings();
      try{ syncPrefsFromSettings(); }catch(e){}
      renderProgress();
    }
    let opN=0; try{ if(Array.isArray(data.onepagers) && data.onepagers.length) opN=await opRestoreItems(data.onepagers); }catch(e){ try{ logIssue('restore-onepager-failed', errBrief(e), 'orf'); }catch(x){} }
    if(savedH < freshH.length && (logIssue('restore-history-partial', savedH+' of '+freshH.length, 'hp')||true)) notify(`Restore finished, but only ${savedH} of ${freshH.length} history record(s) could be saved. Check your connection and import again (already-imported items are skipped).`,'error');
    else notify(quiet?`Added ${newQs.length} question(s) ✓`:`Restore completed ✓ ${newQs.length} question(s) and ${freshH.length} history record(s) imported.`+(prN?` Flags and progress restored on ${prN} question(s) already in the app.`:'')+(opN?` ${opN} one-pager(s) restored.`:'')+(dd.dupes?' '+dupeNote(dd)+'.':''),'success');
    renderBank();
    renderHistory();
    return {added:newQs.length, dupes:dd.dupes||0};
  }catch(e){
    logIssue('restore-failed', errBrief(e), String(e&&e.name)+String(e&&e.message).slice(0,40));
    if(!quietFail) notify('Restore failed — make sure it is a backup JSON exported from this tool.','error');
    return null;
  }
}
/* ===== PYQ book importer =====
   Reads a whole UPSC Prelims PYQ book (PW OnlyIAS layout): many subjects and chapters in one PDF.
   Subjects start on a page whose first line is a lone number (1, 2, 3 ...). Chapters are numbered upper-case headings.
   Each question carries its year in brackets, then options, then "Ans: (x)", then the explanation with Super Hint / Extra Edge.
   The full paper at the front (no chapters) is placed with the built-in table PB_PAPER. */
const PB_BOOK = [["Ancient History", ["Construction of Ancient History", "Harappan Civilization (Indus Valley)", "History of the Vedic Period", "History of Mauryan Age", "History of the Gupta Period", "Harshavardhana and the Southern Dynasties", "Art, Literature and Culture During Ancient Times"]], ["Medieval History", ["Early Medieval Period", "The Delhi Sultanate", "Regional Kingdoms", "Vijayanagara Empire", "Bhakti and Sufi Movement", "Mughal Period", "Miscellaneous"]], ["Modern History", ["Later Mughals and India at the Beginning of Modern History", "The Advent of the Europeans in India", "British Expansion in India", "Peasant and Tribal Movements", "Socio-Religious Movements", "Early Phase National Movement (1885-1905)", "Indian National Movement I (1905-1918)", "Indian National Movement II (1918-1929)", "Indian National Movement III (1930-1947)", "Governor Generals and Viceroys", "Constitutional Development", "Administrative Changes After 1857", "Economic Policies of the British", "Development of Education", "Prominent Personalities in Modern History", "Associations, Journals, Books and Plays", "Miscellaneous"]], ["Art and Culture", ["Indian Architecture", "Temple Architecture", "Indian Painting", "Indian Music", "Indian Dance Forms", "Martial Arts in India", "Culture in India", "Literature", "Buddhism and Jainism", "Science and Technology During Ancient Period", "Sculpture", "Miscellaneous"]], ["Polity", ["Historical Background", "Basic Concepts", "Salient Features of the Constitution", "Preamble", "Citizenship", "Fundamental Rights", "DPSP", "Fundamental Duties", "Constitutional Amendment", "Emergency Provisions", "Funds with Government of India", "Systems of Government", "President", "Vice-President", "Prime Minister", "Parliament", "Higher Judiciary: SC and HC", "Judicial Review", "Subordinate Court", "State Legislature", "Governor", "Centre-State Relations", "Local Government: Panchayats and Municipalities", "Anti-Defection Law", "Constitutional Bodies", "Non-Constitutional Bodies", "Governance", "Schedules", "Miscellaneous"]], ["Economy", ["Economic Growth", "Planning in India and Economic Reforms", "Agriculture", "Industry", "Inflation", "Money Market", "Banking Sector in India", "Taxation", "Public Finance", "External Sector of India", "Security Market in India", "Human Development and Sustainable Development", "Important Index and Reports", "Important Concepts in Economy"]], ["Geography", ["Solar System and Evolution of Earth", "Climatology", "Oceanography", "Geomorphology", "Human and Economic Geography", "Agriculture", "Indian Geography", "Location/Map Based: Indian Geography", "Location/Map Based: World Geography", "Miscellaneous"]], ["Environment", ["Ecology, Ecosystem and Functions of Ecosystem", "Biodiversity", "Agriculture and Environment", "Pollution", "Climate Change", "Environmental Laws, Conventions and Policies", "Environmental Organisations", "Protected Areas for Biodiversity Conservation", "Species", "Miscellaneous"]], ["Science and Technology", ["Biotechnology", "Health", "Diseases", "Information and Communication Technology", "Nanoscience and Nanotechnology", "Space and Space Technology", "Defence Technology", "Nuclear Technology", "Miscellaneous", "Physics", "Chemistry", "Biology"]], ["International Relations and Current Affairs", ["International Relations", "Current Affairs", "Miscellaneous"]], ["General Knowledge (1995-2010)", ["General Awareness: World", "Contemporary Events: World", "General Awareness: India", "Contemporary Events: India", "Sports and Games"]]];
const PB_PAPER = {"1": ["Science and Technology", "Miscellaneous"], "3": ["Science and Technology", "Miscellaneous"], "2": ["Science and Technology", "Defence Technology"], "64": ["Science and Technology", "Defence Technology"], "6": ["Science and Technology", "Defence Technology"], "5": ["Science and Technology", "Chemistry"], "61": ["Science and Technology", "Chemistry"], "7": ["Science and Technology", "Information and Communication Technology"], "8": ["Science and Technology", "Biotechnology"], "9": ["Science and Technology", "Biology"], "19": ["Science and Technology", "Biology"], "54": ["Science and Technology", "Space and Space Technology"], "63": ["Science and Technology", "Space and Space Technology"], "4": ["Environment", "Pollution"], "10": ["Environment", "Pollution"], "11": ["Environment", "Climate Change"], "12": ["Environment", "Climate Change"], "14": ["Environment", "Climate Change"], "16": ["Environment", "Climate Change"], "18": ["Environment", "Climate Change"], "39": ["Environment", "Climate Change"], "15": ["Environment", "Environmental Organisations"], "17": ["Environment", "Species"], "20": ["Environment", "Ecology, Ecosystem and Functions of Ecosystem"], "70": ["Environment", "Environmental Laws, Conventions and Policies"], "73": ["Environment", "Agriculture and Environment"], "13": ["Geography", "Solar System and Evolution of Earth"], "46": ["Geography", "Climatology"], "47": ["Geography", "Climatology"], "49": ["Geography", "Climatology"], "65": ["Geography", "Climatology"], "74": ["Geography", "Climatology"], "45": ["Geography", "Geomorphology"], "48": ["Geography", "Geomorphology"], "44": ["Geography", "Agriculture"], "42": ["Geography", "Location/Map Based: World Geography"], "43": ["Geography", "Location/Map Based: World Geography"], "82": ["Geography", "Location/Map Based: Indian Geography"], "33": ["Polity", "Governance"], "51": ["Polity", "Local Government: Panchayats and Municipalities"], "58": ["Polity", "Non-Constitutional Bodies"], "83": ["Polity", "Non-Constitutional Bodies"], "66": ["Polity", "President"], "81": ["Polity", "President"], "67": ["Polity", "Parliament"], "68": ["Polity", "Anti-Defection Law"], "76": ["Polity", "Constitutional Bodies"], "84": ["Polity", "Governor"], "89": ["Polity", "Governor"], "85": ["Polity", "DPSP"], "86": ["Polity", "Schedules"], "88": ["Polity", "Centre-State Relations"], "31": ["Economy", "Security Market in India"], "34": ["Economy", "Security Market in India"], "37": ["Economy", "Security Market in India"], "38": ["Economy", "Security Market in India"], "32": ["Economy", "Banking Sector in India"], "78": ["Economy", "Banking Sector in India"], "35": ["Economy", "Taxation"], "40": ["Economy", "Public Finance"], "71": ["Economy", "Public Finance"], "75": ["Economy", "Public Finance"], "50": ["Economy", "Agriculture"], "69": ["Economy", "Industry"], "90": ["Economy", "Industry"], "77": ["Economy", "External Sector of India"], "36": ["International Relations and Current Affairs", "International Relations"], "41": ["International Relations and Current Affairs", "International Relations"], "52": ["International Relations and Current Affairs", "International Relations"], "57": ["International Relations and Current Affairs", "International Relations"], "72": ["International Relations and Current Affairs", "International Relations"], "79": ["International Relations and Current Affairs", "International Relations"], "53": ["International Relations and Current Affairs", "Current Affairs"], "55": ["International Relations and Current Affairs", "Current Affairs"], "56": ["International Relations and Current Affairs", "Current Affairs"], "59": ["International Relations and Current Affairs", "Current Affairs"], "60": ["International Relations and Current Affairs", "Current Affairs"], "80": ["International Relations and Current Affairs", "Current Affairs"], "62": ["International Relations and Current Affairs", "Current Affairs"], "87": ["International Relations and Current Affairs", "Current Affairs"], "96": ["International Relations and Current Affairs", "Miscellaneous"], "97": ["International Relations and Current Affairs", "Miscellaneous"], "99": ["International Relations and Current Affairs", "Miscellaneous"], "100": ["International Relations and Current Affairs", "Miscellaneous"], "21": ["Modern History", "Socio-Religious Movements"], "98": ["Modern History", "Socio-Religious Movements"], "22": ["Modern History", "Indian National Movement II (1918-1929)"], "30": ["Modern History", "Indian National Movement II (1918-1929)"], "93": ["Modern History", "Indian National Movement II (1918-1929)"], "91": ["Modern History", "Indian National Movement II (1918-1929)"], "94": ["Modern History", "Indian National Movement III (1930-1947)"], "95": ["Modern History", "The Advent of the Europeans in India"], "25": ["Ancient History", "History of the Gupta Period"], "27": ["Ancient History", "History of the Vedic Period"], "29": ["Ancient History", "History of Mauryan Age"], "92": ["Ancient History", "Harappan Civilization (Indus Valley)"], "23": ["Medieval History", "Miscellaneous"], "24": ["Medieval History", "Early Medieval Period"], "26": ["Medieval History", "Early Medieval Period"], "28": ["Art and Culture", "Indian Music"]};
const PB_TITLES = ['ancient history','medieval history','modern history','art and culture','polity','indian economy','geography','environment and ecology','science and technology','international relations','general knowledge (1995-2010)'];
const PB_STOP = new Set(['and','the','of','in','to','a','on','for','with','during','after','at','by']);
function pbToks(s){ return (String(s).toLowerCase().replace(/&/g,' and ').match(/[a-z0-9]+/g)||[]).filter(w=>!PB_STOP.has(w)); }
function pbScore(title, cand){ const t=new Set(pbToks(title)), u=new Set(pbToks(cand)); if(!t.size||!u.size) return 0; let n=0; u.forEach(w=>{ if(t.has(w)) n++; }); return n/Math.min(u.size,t.size); }
function pbFurniture(L){
  const names=PB_BOOK.map(b=>b[0].toLowerCase()).concat(['general knowledge (1995-2010)','international relations','and current affairs']);
  const out=L.slice(); let n=out.length;
  for(let i=n-1;i>=Math.max(0,n-4);i--){ const s=out[i].trim(); if(/^\d{1,3}$/.test(s) || names.indexOf(s.toLowerCase())>=0 || /^v v v$/i.test(s)) out[i]=''; }
  return out.filter(s=>s && !/^UPSC GS Paper-I PYQs/i.test(s) && !/^UPSC CSE Prelims \d{4} GS Paper-I/i.test(s) && !/^v v v$/i.test(s));
}
function pbClean(t){
  t=String(t).split(/PW ONLYIAS/)[0].replace(/[ \t]+/g,' ');
  const lines=t.split('\n').map(x=>x.trim()).filter(Boolean); let out='';
  lines.forEach(l=>{ if(!out) out=l; else if(/^(\d{1,2}\.|[IVX]{1,4}\.|Statement\s+[IV]+|\([ivx]+\))\s/.test(l)) out+='\n'+l; else out+=' '+l; });
  return out;
}
function pbExplain(t){
  t=String(t).replace(/\u0099|\u2022/g,'\u2022').replace(/^[\s.:]*/,'');
  const lines=t.split('\n').map(x=>x.trim()).filter(Boolean), out=[];
  lines.forEach(l=>{
    if(/^PW\s?ONLYIAS SUPER HINT:?$/i.test(l)) out.push('\n\nSuper hint:');
    else if(/^PW\s?ONLYIAS EXTRA EDGE:?$/i.test(l)) out.push('\n\nExtra edge:');
    else out.push(l);
  });
  let s=''; out.forEach(l=>{ if(l.charAt(0)==='\n') s+=l+' '; else if(/^\u2022/.test(l)) s+='\n'+l; else s+=(s&&!/\n$|: $/.test(s)?' ':'')+l; });
  return s.replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').trim();
}
/* Options (a)..(d) of a block. An option runs until the next option marker, so one that wraps onto a second printed line is kept whole (build index-46; before this the text
   after the first line break was dropped). The LAST option has nothing after it to stop at, so it takes following lines only while they look like a wrapped continuation (they start
   in lower case); a line that starts a sentence is the explanation. The end of the last option is kept in o._e (not enumerable) so the text after it can be used. */
function pbOptions(txt){
  /* markers are taken in order a, b, c, d (a later one may be glued to the text before it: "Parliament Affairs(d) Ministry"); the first one needs a space or line start in front,
     so "Assertion (A)" and a repeated "(b)" in the explanation are not options */
  const re=/(^|[^\s])?\(([a-d])\)\s*/g, hits=[]; let m, want='a';
  const re2=/\(([a-d])\)\s*/g;
  while((m=re2.exec(txt))){ if(m[1]!==want) continue; const prev=m.index>0?txt.charAt(m.index-1):' ';
    if(want==='a' && !/\s/.test(prev)) continue;
    hits.push({k:m[1],s:m.index,e:re2.lastIndex}); want=String.fromCharCode(want.charCodeAt(0)+1); if(want>'d') break; }
  const o={}; let endAt=-1;
  hits.forEach((h,i)=>{ if(o[h.k]) return; const last=i+1>=hits.length;
    let seg=txt.slice(h.e, last?txt.length:hits[i+1].s), cut=seg.length;
    if(last){ const ls=seg.split('\n'); let n=1, len=ls[0].length; while(n<ls.length && /^[a-z(\u2018\u201c'"]/.test(ls[n].trim()) && !/^(Ans|Option)\b/.test(ls[n].trim())){ len+=1+ls[n].length; n++; } cut=len; }
    seg=seg.slice(0,cut); if(h.k==='d' || last) endAt=h.e+cut;
    seg=seg.replace(/\s+/g,' ').trim(); if(seg) o[h.k]=seg; });
  Object.defineProperty(o,'_e',{value:endAt,enumerable:false});
  return o;
}
function pbSegment(L, kind, maxN){
  const yr=/\(((?:19|20)\d{2})\)/, cands=[];
  for(let i=0;i<L.length;i++){
    const m=L[i].match(/^(\d{1,3})\.\s+(\S.*)/); if(!m || !/[a-z]/.test(L[i])) continue;
    const n=+m[1];
    if(kind==='year'){ if(yr.test(L.slice(i,i+12).join(' '))) cands.push([i,n]); }
    else if(n<=maxN && m[2].length>=22 && /[a-z]{3}/.test(m[2]) && /Ans/.test(L.slice(i,i+60).join(' '))) cands.push([i,n]);
  }
  const tails=[], tidx=[], prev=new Array(cands.length).fill(-1);
  cands.forEach((c,ci)=>{ let lo=0, hi=tails.length; while(lo<hi){ const mid=(lo+hi)>>1; if(tails[mid]<c[1]) lo=mid+1; else hi=mid; }
    if(lo===tails.length){ tails.push(c[1]); tidx.push(ci); } else { tails[lo]=c[1]; tidx[lo]=ci; } prev[ci]=lo>0?tidx[lo-1]:-1; });
  const seq=[]; let ci=tidx.length?tidx[tidx.length-1]:-1; while(ci>=0){ seq.push(ci); ci=prev[ci]; } seq.reverse();
  const chosen=new Map(); seq.forEach(c=>chosen.set(cands[c][0],cands[c][1]));
  const used=new Set(chosen.values());
  if(kind==='year') cands.forEach(c=>{ if(!chosen.has(c[0]) && !used.has(c[1]) && c[1]<=700){ chosen.set(c[0],c[1]); used.add(c[1]); } });
  return Array.from(chosen.entries()).sort((a,b)=>a[0]-b[0]);
}
function pbBlock(L, a, b, kind){
  const txt=L.slice(a,b).join('\n'), thisYear=new Date().getFullYear();
  let year=null; const yre=/\(((?:19|20)\d{2})\)/g; let ym;
  if(kind==='year'){ while((ym=yre.exec(txt))){ const y=+ym[1]; if(y>=1995 && y<=thisYear){ year=y; break; } } }
  let am=txt.match(/Ans[\s.:]*\(([a-d])(?:\s*[,&\/]\s*([a-d]))*\)/) || txt.match(/Option\s*\(([a-d])\)\s*is\s*correct/);   // "Ans: (b,d)" = two answers: the first is taken, the pair is kept in .alts
  const ans=am?am[1]:null;
  let pre=am?txt.slice(0,am.index):txt.slice(0,800);
  if(year) pre=pre.replace('('+year+')','');
  pre=pre.replace(/^\d{1,3}\.\s*/,'');
  const optsBefore=Object.keys(pbOptions(pre)).length>=4;
  const fo=pre.search(/(^|\s)\(a\)\s/);
  const stem=pre.slice(0, fo>=0?fo:pre.length).replace(/[ \t]+/g,' ').trim();
  const src=optsBefore?pre:(year?txt.replace('('+year+')',''):txt);
  const opts=pbOptions(src);
  let expl=am?pbExplain(txt.slice(am.index+am[0].length)):'';
  if(!am && opts._e>0){ const rest=src.slice(opts._e); if(rest.trim().length>20) expl=pbExplain(rest); }   // the book printed no answer line: what follows the options is still the explanation
  return {year, answer:ans, alts:(am&&/[,&\/]/.test(am[0]))?am[0].replace(/^Ans[\s.:]*/,'').replace(/[^a-d]/g,''):'', stem:pbClean(stem), options:opts, explanation:expl};
}
function pbDone(q){ return !!(q.answer && q.options.a && q.options.b && q.options.c && q.options.d && q.stem.length>12 && !/^Consider the following (statements|pairs|information)[:.]?\s*$/i.test(q.stem.replace(/\s+/g,' ').trim())); }
/* pages: array of arrays of line strings (one array per PDF page). Returns {items, skipped, subjects}. */
function pbParse(pages, onStatus){
  const subjLines=PB_BOOK.map(()=>[]), paperLines={}; let cur=-1, started=false, paperYear=2025;
  pages.forEach(pg=>{
    const raw=pg.map(s=>String(s).replace(/[\x07\x08]/g,' ').replace(/\s+/g,' ').trim()).filter(Boolean);
    const joined=raw.join('\n'), pm=joined.match(/UPSC CSE Prelims (\d{4}) GS Paper-I/); if(pm) paperYear=+pm[1];
    let idx=-1; const head=raw.slice(0,4);
    for(let k=0;k<head.length && idx<0;k++){
      const s=head[k];
      if(/^\d{1,2}$/.test(s) && +s===cur+2 && +s<=PB_BOOK.length) idx=+s-1;
      else if(cur+1<PB_BOOK.length && (PB_TITLES[cur+1]===s.toLowerCase() || PB_BOOK[cur+1][0].toLowerCase()===s.toLowerCase())) idx=cur+1;
    }
    if(idx<0 && cur+1<PB_BOOK.length){
      for(let k=0;k<Math.min(3,head.length) && idx<0;k++){ const m=head[k].match(/^1\.\s*([A-Z0-9][A-Z0-9 ,&:\/()'\u2019\-\u2013.]{3,})$/);
        if(m && !/[a-z]/.test(m[1])){ let title=m[1]; if(head[k+1] && /^[A-Z0-9 ,&:\/()'\u2019\-\u2013.]{3,}$/.test(head[k+1]) && !/[a-z]/.test(head[k+1])) title+=' '+head[k+1]; if(pbScore(title,PB_BOOK[cur+1][1][0])>=0.6) idx=cur+1; } }
    }
    if(idx>=0){ cur=idx; started=true; let n=0; while(raw.length>1 && n<3 && (/^\d{1,2}$/.test(raw[0]) || PB_BOOK[cur][0].toLowerCase()===raw[0].toLowerCase() || PB_TITLES[cur]===raw[0].toLowerCase() || (cur===9 && /^(international relations|and current affairs)$/i.test(raw[0])))){ raw.shift(); n++; } }
    if(!started){ if(/\bAns\b/.test(joined)) (paperLines[paperYear]=paperLines[paperYear]||[]).push(...pbFurniture(raw)); return; }
    subjLines[cur].push(...pbFurniture(raw));
  });
  const items=[], skipped=[];
  PB_BOOK.forEach((bk,si)=>{
    const L=subjLines[si]; if(!L.length) return;
    if(onStatus) onStatus('Reading '+bk[0]+'\u2026');
    const chap=new Array(L.length).fill(null); let curCh=null, ci=-1;
    for(let k=0;k<L.length;k++){
      const m=L[k].match(/^(\d{1,2})\.\s*([A-Z0-9][A-Z0-9 ,&:\/()'\u2019\-\u2013.]{3,})$/);
      if(m && !/[a-z]/.test(m[2])){
        let title=m[2].trim(), j=k;
        while(j+1<L.length && /^[A-Z0-9 ,&:\/()'\u2019\-\u2013.]{3,}$/.test(L[j+1]) && !/^\d/.test(L[j+1]) && !/[a-z]/.test(L[j+1])){ title+=' '+L[j+1]; j++; }
        let best=-1, bs=0; bk[1].forEach((c,i)=>{ const sc=pbScore(title,c)+(i===(+m[1])-1?0.05:0); if(sc>bs){ bs=sc; best=i; } });
        if(bs>=0.5){ curCh=bk[1][best]; ci=best; }
        else if(+m[1]===ci+2 && bk[1][ci+1]){ ci=ci+1; curCh=bk[1][ci]; }
      }
      chap[k]=curCh;
    }
    const st=pbSegment(L,'year',700);
    st.forEach((s,q)=>{
      const end=q+1<st.length?st[q+1][0]:L.length, r=pbBlock(L,s[0],end,'year');
      r.subject=bk[0]; r.topic=chap[s[0]]||bk[1][0]; r.num='';
      if(pbDone(r)) items.push(r); else skipped.push(r);
    });
  });
  Object.keys(paperLines).forEach(y=>{
    const L=paperLines[y], st=pbSegment(L,'paper',100);
    st.forEach((s,q)=>{
      const end=q+1<st.length?st[q+1][0]:L.length, r=pbBlock(L,s[0],end,'paper');
      r.year=+y; r.num=String(s[1]);
      const cl=(+y===2025)?PB_PAPER[String(s[1])]:null;
      r.subject=cl?cl[0]:'General Studies'; r.topic=cl?cl[1]:'Miscellaneous';
      if(pbDone(r)) items.push(r); else skipped.push(r);
    });
  });
  return {items:items, skipped:skipped};
}
function pbToItems(items){
  const K={a:'A',b:'B',c:'C',d:'D'};
  return items.map(q=>({num:q.num||'', subject:q.subject, topic:q.topic, text:q.stem, options:['a','b','c','d'].map(k=>({key:K[k],text:q.options[k]})), correctKey:K[q.answer], sourceTag:'UPSC Prelims '+q.year, explanation:q.explanation||null}));
}
let pbParsed=null;
async function pyqBookUpload(ev){
  const file=ev.target.files[0]; if(!file) return; const st=$h('pbStatus'), go=$h('pbGo'); go.style.display='none'; pbParsed=null;
  try{
    st.textContent='Loading PDF engine\u2026'; const lib=await ensurePdfJs(); const buf=await file.arrayBuffer();
    const pdf=await lib.getDocument({data:buf, verbosity:0}).promise, pages=[];
    for(let s=1;s<=pdf.numPages;s+=20){ const e=Math.min(pdf.numPages,s+19); const part=await pdfBuildPages(pdf,s,e,m=>{ st.textContent=m; }); part.forEach(pl=>pages.push(pdfLineOut(pl))); }
    const res=pbParse(pages,m=>{ st.textContent=m; }); pbParsed=res;
    const subs={}; res.items.forEach(q=>{ subs[q.subject]=(subs[q.subject]||0)+1; });
    if(!res.items.length){ st.textContent='No questions found. This reader is made for the PW OnlyIAS PYQ book.'; return; }
    st.textContent='Sorting the questions into subtopics\u2026'; let note='';
    if(await pyqLoadKeys()){ const c=pyqClassify(res.items); note=' '+c.hit+' are filed under the Civilsdaily subtopics; '+c.extra+' that have no subtopic go under PYQ, year by year.'; }
    else note=' (The subtopic list could not be loaded, so the book\u2019s own chapters are used.)';
    st.textContent=res.items.length+' questions found.'+note+(res.skipped.length?' '+res.skipped.length+' left out (missing answer or options).':'');
    go.style.display='';
  }catch(e){ console.warn(e); st.textContent=(typeof pdfErrText==='function')?pdfErrText(e):'Could not read that PDF.'; }
  ev.target.value='';
}
async function pyqBookAdd(){
  if(!pbParsed||!pbParsed.items.length) return; const st=$h('pbStatus'); $h('pbGo').style.display='none'; st.textContent='Adding\u2026';
  await importFromText(JSON.stringify({bank:pbToItems(pbParsed.items)}), true); pbParsed=null; st.textContent='Added.';
}

async function handleImport(ev){
  const files = [...ev.target.files];
  if(!files.length) return;
  for(const file of files){
  try{ await importFromText(/\.gz$/i.test(file.name) ? await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await file.text()); }
  catch(e){ logIssue('import-failed', errBrief(e), String(e&&e.name)+String(e&&e.message).slice(0,40)); notify('Restore failed — could not read that file.','error'); }
  }
  if(files.length>1){ try{ showToast(files.length+' files restored. Repeated questions were skipped.','success'); }catch(e){} }
  ev.target.value = '';
}

/* ---------- Deletion: single shared confirm panel, no native dialogs ---------- */
function requestDelete(type, subject, topic){
  pendingDelete = {type, subject, topic};
  let msg = type==='all' ? 'Delete ALL questions and history? This cannot be undone.' :
    type==='subject' ? `Delete all questions in "${subject}"? This cannot be undone.` :
    `Delete all questions in "${subject}" › "${topic}"? This cannot be undone.`;
  document.getElementById('deleteConfirmMsg').textContent = msg;
  document.getElementById('deleteConfirmPanel').style.display = 'block';
  document.getElementById('deleteConfirmPanel').scrollIntoView({behavior:'smooth', block:'center'});
}
function cancelDelete(){ pendingDelete = null; document.getElementById('deleteConfirmPanel').style.display = 'none'; }
async function executeDelete(){
  if(!pendingDelete) return;
  const {type, subject, topic} = pendingDelete;
  if(autoBackupOn) await performBackup('safety');   // snapshot before anything is deleted
  let toDelete;
  if(type==='all') toDelete = bank.slice();
  else if(type==='subject') toDelete = bank.filter(q=>(q.subject||'General')===subject);
  else if(type==='list') toDelete = pendingDelete.list.slice();   // the PYQ cleanup (Profile > Previous year questions)
  else toDelete = bank.filter(q=>(q.subject||'General')===subject && (q.topic||'General')===topic);
  const affectedBatches = [...new Set(toDelete.map(q=>q._batchId).filter(Boolean))];
  const ids = new Set(toDelete.map(q=>q.id));
  bank = bank.filter(q=>!ids.has(q.id));
  if(type==='all') history = [];
  if(dbNS){
    if(type==='all'){
      try{
        cacheDrop();
        _dirtyB.clear(); _failB.clear(); _dirtyP.clear(); _delP.clear();
        try{ await idbRun([IDB_OB],st=>{ st[IDB_OB].clear(); }); }catch(e){}   // nothing left waiting to be saved
        const snap = await dbNS.collection('qbatches').get();
        snap.docs.forEach(d=>{ dbNS.collection('qbatches').doc(d.id).delete().catch(()=>{}); tombWrite(d.id); });
        const ps = await dbNS.collection('qprog').get();   // the progress of the deleted questions goes too (the spare old p0..p15 copy stays)
        ps.docs.forEach(d=>{ if(/^g\d+$/.test(d.id)) d.ref.delete().catch(()=>{}); });
      }catch(e){}
      openBatchId = null;
    } else {
      const mm = batchMembers(new Set(affectedBatches));
      runPool(affectedBatches, 4, bid=>rewriteBatch(bid, mm.get(bid)||[])).catch(()=>{});
      progForget([...ids]);
    }
    noteRemoved(toDelete);   // so a later merge from Drive does not bring them back
  } else { persistLocalQs([], toDelete); if(type==='all') saveLocal('gc_history', history); }
  cancelDelete();
  renderBank();
  renderHistory();
}

/* ---------- Progress bar + revision detail + target/exam date ---------- */
function totalAttempted(){ return bank.reduce((s,q)=>s+(q.attemptCount||0),0); }
function renderProgress(){ try{ renderDayChart(); }catch(e){} try{ renderAnHist(); }catch(e){} try{ aiRender(); }catch(e){} }
/* ---------- Questions tab rendering ---------- */
function renderBank(){
  { let live=0, fl=0, is=0, ar=0;   // one pass over the bank instead of six
    for(let i=0;i<bank.length;i++){ const q=bank[i]; if(q.arch) ar++; else live++; if(q.flagged) fl++; if(q.issue) is++; }
    document.getElementById('bankCount').textContent = live;
    document.getElementById('flagCount').textContent = fl;
    document.getElementById('issueCount').textContent = is;
    document.getElementById('archCount').textContent = ar; }
  if(document.getElementById('flagListBox').style.display!=='none') renderFlagList();
  if(document.getElementById('issueListBox').style.display!=='none') renderIssueList();
  if(document.getElementById('archListBox').style.display!=='none') renderArchList();
  renderBankBreakdown();
  updateBackupStatus();
  renderProgress();
}
/* Exam tags: one tag stays plain text; several tags become chips, each in the next colour, so years never blur together. */
function splitTags(str){
  const raw = String(str||'').split(/\s*(?:[;|\n]+|,\s*(?=[A-Za-z(])|\s\/\s)\s*/).map(x=>x.trim()).filter(Boolean), out = [];
  raw.forEach(p=>{
    if(out.length && /^\(?\d{4}\)?$/.test(p)) out[out.length-1] += ' '+p;                              // a lone year belongs to the tag before it
    else if(out.length && !/\d{4}/.test(out[out.length-1]) && /\d{4}/.test(p)) out[out.length-1] += ', '+p;   // "UPPSC, Pre 2019" is one tag
    else out.push(p);
  });
  return out;
}
function srcTagHtml(str){
  if(!str) return '';
  const tags = splitTags(str);
  if(tags.length<2) return '<div class="srctag">'+escH(str)+'</div>';
  return '<div class="srctag multi">'+tags.map((t,i)=>'<span class="tg t'+(i%4)+'">'+escH(t)+'</span>').join('')+'</div>';
}
function flaggedCardHtml(q,always){
  const optsHtml = q.options.map(o=>{
    const cls = 'opt locked' + (o.key===q.correctKey ? ' correct' : '');
    return `<div class="${cls}">${optLbl(o.key)} ${escH(o.text)}</div>`;
  }).join('');
  const tagHtml = srcTagHtml(q.sourceTag);
  const disputedHtml = q.correctKey==='*' ? '<p class="muted" style="font-size:11.5px;color:var(--warn);margin:2px 0 6px;">⚠ Disputed — any option is accepted as correct.</p>' : '';
  return `<div class="pq">
    <div class="muted" style="font-size:11px;margin-bottom:2px;">${escH(q.subject||'General')} › ${escH(q.topic||'General')}</div>
    <div class="qhead">${qHtml(q.text)}</div>
    ${tagHtml}${disputedHtml}${optsHtml}${explBlock(q)||(always?'<div class="expl"><div class="eh">\uD83D\uDCA1 Explanation</div><span class="muted">No explanation saved for this question.</span></div>':'')}
    <div class="pq-foot"><span></span><button class="del-x" onclick="unflagQ('${q.id}')" title="Remove from flagged">✕ Remove flag</button></div>
  </div>`;
}
/* Long lists are shown 50 at a time: 10,000 cards at once made the phone freeze, and the list was rebuilt after every change. */
const LIST_PAGE = 50, _listShown = {flag:LIST_PAGE, issue:LIST_PAGE};
function listMoreBtn(kind, left){ return '<div style="text-align:center;margin:12px 0;"><button class="secondary" onclick="listMore(\''+kind+'\')">Load '+Math.min(LIST_PAGE,left)+' more <span class="muted">('+left.toLocaleString('en-IN')+' not shown yet)</span></button></div>'; }
function listMore(kind){ _listShown[kind] += LIST_PAGE; if(kind==='flag') renderFlagList(); else renderIssueList(); }
function renderFlagList(){
  const box = document.getElementById('flagListBox');
  const items = []; for(let i=0;i<bank.length;i++) if(bank[i].flagged) items.push(bank[i]);
  if(!items.length){ box.innerHTML = '<p class="empty">Nothing flagged yet.</p>'; return; }
  const shown = Math.min(items.length, _listShown.flag);
  if(leanGuard(items.slice(0,shown), renderFlagList)){ if(!box.firstChild) box.innerHTML='<p class="muted">Loading\u2026</p>'; return; }
  let h = items.length>LIST_PAGE ? '<p class="muted" style="font-size:12px;margin:0 0 6px;">Showing '+shown.toLocaleString('en-IN')+' of '+items.length.toLocaleString('en-IN')+' flagged</p>' : '';
  for(let i=0;i<shown;i++) h += flaggedCardHtml(items[i]);
  if(shown<items.length) h += listMoreBtn('flag', items.length-shown);
  box.innerHTML = h;
}
function toggleFlagList(){
  const box = document.getElementById('flagListBox');
  const showing = box.style.display!=='none';
  if(showing){ box.style.display='none'; document.getElementById('flagListBtn').textContent='View flagged'; }
  else { _listShown.flag = LIST_PAGE; renderFlagList(); box.style.display='block'; document.getElementById('flagListBtn').textContent='Hide flagged'; }
}
function unflagQ(id){
  const q = bank.find(x=>x.id===id);
  if(q){ q.flagged=false; srOnFlag(q,false); persistQuestion(q); renderBank(); renderHistory(); }
}
let editDraft = null;
async function startEdit(id){
  const q = bank.find(x=>x.id===id);
  if(!q) return;
  if(LEAN.has(q)){ await qHydrate([q], true); if(LEAN.has(q)){ showToast('Could not load this question. Please try again.','error'); return; } }
  editDraft = {id, text:q.text, options:q.options.map(o=>({...o})), correctKey:q.correctKey, subject:q.subject, topic:q.topic, sourceTag:q.sourceTag||''};
  renderIssueList();
}
function cancelEdit(){ editDraft=null; renderIssueList(); }
function setDraftText(val){ if(editDraft) editDraft.text=val; }
function setDraftOptText(key,val){ if(editDraft){ const o=editDraft.options.find(x=>x.key===key); if(o) o.text=val; } }
function setDraftCorrect(key){ if(editDraft){ editDraft.correctKey=key; renderIssueList(); } }
function setDraftField(field,val){ if(editDraft) editDraft[field]=val; }
function saveEdit(){
  if(!editDraft) return;
  const subject = (editDraft.subject||'').trim();
  const topic = (editDraft.topic||'').trim();
  if(!subject || !topic){
    if(!subject) flagFieldError(document.getElementById('editSubjInput'));
    if(!topic) flagFieldError(document.getElementById('editTopicInput'));
    showToast('Subject & Topic are required.', 'error');
    return;
  }
  const q = bank.find(x=>x.id===editDraft.id);
  if(q){
    q.text=editDraft.text; q.options=editDraft.options; q.correctKey=editDraft.correctKey;
    q.subject=subject; q.topic=topic; q.sourceTag=editDraft.sourceTag||null;
    q.issue=false;
    qInvalidate(q);
    persistQuestion(q);
  }
  editDraft=null;
  renderIssueList(); renderBank();
}
function clearIssue(id){ const q=bank.find(x=>x.id===id); if(q){ q.issue=false; persistQuestion(q); renderIssueList(); renderBank(); } }
function toggleIssueList(){
  const box = document.getElementById('issueListBox');
  const showing = box.style.display!=='none';
  if(showing){ box.style.display='none'; editDraft=null; document.getElementById('issueListBtn').textContent='View issues'; }
  else { _listShown.issue = LIST_PAGE; renderIssueList(); box.style.display='block'; document.getElementById('issueListBtn').textContent='Hide issues'; }
}
function renderIssueList(){
  const box = document.getElementById('issueListBox');
  const items = bank.filter(q=>q.issue);
  if(!items.length){ box.innerHTML = '<p class="empty">No flagged issues.</p>'; return; }
  let shownN = Math.min(items.length, _listShown.issue);
  if(editDraft){ const ix = items.findIndex(q=>q.id===editDraft.id); if(ix>=shownN) shownN = ix+1; }   // the question being edited is always on screen
  if(leanGuard(items.slice(0,shownN), renderIssueList)){ if(!box.firstChild) box.innerHTML='<p class="muted">Loading\u2026</p>'; return; }
  box.innerHTML = items.slice(0,shownN).map(q=>{
    if(editDraft && editDraft.id===q.id){
      const optsHtml = editDraft.options.map(o=>`<div class="row" style="margin:4px 0;flex-wrap:nowrap;">
        <button class="secondary" style="padding:6px 10px;${o.key===editDraft.correctKey?'background:var(--green-bg);color:var(--green);border-color:var(--green);':''}" onclick="setDraftCorrect('${o.key}')">${o.key.toUpperCase()}</button>
        <input type="text" class="tag-input" value="${String(o.text).replace(/"/g,'&quot;')}" oninput="setDraftOptText('${o.key}',this.value)">
      </div>`).join('');
      return `<div class="pq">
        <textarea style="min-height:70px;width:100%;" oninput="setDraftText(this.value)">${editDraft.text}</textarea>
        <div class="muted" style="font-size:11.5px;margin:2px 0 4px;">Table: one row per line, like | Dam | River |. The first row is the header.</div>
        ${optsHtml}
        <div class="row" style="margin-top:6px;">
          <input type="text" id="editSubjInput" class="tag-input" value="${editDraft.subject}" oninput="setDraftField('subject',this.value)" placeholder="Subject *">
          <input type="text" id="editTopicInput" class="tag-input" list="${topicDL()}" value="${editDraft.topic}" oninput="setDraftField('topic',this.value)" placeholder="Topic *">
        </div>
        <input type="text" class="tag-input" style="margin-top:6px;width:100%;" value="${editDraft.sourceTag}" oninput="setDraftField('sourceTag',this.value)" placeholder="Year/Exam tag (optional)">
        <div class="row" style="margin-top:8px;">
          <button class="primary" onclick="saveEdit()">Save</button>
          <button class="secondary" onclick="cancelEdit()">Cancel</button>
        </div>
      </div>`;
    }
    return `<div class="pq">
      <div class="muted" style="font-size:11px;">${escH(q.subject||'General')} › ${escH(q.topic||'General')}${q.sourceTag?' · '+escH(q.sourceTag):''}</div>
      <div class="pq-text">${qHtml(q.text)}</div>
      <div class="pq-foot">
        <button class="secondary" onclick="startEdit('${q.id}')">Edit</button>
        <button class="secondary" onclick="clearIssue('${q.id}')">Mark fixed</button>
        <button class="del-x" onclick="deleteQuestion('${q.id}')" title="Delete this question">🗑</button>
      </div>
    </div>`;
  }).join('') + (shownN<items.length ? listMoreBtn('issue', items.length-shownN) : '');
}
function toggleBankSubject(s){ expandedBankSubject = (expandedBankSubject===s)?null:s; bankOpenTopic=null; renderBankBreakdown(); }
function toggleBankTopic(s,tp){ const k=s+'\u0001'+tp; bankOpenTopic = (bankOpenTopic===k)?null:k; renderBankBreakdown(); }
function toggleBankMenu(s){ bankOpenMenu = (bankOpenMenu===s)?null:s; renderBankBreakdown(); }
function bankActs(kind,s,tp){
  const top = kind==='topic';
  const notesArg = "[{subject:'"+esc(s)+"',topic:"+(top?"'"+esc(tp)+"'":'null')+"}]";
  const share = top ? "shareTopic('"+esc(s)+"','"+esc(tp)+"')" : "shareSubject('"+esc(s)+"')";
  const del = top ? "requestDelete('topic','"+esc(s)+"','"+esc(tp)+"')" : "requestDelete('subject','"+esc(s)+"')";
  const edit = top ? "tmEditSheet('"+esc(s)+"','"+esc(tp)+"')" : "tmEditSheet('"+esc(s)+"')";
  const ic = n=>'<svg class="bico" aria-hidden="true"><use href="#ico-'+n+'"/></svg>';
  const nc = top ? 0 : notes.filter(n=>!n.del && n.subject===s).length;
  let h = '<div class="bkact g6">'
    +'<button type="button" class="bkb h" onclick="event.stopPropagation();openNotes('+notesArg+')" title="Notes for this '+(top?'topic':'subject')+'">'+ic('notes')+'Notes'+(nc?' <span class="bkc">'+nc+'</span>':'')+'</button>'
    +'<button type="button" class="bkb h" onclick="event.stopPropagation();'+share+'" title="Share this '+(top?'topic':'whole subject')+' as a JSON file">'+ic('export')+'Export</button>'
    +'<button type="button" class="bkb h" onclick="event.stopPropagation();'+edit+'" title="Rename or merge this '+(top?'topic':'subject')+'">'+ic('edit')+'Edit</button>'
    +'<button type="button" class="bkb d h" onclick="event.stopPropagation();'+del+'" title="Delete this '+(top?'topic':'subject')+'">'+ic('trash')+'Delete</button>';
  if(!top){ const sq="'"+esc(s)+"'";
    h += '<button type="button" class="bkb w" onclick="event.stopPropagation();opMakeOpen('+sq+')" title="Make a short revision sheet from your notes and flagged questions">'+ic('onepager')+'<span class="bkl">Make one-pager</span></button>'
      +'<button type="button" class="bkb w" onclick="event.stopPropagation();opPick('+sq+')" title="Add the finished one-pager (HTML, PDF or image) for this subject">'+ic('upload')+'<span class="bkl">'+(opHas(s)?'Replace one-pager':'Upload one-pager')+'</span></button>'; }
  return h+'</div>';
}
function subjNoteBtn(s){ const nc=notes.filter(n=>!n.del&&n.subject===s).length; if(!nc) return '';
  return '<button type="button" class="bknote" onclick="event.stopPropagation();openNotes([{subject:\''+esc(s)+'\',topic:null}])" title="Notes for this subject" aria-label="Notes for '+escH(s)+'"><svg class="bico" aria-hidden="true"><use href="#ico-notes"/></svg>'+nc+'</button>'; }
function renderBankBreakdown(){
  const el = document.getElementById('bankBreakdown');
  if(!opIdx) opIdxLoad();
  const bySubj = {};
  liveBank().forEach(q=>{
    const s = q.subject||'General';
    if(!bySubj[s]) bySubj[s] = {count:0, topics:{}};
    bySubj[s].count++;
    const t = q.topic||'General';
    bySubj[s].topics[t] = (bySubj[s].topics[t]||0)+1;
  });
  const ord = creationOrder();
  const subjects = Object.keys(bySubj).sort(subjectCmp(ord));
  if(!subjects.length){ el.innerHTML = '<p class="empty">No questions yet.</p>'; return; }
  el.innerHTML = subjects.map(s=>{
    const expanded = expandedBankSubject===s, menu = bankOpenMenu===s;
    let topicsHtml = '';
    if(expanded){
      topicsHtml = Object.keys(bySubj[s].topics).sort(topicCmp(ord,s)).map(t=>{
        const open = bankOpenTopic===s+'\u0001'+t;
        return `<div class="hrow bkrow clickable${open?' open':''}" style="padding-left:12px;" onclick="toggleBankTopic('${esc(s)}','${esc(t)}')"><span class="bkn">${escH(t)} <span class="muted">(${bySubj[s].topics[t]})</span></span><span class="bkr">${nIcon(s,t)}</span></div>${open?bankActs('topic',s,t):''}`;
      }).join('');
    }
    return `<div class="hrow bkrow clickable" onclick="toggleBankSubject('${esc(s)}')">
        <span class="bkn">${opIcon(s)}<strong>${escH(s)}</strong> <span class="muted">(${bySubj[s].count})</span></span>
        <span class="bkr">${subjNoteBtn(s)}<button type="button" class="bkdots${menu?' on':''}" onclick="event.stopPropagation();toggleBankMenu('${esc(s)}')" aria-label="Options for this subject" aria-expanded="${menu}" title="Notes, export, one-pager, delete"><svg class="bico" aria-hidden="true"><use href="#ico-dots"/></svg></button></span>
      </div>${menu?bankActs('subject',s):''}${topicsHtml}`;
  }).join('');
}

/* ===== One-pagers: a short final-revision sheet for each subject (build index-32) =====
   MAKE: a subject's 3-dots menu > "Make one-pager" builds a JSON (your notes, flagged and wrong questions with explanations, and a ready prompt)
         that you give to Claude or any AI. The AI returns one compact, printable sheet.
   KEEP: "Upload one-pager" stores that sheet for the subject (HTML is best; PDF or an image also works). It is kept on this device and, when it is
         under 3 MB, in the online account (meta/onepagers = list, meta/op<id>_<n> = the file in 700 KB pieces), so every device has it. */
const OP_MAX_LOCAL=25*1024*1024, OP_MAX_CLOUD=3*1024*1024, OP_CHUNK=700000;
const OP_PROMPT=[
"You are helping me with final-time revision for a competitive exam (UPSC / State PCS style). The attached JSON is my own data for ONE subject: my notes (with weak-area tags), the questions I flagged or got wrong, and the explanations from my source book.",
"",
"TASK",
"Make a \"one-pager\" for last-minute revision. \"One-pager\" is only a name: it is a compact reference sheet, not literally one page. Keep it under 10 A4 pages (3-6 is typical): dense, not long. It holds the facts I keep forgetting. Leave out what I obviously know, but never leave out a topic my notes name.",
"",
"WHAT TO USE (in this order)",
"1. notes: every note, and every topic or list named in a note, must be covered fully. Tags like \"Weak area\", \"Mistake pattern\", \"To revise\" show where to focus. If a note names a category (for example political parties and founders, books and authors, newspapers, conspiracy cases, art and culture, awards), build a complete table for it using all the data in the file.",
"2. flaggedQuestions, then otherWrongQuestions: use the question, the correct answer and above all the explanation. timesWrong and attempts show how often I missed it.",
"3. otherQuestions: use them to complete the weak areas named in my notes (founders, dates, lists, matching pairs), not just as background.",
"4. You may use the web or your own knowledge to check or complete a fact. Mark facts that did not come from my data. If my note contradicts the book, show it as a trap and say why.",
"Do not judge importance only by how many questions I got wrong. My notes decide. If everything cannot fit under 10 pages, drop the least-missed question facts first, never anything my notes name, and tell me what you dropped.",
"",
"HOW TO WRITE",
"- Merge facts about the same person, event or term into ONE line of keywords. Example: Dadabhai Naoroji - Rast Goftar, Grand Old Man of India.",
"- Where a note names a category (for example \"Newspaper - founder/publisher\"), make a table of it.",
"- Arrange in chronological order wherever it helps; the sequence is what makes it easier to learn.",
"- Interlink facts (who - what - when - where). Put similar or easily confused things side by side. Add a short mnemonic only if it really helps.",
"- Separate items on a line with a highly visible coloured bold symbol such as ◆, not a plain dot. Put the keywords in bold.",
"- Group by topic under short colour-coded headings. Mark traps and commonly confused pairs in red. Highlight the most-missed facts in yellow.",
"",
"DIAGRAMS (required, do not skip)",
"- Include inline SVG visuals wherever the subject has the shape for them: a timeline strip of the main events, flow charts for sequences (conferences, negotiations, steps to a final event), family trees for organisations and parties, lanes for groups and their cases, and a schematic map where places matter (say it is approximate, not to scale).",
"- Keep the diagram text readable when printed: no smaller than 7.5 units in a 360-unit-wide drawing. Use colour consistently with the headings.",
"- Place each diagram next to the table it explains.",
"",
"LAYOUT (it must also print well on paper)",
"- One single self-contained HTML file: all CSS inside, no external fonts, images or scripts.",
"- A4 portrait, small but readable text (about 9-10 pt), narrow margins. Two columns with a thin vertical line. Do not break tables, diagrams or boxes across columns or pages.",
"- Print CSS (@page, print-color-adjust: exact) so colours are kept; it should also look fine on a phone.",
"- If you can render the page to an image, do it once before giving me the file and check that nothing overlaps or is cut off. If you cannot, say so; do not claim you checked.",
"",
"OUTPUT",
"Give me the finished HTML file as a downloadable file (not pasted as text), titled \"<Subject> - Final revision\". After it, write at most 3 lines on what you left out and which facts I should double-check. Never leave out anything I asked for without telling me."
].join('\n');
let _opTok=0, opIdx=null, opIdxP=null, _opBusy=false, _opAgain=false, _opTimer=null, _opUrl=null, _opCur=null, _opSubj=null, _opRmT=null;
const opId=s=>'op'+fnv(String(s)).replace(/[^a-z0-9]/g,'');
function opIdxLoad(){
  if(opIdx) return Promise.resolve(opIdx);
  if(opIdxP) return opIdxP;
  opIdxP=(async()=>{
    let a=null; try{ a=await idbGet('gc_op_idx'); }catch(e){ a=loadLS('gc_op_idx',null); }
    const m=new Map(); (Array.isArray(a)?a:[]).forEach(r=>{ if(r && typeof r.subject==='string' && typeof r.id==='string') m.set(r.subject,r); });
    opIdx=m; try{ renderBankBreakdown(); }catch(e){}
    return m;
  })();
  return opIdxP;
}
function opIdxSave(){ const a=[...opIdx.values()]; try{ idbSet('gc_op_idx',a).catch(()=>saveLS('gc_op_idx',a)); }catch(e){ saveLS('gc_op_idx',a); } }
function opHas(s){ const r=opIdx && opIdx.get(s); return !!(r && !r.del); }
function opIcon(s){ return opHas(s) ? '<button type="button" class="opico" onclick="event.stopPropagation();opOpen(\''+esc(s)+'\')" aria-label="Open the one-pager" title="Open the one-pager"><svg class="bico" aria-hidden="true"><use href="#ico-onepager"/></svg></button>' : ''; }
function opToB64(buf){ const u=new Uint8Array(buf); let s=''; for(let i=0;i<u.length;i+=0x8000) s+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000)); return btoa(s); }
function opFromB64(b){ const s=atob(b), u=new Uint8Array(s.length); for(let i=0;i<s.length;i++) u[i]=s.charCodeAt(i); return u.buffer; }
/* ---- upload ---- */
function opPick(s){ _opSubj=s; const f=$h('opFile'); if(!f) return; f.value=''; f.click(); }
async function opPicked(inp){
  const f=inp.files && inp.files[0]; inp.value=''; const s=_opSubj; if(!f || !s) return;
  try{ await opStore(s,f); }catch(e){ showToast((e && e.message) || 'Could not save that file.','error'); }
}
async function opShrinkImage(f){
  const url=URL.createObjectURL(f);
  try{
    const img=await new Promise((res,rej)=>{ const i=new Image(); i.onload=()=>res(i); i.onerror=()=>rej(new Error('Could not read that image.')); i.src=url; });
    const sc=Math.min(1,2400/Math.max(img.naturalWidth,img.naturalHeight));
    if(sc===1 && f.size<=OP_MAX_CLOUD) return {buf:await f.arrayBuffer(), mime:f.type||'image/png'};
    const c=document.createElement('canvas'); c.width=Math.round(img.naturalWidth*sc); c.height=Math.round(img.naturalHeight*sc);
    const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
    const b=await new Promise(r=>c.toBlob(r,'image/jpeg',0.88)); if(!b) throw new Error('Could not process that image.');
    return {buf:await b.arrayBuffer(), mime:'image/jpeg'};
  } finally { URL.revokeObjectURL(url); }
}
async function opStore(s,f){
  await opIdxLoad();
  const nm=f.name||'one-pager', low=nm.toLowerCase(); let type, mime, buf;
  if(/\.html?$/.test(low) || /html/.test(f.type)){ type='html'; mime='text/html'; buf=await f.arrayBuffer(); }
  else if(/\.pdf$/.test(low) || f.type==='application/pdf'){ type='pdf'; mime='application/pdf'; buf=await f.arrayBuffer(); }
  else if(/^image\//.test(f.type) || /\.(png|jpe?g|webp)$/.test(low)){ const r=await opShrinkImage(f); buf=r.buf; mime=r.mime; type='img'; }
  else throw new Error('Please choose an HTML, PDF or image file.');
  if(buf.byteLength>OP_MAX_LOCAL) throw new Error('That file is too large (limit 25 MB).');
  const id=opId(s), u=Date.now(), big=buf.byteLength>OP_MAX_CLOUD;
  await idbSet('gc_op_'+id,{u,type,mime,buf});
  opIdx.set(s,{id,subject:s,name:nm.slice(0,80),type,mime,size:buf.byteLength,u,ch:0,have:1,...(big?{big:1}:{})});
  opIdxSave(); try{ renderBankBreakdown(); }catch(e){} try{ scheduleBackup(); }catch(e){}   // the backup is told
  showToast('One-pager saved for '+s+(big?'. It is over 3 MB, so it stays on this device only.':'.'),big?'info':'success');
  if(!big) opCloudSoon(1500);
}
/* ---- online copy ---- */
function opCloudSoon(ms){ if(!notesCloudOn()) return; clearTimeout(_opTimer); _opTimer=setTimeout(()=>{ opCloudSync(true).catch(()=>{}); }, ms||3000); }
async function opFetchCloud(r){
  if(!notesCloudOn() || !(r.ch>0)) throw new Error('offline');
  let b64='';
  for(let i=1;i<=r.ch;i++){ const d=await dbNS.doc('meta/'+r.id+'_'+i).get(); if(!d.exists) throw new Error('missing'); const x=d.data()||{}; if(x.u!==r.u) throw new Error('version'); b64+=x.d; }
  const rec={u:r.u,type:r.type,mime:r.mime,buf:opFromB64(b64)}; await idbSet('gc_op_'+r.id,rec); return rec;
}
let _opLast=0;
async function opCloudSync(force){
  if(!notesCloudOn()) return false;
  if(!force && Date.now()-_opLast<5*60*1000) return false;
  if(_opBusy){ _opAgain=true; return false; }
  _opBusy=true; let ok=false;
  try{
    await opIdxLoad();
    do{
      _opAgain=false;
      const d=await dbNS.doc('meta/onepagers').get(), it=d.exists ? (d.data()||{}).items : null;
      const remote=(Array.isArray(it)?it:[]).filter(x=>x && typeof x.subject==='string' && typeof x.id==='string' && typeof x.u==='number');
      const cut=Date.now()-90*864e5, rmap=new Map(); remote.forEach(r=>{ if(!(r.del && r.u<cut)) rmap.set(r.subject,r); });
      let pulled=false, push=false;
      rmap.forEach((r,s)=>{ const l=opIdx.get(s); if(!l || r.u>l.u){ opIdx.set(s,{...r,have:0}); pulled=true; } });
      for(const [s,l] of [...opIdx.entries()]){
        const r=rmap.get(s); if(r && l.u<=r.u) continue;
        if(l.big){ continue; }
        if(l.del){ push=true; continue; }
        const c=await idbGet('gc_op_'+l.id); if(!c || !c.buf || c.u!==l.u) continue;
        const b64=opToB64(c.buf), n=Math.ceil(b64.length/OP_CHUNK);
        for(let i=0;i<n;i++) await dbNS.doc('meta/'+l.id+'_'+(i+1)).set({d:b64.slice(i*OP_CHUNK,(i+1)*OP_CHUNK),u:l.u,n:i+1});
        for(let i=n+1;i<=((r&&r.ch)||0);i++) await dbNS.doc('meta/'+l.id+'_'+i).delete();
        l.ch=n; push=true;
      }
      if(push){
        const items=[];
        opIdx.forEach((l,s)=>{
          const r=rmap.get(s);
          if(r && l.u<=r.u){ items.push(r); return; }                      // the online copy is the same or newer
          if(l.big || (!l.del && !(l.ch>0))){ if(r) items.push(r); return; } // never uploaded (too big, or file missing here)
          if(l.del && l.u<cut) return;
          items.push({id:l.id,subject:l.subject,name:l.name||'',type:l.type,mime:l.mime,size:l.size||0,u:l.u,ch:l.ch||0,...(l.del?{del:1}:{})});
        });
        rmap.forEach((r,s)=>{ if(!opIdx.has(s)) items.push(r); });
        await dbNS.doc('meta/onepagers').set({items:JSON.parse(JSON.stringify(items)),u:firebase.firestore.FieldValue.serverTimestamp()});
      }
      if(pulled || push){ opIdxSave(); try{ renderBankBreakdown(); }catch(e){} }
      for(const [s,l] of [...opIdx.entries()]){   // fetch what other devices added, so it also opens offline
        if(l.del || !(l.ch>0)) continue;
        let c=null; try{ c=await idbGet('gc_op_'+l.id); }catch(e){}
        if(!c || !c.buf || c.u!==l.u){ try{ await opFetchCloud(l); try{ scheduleBackup(); }catch(x){} }catch(e){} }
      }
    }while(_opAgain);
    ok=true; _opLast=Date.now();
  }catch(e){ console.warn('One-pager sync',e); }
  _opBusy=false; return ok;
}
/* ---- backup and restore of one-pagers (build index-36) ----
   Each one-pager that is on this device goes into the backup file (field "onepagers") and into the backup folder (one file each: "onepager - <id>.json").
   Restoring or merging keeps, per subject, the version with the newer time (u); a newer removal on this device is not undone. */
const _opTxt = new Map();   // 'id|u' -> file text, so a backup run does not read and convert every one-pager again
async function opBackupFiles(){
  const files={}, keep=[], live=new Set(); await opIdxLoad();
  for(const [s,r] of [...opIdx.entries()]){
    if(!r || r.del) continue;
    const p='onepager - '+r.id+'.json', key=r.id+'|'+r.u; live.add(key);
    let txt=_opTxt.get(key);
    if(!txt){
      const c=await idbGet('gc_op_'+r.id);   // a failed read throws: it must never look like "no one-pager"
      if(!c || !c.buf || c.u!==r.u){ keep.push(p); continue; }   // not on this device (yet): its old backup file stays as it is
      txt=JSON.stringify({app:'test-maker-onepager',v:1,id:r.id,subject:r.subject,name:r.name||'',type:r.type,mime:r.mime||c.mime||'',size:c.buf.byteLength,u:r.u,d:opToB64(c.buf)});
      if(txt.length<8e6) _opTxt.set(key,txt);
    }
    files[p]=txt;
  }
  [..._opTxt.keys()].forEach(k=>{ if(!live.has(k)) _opTxt.delete(k); });
  return {files,keep};
}
async function opRestoreItems(list){
  await opIdxLoad(); let n=0;
  for(const x of (list||[])){
    try{
      if(!x || typeof x.subject!=='string' || typeof x.d!=='string' || !x.type) continue;
      const u=(typeof x.u==='number' && x.u>0) ? x.u : Date.now(), l=opIdx.get(x.subject);
      if(l && l.u>=u) continue;   // this device has the same or a newer version (or a newer removal)
      const buf=opFromB64(x.d); if(!buf.byteLength || buf.byteLength>OP_MAX_LOCAL) continue;
      const id=opId(x.subject), big=buf.byteLength>OP_MAX_CLOUD;
      await idbSet('gc_op_'+id,{u,type:x.type,mime:x.mime||'',buf});
      opIdx.set(x.subject,{id,subject:x.subject,name:String(x.name||'').slice(0,80),type:x.type,mime:x.mime||'',size:buf.byteLength,u,ch:0,have:1,...(big?{big:1}:{})});
      n++;
    }catch(e){}
  }
  if(n){ opIdxSave(); try{ renderBankBreakdown(); }catch(e){} opCloudSoon(1500); }
  return n;
}
/* ---- viewer ---- */
async function opOpen(s){
  await opIdxLoad(); const r=opIdx.get(s);
  if(!r || r.del){ showToast('No one-pager for this subject yet.','info'); return; }
  let rec=null; try{ rec=await idbGet('gc_op_'+r.id); }catch(e){}
  if(!rec || !rec.buf || rec.u!==r.u){ const c=await opFetchCloud(r).catch(()=>null); if(c) rec=c; }
  if(!rec || !rec.buf){ showToast('Could not load the one-pager. Check your connection and try again.','error'); return; }
  opShow(s,r,rec);
}
function opShow(s,r,rec){
  opViewClose(true);
  const blob=new Blob([rec.buf],{type:r.type==='html'?'text/html;charset=utf-8':(rec.mime||'application/octet-stream')}); _opUrl=URL.createObjectURL(blob); _opCur={s,type:r.type,blob,name:sanitizeFilename(s)+'-one-pager.'+(r.type==='html'?'html':r.type==='pdf'?'pdf':(/png/.test(rec.mime||'')?'png':'jpg'))};
  const body = r.type==='img' ? '<div class="opimg"><img src="'+_opUrl+'" alt="One-pager"></div>'
    : r.type==='pdf' ? '<div class="oppdf" id="opPdf"><p class="muted" style="padding:14px;">Loading\u2026</p></div>'
    : '<iframe id="opFrame" title="One-pager" src="'+_opUrl+'" sandbox="allow-same-origin allow-modals allow-popups"></iframe>';
  $h('opView').innerHTML='<div class="oph"><b class="opt">'+escH(s)+'</b>'
    +'<button type="button" class="secondary sm" onclick="opPrint()">Print</button>'
    +'<button type="button" class="secondary sm" onclick="opSaveCopy()">Save</button>'
    +'<button type="button" class="secondary sm d" id="opRm" onclick="opRemoveAsk()">Remove</button>'
    +'<button type="button" class="back" onclick="opViewClose()" aria-label="Close" style="font-size:16px;">\u2715</button></div><div class="opb">'+body+'</div>';
  $h('opOverlay').classList.add('open');
  if(r.type==='pdf'){ const tok=++_opTok, host=$h('opPdf'); opRenderPdf(rec.buf,host,tok).catch(()=>{ if(_opTok===tok && host) host.innerHTML='<iframe id="opFrame" title="One-pager" src="'+_opUrl+'"></iframe><p class="muted" style="padding:8px 14px;font-size:12px;">If the page above stays blank, tap Save or Print to open the PDF in your PDF viewer.</p>'; }); }
}
async function opRenderPdf(buf,host,tok){
  const lib=await ensurePdfJs(), pdf=await lib.getDocument({data:new Uint8Array(buf.slice(0)),verbosity:0}).promise;
  const w=Math.max(280,host.clientWidth-16), dpr=Math.min(2,window.devicePixelRatio||1); host.innerHTML='';
  for(let i=1;i<=pdf.numPages;i++){
    if(_opTok!==tok) return;
    const page=await pdf.getPage(i), v0=page.getViewport({scale:1}), sc=w/v0.width, v=page.getViewport({scale:sc*dpr});
    const c=document.createElement('canvas'); c.width=Math.floor(v.width); c.height=Math.floor(v.height); c.style.width=Math.floor(v.width/dpr)+'px'; c.style.height=Math.floor(v.height/dpr)+'px'; host.appendChild(c);
    await page.render({canvasContext:c.getContext('2d'),viewport:v}).promise;
  }
}
function opViewClose(quiet){
  _opTok++; clearTimeout(_opRmT); const o=$h('opOverlay'); if(o) o.classList.remove('open');
  const v=$h('opView'); if(v) v.innerHTML='';
  if(_opUrl){ try{ URL.revokeObjectURL(_opUrl); }catch(e){} _opUrl=null; } _opCur=null;
}
function opPrint(){
  if(!_opCur) return;
  if(_opCur.type==='html'){ try{ const fr=$h('opFrame'); fr.contentWindow.focus(); fr.contentWindow.print(); return; }catch(e){} }
  if(_opUrl) window.open(_opUrl,'_blank');
}
function opSaveCopy(){ if(_opCur) triggerFileDownload(_opCur.blob,_opCur.name); }
function opRemoveAsk(){
  const b=$h('opRm'); if(!b || !_opCur) return;
  if(b.dataset.ask==='1'){ opRemove(_opCur.s); return; }
  b.dataset.ask='1'; b.textContent='Tap again to remove';
  _opRmT=setTimeout(()=>{ const x=$h('opRm'); if(x){ x.dataset.ask=''; x.textContent='Remove'; } },4000);
}
async function opRemove(s){
  const r=opIdx && opIdx.get(s); if(!r) return;
  const id=r.id, ch=r.ch||0;
  opIdx.set(s,{id,subject:s,name:'',type:r.type,mime:r.mime,size:0,u:Date.now(),del:1,ch:0,have:0});
  opIdxSave(); try{ await idbSet('gc_op_'+id,null); }catch(e){} try{ scheduleBackup(); }catch(e){}
  opViewClose(); try{ renderBankBreakdown(); }catch(e){}
  showToast('One-pager removed.','info');
  if(notesCloudOn()){ for(let i=1;i<=ch;i++) dbNS.doc('meta/'+id+'_'+i).delete().catch(()=>{}); opCloudSoon(800); }
}
document.addEventListener('keydown',e=>{ if(e.key==='Escape' && $h('opOverlay') && $h('opOverlay').classList.contains('open')) opViewClose(); });
/* ---- make: the file for the AI ---- */
let opMk=null;
function opCustomPrompt(){ return (typeof settings.opPrompt==='string' && settings.opPrompt.trim()) ? settings.opPrompt : OP_PROMPT; }
function opMakeOpen(s){
  const topics={}, row=t=>topics[t]||(topics[t]={f:0,w:0,a:0,n:0});
  liveBank().forEach(q=>{ if((q.subject||'General')!==s) return; const o=row(q.topic||'General'); if(q.flagged) o.f++; else if((q.wc||0)>0) o.w++; else o.a++; });
  let sn=0; notes.forEach(n=>{ if(n.del || n.subject!==s) return; if(n.topic==null) sn++; else row(n.topic).n++; });
  opMk={subject:s, topics, sn, sel:new Set(Object.keys(topics)), cache:null};
  opMakeDraw(); $h('opMakeOverlay').classList.add('open');
}
function opMakeClose(){ $h('opMakeOverlay').classList.remove('open'); opMk=null; }
function opMkInc(){ const g=id=>{ const e=$h(id); return !!(e && e.checked); }; return {notes:g('opcN'), flag:g('opcF'), wrong:g('opcW'), all:g('opcA')}; }
function opMakeDraw(){
  const m=opMk; if(!m) return; const T=Object.keys(m.topics);
  const tot=k=>T.reduce((a,t)=>a+m.topics[t][k],0), nN=tot('n')+m.sn;
  const old=opMkInc(), have=!!$h('opcN');
  const chk=(id,label,n,on,note)=>'<label class="opchk"><input type="checkbox" id="'+id+'"'+(on?' checked':'')+(n?'':' disabled')+' onchange="opMakeCalc()"><span>'+label+' <span class="muted">('+n+')</span>'+(note?'<br><span class="muted" style="font-size:11.5px;">'+note+'</span>':'')+'</span></label>';
  $h('opMakeBox').innerHTML='<div class="gs-head"><h4>One-pager notes</h4><button class="back" onclick="opMakeClose()" aria-label="Close" style="font-size:16px;">\u2715</button></div>'
    +'<p class="muted" style="margin:2px 0 10px;font-size:13px;"><b>'+escH(m.subject)+'</b></p>'
    +chk('opcN','My notes',nN,have?old.notes:true)
    +chk('opcF','Flagged questions',tot('f'),have?old.flag:true)
    +chk('opcW','Other questions I got wrong',tot('w'),have?old.wrong:true,'Wrong at some point, not flagged now')
    +chk('opcA','All remaining questions',tot('a'),have?old.all:false,'Only as background. Makes the file large.')
    +'<details class="opdet"><summary>Topics <span id="opTopCnt" class="muted"></span></summary><div class="oplist">'
    +'<div class="oprow2"><button type="button" class="secondary sm" onclick="opTopAll(true)">All</button><button type="button" class="secondary sm" onclick="opTopAll(false)">None</button></div>'
    +T.map((t,i)=>'<label class="opchk"><input type="checkbox" data-t="'+i+'"'+(m.sel.has(t)?' checked':'')+' onchange="opTopChg()"><span>'+escH(t)+' <span class="muted">('+(m.topics[t].f+m.topics[t].w+m.topics[t].a)+(m.topics[t].n?' \u00b7 '+m.topics[t].n+' note'+(m.topics[t].n===1?'':'s'):'')+')</span></span></label>').join('')
    +'</div></details>'
    +'<details class="opdet"><summary>Instructions for the AI</summary><textarea id="opPrompt" rows="9" oninput="opPromptChg()">'+escH(opCustomPrompt())+'</textarea>'
    +'<div class="oprow2"><button type="button" class="secondary sm" onclick="opPromptReset()">Reset</button><button type="button" class="secondary sm" onclick="opCopyPrompt()">Copy</button></div></details>'
    +'<p id="opSize" class="muted" style="margin:8px 0;font-size:12.5px;"></p>'
    +'<div class="oprow3"><button type="button" class="secondary" onclick="opDownload()">Download file</button><button type="button" class="primary" onclick="opOpenClaude()">Open Claude</button></div>'
    +'';
  opMakeCalc();
}
function opTopAll(v){ document.querySelectorAll('#opMakeBox input[data-t]').forEach(c=>{ c.checked=v; }); opTopChg(); }
function opTopChg(){ const m=opMk; if(!m) return; const T=Object.keys(m.topics); m.sel=new Set(); document.querySelectorAll('#opMakeBox input[data-t]').forEach(c=>{ if(c.checked) m.sel.add(T[+c.dataset.t]); }); m.cache=null; opMakeCalc(); }
function opMakeCalc(){
  const m=opMk; if(!m) return; m.cache=null; const T=Object.keys(m.topics), inc=opMkInc(); let q=0, n=m.sn;
  T.forEach(t=>{ if(!m.sel.has(t)) return; const o=m.topics[t]; n+=o.n; if(inc.flag) q+=o.f; if(inc.wrong) q+=o.w; if(inc.all) q+=o.a; });
  const tc=$h('opTopCnt'); if(tc) tc.textContent='('+m.sel.size+' of '+T.length+' selected)';
  const kb=Math.round((q*0.9+(inc.notes?n*0.3:0))); const el=$h('opSize'); if(!el) return;
  el.innerHTML=(inc.notes?n+' note'+(n===1?'':'s')+' \u00b7 ':'')+q+' question'+(q===1?'':'s')+' \u00b7 about '+kb+' KB'+(q>1500?'<br><span style="color:var(--red,#c0392b);">That is a lot. An AI may not accept a file this large; turn off "All remaining questions" or pick fewer topics.</span>':'');
}
function opPromptChg(){ const t=$h('opPrompt'); if(!t) return; const v=t.value.trim(); if(!v || v===OP_PROMPT.trim()) delete settings.opPrompt; else settings.opPrompt=t.value; if(opMk) opMk.cache=null; clearTimeout(opPromptChg._t); opPromptChg._t=setTimeout(()=>{ if(!dbNS || _setBase) persistSettings(); },1500); }
function opPromptReset(){ delete settings.opPrompt; const t=$h('opPrompt'); if(t) t.value=OP_PROMPT; if(opMk) opMk.cache=null; if(!dbNS || _setBase) persistSettings(); }
async function opCopyText(t,msg){
  try{ await navigator.clipboard.writeText(t); showToast(msg,'success'); return; }catch(e){}
  try{ const a=document.createElement('textarea'); a.value=t; a.style.cssText='position:fixed;opacity:0;'; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); showToast(msg,'success'); }
  catch(e){ showToast('Could not copy. Select the text and copy it by hand.','error'); }
}
function opCopyPrompt(){ const t=$h('opPrompt'); opCopyText(t?t.value:opCustomPrompt(),'Instructions copied.'); }
async function opBuild(){
  const m=opMk; if(!m) throw new Error('closed');
  if(m.cache) return m.cache;
  const s=m.subject, inc=opMkInc();
  if(!inc.notes && !inc.flag && !inc.wrong && !inc.all) throw new Error('Tick at least one thing to include.');
  const list=liveBank().filter(q=>(q.subject||'General')===s && m.sel.has(q.topic||'General') && ((inc.flag&&q.flagged)||(inc.wrong&&!q.flagged&&(q.wc||0)>0)||(inc.all&&!q.flagged&&!((q.wc||0)>0))));
  const rows={flag:[],wrong:[],other:[]};
  await qEach(list,500,part=>{ part.forEach(q=>{
    if(LEAN.has(q)) throw new Error('could not read question '+q.id+' from this device');
    const o={topic:q.topic||'General', question:String(q.text||''), options:(q.options||[]).map(x=>x.key+') '+String(x.text||'')), answer:q.correctKey};
    if(q.explanation) o.explanation=q.explanation; if(q.sourceTag) o.exams=q.sourceTag; if(q.wc) o.timesWrong=q.wc; if(q.attemptCount) o.attempts=q.attemptCount;
    (q.flagged?rows.flag:((q.wc||0)>0?rows.wrong:rows.other)).push(o);
  }); });
  const wk=n=>noteTagsOf(n).includes('Weak area')?0:1;
  const nl=inc.notes ? notes.filter(n=>!n.del && n.subject===s && (n.topic==null || m.sel.has(n.topic))).sort((a,b)=>wk(a)-wk(b)||b.u-a.u).map(n=>({topic:n.topic==null?null:n.topic, tags:noteTagsOf(n), note:n.text})) : [];
  const data={format:'testmaker-onepager-source', version:1, subject:s, exportedAt:new Date().toISOString(), instructions:$h('opPrompt')?$h('opPrompt').value:opCustomPrompt(),
    howToRead:'notes = written by the student; tags such as "Weak area" show what to focus on. flaggedQuestions = flagged by the student (usually answered wrong). otherWrongQuestions = got wrong at some point. otherQuestions = rest of the subject, background only. In each question: options are "A) text", answer is the correct option letter, explanation comes from the source book, exams = exam/year tags, timesWrong and attempts are the student\'s own history.',
    counts:{notes:nl.length, flaggedQuestions:rows.flag.length, otherWrongQuestions:rows.wrong.length, otherQuestions:rows.other.length}};
  if(inc.notes) data.notes=nl; if(inc.flag) data.flaggedQuestions=rows.flag; if(inc.wrong) data.otherWrongQuestions=rows.wrong; if(inc.all) data.otherQuestions=rows.other;
  const text=JSON.stringify(data,null,1), fname='onepager-source-'+sanitizeFilename(s)+'-'+new Date().toISOString().slice(0,10)+'.json';
  return (m.cache={text,fname,kb:Math.max(1,Math.round(text.length/1024))});
}
async function opDownload(){
  try{ showToast('Preparing the file\u2026','info'); const f=await opBuild(); await shareFile(f.text,f.fname); showToast('File ready: '+f.fname+' ('+f.kb+' KB)','success'); }
  catch(e){ showToast((e && e.message) || 'Could not make the file.','error'); }
}
async function opOpenClaude(){
  let w=null; try{ w=window.open('','_blank'); }catch(e){}   // opened in the same tap so the browser does not block it
  try{
    const f=await opBuild(), prompt=$h('opPrompt')?$h('opPrompt').value:opCustomPrompt();
    const d=JSON.parse(f.text); delete d.instructions;
    const ok=await copyText(prompt+'\n\n(The source data is pasted below this message instead of being attached as a file.)\n\nDATA (JSON):\n'+JSON.stringify(d));
    const url='https://claude.ai/new';
    if(w){ w.location.href=url; } else window.open(url,'_blank');
    showToast(ok?'Copied \u2713 Paste it in Claude and send.':'Could not copy. Tap Open Claude again.', ok?'success':'error');
  }catch(e){ if(w) try{ w.close(); }catch(x){} showToast((e && e.message) || 'Could not make the data.','error'); }
}
/* ===== Insights from Claude (build index-63) =====
   Progress tab card above "All my tests". The app builds a compact summary of the student's preparation on this device (read-only: nothing in the bank, history or
   progress is changed), hands it to Claude (share sheet / download + Open Claude / copy), and the student pastes Claude's reply back to keep it in the app.
   Settings: aiOn (switch in Profile, on unless false), aiPer (week | month | q | all), aiIns = last 5 saved replies [{at, per, text}], all synced like any setting. */
const AI_PER=[['week','Week',7],['month','Month',30],['q','3 months',90],['all','All time',0]];
function aiPerNow(){ const k=settings.aiPer; return AI_PER.find(x=>x[0]===k)||AI_PER[1]; }
function setAiOn(v){ settings.aiOn=!!v; prefPersist(); aiRender(); }
function aiSetPer(k){ settings.aiPer=k; prefPersist(); aiRender(); }
function aiPrompt(per,from,to){
  return 'This is the progress summary of my exam preparation, made by my Test Maker app. Period I chose: '+per[1]+' ('+from+' to '+to+').\n\n'
    +'Read the data and answer in English. Use only the numbers in it. Do not guess anything that is missing; if a section is empty, say so in one line.\n\n'
    +'Reply with these sections:\n'
    +'## Where I stand\n2 to 4 lines: how far I am for my exam date, goal and daily pace.\n'
    +'## Strengths\n'
    +'## Weak spots\nName the exact subjects and topics, with their numbers.\n'
    +'## Mistake pattern\nWhat my wrong answers say (conceptual, silly, revision gaps, guesses).\n'
    +'## Plan check\nAhead or behind the planner, missed days, revision backlog.\n'
    +'## Next 7 days\nA concrete day-by-day plan: subjects or topics, number of questions, and revision.\n'
    +'## One thing to change\n\n'
    +'Format: plain text, short headings that start with ##, bullets that start with "- ", no tables, no emojis, under 500 words.';
}
async function aiBuild(){
  const per=aiPerNow(), now=new Date(), pad=n=>String(n).padStart(2,'0'), notes=[];
  const dStr=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  const from=per[2]?new Date(now.getFullYear(),now.getMonth(),now.getDate()-(per[2]-1)):null;
  const H=(history||[]).filter(h=>h&&h.date&&!isNaN(+new Date(h.date))).slice().sort((a,b)=>new Date(a.date)-new Date(b.date));
  const HP=H.filter(h=>!from||new Date(h.date)>=from);
  const pct=(a,b)=>b>0?Math.round(a/b*1000)/10:null, sum=(a,f)=>a.reduce((s,x)=>s+f(x),0), ans=h=>(h.correct||0)+(h.incorrect||0);
  const agg=list=>{ const S={}, T={};
    list.forEach(h=>{ const d=dStr(new Date(h.date)); Object.keys(h.topicBreakdown||{}).forEach(k=>{ const v=h.topicBreakdown[k]||{}, p=k.split('|||'), s=p[0]||'General', t=p[1]||'General';
      const a=S[s]||(S[s]={q:0,c:0,last:''}); a.q+=v.questions||0; a.c+=v.correct||0; if(d>a.last) a.last=d;
      const b=T[k]||(T[k]={s:s,t:t,q:0,c:0,last:''}); b.q+=v.questions||0; b.c+=v.correct||0; if(d>b.last) b.last=d; }); });
    return {S:S,T:T}; };
  const A=agg(H), P=agg(HP), today=dStr(now);
  const first=H.length?dStr(new Date(H[0].date)):null;
  const out={format:'testmaker-progress-summary', version:1, generatedAt:now.toISOString(), today:today,
    period:{key:per[0], label:per[1], from:from?dStr(from):first, to:today}};
  out.howToRead='All numbers were counted by the app. accuracyPercent = right answers / answered questions. "inPeriod" means inside the chosen period, "allTime" means since the first test. Topics with very few questions are left out of the weak and strong lists. Mistake reasons (conceptual, silly, revision void, knowledge gap) are ticked by the student after a test.';
  try{
    const dl=examDays(), tgt=settings.target||500, solved=totalAttempted();
    out.exam={name:settings.examName||null, date:settings.examDate||null, daysLeft:dl};
    out.goals={bigGoalQuestions:tgt, solvedSoFar:solved, remaining:Math.max(0,tgt-solved), dailyGoal:dayGoal(), neededPerDayToFinishByExam:(dl!==null&&dl>0)?Math.ceil(Math.max(0,tgt-solved)/dl):null};
  }catch(e){ notes.push('Goals could not be read.'); }
  try{
    const aAll=sum(H,ans), cAll=sum(H,h=>h.correct||0), aP=sum(HP,ans), cP=sum(HP,h=>h.correct||0), days=new Set(HP.map(h=>dStr(new Date(h.date)))), allDays=new Set(H.map(h=>new Date(h.date).toDateString()));
    let streak=0, d=new Date(); if(!allDays.has(d.toDateString())) d.setDate(d.getDate()-1); while(allDays.has(d.toDateString())){ streak++; d.setDate(d.getDate()-1); }
    out.overall={streakDays:streak, firstTestOn:first, tests:{inPeriod:HP.length, allTime:H.length}, questionsAnswered:{inPeriod:aP, allTime:aAll},
      accuracyPercent:{inPeriod:pct(cP,aP), allTime:pct(cAll,aAll)}, avgSecondsPerQuestionInPeriod:aP?Math.round(sum(HP,h=>h.timeSec||0)/aP):null, activeDaysInPeriod:days.size};
    const live=liveBank(), t=[0,0,0,0,0]; live.forEach(q=>{ const n=q.attemptCount||0; t[n>=4?4:n]++; });
    out.bank={questions:live.length, neverPractised:t[0], solvedOnce:t[1], solvedTwice:t[2], solvedThrice:t[3], solvedMoreThanThrice:t[4], flagged:live.filter(q=>q.flagged).length, everWrong:live.filter(q=>(q.wc||0)>0).length};
  }catch(e){ notes.push('Overall numbers could not be read.'); }
  try{
    const L=settings.dayLog||{}, keys=Object.keys(L).sort(), lo=from?dStr(from):'0000-00-00';
    const ks=keys.filter(k=>k>=lo&&k<=today); let nn=0, rr=0; ks.forEach(k=>{ nn+=(L[k].n||0); rr+=(L[k].r||0); });
    const pr={newQuestions:nn, revisedQuestions:rr, daysWithPractice:ks.filter(k=>(L[k].n||0)+(L[k].r||0)>0).length};
    if(per[2] && per[2]<=30){ pr.daily=[]; for(let i=per[2]-1;i>=0;i--){ const k=dStr(new Date(now.getFullYear(),now.getMonth(),now.getDate()-i)), e=L[k]||{}; pr.daily.push({date:k,new:e.n||0,revised:e.r||0}); } }
    else { const W={}; ks.forEach(k=>{ const x=new Date(k+'T00:00:00'), m=new Date(x.getFullYear(),x.getMonth(),x.getDate()-((x.getDay()+6)%7)), wk=dStr(m), o=W[wk]||(W[wk]={weekStarting:wk,new:0,revised:0}); o.new+=L[k].n||0; o.revised+=L[k].r||0; });
      pr.weekly=Object.keys(W).sort().slice(-26).map(k=>W[k]); if(!per[2]) pr.note='Daily counts are kept for about the last 400 days.'; }
    out.practice=pr;
  }catch(e){ notes.push('Daily practice counts could not be read.'); }
  try{
    out.recentTests=HP.slice().reverse().slice(0,20).map(h=>{ const o={date:dStr(new Date(h.date)), mode:h.tm||'practice', source:h.src||null, questions:h.total, right:h.correct, wrong:h.incorrect, skipped:h.unattempted, accuracyPercent:h.accuracy, minutes:Math.round((h.timeSec||0)/60), subjects:[...new Set(Object.keys(h.topicBreakdown||{}).map(k=>k.split('|||')[0]))].slice(0,6)};
      if(h.maxMarks>0){ o.marks=h.marks; o.maxMarks=h.maxMarks; } return o; });
    if(HP.length>20) out.recentTestsNote='Only the newest 20 of '+HP.length+' tests in this period are listed.';
    if(per[2]===0||per[2]>=30){ const W={}; HP.forEach(h=>{ const x=new Date(h.date), m=new Date(x.getFullYear(),x.getMonth(),x.getDate()-((x.getDay()+6)%7)), wk=dStr(m), o=W[wk]||(W[wk]={weekStarting:wk,tests:0,answered:0,right:0}); o.tests++; o.answered+=ans(h); o.right+=h.correct||0; });
      out.weeklyAccuracy=Object.keys(W).sort().slice(-26).map(k=>({weekStarting:k,tests:W[k].tests,answered:W[k].answered,accuracyPercent:pct(W[k].right,W[k].answered)})); }
  }catch(e){ notes.push('The test list could not be read.'); }
  try{
    const live=liveBank(), BS={}; live.forEach(q=>{ const s=q.subject||'General', b=BS[s]||(BS[s]={n:0,att:0,fl:0,wr:0}); b.n++; if((q.attemptCount||0)>0) b.att++; if(q.flagged) b.fl++; if((q.wc||0)>0) b.wr++; });
    const names=[...new Set([...Object.keys(BS),...Object.keys(A.S)])];
    out.subjects=names.map(s=>{ const b=BS[s]||{n:0,att:0,fl:0,wr:0}, a=A.S[s]||{q:0,c:0,last:''}, p=P.S[s]||{q:0,c:0};
      const weak=Object.values(A.T).filter(t=>t.s===s&&t.q>=5).sort((x,y)=>x.c/x.q-y.c/y.q).slice(0,5).map(t=>({topic:t.t,questions:t.q,accuracyPercent:pct(t.c,t.q)}));
      return {subject:s, questionsInBank:b.n, practisedAtLeastOnce:b.att, neverPractised:b.n-b.att, flagged:b.fl, everWrong:b.wr, answeredInPeriod:p.q, accuracyInPeriod:pct(p.c,p.q), answeredAllTime:a.q, accuracyAllTime:pct(a.c,a.q), lastPractised:a.last||null, daysSincePractised:a.last?Math.round((Date.parse(today)-Date.parse(a.last))/864e5):null, weakestTopicsAllTime:weak}; })
      .sort((x,y)=>y.answeredInPeriod-x.answeredInPeriod||y.questionsInBank-x.questionsInBank).slice(0,30);
    const row=t=>({subject:t.s,topic:t.t,questions:t.q,accuracyPercent:pct(t.c,t.q),lastPractised:t.last});
    const byAcc=(T,minQ)=>Object.values(T).filter(t=>t.q>=minQ).sort((x,y)=>x.c/x.q-y.c/y.q||y.q-x.q);
    out.weakTopics={inPeriod:byAcc(P.T,5).slice(0,12).map(row), allTime:byAcc(A.T,10).slice(0,12).map(row)};
    out.strongTopics={inPeriod:byAcc(P.T,10).reverse().slice(0,5).map(row)};
  }catch(e){ notes.push('Subjects and topics could not be read.'); }
  try{
    const QR=HP.filter(h=>Array.isArray(h.qr)&&h.qr.length);
    if(QR.length){ const n={c:0,s:0,r:0,k:0,p:0}; let sure=0, unsure=0, hasC=false;
      QR.forEach(h=>h.qr.forEach(r=>{ if(!r) return; if(r.c) hasC=true; if(!r.o){ if(r.g&&n[r.g]!==undefined) n[r.g]++; else n.p++; if(r.c==='s') sure++; } else if(r.c&&r.c!=='s') unsure++; }));
      out.mistakes={testsWithDetailedAnalysis:QR.length, wrongAnswersByReason:{conceptual:n.c, silly:n.s, revisionVoid:n.r, knowledgeGap:n.k, notClassifiedYet:n.p},
        studentGoal:'conceptual + silly mistakes below 2% of the questions of a test, five tests in a row',
        conceptualPlusSillyPercentLastTests:QR.slice(-5).map(h=>({date:dStr(new Date(h.date)), percent:pct(h.qr.filter(r=>r&&!r.o&&(r.g==='c'||r.g==='s')).length,h.total)}))};
      if(hasC) out.confidence={wrongButMarkedSure:sure, rightButUnsure:unsure};
    } else notes.push('No test in this period has a detailed mistake analysis.');
  }catch(e){ notes.push('Mistake analysis could not be read.'); }
  try{
    await plSeenLoad();
    if(plHas()){ const Pl=plP(), cov=plCover(), items=Object.keys(Pl.subs).map(s=>({s:s,inf:plInfo(Pl,s,Pl.subs[s],cov[s]||plEC())})).filter(x=>x.inf);
      const mi=plMissed(Pl,items);
      out.planner={subjects:items.map(x=>{ const c=x.inf.cur; if(!c) return {subject:x.s, status:'all stages complete'};
        const o={subject:x.s, stage:plStageName(c), status:c.status, doneQuestions:c.dn, plannedEnd:c.e||null}; if(c.total&&c.status!=='wait'){ o.shouldBeAt=plShouldAt(c); if(c.status==='behind'||c.status==='overdue'){ const b=plBehindBy(c); o.behindByQuestions=b.q; o.behindByDaysOfWork=b.days; } } return o; }),
        studyDaysInLast14:mi.tot, studyDaysTargetMissed:mi.miss, planShiftedLaterByDays:Pl.shd||0};
    } else out.planner=null;
  }catch(e){ notes.push('The planner could not be read.'); }
  try{ const sm=smartOn(); out.revision={method:sm?'smart pool':'fixed review days', dueNow:(sm?smartDue():srDue()).length}; }catch(e){ notes.push('Revision numbers could not be read.'); }
  if(notes.length) out.notes=notes;
  const prompt=aiPrompt(per,out.period.from||today,today);
  const body=JSON.stringify(out,null,1);
  const file=JSON.stringify(Object.assign({instructions:prompt},out),null,1);
  return {prompt:prompt, file:file, plain:prompt+'\n\nDATA (JSON):\n'+body, fname:'progress-summary-'+per[0]+'-'+today+'.json', kb:Math.max(1,Math.round(file.length/1024))};
}
async function aiDownload(){
  try{ showToast('Preparing the file…','info'); const f=await aiBuild(); await shareFile(f.file,f.fname); showToast('File ready: '+f.fname+' ('+f.kb+' KB)','success'); }
  catch(e){ showToast((e&&e.message)||'Could not make the file.','error'); }
}
async function aiCopy(){
  try{ const f=await aiBuild(); await opCopyText(f.plain,'Summary copied. Paste it into Claude.'); }
  catch(e){ showToast((e&&e.message)||'Could not make the summary.','error'); }
}
async function aiOpenClaude(pre){
  let w=null; try{ w=window.open('','_blank'); }catch(e){}   // opened in the same tap so the browser does not block it
  try{
    const f=pre||await aiBuild();
    const ok=await copyText(f.plain);
    const url='https://claude.ai/new';
    if(w){ w.location.href=url; } else window.open(url,'_blank');
    showToast(ok?'Copied \u2713 Paste it in Claude and send.':'Could not copy. Tap Open Claude again.', ok?'success':'error');
  }catch(e){ if(w) try{ w.close(); }catch(x){} showToast((e && e.message) || 'Could not make the summary.','error'); }
}
/* Claude's reply, kept in the app (last 5, newest first) */
function aiReplyErr(m){ const e=$h('aiReplyErr'); if(e) e.textContent=m||''; }
function aiReplyOpen(){ const t=$h('aiReplyIn'); if(t) t.value=''; aiReplyErr(''); $h('aiOverlay').classList.add('open'); setTimeout(()=>{ try{ t.focus(); }catch(e){} },50); }
function aiReplyClose(){ $h('aiOverlay').classList.remove('open'); }
async function aiReplyPaste(){
  try{ const t=await navigator.clipboard.readText(); if(t&&t.trim()){ $h('aiReplyIn').value=t; aiReplyErr(''); } else aiReplyErr('The clipboard is empty. Copy Claude’s reply first.'); }
  catch(e){ aiReplyErr('Paste is blocked here. Tap in the box and paste by hand.'); }
}
function aiReplySave(){
  const t=($h('aiReplyIn').value||'').trim();
  if(t.length<20){ aiReplyErr('Paste Claude’s reply first.'); return; }
  const list=Array.isArray(settings.aiIns)?settings.aiIns.slice():[];
  list.unshift({at:new Date().toISOString(), per:aiPerNow()[0], text:t.slice(0,12000)});
  settings.aiIns=list.slice(0,5); prefPersist(); aiReplyClose(); aiRender(); showToast('Reply saved','success');
}
function aiReplyDel(at){
  if(!confirm('Delete this reply?')) return;
  settings.aiIns=(Array.isArray(settings.aiIns)?settings.aiIns:[]).filter(x=>x.at!==at); prefPersist(); aiRender();
}
/* A small safe renderer for what Claude writes: headings, bullets, numbers, bold, tables. Everything is escaped first. */
function aiMd(src){
  const inl=s=>escH(s).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/`([^`]+)`/g,'<code>$1</code>');
  const L=String(src).replace(/\r/g,'').split('\n'); let h='', list='', i=0;
  const end=()=>{ if(list){ h+='</'+list+'>'; list=''; } };
  while(i<L.length){ const ln=L[i], t=ln.trim(); let m;
    if(!t){ end(); i++; continue; }
    if(/^\|.*\|$/.test(t)){ end(); const rows=[]; while(i<L.length && /^\|.*\|$/.test(L[i].trim())){ rows.push(L[i].trim()); i++; }
      const cells=r=>r.slice(1,-1).split('|').map(c=>c.trim()); const body=rows.filter(r=>!/^\|[\s:|-]+\|$/.test(r));
      h+='<table>'+body.map((r,k)=>'<tr>'+cells(r).map(c=>'<'+(k?'td':'th')+'>'+inl(c)+'</'+(k?'td':'th')+'>').join('')+'</tr>').join('')+'</table>'; continue; }
    if((m=t.match(/^#{1,4}\s+(.*)$/))){ end(); h+='<div class="h">'+inl(m[1])+'</div>'; }
    else if(/^(-{3,}|\*{3,})$/.test(t)){ end(); h+='<hr>'; }
    else if((m=t.match(/^[-*•]\s+(.*)$/))){ if(list!=='ul'){ end(); h+='<ul>'; list='ul'; } h+='<li>'+inl(m[1])+'</li>'; }
    else if((m=t.match(/^\d+[.)]\s+(.*)$/))){ if(list!=='ol'){ end(); h+='<ol>'; list='ol'; } h+='<li>'+inl(m[1])+'</li>'; }
    else { end(); h+='<p>'+inl(t)+'</p>'; }
    i++; }
  end(); return h;
}
function aiRender(){
  const tile=$h('hmAi'); if(tile) tile.style.display=(settings.aiOn===false)?'none':'';   // Home tile (build index-76; the card moved off the Progress tab)
  const host=$h('aiBody'); if(!host) return;
  if(settings.aiOn===false){ host.innerHTML=''; aiSheetClose(); return; }
  const per=aiPerNow(), reps=Array.isArray(settings.aiIns)?settings.aiIns:[];
  const when=at=>{ try{ return new Date(at).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}); }catch(e){ return ''; } };
  const lbl=k=>(AI_PER.find(x=>x[0]===k)||['','']) [1];
  const rep=(r,open)=>'<details class="ai-rep"'+(open?' open':'')+'><summary><span>'+escH(when(r.at))+' · '+escH(lbl(r.per))+'</span><span class="muted" style="font-weight:600;">'+CHV+'</span></summary><div class="ai-md">'+aiMd(r.text)+'</div>'
    +'<div style="padding-bottom:10px;"><button type="button" class="secondary" style="width:100%;" onclick="aiReplyDel(\''+escH(r.at)+'\')">Delete reply</button></div></details>';
  let h='<p class="muted" style="margin:0;font-size:13px;">Send your progress to Claude and get a review of where you stand.</p>'
    +'<div class="chips" style="justify-content:flex-start;margin:10px 0;">'+AI_PER.map(x=>'<button type="button" class="'+(x[0]===per[0]?'on':'')+'" onclick="aiSetPer(\''+x[0]+'\')">'+x[1]+'</button>').join('')+'</div>'
    +'<button type="button" class="primary" style="width:100%;" onclick="aiOpenClaude()">Open Claude with my summary</button>'
    +'<div class="row pair" style="margin-top:8px;"><button type="button" class="secondary" style="flex:1;" onclick="aiDownload()">Download file</button><button type="button" class="secondary" style="flex:1;" onclick="aiCopy()">Copy text</button></div>'
    +'<button type="button" class="secondary" style="width:100%;margin-top:8px;" onclick="aiReplyOpen()">Paste Claude’s reply</button>';
  if(reps.length){ h+=rep(reps[0],true); if(reps.length>1) h+='<details class="ai-rep"><summary><span>Earlier replies ('+(reps.length-1)+')</span><span class="muted" style="font-weight:600;">'+CHV+'</span></summary>'+reps.slice(1).map(r=>rep(r,false)).join('')+'</details>'; }
  host.innerHTML=h;
}
function aiSheetOpen(){ try{ aiRender(); }catch(e){} const o=$h('aiHomeOv'); if(o) o.classList.add('open'); }
function aiSheetClose(){ const o=$h('aiHomeOv'); if(o) o.classList.remove('open'); }
/* ===== Planner "seen only" questions in the online account: meta/seen1, seen2 ... (15,000 ids each), merged by union ===== */
const SEEN_CHUNK=15000; let _sBusy=false, _sDirty=false, _sTimer=null, _sLast=0;
function seenCloudSoon(ms){ if(!notesCloudOn()) return; _sDirty=true; clearTimeout(_sTimer); _sTimer=setTimeout(()=>{ seenCloudSync(true).catch(()=>{}); }, ms||6000); }
async function seenCloudSync(force){
  if(!notesCloudOn() || _sBusy) return false;
  if(!force && !_sDirty && Date.now()-_sLast<10*60*1000) return false;
  _sBusy=true; _sDirty=false; let ok=false;
  try{
    await plSeenLoad();
    const remote=new Set(); let rc=0;
    for(let i=1;i<=30;i++){ const d=await dbNS.doc('meta/seen'+i).get(); if(!d.exists) break; rc=i; const a=(d.data()||{}).ids; if(Array.isArray(a)) a.forEach(x=>{ if(typeof x==='string') remote.add(x); }); }
    let pulled=false, push=false;
    remote.forEach(id=>{ if(!plSeen.has(id)){ plSeen.add(id); pulled=true; } });
    plSeen.forEach(id=>{ if(!remote.has(id)) push=true; });
    if(pulled){ const a=Array.from(plSeen); try{ await idbSet('gc_seen',a); }catch(e){ saveLS('gc_seen',a); } try{ renderHome(); }catch(e){} }
    if(push){
      const all=Array.from(plSeen).sort(), k=Math.max(1,Math.ceil(all.length/SEEN_CHUNK));
      for(let i=0;i<k;i++) await dbNS.doc('meta/seen'+(i+1)).set({ids:all.slice(i*SEEN_CHUNK,(i+1)*SEEN_CHUNK),u:firebase.firestore.FieldValue.serverTimestamp()});
      for(let i=k+1;i<=rc;i++) await dbNS.doc('meta/seen'+i).delete();
    }
    _sLast=Date.now(); ok=true;
  }catch(e){ console.warn('Seen sync',e); }
  _sBusy=false; return ok;
}

/* ---------- Test running: one question at a time ---------- */
function shuffle(arr){ const a=arr.slice(); for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
/* ---------- Order of subjects and topics: the one added first comes first ----------
   Every question id carries the time it was added ("q" + milliseconds), so a subject or topic is placed by its OLDEST
   question. Adding more questions to an existing topic never moves it; a brand-new topic goes to the end of the list.
   Questions with an older id format keep their position in the bank. (Names with the same time fall back to A-Z.) */
function qCreated(q, i){ const m = /^q(\d{12,14})/.exec(String(q.id||'')); return m ? Number(m[1]) : 8e15 + i; }
function creationOrder(){
  const s = new Map(), t = new Map();
  bank.forEach((q,i)=>{
    const c = qCreated(q,i), sj = q.subject||'General', k = sj+'\u0001'+(q.topic||'General');
    if(!s.has(sj) || c < s.get(sj)) s.set(sj, c);
    if(!t.has(k) || c < t.get(k)) t.set(k, c);
  });
  /* Topics that came from a PDF remember the book and the page they start on (settings.tpos). Topics of one book in one subject
     sit together, where the first of them was added, and inside that group they follow the book's page order, whatever session
     each one was added in. Topics without that note keep the order they were added. */
  const tp = (typeof settings!=='undefined' && settings && settings.tpos) || {}, bg = {}, tg = new Map();
  t.forEach((c,k)=>{ const p=tp[k]; if(p && p.b){ const gk=k.split('\u0001')[0]+'\u0001'+p.b; if(!(gk in bg) || c<bg[gk]) bg[gk]=c; } });
  t.forEach((c,k)=>{ const p=tp[k]; tg.set(k, (p && p.b) ? {g:bg[k.split('\u0001')[0]+'\u0001'+p.b], p:p.p} : {g:c, p:0}); });
  return {s, t, tg};
}
function bookKey(n){ return String(n||'').toLowerCase().replace(/\.pdf$/,'').replace(/\s*\(\d+\)$/,'').replace(/[^a-z0-9]/g,'').slice(0,60); }
function tposNote(sj, tp, bk, bp){   // remembers where in its book a topic starts (the earliest page wins); true when something changed
  bk=String(bk||''); bp=+bp; if(!bk || !(bp>0)) return false;
  const k=(sj||'General')+'\u0001'+(tp||'General'), m=settings.tpos || (settings.tpos={}), c=m[k];
  if(c && (c.b!==bk || c.p<=bp)) return false;
  m[k]={b:bk, p:bp}; return true;
}
function subjectCmp(ord){ return (a,b)=>{ const x = ord.s.has(a)?ord.s.get(a):9e15, y = ord.s.has(b)?ord.s.get(b):9e15; return x!==y ? x-y : String(a).localeCompare(String(b)); }; }
function topicCmp(ord, subj){ return (a,b)=>{ const ka = subj+'\u0001'+a, kb = subj+'\u0001'+b;
  if(ord.tg){ const A=ord.tg.get(ka), B=ord.tg.get(kb); if(A && B){ if(A.g!==B.g) return A.g-B.g; if(A.p!==B.p) return A.p-B.p; } }
  const x = ord.t.has(ka)?ord.t.get(ka):9e15, y = ord.t.has(kb)?ord.t.get(kb):9e15; return x!==y ? x-y : String(a).localeCompare(String(b)); }; }
/* ---------- Multi-select subject/topic filter for test creation ---------- */
function getSubjectTopicsMap(){
  const map = {};
  testPool().forEach(q=>{
    const s = q.subject || 'General';
    const t = q.topic || 'General';
    if(!map[s]) map[s] = new Set();
    map[s].add(t);
  });
  const out = {};
  const ord = creationOrder();
  Object.keys(map).sort(subjectCmp(ord)).forEach(s=>{ out[s] = [...map[s]].sort(topicCmp(ord,s)); });
  return out;
}
function materializeSelection(){
  if(testFilterSel === null){
    const map = pickerMap();
    testFilterSel = {};
    Object.keys(map).forEach(s=>{ testFilterSel[s] = 'all'; });
  }
}
function subjectCheckState(subject){
  if(testFilterSel === null) return 'all';
  const cur = testFilterSel[subject];
  if(cur === 'all') return 'all';
  if(cur instanceof Set && cur.size>0) return 'partial';
  return 'none';
}
function topicChecked(subject, topic){
  if(testFilterSel === null) return true;
  const cur = testFilterSel[subject];
  if(cur === 'all') return true;
  if(cur instanceof Set) return cur.has(topic);
  return false;
}
function toggleFilterSubject(subject){
  materializeSelection();
  if(testFilterSel[subject] === 'all') delete testFilterSel[subject];
  else testFilterSel[subject] = 'all';
  renderFilterTree(); updateFilterSummary();
}
function toggleFilterTopic(subject, topic){
  materializeSelection();
  const topics = pickerMap()[subject] || [];
  const cur = testFilterSel[subject];
  let set;
  if(cur === 'all') set = new Set(topics);
  else if(cur instanceof Set) set = new Set(cur);
  else set = new Set();
  if(set.has(topic)) set.delete(topic); else set.add(topic);
  if(set.size === 0) delete testFilterSel[subject];
  else if(set.size === topics.length) testFilterSel[subject] = 'all';
  else testFilterSel[subject] = set;
  renderFilterTree(); updateFilterSummary();
}
function toggleFilterExpand(subject){
  if(expandedFilterSubjects.has(subject)) expandedFilterSubjects.delete(subject);
  else expandedFilterSubjects.add(subject);
  renderFilterTree();
}
function toggleFilterFlagged(){
  if(!testMixFlagged && !bank.some(q=>q.flagged)) return;
  if(!testMixFlagged){ testMixFlagged = true; if(testFilterSel===null) testFilterSel = {}; }
  else testMixFlagged = false;
  renderFilterTree(); updateFilterSummary();
}
function selectAllFilters(){ testMixFlagged = false; testFilterSel = null; renderFilterTree(); updateFilterSummary(); }
function clearAllFilters(){ testMixFlagged = false; testFilterSel = {}; renderFilterTree(); updateFilterSummary(); }
function toggleFilterPicker(){
  filterPickerOpen = !filterPickerOpen;
  document.getElementById('filterPicker').style.display = filterPickerOpen ? 'block' : 'none';
  document.getElementById('filterToggleBtn').textContent = filterPickerOpen ? 'Done' : 'Choose';
  if(filterPickerOpen){ setupPanelsClose('filter'); renderFilterTree(); }
}
/* Test setup (Choose your own): only one panel is open at a time, so the screen stays calm.
   keep = the panel that is being opened ('filter' = Choose, 'opts' = More options, 'exam' = Exam & year, which lives inside More options); no keep = close all.
   Closing a panel loses nothing: what was picked stays in the summary line. */
function setupPanelsClose(keep){
  try{
    if(keep!=='filter' && filterPickerOpen) toggleFilterPicker();
    if(keep!=='exam' && keep!=='opts' && examPickerOpen) toggleExamPicker();
    const d=document.getElementById('tmOpts'); if(d && keep!=='opts' && keep!=='exam' && d.open) d.open=false;
  }catch(e){ console.warn(e); }
}
/* The PYQ list (pyq-data.js, last 10 papers) as a lookup: 'subject\u0001chapter' in lower case -> {s, t, n: questions asked in PYQ_FROM..PYQ_TO, r: asked in the last 3 of those papers}. */
let _pyqIx=null;
function pyqIndex(){
  const D=window.PYQ_DATA; if(!D || !D.themes) return null;
  if(_pyqIx && _pyqIx.n===D.themes.length) return _pyqIx;
  const m=new Map(), y1=PYQ_TO-D.from, i0=Math.max(0,PYQ_FROM-D.from);
  D.themes.forEach((th,ti)=>{ let n=0, r=0; for(let i=i0;i<=y1 && i<th[2].length;i++){ n+=th[2][i]||0; if(i>y1-3) r+=th[2][i]||0; } m.set(th[0].toLowerCase()+'\u0001'+th[1].toLowerCase(),{s:th[0],t:th[1],n:n,r:r,i:ti}); });
  _pyqIx={n:D.themes.length,m:m}; return _pyqIx;
}
/* Distinct questions (build index-82). window.PYQ_Q = one row per UPSC question: [year, [chapter numbers], id]; the numbers point into PYQ_DATA.themes and the FIRST one is the
   main chapter, which decides the question's subject. A chapter's number in the picker counts every question that needed it (a question can sit in up to 3 chapters), but the
   subject's number and the "% covered" count each question ONCE: byCh[chapter] = the questions that needed it, subj[subject] = how many questions have that subject as their
   main one, subjOf[question] = that subject. */
let _pyqQx=null;
function pyqQIndex(){
  const D=window.PYQ_DATA, Q=window.PYQ_Q; if(!D || !D.themes || !Q || !Q.length) return null;
  if(_pyqQx && _pyqQx.n===Q.length && _pyqQx.c===D.themes.length) return _pyqQx;
  const th=D.themes, byCh=th.map(()=>[]), subj={}, subjOf=[];
  Q.forEach((r,i)=>{ if(r[0]<PYQ_FROM || r[0]>PYQ_TO || !th[r[1][0]]) return; const s=th[r[1][0]][0]; subjOf[i]=s; subj[s]=(subj[s]||0)+1; r[1].forEach(c=>{ if(byCh[c]) byCh[c].push(i); }); });
  _pyqQx={n:Q.length, c:th.length, byCh:byCh, subj:subj, subjOf:subjOf}; return _pyqQx;
}
/* Picker list = the topics that have questions in the bank + every chapter asked in the last 10 papers (shown with 0 uploaded). 0 uploaded and 0 asked stays hidden. */
function pickerMap(st){
  st=st||pyqStats(); const base=getSubjectTopicsMap(), out={};
  Object.keys(base).forEach(s=>{ out[s]=base[s].slice(); });
  Object.keys(st.t).forEach(s=>{ Object.keys(st.t[s]).forEach(tp=>{ const o=st.t[s][tp]; if(!o.all && !(o.pyq>0)) return; if(!out[s]) out[s]=[]; if(out[s].indexOf(tp)<0) out[s].push(tp); }); });
  return out;
}
/* PYQ numbers for the picker: per topic, how many questions are in the bank (All) and how many times it was asked in the last 10 years of papers (PYQ).
   Every exam tag with a year counts once, so a question asked in two years counts twice. When the bank has UPSC papers, only those are counted. */
function pyqStats(){
  const lb=testPool(); let maxY=0, hasU=false;
  lb.forEach(q=>{ if(!q.sourceTag) return; examEntries(q.sourceTag).forEach(e=>{ if(e.year && e.key.indexOf('upsc')===0) hasU=true; }); });
  const ok=e=>e.year && (!hasU || e.key.indexOf('upsc')===0);
  lb.forEach(q=>{ if(!q.sourceTag) return; examEntries(q.sourceTag).forEach(e=>{ if(ok(e) && e.year>maxY) maxY=e.year; }); });
  const t={}, sj={}; let has=false;
  lb.forEach(q=>{
    const s=q.subject||'General', tp=q.topic||'General';
    const o=(t[s]=t[s]||{})[tp]=(t[s][tp]||{all:0,pyq:0}), so=sj[s]=(sj[s]||{all:0,pyq:0});
    o.all++; so.all++;
    if(q.sourceTag && maxY) examEntries(q.sourceTag).forEach(e=>{ if(ok(e) && e.year>maxY-(PYQ_TO-PYQ_FROM+1)){ o.pyq++; so.pyq++; has=true; } });
  });
  /* A topic's PYQ number: what the student typed in Profile > Previous year questions (settings.pyqN), else the Civilsdaily number for that subtopic (pyq-data.js,
     asked in PYQ_FROM to PYQ_TO), else the questions of the bank that carry an exam year (the automatic count above). */
  const man=(typeof settings!=='undefined' && settings && settings.pyqN) || {}, ix=pyqIndex();
  const dsubs=ix?Array.from(new Set(Array.from(ix.m.values(),v=>v.s))):[];
  const dsFor=s=>{ const l=String(s).toLowerCase(); return dsubs.find(d=>d.toLowerCase()===l) || (ix && pyqSubjFor(s)) || s; };
  const look=(s,tp)=>ix ? ix.m.get(dsFor(s).toLowerCase()+'\u0001'+String(tp).toLowerCase()) : null;
  Object.keys(t).forEach(s=>{ Object.keys(t[s]).forEach(tp=>{ const o=t[s][tp], e=look(s,tp), k=e?pyqKey(e.s,e.t):pyqKey(s,tp), v=man[k]; o.auto=o.pyq; o.rec=e?e.r:0; o.ci=e?e.i:null;
    if(typeof v==='number' && v>=0){ o.pyq=v; o.man=true; has=true; } else if(e){ o.pyq=e.n; has=true; } }); });
  /* Every chapter of the PYQ list is added to the picker's numbers, also where 0 questions are uploaded (build index-78), so what was asked is visible before the questions exist.
     The subject's PYQ number is the sum of ALL its chapters: it is the denominator of the coverage line. */
  if(ix){ const bankKeys=Object.keys(t);
    ix.m.forEach(e=>{ const s=bankKeys.find(b=>dsFor(b)===e.s) || e.s; const ts=(t[s]=t[s]||{});
      if(Object.keys(ts).some(x=>x.toLowerCase()===e.t.toLowerCase())) return;
      const v=man[pyqKey(e.s,e.t)], n=(typeof v==='number'&&v>=0)?v:e.n; ts[e.t]={all:0,pyq:n,auto:0,rec:e.r,ci:e.i,man:(typeof v==='number'&&v>=0)}; has=true; if(!sj[s]) sj[s]={all:0,pyq:0,auto:0}; }); }
  Object.keys(t).forEach(s=>{ let tot=0, au=0; Object.keys(t[s]).forEach(tp=>{ tot+=t[s][tp].pyq; au+=(t[s][tp].auto||0); }); sj[s]=sj[s]||{all:0,pyq:0}; sj[s].pyq=tot; sj[s].auto=au;
    /* build index-82: the subject's number is its real count of distinct questions, not the total of its chapters (shared questions would be counted twice) */
    const qx=pyqQIndex(), ds=dsFor(s); sj[s].ds=ds; if(qx && qx.subj[ds]!=null){ sj[s].pyq=qx.subj[ds]; sj[s].dq=true; } });
  return {t:t, sj:sj, has:has};
}
function hyCalc(st){
  const map=pickerMap(st), qx=pyqQIndex(); let sel=0, base=0, nt=0; const subs=[], hit=new Set(), ds=new Set();
  Object.keys(map).forEach(s=>{
    if(subjectCheckState(s)==='none') return;
    const so=st.sj[s]||{pyq:0}; subs.push(s);
    if(so.dq){ if(!ds.has(so.ds)){ ds.add(so.ds); base+=so.pyq; } } else base+=so.pyq;
    map[s].forEach(tp=>{ if(topicChecked(s,tp)){ nt++; const o=(st.t[s]||{})[tp]||{pyq:0};
      if(qx && so.dq){ if(o.ci!=null && qx.byCh[o.ci]) qx.byCh[o.ci].forEach(i=>hit.add(i)); }   // each question once, however many ticked chapters it needed
      else sel+=o.pyq; } });
  });
  if(qx) hit.forEach(i=>{ if(ds.has(qx.subjOf[i])) sel++; });   // only questions whose subject is among the selected subjects, so the figure can never pass 100%
  return {sel:sel,base:base,nt:nt,subs:subs};
}
/* One sentence: "6 topics cover 81% of your Polity PYQs." The denominator is the PYQ total of the subjects that have something selected (all their chapters, also those with 0 uploaded). */
function hyLine(st){
  if(!st.has) return '';
  const c=hyCalc(st); if(!c.base) return '';
  let pc=Math.round(100*c.sel/c.base); if(pc===100 && c.sel<c.base) pc=99;
  const all=c.subs.length===Object.keys(pickerMap(st)).length, n=c.subs.length;
  const of = (all && n>1) ? 'your PYQs' : n>3 ? 'your PYQs in '+n+' subjects' : 'your '+(n>1 ? c.subs.slice(0,-1).join(', ')+' and '+c.subs[n-1] : c.subs[0])+' PYQs';
  return '<b>'+c.nt+' topic'+(c.nt===1?'':'s')+'</b> cover'+(c.nt===1?'s':'')+' <b>'+pc+'%</b> of '+escH(of)+'.';
}
function hyRender(st){
  st=st||pyqStats(); const ln=document.getElementById('hyLine'); if(!ln) return;
  const t=hyLine(st); ln.innerHTML=t; ln.style.display=t?'block':'none';
}
function renderFilterTree(){
  const el = document.getElementById('filterTree');
  if(!el) return;
  renderKindRow();
  const st=pyqStats(), map = pickerMap(st), ser=testKindNow()==='series';   // build index-78: the PYQ numbers show for test series too
  let subjects = Object.keys(map);
  if(!subjects.length){ el.innerHTML = '<p class="empty">'+(ser?'No questions yet. Upload a test and it appears here.':'No PYQs yet.')+'</p>'; hyRender(st); return; }
  const pq=(s,tp)=>((st.t[s]||{})[tp]||{all:0,pyq:0,rec:0});
  if(st.has){ subjects=subjects.slice().sort((a,b)=>((st.sj[b]||{pyq:0}).pyq-(st.sj[a]||{pyq:0}).pyq)); }
  const fc = bank.filter(q=>q.flagged).length;
  const flagRow = `<div class="filter-subj">
        <input type="checkbox" class="flag-cb" ${testMixFlagged?'checked':''} ${(fc||testMixFlagged)?'':'disabled'} onchange="toggleFilterFlagged()">
        <span class="sname" onclick="toggleFilterFlagged()">\uD83D\uDEA9 Flagged questions <span class="muted" style="font-weight:400;">(${fc}) \u00b7 from any subject</span></span>
      </div>`;
  /* column names sit inside the list, directly above their numbers, and stay while scrolling */
  const head = st.has ? '<div class="pyq-head"><span>Uploaded</span><span>PYQ '+(PYQ_TO-PYQ_FROM+1)+'y</span></div>' : '';
  el.innerHTML = flagRow + head + subjects.map(s=>{
    let topics = map[s];
    if(st.has) topics=topics.slice().sort((a,b)=>(pq(s,b).pyq-pq(s,a).pyq)||((pq(s,b).rec||0)-(pq(s,a).rec||0))||(pq(s,b).all-pq(s,a).all));
    const expanded = expandedFilterSubjects.has(s), so=st.sj[s]||{all:0,pyq:0};
    const topicsHtml = expanded ? topics.map(t=>
      `<label class="filter-topic"><input type="checkbox" ${topicChecked(s,t)?'checked':''} onchange="toggleFilterTopic('${esc(s)}','${esc(t)}')"><span style="flex:1;min-width:0;">${escH(t)}</span><span class="pyqn">${pq(s,t).all}</span>${st.has?`<span class="pyqn y">${pq(s,t).pyq}</span>`:''}</label>`
    ).join('') : '';
    return `<div class="filter-subj">
        <input type="checkbox" class="subj-cb" ${subjectCheckState(s)==='all'?'checked':''} onchange="toggleFilterSubject('${esc(s)}')">
        <span class="sname" onclick="toggleFilterExpand('${esc(s)}')">${escH(s)}</span>
        <span class="pyqn">${so.all}</span>${st.has?`<span class="pyqn y">${so.pyq}</span>`:''}
        <button class="filter-expand" onclick="toggleFilterExpand('${esc(s)}')">${expanded?'\u25BE':'\u25B8'}</button>
      </div>${topicsHtml}`;
  }).join('');
  const cbs = el.querySelectorAll('.subj-cb');
  cbs.forEach((cb,i)=>{ cb.indeterminate = (subjectCheckState(subjects[i]) === 'partial'); });
  hyRender(st);
}
/* ---------- Exam & year filter ----------
   A question's tag (e.g. "UPPSC Pre 2019" or "UPPCS 2019, UPSC 2020") is split into pairs of (exam name, year).
   A question matches when ONE of its pairs has a chosen exam AND a year inside the range, so the exam from one tag is never
   mixed with the year from another. Exam names ignore case, commas and extra spaces. No exam chosen = any exam; no year set = any year.
   While an exam or year limit is on, questions with no tag (or no year, when a year range is set) are left out. */
/* One proper name per exam. However a tag was typed ("U.P.P.C.S.", "UPPCS", "U.P. P.C.S", "UPPSC", "Uttrakhand", "Chhatisgarh", "B.P.S.C. (Re-Exam)"), it is read as: the exam body, plus its stage (Pre / Mains).
   Special ("Spl.") and Re-Exam papers belong to the same body and stage; the year tells them apart. Anything not recognised here goes to "Miscellaneous". Only the picker is affected: the
   tag printed on each question is never changed. Learned from the exam tags of the Indian Polity and Economic & Social Development books. */
function canonExam(raw){
  const t=String(raw||'').normalize('NFKC').replace(/\b\d{1,3}(?:st|nd|rd|th)\b/gi,' ');
  const stage = /\bmains?\b/i.test(t) ? 'Mains' : (/\bpre(?:lim(?:s|inary|inaries)?)?\b/i.test(t) ? 'Pre' : '');
  const c=t.replace(/\b(?:mains?|pre|prelims?|spl|special|re[\s.\-]*exam)\b\.?/gi,' ').toUpperCase().replace(/[^A-Z]/g,'');
  let body='', m;
  if(/^UPP(?:CS|SC)$/.test(c)) body='UPPCS';
  else if(/^UPP(?:CS|SC)GIC$/.test(c)) body='UPPSC (GIC)';
  else if(/^UPP(?:CS|SC)RI$/.test(c)) body='UPPSC (R.I.)';
  else if(/^(?:UPLOWER(?:SUB(?:ORDINATE)?)?|UPPCSLOWER)$/.test(c)) body='UP Lower Subordinate';
  else if(/^UPRO(?:ARO)?$|^UPARO$/.test(c)) body='UP RO/ARO';
  else if(/^UPUDA(?:LDA)?$/.test(c)) body='UP UDA/LDA';
  else if(/^UPBEO$/.test(c)) body='UP BEO';
  else if(/^(?:UPSC(?:CSE|IAS|CIVILSERVICES?)?|IAS|IASUPSC|CIVILSERVICES?)$/.test(c)) body='UPSC (IAS)';
  else if(/^(?:BPSC|BPCS|BPPCS)$/.test(c)) body='BPSC';
  else if(/^(?:MPPCS|MPCCS|MPPSC)$/.test(c)) body='MPPCS';
  else if(/^(?:RASRTS|RAS|RTS|RAJPCS|RAJPSC|RPSC)$/.test(c)) body='RAS/RTS (Rajasthan)';
  else if((m=/^UTT?A?RA?KHAND(.*)$/.exec(c))){ const r=m[1]; body = /^(?:PCSC?|PSC)$/.test(r) ? 'Uttarakhand PCS' : r==='UDALDA' ? 'Uttarakhand UDA/LDA' : /^LOWER(?:SUB(?:ORDINATE)?)?$/.test(r) ? 'Uttarakhand Lower Subordinate' : ''; }
  else if((m=/^CH+ATT?ISH?GARH(.*)$/.exec(c))){ body = /^(?:PCSC?|PSC)$/.test(m[1]) ? 'Chhattisgarh PCS' : ''; }
  else if((m=/^JHARKHAND(.*)$/.exec(c))){ body = /^(?:PCSC?|PSC)$/.test(m[1]) ? 'Jharkhand PCS' : ''; }
  else if(/^JPSC$/.test(c)) body='Jharkhand PCS';
  if(!body) return 'Miscellaneous';
  return /\((?:GIC|R\.I\.)\)$/.test(body) ? body : body+' \u2013 '+(stage||'Pre');
}
function examEntries(str){
  if(!str) return [];
  let r=_tagC.get(str); if(r) return r;
  r=[];
  splitTags(str).forEach(tag=>{
    const years=(String(tag).match(/\b(?:19|20)\d{2}\b/g)||[]).map(Number);
    const name=String(tag).replace(/\(?\b(?:19|20)\d{2}(?:\s*[-\u2013\/]\s*(?:\d{4}|\d{2}))?\b\)?/g,' ').normalize('NFKC').replace(/[,;]+/g,' ').replace(/\s+/g,' ').replace(/^[\s\-\u2013\/:()\[\]]+|[\s\-\u2013\/:()\[\]]+$/g,'');
    const lab = name ? canonExam(name) : '', key = lab.toLowerCase();
    if(!examLabels.has(key)) examLabels.set(key, lab || 'Year only (no exam name)');
    if(years.length) years.forEach(y=>r.push({key,year:y})); else r.push({key,year:null});
  });
  if(_tagC.size>5000) _tagC.clear();
  _tagC.set(str,r); return r;
}
/* build index-88: Test series. A tag that is not a recognised exam body (so it would only be "Miscellaneous"), e.g. "Vision IAS Test 5 (6310)", is a test name. Each such name is listed on its own in Exam & year, so one or many coaching tests can be ticked and mixed across all subjects. */
function seriesTags(q){
  const str=q&&q.sourceTag; if(!str) return [];
  let r=_serC.get(str); if(r) return r;
  r=[]; const seen=new Set();
  splitTags(str).forEach(tag=>{
    const t=String(tag).replace(/\s+/g,' ').trim(); if(!t) return;
    const name=t.replace(/\(?\b(?:19|20)\d{2}(?:\s*[-\u2013\/]\s*(?:\d{4}|\d{2}))?\b\)?/g,' ').normalize('NFKC').replace(/[,;]+/g,' ').replace(/\s+/g,' ').replace(/^[\s\-\u2013\/:()\[\]]+|[\s\-\u2013\/:()\[\]]+$/g,'');
    if(name && canonExam(name)!=='Miscellaneous') return;   // a real exam (UPPCS, UPSC ...): handled by the exam list
    const k=t.toLowerCase(); if(seen.has(k)) return; seen.add(k); r.push({key:k,label:t});
  });
  if(_serC.size>5000) _serC.clear();
  _serC.set(str,r); return r;
}
function seriesIndex(pool){
  const m=new Map(); pool.forEach(q=>{ seriesTags(q).forEach(e=>{ const o=m.get(e.key)||{label:e.label,n:0}; o.n++; m.set(e.key,o); }); });
  return m;
}
function toggleSer(k){ if(serSel.has(k)) serSel.delete(k); else serSel.add(k); updateFilterSummary(); }
function examActive(){ return examSel.size>0 || serSel.size>0 || yearFrom!=null || yearTo!=null; }
function yearOk(y){ if(yearFrom==null && yearTo==null) return true; if(y==null) return false; return (yearFrom==null||y>=yearFrom) && (yearTo==null||y<=yearTo); }
function examOk(q){
  if(!examActive()) return true;
  if(serSel.size && !seriesTags(q).some(t=>serSel.has(t.key))) return false;   // Test series ticked: the question must belong to one of them
  if(examSel.size===0 && yearFrom==null && yearTo==null) return true;
  return examEntries(q.sourceTag).some(e=>(examSel.size===0||examSel.has(e.key)) && yearOk(e.year));
}
function examIndex(pool){
  const ex=new Map(); let untagged=0, noYear=0;
  pool.forEach(q=>{
    const es=examEntries(q.sourceTag);
    if(!es.length){ untagged++; return; }
    const seen=new Set(); let inSel=false, hasYear=false;
    es.forEach(e=>{
      let o=ex.get(e.key); if(!o){ o={n:0,years:new Set()}; ex.set(e.key,o); }
      if(e.year!=null) o.years.add(e.year);
      if(yearOk(e.year) && !seen.has(e.key)){ seen.add(e.key); o.n++; }
      if(examSel.size===0||examSel.has(e.key)){ inSel=true; if(e.year!=null) hasYear=true; }
    });
    if(inSel && !hasYear) noYear++;
  });
  return {ex,untagged,noYear};
}
function updateExamSummary(n){
  const wrap=document.getElementById('examWrap'), t=document.getElementById('examSummaryText'); if(!wrap||!t) return;
  wrap.style.display = (examActive() || bank.some(q=>q.sourceTag)) ? '' : 'none';   // nothing to choose from until some questions carry exam tags
  const btn=document.getElementById('examToggleBtn'); if(btn) btn.textContent = examPickerOpen ? 'Done' : 'Exam & year';
  if(!examActive()){ t.textContent='All exams & years'; return; }
  const names=[...examSel].map(k=>examLabels.get(k)||k);
  const a=names.length ? (names.length<=2 ? names.join(', ') : names.length+' exams') : (serSel.size ? (serSel.size===1 ? [...serSel].map(k=>(window._serLab&&window._serLab[k])||k)[0] : serSel.size+' tests') : 'Any exam');
  const y=(yearFrom!=null&&yearTo!=null) ? (yearFrom===yearTo ? ''+yearFrom : yearFrom+'\u2013'+yearTo) : yearFrom!=null ? 'from '+yearFrom : yearTo!=null ? 'up to '+yearTo : 'any year';
  t.textContent=a+' \u00b7 '+y+' \u00b7 '+n+' question'+(n===1?'':'s')+' available';
}
function toggleExamPicker(){
  examPickerOpen=!examPickerOpen;
  document.getElementById('examPicker').style.display = examPickerOpen ? 'block' : 'none';
  if(examPickerOpen) setupPanelsClose('exam');
  updateFilterSummary();
}
function toggleExam(k){ if(examSel.has(k)) examSel.delete(k); else examSel.add(k); updateFilterSummary(); }
function setExamYear(which,v){
  const n = v==='' ? null : parseInt(v,10);
  if(which==='from') yearFrom=n; else yearTo=n;
  if(yearFrom!=null && yearTo!=null && yearFrom>yearTo){ const t=yearFrom; yearFrom=yearTo; yearTo=t; }   // the smaller year is always "From"
  updateFilterSummary();
}
let _yrBounds=null;
function setYearPreset(n){ if(!n||!_yrBounds){ yearFrom=null; yearTo=null; } else { yearTo=_yrBounds.max; yearFrom=Math.max(_yrBounds.min,_yrBounds.max-n+1); } updateFilterSummary(); }
function clearExamFilter(){ examSel=new Set(); serSel=new Set(); yearFrom=null; yearTo=null; updateFilterSummary(); }
function serListHtml(pool){
  const m=seriesIndex(pool); serSel.forEach(k=>{ if(!m.has(k)) m.set(k,{label:(window._serLab&&window._serLab[k])||k,n:0}); });   // a ticked test never disappears from the list
  window._serLab=window._serLab||{}; m.forEach((o,k)=>{ window._serLab[k]=o.label; });
  if(!m.size) return '';
  const ks=[...m.keys()].sort((a,b)=>m.get(a).label.localeCompare(m.get(b).label,undefined,{numeric:true,sensitivity:'base'}));
  return '<div style="margin:10px 0 4px;font-weight:600;font-size:13px;">Test series</div><div id="serList" style="max-height:230px;overflow:auto;">'+ks.map(k=>{ const o=m.get(k);
    return '<label class="ex-row'+(o.n?'':' zero')+'"><input type="checkbox" data-k="'+escH(k)+'"'+(serSel.has(k)?' checked':'')+' onchange="toggleSer(this.dataset.k)"><span class="ex-n">'+escH(o.label)+'</span><span class="ex-c">'+o.n+'</span></label>'; }).join('')+'</div>';
}
function renderExamPicker(){
  const box=document.getElementById('examPicker'); if(!box || !examPickerOpen) return;
  const idx=examIndex(subjectPool());
  const keys=[...idx.ex.keys()]; examSel.forEach(k=>{ if(!idx.ex.has(k)) keys.push(k); });   // a ticked exam never disappears from the list
  const tail=k=>k==='miscellaneous' ? 2 : k==='' ? 1 : 0;   // "Year only" then Miscellaneous come last
  keys.sort((a,b)=>(tail(a)-tail(b)) || (examLabels.get(a)||a).localeCompare(examLabels.get(b)||b,undefined,{numeric:true,sensitivity:'base'}));
  const ys=new Set(); (examSel.size?[...examSel]:keys).forEach(k=>{ const o=idx.ex.get(k); if(o) o.years.forEach(y=>ys.add(y)); });
  if(yearFrom!=null) ys.add(yearFrom); if(yearTo!=null) ys.add(yearTo);
  const yl=[...ys].sort((a,b)=>a-b);
  const opts=v=>'<option value=""'+(v==null?' selected':'')+'>Any</option>'+yl.map(y=>'<option value="'+y+'"'+(y===v?' selected':'')+'>'+y+'</option>').join('');
  const old=document.getElementById('examList'), st=old?old.scrollTop:0, oldS=document.getElementById('serList'), stS=oldS?oldS.scrollTop:0;
  _yrBounds = yl.length ? {min:yl[0], max:yl[yl.length-1]} : null;
  let h='<div class="row" style="margin:8px 0 4px;"><button class="secondary sm" onclick="clearExamFilter()">Reset</button>'+(yl.length>1 ? '<button class="secondary sm" onclick="setYearPreset(5)">Last 5 yrs</button><button class="secondary sm" onclick="setYearPreset(10)">Last 10 yrs</button>' : '')+'</div>'
    +'<div class="ex-yrs"><span class="muted">Years:</span><label>From <select onchange="setExamYear(\'from\',this.value)">'+opts(yearFrom)+'</select></label><label>To <select onchange="setExamYear(\'to\',this.value)">'+opts(yearTo)+'</select></label></div>'
    +serListHtml(subjectPool())
    +'<div id="examList">'+(keys.length ? keys.map(k=>{ const o=idx.ex.get(k), n=o?o.n:0;
        return '<label class="ex-row'+(n?'':' zero')+'"><input type="checkbox" data-k="'+escH(k)+'"'+(examSel.has(k)?' checked':'')+' onchange="toggleExam(this.dataset.k)"><span class="ex-n">'+escH(examLabels.get(k)||k)+(o&&o.years.size>1?' <small class="muted">'+Math.min(...o.years)+'\u2013'+Math.max(...o.years)+'</small>':'')+'</span><span class="ex-c">'+n+'</span></label>'; }).join('')
      : '<p class="empty">No exam tags in these subjects yet.</p>')+'</div>';
  if(examActive() && idx.untagged) h+='<div class="ex-note">'+idx.untagged+' question'+(idx.untagged===1?' has':'s have')+' no exam tag and '+(idx.untagged===1?'is':'are')+' left out while an exam or year is chosen.</div>';
  if((yearFrom!=null||yearTo!=null) && idx.noYear) h+='<div class="ex-note">'+idx.noYear+' question'+(idx.noYear===1?'':'s')+' with an exam tag but no year '+(idx.noYear===1?'is':'are')+' left out while a year range is set.</div>';
  box.innerHTML=h;
  const nl=document.getElementById('examList'); if(nl) nl.scrollTop=st;
  const ns=document.getElementById('serList'); if(ns) ns.scrollTop=stS;
}
function getFilteredBank(skipUnatt){
  const p=subjectPool();
  const e=examActive() ? p.filter(examOk) : p;
  const k=kwActive() ? kwFilter(e) : e;
  return (testUnatt && !skipUnatt) ? k.filter(q=>!(q.attemptCount>0)) : k;   // "Only questions I have not attempted yet"
}
function setUnatt(v){ testUnatt=!!v; try{ updateFilterSummary(); }catch(e){} }
function renderCfRow(){ const r=document.getElementById('cfRow'); if(!r) return; r.style.display = anOn('cm') ? 'flex' : 'none'; const c=document.getElementById('cfToggle'); if(c) c.checked=testConfPref; }
function setConfPref(v){ testConfPref=!!v; }
function rdTotal(){ return testRd.m.slice(0,testRd.n).reduce((a,b)=>a+(b>0?b:0),0); }
function renderRdRow(){
  const r=document.getElementById('rdRow'); if(!r) return;
  r.style.display = (testMode==='exam') ? 'flex' : 'none';
  const on=testRd.on && testMode==='exam', t=document.getElementById('rdToggle'); if(t) t.checked=testRd.on;
  const b=document.getElementById('rdBox'); if(b) b.style.display=on?'flex':'none';
  [0,1,2].forEach(i=>{ const m=document.getElementById('rdM'+i); if(m && document.activeElement!==m) m.value = testRd.m[i]>0 ? testRd.m[i] : ''; });
  [2,3].forEach(k=>{ const b=document.getElementById('rdN'+k); if(b) b.classList.toggle('active-mode', testRd.n===k); });
  { const l2=document.getElementById('rdL2'); if(l2) l2.style.display = testRd.n===3 ? '' : 'none'; }
  const tt=document.getElementById('rdTot'); if(tt) tt.textContent=rdTotal()+' min';
  const tl=document.getElementById('tlRow'); if(tl) tl.style.display = on ? 'none' : '';   // the rounds set the total time
  try{ renderPcRow(); }catch(e){}
}
function setRoundCount(n){ testRd.n = (n===2) ? 2 : 3; renderRdRow(); }
function setRoundsOn(v){ testRd.on=!!v; if(testRd.on) testTL.on=false; renderTlRow(); renderRdRow(); }
function setRoundMin(i,v){ const n=Math.floor(Number(v)); testRd.m[i]= n>0 ? Math.min(n,600) : 0; const tt=document.getElementById('rdTot'); if(tt) tt.textContent=rdTotal()+' min'; }
/* ---- Rounds (Exam): the student starts each next round; a round's time is only a guide ----
   session.rc = current round (0-based), session.ra = seconds of the test already gone when each round started, session.rd.m = planned seconds per round.
   Past its time a round does nothing by itself: the bottom bar turns red (+mm:ss over) and one notice appears. Nothing is locked or submitted. */
function sElapsed(){ return Math.floor(((session.pausedAt||Date.now())-session.startTime)/1000); }
function rdCur(){ return (session && session.rd) ? Math.min(session.rc||0, session.rd.m.length-1) : 0; }
function rdLeft(){ const r=rdCur(); return session.rd.m[r]-(sElapsed()-((session.ra&&session.ra[r])||0)); }   // negative = over time
function rdNext(){
  if(!session || !session.rd || session.done) return;
  const n=session.rd.m.length, r=rdCur(); if(r>=n-1) return;
  session.rc=r+1; (session.ra=session.ra||[0])[session.rc]=sElapsed(); session.rdShown=session.rc; _qPalSig='';
  let j=session.questions.findIndex((q,i)=>!session.answers[i]); if(j<0) j=0;      // the new round opens on the first question still unanswered
  if(j!==session.currentIdx) gotoQ(j);
  try{ showToast('Round '+(session.rc+1)+' started','info'); }catch(e){}
  updateFooter(); saveSessionSoon();
}
function rdAsk(){
  if(!session || !session.rd || session.done) return;
  const r=rdCur(), n=session.rd.m.length; if(r>=n-1) return;
  const used=sElapsed()-((session.ra&&session.ra[r])||0);
  $h('rdTitle').textContent='Start Round '+(r+2)+'?';
  $h('rdBody').textContent='Round '+(r+1)+' has taken '+fmtLeft(used)+' of '+fmtLeft(session.rd.m[r])+'. You cannot come back to it as a round.';
  $h('rdGoBtn').textContent='Start Round '+(r+2); $h('rdStayBtn').textContent='Stay in Round '+(r+1);
  $h('rdOverlay').classList.add('open');
}
function rdClose(){ $h('rdOverlay').classList.remove('open'); }
function rdGo(){ rdClose(); rdNext(); }
function rdResultHtml(){
  if(!session || !session.rdRes) return '';
  const mk=session.marking, f=x=>(Math.round(x*100)/100);
  return '<div class="card" style="margin:10px 0 0;"><h3 style="margin:0 0 6px;font-size:15px;">Marks and time by round</h3>'+session.rdRes.map((r,i)=>'<div class="hrow"><span><b>Round '+(i+1)+'</b><br><span class="muted" style="font-size:12px;">'+r.n+' answered \u00b7 '+r.c+' right \u00b7 '+r.w+' wrong</span><br><span class="muted" style="font-size:12px;">'+(r.t===null ? 'not started' : '\u23F1 '+fmtLeft(r.t)+(r.p>0?' of '+fmtLeft(r.p):'')+(r.p>0&&r.t>r.p?' <b style="color:var(--red);">(+'+fmtLeft(r.t-r.p)+' over)</b>':''))+'</span></span>'+(mk?'<b style="color:'+(r.m>0?'var(--green)':(r.m<0?'var(--red)':'var(--muted)'))+';">'+(r.m>0?'+':'')+f(r.m)+'</b>':'')+'</div>').join('')+'</div>';
}
function renderTlRow(){
  try{ renderQlRow(); }catch(e){}
  const t=document.getElementById('tlToggle'), b=document.getElementById('tlBox'), m=document.getElementById('tlMin'), n=document.getElementById('tlNote'); if(!t) return;
  t.checked=testTL.on; if(b) b.style.display=testTL.on?'flex':'none'; if(n) n.style.display=testTL.on?'block':'none';
  if(m && document.activeElement!==m) m.value = testTL.min>0 ? testTL.min : '';
}
function setTimeLimitOn(v){
  testTL.on=!!v;
  if(testTL.on && !(testTL.min>0)){ const q=parseInt((document.getElementById('qCount')||{}).value,10); let n=q>0 ? q : 0; if(!n){ try{ n=Math.min(getFilteredBank().length,100); }catch(e){} } testTL.min=Math.max(1,n||30); }   // starts at 1 minute per question
  renderTlRow();
}
/* ---- Time per question (Test > More options, Practice and Exam): the question moves on by itself when its seconds run out ----
   Replaces the old count-up question clock while it is on. Each visit to a question starts a fresh countdown; in Practice the clock stops when you answer
   (so the explanation can be read); in Exam it keeps running even after an answer. On the last question it just stops. The seconds are remembered on this device.
   Every question the timer moves past while it is still unanswered is noted (session.tsk); the count of those still unanswered at the end is shown in the
   results and kept in the history entry (ql = seconds, tk = skipped by timer) so progress can be followed over tests. */
let testQL = {on:false, sec:(()=>{ try{ const n=parseInt(localStorage.getItem('gc_qlsec'),10); return n>=5 ? Math.min(n,600) : 30; }catch(e){ return 30; } })()};
function renderQlRow(){
  const t=document.getElementById('qlToggle'), b=document.getElementById('qlBox'), m=document.getElementById('qlSec'), n=document.getElementById('qlNote'); if(!t) return;
  t.checked=testQL.on; if(b) b.style.display=testQL.on?'flex':'none'; if(n) n.style.display=testQL.on?'block':'none';
  if(m && document.activeElement!==m) m.value = testQL.sec>0 ? testQL.sec : '';
}
function setQlOn(v){ testQL.on=!!v; if(testQL.on && !(testQL.sec>=5)) testQL.sec=30; renderQlRow(); }
function setQlSec(v){ const n=Math.floor(Number(v)); testQL.sec = n>0 ? Math.min(n,600) : 0; if(n>=5){ try{ localStorage.setItem('gc_qlsec',String(testQL.sec)); }catch(e){} } }
function qLeftNow(){ const L=session&&session.ql; if(!(L>0)||!session.qv||session.pausedAt) return null; return Math.max(0, L-(Date.now()-session.qv)/1000); }
function qChipText(){ const r=qLeftNow(); return r===null ? '\u23F1 '+fmtQ(qTimeNow()) : '\u23F3 '+(r>=60?fmtQ(Math.ceil(r)):Math.ceil(r)+'s'); }
function qLimTick(){      // called every second by updateFooter
  if(!session || session.done || session.pausedAt || !(session.ql>0) || !session.qv) return;
  if(Date.now()-session.qv < session.ql*1000) return;
  if(document.getElementById('notesPanel')||document.getElementById('issuePicker')||document.getElementById('keysIntro')){ session.qv=Date.now(); return; }   // not while a panel is open
  if(!session.answers[session.currentIdx]){ session.tsk=session.tsk||{}; session.tsk[session.currentIdx]=1; }   // the timer moved past an unanswered question
  if(session.currentIdx < session.questions.length-1){ nextQ(); }
  else { session.qv=null; try{ showToast('Time is up for the last question.','info'); }catch(e){} }
}
let _qHid=0;
document.addEventListener('visibilitychange',()=>{ if(document.hidden){ _qHid=Date.now(); } else if(_qHid && session && session.qv){ session.qv+=Date.now()-_qHid; _qHid=0; } });   // time away from the screen is not counted
function setTimeLimitMin(v){ const n=Math.floor(Number(v)); testTL.min = n>0 ? Math.min(n,1000) : 0; }
function fmtLeft(sec){ sec=Math.max(0,Math.floor(sec)); const h=Math.floor(sec/3600), m=Math.floor(sec%3600/60), x=sec%60; return (h?h+':'+String(m).padStart(2,'0'):String(m).padStart(2,'0'))+':'+String(x).padStart(2,'0'); }
function subjectPool(){
  if(testFilterSel === null) return liveBank().filter(q=>qKindOk(q) || (testMixFlagged && q.flagged));
  return liveBank().filter(q=>{
    if(testMixFlagged && q.flagged) return true;
    if(!qKindOk(q)) return false;
    const s = q.subject || 'General';
    const t = q.topic || 'General';
    const sel = testFilterSel[s];
    if(!sel) return false;
    if(sel === 'all') return true;
    return sel.has(t);
  });
}
function updateFilterSummary(){ refreshNotesBtn(); try{ kwRender(); }catch(e){} try{ renderKindRow(); }catch(e){}
  const txt = document.getElementById('filterSummaryText');
  if(!txt) return;
  const filtered = getFilteredBank();
  try{ renderMaskCount(filtered); }catch(e){}
  { const ut=document.getElementById('unattToggle'); if(ut) ut.checked=testUnatt; }
  document.getElementById('flagBtnCount').textContent = (testUnatt ? getFilteredBank(true) : filtered).filter(q=>q.flagged).length;   // flagged questions have been attempted, so this count ignores the unattempted tick
  updateExamSummary(filtered.length); renderExamPicker();
  if(testFilterSel === null){
    txt.textContent = `All subjects & topics · ${filtered.length} question${filtered.length===1?'':'s'} available`;
    return;
  }
  const subjCount = Object.keys(testFilterSel).length;
  if(subjCount===0){ txt.textContent = testMixFlagged ? `Flagged questions only · ${filtered.length} question${filtered.length===1?'':'s'} available` : 'Nothing selected · pick at least one subject or topic'; return; }
  const map = getSubjectTopicsMap();
  let topicCount = 0;
  Object.entries(testFilterSel).forEach(([s,v])=>{ topicCount += (v==='all') ? (map[s]?map[s].length:0) : v.size; });
  txt.textContent = `${subjCount} subject${subjCount===1?'':'s'}, ${topicCount} topic${topicCount===1?'':'s'}${testMixFlagged?' + flagged':''} · ${filtered.length} question${filtered.length===1?'':'s'} available`;
}
function renderTestIdle(){
  try{ renderMaskControls(); }catch(e){}
  try{ renderRdRow(); }catch(e){}
  try{ renderSrcRow(); }catch(e){}
  try{ renderTlRow(); }catch(e){}
  document.getElementById('testIdle').style.display='block';
  document.getElementById('testRunning').style.display='none';
  document.getElementById('testResults').style.display='none';
  document.getElementById('footerBar').style.display='none';
  document.getElementById('idleEmpty').style.display = liveBank().length ? 'none' : 'block';
  document.getElementById('filterPicker').style.display = filterPickerOpen ? 'block' : 'none';
  document.getElementById('filterToggleBtn').textContent = filterPickerOpen ? 'Done' : 'Choose';
  if(filterPickerOpen) renderFilterTree();
  { const ep=document.getElementById('examPicker'); if(ep) ep.style.display = examPickerOpen ? 'block' : 'none'; }
  updateFilterSummary();
}
let _keysIntroSeen=false;
function showKeysIntro(go){
  const row=(k,t)=>'<div class="kirow"><span class="kk">'+k+'</span><span>'+t+'</span></div>', K=x=>'<b class="kbd">'+x+'</b>';
  let rows=row(K('1')+'\u2013'+K('5'),'Choose option A to E')+row(K('\u2190')+K('\u2192'),'Previous / next question (\u2191 \u2193 work too)')+row(K('Space'),'Flag the question');
  if(testMode==='exam') rows+=row(K('B'),'Bookmark the question');
  else { rows+=row(K('E'),'Show or hide the explanation')+row(K('N'),'Open your notes for this subject'); if((settings.maskMode||'off')!=='off') rows+=row(K('R')+K('T'),'Options hidden: I recall it / Show options'); }
  const o=document.createElement('div'); o.id='keysIntro';
  o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;';
  o.innerHTML='<div class="card" style="max-width:400px;width:100%;margin:0;max-height:92vh;overflow:auto;"><h3 style="margin:0 0 4px;font-size:18px;">Keyboard keys</h3><p class="muted" style="margin:0 0 8px;font-size:13px;">With a keyboard, these keys work during the test.</p>'+rows+'<div class="row pair" style="margin-top:14px;"><button class="primary" id="kiOk">OK</button><button class="secondary" id="kiNever">Don\'t show again</button></div></div>';
  document.body.appendChild(o);
  const finish=never=>{ if(never){ settings.keysIntroHide=true; persistSettings(); } o.remove(); go(); };
  document.getElementById('kiOk').onclick=()=>finish(false); document.getElementById('kiNever').onclick=()=>finish(true);
  document.getElementById('kiOk').focus();
}
function beginSession(source, mode, _skipKeys){
  if(!source.length) return;
  if(document.getElementById('keysIntro')) return;
  if(!_skipKeys && !settings.keysIntroHide && !_keysIntroSeen){ _keysIntroSeen=true; showKeysIntro(()=>beginSession(source,mode,true)); return; }
  explOpen = {}; anViewClear();
  session = {questions:source, answers:{}, startTime:Date.now(), mode, testMode, done:false, currentIdx:0, marking: getMarking(), qt:{}, qAt:Date.now(), ord:{}, conf:{}, src:(anOn('da')||anOn('cm'))?(testKindNow()==='series'?'series':'pyq'):null, cfOn:(anOn('cm') && testConfPref), lim:(((mode==='all'||mode==='flagged') && testTL.on && testTL.min>0) ? Math.round(testTL.min*60) : 0), ql:(((mode==='all'||mode==='flagged') && testQL.on && testQL.sec>=5) ? Math.round(testQL.sec) : 0), qv:Date.now()};
  if(testMode==='exam' && testRd.on && rdTotal()>0 && (mode==='all'||mode==='flagged')){ session.rd={m:testRd.m.slice(0,testRd.n).map(x=>Math.max(0,Math.round(x*60)))}; session.rdOf={}; session.lim=0; session.rc=0; session.ra=[0]; session.rdWarn={}; session.rdShown=0; }   // rounds: only a guide, the student moves on and finishes
  session.pc = (testMode==='exam' && paceOn() && source.length===100) ? {iv:paceIv(), cp:{}, tg:paceManual(paceIv())} : null; session.pv={};   // the clock is for 100-question tests only
  session.mask = (testMode==='practice') ? buildMasks(source, mode, source===_maskForceSrc) : {};
  document.getElementById('testIdle').style.display='none';
  document.getElementById('testResults').style.display='none';
  document.getElementById('testRunning').style.display='block';
  document.getElementById('footerBar').style.display='flex';
  renderRunning();
  if(timerInt) clearInterval(timerInt);
  timerInt = setInterval(updateFooter, 1000);
  saveSession();
}
function sapWeight(q){
  const n = q.attemptCount||0; if(!n) return 5;
  let wc = q.wc||0; const rs = q.rs||0;
  if(!wc && !rs && q.flagged) wc = 1;                    // older questions: a flag means it was wrong at least once
  let w = 1 + 5*Math.min(1, wc/n);
  if(wc && !rs) w += 2;                                   // last answer was wrong
  if(n<=2) w += 1;                                        // barely practised
  if(q.ls && Date.now()-q.ls > 30*864e5) w += 1;          // not seen for a month
  if(rs>=5) w *= 0.2; else if(rs>=3) w *= 0.4;            // answered right several times in a row
  return Math.max(0.3, w);
}
/* Cooldown: a question answered RIGHT (and not flagged) is kept out of Smart Adaptive Practice for 2 days after it was last answered. Wrong or flagged questions are never held back.
   If fewer than n questions are outside the cooldown, all of those are used and the rest are filled from the cooled-down ones, so a test is never left short. */
const SAP_COOLDOWN_MS = 2*864e5;
function sapCooling(q){ return !!(q.ls && (q.rs||0)>=1 && !q.flagged && Date.now()-q.ls < SAP_COOLDOWN_MS); }
function pickSmart(pool, n, noCool){
  if(noCool || n >= pool.length) return pickSmartCore(pool, n);
  const warm = pool.filter(q=>!sapCooling(q));
  if(warm.length === pool.length) return pickSmartCore(pool, n);
  if(warm.length >= n) return pickSmartCore(warm, n);
  return shuffle(warm.concat(pickSmartCore(pool.filter(sapCooling), n-warm.length)));
}
function pickSmartCore(pool, n){
  if(n >= pool.length) return shuffle(pool);
  const nW = Math.round(n*0.7);                           // 70% weighted, 30% plain random
  const ranked = pool.map(q=>({q, k:Math.pow(Math.random(), 1/sapWeight(q))})).sort((a,b)=>b.k-a.k).map(x=>x.q);
  return shuffle(ranked.slice(0,nW).concat(shuffle(ranked.slice(nW)).slice(0, n-nW)));
}
/* n questions with no repeated question. Only the questions that were picked are compared with each other (not the whole pool); if too many turn out to be repeats, more are picked. */
function pickUniq(pool, n){
  if(!pool.length || !(n>0)) return [];
  let want=Math.min(pool.length, Math.max(n*2, n+20)), got=[];
  for(let i=0;i<5;i++){
    got=uniqQs(pickSmart(pool,want));
    if(got.length>=n || want>=pool.length) break;
    want=Math.min(pool.length, want*2);
  }
  return got.length>n ? pickSmart(got,n) : got;
}
async function pickUniqA(pool, n, plain, noCool){
  if(!pool.length || !(n>0)) return [];
  const pk=(p,k)=>plain ? shuffle(p).slice(0,k) : pickSmart(p,k,noCool);
  let want=Math.min(pool.length, Math.max(n*2, n+20)), got=[];
  for(let i=0;i<5;i++){
    const cand=pk(pool,want);
    got=uniqQs(cand);
    if(got.length>=n || want>=pool.length) break;
    want=Math.min(pool.length, want*2);
  }
  const fin = got.length>n ? pk(got,n) : got;
  await qHydrate(fin, true);
  return fin;
}
/* ===== Focus keywords =====
   Words or phrases (e.g. "Article 21") typed in Test > More options. Only questions that contain them in the question or in an option are used.
   Explanations are not searched. A phrase matches when all its words are present (any order); a question matches when ANY keyword matches.
   Each question keeps a small list of its words (q._kw, 24-bit numbers, saved in the light record only), so questions that are not loaded can be matched too. */
function kwTok(s){ return (String(s==null?'':s).normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)||[]).filter(w=>!_SW.has(w)).map(w=>(w.length>3 && w.endsWith('s') && !w.endsWith('ss')) ? w.slice(0,-1) : w);   // "Articles" = "Article"
}
function kwPack(q){
  const set=new Set(), add=t=>kwTok(t).forEach(w=>set.add(h24(w)));
  add(_qs(q.text));
  (q.options||[]).forEach(o=>add(String(o && o.text!=null ? o.text : '').replace(/^\s*(?:\(?[a-e1-5]\)\s*|\(?[a-e1-5][.:\]]\s+)/i,'')));   // option labels such as "(a)" are not words
  return Uint32Array.from(set);
}
function kwArr(q){
  const a=q._kw; if(a && a.length!==undefined) return a;
  if(LEAN.has(q) && !hasOwn(q,'text')) return null;   // a light record made before this feature: it gets its list in the one-time rebuild
  const n=kwPack(q); q._kw=n; return n;
}
function kwQueries(){ return kwList.map(k=>kwTok(k).map(h24)).filter(a=>a.length); }
function kwActive(){ return kwList.length>0 && kwQueries().length>0; }
function kwFilter(list){
  const Q=kwQueries(); if(!Q.length) return list;
  return list.filter(q=>{ const a=kwArr(q); return !!a && Q.some(h=>h.every(x=>a.includes(x))); });
}
function kwAdd(){
  const inp=document.getElementById('kwInput'); if(!inp) return;
  const parts=inp.value.split(/[,;\n]+/).map(x=>x.replace(/\s+/g,' ').trim().slice(0,40)).filter(Boolean); let bad=[];
  parts.forEach(x=>{
    if(!kwTok(x).length){ bad.push(x); return; }
    if(kwList.length>=10 || kwList.some(k=>k.toLowerCase()===x.toLowerCase())) return;
    kwList.push(x);
  });
  inp.value='';
  if(bad.length) showToast('"'+bad[0]+'" is too common a word to search for.','info');
  updateFilterSummary();
}
function kwRemove(i){ kwList.splice(i,1); updateFilterSummary(); }
function kwRender(){
  const box=document.getElementById('kwChips'), note=document.getElementById('kwNote'); if(!box||!note) return;
  box.innerHTML=kwList.map((k,i)=>'<button type="button" class="on" data-i="'+i+'" onclick="kwRemove(+this.dataset.i)" title="Remove">'+escH(k)+' \u00d7</button>').join('');
  box.style.display=kwList.length?'flex':'none';
  if(!kwActive()){ note.textContent=''; return; }
  let base; try{ base=subjectPool(); if(examActive()) base=base.filter(examOk); }catch(e){ base=liveBank(); }
  const hit=kwFilter(base).length, miss=base.filter(q=>!kwArr(q)).length;
  note.textContent=hit+' of '+base.length+' question'+(base.length===1?'':'s')+' in your selection match.'+(miss?' '+miss+' cannot be searched yet \u2014 reopen the app once.':'');
}
let _startBusy=false;
async function startTest(mode){
  if(_startBusy) return;
  setupPanelsClose();
  if(testTL.on && !(testTL.min>0)){ showToast('Enter the time limit in minutes, or switch the time limit off.','warn'); return; }
  if(testMode==='exam' && testRd.on && testRd.m.slice(0,testRd.n).some(x=>!(x>0))){ showToast('Enter the minutes for every round, or switch rounds off.','warn'); return; }
  if(testQL.on && !(testQL.sec>=5)){ showToast('Enter the seconds per question (5 or more), or switch it off.','warn'); return; }
  _startBusy=true;
  const done=leanBusy('Choosing questions\u2026');
  try{
    let source = getFilteredBank(mode==='flagged');
    if(mode==='flagged') source = source.filter(q=>q.flagged);
    if(!source.length && testUnatt && mode!=='flagged'){ showToast('No unattempted questions left in this selection.','info'); done(); _startBusy=false; return; }
    const n = parseInt(document.getElementById('qCount').value,10);
    const kw = kwActive(), noCool = kw || mode==='flagged';   // keyword tests and the flagged (wrong-answer) test ignore the 2-day cooldown
    if(n && n>0) source = await pickUniqA(source, n, !document.getElementById('sapToggle').checked, noCool);
    else source = shuffle(source);
    if(kw){ if(!source.length) showToast('No question in your selection has these keywords.','warn'); else if(n && n>source.length) showToast('Only '+source.length+' question'+(source.length===1?'':'s')+' have these keywords.','info'); }
    done(); _startBusy=false;
    beginSession(source, mode);
  } finally { done(); _startBusy=false; }
}
function startRetest(ids){ beginSession(bank.filter(q=>!q.arch && ids.includes(q.id)), 'retest'); }
/* ---------- Explanations ----------
   Stored for every question. Hidden during tests: exam mode never shows them, practice mode has the 💡 button under the options (or the E key).
   After a test they are shown, with no button, under each wrong question, and under flagged questions. */
let explOpen = {};
function explBlock(q){ return q && q.explanation ? '<div class="expl"><div class="eh">\uD83D\uDCA1 Explanation</div>'+tblText(q.explanation)+'</div>' : ''; }
/* ===== Spaced repetition: DATA ONLY (screens come later) =====
   Every flagged question carries  sr = {o, k, d, w}:
     o = the day it entered review (the day it was marked wrong or flagged); review days are counted from this day
     k = which step of the schedule it is on (0 = first, e.g. day 1)
     d = the day it is next due (never earlier than tomorrow after a review)
     w = 1 if it has been answered wrong in this cycle, 0 if it was only flagged
   Rules:  wrong (new)            -> due after the first step (day 1)
           wrong at the first step -> due again tomorrow, other days still counted from o
           wrong at a later step   -> cycle restarts from today
           correct when due        -> next step; after the last step it is finished
           flagged by hand but never wrong -> reviewed on the 1st and 3rd days only (2nd skipped); both correct = finished (unflagged)
   Dates are local calendar days "YYYY-MM-DD". Settings: settings.srOn (default on), settings.srSched (default [1,7,30]). */
function srCfg(){
  const st = settings || {};
  let sched = Array.isArray(st.srSched) ? st.srSched.map(n=>Math.round(Number(n))).filter(n=>n>=1 && n<=365) : [];
  sched = [...new Set(sched)].sort((a,b)=>a-b);
  if(!sched.length) sched = [1,7,30];
  return {on: st.srOn!==false && st.revMode==='manual', sched};
}
function srDayOk(x){ return typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x); }
function srAdd(day, n){ const p=day.split('-').map(Number); return localDayStr(new Date(p[0], p[1]-1, p[2]+n)); }
function srClean(x){ if(!x || typeof x!=='object' || !srDayOk(x.o) || !srDayOk(x.d)) return null; return {o:x.o, k:Math.max(0,Math.min(20,x.k|0)), d:x.d, w:x.w?1:0}; }
function srStart(day, wrong, sched){ return {o:day, k:0, d:srAdd(day, sched[0]), w:wrong?1:0}; }
function srOnWrong(q, today){
  const c=srCfg(); if(!c.on) return;
  const sr=srClean(q.sr);
  if(!sr) q.sr = srStart(today, true, c.sched);
  else if(sr.k===0) q.sr = {o:sr.o, k:0, d:(sr.d<=today ? srAdd(today,1) : sr.d), w:1};
  else q.sr = srStart(today, true, c.sched);
}
function srOnCorrect(q, today){   // returns true when the question has finished its schedule
  const c=srCfg(); if(!c.on) return false;
  const sr=srClean(q.sr); if(!sr || sr.d>today) return false;     // not due yet (or not in review): a correct answer changes nothing here
  const nk=sr.k+1, n=c.sched.length;
  if(nk>=n || (!sr.w && n>=3 && sr.k>=2)){ q.sr=null; return true; }   // flagged by hand, never wrong: finished after the 3rd review
  const tk = (!sr.w && n>=3 && nk<2) ? 2 : nk;     // flagged by hand, never wrong: after the 1st review jump straight to the 3rd
  const due=srAdd(sr.o, c.sched[tk]), tomorrow=srAdd(today,1);
  q.sr = {o:sr.o, k:tk, d:(due>tomorrow?due:tomorrow), w:sr.w};
  return false;
}
function srOnFlag(q, on){   // student flags / un-flags by hand
  const c=srCfg(); if(!c.on) return;
  if(on){ if(!srClean(q.sr)) q.sr = srStart(localDayStr(), false, c.sched); }
  else q.sr = null;
}
/* Safety net: any flagged question without a schedule (older questions, imports, another device) gets one. Runs when Home opens and after loading. */
function srEnsure(){
  const c=srCfg(); if(!c.on || !bank.length) return 0;
  const today=localDayStr(), tomorrow=srAdd(today,1); let n=0;
  // Many flagged questions without a schedule at once (switching back from Smart revision, an import, another device):
  // oldest first, a limited number per day, instead of all of them due tomorrow.
  const perDay=Math.max(30, Math.round((typeof dayGoal==='function' ? dayGoal() : 60)/3));
  const todo=bank.filter(q=>q.flagged && !srClean(q.sr)).sort((x,y)=>(x.ls||0)-(y.ls||0));
  todo.forEach((q,i)=>{
    const wrongBefore = (q.wc||0)>0 || !(q.rs>0);          // an older flag with no right answers since means it was wrong
    const o = q.ls ? localDayStr(new Date(q.ls)) : today;
    const d = srAdd(o, c.sched[0]), spread = srAdd(tomorrow, Math.floor(i/perDay));
    const due = d>tomorrow ? d : tomorrow;
    q.sr = {o:(o>today?today:o), k:0, d:(due>spread?due:spread), w:wrongBefore?1:0};
    persistQuestion(q); n++;
  });
  return n;
}
/* Test-screen scrolling: keep an element fully visible between the sticky header and the footer bar; bring a new question to the top. */
function testScroller(){ return document.body.classList.contains('t-run') ? document.getElementById('qList') : null; }
function viewBand(){ const sc=testScroller(); if(sc){ const r=sc.getBoundingClientRect(); return { top:r.top+8, bot:r.bottom-8 }; }
  const hd=document.querySelector('header.topbar'), ft=document.getElementById('footerBar');
  return { top:(hd?hd.getBoundingClientRect().bottom:0)+8, bot:window.innerHeight-((ft&&ft.style.display!=='none')?ft.offsetHeight:0)-8 }; }
function keepInView(el){ if(!el) return; requestAnimationFrame(()=>{ const v=viewBand(), r=el.getBoundingClientRect();
  const sc=testScroller(), by=dy=>{ if(sc) sc.scrollBy({top:dy,behavior:'smooth'}); else window.scrollBy({top:dy,behavior:'smooth'}); };
  if(r.height>v.bot-v.top || r.top<v.top) by(r.top-v.top);   // taller than the screen (or above it): start at its top
  else if(r.bottom>v.bot) by(r.bottom-v.bot); }); }
function focusQuestion(){ if(!session) return; const sc=testScroller(); if(sc){ sc.scrollTop=0; return; } const c=document.getElementById('qc-'+session.currentIdx); if(!c) return;
  requestAnimationFrame(()=>{ const v=viewBand(); window.scrollTo({top:Math.max(0,window.scrollY+c.getBoundingClientRect().top-v.top),behavior:'auto'}); }); }
/* The page only reserves room for the footer bar while a test is running, so a short question no longer scrolls into a blank area. */
(function(){ const fb=document.getElementById('footerBar'), ct=document.querySelector('.container'); if(!fb||!ct) return;
  const fit=()=>{ const on=fb.style.display!=='none'; ct.style.paddingBottom = on ? (fb.offsetHeight+8)+'px' : ''; if(on) document.documentElement.style.setProperty('--ftH', fb.offsetHeight+'px'); };
  new MutationObserver(fit).observe(fb,{attributes:true,attributeFilter:['style']}); window.addEventListener('resize',fit); fit(); })();
function toggleExpl(idx){
  if(!session || session.done || session.testMode==='exam') return;
  if(session.mask && session.mask[idx]==='hide' && !session.answers[idx]) return;
  const q = session.questions[idx]; if(!q) return;
  if(!q.explanation){ showToast('No explanation saved for this question.','warn'); return; }
  explOpen[idx] = !explOpen[idx];
  const box = document.getElementById('explbox-'+idx);
  if(box){ box.innerHTML = explOpen[idx] ? explBlock(q) : ''; if(explOpen[idx]) keepInView(box); }
  updateExplFab();
}
/* The 💡 button sits right under the options (practice mode only). Dimmed when the question has no explanation; filled while the explanation is open. */
function updateExplFab(){
  const b = document.getElementById('explFab'); if(!b || !session || session.done) return;
  const q = session.questions[session.currentIdx], open = !!explOpen[session.currentIdx] && !!(q && q.explanation);
  b.classList.toggle('on', open); b.classList.toggle('none', !(q && q.explanation));
  b.setAttribute('aria-label', (open?'Hide':'Show')+' explanation (E)');
}
/* ---- Pace check (Exam only): a bar and a watch on the exam clock, 9:30 to 11:30 ----
   Targets are even across the paper (Q = round(minutes / 120 * number of questions)) and checked every settings.pace.iv minutes (default 15).
   "Done" = answered + skipped (moved past). session.pc = {iv, cp:{minute:{g:target, d:done}}}; session.pv = questions visited.
   The watch sits in the side space on wide screens (iPad landscape) and inline on phones, where a button hides it (tm_pace_watch). */
const PACE_START=570, PACE_T=120, PACE_IVS=[10,15,20,30];
function paceOn(){ return !!(settings.pace && settings.pace.on===true); }
function paceIv(){ const v=settings.pace && settings.pace.iv; return PACE_IVS.indexOf(v)>=0 ? v : 15; }
function setPaceOn(v){ settings.pace=Object.assign({}, settings.pace||{}, {on:!!v, iv:paceIv()}); prefPersist(); renderPcRow(); }
function setPaceIv(v){ v=+v; settings.pace=Object.assign({}, settings.pace||{}, {on:paceOn(), iv:PACE_IVS.indexOf(v)>=0 ? v : 15}); prefPersist(); renderPcRow(); }
function renderPcRow(){
  const r=document.getElementById('pcRow'); if(!r) return;
  r.style.display = (testMode==='exam') ? 'flex' : 'none';
  const t=document.getElementById('pcToggle'); if(t) t.checked=paceOn();
  const b=document.getElementById('pcIvBox'); if(b) b.style.display=paceOn()?'flex':'none';
  const s=document.getElementById('pcIv'); if(s) s.value=String(paceIv());
  const tb=document.getElementById('pcTgBtn'); if(tb){ tb.style.display=paceOn()?'inline-flex':'none'; tb.textContent=paceManual(paceIv()) ? 'My targets (edit)' : 'Set my own targets'; }
}
function paceManual(iv){ const m=settings.pace && settings.pace.tg && settings.pace.tg[iv]; return (m && Object.keys(m).length) ? JSON.parse(JSON.stringify(m)) : null; }
function openPaceTargets(){
  const iv=paceIv(), m=paceManual(iv)||{}; let h='';
  for(let t=iv;t<=PACE_T;t+=iv) h+='<div class="pt-r"><span>By '+paceClk(t)+'</span><span>Q <input type="number" inputmode="numeric" class="num-input pt-in" min="0" max="999" data-t="'+t+'" value="'+(m[t]!==undefined?m[t]:'')+'" placeholder="auto '+Math.round(t/PACE_T*100)+'"></span></div>';
  document.getElementById('ptList').innerHTML=h;
  document.getElementById('paceTgOverlay').classList.add('open');
}
function closePaceTargets(){ document.getElementById('paceTgOverlay').classList.remove('open'); }
function savePaceTargets(reset){
  const iv=paceIv(), m={};
  if(!reset) document.querySelectorAll('#ptList .pt-in').forEach(i=>{ const v=parseInt(i.value,10); if(!isNaN(v) && v>=0) m[i.dataset.t]=Math.min(999,v); });
  const tg=Object.assign({}, (settings.pace&&settings.pace.tg)||{}); if(Object.keys(m).length) tg[iv]=m; else delete tg[iv];
  settings.pace=Object.assign({}, settings.pace||{}, {on:paceOn(), iv:iv, tg:tg}); prefPersist(); closePaceTargets(); renderPcRow();
}
function paceClk(t){ const tot=PACE_START+t; return (Math.floor(tot/60)%12||12)+':'+String(tot%60).padStart(2,'0'); }
function paceTarget(t,N){
  const auto=Math.min(N, Math.round(t/PACE_T*N)), m=session && session.pc && session.pc.tg;
  if(!m) return auto;
  let v=(m[t]!==undefined) ? Math.min(N,m[t]) : auto;
  Object.keys(m).forEach(k=>{ if(+k<t) v=Math.max(v, Math.min(N,m[k])); });   // a target never goes down as time goes on
  return v;
}
function paceDone(){ const a=session.answers, v=session.pv||{}, c=session.currentIdx; let n=0; for(let i=0;i<session.questions.length;i++){ if(a[i]!==undefined || (v[i] && i!==c)) n++; } return n; }
function paceState(){
  const s=session, iv=s.pc.iv, N=s.questions.length, el=Math.min(sElapsed()/60, PACE_T+1), cps=[];
  for(let t=iv;t<=PACE_T;t+=iv) cps.push(t);
  const last=Math.floor(Math.min(el,PACE_T)/iv)*iv, next=cps.find(t=>t>el);
  return {N, iv, el, cps, last, next, done:paceDone()};
}
function paceLevel(df){ return df>=0 ? 'var(--green)' : (df>=-3 ? 'var(--warn)' : 'var(--red)'); }
function paceTick(){
  try{ paceBtnSync(); }catch(e){}
  if(!session || session.done || !session.pc){ const b=document.getElementById('paceBox'); if(b) b.style.display='none'; return; }
  const st=paceState();
  if(st.last>0 && !session.pc.cp[st.last]){ session.pc.cp[st.last]={g:paceTarget(st.last,st.N), d:st.done}; try{ saveSessionSoon(); }catch(e){} }
  paceRender();
}
/* The clock icon in the Prev / Next row shows or hides the WHOLE pace card (watch, time line and questions-done bar). Remembered in localStorage tm_pace_show. */
function paceWatchOn(){ try{ return localStorage.getItem('tm_pace_show')!=='0'; }catch(e){ return true; } }
function paceBtnSync(){
  const b=document.getElementById('paceBtn'); if(!b) return;
  const has=!!(session && !session.done && session.pc);
  b.style.display = has ? 'inline-flex' : 'none';
  b.setAttribute('aria-pressed', (has && paceWatchOn()) ? 'true' : 'false');
}
function paceToggleWatch(){ try{ localStorage.setItem('tm_pace_show', paceWatchOn()?'0':'1'); }catch(e){} paceRender(true); }
function paceSide(){
  const c=document.querySelector('.container'); if(!c) return null;
  const r=c.getBoundingClientRect(), space=(window.innerWidth-r.width)/2;
  return space>=190 ? {left:Math.round(r.right+12), w:Math.min(230,Math.round(space-24))} : null;
}
function paceWatchSvg(st, ccp){
  const pt=(a,r)=>[110+r*Math.sin(a*Math.PI/180), 110-r*Math.cos(a*Math.PI/180)], f=n=>n.toFixed(1);
  let s='<svg viewBox="0 0 220 220" role="img" aria-label="Watch showing '+paceClk(Math.min(st.el,PACE_T))+'"><defs><radialGradient id="pwD" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="#2a4fb0"/><stop offset="1" stop-color="#13286b"/></radialGradient><linearGradient id="pwC" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef0f4"/><stop offset="1" stop-color="#aab1bc"/></linearGradient></defs>';
  s+='<circle cx="110" cy="110" r="108" fill="url(#pwC)"/><circle cx="110" cy="110" r="92" fill="url(#pwD)"/>';
  for(let i=0;i<60;i++){ if(i%5===0) continue; const a=pt(i*6,86), b=pt(i*6,90); s+='<line x1="'+f(a[0])+'" y1="'+f(a[1])+'" x2="'+f(b[0])+'" y2="'+f(b[1])+'" stroke="#c9d3ee" stroke-width="1" opacity=".7"/>'; }
  for(let i=0;i<12;i++){ const a=pt(i*30,70), b=pt(i*30,88); s+='<line x1="'+f(a[0])+'" y1="'+f(a[1])+'" x2="'+f(b[0])+'" y2="'+f(b[1])+'" stroke="#e4e8ef" stroke-width="'+(i%3===0?5:3.5)+'"/>'; }
  const start=st.last>0 ? st.last : st.iv;
  st.cps.filter(t=>t>=start && t<start+60).forEach(t=>{
    const ang=((PACE_START+t)%60)*6, isNext=t===st.next, passed=t<=st.el, rec=session.pc.cp[t];
    const dp=pt(ang,100), lb=pt(ang,58);
    if(passed) s+='<circle cx="'+f(dp[0])+'" cy="'+f(dp[1])+'" r="4.5" fill="'+(rec?paceLevel(rec.d-rec.g):'#7b8494')+'"/>';
    else if(isNext) s+='<circle cx="'+f(dp[0])+'" cy="'+f(dp[1])+'" r="7" fill="#ffd84d" stroke="#13286b" stroke-width="1.5"/>';
    else s+='<circle cx="'+f(dp[0])+'" cy="'+f(dp[1])+'" r="3.5" fill="none" stroke="#6b7487" stroke-width="1.6"/>';
    s+='<text x="'+f(lb[0])+'" y="'+f(lb[1]+4)+'" text-anchor="middle" font-size="15" font-weight="700" fill="'+(isNext?'#ffd84d':'#ffffff')+'" opacity="'+(isNext?1:.85)+'">Q'+paceTarget(t,st.N)+'</text>';
  });
  const tot=PACE_START+Math.min(st.el,PACE_T), ha=((tot/60)%12)*30, ma=(tot%60)*6;
  const h1=pt(ha,50), h0=pt(ha+180,12), m1=pt(ma,76), m0=pt(ma+180,16);
  s+='<line x1="'+f(h0[0])+'" y1="'+f(h0[1])+'" x2="'+f(h1[0])+'" y2="'+f(h1[1])+'" stroke="#0d1840" stroke-width="8" stroke-linecap="round"/><line x1="'+f(h0[0])+'" y1="'+f(h0[1])+'" x2="'+f(h1[0])+'" y2="'+f(h1[1])+'" stroke="#e9ecf2" stroke-width="5" stroke-linecap="round"/>';
  s+='<line x1="'+f(m0[0])+'" y1="'+f(m0[1])+'" x2="'+f(m1[0])+'" y2="'+f(m1[1])+'" stroke="#0d1840" stroke-width="6" stroke-linecap="round"/><line x1="'+f(m0[0])+'" y1="'+f(m0[1])+'" x2="'+f(m1[0])+'" y2="'+f(m1[1])+'" stroke="#e9ecf2" stroke-width="3.2" stroke-linecap="round"/>';
  s+='<circle cx="110" cy="110" r="6" fill="#e9ecf2" stroke="#0d1840" stroke-width="1.5"/></svg>';
  return s;
}
function paceRender(force){
  const box=document.getElementById('paceBox'); if(!box) return;
  try{ paceBtnSync(); }catch(e){}
  if(!session || session.done || !session.pc){ box.style.display='none'; return; }
  if(!paceWatchOn()){ box.style.display='none'; box.dataset.k=''; return; }   // hidden: nothing of the clock stays on screen, the question gets the space
  const st=paceState(), sd=paceSide(), watch=true;
  const key=[Math.floor(st.el), st.done, st.iv, sd?(sd.left+'_'+sd.w):'i', watch?1:0, st.N].join('|');
  if(!force && box.dataset.k===key) return;
  box.dataset.k=key;
  let col='var(--muted)', l1, l2='', l3='';
  if(st.el>=PACE_T){ l1='Exam time is over'; l2='You did '+st.done+' of '+st.N; col='var(--text)'; }
  else if(st.last===0){ l1='First check at '+paceClk(st.iv); l2='Be at Q'+paceTarget(st.iv,st.N)+' by then'; col='var(--text)'; }
  else { const g=paceTarget(st.last,st.N), df=st.done-g; col=paceLevel(df); l1=paceClk(st.last)+' check: '+(df>0?df+' ahead':(df===0?'on pace':(-df)+' behind')); l2='Should be at Q'+g+' \u00b7 you are at Q'+st.done; }
  if(st.next && st.el<PACE_T) l3='By '+paceClk(st.next)+' be at Q'+paceTarget(st.next,st.N);
  const every=sd ? Math.max(1,Math.ceil(st.cps.length/4)) : (st.cps.length>8 ? 2 : 1), fillc=(st.last>0 && st.el<PACE_T) ? paceLevel(st.done-paceTarget(st.last,st.N)) : 'var(--brand)';
  let tl='<div class="pace-trk"></div><div class="pace-fill" style="width:'+Math.min(100,st.el/PACE_T*100)+'%;background:var(--border);"></div>';
  st.cps.forEach((t,i)=>{ const on=t===st.last, x=t/PACE_T*100;
    tl+='<div class="pace-tick'+(on?' on':'')+'" style="left:calc('+x+'% - 1px);"></div>';
    if(i%every===0 || on) tl+='<div class="pace-tq'+(on?' on':'')+'" style="left:'+x+'%;">Q'+paceTarget(t,st.N)+'</div><div class="pace-tt'+(on?' on':'')+'" style="left:'+x+'%;">'+paceClk(t)+'</div>'; });
  tl+='<div class="pace-now" style="left:calc('+Math.min(100,st.el/PACE_T*100)+'% - 5px);"></div>';
  let ql='<div class="pace-trk q"></div><div class="pace-fill q" style="width:'+(st.N?st.done/st.N*100:0)+'%;background:'+fillc+';"></div>';
  if(st.last>0) ql+='<div class="pace-tick q on" style="left:calc('+(st.N?paceTarget(st.last,st.N)/st.N*100:0)+'% - 1px);"></div>';
  box.innerHTML='<div class="pace-top">'+(watch?'<div class="pace-w">'+paceWatchSvg(st)+'</div>':'')+'<div class="pace-tx"><div class="pace-s" style="color:'+col+'">'+l1+'</div><div class="pace-d">'+l2+'</div>'+(l3?'<div class="pace-n">'+l3+'</div>':'')+'</div></div>'
    +'<div class="pace-lh"><span>Time</span><span>9:30 to 11:30</span></div><div class="pace-lane t">'+tl+'</div>'
    +'<div class="pace-lh"><span>Questions done</span><span>0 to '+st.N+'</span></div><div class="pace-lane q">'+ql+'</div>';
  box.classList.toggle('side', !!sd);
  if(sd){ box.style.left=sd.left+'px'; box.style.width=sd.w+'px'; } else { box.style.left=''; box.style.width=''; }
  box.style.display='block';
}
window.addEventListener('resize', ()=>{ try{ paceRender(true); }catch(e){} });
function paceResultHtml(){
  const pc=session && session.pc; if(!pc) return '';
  const ks=Object.keys(pc.cp||{}).map(Number).sort((a,b)=>a-b); if(!ks.length) return '';
  let h='<div class="pace-res"><div class="pace-rh">Pace at each check</div>';
  ks.forEach(t=>{ const r=pc.cp[t], df=r.d-r.g; h+='<div class="pace-rr"><span class="pr-t">'+paceClk(t)+'</span><span class="pr-q">Should be Q'+r.g+' \u00b7 you were at Q'+r.d+'</span><span class="pr-d" style="color:'+paceLevel(df)+'">'+(df>0?'+'+df:(df===0?'on pace':df))+'</span></div>'; });
  return h+'</div>';
}
/* ---- Account status (build index-59): the separate profile icon is gone. Sign in / sign out lives permanently at the top of the Backup & storage sheet; the small dot on the storage icon shows the state. ---- */
function acctMode(){ try{ if(typeof firebase==='undefined' || storageMode!=='cloud' || !firebase.auth().currentUser) return 'local'; }catch(e){ return 'local'; } return syncAccount ? 'in' : 'out'; }
function renderAcctBtn(){ const d=document.getElementById('acctDot'), b=document.getElementById('storageBtn'); if(!d||!b) return; const m=acctMode(); d.className='acct-dot '+m; b.setAttribute('aria-label', m==='in' ? 'Backup & storage, signed in' : 'Backup & storage, not signed in'); }
function acctSignInTap(){ if(acctMode()==='local'){ showToast('Sign-in needs the online database, which is not connected right now. Check your internet and try again.','info'); return; } googleSyncSignIn(); }
setInterval(()=>{ try{ renderAcctBtn(); }catch(e){} }, 2500);
function renderRunning(){
  if(session && session.pc){ (session.pv=session.pv||{})[session.currentIdx]=1; try{ paceRender(true); }catch(e){} }
  const el = document.getElementById('qList');
  el.innerHTML = '';
  const idx = session.currentIdx;
  const q = session.questions[idx];
  const div = document.createElement('div');
  div.className = 'card';
  div.id = 'qc-'+idx;
  const _cfWait = confNeeded(idx) && !session.answers[idx];
  let optsHtml = ordOpts(q).map(o=>
    `<button class="opt${_cfWait?' conf-wait':''}" data-key="${o.key}" onclick="answerQ(${idx},'${o.key}')">${optLbl(o.key)} ${escH(o.text)}</button>`
  ).join('');
  const _mkPending = !!(session.mask && session.mask[idx]==='hide' && !session.answers[idx]);
  if(_mkPending) optsHtml = maskBoxHtml(idx);
  if(confOn() && !_mkPending) optsHtml = confRowHtml(idx) + optsHtml;
  const tagHtml = srcTagHtml(q.sourceTag);
  // Disputed (*) questions have no single right answer, so unlike a normal reveal this note/explanation
  // is shown immediately — in both practice and exam mode — rather than withheld until the test ends.
  const disputedHtml = q.correctKey==='*'
    ? '<p class="muted" style="font-size:11.5px;color:var(--warn);margin:2px 0 6px;">⚠ Disputed — any option you choose will be scored correct.</p>'
      + explBlock(q)
    : '';
  const stW=q.wc||0, stR=Math.max(0,(q.attemptCount||0)-stW);
  const hintHtml = (session.testMode==='exam' || !(q.attemptCount>0)) ? '' : ((!q.rs && stW>0) ? '<p class="wrongnote">⚠ You got this wrong last time</p>' : '') + '<div class="qchips"><span class="qc g">Right '+stR+(stR===1?' time':' times')+'</span><span class="qc r">Wrong '+stW+(stW===1?' time':' times')+'</span></div>';
  const flagBar = `<div class="tbar"><div class="tb1"><span class="tagline">${escH(q.subject||'General')} › ${escH(q.topic||'General')}</span><span class="qtimer${(qLeftNow()!==null && qLeftNow()<=5)?' qt-low':''}" id="qtimer">${qChipText()}</span></div><div class="tb2"><button class="flagbtn ${q.issue?'issue-on':''}" onclick="toggleIssue(${idx})" title="Mark a language/option/incomplete problem" aria-label="Mark a problem with this question">${LINE_ICON('alert')}<span>Issue</span></button>${session.testMode==='exam'?bmBtnHtml(q,idx):archBtnHtml(q,idx)}<button class="flagbtn ${q.flagged?'on':''}" id="flagBtn" onclick="toggleFlag(${idx})">${flagInner(q.flagged)}</button></div></div>`;
  const _hasExpl = (q.correctKey!=='*');   // disputed (*) questions already show their explanation
  const explPart = (session.testMode!=='exam')
    ? `<div class="explwrap" style="margin-top:10px;text-align:left;display:flex;gap:10px;align-items:center;">${_hasExpl ? `<button type="button" id="explFab" class="secondary explfab" onclick="toggleExpl(${idx})" title="Explanation (E)" aria-label="Show explanation (E)">${LINE_ICON('bulb').replace('bico','nsvg')}</button>` : ''}<button type="button" id="notesFab" class="secondary explfab" data-n="${noteCountForQ(q)}" onclick="openQuestionNotes(${idx})" title="Notes" aria-label="Notes for this topic">${NOTE_ICON}</button>${recallFabHtml(idx)}</div>${_hasExpl ? `<div id="explbox-${idx}">${explOpen[idx] ? explBlock(q) : ''}</div>` : ''}` : '';
  div.innerHTML = flagBar + `<div class="qhead">${qHtml(q.text,'Q'+(idx+1)+'. ')}</div>${tagHtml}${hintHtml}${disputedHtml}${optsHtml}${_mkPending?'':rsnRowHtml(idx)}${_mkPending?'':explPart}`;
  el.appendChild(div);
  applyAnsweredState(idx);
  updateExplFab();
  document.getElementById('qNav').textContent = `Question ${idx+1} of ${session.questions.length}`;
  document.getElementById('prevBtn').disabled = idx===0;
  document.getElementById('nextBtn').disabled = idx===session.questions.length-1;
  updateFooter();
}
function applyAnsweredState(idx){
  const a = session.answers[idx];
  if(!a) return;
  const q = session.questions[idx];
  const card = document.getElementById('qc-'+idx);
  if(!card) return;
  if(session.testMode==='exam' && !session.done){
    card.querySelectorAll('.opt').forEach(btn=>{
      btn.classList.remove('locked');
      btn.classList.toggle('selected-exam', btn.getAttribute('data-key')===a);
    });
    return;
  }
  card.querySelectorAll('.opt').forEach(btn=>{
    btn.classList.add('locked');
    const k = btn.getAttribute('data-key');
    if(q.correctKey==='*'){ if(k===a) btn.classList.add('correct'); }
    else if(k===a && k===q.correctKey) btn.classList.add('correct');
    else if(k===a && k!==q.correctKey) btn.classList.add('wrong');
    else if(k===q.correctKey) btn.classList.add('reveal');
  });
}
function answerQ(idx,key){
  if(session.mask && session.mask[idx]==='hide') return;
  if(confNeeded(idx)){ confNudge(idx); return; }   // confidence analysis: pick how sure you are first
  const exam = session.testMode==='exam' && !session.done;      // exam mode: change the answer as often as you like until you finish
  if(session.answers[idx] && !exam) return;
  if(session.answers[idx]===key) return;
  session.answers[idx] = key;
  if(session.rd) session.rdOf[idx]=rdCur();   // the round in which this answer was given
  if(!exam){ qBank(); session.qAt = null; session.qv = null; }   // Practice: the question clock stops once answered
  applyAnsweredState(idx);
  try{ confLock(idx); }catch(e){}
  try{ rsnShow(idx); }catch(e){}
  /* A wrong answer is flagged automatically when the test ends (or is discarded); nothing changes on screen while the test is running. */
  try{ syncRecallFab(idx); }catch(e){}
  updateFooter();
  saveSession();
}
function toggleFlag(idx){
  const q = session.questions[idx];
  q.flagged = !q.flagged;
  srOnFlag(q, q.flagged);
  (session.flagTouched = session.flagTouched || {})[q.id] = 1;   // flagged by hand during this test: the end-of-test clean-up must not undo it
  if(!q.flagged && session.pendFlag) delete session.pendFlag[q.id];   // taken off by hand: do not put it back at the end
  persistQuestion(q);
  renderRunning();
}

/* ===== Bookmarks + question navigator (practice and exam) =====
   Boxes: grey = not attempted, green = attempted, yellow = bookmarked. Bookmarks belong to this test only. */
let qPalOpen=false, _qPalSig='';
function bmBtnHtml(q,idx){
  const on=!!(session.bm&&session.bm[q.id]);
  return '<button class="flagbtn '+(on?'bm-on':'')+'" onclick="toggleBm('+idx+')" title="Bookmark to revisit later (B)" aria-pressed="'+on+'" aria-label="Bookmark this question (B)"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4.2-6.5 4.2v-16a1 1 0 0 1 1-1z" fill="'+(on?'currentColor':'none')+'" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>'+'<span>'+(on?'Bookmarked':'Bookmark')+'</span></button>';
}
function toggleBm(idx){
  if(!session||session.done||session.testMode!=='exam') return;
  const q=session.questions[idx]; if(!q) return;
  const m=(session.bm=session.bm||{});
  if(m[q.id]) delete m[q.id]; else m[q.id]=1;
  renderRunning(); saveSessionSoon();
}
function toggleQPal(force){
  qPalOpen = (typeof force==='boolean') ? force : !qPalOpen;
  _qPalSig=''; renderQPal();
}
function qPalGo(i){ qPalOpen=false; _qPalSig=''; if(i===session.currentIdx){ renderQPal(); return; } gotoQ(i); }
function renderQPal(){
  const box=document.getElementById('qPal'), btn=document.getElementById('qMenuBtn');
  const exam=!!session && session.testMode==='exam';
  if(btn) btn.style.display = exam ? '' : 'none';   // navigator + bookmarks are exam-mode only
  if(!box||!session||session.done||!exam){ if(box) box.style.display='none'; return; }
  if(btn) btn.setAttribute('aria-expanded', qPalOpen?'true':'false');
  if(!qPalOpen){ box.style.display='none'; _qPalSig=''; return; }
  const bm=session.bm||{}; let a=0,b=0,h='';
  session.questions.forEach((q,i)=>{
    const ans=!!session.answers[i], mk=!!bm[q.id]; if(ans)a++; if(mk)b++;
    h+='<button type="button" class="'+(mk?'bm ':'')+(ans?'ans ':'')+((!ans && session.rd && rdCur()>0)?('u'+(rdCur()+1)+' '):'')+(i===session.currentIdx?'cur':'')+'" aria-label="Question '+(i+1)+(mk?', bookmarked':'')+(ans?', attempted':', not attempted')+'" onclick="qPalGo('+i+')">'+(i+1)+'</button>';
  });
  const n=session.questions.length;
  const html='<div class="qlegend"><span><i style="background:#22c55e"></i>Attempted '+a+'</span><span><i style="background:'+((session.rd&&rdCur()===1)?'#9ca3af':(session.rd&&rdCur()===2)?'#ef4444':'#e5e7eb')+'"></i>Not attempted '+(n-a)+'</span><span><i style="background:#facc15"></i>Bookmarked '+b+'</span></div><div class="qgrid">'+h+'</div>';
  if(html===_qPalSig && box.style.display!=='none') return;
  _qPalSig=html; box.innerHTML=html; box.style.display='block';
}
const ISSUE_REASONS=[
  'Explanation belongs to another question','Explanation is missing or cut off','Statements / list are jumbled or badly formatted','Option is missing or cut off',
  'Options mixed with other text','Wrong answer key','Question text is cut off or incomplete','Two questions merged into one',
  'Garbled or Hindi characters','Page header / footer text inside','Other'];
function toggleIssue(idx){
  const q = session.questions[idx];
  if(q.issue){ q.issue=false; q.issueReasons=null; persistQuestion(q); renderRunning(); return; }   // un-marking needs no questions
  issuePick(q, reasons=>{
    q.issue=true; q.issueReasons=reasons; persistQuestion(q);
    sendQuestionIssue(q);   // marking quietly sends the question, with the reasons picked, to the admin
    renderRunning();
  });
}
/* Small sheet listing the usual problems; one tap on each that applies, then Send (Skip sends without a reason). */
function issuePick(q, done){
  const old=document.getElementById('issuePicker'); if(old) old.remove();
  const d=document.createElement('div'); d.id='issuePicker';
  d.style.cssText='position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;';
  d.innerHTML='<div style="background:var(--card);color:var(--text);width:100%;max-width:520px;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));max-height:85vh;overflow:auto;box-shadow:0 -4px 24px rgba(0,0,0,.25);">'
   +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><b>What is wrong with this question?</b><button type="button" class="secondary" id="ipX" aria-label="Close" style="padding:2px 10px;">\u2715</button></div>'
   +ISSUE_REASONS.map((r,i)=>'<label style="display:flex;gap:10px;align-items:center;padding:9px 4px;border-top:1px solid var(--border);cursor:pointer;"><input type="checkbox" value="'+i+'" style="width:20px;height:20px;flex:none;"><span>'+escH(r)+'</span></label>').join('')
   +'<div style="display:flex;gap:8px;margin-top:12px;"><button type="button" class="secondary" id="ipSkip" style="flex:1;">Skip</button><button type="button" id="ipSend" style="flex:2;">Send</button></div></div>';
  document.body.appendChild(d);
  const close=()=>{ d.remove(); };
  const send=pick=>{ close(); done(pick); };
  d.querySelector('#ipX').onclick=close;
  d.addEventListener('click',e=>{ if(e.target===d) close(); });
  d.querySelector('#ipSkip').onclick=()=>send([]);
  d.querySelector('#ipSend').onclick=()=>send([...d.querySelectorAll('input:checked')].map(x=>ISSUE_REASONS[+x.value]));
}
/* Time spent on the question on screen. It counts while the question is open; in practice mode it stops once the question is answered
   (exam mode keeps counting, since the answer can still change). Times are kept per question and survive Resume. */
function fmtQ(sec){ sec=Math.floor(sec); return String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'); }
function qTimeNow(){ if(!session) return 0; return ((session.qt&&session.qt[session.currentIdx])||0)+(session.qAt?(Date.now()-session.qAt)/1000:0); }
function qBank(){ if(!session||session.done) return; session.qt=session.qt||{}; session.qt[session.currentIdx]=qTimeNow(); if(session.qAt) session.qAt=Date.now(); }
function qResume(){ if(!session) return; session.qAt=(session.testMode!=='exam' && session.answers[session.currentIdx]) ? null : Date.now(); session.qv=session.qAt; }
function nextQ(){ if(session && session.currentIdx < session.questions.length-1){ qBank(); session.currentIdx++; qResume(); renderRunning(); focusQuestion(); saveSessionSoon(); } }
function prevQ(){ if(session && session.currentIdx > 0){ qBank(); session.currentIdx--; qResume(); renderRunning(); focusQuestion(); saveSessionSoon(); } }
/* Swipe on the test screen: left = next question, right = previous. Ignored on inputs, wide tables that scroll sideways, the question list and while the notes panel is open. */
(function(){
  let sx=0, sy=0, t0=0, on=false;
  const root=()=>document.getElementById('testRunning');
  function blocked(t){
    if(!t || !t.closest) return true;
    if(t.closest('input,textarea,select,[contenteditable="true"],#qPal')) return true;
    const r=root();
    for(let e=t; e && e!==r; e=e.parentElement){
      if(e.scrollWidth>e.clientWidth+2){ const ox=getComputedStyle(e).overflowX; if(ox==='auto'||ox==='scroll') return true; }
    }
    return false;
  }
  document.addEventListener('touchstart',e=>{
    on=false;
    if(!session || session.done || !document.body.classList.contains('t-run') || e.touches.length!==1) return;
    if(document.getElementById('notesPanel')) return;
    const r=root(); if(!r || !r.contains(e.target) || blocked(e.target)) return;
    sx=e.touches[0].clientX; sy=e.touches[0].clientY; t0=Date.now(); on=true;
  },{passive:true});
  document.addEventListener('touchend',e=>{
    if(!on) return; on=false;
    if(!session || session.done || !e.changedTouches.length) return;
    const dx=e.changedTouches[0].clientX-sx, dy=e.changedTouches[0].clientY-sy;
    if(Math.abs(dx)<60 || Math.abs(dx)<Math.abs(dy)*1.6 || Date.now()-t0>800) return;
    try{ const sel=window.getSelection && window.getSelection(); if(sel && String(sel).length>0) return; }catch(x){}
    const before=session.currentIdx;
    if(dx<0) nextQ(); else prevQ();
    if(session.currentIdx!==before){ try{ const c=document.querySelector('#qList .card'); if(c) c.classList.add(dx<0?'sw-l':'sw-r'); }catch(x){} }
  },{passive:true});
  document.addEventListener('touchcancel',()=>{ on=false; },{passive:true});
})();
/* ---------- Swipe between the main tabs (build index-59) ----------
   Home <-> Practice <-> Progress <-> Planner. A quick, mostly horizontal swipe moves one tab. It never starts inside a running test (that has its own question swipe),
   a pop-up or sheet, a text box / slider, anything that scrolls sideways (charts, tables), or the planner calendar (long-press and drag picks dates there). */
(function(){
  const ORDER=['home','test','history','planner'];
  let sx=0, sy=0, t0=0, on=false;
  function curTab(){ for(const n of ORDER){ const sc=document.getElementById('screen-'+n); if(sc && sc.classList.contains('active')) return n; } return null; }
  function blocked(t){
    if(!t || !t.closest) return true;
    if(t.closest('input,textarea,select,[contenteditable="true"],#qPal,#plBody .pl-cl,.pl-menu')) return true;
    if(document.querySelector('[id$="Overlay"].open,#notesPanel,#mapOv')) return true;
    for(let e=t; e && e!==document.body; e=e.parentElement){
      const cs=getComputedStyle(e);
      if(cs.position==='fixed' && e.tagName!=='NAV' && e.tagName!=='HEADER' && e.id!=='footerBar') return true;
      if(e.scrollWidth>e.clientWidth+2 && (cs.overflowX==='auto'||cs.overflowX==='scroll')) return true;
    }
    return false;
  }
  document.addEventListener('touchstart',e=>{
    on=false;
    if(e.touches.length!==1 || document.body.classList.contains('t-run') || !curTab()) return;
    if(blocked(e.target)) return;
    sx=e.touches[0].clientX; sy=e.touches[0].clientY; t0=Date.now(); on=true;
  },{passive:true});
  document.addEventListener('touchend',e=>{
    if(!on) return; on=false;
    if(!e.changedTouches.length || document.body.classList.contains('t-run')) return;
    const dx=e.changedTouches[0].clientX-sx, dy=e.changedTouches[0].clientY-sy;
    if(Math.abs(dx)<70 || Math.abs(dx)<Math.abs(dy)*1.8 || Date.now()-t0>700) return;
    try{ const sel=window.getSelection && window.getSelection(); if(sel && String(sel).length>0) return; }catch(x){}
    const c=curTab(); if(!c) return;
    const nx=ORDER.indexOf(c)+(dx<0?1:-1); if(nx<0||nx>=ORDER.length) return;
    switchTab(ORDER[nx]);
    try{ const sc=document.getElementById('screen-'+ORDER[nx]); if(sc){ sc.style.setProperty('--sx',(dx<0?'28px':'-28px')); sc.classList.remove('tab-in'); void sc.offsetWidth; sc.classList.add('tab-in'); setTimeout(()=>sc.classList.remove('tab-in'),260); } }catch(x){}
  },{passive:true});
  document.addEventListener('touchcancel',()=>{ on=false; },{passive:true});
})();
function updateFooter(){
  if(!session) return;
  try{ paceTick(); }catch(e){}
  const answered = Object.keys(session.answers).length;
  const total = session.questions.length;
  const elapsed = Math.floor(((session.pausedAt||Date.now())-session.startTime)/1000);
  const mm = String(Math.floor(elapsed/60)).padStart(2,'0');
  const ss = String(elapsed%60).padStart(2,'0');
  const fi = document.getElementById('footerInfo');
  { const fb=document.getElementById('footerBar'), nb=document.getElementById('rdNextBtn');
    if(fb){ fb.classList.toggle('rd-on', !!session.rd); if(!session.rd) fb.classList.remove('rd-over'); fb.classList.toggle('on-last', answered>=total || session.currentIdx>=total-1); }
    if(nb && !session.rd) nb.style.display='none'; }
  if(session.rd){   // rounds: the time of the round is a guide only; over time the bar turns red and the student is told once
    const n=session.rd.m.length, rc=rdCur(), left=rdLeft(), over=left<0, fb=document.getElementById('footerBar'), nb=document.getElementById('rdNextBtn');
    fi.textContent = `${answered} / ${total} answered \u00b7 Round ${rc+1} of ${n} \u00b7 ` + (over ? '+'+fmtLeft(-left)+' over' : '\u23F3 '+fmtLeft(left)+' left');
    fi.classList.toggle('tl-low', left<=60); if(fb) fb.classList.toggle('rd-over', over);
    if(nb){ nb.style.display = rc<n-1 ? '' : 'none'; nb.textContent = 'Round '+(rc+2)+' \u25B8'; }
    if(over && !(session.rdWarn && session.rdWarn[rc])){ (session.rdWarn=session.rdWarn||{})[rc]=1; try{ showToast(rc<n-1 ? 'Round '+(rc+1)+' time is over. Start Round '+(rc+2)+' when you are ready.' : 'Round '+(rc+1)+' time is over. Finish the test when you are ready.','warn'); }catch(e){} }
  } else if(session.lim){   // time limit: show what is left; the test is submitted by itself at zero
    const left = session.lim - elapsed;
    fi.textContent = `${answered} / ${total} answered · \u23F3 ${fmtLeft(left)} left`;
    fi.classList.toggle('tl-low', left<=60);
    if(left<=0 && !session.done && !session.autoSub){ session.autoSub=true; fi.classList.remove('tl-low'); try{ showToast('Time is up. Your test has been submitted.','warn'); }catch(e){} finishTest(); return; }
  } else { fi.classList.remove('tl-low'); fi.textContent = `${answered} / ${total} answered · ${mm}:${ss}`; }
  const qe = document.getElementById('qtimer'); if(qe){ qe.textContent = qChipText(); const lr=qLeftNow(); qe.classList.toggle('qt-low', lr!==null && lr<=5); }
  try{ qLimTick(); }catch(e){ console.warn(e); }
  try{ renderQPal(); }catch(e){}
  if(!session.done && Date.now()-_sessAt>10000) saveSession();   // keeps the elapsed time fresh
}
document.addEventListener('keydown', function(e){
  if(!session || session.done) return;
  const tag = document.activeElement ? document.activeElement.tagName : '';
  if(tag==='INPUT'||tag==='TEXTAREA') return;
  if(document.getElementById('notesPanel') || document.getElementById('keysIntro') || document.getElementById('issuePicker')) return;
  const map = {'1':'a','2':'b','3':'c','4':'d','5':'e'};
  if(map[e.key]){
    const q = session.questions[session.currentIdx];
    const so=ordOpts(q)[+e.key-1]; if(so) answerQ(session.currentIdx, so.key);
  } else if(e.key==='ArrowRight'||e.key==='ArrowDown'){ e.preventDefault(); nextQ(); }
  else if(e.key==='ArrowLeft'||e.key==='ArrowUp'){ e.preventDefault(); prevQ(); }
  else if(e.key===' '){ e.preventDefault(); toggleFlag(session.currentIdx); }
  else if((e.key==='r'||e.key==='R'||e.key==='t'||e.key==='T') && !e.ctrlKey && !e.metaKey && !e.altKey && session.mask && session.mask[session.currentIdx]==='hide' && !session.answers[session.currentIdx]){
    e.preventDefault(); maskReveal(session.currentIdx, (e.key==='r'||e.key==='R') ? 'rec' : 'show');     // R = I recall it, T = not recalled (show options)
  }
  else if((e.key==='n'||e.key==='N') && !e.ctrlKey && !e.metaKey && !e.altKey && session.testMode!=='exam'){
    e.preventDefault(); if(!(session.mask && session.mask[session.currentIdx]==='hide' && !session.answers[session.currentIdx])) openQuestionNotes(session.currentIdx, true);   // N = notes for this question's topic
  }
  else if((e.key==='e'||e.key==='E') && !e.ctrlKey && !e.metaKey && !e.altKey){ e.preventDefault(); toggleExpl(session.currentIdx); }
  else if((e.key==='b'||e.key==='B') && session.testMode==='exam' && !e.ctrlKey && !e.metaKey && !e.altKey){ e.preventDefault(); toggleBm(session.currentIdx); }
});
function buildReviewHtml(items){
  if(!items.length) return '';
  const cards = items.map(({q,chosen},i)=>{
    const optsHtml = ordOpts(q).map(o=>{
      let cls='opt locked';
      if(o.key===chosen && o.key===q.correctKey) cls+=' correct';
      else if(o.key===chosen) cls+=' wrong';
      else if(o.key===q.correctKey) cls+=' reveal';
      return `<div class="${cls}">${optLbl(o.key)} ${escH(o.text)}</div>`;
    }).join('');
    const tagHtml = srcTagHtml(q.sourceTag);
    return `<div class="card"><div class="muted" style="font-size:11px;">${escH(q.subject||'General')} › ${escH(q.topic||'General')}</div><div class="qhead">${qHtml(q.text,(i+1)+'. ')}</div>${tagHtml}${optsHtml}${explBlock(q)}</div>`;
  }).join('');
  return `<h3 style="margin-top:6px;">Revise your incorrect answers</h3>${cards}`;
}
/* The question-by-question scoring of a test (attempt counts, wrong counts, flags, review schedules, history of each question).
   It runs when a test is finished and also when an unfinished test is discarded, so an answer you gave is never lost. */
function applyAttempts(sess, avgTimeQ){
  let correct=0, incorrect=0, dayNew=0, dayRev=0; const wrongIds=[], reviewItems=[], maskTally={}, topicBreakdown={}, marksBy={}, subSec={};
  const mk = sess.marking;
  sess.questions.forEach((q,idx)=>{
    const a = sess.answers[idx];
    if(mk){ const k0=(q.subject||'General')+'|||'+(q.topic||'General'), b=marksBy[k0]||(marksBy[k0]={m:0,x:0}); b.x+=mk.r; if(a) b.m += (a===q.correctKey||q.correctKey==='*') ? mk.r : -mk.w; }
    { const _t=sess.qt&&sess.qt[idx]; if(_t>0){ const _s=q.subject||'General'; subSec[_s]=(subSec[_s]||0)+_t; } }   // real seconds on every question you opened, for the planner's time balance
    if(!a) return;
    const _pl=q.ls, _first=!(q.attemptCount>0);
    q.attemptCount = (q.attemptCount||0)+1; q.ls = Date.now();
    if(_first) dayNew++; else dayRev++;
    const key = (q.subject||'General')+'|||'+(q.topic||'General');
    if(!topicBreakdown[key]) topicBreakdown[key] = {questions:0, correct:0, timeSec:0};
    topicBreakdown[key].questions++;
    topicBreakdown[key].timeSec += avgTimeQ;
    const keepFlag = !!(sess.flagTouched && sess.flagTouched[q.id] && q.flagged);   // flagged by hand in this very test
    const _rm = !!(sess.recallMiss && sess.recallMiss[idx]) && a===q.correctKey;   // said "I recall it", then needed the options: half a miss
    if(a===q.correctKey || q.correctKey==='*'){
      correct++; topicBreakdown[key].correct++; if(!_rm) q.rs=(q.rs||0)+1;
      const finished = (q.arch || _rm) ? false : srOnCorrect(q, localDayStr());
      if(_rm && !q.arch && !q.flagged && sess.pendFlag && sess.pendFlag[q.id]) q.flagged=true;   // flagged by the recall button; make sure it is saved
      if(q.flagged && !keepFlag && (((q.rs||0)>=2 && autoUnflagOn()) || finished)){ q.flagged=false; }   // right twice in a row (only if the Profile switch is on, default off) or schedule finished: no longer a weak spot
    }
    else {
      incorrect++; q.wc=(q.wc||0)+1; q.rs=0;
      wrongIds.push(q.id);
      reviewItems.push({q,chosen:a});
      const _dropped = !!(sess.liveFlag && sess.liveFlag[q.id]) && !(sess.pendFlag && sess.pendFlag[q.id]) && !q.flagged;   // flagged when it was wrong, then un-flagged by hand: leave it that way
      if(!q.flagged && !q.arch && !_dropped && afwOn()) q.flagged = true;
      if(!q.arch && !_dropped && (afwOn() || q.flagged)) srOnWrong(q, localDayStr());
    }
    if(q.flagged && !srClean(q.sr)) srOnFlag(q, true);
    { const _ok=(a===q.correctKey||q.correctKey==='*'); const _ms=sess.mask&&sess.mask[idx], _ev=_rm?'miss':(_ms==='rec'?'strong':(_ms==='show'?'weak':null)); if(_ev){ const t=(maskTally[_ms]=maskTally[_ms]||{n:0,ok:0}); t.n++; if(_rm) t.miss=(t.miss||0)+1; else if(_ok) t.ok++; } try{ attemptLog(q,_ok,idx,_rm?'miss':_ms); smartAfter(q,_ok,_pl,_first,_ev); }catch(e){} }
    persistQuestion(q);
  });
  return {correct, incorrect, dayNew, dayRev, wrongIds, reviewItems, maskTally, topicBreakdown, marksBy, subSec};
}
/* ===== Test analysis: off by default, switched on in Profile > Test analysis. Stage 1 = capture (confidence, source, per-question record). ===== */
function anOn(k){ return !!(settings.an && settings.an[k]===true); }
function afwOn(){ return settings.afw!==false; }   /* flag wrong answers automatically: on by default, as before */
function setAn(k,v){ settings.an=settings.an||{}; settings.an[k]=!!v; persistSettings(); try{ renderProfile(); renderSrcRow(); }catch(e){} }
function setAfw(v){ settings.afw=!!v; persistSettings(); }
const CONF=[['s','Sure'],['b','50\u201350'],['t','1 in 3'],['g','Guess']];   /* the student must pick one before the options unlock */
function confOn(){ return !!session && (session.cfOn===undefined ? anOn('cm') : !!session.cfOn); }
function confNeeded(idx){ return confOn() && !(session.conf||{})[idx]; }
function confRowHtml(idx){
  const cur=(session.conf||{})[idx], lock=!!session.answers[idx] && session.testMode!=='exam';
  return '<div id="cf-'+idx+'" style="display:flex;align-items:center;gap:6px;margin:0 0 '+(cur||session.answers[idx]?'8':'2')+'px;"><span class="muted" style="font-size:12px;white-space:nowrap;">How sure?</span>'
    + CONF.map(c=>'<button type="button" class="secondary" style="flex:1;padding:6px 4px;font-size:13px;'+(cur===c[0]?'outline:2px solid var(--accent);':'')+'"'+(lock?' disabled':'')+' onclick="setConf('+idx+',\''+c[0]+'\')">'+c[1]+'</button>').join('')+'</div>'
    + ((cur||session.answers[idx]) ? '' : '');
}
function setConf(idx,k){
  if(!session || (session.answers[idx] && session.testMode!=='exam')) return;
  session.conf=session.conf||{};
  session.conf[idx]=k;   // a choice is required, so tapping the same one again keeps it
  const r=document.getElementById('cf-'+idx);
  if(r) r.querySelectorAll('button').forEach((b,i)=>{ b.style.outline=(session.conf[idx]===CONF[i][0])?'2px solid var(--accent)':''; });
  const card=document.getElementById('qc-'+idx); if(card) card.querySelectorAll('.opt.conf-wait').forEach(b=>b.classList.remove('conf-wait'));   // unlock the options
  const h=document.getElementById('cfh-'+idx); if(h) h.remove(); if(r) r.style.marginBottom='8px';
  saveSession();
}
function confNudge(idx){
  try{ showToast('First choose how sure you are.','info'); }catch(e){}
  const r=document.getElementById('cf-'+idx); if(r){ try{ r.animate([{transform:'translateX(0)'},{transform:'translateX(-6px)'},{transform:'translateX(6px)'},{transform:'translateX(0)'}],{duration:260}); }catch(e){} }
}
function confLock(idx){ if(!session || session.testMode==='exam') return; const r=document.getElementById('cf-'+idx); if(r) r.querySelectorAll('button').forEach(b=>{ b.disabled=true; }); }
/* build index-88: Practice mode, confidence marking on, Detailed analysis on: right after a wrong answer the four reasons appear under the options. They can be skipped; a reason picked here is already ticked in the Detailed analysis. */
const RSN_GUIDE=[['k','Never read it in my source.'],['r','Read it, but could not recall it.'],['c','Knew the facts, applied them wrongly.'],['s','Knew it fully, slipped (misread, wrong bubble).']];
function rsnGuideHtml(id){
  return '<div id="'+id+'" style="display:none;border:1px solid var(--border);border-radius:10px;padding:8px 10px;margin:6px 0;font-size:12px;line-height:1.7;">'+RSN_GUIDE.map(g=>{ const c=ANC.find(x=>x[0]===g[0]); return '<div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:'+c[2]+';margin-right:6px;"></span><b>'+c[1]+':</b> '+g[1]+'</div>'; }).join('')+'</div>';
}
function rsnHelp(id){ const e=document.getElementById(id); if(e) e.style.display = e.style.display==='none' ? 'block' : 'none'; }
function rsnRowHtml(idx){
  if(!session || session.done || session.testMode==='exam' || !confOn() || !anOn('da')) return '';
  const a=session.answers[idx], q=session.questions[idx]; if(!a || !q || q.correctKey==='*' || a===q.correctKey) return '';
  const cur=(session.rsn||{})[idx];
  return '<div id="rsn-'+idx+'" style="margin:10px 0 0;"><div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;"><span class="muted" style="font-size:12px;">Why did you miss it?</span><button type="button" class="secondary" aria-label="Which reason to pick" style="min-height:26px;height:26px;width:26px;padding:0;border-radius:50%;font-size:13px;" onclick="rsnHelp(\'rsnG-'+idx+'\')">?</button></div>'
    +'<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">'+ANC.map(c=>'<button type="button" class="secondary" style="min-height:40px;padding:6px 8px;font-size:13px;'+(cur===c[0]?'background:'+c[2]+';color:'+c[3]+';border:2px solid '+c[2]+';':'')+'" onclick="rsnPick('+idx+',\''+c[0]+'\')"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:'+c[2]+';margin-right:6px;"></span>'+c[1]+'</button>').join('')+'</div>'
    +rsnGuideHtml('rsnG-'+idx)+'</div>';
}
function rsnShow(idx){
  const card=document.getElementById('qc-'+idx); if(!card || document.getElementById('rsn-'+idx)) return;
  const h=rsnRowHtml(idx); if(!h) return;
  const ew=card.querySelector('.explwrap'); if(ew) ew.insertAdjacentHTML('beforebegin',h); else card.insertAdjacentHTML('beforeend',h);
}
function rsnPick(idx,c){
  if(!session || session.done) return;
  session.rsn=session.rsn||{};
  if(session.rsn[idx]===c) delete session.rsn[idx]; else session.rsn[idx]=c;   // tap again to clear
  const was=document.getElementById('rsnG-'+idx), open=!!was && was.style.display!=='none';
  const row=document.getElementById('rsn-'+idx); if(row){ const t=document.createElement('div'); t.innerHTML=rsnRowHtml(idx); if(t.firstChild) row.replaceWith(t.firstChild); }
  if(open) rsnHelp('rsnG-'+idx);
  saveSession();
}
function renderSrcRow(){ try{ renderCfRow(); }catch(e){} }   /* the PYQ / Test series choice at the top of Choose your own now also tells the analysis which kind of test this is */
/* One compact record per answered question, kept inside the test's own history entry (the 8-attempt log is not used for this). c: s=sure, b=50-50, t=1 in 3, g=guess. */
function addAnalysis(entry,sess,mk){
  entry.src=sess.src||'practice';
  if(mk) entry.sch={r:mk.r,w:mk.w};
  const qr=[];
  sess.questions.forEach((q,i)=>{
    const a=sess.answers[i]; if(!a) return;
    const rec={n:i+1, i:q.id, s:q.subject||'General', t:q.topic||'General', a:a, k:q.correctKey, o:(a===q.correctKey||q.correctKey==='*')?1:0, f:q.flagged?1:0};
    if(sess.cfOn===undefined ? anOn('cm') : sess.cfOn) rec.c=(sess.conf&&sess.conf[i])||'s';   // tests without confidence marking carry no c
    const sec=sess.qt&&sess.qt[i]; if(sec>0) rec.d=Math.round(sec);
    if(!rec.o && sess.rsn && sess.rsn[i]) rec.g=sess.rsn[i];   // reason picked right after the wrong answer in Practice
    qr.push(rec);
  });
  entry.qr=qr; sess.hEntry=entry;
}
/* ----- Detailed analysis (stage 2): summary + classify each wrong answer. Saved to the test's own history entry on every tap. ----- */
const ANC=[['c','Conceptual','#E53935','#fff'],['s','Silly mistake','#8E3CFF','#fff'],['r','Revision void','#FFB300','#1a1a1a'],['k','Knowledge gap','#00B0FF','#0b1b2b']];
let _anE=null, _anBack='', _anW=[];
function qById(id){ const s=(session&&session.questions||[]).find(q=>q.id===id); if(s) return s; try{ return bank.find(q=>q.id===id); }catch(e){ return null; } }
function anSave(){ try{ persistHistoryEntry(_anE); }catch(e){ console.warn(e); } }
function anSummaryHtml(){
  const e=_anE, qr=e.qr||[], tot=e.total||qr.length||1, n={c:0,s:0,r:0,k:0,p:0};
  _anW.forEach(r=>{ if(r.g) n[r.g]++; else n.p++; });
  const cs=n.c+n.s, rate=cs/tot*100, allowed=Math.max(0,Math.ceil(0.02*tot)-1), cut=Math.max(0,cs-allowed);
  const done=_anW.length-n.p, AX=25;
  const seg=(k,col)=>n[k]?'<div style="width:'+(n[k]/tot/(AX/100)*100)+'%;background:'+col+';border-right:1.5px solid var(--card,#fff);box-sizing:border-box;"></div>':'';
  const dot=(c,t)=>'<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px;"><span style="width:9px;height:9px;border-radius:50%;background:'+c+';display:inline-block;"></span>'+t+'</span>';
  return '<h3 style="margin:0 0 2px;">Mistake distribution</h3><div class="muted" style="font-size:12px;">'+_anW.length+' wrong \u00b7 '+done+' classified \u00b7 '+n.p+' pending</div>'
   +'<div style="position:relative;margin:22px 0 8px;"><div style="position:absolute;top:-16px;left:'+(2/AX*100)+'%;transform:translateX(-50%);font-size:10px;">2% goal</div>'
   +'<div style="display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--bg2,#eee);">'+seg('c',ANC[0][2])+seg('s',ANC[1][2])+seg('r',ANC[2][2])+seg('k',ANC[3][2])+seg('p','#9aa0a6')+'</div>'
   +'<div style="position:absolute;top:-4px;left:'+(2/AX*100)+'%;height:22px;width:2px;background:var(--text,#000);"></div></div>'
   +'<div style="font-size:12px;line-height:1.9;">'+dot(ANC[0][2],'Conceptual '+n.c)+dot(ANC[1][2],'Silly '+n.s)+dot(ANC[2][2],'Revision void '+n.r)+dot(ANC[3][2],'Knowledge gap '+n.k)+(n.p?dot('#9aa0a6','Pending '+n.p):'')+'</div>'
   +'<div style="border-top:1px solid var(--border);margin-top:10px;padding-top:10px;"><div class="muted" style="font-size:12px;">Conceptual + Silly</div><div style="font-size:22px;font-weight:600;">'+cs+' / '+tot+' = '+rate.toFixed(1)+'%</div>'
   +'<div style="font-size:13px;margin-top:4px;">Target: below 2% of the test, five tests in a row.</div>'
   +'<div style="font-size:12px;margin-top:2px;color:'+(cut?'var(--red)':'var(--green)')+';">'+(cut?'Cut at least '+cut+' mistake'+(cut>1?'s':'')+'.':'Within target.')+(n.p?' '+n.p+' pending, so this is not final.':'')+'</div></div>';
}
function anCardInner(k){
  const r=_anW[k], q=qById(r.i)||{}, conf={s:'Sure',b:'50\u201350',t:'1 in 3',g:'Guess'}[r.c]||'';
  let ans='';
  try{ const o=ordOpts(q), g=key=>{ const x=o.find(z=>z.key===key); return x?optLbl(key)+' '+escH(x.text):escH(String(key||'')); }; ans='You: '+g(r.a)+'<br>Correct: '+g(r.k); }catch(e){}
  const flagged=!!q.flagged;
  return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><span class="muted" style="font-size:11px;">'+escH(r.s)+' \u203a '+escH(r.t)+'</span>'+((anOn('cm') && conf)?'<span class="muted" style="font-size:11px;border:1px solid var(--border);border-radius:6px;padding:1px 7px;">You marked: '+conf+'</span>':'')+'</div>'
   +'<div class="qhead">'+qHtml(q.text||'',(k+1)+'. ')+'</div><div class="muted" style="font-size:12px;margin:6px 0;">'+ans+'</div>'
   +((anOn('cm') && r.c==='s')?'<div style="background:var(--warn-bg);color:var(--warn);border-radius:8px;padding:7px 10px;font-size:12px;margin:6px 0;">Sure but wrong. Revise this from your own source, not from the explanation.</div>':'')
   +'<div style="display:flex;align-items:center;gap:6px;margin-top:6px;"><span class="muted" style="font-size:12px;">Why did you miss it?</span><button type="button" class="secondary" aria-label="Which reason to pick" style="min-height:26px;height:26px;width:26px;padding:0;border-radius:50%;font-size:13px;" onclick="rsnHelp(\'anG-'+k+'\')">?</button></div>'+rsnGuideHtml('anG-'+k)
   +'<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0;">'+ANC.map(c=>'<button type="button" class="secondary" style="min-height:44px;'+(r.g===c[0]?'background:'+c[2]+';color:'+c[3]+';border:2px solid '+c[2]+';':'')+'" onclick="anPick('+k+',\''+c[0]+'\')"><span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:'+c[2]+';margin-right:7px;vertical-align:-1px;"></span>'+c[1]+'</button>').join('')+'</div>'
   +'<div class="row" style="justify-content:space-between;align-items:center;"><span class="muted" style="font-size:12px;">'+(r.g?'Saved.':'Pending. Nothing is saved until you tap.')+'</span><button type="button" class="secondary" style="padding:6px 12px;" onclick="anFlag('+k+')" aria-pressed="'+flagged+'">'+(flagged?'Flagged':'Not flagged')+'</button></div>'
   +explBlock(q);
}
/* ----- stage 3: ranked list, source/explanation ticks, right-but-unsure ----- */
let _anOS={}, _anOQ=false, _anOT={}, _anG=[], _anSN=[];
const anSm=a=>a.reduce((p,q)=>p+q,0);
function anCmp(x,y){ return (anSm(y.c)-anSm(x.c))||(y.c[0]-x.c[0])||(y.c[1]-x.c[1])||(y.c[2]-x.c[2])||(y.c[3]-x.c[3]); }
function anGroup(recs){
  const S={}; recs.forEach(r=>{ const sj=S[r.s]||(S[r.s]={s:r.s,c:[0,0,0,0,0],T:{}}), tp=sj.T[r.t]||(sj.T[r.t]={n:r.t,c:[0,0,0,0,0],recs:[]}), i=r.g?'csrk'.indexOf(r.g):4; sj.c[i]++; tp.c[i]++; tp.recs.push(r); });
  return Object.values(S).map(x=>({s:x.s,c:x.c,t:Object.values(x.T).sort(anCmp)})).sort(anCmp);
}
function anDom(c){ let k=0; for(let i=1;i<4;i++) if(c[i]>c[k]) k=i; return c[k]>0?k:-1; }
function anBar(c){
  const tot=_anE.total||1, AX=25, col=[ANC[0][2],ANC[1][2],ANC[2][2],ANC[3][2],'#9aa0a6'];
  return '<div style="position:relative;margin:8px 0;"><div style="display:flex;height:10px;border-radius:5px;overflow:hidden;background:var(--bg2,#eee);">'+c.map((v,i)=>v?'<div style="width:'+(v/tot/(AX/100)*100)+'%;'+(i===4?'background:transparent;border:1.5px dashed var(--muted);border-radius:4px;box-sizing:border-box;':'background:'+col[i]+';border-right:1.5px solid var(--card,#fff);box-sizing:border-box;')+'"></div>':'').join('')+'</div><div style="position:absolute;top:-3px;left:'+(2/AX*100)+'%;height:16px;width:2px;background:var(--text,#000);"></div></div>';
}
function anCounts(c){
  const col=[ANC[0][2],ANC[1][2],ANC[2][2],ANC[3][2],'#9aa0a6'], nm=['Conceptual','Silly','Revision void','Knowledge gap','No reason yet'];
  return [0,1,2,3].sort((x,y)=>c[y]-c[x]||x-y).concat([4]).filter(i=>c[i]>0).map(i=>'<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px;"><span style="width:9px;height:9px;border-radius:50%;'+(i===4?'border:1.5px dashed var(--muted);box-sizing:border-box;':'background:'+col[i]+';')+'display:inline-block;"></span>'+nm[i]+' '+c[i]+'</span>').join('');
}
function anAction(k,n){ return k===2?'Revise '+escH(n)+' from your original source.':k===0?'Revisit the concept in your source, then practise MCQs.':k===3?'Pick the important facts for your notes.':k===1?'Read questions slowly, then practise MCQs.':'Classify the pending question first.'; }
function anTicks(recs){
  if(!anOn('sf')) return ''; const gi=_anG.push(recs)-1;
  return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0 4px;">'+[['sr','Source revised'],['er','Explanation read']].map(t=>{ const on=recs.every(r=>r[t[0]]); return '<button type="button" class="secondary" style="min-height:38px;font-size:12px;'+(on?'outline:2px solid var(--accent);':'')+'" aria-pressed="'+on+'" onclick="anTick('+gi+',\''+t[0]+'\')">'+(on?'\u2611 ':'\u2610 ')+t[1]+'</button>'; }).join('')+'</div>';
}
function anTick(gi,f){ const g=_anG[gi]; if(!g) return; const v=g.every(r=>r[f])?0:1; g.forEach(r=>{ r[f]=v; }); anSave(); anRefresh(); }
function anRankHtml(){
  _anG=[]; const gs=anGroup(_anW); _anSN=gs.map(g=>g.s);
  return gs.map((sj,si)=>{
    const open=!!_anOS[sj.s], d=anDom(sj.c);
    let h='<div style="border-top:1px solid var(--border);padding:6px 0;"><button type="button" onclick="anTogS('+si+')" aria-expanded="'+open+'" style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;background:transparent;border:none;padding:8px 0;text-align:left;color:inherit;"><span><b style="font-size:15px;">'+escH(sj.s)+'</b><br><span class="muted" style="font-size:12px;">'+anSm(sj.c)+' mistakes</span></span><span style="display:flex;align-items:center;gap:8px;">'+(d>=0?'<span style="font-size:12px;font-weight:600;padding:2px 10px;border-radius:8px;background:'+ANC[d][2]+';color:'+ANC[d][3]+';">'+ANC[d][1]+'</span>':'')+'<span>'+(open?'\u25B4':'\u25BE')+'</span></span></button>';
    if(open) h+=sj.t.map(t=>{ const k=anDom(t.c); return '<div style="border-top:1px solid var(--border);padding:10px 0 2px;"><div style="display:flex;justify-content:space-between;"><b>'+escH(t.n)+'</b><span class="muted" style="font-size:12px;">'+anSm(t.c)+' mistakes</span></div>'+anBar(t.c)+'<div style="font-size:12px;line-height:1.8;">'+anCounts(t.c)+'</div><div style="background:var(--bg2,#eee);border-radius:8px;padding:7px 10px;font-size:13px;margin-top:6px;">Action: '+anAction(k,t.n)+'</div>'+anTicks(t.recs)+'</div>'; }).join('');
    return h+'</div>';
  }).join('');
}
function anUnsHtml(){
  const rs=(_anE.qr||[]).filter(r=>r.o && r.c && r.c!=='s'); if(!rs.length||!anOn('cm')||!anOn('da')) return '';
  const T={}; rs.forEach(r=>{ const k=r.s+'\u203a'+r.t; (T[k]=T[k]||{n:r.t,recs:[]}).recs.push(r); });
  const list=Object.values(T).sort((x,y)=>y.recs.length-x.recs.length), lab={b:'50\u201350',t:'1 in 3',g:'Guess'};
  let h='<div class="card"><button type="button" onclick="anTogQ()" aria-expanded="'+_anOQ+'" style="width:100%;display:flex;justify-content:space-between;align-items:center;background:transparent;border:none;padding:4px 0;text-align:left;color:inherit;"><span><b style="font-size:15px;">Right but unsure \u00b7 '+rs.length+'</b></span><span>'+(_anOQ?'\u25B4':'\u25BE')+'</span></button>';
  if(_anOQ) h+=list.map((t,ti)=>{ const ch=['b','t','g'].map(c=>{ const n=t.recs.filter(r=>r.c===c).length; return n?'<span style="font-size:12px;padding:2px 9px;border:1px solid var(--border);border-radius:8px;margin-right:6px;">'+lab[c]+' \u00d7'+n+'</span>':''; }).join(''), op=!!_anOT[ti];
    return '<div style="border-top:1px solid var(--border);padding:10px 0 2px;margin-top:6px;"><div style="display:flex;justify-content:space-between;"><b>'+escH(t.n)+'</b><button type="button" class="secondary" style="padding:3px 10px;font-size:12px;" onclick="anTogT('+ti+')">'+t.recs.length+' questions '+(op?'\u25B4':'\u25BE')+'</button></div><div style="margin:8px 0;">'+ch+'</div>'+anTicks(t.recs)+(op?t.recs.map((r,i)=>{ const q=qById(r.i)||{}; return '<div style="border-top:1px dashed var(--border);margin-top:8px;padding-top:8px;">'+qHtml(q.text||'',(i+1)+'. ')+explBlock(q)+'</div>'; }).join(''):'')+'</div>'; }).join('');
  return h+'</div>';
}
/* Three tabs: Review (one mistake at a time), Confidence, Fix first. */
let _anTab='r', _anQ=0;
function anHeroHtml(){
  const e=_anE, tot=e.total||1, seg=(v,c)=>v?'<div style="width:'+(v/tot*100)+'%;background:'+c+';"></div>':'';
  return '<div style="background:var(--ink);color:var(--ink-text);border-radius:14px;padding:12px 14px;margin-top:10px;"><div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:4px 8px;"><span><b style="font-size:28px;">'+e.correct+'</b> of '+tot+' correct</span><span style="font-size:13px;">'+e.incorrect+' wrong \u00b7 '+e.unattempted+' unattempted</span></div><div style="display:flex;height:9px;border-radius:5px;overflow:hidden;background:#8a8fb0;margin-top:8px;">'+seg(e.correct,'#2FBF8F')+seg(e.incorrect,'#F0625D')+'</div></div>';
}
function anReviewHtml(){
  const n=_anW.length, uns=anUnsHtml(), un=uns?_anE.qr.filter(r=>r.o && r.c && r.c!=='s').length:0;
  if(!n && !uns) return '<div class="card muted">No wrong answers in this test.</div>';
  if(!n) _anQ='u'; else if(_anQ==='u' && !uns) _anQ=0;
  const dot='min-width:38px;width:38px;height:38px;min-height:38px;padding:0;border-radius:50%;font-weight:700;';
  let h=n?'<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;font-size:13px;margin:2px 2px 8px;"><b>'+_anW.filter(r=>r.g).length+' of '+n+' mistakes sorted</b><span class="muted">Tap a reason, the next opens</span></div>':'<div style="margin-bottom:8px;">No wrong answers in this test.</div>';
  h+='<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">'+_anW.map((r,k)=>{ const c=ANC.find(x=>x[0]===r.g); return '<button type="button" class="secondary" aria-label="Mistake '+(k+1)+(c?', '+c[1]:'')+'" style="'+dot+(c?'background:'+c[2]+';color:'+c[3]+';':'')+(_anQ===k?'outline:3px solid var(--ink);outline-offset:1px;':'')+'" onclick="anGo('+k+')">'+(k+1)+'</button>'; }).join('')
   +(uns?'<button type="button" class="secondary" style="height:38px;min-height:38px;padding:0 12px;border-radius:19px;border:2px dashed var(--muted);'+(_anQ==='u'?'outline:3px solid var(--ink);':'')+'" onclick="anGo(\'u\')">Unsure '+un+'</button>':'')+'</div>';
  if(_anQ==='u') return h+uns;
  const nav=(t,to,off)=>'<button type="button" class="secondary" style="flex:1;min-height:44px;" onclick="anGo('+to+')"'+(off?' disabled':'')+'>'+t+'</button>';
  return h+'<div class="card" id="anC-'+_anQ+'">'+anCardInner(_anQ)+'</div><div style="display:flex;gap:8px;margin-bottom:12px;">'+nav('\u2039 Previous',_anQ-1,_anQ<=0)+nav('Next \u203a',_anQ+1,_anQ>=n-1)+'</div>';
}
/* build index-88: Overview tab = what to do, topic by topic, for this test: sure but wrong, each reason, mistakes not sorted yet, right but unsure. */
let _anOvAll=false;
function anOvMore(){ _anOvAll=!_anOvAll; anRefresh(); }
function anOverviewHtml(){
  const qr=(_anE&&_anE.qr)||[], T={};
  qr.forEach(r=>{
    const k=r.s+'\u203a'+r.t, x=T[k]||(T[k]={s:r.s,t:r.t,sw:0,cn:0,sl:0,rv:0,kg:0,p:0,u:0});
    if(!r.o){ if(r.c==='s') x.sw++; if(r.g==='c') x.cn++; else if(r.g==='s') x.sl++; else if(r.g==='r') x.rv++; else if(r.g==='k') x.kg++; else x.p++; }
    else if(r.c && r.c!=='s') x.u++;
  });
  const sc=x=>x.sw*3+(x.cn+x.sl)*2+x.kg+x.rv+x.p+x.u*0.5;
  const list=Object.values(T).filter(x=>sc(x)>0).sort((a,b)=>sc(b)-sc(a));
  let h='<div class="card"><h3 style="margin:0 0 2px;">Overview</h3>';
  if(!list.length) return h+'<p class="muted" style="margin:6px 0 0;">Nothing to fix from this test.</p></div>';
  h+='<div class="muted" style="font-size:12px;">What to do, topic by topic, most urgent first.</div>';
  const dot=c=>'<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:'+c+';margin-right:7px;flex:none;margin-top:5px;"></span>';
  const row=(c,t)=>'<div style="display:flex;align-items:flex-start;font-size:13px;line-height:1.5;margin-top:3px;">'+dot(c)+'<span>'+t+'</span></div>';
  const show=_anOvAll?list:list.slice(0,8);
  h+=show.map(x=>{
    let l='';
    if(x.sw) l+=row('var(--ink,#111)','<b>'+x.sw+' sure but wrong:</b> revise from your own source, not from the explanation.');
    if(x.kg) l+=row(ANC[3][2],'<b>'+x.kg+' knowledge gap:</b> read it from your source and note the key facts.');
    if(x.rv) l+=row(ANC[2][2],'<b>'+x.rv+' revision void:</b> revise from your original source.');
    if(x.cn) l+=row(ANC[0][2],'<b>'+x.cn+' conceptual:</b> revisit the concept in your source, then practise MCQs.');
    if(x.sl) l+=row(ANC[1][2],'<b>'+x.sl+' silly:</b> read each statement slowly, then practise MCQs.');
    if(x.p) l+=row('#9aa0a6','<b>'+x.p+' not sorted yet:</b> pick a reason in Review.');
    if(x.u) l+=row('#9aa0a6','<b>'+x.u+' right but unsure:</b> revise this topic and read the explanations.');
    return '<div style="border-top:1px solid var(--border);margin-top:10px;padding-top:8px;"><b>'+escH(x.t)+'</b> <span class="muted" style="font-size:12px;">'+escH(x.s)+'</span>'+l+'</div>';
  }).join('');
  if(list.length>8) h+='<button type="button" class="secondary" style="width:100%;margin-top:10px;" onclick="anOvMore()">'+(_anOvAll?'Show fewer':'Show all '+list.length+' topics')+'</button>';
  return h+'</div>';
}
function anBodyHtml(){ return anTabsHtml(); }
function anTabsHtml(){
  _anG=[];
  const conf=anConfCard(), tabs=[['o','Overview'],['r','Review'],['c','Confidence'],['f','Fix first']].filter(t=>t[0]!=='c'||conf);
  const bar='<div class="seg" style="margin:10px 0;">'+tabs.map(t=>'<button type="button" class="'+(_anTab===t[0]?'on':'')+'" aria-pressed="'+(_anTab===t[0])+'" onclick="anSetTab(\''+t[0]+'\')">'+t[1]+'</button>').join('')+'</div>';
  if(_anTab==='o') return bar+anOverviewHtml();
  if(_anTab==='c') return bar+conf;
  if(_anTab==='f') return bar+'<div class="card">'+anSummaryHtml()+'</div>'+(_anW.length?'<div class="card"><h3 style="margin:0 0 4px;">Fix the biggest first</h3><div id="anRank">'+anRankHtml()+'</div></div>':'')+anAiHtml();   // the only place the AI analysis card is shown
  return bar+anReviewHtml();
}
function anSetTab(t){ _anTab=t; anRefresh(); }
function anGo(k){ _anQ=k; anRefresh(); }
function anRefresh(){ const b=document.getElementById('anBody'); if(b) b.innerHTML=anBodyHtml(); }
function anTogS(i){ const n=_anSN[i]; _anOS[n]=!_anOS[n]; anRefresh(); }
function anTogQ(){ _anOQ=!_anOQ; anRefresh(); }
function anTogT(i){ _anOT[i]=!_anOT[i]; anRefresh(); }
function openAnalysis(e0){
  const el=document.getElementById('testResults'), e=(e0&&e0.qr)?e0:(session&&session.hEntry); if(!e||!e.qr) return;
  anViewSet(e);   // remembered, so a reload brings this screen back (anRestoreView)
  _anE=e; _anBack=(e0&&e0.qr)?'':el.innerHTML; _anW=e.qr.filter(r=>!r.o); _anOS={}; _anOQ=false; _anOT={};
  const first=anGroup(_anW)[0]; if(first) _anOS[first.s]=true;
  _anTab=(_anW.length && _anW.every(r=>r.g)) ? 'o' : 'r'; _anOQ=true; _anOvAll=false; const u=_anW.findIndex(r=>!r.g); _anQ=u<0?0:u;
  el.innerHTML='<div class="card"><div class="row" style="justify-content:space-between;align-items:center;"><h3 style="margin:0;">Detailed analysis</h3><button class="secondary" onclick="closeAnalysis()">Back to results</button></div>'+anHeroHtml()+'</div><div id="anBody">'+anBodyHtml()+'</div>';
  window.scrollTo(0,0);
}
/* ----- stage 4: confidence report + Progress history (last test per topic, past tests on demand) ----- */
const CL=[['s','Sure'],['b','50\u201350'],['t','1 in 3'],['g','Guess']]; let _anCS={};
function anRow(lab,n,c,sc,quiet){
  const acc=n?c/n*100:0, g=c*sc.r, l=(n-c)*sc.w, net=g-l, be=(sc.r+sc.w)?sc.w/(sc.r+sc.w)*100:0, pos=net>=0, f=fmtM;   /* marks: at most 2 digits after the decimal, like 1.33 or 0.44 */
  return '<div style="border-top:1px solid var(--border);padding:9px 0;"><div style="display:flex;justify-content:space-between;"><b>'+lab+'</b><span class="muted" style="font-size:12px;">'+c+' of '+n+' correct \u00b7 '+acc.toFixed(1)+'%'+((n<10&&!quiet)?' \u00b7 small sample':'')+'</span></div>'
   +'<div style="position:relative;margin:8px 0;height:10px;"><div style="height:10px;border-radius:5px;background:var(--bg2,#eee);overflow:hidden;"><div style="'+((n&&!pos)?'margin-left:'+acc+'%;width:'+(100-acc)+'%;background:var(--red)':'width:'+(net>0?acc:0)+'%;background:#00C853')+';height:10px;"></div></div><div style="position:absolute;top:-3px;left:'+be+'%;height:16px;width:2px;background:var(--text,#000);"></div></div>'
   +'<div style="font-size:12px;">+'+f(g)+' \u2212'+f(l)+' = <b style="color:'+(pos?'var(--green)':'var(--red)')+';">'+(pos?'+':'\u2212')+f(Math.abs(net))+' marks</b></div></div>';
}
function anConfCard(){
  if(!anOn('cm')||!anOn('cr')||!_anE||!_anE.qr) return '';
  const qrAll=_anE.qr, qrC=qrAll.filter(r=>r.c); if(!qrC.length) return '';   // only answers that were marked for confidence
  const sc=_anE.sch||{r:1,w:0}, tally=(rs)=>CL.map(c=>{ const x=rs.filter(r=>r.c===c[0]); return [c[1],x.length,x.filter(r=>r.o).length]; });
  const subs={}; qrC.forEach(r=>{ (subs[r.s]=subs[r.s]||[]).push(r); });
  const all=tally(qrC), quiet=all.every(t=>t[1]<10), G=qrC.filter(r=>r.o).length*sc.r-qrC.filter(r=>!r.o).length*sc.w;
  const col='display:grid;grid-template-columns:1.7fr 1fr 1fr 1fr 1fr;gap:4px;align-items:center;text-align:center;';
  let h='<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><h3 style="margin:0;">How sure vs how right</h3><span style="font-size:13px;">All marked: <b style="color:'+(G>0?'var(--green)':G<0?'var(--red)':'inherit')+';">'+(G>=0?'+':'\u2212')+fmtM(Math.abs(G))+'</b> marks</span></div>'
   +all.map(t=>anRow(t[0],t[1],t[2],sc,quiet)).join('')+'<div class="muted" style="font-size:11.5px;">'+(quiet?'Small sample: every row has under 10 answers. ':'')+'The black line is break-even.</div></div>';
  h+='<div class="card"><h3 style="margin:0 0 6px;font-size:14px;">By subject, this test only</h3><div style="'+col+'font-size:11.5px;font-weight:600;"><span></span>'+CL.map(c=>'<span>'+c[1]+'</span>').join('')+'</div>';
  Object.keys(subs).forEach(n=>{ const t=tally(subs[n]), open=!!_anCS[n];
    h+='<div style="border-top:1px solid var(--border);"><button type="button" onclick="anTogC(this.dataset.n)" data-n="'+escH(n)+'" aria-expanded="'+open+'" style="'+col+'width:100%;background:transparent;border:none;padding:10px 0;color:inherit;font-size:13px;"><b style="text-align:left;">'+escH(n)+' '+(open?'\u25B4':'\u25BE')+'</b>'+t.map(x=>'<span>'+(x[1]?Math.round(x[2]/x[1]*100)+'%':'\u2013')+'</span>').join('')+'</button>'+(open?t.map(x=>anRow(x[0],x[1],x[2],sc)).join(''):'')+'</div>'; });
  return h+'<div class="muted" style="font-size:11.5px;">Tap a subject for its marks. \u2013 means none marked.</div></div>';
}
function anTogC(n){ _anCS[n]=!_anCS[n]; anRefresh(); }
/* Progress history: latest test per topic; earlier tests only when you ask. Built from history entries that carry qr. */
let _anSrc='all', _anHS={}, _anHP={}, _anHQ={};
const AN_SRC=[['series','Test series'],['pyq','PYQ'],['all','Combined']], AN_SL={practice:'Combined',pyq:'PYQ',series:'Test series'};
function anDL(e){ const d=new Date(e.date); return (isNaN(d)?String(e.date||''):d.toLocaleDateString(undefined,{day:'numeric',month:'short'}))+' \u00b7 '+(AN_SL[e.src]||'Combined'); }
function anBarT(c,tot){ const col=[ANC[0][2],ANC[1][2],ANC[2][2],ANC[3][2],'#9aa0a6'], AX=25; return '<div style="position:relative;margin:7px 0;"><div style="display:flex;height:9px;border-radius:5px;overflow:hidden;background:var(--bg2,#eee);">'+c.map((v,i)=>v?'<div style="width:'+(v/(tot||1)/(AX/100)*100)+'%;'+(i===4?'background:transparent;border:1.5px dashed var(--muted);border-radius:4px;box-sizing:border-box;':'background:'+col[i]+';border-right:1.5px solid var(--card,#fff);box-sizing:border-box;')+'"></div>':'').join('')+'</div><div style="position:absolute;top:-3px;left:'+(2/AX*100)+'%;height:15px;width:2px;background:var(--text,#000);"></div></div>'; }
/* build index-88: coloured bar for the Progress > Test analysis rows. Its length = this row's mistakes compared with the biggest row in the same list; the colours inside = how the mistakes split by reason. */
function anSplit(c,mx){
  const col=[ANC[0][2],ANC[1][2],ANC[2][2],ANC[3][2],'#9aa0a6'], t=anSm(c); if(!t) return '';
  const w=Math.max(8,Math.round(t/(mx||t)*100));
  return '<div role="img" aria-label="'+t+' mistakes" style="height:9px;border-radius:5px;background:var(--bg2,#eee);overflow:hidden;margin:2px 0 10px;"><div style="display:flex;height:9px;width:'+w+'%;border-radius:5px;overflow:hidden;">'+c.map((v,i)=>v?'<div style="flex:'+v+' 1 0;background:'+col[i]+';"></div>':'').join('')+'</div></div>';
}
function renderAnHist(){
  const host=document.getElementById('anHistCard'); if(!host) return;
  if(!anOn('da')){ host.style.display='none'; return; }
  const es=(history||[]).filter(e=>e.qr&&(_anSrc==='all'||e.src===_anSrc)).sort((a,b)=>new Date(b.date)-new Date(a.date));
  const S={}; es.forEach(e=>{ const per={}; e.qr.filter(r=>!r.o).forEach(r=>{ const k=r.s+'\u0001'+r.t, x=per[k]||(per[k]={s:r.s,t:r.t,c:[0,0,0,0,0],recs:[]}); x.c[r.g?'csrk'.indexOf(r.g):4]++; x.recs.push(r); });
    Object.values(per).forEach(x=>{ const sj=S[x.s]||(S[x.s]={s:x.s,T:{}}); (sj.T[x.t]=sj.T[x.t]||{n:x.t,tests:[]}).tests.push({e:e,c:x.c,recs:x.recs}); }); });
  const subs=Object.values(S).map(sj=>{ const T=Object.values(sj.T), c=[0,0,0,0,0]; T.forEach(t=>t.tests[0].c.forEach((v,i)=>{ c[i]+=v; })); T.sort((a,b)=>anCmp({c:b.tests[0].c},{c:a.tests[0].c})); return {s:sj.s,T:T,c:c,last:T.map(t=>t.tests[0].e).sort((a,b)=>new Date(b.date)-new Date(a.date))[0]}; }).sort(anCmp);
  let h='<h3 style="margin:0 0 4px;">Test analysis</h3>';
  if(!subs.length) h+='<p class="muted">No analysed tests yet.</p>';
  const kinds=c=>c.map((v,i)=>v?'<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px;"><i style="width:9px;height:9px;border-radius:50%;background:'+(i<4?ANC[i][2]:'#9aa0a6')+';"></i>'+(i<4?ANC[i][1]:'Not tagged')+' '+v+'</span>':'').join('');
  subs.forEach((sj,si)=>{ const open=!!_anHS[sj.s];
    h+='<div style="border:1px solid var(--border);border-radius:14px;padding:2px 12px;margin-top:10px;"><button type="button" onclick="anHTogS('+si+')" style="width:100%;display:flex;justify-content:space-between;align-items:center;gap:8px;background:transparent;border:none;padding:10px 0;min-height:0;text-align:left;color:inherit;"><span><b style="font-size:15px;">'+escH(sj.s)+'</b><br><span class="muted" style="font-size:12px;">'+sj.T.length+' topic'+(sj.T.length>1?'s':'')+' \u00b7 '+anDL(sj.last)+'</span></span><span style="display:flex;align-items:center;gap:8px;flex:none;"><span class="muted" style="font-size:12px;">'+anSm(sj.c)+' wrong</span><span aria-hidden="true" style="display:inline-block;transition:transform .2s;'+(open?'transform:rotate(180deg);':'')+'">'+CHV+'</span></span></button>';
    h+=anSplit(sj.c, Math.max.apply(null,subs.map(x=>anSm(x.c))));
    if(open){ const _tm=Math.max.apply(null,sj.T.map(t=>anSm(t.tests[0].c))); h+=sj.T.filter(t=>anSm(t.tests[0].c)).map(t=>'<div style="border-top:1px solid var(--border);padding:8px 0;"><b>'+escH(t.n)+'</b>'+anSplit(t.tests[0].c,_tm).replace('margin:2px 0 10px','margin:6px 0 4px')+'<div style="font-size:12px;line-height:1.8;">'+kinds(t.tests[0].c)+'</div></div>').join(''); }
    h+='</div>'; });
  host.style.display=''; host.innerHTML=h; window._anHSubs=subs;
}
function anRecs(recs){ const nm={c:'Conceptual',s:'Silly',r:'Revision void',k:'Knowledge gap'}, cf={s:'Sure',b:'50\u201350',t:'1 in 3',g:'Guess'};
  return recs.map(r=>{ const q=qById(r.i)||{}; return '<div style="border-top:1px dashed var(--border);margin-top:6px;padding-top:6px;font-size:12px;">'+qHtml(q.text||'(question no longer in bank)','')+'<div class="muted">You: '+escH(String(r.a||''))+' \u00b7 Correct: '+escH(String(r.k||''))+' \u00b7 '+(cf[r.c]?cf[r.c]+' \u00b7 ':'')+(nm[r.g]||'Pending')+(r.sr?' \u00b7 source revised':'')+(r.er?' \u00b7 explanation read':'')+'</div></div>'; }).join(''); }
function anSetSrc(k){ _anSrc=k; renderAnHist(); }
function anHTogS(i){ const n=window._anHSubs[i].s; _anHS[n]=!_anHS[n]; renderAnHist(); }
function anHTogP(k){ _anHP[k]=!_anHP[k]; renderAnHist(); }
function anHTogQ(k){ _anHQ[k]=!_anHQ[k]; renderAnHist(); }
function closeAnalysis(){ const el=document.getElementById('testResults'); anViewClear(); if(_anBack) el.innerHTML=_anBack; else if(!session) backToIdle(); window.scrollTo(0,0); }
/* ---- Stay where you were: the page, the open sub-page and the scroll position are kept in localStorage 'gc_nav' and put back after a
   reload (navRestore, as soon as the saved data is in memory). Sheets and pop-ups are never restored. A running test has its own
   Resume question and the Detailed analysis has gc_view (anRestoreView); the results page of a finished test cannot be rebuilt.
   Safety: if the restore runs more than 3 times within 20 s, the saved place is dropped and the app opens on Home, so a page that
   misbehaves can always be left by reloading. ---- */
var NAV_KEY='gc_nav', NAV_TABS=['home','bank','test','history','planner','profile'], _navReady=false, _navDone=false, _navTouched=false, _navUserScroll=false, _navRestoredTab=null, _navFrame=false, _navT=0;
function navTabNow(){ const a=document.querySelector('section.screen.active'); return a?a.id.replace('screen-',''):'home'; }
function navSnap(){
  const $=id=>document.getElementById(id), shown=id=>{ const e=$(id); return !!e && e.style.display!=='none'; };
  const o={v:1, tab:navTabNow(), y:Math.round(window.scrollY||0)};
  try{ if(o.tab==='profile') ['appearance','revision','pyq','ncert'].forEach(k=>{ if(shown('pfSub-'+k)) o.pf=k; }); }catch(e){}
  try{ o.bk={sg:bkSegV, am:addMode, sub:expandedBankSubject, top:bankOpenTopic, fl:shown('flagListBox'), is:shown('issueListBox'), ar:shown('archListBox')}; }catch(e){}
  try{ o.pl={vw:plVw, ym:plYM, ts:plTSel}; }catch(e){}
  try{ o.hs={rg:dayRange, at:shown('allTestsList'), fk:expandedFlagKey, lk:expandedLogKey}; }catch(e){}
  try{ o.te={fp:!!filterPickerOpen}; }catch(e){}
  try{ const t=$('gtTile'); o.hm={gt:!!(t&&t.classList.contains('open'))}; }catch(e){}
  try{ o.ov={map:!!$('mapOv'), op:(_opCur&&_opCur.s)||null}; }catch(e){}
  return o;
}
function navSave(){ if(!_navReady) return; try{ localStorage.setItem(NAV_KEY, JSON.stringify(navSnap())); }catch(e){} }
function navSaveSoon(ms){ if(!_navReady) return; clearTimeout(_navT); _navT=setTimeout(navSave, ms||300); }
document.addEventListener('click',()=>{ _navTouched=true; navSaveSoon(350); },true);
document.addEventListener('keydown',()=>{ _navTouched=true; },true);
['touchstart','wheel'].forEach(ev=>document.addEventListener(ev,()=>{ _navUserScroll=true; },{capture:true,passive:true}));
window.addEventListener('scroll',()=>navSaveSoon(500),{passive:true});
document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='hidden') navSave(); });
window.addEventListener('pagehide',navSave);
/* The right page is shown straight away (its frame, before its content), so Home does not flash first. */
function navEarly(){
  try{
    const n=JSON.parse(localStorage.getItem(NAV_KEY)||'null'); if(!n || n.v!==1 || NAV_TABS.indexOf(n.tab)<1) return;
    NAV_TABS.forEach(k=>{ const sc=document.getElementById('screen-'+k); if(sc) sc.classList.toggle('active',k===n.tab); const tb=document.getElementById('tabbtn-'+k); if(tb) tb.classList.toggle('active', k===n.tab || (k==='home' && (n.tab==='profile'||n.tab==='bank'))); });
    document.body.dataset.tab=n.tab; _navFrame=true;
  }catch(e){}
}
function navScroll(y){ y=+y||0; if(y<=0) return; _navUserScroll=false; [0,250,700,1500].forEach(ms=>setTimeout(()=>{ if(_navUserScroll) return; if((window.scrollY||0)<y-5){ try{ window.scrollTo(0,y); }catch(e){} } },ms)); }
function navRestore(){
  if(_navDone) return; _navDone=true;
  try{
    let n=null; try{ n=JSON.parse(localStorage.getItem(NAV_KEY)||'null'); }catch(e){}
    if(!n || n.v!==1 || NAV_TABS.indexOf(n.tab)<0 || _navTouched) return;
    const ov=n.ov||{}, bk=n.bk||{}, pl=n.pl||{}, hs=n.hs||{}, te=n.te||{}, $=id=>document.getElementById(id);
    if(n.tab==='home' && !ov.map && !ov.op && !(n.hm&&n.hm.gt) && !(n.y>0)) return;   // nothing to put back
    const now=Date.now(); let g=null; try{ g=JSON.parse(localStorage.getItem('gc_nav_try')||'null'); }catch(e){}
    g=(g && now-g.t<20000) ? {n:g.n+1,t:g.t} : {n:1,t:now}; try{ localStorage.setItem('gc_nav_try', JSON.stringify(g)); }catch(e){}
    if(g.n>3){ try{ localStorage.removeItem(NAV_KEY); }catch(e){} if(_navFrame) switchTab('home'); return; }
    if(typeof bk.sub==='string') expandedBankSubject=bk.sub;
    if(typeof bk.top==='string') bankOpenTopic=bk.top;
    if(typeof hs.fk==='string') expandedFlagKey=hs.fk;
    if(typeof hs.lk==='string') expandedLogKey=hs.lk;
    if(hs.rg===7||hs.rg===14||hs.rg===30) dayRange=hs.rg;
    if(typeof pl.vw==='string' && pl.vw.length<=3) plVw=pl.vw;
    if(Array.isArray(pl.ym) && pl.ym.length===2 && isFinite(pl.ym[0]) && isFinite(pl.ym[1])) plYM=[+pl.ym[0],+pl.ym[1]];
    if(typeof pl.ts==='string') plTSel=pl.ts;
    if(te.fp) filterPickerOpen=true;
    if(n.tab!=='home') switchTab(n.tab);
    if(n.tab==='bank'){
      bkSet(bk.sg==='lib'?'lib':'add');
      if(['pdf','paste','ai','series'].indexOf(bk.am)>=0) setAddMode(bk.am);
      const closed=id=>{ const e=$(id); return !!e && e.style.display==='none'; };
      if(bk.fl && closed('flagListBox')) toggleFlagList();
      if(bk.is && closed('issueListBox')) toggleIssueList();
      if(bk.ar && closed('archListBox')) toggleArchList();
    }
    if(n.tab==='profile' && ['appearance','revision','pyq','ncert'].indexOf(n.pf)>=0) pfOpen(n.pf);
    if(n.tab==='history' && hs.at){ const l=$('allTestsList'); if(l && l.style.display==='none') atToggleAll(); }
    if(n.tab==='home' && n.hm && n.hm.gt){ const t=$('gtTile'); if(t && !t.classList.contains('open')) gtToggle(); }
    _navRestoredTab=n.tab; navScroll(n.y);
    if(ov.map) mapOpen();
    if(ov.op && typeof opOpen==='function') Promise.resolve(opOpen(ov.op)).catch(()=>{});
  }catch(e){ try{ console.warn('navRestore',e); }catch(x){} }
  finally{ _navReady=true; navSaveSoon(1200); }
}
function navRefresh(){   // the data that arrived later (online reads) is drawn into the page that was put back
  try{ const t=_navRestoredTab; if(!t || navTabNow()!==t) return; if(t==='planner') plRender(); else if(t==='history'){ renderProgress(); renderHistory(); } else if(t==='profile') renderProfile(); }catch(e){}
}
setTimeout(()=>{ try{ navRestore(); }catch(e){} },12000);   // if start-up is very slow, the page is still put back
/* ---- Detailed analysis survives a reload: while it is open the app keeps 'gc_view' = {k:'an', d:test date, on:Test tab is showing}.
   anRestoreView() (start-up) opens the same test's analysis again from its history entry. Anything that leaves the analysis
   (Back, New test, starting any test) clears it. ---- */
function anViewSet(e){ try{ localStorage.setItem('gc_view', JSON.stringify({k:'an', d:e.date, on:true})); }catch(x){} }
function anViewClear(){ try{ localStorage.removeItem('gc_view'); }catch(x){} }
function anViewTab(name){ try{ const raw=localStorage.getItem('gc_view'); if(!raw) return; const v=JSON.parse(raw); if(v && v.k==='an' && v.on!==(name==='test')){ v.on=(name==='test'); localStorage.setItem('gc_view', JSON.stringify(v)); } }catch(x){} }
let _anRestored=false;
async function anRestoreView(){
  if(_anRestored) return; 
  let v=null; try{ v=JSON.parse(localStorage.getItem('gc_view')||'null'); }catch(x){}
  if(!v || v.k!=='an' || !v.on || session) return;
  if(!bank.length || !Array.isArray(history) || !history.length) return;   // not loaded yet: asked again when it is
  _anRestored=true;
  const e=history.find(h=>h && h.date===v.d && h.qr);
  if(!e){ anViewClear(); return; }
  try{   // the wrong questions' text and explanations are needed on the screen
    const byId=new Map(); for(let i=0;i<bank.length;i++) byId.set(bank[i].id,bank[i]);
    const qs=[]; e.qr.forEach(r=>{ if(!r.o){ const q=byId.get(r.i); if(q) qs.push(q); } });
    if(qs.length) await qHydrate(qs, true);
  }catch(x){}
  if(session) return;   // a test was started while the text loaded
  switchTab('test');
  openAnalysis(e);
  const t=document.getElementById('testIdle'), r=document.getElementById('testResults');
  if(t) t.style.display='none'; if(r) r.style.display='block';
  document.querySelectorAll('#testResults button[onclick="closeAnalysis()"]').forEach(b=>{ b.textContent='Close'; });   // there is no results page to go back to after a reload
  window.scrollTo(0,0);
}
function anPick(k,c){ const r=_anW[k]; if(!r) return; const fresh=!r.g; r.g=c; anSave(); anRefresh();
  if(!fresh) return;   // changing an already saved reason stays on the same question
  const after=_anW.findIndex((x,i)=>i>k && !x.g), next=after>=0?after:_anW.findIndex(x=>!x.g);
  if(next>=0) setTimeout(()=>{ if(_anQ===k && _anTab==='r') anGo(next); },450); }
function anFlag(k){ const r=_anW[k], q=qById(r.i); if(!q) return; q.flagged=!q.flagged; try{ srOnFlag(q,q.flagged); persistQuestion(q); }catch(e){ console.warn(e); } r.f=q.flagged?1:0; anSave(); const d=document.getElementById('anC-'+k); if(d) d.innerHTML=anCardInner(k); }
function finishTest(){
  if(!session) return;
  qBank();
  clearInterval(timerInt);
  session.done = true;
  clearSession();
  const total = session.questions.length;
  const answeredCount = Object.keys(session.answers).length;
  const timeSec = Math.floor(((session.pausedAt||Date.now())-session.startTime)/1000);
  const avgTimeQ = answeredCount ? (timeSec/answeredCount) : 0;
  try{ plAfterTest(session); }catch(e){ console.warn(e); }
  const R = applyAttempts(session, avgTimeQ), mk = session.marking, topicBreakdown = R.topicBreakdown, marksBy = R.marksBy;
  let {correct, incorrect, wrongIds, reviewItems, dayNew, dayRev, maskTally} = R;
  try{ recordDay(dayNew, dayRev); }catch(e){}
  const unattempted = total - correct - incorrect;
  const accuracy = answeredCount ? Math.round((correct/answeredCount)*100) : 0;
  session.tkN = (session.ql>0) ? Object.keys(session.tsk||{}).filter(i=>!session.answers[i]).length : 0;   // questions the timer moved past that stayed unanswered
  const entry = {date:new Date().toISOString(), mode:session.mode, tm:session.testMode||'practice', total, correct, incorrect, unattempted, accuracy, timeSec, topicBreakdown};
  if(mk){ Object.values(marksBy).forEach(b=>{ b.m=Math.round(b.m*100)/100; b.x=Math.round(b.x*100)/100; }); entry.marks=Math.round((correct*mk.r-incorrect*mk.w)*100)/100; entry.maxMarks=Math.round(total*mk.r*100)/100; entry.marksBy=marksBy; }
  if(R.subSec && Object.keys(R.subSec).length){ Object.keys(R.subSec).forEach(k=>{ R.subSec[k]=Math.round(R.subSec[k]); }); entry.subSec=R.subSec; }
  /* per round: n answered, c right, w wrong, m marks, t = seconds really spent (null = never started), p = planned seconds */
  if(session.rd){ const rn=session.rd.m.length, rows=Array.from({length:rn},()=>({n:0,c:0,w:0})); Object.keys(session.answers).forEach(i=>{ const q=session.questions[i]; if(!q) return; const row=rows[Math.min(rn-1,session.rdOf[i]||0)]; row.n++; if(String(session.answers[i]).toUpperCase()===String(q.correctKey).toUpperCase()) row.c++; else row.w++; }); rows.forEach((r,i)=>{ r.m=mk?Math.round((r.c*mk.r-r.w*mk.w)*100)/100:null; r.p=session.rd.m[i]; const a=(session.ra||[0])[i], b=(session.ra||[0])[i+1]; r.t = (a===undefined) ? null : Math.max(0,(b!==undefined ? b : timeSec)-a); }); session.rdRes=rows; entry.rd=rows; }
  try{ entry.qi=session.questions.map(q=>q.id); const _tp=new Set(); session.questions.forEach(q=>{ if(Array.isArray(q.tt)) q.tt.forEach(x=>_tp.add(x)); }); if(_tp.size) entry.tp=[..._tp].slice(0,40); }catch(e){}   // which questions the test had (to attempt it again) and the topics it covered (to search for it)
  if(wrongIds.length) entry.wi=wrongIds.slice();   // which questions were wrong, so History can offer Practice mistakes
  if(session.ql>0){ entry.ql=session.ql; entry.tk=session.tkN; }   // time per question used, and how many questions the timer skipped
  try{ if(anOn('cm')||anOn('da')) addAnalysis(entry,session,mk); }catch(e){ console.warn(e); }
  history.push(entry);
  persistHistoryEntry(entry);
  document.getElementById('testRunning').style.display='none';
  document.getElementById('footerBar').style.display='none';
  renderResults(total,correct,incorrect,unattempted,accuracy,timeSec,wrongIds,reviewItems,answeredCount, mk?{marks:entry.marks,max:entry.maxMarks,r:mk.r,w:mk.w}:null);
  try{ archLegacyMarks(); }catch(e){}
  session.maskStats={rec:maskTally.rec,show:maskTally.show}; try{ renderMaskCard(); }catch(e){}
  renderBank();
  performBackup('test');
}
function renderResults(total,correct,incorrect,unattempted,accuracy,timeSec,wrongIds,reviewItems,answeredCount,mkInfo){
  const mm = String(Math.floor(timeSec/60)).padStart(2,'0');
  const ss = String(timeSec%60).padStart(2,'0');
  const avgQ = answeredCount ? Math.round(timeSec/answeredCount) : 0;
  const el = document.getElementById('testResults');
  el.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:center;"><h3 style="margin:0;">Test complete</h3></div>
    <div class="stats res-stats">
      ${mkInfo ? `<div class="stat hero"><div class="num">${fmtM(mkInfo.marks)} <small>/ ${fmtM(mkInfo.max)}</small></div><div class="lbl">Marks (+${fmtM(mkInfo.r)} right, &minus;${fmtM(mkInfo.w)} wrong)</div></div>` : ''}
      <div class="stat g3"><div class="num" style="color:var(--green)">${correct}</div><div class="lbl">Correct</div></div>
      <div class="stat g3"><div class="num" style="color:var(--red)">${incorrect}</div><div class="lbl">Incorrect</div></div>
      <div class="stat g3"><div class="num">${unattempted}</div><div class="lbl">Unattempted</div></div>
      <div class="stat flat"><div class="num">${mm}:${ss}</div><div class="lbl">Time taken</div></div>
      <div class="stat flat"><div class="num">${avgQ}s</div><div class="lbl">Per question</div></div>
      <div class="stat flat"><div class="num">${total}</div><div class="lbl">Total</div></div>
      ${(session && session.ql>0) ? `<div class="stat flat wide"><div class="num" style="color:${session.tkN?'var(--red)':'var(--green)'}">${session.tkN}</div><div class="lbl">Skipped by timer (${session.ql}s per question)</div></div>` : ''}
    </div>
    ${plResultHtml()}${rdResultHtml()}${paceResultHtml()}
    <div class="actions">
      ${wrongIds.length ? `<button class="primary" onclick='startRetest(${JSON.stringify(wrongIds)})'>Retest incorrect (${wrongIds.length})</button>` : '<button class="primary" onclick="backToIdle()">New test</button>'}
      ${(()=>{ const an=(typeof anOn==='function' && anOn('da') && session && session.hEntry && session.hEntry.qr) ? '<button class="secondary" onclick="openAnalysis()">Detailed analysis</button>' : '', nt=wrongIds.length ? '<button class="secondary" onclick="backToIdle()">New test</button>' : ''; return (an||nt) ? '<div class="pair">'+an+nt+'</div>' : ''; })()}
      <div class="qrow"><button class="quiet" onclick="openNotesAfterTest()"><svg class="nsvg" aria-hidden="true"><use href="#ico-notes"/></svg> Add a note</button></div>
    </div></div>
    ${buildReviewHtml(reviewItems)}`;
  el.style.display='block';
}
function backToIdle(){ anViewClear(); const prev=session; session = null; clearSession(); renderTestIdle(); try{ if(prev && dbNS && prev.questions) qLeanify(prev.questions); }catch(e){} }

/* ---------- History: Subjects -> Topics, colour-coded, with per-scope flagged review + test log ---------- */
function aggregateStats(){
  const top = {};
  history.forEach(h=>{
    if(!h.topicBreakdown) return;
    Object.entries(h.topicBreakdown).forEach(([key,v])=>{
      const [s,t] = key.split('|||');
      if(!top[key]) top[key] = {subject:s, topic:t, questions:0, correct:0, timeSec:0, sessions:0, last:h.date, log:[], marks:0, maxMarks:0};
      top[key].questions += v.questions; top[key].correct += v.correct; top[key].timeSec += v.timeSec; top[key].sessions += 1;
      const mb = h.marksBy && h.marksBy[key];
      if(mb){ top[key].marks += mb.m; top[key].maxMarks += mb.x; }
      top[key].log.push({date:h.date, questions:v.questions, correct:v.correct, timeSec:v.timeSec, m:mb?mb.m:null, x:mb?mb.x:null});
      if(h.date > top[key].last) top[key].last = h.date;
    });
  });
  const subj = {};
  Object.values(top).forEach(t=>{
    if(!subj[t.subject]) subj[t.subject] = {questions:0, correct:0, sessions:0, marks:0, maxMarks:0};
    subj[t.subject].questions += t.questions; subj[t.subject].correct += t.correct; subj[t.subject].sessions += t.sessions; subj[t.subject].marks += t.marks; subj[t.subject].maxMarks += t.maxMarks;
  });
  return {subj, top};
}
function toggleHistFlag(key){ expandedFlagKey = (expandedFlagKey===key)?null:key; renderHistory(); }
function toggleLog(key){ expandedLogKey = (expandedLogKey===key)?null:key; renderHistory(); }
function inlineFlagListHtml(filterFn){
  const items = bank.filter(q=>q.flagged && filterFn(q));
  if(!items.length) return '<p class="empty">Nothing flagged here yet.</p>';
  if(leanGuard(items, renderHistory)) return '<p class="muted" style="margin:6px 2px;">Loading flagged questions\u2026</p>';   // explanations load with the questions, then they stay open
  return '<div style="margin:2px 0 10px;">' + items.map(q=>flaggedCardHtml(q,true)).join('') + '</div>';
}
function logListHtml(log){
  if(!log.length) return '<p class="empty">No attempts yet.</p>';
  const sorted = log.slice().sort((a,b)=> b.date.localeCompare(a.date));
  return '<div style="margin:2px 0 10px;">' + sorted.map(e=>{
    const acc = e.questions ? Math.round(e.correct/e.questions*100) : 0;
    const incorrect = e.questions - e.correct;
    const d = new Date(e.date);
    const dateStr = d.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'});
    const mm = String(Math.floor(e.timeSec/60)).padStart(2,'0');
    const ss = String(Math.floor(e.timeSec%60)).padStart(2,'0');
    const avgQ = e.questions ? Math.round(e.timeSec/e.questions) : 0;
    return `<div class="hrow"><span class="muted">${dateStr}<br><b style="color:var(--green);">${e.correct}</b> | <b style="color:var(--red);">${incorrect}</b> of ${e.questions} · ${mm}:${ss} · ~${avgQ}s/q</span><span class="metrics"><b style="color:${accColor(acc)}">${acc}%</b>${e.x>0?'<br>'+marksHtml(e.m,e.x):''}</span></div>`;
  }).join('') + '</div>';
}
/* Every finished test, newest first: nothing is cut off, however long the history grows */
function atToggleAll(){ const l=$h('allTestsList'), b=$h('allTestsBtn'); if(!l) return; const o=l.style.display==='none'; l.style.display=o?'':'none'; if(b) b.setAttribute('aria-expanded',o); const ch=$h('allTestsChev'); if(ch) ch.style.transform=o?'rotate(180deg)':''; if(o) renderAllTests(); }
/* Questions that were wrong in one finished test: stored in the entry (wi); older tests with a detailed analysis still have them in qr; older tests without either have none */
function histWrongIds(h){
  if(Array.isArray(h.wi)) return h.wi;
  if(Array.isArray(h.qr)) return h.qr.filter(r=>r && r.o===0 && r.i).map(r=>r.i);
  return [];
}
function histPracticeMistakes(date){
  const h=(history||[]).find(x=>x && String(x.date)===date); if(!h) return;
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  const ids=new Set(histWrongIds(h)), L=liveBank().filter(q=>ids.has(q.id));
  if(!L.length){ showToast('Those questions are no longer in your bank.','info'); return; }
  testMode='practice'; try{ setTestMode('practice'); }catch(e){}
  const _ml=shuffle(L.slice()); _maskForceSrc=_ml;   // mistakes test: recall first
  switchTab('test'); beginSession(_ml,'review');
}
function renderAllTests(){
  const el = document.getElementById('allTestsList'), cnt = document.getElementById('allTestsCount'); if(!el) return;
  const list = (history||[]).filter(h=>h && h.date).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  if(cnt) cnt.textContent = list.length ? list.length+' test'+(list.length===1?'':'s') : '';
  if(el.style.display==='none') return;
  if(!list.length){ el.innerHTML = '<p class="empty">No tests yet.</p>'; return; }
  const _live=new Set(liveBank().map(q=>q.id));
  const toks=((($h('atSearch')||{}).value)||'').trim().toLowerCase().split(/\s+/).filter(Boolean), byId=new Map(bank.map(q=>[q.id,q])), tagsOf=new Map();
  let shown=list;
  if(toks.length){ shown=list.filter(h=>{ const tg=histTags(h,byId); tagsOf.set(h,tg); const hay=histHay(h,byId,tg); return toks.every(t=>hay.includes(t)); }); if(cnt) cnt.textContent=shown.length+' of '+list.length; }
  if(!shown.length){ el.innerHTML = '<p class="empty">No test matches.</p>'; return; }
  el.innerHTML = shown.map(h=>{
    const c = h.correct||0, i = h.incorrect||0, tot = h.total||(c+i+(h.unattempted||0)), ans = c+i;
    const acc = ans ? Math.round(c/ans*100) : 0;
    const d = new Date(h.date), ts = isNaN(d) ? String(h.date) : d.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'})+', '+d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
    const sec = Math.floor(h.timeSec||0), mm = String(Math.floor(sec/60)).padStart(2,'0'), ss = String(sec%60).padStart(2,'0');
    const tags = [h.tm==='exam'?'Exam':'', h.mode==='flagged'?'Flagged':'', h.mode==='retest'?'Retest':'', h.mode==='review'?'Review':'', h.mode==='smart'?'Today':'', AN_SL[h.src]||'', (h.ql>0)?('\u23F3 '+h.ql+'s \u00b7 '+(h.tk||0)+' skipped'):''].filter(Boolean).join(' \u00b7 ');
    const subs=[]; Object.keys(h.topicBreakdown||{}).forEach(k=>{ const x=k.split('|||')[0]; if(x && subs.indexOf(x)<0) subs.push(x); });
    const tg = tagsOf.get(h) || histTags(h,byId), tgLine = tg.length ? '<br><span style="font-size:12px;">'+tg.slice(0,4).map(escH).join(' \u00b7 ')+(tg.length>4?' +'+(tg.length-4):'')+'</span>' : '';
    const marks = (h.maxMarks>0) ? '<br>'+marksHtml(h.marks||0,h.maxMarks) : '';
    return '<div class="hrow"><span class="muted">'+ts+(tags?' \u00b7 <b>'+tags+'</b>':'')+(subs.length?'<br><b style="color:var(--text);">'+subs.map(escH).join(', ')+'</b>':'')+tgLine+'<br><b style="color:var(--green);">'+c+'</b> | <b style="color:var(--red);">'+i+'</b> of '+tot+' \u00b7 '+mm+':'+ss+'</span><span class="metrics"><b style="color:'+accColor(acc)+'">'+acc+'%</b>'+marks+'</span></div>'
      + (()=>{ const w=histWrongIds(h).filter(id=>_live.has(id)), r=histIds(h).filter(id=>_live.has(id)); let b=''; if(r.length) b+='<button class="flagbtn" onclick="histRetake(\''+esc(String(h.date))+'\')">Attempt again ('+r.length+')</button>'; if(w.length) b+='<button class="flagbtn" onclick="histPracticeMistakes(\''+esc(String(h.date))+'\')">Practice mistakes ('+w.length+')</button>'; const did=histDocId(h); if(did) b+='<button class="flagbtn" onclick="histDeleteOne(\''+did+'\')">Delete</button>'; return b ? '<div class="row" style="padding:0 2px 8px;gap:8px;">'+b+'</div>' : ''; })();
  }).join('');
}
/* ---- Delete finished tests from History ----
   Removes the test records only (the list, and the streak / subject accuracy that are worked out from them). Questions, flags and practice progress are not touched.
   The deleted ids are kept in settings.histDel (syncs, 90 days) so another device, a cached copy or a restore does not bring them back. */
function histDelMap(){ const m=settings && settings.histDel; return (m && typeof m==='object' && !Array.isArray(m)) ? m : {}; }
function histIsDeleted(h){ const id=histDocId(h); return !!(id && histDelMap()[id]); }
function histApplyDel(){
  try{
    if(!Object.keys(histDelMap()).length || !Array.isArray(history)) return;
    const gone=history.filter(h=>h && histIsDeleted(h)); if(!gone.length) return;
    const set=new Set(gone); history=history.filter(h=>!set.has(h));
    gone.forEach(h=>{ _ccHist.delete(HK(h)); const id=histDocId(h); if(id){ hbDel(id); if(dbNS) dbNS.collection('history').doc(id).delete().catch(()=>{}); } });
    try{ idbRun([IDB_CH],st=>{ gone.forEach(h=>{ st[IDB_CH].delete(HK(h)); }); }).catch(()=>{}); }catch(e){}
    if(!dbNS) saveLocal('gc_history', history);
  }catch(e){}
}
async function histDeleteTests(list){
  list=(list||[]).filter(h=>h && h.date); if(!list.length) return;
  const now=Date.now(), cut=now-90*864e5, m={...histDelMap()};
  Object.keys(m).forEach(k=>{ if(!(m[k]>cut)) delete m[k]; });
  list.forEach(h=>{ const id=histDocId(h); if(id) m[id]=now; });
  settings.histDel=m;
  const set=new Set(list); history=history.filter(h=>!set.has(h));
  list.forEach(h=>{ _ccHist.delete(HK(h)); const id=histDocId(h); if(id) hbDel(id); });
  try{ idbRun([IDB_CH],st=>{ list.forEach(h=>{ st[IDB_CH].delete(HK(h)); }); }).catch(()=>{}); }catch(e){}
  if(dbNS){
    const ids=list.map(histDocId).filter(Boolean);
    try{
      for(let i=0;i<ids.length;i+=400){
        const b=firebase.firestore().batch(); ids.slice(i,i+400).forEach(id=>b.delete(dbNS.collection('history').doc(id)));
        await b.commit();
      }
    }catch(e){ console.warn('History delete not finished online', e); }   // the id is in settings.histDel, so it is removed again at the next start
  } else { await saveLocal('gc_history', history); }
  persistSettings();
  try{ renderAllTests(); }catch(e){} try{ renderHistory(); }catch(e){} try{ renderProgress(); }catch(e){} try{ updateStreak(); }catch(e){} try{ renderHome(); }catch(e){}
  showToast(list.length===1 ? 'Test deleted.' : list.length+' tests deleted.', 'success');
}
function histDeleteOne(id){
  const h=(history||[]).find(x=>x && histDocId(x)===id); if(!h) return;
  if(!confirm('Delete this test from your history?\n\nYour questions, flags and practice progress stay as they are.')) return;
  histDeleteTests([h]);
}
function histDeleteShown(){
  const list=(history||[]).filter(h=>h && h.date); if(!list.length) return;
  const toks=((($h('atSearch')||{}).value)||'').trim().toLowerCase().split(/\s+/).filter(Boolean);
  let target=list;
  if(toks.length){ const byId=new Map(bank.map(q=>[q.id,q])); target=list.filter(h=>{ const hay=histHay(h,byId,histTags(h,byId)); return toks.every(t=>hay.includes(t)); }); }
  if(!target.length) return;
  if(!confirm((toks.length ? 'Delete these '+target.length+' test'+(target.length===1?'':'s') : 'Delete all '+target.length+' test'+(target.length===1?'':'s'))+' from your history?\n\nThis cannot be undone. Your questions, flags and practice progress stay as they are.')) return;
  histDeleteTests(target);
}
function renderHistory(){
  try{ renderDayChart(); }catch(e){}
  { const sc = document.getElementById('screen-history'); if(sc && sc.classList.contains('active')) renderAllTests(); }
  const {subj,top} = aggregateStats();
  const el = document.getElementById('historyList');
  if(historyView.level==='subjects'){
    const keys = Object.keys(subj);
    if(!keys.length){ el.innerHTML='<p class="empty">No attempts yet.</p>'; return; }
    el.innerHTML = keys.sort(subjectCmp(creationOrder())).map(s=>{
      const d = subj[s];
      const avgAcc = d.questions ? Math.round(d.correct/d.questions*100) : 0;
      const fCount = bank.filter(q=>(q.subject||'General')===s && q.flagged).length;
      const fKey = 'subj:'+s;
      const fOpen = expandedFlagKey===fKey;
      return `<div class="hrow clickable" onclick="openSubject('${esc(s)}')">
        <span><strong>${escH(s)}</strong><br><span class="muted">${d.questions} practised · ${d.sessions} sessions</span></span>
        <span class="metrics"><b style="color:${accColor(avgAcc)}">${avgAcc}%</b>${d.maxMarks>0?'<br>'+marksHtml(d.marks,d.maxMarks):''}</span>
      </div>
      <div class="row" style="padding:0 2px 8px;"><button class="flagbtn ${fOpen?'on':''}" onclick="toggleHistFlag('${esc(fKey)}')">🚩 Flagged (${fCount})</button></div>
      ${fOpen ? inlineFlagListHtml(q=>(q.subject||'General')===s) : ''}`;
    }).join('');
  } else {
    const subject = historyView.subject;
    const topicsInSubj = Object.values(top).filter(t=>t.subject===subject);
    let html = `<div class="row" style="margin-bottom:6px;"><button class="secondary" onclick="backToSubjects()">‹ Subjects</button><strong style="margin-left:6px;">${escH(subject)}</strong></div>`;
    if(!topicsInSubj.length){ html += '<p class="empty">No data.</p>'; }
    { const tc = topicCmp(creationOrder(), subject); topicsInSubj.sort((a,b)=>tc(a.topic,b.topic)); }
    topicsInSubj.forEach(t=>{
      const acc = t.questions ? Math.round(t.correct/t.questions*100) : 0;
      const avgT = t.questions ? Math.round(t.timeSec/t.questions) : 0;
      const lastD = new Date(t.last).toLocaleDateString(undefined,{day:'2-digit',month:'short'});
      const fCount = bank.filter(q=>(q.subject||'General')===subject && (q.topic||'General')===t.topic && q.flagged).length;
      const fKey = 'top:'+subject+'|||'+t.topic;
      const fOpen = expandedFlagKey===fKey;
      const lKey = 'log:'+subject+'|||'+t.topic;
      const lOpen = expandedLogKey===lKey;
      html += `<div class="hrow"><span><strong>${escH(t.topic)}</strong><br><span class="muted">${t.questions} practised · ${t.sessions} tests · ~${avgT}s/q · last ${lastD}</span></span>
        <span class="metrics"><b style="color:${accColor(acc)}">${acc}%</b>${t.maxMarks>0?'<br>'+marksHtml(t.marks,t.maxMarks):''}</span></div>
        <div class="row" style="padding:0 2px 8px;">
          <button class="flagbtn ${fOpen?'on':''}" onclick="toggleHistFlag('${esc(fKey)}')">🚩 Flagged (${fCount})</button>
          <button class="flagbtn ${lOpen?'on':''}" onclick="toggleLog('${esc(lKey)}')">📋 Test log (${t.sessions})</button>
        </div>
        ${fOpen ? inlineFlagListHtml(q=>(q.subject||'General')===subject && (q.topic||'General')===t.topic) : ''}
        ${lOpen ? logListHtml(t.log) : ''}`;
    });
    el.innerHTML = html;
  }
}
function openSubject(s){ historyView = {level:'topic', subject:s}; expandedFlagKey=null; expandedLogKey=null; renderHistory(); }
function backToSubjects(){ historyView = {level:'subjects', subject:null}; expandedFlagKey=null; expandedLogKey=null; renderHistory(); }

try{ localStorage.removeItem("gc_pipe"); }catch(e){}
initApp();

/* Streak chip: consecutive days with at least one finished test */
function updateStreak(){
  try{
    const H=Array.isArray(history)?history:[], days=new Set();
    H.forEach(h=>{ const d=new Date(h&&h.date); if(!isNaN(d)) days.add(d.toDateString()); });
    let n=0, d=new Date(); if(!days.has(d.toDateString())) d.setDate(d.getDate()-1);
    while(days.has(d.toDateString())){ n++; d.setDate(d.getDate()-1); }
    const el=document.getElementById('streakN'); if(el) el.textContent=n; const w=document.getElementById('streakW'); if(w) w.textContent=(n===1?'day':'days');
    bootSave();
  }catch(e){}
}
(function(){ const _sw=switchTab; switchTab=function(n){ _sw(n); updateStreak(); };
  const _ft=finishTest; finishTest=function(){ const r=_ft.apply(this,arguments); Promise.resolve(r).then(updateStreak); return r; };
  setTimeout(updateStreak,1500); })();

/* ===== Home, goals, Smart Practice, squares bar, Profile, Settings ===== */
function $h(id){ return document.getElementById(id); }
function fmtN(n){ return Number(n||0).toLocaleString('en-IN'); }
function dayGoal(){ return settings.daily>0 ? settings.daily : 25; }
function todayCount(){
  const d=new Date().toDateString(); let n=0;
  (history||[]).forEach(h=>{ if(h && h.date && new Date(h.date).toDateString()===d) n+=(h.correct||0)+(h.incorrect||0); });
  return n;
}
function examDays(){
  if(!settings.examDate) return null;
  return Math.ceil((new Date(settings.examDate+'T00:00:00') - new Date(new Date().toDateString()))/86400000);
}
function weakTopics(n,maxAcc){
  const m={};
  liveBank().forEach(q=>{
    const n=q.attemptCount||0; if(!n) return;
    const s=q.subject||'General', tp=q.topic||'General', k=s+'\u0001'+tp;
    const o=m[k]||(m[k]={s:s,t:tp,a:0,w:0}); o.a+=n; o.w+=Math.min(n,q.wc||0);
  });
  return Object.values(m).map(o=>({s:o.s,t:o.t,a:o.a,acc:Math.round((o.a-o.w)/o.a*100)})).sort((x,y)=>x.acc-y.acc||y.a-x.a).filter(x=>maxAcc==null||x.acc<maxAcc).slice(0,n||9999);
}
/* Needs more practice: topics with the most conceptual + silly mistakes (reasons ticked in Detailed analysis), most recently practised first.
   Topics with no reasons yet fall back to the old low-accuracy ranking. */
function weakView(){
  const m={}, last={};
  (history||[]).forEach(e=>{ if(!e||!e.date) return; const t=+new Date(e.date)||0;
    Object.keys(e.topicBreakdown||{}).forEach(k=>{ const p=k.split('|||'); const kk=(p[0]||'General')+'\u0001'+(p[1]||'General'); if(t>(last[kk]||0)) last[kk]=t; });
    (e.qr||[]).forEach(r=>{ if(!r||r.o||(r.g!=='c'&&r.g!=='s')) return; const kk=r.s+'\u0001'+r.t, o=m[kk]||(m[kk]={s:r.s,t:r.t,c:0,z:0,last:0}); if(r.g==='c') o.c++; else o.z++; if(t>o.last) o.last=t; }); });
  const rows=Object.keys(m).map(k=>{ const o=m[k]; o.last=last[k]||o.last; return o; }).sort((a,b)=>b.last-a.last);
  if(rows.length) return {mode:'m',rows:rows};
  return {mode:'a',rows:weakTopics(0,60)};
}
function wkAgo(t){ if(!t) return ''; const d=Math.max(0,Math.round((Date.now()-t)/864e5)); return d===0?'today':(d===1?'yesterday':d+' days ago'); }
function wkRowHtml(w,mode,full){
  if(mode==='m') return '<button class="wk-row" data-s="'+escH(w.s)+'" data-t="'+escH(w.t)+'"><span><b>'+escH(w.t)+'</b><small>'+escH(w.s)+(w.last?' \u00b7 '+wkAgo(w.last):'')+'</small></span><span style="display:flex;gap:6px;flex:none;"><span class="pct y">Conceptual '+w.c+'</span><span class="pct r">Silly '+w.z+'</span></span></button>';
  return '<button class="wk-row" data-s="'+escH(w.s)+'" data-t="'+escH(w.t)+'"><span><b>'+escH(w.t)+'</b><small>'+escH(w.s)+(full?' \u00b7 '+w.a+' attempt'+(w.a===1?'':'s'):'')+'</small></span><span class="pct '+(w.acc<60?'r':(w.acc<80?'y':'g'))+'">'+w.acc+'%</span></button>';
}
const CHV='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function gtCounts(){ const c=[0,0,0,0]; let att=0; bank.forEach(q=>{ const n=q.attemptCount||0; if(n>0){ c[Math.min(n,4)-1]++; att+=n; } }); return {c:c,att:att}; }
function gtDraw(){
  const box=$h('gtTimes'); if(!box) return; const g=gtCounts(), c=g.c, mx=Math.max(1,c[0],c[1],c[2],c[3]), diff=c[0]+c[1]+c[2]+c[3];
  box.innerHTML=[['Once',c[0]],['Twice',c[1]],['Thrice',c[2]],['More than thrice',c[3]]].map(r=>'<div class="gt-tr"><span>'+r[0]+'</span><div class="gt-tb"><i style="width:'+Math.round(r[1]/mx*100)+'%"></i></div><b>'+fmtN(r[1])+'</b></div>').join('')
    +'<div style="font-size:12px;color:#C9CCEE;">'+fmtN(diff)+' different questions, solved '+fmtN(g.att)+' times in all</div>';
}
function gtToggle(){ const t=$h('gtTile'), b=$h('gtTimes'); if(!t||!b) return; const o=!t.classList.contains('open'); t.classList.toggle('open',o); b.style.display=o?'':'none'; if(o) gtDraw(); }
/* ---- Start-up snapshot: what Home shows (progress, today's count, streak days, weak topics, plan and revision cards) is kept in
   localStorage 'gc_boot' every time Home is drawn, and painted by bootPaint() as the app opens, long before sign-in and the question
   bank are loaded. It is only a first look: renderHome() replaces it with the real numbers as soon as they are known. ---- */
var _hq=false, _bootLast='';
function renderHomeQuick(){ _hq=true; try{ renderHome(); }finally{ _hq=false; } }   // tiles, ring, streak and weak topics only; the plan and revision cards wait for the full draw
function bootSave(){
  try{
    if(!bank.length || !Array.isArray(history)) return;   // never save while nothing is loaded
    const tp=new Date().toDateString(), seen=new Map();
    history.forEach(h=>{ const d=new Date(h&&h.date); if(!isNaN(d)){ const k=d.toDateString(); if(!seen.has(k)) seen.set(k,+d); } });
    const days=Array.from(seen.entries()).sort((a,b)=>b[1]-a[1]).slice(0,800).map(e=>e[0]);
    const card=$h('hmPlan'), day=document.querySelector('#screen-home .day-card'), rev=$h('hmRev'), wk=$h('hmWeak');
    const o={day:tp, done:totalAttempted(), td:{d:tp,n:todayCount()}, days,
      weak: wk ? wk.innerHTML : '',
      plan: card ? {h:card.innerHTML, d:card.style.display, y:day?day.style.display:''} : null,
      rev: rev ? rev.innerHTML : ''};
    const j=JSON.stringify(o); if(j===_bootLast || j.length>200000) return;
    _bootLast=j; localStorage.setItem('gc_boot', j);
  }catch(e){}
}
function bootPaint(){
  let b=null; try{ b=JSON.parse(localStorage.getItem('gc_boot')||'null'); }catch(e){}
  if(!b || typeof b!=='object') return;
  const $=id=>document.getElementById(id), tp=new Date().toDateString(), same=(b.day===tp);
  try{   // streak, counted from the saved list of days
    const ds=new Set(b.days||[]); let n=0, d=new Date(); if(!ds.has(d.toDateString())) d.setDate(d.getDate()-1);
    while(ds.has(d.toDateString())){ n++; d.setDate(d.getDate()-1); }
    $('streakN').textContent=n; $('streakW').textContent=(n===1?'day':'days');
  }catch(e){}
  try{   // goal tile and today's ring (same formulas as renderHome)
    const done=b.done|0, target=settings.target||500, pct=Math.min(100,Math.round(done/target*100));
    $('gtDone').textContent=fmtN(done); $('gtTarget').textContent=fmtN(target);
    $('gtFill').style.width=pct+'%'; $('gtPct').textContent=pct+'% done';
    $('gtLeft').textContent = done>=target ? 'Goal reached' : fmtN(target-done)+' to go';
    const dg=dayGoal(), td=(b.td && b.td.d===tp) ? (b.td.n|0) : 0, dp=Math.min(100,Math.round(td/dg*100)), left=Math.max(0,dg-td);
    $('dgRing').setAttribute('stroke-dasharray',(dp/100*263.9).toFixed(1)+' 264');
    $('dgPct').textContent=dp+'%'; $('dgText').textContent=td+' of '+dg+' questions';
    $('dgBtn').textContent = left ? 'Practise '+left+' more' : 'Goal reached · practise more';
  }catch(e){}
  try{ if(b.weak && $('hmWeak')) $('hmWeak').innerHTML=b.weak; }catch(e){}
  if(same){   // plan and revision cards are about today, so an older day's copy is not shown
    try{ if(b.plan && $('hmPlan')){ $('hmPlan').innerHTML=b.plan.h; $('hmPlan').style.display=b.plan.d; const dc=document.querySelector('#screen-home .day-card'); if(dc) dc.style.display=b.plan.y; } }catch(e){}
    try{ if(b.rev && $('hmRev')) $('hmRev').innerHTML=b.rev; }catch(e){}
  }
}
function renderHome(){
  try{ aiRender(); }catch(e){}   // shows or hides the Insights from Claude tile (Profile switch)
  const g=$h('hmGreet'); if(!g) return;
  if(!_hq){ try{ srEnsure(); }catch(e){} try{ renderRevTile(); }catch(e){} }
  const hr=new Date().getHours();
  g.textContent = hr<12 ? 'Good morning' : (hr<17 ? 'Good afternoon' : 'Good evening');
  $h('hmName').textContent = settings.name || 'Student';
  const d=examDays(), nm=escH(settings.examName||'Exam');
  $h('hmExam').innerHTML = '' + ((settings.examName||settings.examDate) ? (d===null ? nm+' · set the date' : (d>=0 ? '<small>'+nm+'</small><b>'+d+' day'+(d===1?'':'s')+'</b>' : nm+' date passed')) : 'Set your exam date');
  $h('hmExam').classList.toggle('has', d!==null && d>=0);
  const rs=$h('hmResume');
  if(session && !session.done){ rs.style.display='flex'; $h('hmResumeTx').textContent='Test in progress · question '+((session.currentIdx|0)+1)+' of '+session.questions.length; }
  else rs.style.display='none';
  const done=totalAttempted(), target=settings.target||500, pct=Math.min(100,Math.round(done/target*100));
  $h('gtDone').textContent=fmtN(done); $h('gtTarget').textContent=fmtN(target);
  $h('gtFill').style.width=pct+'%'; $h('gtPct').textContent=pct+'% done';
  $h('gtLeft').textContent = done>=target ? 'Goal reached' : fmtN(target-done)+' to go';
  try{ if($h('gtTile').classList.contains('open')) gtDraw(); }catch(e){}
  const dg=dayGoal(), td=todayCount(), dp=Math.min(100,Math.round(td/dg*100)), left=Math.max(0,dg-td);
  $h('dgRing').setAttribute('stroke-dasharray', (dp/100*263.9).toFixed(1)+' 264');
  $h('dgPct').textContent=dp+'%';
  $h('dgText').textContent=td+' of '+dg+' questions';
  $h('dgBtn').textContent = left ? 'Practise '+left+' more' : 'Goal reached · practise more';
  const wv=weakView(), wk=wv.rows.slice(0,4), box=$h('hmWeak');
  box.innerHTML = wk.length ? wk.map(w=>wkRowHtml(w,wv.mode,false)).join('')
    : '<p class="wk-empty">No weak topics yet.</p>';
  if(!_hq){ try{ plRenderHome(); }catch(e){ console.warn(e); } }
  $h('hmChallenge').style.display = (typeof EDITION!=='undefined' && EDITION==='full') ? '' : 'none';
  try{ updateStreak(); }catch(e){}   // the streak follows the history every time Home is drawn (it used to be worked out once, 1.5 s after opening)
}
document.addEventListener('click',function(e){
  const b=e.target.closest && e.target.closest('#hmWeak .wk-row, #weakList .wk-row'); if(b){ closeWeak(); practiseTopic(b.dataset.s,b.dataset.t); }
});
/* ===== Planner v2: blocks (1 reading + up to 3 reviews per subject), paced by the Daily goal =====
   A question is "covered" when it was answered, or skipped but stayed on screen for at least the set seconds (default 5).
   Answered questions use the normal attempt counts. Seen-only questions live in their own small set (gc_seen), so accuracy,
   flags and spaced revision are never touched. Plans live in settings.planner (synced with the other settings).
   Stage bars come straight from attempt counts: Reading = attempted at least once; Review k = attempted at least k+1 times,
   out of (those) + (flagged questions that have not yet reached that attempt). Nothing new is stored per question. */
var plSeen=null, plSeenP=null, plSeenQ=[], plLast=null, plList=[], plOpen={}, plEd=null;
var PL_MIN=5, PL_PASS=90;   // fixed rules: a skipped question counts after 5 s on screen; 90% covered counts as complete (not user settings)
var PL_COL=['#185FA5','#0F6E56','#993C1D','#534AB7','#854F0B','#993556','#3B6D11','#A32D2D'];   // dark enough for white text on the calendar bars
function plEC(){ return {t:0,a:0,s:0,c2:0,c3:0,c4:0,fl:0,f1:0,f2:0,f3:0}; }
function plMigrate(P){
  if(!P||P.v>=2) return;
  const td=localDayStr(), rev=P.rev>0?P.rev:3;
  Object.keys(P.subs||{}).forEach(s=>{
    const pl=P.subs[s]; if(pl.blocks) return; pl.blocks=[];
    pl.blocks.push({t:'r',s:pl.end?(pl.start||td):null,e:pl.end||null,from:'',to:'',done:pl.d1||null,b0:pl.b0||0});
    if(pl.end||pl.d1){ const rs=pl.d1?plAdd(pl.d1,1):plAdd(pl.end,1); pl.blocks.push({t:'v1',s:rs,e:plAdd(rs,rev-1),from:'',to:'',done:pl.d2||null}); }
  });
  P.v=2; if(!P.style) P.style='one'; if(!P.split) P.split=60; if(!(P.min>0)) P.min=5; if(!(P.pass>0)) P.pass=90;
}
function plP(){ const P=settings.planner; if(P && P.subs){ if(P.v!==2) plMigrate(P); return P; } return null; }
function plHas(){ const P=plP(); return !!(P && Object.keys(P.subs).length); }
function plEnsure(){ if(!plP()) settings.planner={v:2,min:PL_MIN,pass:PL_PASS,subs:{}}; return settings.planner; }
/* One planner (build index-48): the old Simple and Advanced modes are merged. Reading plus optional reviews (added with the round + button), Plan check, Days ahead and Time balance
   are all on one screen. Pace is the Daily goal and there is no limit on blocks per day, so the old study style / split are gone (old values in saved plans are ignored, P.mode too). */
function plSeenLoad(){
  if(plSeen) return Promise.resolve(plSeen);
  if(plSeenP) return plSeenP;
  plSeenP=(async()=>{
    let a=null; try{ a=await idbGet('gc_seen'); }catch(e){}
    if(!Array.isArray(a)) a=loadLS('gc_seen',[]);
    plSeen=new Set(a);
    if(plSeenQ.length){ plSeenQ.forEach(id=>plSeen.add(id)); plSeenQ=[]; plSeenSave(); }
    return plSeen;
  })();
  return plSeenP;
}
function plSeenSave(){ if(!plSeen) return; const a=Array.from(plSeen); try{ idbSet('gc_seen',a).catch(()=>{ saveLS('gc_seen',a); }); }catch(e){ saveLS('gc_seen',a); } try{ seenCloudSoon(); }catch(e){} }
function plAdd(s,n){ return plDS(dayStrN(s)+n); }
function plDS(n){ const d=new Date(n*864e5); return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')+'-'+String(d.getUTCDate()).padStart(2,'0'); }
function plFmt(s){ if(!s) return ''; const p=s.split('-').map(Number); return new Date(p[0],p[1]-1,p[2]).toLocaleDateString(undefined,{day:'numeric',month:'short'}); }
function plTopicOk(P,q){ const pl=P&&P.subs&&P.subs[q.subject||'General']; return !(pl&&pl.topics&&pl.topics.length&&pl.topics.indexOf(q.topic||'General')<0); }   // a plan may cover only some topics of a subject
function plCover(){
  const m={}, S=plSeen||new Set(), _P=plP();
  liveBank().forEach(q=>{
    if(!plTopicOk(_P,q)) return;
    const s=q.subject||'General', o=m[s]||(m[s]=plEC()); o.t++; const n=q.attemptCount||0;
    if(n>0){ o.a++; if(n>1) o.c2++; if(n>2) o.c3++; if(n>3) o.c4++; if(q.flagged){ o.fl++; if(n<=1) o.f1++; if(n<=2) o.f2++; if(n<=3) o.f3++; } }
    else if(S.has(q.id)) o.s++;
  });
  return m;
}
/* ---- pace, limits and stage maths ---- */
function plBud(){ return Math.max(1,dayGoal()); }
function plRate(P,t){ return plBud(); }
function plCaps(P){ return {tot:99,n:99,v:99}; }
/* ---- Breaks and off days (build index-35). A study day is any day that is not a weekly off day (P.off, 0=Sunday) and not inside a break (P.brk). ---- */
function plCfg(P){ P=P||plP(); const brk=((P&&P.brk)||[]).filter(b=>b&&b.s&&b.e).map(b=>[dayStrN(b.s),dayStrN(b.e)]), off=new Set((P&&P.off)||[]); return {off,brk,none:!off.size&&!brk.length}; }
function plDow(d){ return new Date(d*864e5).getUTCDay(); }
function plInBrk(d,c){ for(let i=0;i<c.brk.length;i++) if(d>=c.brk[i][0]&&d<=c.brk[i][1]) return true; return false; }
function plIsStudy(d,c){ if(c.none) return true; return !c.off.has(plDow(d)) && !plInBrk(d,c); }
function plStudyCount(a,b,c){ if(b<a) return 0; if(c.none) return b-a+1; let n=0; for(let d=a;d<=b;d++) if(plIsStudy(d,c)) n++; return n; }
function plNextStudy(d,c){ for(let i=0;i<4000;i++,d++) if(plIsStudy(d,c)) return d; return d; }
function plNthStudy(a,k,c){ let d=plNextStudy(a,c); for(let i=1;i<k;i++) d=plNextStudy(d+1,c); return d; }
function plMoveStudy(d,k,c){ for(let i=0;i<k;i++) d=plNextStudy(d+1,c); return d; }
function plCol(P,s){ const pl=P.subs[s]; if(!pl) return PL_COL[0]; if(pl.ci==null){ const used=new Set(Object.keys(P.subs).map(k=>P.subs[k].ci).filter(v=>v!=null)); let i=0; while(used.has(i)&&i<PL_COL.length) i++; pl.ci=i%PL_COL.length; } return PL_COL[pl.ci%PL_COL.length]; }
/* After the break list or the off days changed: every block that is not finished keeps the same number of study days left, counted from today,
   so the plan slides past the break (or comes back earlier when a break is removed). Returns how many blocks moved. */
function plReflow(P,oldC,newC){
  const tn=dayStrN(localDayStr()); let n=0;
  const oi=d=>plStudyCount(tn,d,oldC), nth=k=>plNthStudy(tn,k,newC);
  Object.keys(P.subs).forEach(s=>(P.subs[s].blocks||[]).forEach(b=>{
    if(b.done||!b.s||!b.e) return;
    const S=dayStrN(b.s), E=dayStrN(b.e); if(E<tn) return;
    let ns=S, ne=E;
    if(S>=tn) ns=nth(oi(S-1)+1);
    const ke=oi(E); if(ke>0) ne=nth(ke);
    if(ne<ns) ne=ns;
    if(ns!==S||ne!==E){ b.s=plDS(ns); b.e=plDS(ne); n++; }
  }));
  return n;
}
function plStages(pl,cv,P){
  const N=Math.max(pl.n||0,cv.t||0); if(!N) return null;
  const pass=PL_PASS, c1=cv.a+cv.s, T1=Math.ceil(N*pass/100), rb=(pl.blocks||[]).find(b=>b.t==='r');
  const readDone=c1>=N||!!(rb&&rb.done);
  const D=[cv.c2,cv.c3,cv.c4], W=[cv.f1,cv.f2,cv.f3], rate=cv.a>=30?cv.fl/cv.a:0.25, estPool=Math.round(rate*N), v=[];
  for(let k=0;k<3;k++){
    const done=D[k]||0, wait=W[k]||0; let pool=done+wait, est=false;
    if(!readDone && estPool>pool){ pool=estPool; est=true; }
    const T=Math.ceil(pool*pass/100);
    v.push({k:k+1,done,wait,pool,T,est,pct:pool?Math.min(100,Math.round(done/pool*100)):0});
  }
  return {N,c1,T1,pass,readDone,v,c4:cv.c4||0,pct1:Math.round(Math.min(c1,N)/N*100)};
}
/* Everything about one subject's blocks; cur = the block the student is on now */
function plInfo(P,s,pl,cv){
  const stg=plStages(pl,cv,P); if(!stg) return null;
  const tn=dayStrN(localDayStr()), out=[], cf=plCfg(P);
  (pl.blocks||[]).forEach((b,i)=>{
    const rd=b.t==='r', k=rd?0:(+b.t.slice(1)||1), o={i,b,t:b.t,k,s:b.s||null,e:b.e||null};
    if(rd){ o.dn=stg.c1; o.pool=stg.N; o.T=stg.T1; o.avail=Math.max(0,cv.t-cv.a-cv.s); o.pct=stg.pct1; o.est=false; o.auto=stg.c1>=stg.N; }
    else { const v=stg.v[k-1]; o.dn=v.done; o.pool=v.pool; o.T=v.T; o.avail=v.wait; o.pct=v.pct; o.est=v.est; o.auto=stg.readDone&&v.pool>0&&v.wait===0; }
    o.complete=!!b.done||o.auto;
    o.canMark=rd?stg.c1>=stg.T1:(stg.readDone&&(o.pool===0||o.dn>=o.T));
    o.rate=plRate(P,rd?'r':'v');
    o.total=(b.s&&b.e)?Math.max(1,plStudyCount(dayStrN(b.s),dayStrN(b.e),cf)):0;
    o.el=o.total?Math.min(o.total,plStudyCount(dayStrN(b.s),tn,cf)):0;
    o.elb=o.total?Math.min(o.total,plStudyCount(dayStrN(b.s),tn-1,cf)):0;   // study days before today
    o.left=b.e?plStudyCount(tn,dayStrN(b.e),cf):0;
    o.rem=Math.max(0,o.T-o.dn);
    o.need=(o.rem>0&&b.e)?Math.ceil(o.rem/Math.max(1,o.left)):0;
    o.blocked=!rd&&!stg.readDone;
    o.exp=null;
    if(o.complete) o.status='complete';
    else if(o.blocked||(b.s&&tn<dayStrN(b.s))) o.status='wait';
    else if(o.canMark) o.status='ready';
    else if(b.e&&tn>dayStrN(b.e)) o.status='overdue';
    else if(b.e&&o.total){
      const b0=rd?Math.min(b.b0||0,o.T):0; o.exp=b0+(o.T-b0)*(o.elb/o.total);   // planned progress at the start of today
      const diff=o.dn-o.exp, tol=Math.max(1,Math.min(0.10*Math.max(1,o.pool),(o.T-b0)/o.total));   // Behind = one full planned day of work (or 10% of the subject, whichever is smaller) below where you should be
      o.status=diff>=tol?'ahead':(diff<=-tol?'behind':'on');
    } else o.status='open';
    out.push(o);
  });
  const cur=out.find(o=>!o.complete&&o.status!=='wait')||out.find(o=>!o.complete)||null;
  return {stg,bl:out,cur,allDone:out.length>0&&!cur};
}
/* Planned questions per day, from today on, across all blocks (and how many blocks sit on each day) */
function plLoad(P,cov,skipB){
  const m={}, tn=dayStrN(localDayStr()), cf=plCfg(P);
  Object.keys(P.subs).forEach(s=>{
    const inf=plInfo(P,s,P.subs[s],cov[s]||plEC()); if(!inf) return;
    inf.bl.forEach(o=>{
      if(o.b===skipB||o.complete||!o.s||!o.e) return;
      const a=Math.max(dayStrN(o.s),tn), z=dayStrN(o.e); if(z<a) return;
      const sd=plStudyCount(a,z,cf); if(!sd) return;
      const per=o.rem/sd;
      for(let d=a;d<=z;d++){ if(!plIsStudy(d,cf)) continue; const c=m[d]||(m[d]={tot:0,n:0,v:0,by:{}}); c.tot+=per; c.by[s]=(c.by[s]||0)+per; if(o.k===0) c.n++; else c.v++; }
    });
  });
  return m;
}
/* First run of days where the style's limits allow this block, and how many days it needs at the student's pace */
function plPropose(P,cov,t,rem,from,skipB){
  const rate=plRate(P,t==='r'?'r':'v'), days=Math.max(1,Math.ceil(rem/rate)), caps=plCaps(P), m=plLoad(P,cov,skipB), cf=plCfg(P);
  let d=plNextStudy(Math.max(dayStrN(from||localDayStr()),dayStrN(localDayStr())),cf);
  for(let tries=0;tries<500;tries++){
    let ok=true, x=d, e=d;
    for(let j=0;j<days;j++){ const c=m[x]||{n:0,v:0}; if(c.n+c.v>=caps.tot||(t==='r'?c.n>=caps.n:c.v>=caps.v)){ ok=false; break; } e=x; x=plNextStudy(x+1,cf); }
    if(ok) return {s:plDS(d),e:plDS(e),days,rate};
    d=plNextStudy(d+1,cf);
  }
  const f=from||localDayStr(); return {s:f,e:plDS(plNthStudy(dayStrN(f),days,cf)),days,rate};
}
function plReviewFrom(pl,k){
  const gaps=[1,7,30], rb=(pl.blocks||[]).find(b=>b.t==='r'), tn=dayStrN(localDayStr());
  let from=(rb&&rb.e?dayStrN(rb.e):tn)+gaps[k-1];
  const pv=(pl.blocks||[]).find(b=>b.t==='v'+(k-1)); if(pv&&pv.e) from=Math.max(from,dayStrN(pv.e)+1);
  return plDS(Math.max(from,tn));
}
/* ---- time balance: your plan's share against real seconds from your own question timers ---- */
function plBalance(P,cov){
  const subs=Object.keys(P.subs), out={t:{},tot:0,share:{},plan:{},flag:{},over:{},waiting:0,ok:false,bySize:false};
  if(subs.length<2) return out;
  const tn=dayStrN(localDayStr()), a=tn-13, cut=Date.now()-14*864e5, infos={};
  (history||[]).forEach(h=>{
    if(!h||!h.date||new Date(h.date).getTime()<cut) return;
    if(h.subSec){ Object.keys(h.subSec).forEach(s=>{ if(P.subs[s]){ const v=h.subSec[s]||0; out.t[s]=(out.t[s]||0)+v; out.tot+=v; } }); }
    else if(h.topicBreakdown){ Object.keys(h.topicBreakdown).forEach(k=>{ const s=k.split('|||')[0]; if(P.subs[s]){ const v=h.topicBreakdown[k].timeSec||0; out.t[s]=(out.t[s]||0)+v; out.tot+=v; } }); }
  });
  let sumP=0;
  subs.forEach(s=>{
    const inf=infos[s]=plInfo(P,s,P.subs[s],cov[s]||plEC()); let w=0;
    if(inf) inf.bl.forEach(o=>{ if(!o.s||!o.e) return; const bs=dayStrN(o.s), be=dayStrN(o.e), ov=Math.min(be,tn)-Math.max(bs,a)+1; if(ov>0) w+=o.T/(be-bs+1)*ov; });
    out.plan[s]=w; sumP+=w;
  });
  if(sumP<=0){ out.bySize=true; sumP=0; subs.forEach(s=>{ const c=cov[s]||plEC(); out.plan[s]=Math.max(P.subs[s].n||0,c.t||0); sumP+=out.plan[s]; }); }
  if(!sumP) return out;
  subs.forEach(s=>{ out.plan[s]/=sumP; const inf=infos[s]; if(inf&&inf.cur){ if(inf.cur.status==='overdue'&&inf.cur.e) out.over[s]=tn-dayStrN(inf.cur.e); if(inf.cur.status==='wait') out.waiting++; } });
  if(out.tot<1800) return out;
  out.ok=true;
  subs.forEach(s=>{
    const sh=(out.t[s]||0)/out.tot, inf=infos[s]; out.share[s]=sh;
    if(!inf||inf.allDone||!out.plan[s]){ out.flag[s]='fair'; return; }
    const r=sh/out.plan[s], started=inf.cur&&inf.cur.status!=='wait';
    out.flag[s]=r>1.5?'over':(r<0.6&&started?'low':'fair');
  });
  return out;
}
/* ---- Daily target log (build index-48): P.log[day][subject] = {p: questions planned that day, d: questions done towards it}; P.logFrom = first day logged.
   It is kept because today's quotas (P.today) are thrown away every day. A day with an entry that holds nothing = the app ran but nothing was due.
   A study day with NO entry (after logFrom) = the app was not used that day. Merged by the highest value (plMerge3), last 90 days kept. ---- */
function plLogDay(P,d){
  if(!P.log) P.log={}; if(!P.logFrom) P.logFrom=d;
  if(!P.log[d]){ P.log[d]={}; const ks=Object.keys(P.log).sort(); if(ks.length>90) ks.slice(0,ks.length-90).forEach(k=>{ delete P.log[k]; }); }
  return P.log[d];
}
function plLogAdd(P,s){ const L=plLogDay(P,localDayStr()), e=L[s]||(L[s]={p:0,d:0}); e.d++; }
/* Study days in the last 14 (before today, from logFrom on) on which something was due: how many had the target missed (under PL_PASS% done, or the app not used) */
function plMissed(P,items){
  const cf=plCfg(P), tn=dayStrN(localDayStr()), lg=P.log||{}, from=P.logFrom?dayStrN(P.logFrom):tn; let miss=0, tot=0;
  const due=d=>items.some(x=>x.inf.bl.some(o=>!o.complete&&o.s&&o.e&&dayStrN(o.s)<=d&&d<=dayStrN(o.e)));
  for(let d=Math.max(from,tn-14); d<tn; d++){
    if(!plIsStudy(d,cf)) continue;
    const e=lg[plDS(d)]; let p=0, dn=0;
    if(e) Object.keys(e).forEach(s=>{ const x=e[s]; if(x&&x.p>0){ p+=x.p; dn+=Math.min(x.d||0,x.p); } });
    if(e&&p===0) continue;                       // the app ran and nothing was due
    if(!e&&!due(d)) continue;                    // not used, but nothing was planned either
    tot++; if(!e||dn<p*PL_PASS/100) miss++;
  }
  return {miss:miss,tot:tot};
}
/* ---- today's quotas: fixed when the day's plan is first built, so the ring does not jump while you practise ---- */
function plToday(cov,bal){
  const P=plP(); if(!P) return null;
  const td=localDayStr();
  if(!P.today||P.today.d!==td) P.today={d:td,q:{},c:{}};
  const T=P.today; let ch=false;
  if(!plIsStudy(dayStrN(td),plCfg(P))) return T;   // weekly off day or break: no quotas today
  const hadLog=!!(P.log&&P.log[td]), LG=plLogDay(P,td); if(!hadLog) ch=true;
  Object.keys(P.subs).forEach(s=>{
    if(T.q[s]) return;
    const inf=plInfo(P,s,P.subs[s],cov[s]||plEC()); if(!inf||!inf.cur) return;
    const o=inf.cur; if(o.status==='wait'||o.need<=0||o.avail<=0) return;
    const kind=o.k===0?'f':'r';
    if(bal.flag[s]==='over'&&o.status!=='behind'&&o.status!=='overdue') T.q[s]={k:kind,bk:o.k,n:0,skip:1};
    else { const n=Math.min(o.need,o.avail); T.q[s]={k:kind,bk:o.k,n:n}; const e=LG[s]||(LG[s]={p:0,d:0}); e.p=Math.max(e.p,n); }   // planned = the biggest quota set today (a rebuild after some practice never raises it, so a finished day is never called missed)
    ch=true;
  });
  if(ch) persistSettings();
  return T;
}
/* Runs when a test ends (before attempts are saved) and when an unfinished test is discarded.
   Every question goes to its own subject, so a mixed test fills each subject's bar and quota separately. */
function plAfterTest(sess,quiet){
  const P=plP(); if(!P||!Object.keys(P.subs).length) return;
  if(!plSeen) plSeenLoad();
  const min=PL_MIN, qt=sess.qt||{}, out={tot:sess.questions.length,cnt:0,np:0,short:0,nw:{},by:{},min};
  const cov=plCover(), T=plToday(cov,plBalance(P,cov)), add=[];
  sess.questions.forEach((q,i)=>{
    const s=q.subject||'General'; if(!P.subs[s]){ out.np++; return; }
    const ans=sess.answers[i], sec=qt[i]||0, att=q.attemptCount||0, had=!!(plSeen&&plSeen.has(q.id));
    const seenNow=!ans && sec>=min;
    if(!ans && !seenNow){ out.short++; return; }
    out.cnt++; out.by[s]=(out.by[s]||0)+1;
    const c=T.c[s]||(T.c[s]={f:0,r:0}), qk=T.q[s]&&T.q[s].k;
    if(att===0 && !had){ out.nw[s]=(out.nw[s]||0)+1; c.f++; if(qk&&qk!=='r') plLogAdd(P,s); }
    if(ans && att>=1){ c.r++; if(qk==='r') plLogAdd(P,s); }
    if(seenNow && att===0 && !had) add.push(q.id);
  });
  if(add.length){ if(plSeen){ add.forEach(id=>plSeen.add(id)); plSeenSave(); } else plSeenQ=plSeenQ.concat(add); }
  persistSettings();
  if(!quiet) plLast=out;
}
function plResultHtml(){
  const r=plLast; plLast=null; if(!r) return '';
  const pct=r.tot?Math.round(r.cnt/r.tot*100):0, bits=[];
  const by=Object.keys(r.by).sort((a,b)=>r.by[b]-r.by[a]).map(s=>escH(s)+' +'+r.by[s]).join(', ');
  if(by) bits.push('Counted: '+by);
  if(r.short) bits.push(r.short+' skipped too quickly to count');
  if(r.np) bits.push(r.np+' from subjects not in your plan');
  if(r.cnt) bits.push('Today: '+fmtN(todayCount())+' of '+fmtN(plBud())+' (daily goal)');
  return '<div class="pl-res"><b>'+(r.cnt?'Planner: '+r.cnt+' of '+r.tot+' questions counted ('+pct+'%)':'Planner: none of these questions counted')+'</b>'+(bits.length?'<small>'+bits.join(' \u00b7 ')+'</small>':'')+'</div>';
}
/* ---- Home tile ---- */
function plRenderHome(){
  const card=$h('hmPlan'), day=document.querySelector('#screen-home .day-card'); if(!card||!day) return;
  const show=on=>{ card.style.display=on?'':'none'; day.style.display=on?'none':''; };
  if(!plHas()){ show(false); return; }
  if(!plSeen){ plSeenLoad().then(()=>{ try{ renderHome(); }catch(e){} }); show(false); return; }
  const P=plP(), cov=plCover(), bal=plBalance(P,cov), T=plToday(cov,bal);
  const rows=Object.keys(T.q).filter(s=>P.subs[s]).map(s=>{
    const q=T.q[s], c=T.c[s]||{f:0,r:0}, inf=plInfo(P,s,P.subs[s],cov[s]||plEC()), cu=inf&&inf.cur;
    return {s,k:q.k,bk:q.bk||1,n:q.n,skip:q.skip,d:q.k==='r'?c.r:c.f,beh:!!cu&&(cu.status==='behind'||cu.status==='overdue')};
  });
  const act=rows.filter(r=>!r.skip&&r.n>0).sort((a,b)=>((b.n-Math.min(b.d,b.n))-(a.n-Math.min(a.d,a.n))));
  if(!act.length){ show(false); return; }
  let Q=0,D=0; act.forEach(r=>{ Q+=r.n; D+=Math.min(r.d,r.n); });
  const pct=Q?Math.round(D/Q*100):0, R=Q-D;
  $h('plRing').setAttribute('stroke-dasharray',(pct/100*263.9).toFixed(1)+' 264');
  $h('plPct').textContent=pct+'%';
  $h('plSum').textContent=D+' of '+Q+' questions';
  $h('plRows').innerHTML=act.map(r=>{ const dn=Math.min(r.d,r.n), w=Math.round(dn/r.n*100), done=dn>=r.n;
    return '<div class="pl-r"><div class="pl-r1"><span>'+escH(r.s)+(r.k==='r'?' <em>review '+r.bk+'</em>':'')+(r.beh&&!done?' <em class="b">behind</em>':'')+'</span><span>'+dn+' / '+r.n+'</span></div><div class="pl-bar"><i class="'+(done?'g':(r.beh?'r':''))+'" style="width:'+w+'%"></i></div></div>'; }).join('');
  const sk=rows.filter(r=>r.skip).map(r=>escH(r.s)), nt=$h('plNote');
  nt.style.display=sk.length?'':'none';
  nt.textContent=sk.length?(sk.slice(0,2).join(' and ')+(sk.length>2?' and more':'')+(sk.length===1?' is':' are')+' taking more than their share of your time, so '+(sk.length===1?'it gets':'they get')+' nothing new today.'):'';
  $h('plStart').textContent = R>0 ? 'Start today\u2019s test \u00b7 '+R+' left' : 'Plan done \u00b7 practise more';
  show(true);
}
/* ---- Today's test: choose how many (all, 20, 100 or a number you type) ----
   The plan can hold thousands of questions after a while, so the button first asks how many to do now. With 20 or fewer left it just starts.
   A smaller number is shared between the subjects of today's plan in proportion to what each has left. What is not done stays in today's plan. */
let _tdBusy=false, _tdR=0;
async function plStartToday(){
  if(_tdBusy) return;
  await plSeenLoad();
  const P=plP(); if(!P) return;
  const cov=plCover(), T=plToday(cov,plBalance(P,cov)); let R=0;
  Object.keys(T.q).forEach(s=>{ const q=T.q[s]; if(!P.subs[s]||q.skip||!(q.n>0)) return; const c=T.c[s]||{f:0,r:0}, rem=q.n-(q.k==='r'?c.r:c.f); if(rem>0) R+=rem; });
  if(R<=20){ plStartTodayN(0); return; }
  _tdR=R;
  $h('tdInfo').textContent=R.toLocaleString('en-IN')+' questions are left in today\u2019s plan. How many do you want to do now?';
  $h('tdChoices').innerHTML=[20,100].filter(n=>n<R).map(n=>'<button class="sr-pick" onclick="tdPick('+n+')"><b>'+n+'</b><small>questions</small></button>').join('')
    +'<button class="sr-pick" onclick="tdCustom()"><b>Type</b><small>your number</small></button>'
    +'<button class="sr-pick all" onclick="tdPick(0)"><b>All</b><small>'+R.toLocaleString('en-IN')+' left today</small></button>';
  $h('tdCustomRow').style.display='none';
  $h('tdOverlay').classList.add('open');
}
function tdClose(){ $h('tdOverlay').classList.remove('open'); }
function tdPick(n){ tdClose(); plStartTodayN(n); }
function tdCustom(){ $h('tdCustomRow').style.display='flex'; const i=$h('tdCustomInput'); i.value=''; i.focus(); }
function tdStartCustom(){ const n=parseInt($h('tdCustomInput').value,10); if(!(n>0)){ showToast('Type how many questions first.','info'); return; } tdPick(n>=_tdR?0:n); }
async function plStartTodayN(n){      // n = how many to do now; 0 = everything left today
  if(_tdBusy) return; _tdBusy=true;
  try{
    await plSeenLoad();
    const P=plP(); if(!P) return;
    const cov=plCover(), T=plToday(cov,plBalance(P,cov)), items=[];
    for(const s of Object.keys(T.q)){
      const q=T.q[s]; if(!P.subs[s]||q.skip||!(q.n>0)) continue;
      const c=T.c[s]||{f:0,r:0}, rem=q.n-(q.k==='r'?c.r:c.f); if(rem<=0) continue;
      const bk=q.bk||1;
      const pool=liveBank().filter(x=>(x.subject||'General')===s && plTopicOk(plP(),x) && (q.k==='r' ? (x.flagged&&(x.attemptCount||0)>=1&&(x.attemptCount||0)<=bk) : !((x.attemptCount||0)>0) && !plSeen.has(x.id)));
      if(pool.length) items.push({pool:pool, take:Math.min(rem,pool.length)});
    }
    const total=items.reduce((a,x)=>a+x.take,0);
    if(n>0 && n<total){      // share n between the subjects in proportion to what each has left (largest remainder)
      const ex=items.map(x=>x.take*n/total); items.forEach((x,i)=>{ x.k=Math.floor(ex[i]); x.f=ex[i]-x.k; });
      let left=n-items.reduce((a,x)=>a+x.k,0);
      items.slice().sort((a,b)=>b.f-a.f).forEach(x=>{ if(left>0 && x.k<x.take){ x.k++; left--; } });
      items.forEach(x=>{ x.take=x.k; });
    }
    const d=leanBusy('Choosing questions\u2026'), parts=[];
    try{ for(const x of items){ if(x.take>0) parts.push(...await pickUniqA(x.pool,x.take,true)); } } finally { d(); }
    if(!parts.length){ practiseMore(); return; }
    startPractice(shuffle(parts));
  } finally { _tdBusy=false; }
}
/* ---- Planner screen ---- */
var PL_RANK={overdue:0,behind:1,on:2,open:3,ahead:4,ready:5,wait:6,complete:9};
function plStageName(o){ return o.k===0?'Reading':'Review '+o.k; }
function plRender(){
  const box=$h('plBody'); if(!box) return;
  if(!plHas()){ box.innerHTML=plCalHtml(plEnsure(),[],[])+'<div class="card"><p class="muted" style="margin:0;">No plans yet. Plan a subject, or just use the calendar below for breaks and tests.</p><div class="pl-btns"><button class="primary" onclick="plOpenSetup()">Plan a subject</button><button class="secondary" onclick="plBrkOpen()">Set breaks and off days first</button></div></div>'; plList=[]; return; }
  if(!plSeen){ plSeenLoad().then(()=>{ try{ plRender(); }catch(e){} }); box.innerHTML='<p class="muted">Loading\u2026</p>'; return; }
  const P=plP(), cov=plCover(), bal=plBalance(P,cov), names=Object.keys(P.subs);
  const items=names.map(s=>({s,inf:plInfo(P,s,P.subs[s],cov[s]||plEC())})).filter(x=>x.inf);
  items.sort((x,y)=>(PL_RANK[x.inf.cur?x.inf.cur.status:'complete']-PL_RANK[y.inf.cur?y.inf.cur.status:'complete']));
  plList=items.map(x=>x.s);
  /* build index-87: the Overall reading card is gone; its Plan check lines are in the Plan check pop-up (plChkMaybe) */
  let h=plCalHtml(P,items,names)+plTdHtml(P,cov,bal);   // calendar first, then today's list, then the subject cards
  items.forEach((x,i)=>{ h+=plCardHtml(i,x.s,P.subs[x.s],x.inf,bal); });
  h+=plBalHtml(P,bal,names);   // build index-88: the Days ahead graph (plStripHtml) is no longer shown
  box.innerHTML=h;
}
/* ---- Calendar: month grid and long-term timeline (build index-35). Reads the same blocks as the cards below; breaks and off days live in P.brk and P.off. ---- */
var plVw='m', plYM=null, plSel=null, plSelZ=null, plTSel=null, plBrkType='Rest', plCalNames=[];
var PL_DN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], PL_MN=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function plNav(k){ if(!plYM){ const n=new Date(); plYM=[n.getFullYear(),n.getMonth()+1]; } plYM[1]+=k; if(plYM[1]<1){ plYM[1]=12; plYM[0]--; } if(plYM[1]>12){ plYM[1]=1; plYM[0]++; } plRender(); }
function plPick(d){ plSelOpen(d,d); }
function plPickSub(i){ plTSel=plCalNames[i]; plRender(); }
function plBar(a,z,lane,st,lb){ return '<div class="pl-br" style="left:calc('+(a*100/7)+'% + 1px);width:calc('+((z-a+1)*100/7)+'% - 2px);top:'+(24+lane*17)+'px;'+st+'">'+lb+'</div>'; }
function plWeekHtml(ws,M,cf,blocks,tn,ex,brks,tsts){
  const we=ws+6, used={}; let bars='', mx=1, cells='';
  brks.forEach(b=>{ if(b.z<ws||b.a>we) return; bars+=plBar(Math.max(b.a,ws)-ws,Math.min(b.z,we)-ws,0,'background:rgba(128,128,128,.3);border:1px dashed var(--muted);color:var(--text);',escH(b.n)); });
  blocks.forEach(b=>{
    if(b.z<ws||b.a>we) return;
    const a0=Math.max(b.a,ws)-ws, z0=Math.min(b.z,we)-ws; let L=1;
    while(used[L]&&used[L].some(c=>c>=a0&&c<=z0)) L++;
    used[L]=used[L]||[]; for(let c=a0;c<=z0;c++) used[L].push(c); if(L>mx) mx=L;
    const k=b.o.k, c=b.c, st=k===0?'background:'+c+';color:#fff;':'background:'+c+'26;border:1.5px solid '+c+';color:var(--text);line-height:9px;';
    const lb=(b.o.complete?'\u2713 ':'')+(k===0?'':'R'+k+' ')+escH(b.s);
    let i=a0, lab=false;
    while(i<=z0){
      const p=plInBrk(ws+i,cf); let j=i; while(j<z0&&plInBrk(ws+j+1,cf)===p) j++;
      if(p) bars+='<div class="pl-br" style="left:calc('+(i*100/7)+'% + 1px);width:calc('+((j-i+1)*100/7)+'% - 2px);top:'+(24+L*17+7)+'px;height:0;padding:0;border-top:2px dashed '+c+';"></div>';
      else { bars+=plBar(i,j,L,st,(!lab&&j>i)?lb:''); if(j>i) lab=true; }
      i=j+1;
    }
  });
  for(let i=0;i<7;i++){
    const d=ws+i, dd=new Date(d*864e5), inM=dd.getUTCMonth()===M-1;
    const bg=plInBrk(d,cf)?'rgba(128,128,128,.2)':(cf.off.has(dd.getUTCDay())?'var(--ink-bg)':'');
    const tt=(tsts||[]).find(x=>d>=x.a&&d<=x.z);
    cells+='<div class="pl-cl'+(d===tn?' t':'')+(tt?' tst':'')+((plSel!=null&&d>=plSel&&d<=(plSelZ==null?plSel:plSelZ))?' sel':'')+'" data-d="'+d+'" onclick="plPick('+d+')" style="'+(bg?'background:'+bg+';':'')+(inM?'':'opacity:.45;')+'"><span class="pl-dn">'+dd.getUTCDate()+'</span>'+(tt?'<span class="pl-tg">Test</span>':'')+(d===ex?'<span class="pl-exm">Exam</span>':'')+'</div>';
  }
  return '<div class="pl-wk"><div class="pl-wg" style="height:'+(24+17*(mx+1)+3)+'px">'+cells+'</div>'+bars+'</div>';
}
function plTestRanges(P){ return (P.tst||[]).filter(t=>t&&t.s&&t.e).map(t=>({id:t.id,n:t.n,a:dayStrN(t.s),z:dayStrN(t.e)})).sort((x,y)=>x.a-y.a); }
function plBrkRanges(P){ return (P.brk||[]).filter(b=>b&&b.s&&b.e).map(b=>({n:b.n,a:dayStrN(b.s),z:dayStrN(b.e)})); }
function plMonthHtml(P,cf,blocks,tn,ex){
  if(!plYM){ const n=new Date(); plYM=[n.getFullYear(),n.getMonth()+1]; }
  const Y=plYM[0], M=plYM[1], first=Math.floor(Date.UTC(Y,M-1,1)/864e5), last=Math.floor(Date.UTC(Y,M,1)/864e5)-1, brks=plBrkRanges(P), tsts=plTestRanges(P);
  let ws=first-((plDow(first)+6)%7);   // weeks start on Monday
  let h='<div class="pl-tile"><div class="pl-mn"><b>'+PL_MN[M-1]+' '+Y+'</b><span style="display:flex;gap:6px;"><button class="rd" onclick="plNav(-1)" aria-label="Previous month">\u2039</button><button class="rd" onclick="plNav(1)" aria-label="Next month">\u203a</button></span></div>';
  h+='<div class="pl-wd">'+['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(x=>'<span>'+x+'</span>').join('')+'</div>';
  for(;ws<=last;ws+=7) h+=plWeekHtml(ws,M,cf,blocks,tn,ex,brks,tsts);
  h+='</div>';
  return h;
}
function plDayHtml(P,cf,blocks,tn,ex){
  const d=plSel==null?tn:plSel, dw=plDow(d);
  const bk=(P.brk||[]).find(b=>b&&b.s&&b.e&&d>=dayStrN(b.s)&&d<=dayStrN(b.e));
  const here=blocks.filter(b=>d>=b.a&&d<=b.z); let s2='';
  if(bk) s2='<div>'+escH(bk.n)+': a break, so no questions are planned.</div>';
  else if(cf.off.has(dw)) s2='<div>Weekly off day: no questions are planned.</div>';
  else if(here.length) s2=here.map(b=>{ const o=b.o, n=plStudyCount(b.a,d,cf), b0=o.k===0?Math.min(o.b.b0||0,o.T):0, per=Math.ceil(Math.max(1,o.T-b0)/Math.max(1,o.total));
    return '<div><span style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:'+b.c+';"></span>'+escH(b.s)+' \u00b7 '+plStageName(o)+' \u00b7 day '+n+' of '+o.total+' \u00b7 about '+fmtN(per)+' questions</div>'; }).join('');
  else s2='<div>Nothing is planned for this day.</div>';
  const td=plTestRanges(P).filter(x=>d>=x.a&&d<=x.z);
  if(td.length) s2='<div class="pl-tdl">Test day: '+td.map(x=>escH(x.n||'Test')).join(', ')+'</div>'+s2;
  if(d===ex) s2+='<div style="color:var(--red);font-weight:600;">Your exam day.</div>';
  return '<div class="pl-det"><b>'+PL_DN[dw]+' '+plFmt(plDS(d))+'</b>'+s2+'</div>';
}
function plCalHtml(P,items,names){
  plCalNames=names;
  const cf=plCfg(P), tn=dayStrN(localDayStr()), blocks=[];
  items.forEach(x=>x.inf.bl.forEach(o=>{ if(o.s&&o.e) blocks.push({s:x.s,o:o,a:dayStrN(o.s),z:dayStrN(o.e),c:plCol(P,x.s)}); }));
  blocks.sort((x,y)=>x.a-y.a||x.o.k-y.o.k);
  const ex=(settings.examDate&&/^\d{4}-\d\d-\d\d$/.test(settings.examDate))?dayStrN(settings.examDate):null;
  let end=0; blocks.forEach(b=>{ if(!b.o.complete&&b.z>end) end=b.z; });
  let h='<div class="card pl-card"><div class="pl-calh"><b style="flex:1;align-self:center;">Calendar</b></div>';
  const nt=plTestRanges(P).find(x=>x.z>=tn);
  if(nt){ const dl=Math.max(0,nt.a-tn), cur=nt.a<=tn; h+='<div class="pl-tnext"><span class="pl-tg" style="margin:0;">Test</span><span><b>'+escH(nt.n||'Test')+'</b> \u00b7 '+(cur?'today':plFmt(plDS(nt.a))+' \u00b7 in '+dl+' day'+(dl===1?'':'s'))+'</span></div>'; }
  if(end){
    const sp=ex!=null?ex-end:null;
    if(sp==null) h+='<div class="pl-sub" style="margin:0 0 10px;">Plan runs to '+plFmt(plDS(end))+'</div>';
    else h+='<div class="'+(sp<0?'pl-warn':'pl-ok')+'" style="margin-bottom:10px;">Plan runs to '+plFmt(plDS(end))+' \u00b7 exam '+plFmt(settings.examDate)+' \u00b7 '+(sp>=0?sp+' day'+(sp===1?'':'s')+' spare':'short by '+(-sp)+' day'+(sp===-1?'':'s')+'. Add fewer breaks or raise your daily goal.')+'</div>';
  }
  h+=plMonthHtml(P,cf,blocks,tn,ex);   // build index-87: the selected-day box (plDayHtml) is no longer shown; tapping a day still opens its sheet
  return h+'</div>';
}

/* ---- Pick days on the calendar: tap a day, or press and hold then drag. The sheet offers Break or a subject. ---- */
function plSelRange(){ const a=plSel, z=plSelZ==null?plSel:plSelZ; return [Math.min(a,z),Math.max(a,z)]; }
function plSelLabel(){ const r=plSelRange(), n=r[1]-r[0]+1; return (r[0]===r[1]?plFmt(plDS(r[0])):plFmt(plDS(r[0]))+' to '+plFmt(plDS(r[1])))+' \u00b7 '+n+' day'+(n===1?'':'s'); }
function plSelOpen(a,z){
  const P=plP(); if(!P) return;
  plSel=Math.min(a,z); plSelZ=Math.max(a,z);
  $h('plSelTitle').textContent=plSelLabel();
  const r=plSelRange(), f=plDS(r[0]), t=plDS(r[1]), cols=Object.keys(P.subs);
  const over=(P.brk||[]).filter(b=>b&&b.s&&b.e&&b.s<=t&&b.e>=f), tover=(P.tst||[]).filter(b=>b&&b.s&&b.e&&b.s<=t&&b.e>=f), dn=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'], dw=plDow(r[0]), offOn=(r[0]===r[1])&&new Set(P.off||[]).has(dw);
  $h('plSelPick').innerHTML='<button class="primary" onclick="plSelBreak(\'Break\')">Break</button>'
    +'<button class="secondary" style="border-color:var(--orange);color:var(--orange);" onclick="plSelTest()">Test day</button>'
    +'<input id="plSelTn" type="text" maxlength="40" placeholder="Test name (optional)" autocomplete="off" style="flex:1 1 100%;font-size:16px;padding:9px 12px;border:1px solid var(--border);border-radius:12px;background:var(--card);color:var(--text);">'
    +cols.map(n=>'<button class="secondary" style="border-color:'+plCol(P,n)+';" onclick="plSelSub(\''+escH(n).replace(/'/g,'\\\'')+'\')">'+escH(n)+'</button>').join('')
    +'<button class="secondary" style="border-style:dashed;" onclick="plSelClose();plOpenSetup()">New subject</button>'
    +(r[0]===r[1]?'<button class="secondary" style="flex:1 1 100%;" onclick="plSelWeekly('+dw+')">'+(offOn?'Remove: every ':'Every ')+dn[dw]+' off</button>':'')
    +over.map(b=>'<div class="pl-ovr" style="flex:1 1 100%;"><div><b>'+escH(b.n)+'</b><small>'+plFmt(b.s)+(b.e!==b.s?' to '+plFmt(b.e):'')+'</small></div><button class="secondary sm" onclick="plSelRemove(\''+escH(b.id)+'\')">Remove</button></div>').join('')
    +tover.map(b=>'<div class="pl-ovr" style="flex:1 1 100%;"><div><b>'+escH(b.n||'Test')+'</b><small>Test day \u00b7 '+plFmt(b.s)+(b.e!==b.s?' to '+plFmt(b.e):'')+'</small></div><button class="secondary sm" onclick="plTestDel(\''+escH(b.id)+'\')">Remove</button></div>').join('');
  $h('plSelOverlay').classList.add('open');
  plRender();
}
/* Test days (build index-57): P.tst = [{id,n,s,e}]. Only marked and highlighted; a test day is still a study day, so the plan, quotas and dates never move. */
function plSelTest(){
  const r=plSelRange(), f=plDS(r[0]), t=plDS(r[1]), el=$h('plSelTn'), nm=((el&&el.value)||'').trim().slice(0,40)||'Test';
  const P=plEnsure(); P.tst=(P.tst||[]).concat([{id:'t'+Date.now().toString(36)+Math.random().toString(36).slice(2,5),n:nm,s:f,e:t}]);
  persistSettings();
  $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plRender();
  showToast('Test day saved: '+plFmt(f)+(f!==t?' to '+plFmt(t):''),'info');
}
function plTestDel(id){
  const P=plEnsure(); P.tst=(P.tst||[]).filter(x=>x.id!==id);
  persistSettings();
  $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plRender();
  showToast('Test day removed','info');
}
function plSelRemove(id){ $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plBrkDel(id); }
function plSelWeekly(dw){ $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plOffToggle(dw); }
function plSelClose(){ $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plRender(); }
function plSelBreak(nm){
  const r=plSelRange(), f=plDS(r[0]), t=plDS(r[1]);
  const n=plBrkApply(Q=>{ Q.brk=(Q.brk||[]).concat([{id:'b'+Date.now().toString(36)+Math.random().toString(36).slice(2,5),n:nm||'Break',s:f,e:t}]); });
  $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plRender();
  showToast(n?(nm||'Break')+' saved. '+n+' plan block'+(n>1?'s':'')+' moved.':(nm||'Break')+' saved','info');
}
function plSelSub(name){
  const P=plP(), pl=P&&P.subs[name]; if(!pl) return;
  const r=plSelRange(), f=plDS(r[0]), t=plDS(r[1]);
  pl.blocks=pl.blocks||[];
  let b=pl.blocks.find(x=>x.t==='r');
  if(b){ b.s=f; b.e=t; } else { pl.blocks.unshift({t:'r',s:f,e:t,from:'',to:'',done:null}); }
  P.today=null; persistSettings();
  $h('plSelOverlay').classList.remove('open'); plSel=null; plSelZ=null; plRender(); try{ renderHome(); }catch(e){}
  showToast(name+': '+plFmt(f)+(f!==t?' to '+plFmt(t):''),'info');
}
var plDrag=null;
function plCellAt(x,y){ const el=document.elementFromPoint(x,y), c=el&&el.closest?el.closest('#plBody .pl-cl[data-d]'):null; return c?+c.dataset.d:null; }
function plPaint(a,z){
  const lo=Math.min(a,z), hi=Math.max(a,z);
  document.querySelectorAll('#plBody .pl-cl[data-d]').forEach(c=>{ const d=+c.dataset.d; c.classList.toggle('sel',d>=lo&&d<=hi); });
}
document.addEventListener('touchstart',function(e){
  const c=e.target.closest&&e.target.closest('#plBody .pl-cl[data-d]'); if(!c||e.touches.length!==1) return;
  const t=e.touches[0], d=+c.dataset.d; if(plDrag) clearTimeout(plDrag.timer);
  const g={a:d,z:d,x:t.clientX,y:t.clientY,on:false}; plDrag=g;
  g.timer=setTimeout(function(){ if(plDrag===g){ g.on=true; plPaint(g.a,g.z); try{ navigator.vibrate&&navigator.vibrate(15); }catch(_){} } },350);
},{passive:true});
document.addEventListener('touchmove',function(e){
  const g=plDrag; if(!g) return; const t=e.touches[0];
  if(!g.on){ if(Math.abs(t.clientX-g.x)>8||Math.abs(t.clientY-g.y)>8){ clearTimeout(g.timer); plDrag=null; } return; }
  e.preventDefault(); const d=plCellAt(t.clientX,t.clientY); if(d!=null&&d!==g.z){ g.z=d; plPaint(g.a,d); }
},{passive:false});
function plTouchEnd(e){
  const g=plDrag; if(!g) return; clearTimeout(g.timer); plDrag=null;
  if(g.on){ if(e.cancelable) e.preventDefault(); if(e.type==='touchend') plSelOpen(g.a,g.z); else plPaint(-1,-1); }
}
document.addEventListener('touchend',plTouchEnd,{passive:false});
document.addEventListener('touchcancel',plTouchEnd,{passive:false});
document.addEventListener('contextmenu',function(e){ if(plDrag&&plDrag.on) e.preventDefault(); });
/* mouse: press on a day and drag to another day */
document.addEventListener('mousedown',function(e){
  if(e.button!==0) return; const c=e.target.closest&&e.target.closest('#plBody .pl-cl[data-d]'); if(!c) return;
  const d=+c.dataset.d; plDrag={a:d,z:d,mouse:true,on:false};
});
document.addEventListener('mousemove',function(e){
  const g=plDrag; if(!g||!g.mouse) return; const d=plCellAt(e.clientX,e.clientY);
  if(d!=null&&d!==g.z){ g.z=d; g.on=true; plPaint(g.a,d); }
});
document.addEventListener('mouseup',function(){
  const g=plDrag; if(!g||!g.mouse) return; plDrag=null;
  if(g.on&&g.a!==g.z) plSelOpen(g.a,g.z);
});

/* ---- Behind your plan: shown once a day, on the first open of that day (build index-48: it looks at questions done against where you should be, not at days used) ---- */
function plOverList(){
  const P=plP(); if(!P||!plHas()) return [];
  const cov=plCover(), out=[];
  Object.keys(P.subs).forEach(x=>{
    const inf=plInfo(P,x,P.subs[x],cov[x]||plEC()), cur=inf&&inf.cur;
    if(!cur||(cur.status!=='behind'&&cur.status!=='overdue')) return;
    const b=plBehindBy(cur);
    out.push({s:x,q:b.q,days:b.days,od:cur.status==='overdue',e:cur.e,should:cur.status==='overdue'?cur.T:Math.round(cur.exp||0),dn:cur.dn,sh:plShiftDays(P,cur)});
  });
  return out;
}
function plOverShow(L){
  const P=plP(), cov=plCover(), items=P?Object.keys(P.subs).map(s=>({s,inf:plInfo(P,s,P.subs[s],cov[s]||plEC())})).filter(x=>x.inf):[], m=P?plMissed(P,items):{miss:0,tot:0};
  $h('plOverTitle').textContent=L.length===1?(L[0].s+' is behind'):(L.length+' subjects are behind');
  $h('plOverBody').innerHTML=(m.miss?'<div class="pl-warn" style="margin-bottom:8px;">You missed your daily target on '+m.miss+' of the last '+m.tot+' study day'+(m.tot===1?'':'s')+'.</div>':'')
    +L.map(o=>'<div class="pl-ovr"><div><b>'+escH(o.s)+'</b> \u00b7 '+(o.od?'past its planned end':fmtN(o.q)+' question'+(o.q===1?'':'s')+' behind')+'<small>'+(o.od?'Planned end was '+plFmt(o.e)+', '+fmtN(o.q)+' question'+(o.q===1?'':'s')+' still to go':'Done '+fmtN(o.dn)+', should be at '+fmtN(o.should)+(o.days?' \u00b7 about '+o.days+' day'+(o.days===1?'':'s')+' of work':''))+'</small></div>'+(o.sh>=1?'<button class="primary sm" onclick="plOverShift(\''+escH(o.s).replace(/'/g,"\\'")+'\')">Shift plan</button>':'')+'</div>').join('');
  $h('plOverOverlay').classList.add('open');
}
function plOverClose(next){ $h('plOverOverlay').classList.remove('open'); if(next!==false) setTimeout(wyMaybe,250); }   // the mistakes sheet, if due, follows once this one is closed
function plOverShift(name){ plOverClose(false); plList=[name]; plShift(0); }
/* Start-up notices (build index-58): "Behind your plan" first, then "Revise your mistakes". Never two at once and never on top of another sheet:
   noticeOpen() says whether one is showing; noticeRun() runs as soon as the app has loaded (end of initApp), tries again while something else is open, and on returning to the app. */
function noticeOpen(){ return !!(document.getElementById('plLoOverlay').classList.contains('open') || document.getElementById('plChkOverlay').classList.contains('open') || document.getElementById('plOverOverlay').classList.contains('open') || document.getElementById('wyOverlay').classList.contains('open') || document.getElementById('keysIntro') || document.getElementById('resumeBox')); }
function plOverMaybe(){      // resolves true when the Behind sheet was shown
  try{
    const td=localDayStr(); if(localStorage.getItem('gc_overday')===td) return Promise.resolve(false);
    if(session&&!session.done&&document.body.classList.contains('t-run')) return Promise.resolve(false);
    if(!plHas() || noticeOpen()) return Promise.resolve(false);
    return plSeenLoad().then(()=>{ if(noticeOpen()) return false; const L=plOverList(); if(!L.length) return false; try{ localStorage.setItem('gc_overday',td); }catch(e){} plOverShow(L); return true; }).catch(()=>false);
  }catch(e){ console.warn(e); return Promise.resolve(false); }
}
let _ntBusy=false, _ntTry=0;
/* Plan check pop-up (build index-87): opens first on every fresh start of the app, and once more the first time the app is opened after 3 pm
   (once a day; coming back to the app counts as opening it). It holds the lines that used to sit in the Overall reading card. The cross closes it. */
let _chkDone=false;
function plChk3Due(){ try{ return new Date().getHours()>=15 && localStorage.getItem('gc_chk5')!==localDayStr(); }catch(e){ return false; } }   // the first open after 3 pm, once a day (switching back to the app counts as opening it)
function plChkBuild(){ const P=plP(); if(!P||!plHas()) return ''; const cov=plCover(); const items=Object.keys(P.subs).map(s=>({s,inf:plInfo(P,s,P.subs[s],cov[s]||plEC())})).filter(x=>x.inf); return plCheckMsg(P,items); }
function plChkClose(){ $h('plChkOverlay').classList.remove('open'); setTimeout(()=>{ _ntTry=0; noticeRun(); },250); }
function plChkMaybe(){      // resolves true when the pop-up was shown
  try{
    if(session&&!session.done&&document.body.classList.contains('t-run')) return Promise.resolve(false);
    if(!plHas()||noticeOpen()) return Promise.resolve(false);
    return plSeenLoad().then(()=>{ if(noticeOpen()) return false; const h=plChkBuild(); if(!h) return false; $h('plChkBody').innerHTML=h; $h('plChkOverlay').classList.add('open'); _chkDone=true; if(new Date().getHours()>=15){ try{ localStorage.setItem('gc_chk5',localDayStr()); }catch(e){} } return true; }).catch(()=>false);
  }catch(e){ return Promise.resolve(false); }
}
/* build index-87: before any start-up notice looks at the plan or at yesterday's mistakes, the latest results are fetched from the account (up to 5 seconds; offline it carries on as before).
   Before, a phone that had been in the background showed mistakes that were already solved on another device. */
async function plFreshPull(){ try{ if(!dbNS||!syncAccount) return; if(session&&!session.done) return; if(Date.now()-_lastCloudLoad<15000) return; await Promise.race([refreshFromCloud(false), new Promise(r=>setTimeout(r,5000))]); }catch(e){} }
async function noticeRun(){
  if(_ntBusy) return; _ntBusy=true;
  try{
    if(!bank.length) return;                                    // questions not loaded yet
    if(noticeOpen()){ if(++_ntTry<=60) setTimeout(noticeRun,1000); return; }   // something else is open: look again in a second
    await plFreshPull(); if(noticeOpen()) return;
    if((!_chkDone||plChk3Due()) && await plChkMaybe()) return;   // Plan check first (fresh start, and the first open after 3 pm); its cross brings the next notice
    let shown=await plLoMaybe(); if(!shown) shown=await plOverMaybe();
    if(!shown) wyMaybe();
  }catch(e){ console.warn(e); } finally{ _ntBusy=false; }
}
setTimeout(noticeRun,5000);                                      // safety net; the normal start is at the end of initApp
document.addEventListener('visibilitychange',()=>{ if(!document.hidden){ _ntTry=0; setTimeout(noticeRun,500); } });
/* ---- Last day's mistakes: shown once a day, on the first open of that day, with Dismiss and Give test ----
   Mistakes of the most recent earlier day = questions last answered on that day whose last answer was wrong (right-in-a-row 0, wrong count above 0).
   Nothing is stored or changed except the on/off switch (Profile > Revision method, settings.wyOn, default on) and a device-only day marker (localStorage gc_wyday).
   Give test is an ordinary revision test ('review' mode): practice mode, and recall first whenever the Recall first setting is on. */
let _wyList=[], _wyDay='';
function wyOn(){ return !(settings && settings.wyOn===false); }
function setWyOn(on){ settings.wyOn=!!on; persistSettings(); }
function wyList(){
  const td=localDayStr(), by=new Map(); let best='';
  liveBank().forEach(q=>{
    if(!q.ls || !((q.wc||0)>0) || (q.rs||0)!==0) return;
    const d=localDayStr(new Date(q.ls)); if(d>=td) return;           // only days before today
    if(!by.has(d)) by.set(d,[]); by.get(d).push(q); if(d>best) best=d;
  });
  if(!best) return {day:'',list:[]};
  let L=by.get(best); try{ L=uniqQs(L); }catch(e){}
  return {day:best,list:L};
}
function wyShow(day,L){
  _wyList=L; _wyDay=day;
  const when = day===srAdd(localDayStr(),-1) ? 'yesterday' : 'on '+new Date(day+'T00:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short'});
  $h('wyBody').textContent='You got '+L.length+' question'+(L.length===1?'':'s')+' wrong '+when+'. Practise '+(L.length===1?'it':'them')+' now?';
  $h('wyOverlay').classList.add('open');
}
function wyClose(){ $h('wyOverlay').classList.remove('open'); setTimeout(plOverMaybe,300); }   // if the Behind sheet has not been shown today, it comes now
function wyGo(){
  wyClose();
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  const ids=new Set(_wyList.map(q=>q.id));   // build index-87: only what is still wrong now (another device may have solved some)
  const L=liveBank().filter(q=>ids.has(q.id)&&!q.arch&&(q.wc||0)>0&&(q.rs||0)===0);
  if(!L.length){ showToast('Nothing to practise.','info'); return; }
  testMode='practice'; try{ setTestMode('practice'); }catch(e){}
  const _ml=shuffle(L.slice()); _maskForceSrc=_ml;   // mistakes test: recall first
  switchTab('test'); beginSession(_ml,'review');
}
function wyMaybe(){
  try{
    if(!wyOn()) return;
    const td=localDayStr(); if(localStorage.getItem('gc_wyday')===td) return;
    if(!bank.length) return;                                                          // questions not loaded yet: try again later
    if(session&&!session.done) return;
    if(document.body.classList.contains('t-run')) return;
    if(noticeOpen()) return;   // never on top of another notice
    const r=wyList();
    try{ localStorage.setItem('gc_wyday',td); }catch(e){}
    if(r.list.length) wyShow(r.day,r.list);
  }catch(e){ console.warn(e); }
}
[6500,15000,40000].forEach(t=>setTimeout(noticeRun,t));
try{
  const _ti=document.getElementById('testIdle');
  if(_ti) _ti.addEventListener('click',e=>{ if(e.target.closest && e.target.closest('.modebtn') && !e.target.closest('#rdBox')) setupPanelsClose(); });   // Practice, Exam, Test series / PYQ / Combined
  const _qc=document.getElementById('qCount'); if(_qc) _qc.addEventListener('focus',()=>setupPanelsClose());
}catch(e){ console.warn(e); }
/* (the visibility check for both sheets is noticeRun, above) */
/* ---- Breaks sheet ---- */
function plBrkOpen(d){
  plEnsure();
  $h('plBrkN').value=''; $h('plBrkF').value=d?plDS(d):''; $h('plBrkT').value=d?plDS(d):''; plBrkErr('');
  plBrkDraw(); $h('plBrkOverlay').classList.add('open');
}
function plBrkClose(){ $h('plBrkOverlay').classList.remove('open'); }
function plBrkErr(t){ const e=$h("plBrkErrBox"); if(e) e.textContent=t||''; }
function plBrkDraw(){
  const P=plP(); if(!P) return; const off=new Set(P.off||[]);
  $h('plOffChips').innerHTML=[[1,'Mon'],[2,'Tue'],[3,'Wed'],[4,'Thu'],[5,'Fri'],[6,'Sat'],[0,'Sun']].map(a=>'<button class="'+(off.has(a[0])?'on':'')+'" onclick="plOffToggle('+a[0]+')">'+a[1]+'</button>').join('');
  const L=(P.brk||[]).filter(b=>b&&b.s&&b.e).slice().sort((a,b)=>a.s<b.s?-1:(a.s>b.s?1:0));
  $h("plBrkListBox").innerHTML=L.length?L.map(b=>'<div class="pl-srow" style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><span><b>'+escH(b.n)+'</b><br><small style="color:var(--muted)">'+plFmt(b.s)+(b.e!==b.s?' to '+plFmt(b.e):'')+'</small></span><button class="pl-ed" onclick="plBrkDel(\''+escH(b.id)+'\')">Remove</button></div>').join(''):'<p class="pl-note" style="margin:0 0 6px;">No breaks yet.</p>';
  $h('plBrkTypes').innerHTML=['Rest','Travel','Exam','Festival','Illness'].map(t=>'<button class="'+(plBrkType===t?'on':'')+'" onclick="plBrkType=\''+t+'\';plBrkDraw()">'+t+'</button>').join('');
}
/* One change to breaks or off days: apply it, then (if ticked) slide the plan so each block keeps its study days. */
function plBrkApply(mut){
  const P=plEnsure(), old=plCfg(P), mv=!$h('plBrkMove')||$h('plBrkMove').checked;
  mut(P);
  const n=(mv&&plHas())?plReflow(P,old,plCfg(P)):0;
  P.today=null; persistSettings(); plBrkDraw(); plRender();
  try{ renderHome(); }catch(e){}
  return n;
}
function plOffToggle(dw){
  const P=plEnsure(), off=new Set(P.off||[]);
  if(!off.has(dw)&&off.size>=6){ showToast('Keep at least one study day in the week.','warn'); return; }
  const n=plBrkApply(Q=>{ const o=new Set(Q.off||[]); if(o.has(dw)) o.delete(dw); else o.add(dw); Q.off=Array.from(o).sort(); });
  if(n) showToast(n+' plan block'+(n>1?'s':'')+' moved.','info');
}
function plBrkAdd(){
  const f=$h('plBrkF').value, t=$h('plBrkT').value;
  if(!f||!t){ plBrkErr('Pick both dates.'); return; }
  if(dayStrN(t)<dayStrN(f)){ plBrkErr('The end date is before the start.'); return; }
  const P=plEnsure(), cf=plCfg(P), nm=($h('plBrkN').value||'').trim()||plBrkType;
  const n=plBrkApply(Q=>{ Q.brk=(Q.brk||[]).concat([{id:'b'+Date.now().toString(36)+Math.random().toString(36).slice(2,5),n:nm.slice(0,40),s:f,e:t}]); });
  $h('plBrkN').value=''; $h('plBrkF').value=''; $h('plBrkT').value=''; plBrkErr('');
  showToast(n?'Break saved. '+n+' plan block'+(n>1?'s':'')+' moved.':'Break saved','info');
}
function plBrkDel(id){
  const n=plBrkApply(Q=>{ Q.brk=(Q.brk||[]).filter(b=>b.id!==id); });
  showToast(n?'Break removed. '+n+' plan block'+(n>1?'s':'')+' moved.':'Break removed','info');
}
/* Plan check (build index-48, replaces "Days given"): questions DONE against where you SHOULD be today, per subject, plus missed days and how far the plan was shifted.
   Days practised is not used any more: a day with 3 questions used to count like a full day. */
function plBehindBy(cur){
  const b0=cur.k===0?Math.min(cur.b.b0||0,cur.T):0, per=cur.total?Math.max(1,Math.ceil(Math.max(1,cur.T-b0)/cur.total)):0;
  const q=cur.status==='overdue'?Math.max(1,cur.rem):Math.max(1,Math.ceil((cur.exp||0)-cur.dn));
  return {q:q,per:per,days:per?Math.max(1,Math.ceil(q/per)):0};
}
/* Plan check, merged into the Overall reading card and the subject cards (build index-50): the per-subject bars and lines now live on each subject card (plDoneTxt); this keeps only the summary lines. */
function plShouldAt(cur){ return cur.status==='overdue'||cur.status==='ready'?cur.T:Math.round(cur.exp||0); }
function plDoneTxt(cur){
  if(!cur||cur.status==='wait'||!cur.total) return '';
  const dn=cur.dn, should=plShouldAt(cur);
  if(cur.status==='overdue') return 'The planned end ('+plFmt(cur.e)+') has passed. '+fmtN(cur.rem)+' question'+(cur.rem===1?'':'s')+' to go.';
  if(cur.status==='behind'){ const b=plBehindBy(cur); return 'Done '+fmtN(dn)+', should be at '+fmtN(should)+'. '+fmtN(b.q)+' question'+(b.q===1?'':'s')+' behind'+(b.days?' (about '+b.days+' day'+(b.days===1?'':'s')+' of work)':'')+'.'; }
  if(cur.status==='ready') return 'You have covered '+PL_PASS+'% or more.';
  return 'Done '+fmtN(dn)+', should be at about '+fmtN(should)+' by now.';
}
function plCheckMsg(P,items){
  const beh=[]; let any=false;
  items.forEach(x=>{ const cur=x.inf.cur; if(!cur||cur.status==='wait'||!cur.total) return; any=true;
    if(cur.status==='behind'||cur.status==='overdue') beh.push({s:x.s,b:plBehindBy(cur),od:cur.status==='overdue'}); });
  if(!any) return '';
  let msg='';
  if(beh.length){ const f=beh[0]; msg='<div class="pl-warn" style="margin-top:10px;">'+escH(f.s)+(f.od?' is past its planned end.':' is '+fmtN(f.b.q)+' question'+(f.b.q===1?'':'s')+' behind'+(f.b.days?' (about '+f.b.days+' day'+(f.b.days===1?'':'s')+' of work).':'.'))+(beh.length>1?' '+(beh.length-1)+' more subject'+(beh.length>2?'s are':' is')+' behind too.':'')+'</div>'; }
  else msg='<div class="pl-ok" style="margin-top:10px;">You are on track in every subject.</div>';
  const m=plMissed(P,items);
  if(m.tot>0) msg+='<div class="'+(m.miss?'pl-warn':'pl-ok')+'" style="margin-top:8px;">'+(m.miss?'You missed your daily target on '+m.miss+' of the last '+m.tot+' study day'+(m.tot===1?'':'s')+'.':'You reached your daily target on every one of the last '+m.tot+' study day'+(m.tot===1?'':'s')+'.')+'</div>';
  if(P.shd>0) msg+='<div class="pl-cap" style="margin-top:8px;"><span>You have shifted this plan '+P.shd+' day'+(P.shd===1?'':'s')+' later so far.</span></div>';
  return msg;
}
/* Next 14 days: planned questions per day against the daily goal (red = above it) */
function plStripHtml(P,cov,names){
  const B=plBud(), m=plLoad(P,cov,null), tn=dayStrN(localDayStr()), H=76;
  let mx=B*1.25; for(let d=tn;d<tn+14;d++) if(m[d]&&m[d].tot>mx) mx=m[d].tot;
  let cols='', lab='', used={}, any=false;
  for(let d=tn;d<tn+14;d++){
    const c=m[d], over=!!c&&c.tot>B*1.05; let seg='';
    if(c){ any=true; Object.keys(c.by).forEach(s=>{ used[s]=1; const ix=names.indexOf(s), hp=Math.max(2,Math.round(c.by[s]/mx*H)); seg+='<i style="height:'+hp+'px;background:'+plCol(P,s)+(over?';opacity:.85':'')+'"></i>'; }); }
    cols+='<div class="pl-day">'+seg+'</div>';
    const dt=new Date(d*864e5);
    lab+='<span class="'+(d===tn?'t':'')+(over?' o':'')+'">'+dt.getUTCDate()+'</span>';
  }
  const leg=Object.keys(used).map(s=>'<span><b style="background:'+plCol(P,s)+'"></b>'+escH(s)+'</span>').join('');
  return '<div class="card pl-card"><div class="pl-row1"><b>Days ahead</b></div>'
    +'<div class="pl-sub" style="margin:2px 0 0;">Daily goal '+fmtN(B)+'</div>'
    +(any?'<div class="pl-days">'+cols+'<div class="pl-bud" style="bottom:'+Math.round(B/mx*H)+'px"></div></div><div class="pl-dl">'+lab+'</div><div class="pl-leg">'+leg+'</div>'
        :'<p class="pl-note">Nothing scheduled.</p>')+'</div>';
}
function plBalHtml(P,bal,names){
  if(!bal.ok) return '';
  const subs=names.filter(s=>bal.share[s]!=null).sort((a,b)=>bal.share[b]-bal.share[a]);
  const over=subs.filter(s=>bal.flag[s]==='over'), low=subs.filter(s=>bal.flag[s]==='low'), run=subs.filter(s=>bal.over[s]>=1);
  const mx=Math.max.apply(null,subs.map(s=>Math.max(bal.share[s],bal.plan[s]||0)))*1.1||1;
  let h='<div class="card pl-card"><div class="pl-row1"><b>Time balance</b><span class="pl-sub" style="margin:0;">last 14 days</span></div>';
  const msgs=[];
  if(over.length) msgs.push(escH(over[0])+' has '+Math.round(bal.share[over[0]]*100)+'% of your time. Your plan gave it '+Math.round((bal.plan[over[0]]||0)*100)+'%.'+(bal.waiting?' '+bal.waiting+' subject'+(bal.waiting>1?'s are':' is')+' still waiting.':''));
  if(run.length) msgs.push(escH(run[0])+' is '+bal.over[run[0]]+' day'+(bal.over[run[0]]>1?'s':'')+' past its planned end.');
  if(!over.length&&low.length) msgs.push(escH(low[0])+' is getting '+Math.round(bal.share[low[0]]*100)+'% of your time. Your plan gave it '+Math.round((bal.plan[low[0]]||0)*100)+'%.');
  if(msgs.length) h+=msgs.map(t=>'<div class="pl-warn" style="margin-top:10px;">'+t+'</div>').join('');
  else h+='<div class="pl-ok" style="margin-top:10px;">Your time is following your plan.</div>';
  h+=subs.map(s=>{ const cl=bal.flag[s]==='over'?'y':(bal.flag[s]==='low'?'r':'g'); return '<div class="pl-b"><span class="pl-bn">'+escH(s)+'</span><span class="pl-bt"><i class="'+cl+'" style="width:'+(bal.share[s]/mx*100).toFixed(1)+'%"></i><u style="left:'+((bal.plan[s]||0)/mx*100).toFixed(1)+'%"></u></span><span class="pl-bv">'+Math.round(bal.share[s]*100)+'%</span></div>'; }).join('');
  h+='</div>';
  return h;
}
function plPlanned(inf,pl){ return !!(pl.blocks&&pl.blocks.length); }
function plTopicRows(s,pl){
  const S=plSeen||new Set(), T={}, ord=[];
  liveBank().forEach(q=>{ if((q.subject||'General')!==s) return; const t=q.topic||'General'; if(pl.topics&&pl.topics.length&&pl.topics.indexOf(t)<0) return; let o=T[t]; if(!o){ o=T[t]={t:t,n:0,c:0}; ord.push(o); } o.n++; if((q.attemptCount||0)>0||S.has(q.id)) o.c++; });
  return ord;
}
function plTopicPathHtml(s,pl){
  const rows=plTopicRows(s,pl); if(rows.length<2) return '';
  let here=-1; rows.forEach((o,k)=>{ o.done=o.c*100>=o.n*PL_PASS; if(here<0&&!o.done) here=k; });
  const li=rows.slice(0,6).map((o,k)=>{ const st=o.done?'d':(k===here?'h':''), tx=o.done?'Done':(k===here?'You are here \u00b7 ':'')+(o.c?fmtN(o.c)+' of '+fmtN(o.n):'Next \u00b7 '+fmtN(o.n)+' questions');
    return '<div class="pl-tp '+st+'"><i></i><span>'+escH(o.t)+'</span><small>'+tx+'</small></div>'; }).join('');
  return '<div class="pl-path">'+li+(rows.length>6?'<div class="pl-cap"><span>+ '+(rows.length-6)+' more topics</span></div>':'')+'</div>';
}
function plCardHtml(i,s,pl,inf,bal){
  const chip=(t,c)=>'<span class="pl-chip '+c+'">'+t+'</span>';
  const nm=escH(s), cur=inf.cur, stg=inf.stg;
  let head, line, pct, mk=null, bad=false;
  if(!cur){ head=chip('Complete','g'); line='Reading and every planned review are done'; pct=100; }
  else {
    pct=cur.pct; bad=cur.status==='behind'||cur.status==='overdue';
    const lab={wait:cur.blocked?'After reading':'Starts '+plFmt(cur.s),ready:'Ready \u00b7 '+pct+'%',ahead:'Ahead',on:'On track',behind:'Behind',overdue:'Overdue',open:'In progress'}[cur.status];
    head=chip(lab,bad?'r':(cur.status==='open'?'n':(cur.status==='wait'?'y':'g')));
    line=plStageName(cur)+' \u00b7 '+fmtN(cur.dn)+' of '+fmtN(cur.pool)+(cur.s&&cur.e?' \u00b7 '+(cur.s.slice(0,7)===cur.e.slice(0,7)?(+cur.s.slice(8,10))+' to '+(+cur.e.slice(8,10))+' '+PL_MN[+cur.e.slice(5,7)-1]:plFmt(cur.s)+' to '+plFmt(cur.e)):'');
    if(cur.exp!=null&&cur.pool) mk=Math.min(100,cur.exp/cur.pool*100);
  }
  /* Simplified tile (build index-59): ONE bar for the stage you are on, one main button. Everything else (mark as done, add review, edit dates, shift, undo) sits in the 3-dot menu. */
  const rdo=inf.bl.find(x=>x.k===0), nextK=[1,2,3].find(k=>!inf.bl.find(x=>x.k===k)), nRev=inf.bl.filter(o=>o.k>0).length;
  const mi=[], add=(t,fn)=>mi.push('<button type="button" class="pl-mi" onclick="plMenuClose();'+fn+'">'+t+'</button>');
  if(rdo&&!(rdo.auto&&!rdo.b.done)) add(rdo.complete?'Undo reading done':'Mark reading as done','plTickRead('+i+')');
  if(cur&&cur.k>0&&cur.canMark) add('Mark review '+cur.k+' complete','plMark('+i+')');
  if(inf.bl.some(o=>o.b.done&&o.k>0)) add('Undo complete','plUndo('+i+')');
  if(rdo&&nextK) add('Add review '+nextK+(nextK===1?' (optional)':''),'plBkOpen('+i+',-1,\'v'+nextK+'\')');
  inf.bl.forEach(o=>{ add('Edit dates'+(inf.bl.length>1?' \u00b7 '+(o.k===0?'Reading':'Review '+o.k):''),'plBkOpen('+i+','+o.i+')'); });
  const sh=cur?plShiftDays(plP(),cur):0;
  if(sh>=1) add('Shift the rest by '+sh+' day'+(sh>1?'s':''),'plShift('+i+')');
  const kebab=mi.length?'<button type="button" class="pl-kb" aria-label="More options for '+nm+'" onclick="plMenuToggle(event,this)"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg></button>':'';
  let h='<div class="card pl-card pl-tile"><div class="pl-row1"><b>'+nm+'</b><span class="pl-hr">'+head+kebab+'</span></div>'
    +(mi.length?'<div class="pl-menu">'+mi.join('')+'</div>':'')
    +'<p class="pl-sub">'+line+'</p><div class="pl-bar"><i class="'+(bad?'r':(!cur?'g':''))+'" style="width:'+pct+'%"></i>'+(mk!=null?'<u style="left:'+mk.toFixed(1)+'%"></u>':'')+'</div>';
  if(cur&&bad&&plDoneTxt(cur)) h+='<div class="pl-cap" style="margin-top:6px;"><span'+(bad?' style="color:var(--red)"':'')+'>'+plDoneTxt(cur)+'</span></div>';
  /* a small line for the other stages, only once a review has been added (text, not more bars) */
  if(nRev){
    const sl=[]; for(let k=0;k<4;k++){ const o=inf.bl.find(x=>x.k===k); if(!o) continue; const v=k?stg.v[k-1]:null, done=o.complete, pc=(k===0&&done)?100:(k?v.pct:stg.pct1);
      sl.push('<span class="'+(done?'g':(cur&&cur.k===k?'n':''))+'">'+(k===0?'Reading':'Review '+k)+' \u00b7 '+(done?'done':pc+'%')+'</span>'); }
    h+='<div class="pl-stages">'+sl.join('')+'</div>';
  }
  let note='';
  if(cur){
    if(cur.status==='ready') note=cur.k===0?'You have covered '+PL_PASS+'% or more.':(cur.pool===0?'Nothing is flagged here yet.':'You have covered '+PL_PASS+'% or more.');
    else if(cur.blocked) note='This review waits until the reading is complete.';
    if(cur.k===0&&cur.avail===0&&!cur.canMark) note='Every '+nm+' question you added is covered (you planned '+fmtN(stg.N)+').';
    if(cur.k>0&&cur.avail===0&&!cur.canMark&&!cur.blocked) note='No flagged questions are waiting for this review.';
  }
  const fl=bal.flag[s]; if(fl==='over') note+=(note?' ':'')+'Taking more than its planned time.'; else if(fl==='low') note+=(note?' ':'')+'Getting less than its planned time.';
  if(stg.c4>0) note+=(note?' ':'')+fmtN(stg.c4)+' question'+(stg.c4>1?'s have':' has')+' been practised 4 or more times.';
  if(note) h+='<p class="pl-note">'+note+'</p>';
  if(cur){
    const n=plPrN(cur.avail,cur,s), ok=n>0&&cur.status!=='wait';
    const pr='<button class="'+(cur.k>0&&cur.canMark?'secondary':'primary')+'" '+(ok?'':'disabled ')+'onclick="plPractise('+i+')">Practise '+(n>0?n:'')+'</button>';
    h+='<div class="pl-btns">'+(cur.k>0&&cur.canMark?'<button class="primary" onclick="plMark('+i+')">Mark complete</button>'+pr:pr)+'</div>';
  }
  return h+'</div>';
}
/* build index-87: the Practise number is what is left on Today's list for that subject (falls back to the old pace number when the list has nothing for it) */
function plTdLeft(s){ try{ const T=plTdState(); if(T.d!==localDayStr()) return null; const cm=plTdCov(); let l=0, any=false; T.it.forEach(it=>{ if(it.s===s){ any=true; l+=Math.max(0,it.q-plTdDone(it,cm)); } }); return any?l:null; }catch(e){ return null; } }
function plPrN(avail,cur,s){ const L=plTdLeft(s); return Math.min(avail,100,(L!=null&&L>0)?L:Math.max(cur.need,10)); }
function plMenuClose(){ document.querySelectorAll('.pl-menu.open').forEach(m=>m.classList.remove('open')); }
function plMenuToggle(ev,btn){ ev.stopPropagation(); const m=btn.closest('.pl-card').querySelector('.pl-menu'); if(!m) return; const was=m.classList.contains('open'); plMenuClose(); if(!was){ m.classList.add('open'); try{ m.scrollIntoView({block:'nearest',behavior:'smooth'}); }catch(e){} } }
document.addEventListener('click',e=>{ if(!(e.target.closest&&e.target.closest('.pl-menu,.pl-kb'))) plMenuClose(); });
function plToggle(i){ const s=plList[i]; if(s==null) return; plOpen[s]=!plOpen[s]; plRender(); }
async function plPractise(i){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  await plSeenLoad();
  const cov=plCover(), inf=plInfo(P,s,pl,cov[s]||plEC()); if(!inf||!inf.cur) return;
  const cur=inf.cur, k=cur.k;
  const pool=liveBank().filter(q=>(q.subject||'General')===s && plTopicOk(P,q) && (k>0 ? (q.flagged&&(q.attemptCount||0)>=1&&(q.attemptCount||0)<=k) : !((q.attemptCount||0)>0) && !plSeen.has(q.id)));
  if(!pool.length){ showToast('Nothing left to practise here.','info'); return; }
  const n=plPrN(pool.length,cur,s), d=leanBusy('Choosing questions\u2026');
  try{ startPractice(await pickUniqA(pool,n,true)); } finally{ d(); }
}
/* Manual tick for the reading stage (for when progress data was lost). Works at any coverage; tap again to undo. */
function plTickRead(i){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  const b=(pl.blocks||[]).find(x=>x.t==='r'); if(!b) return;
  b.done=b.done?null:localDayStr(); P.today=null;
  persistSettings(); plRender(); try{ renderHome(); }catch(e){}
  showToast(b.done?s+': reading marked done.':s+': reading reopened.','info');
}
function plMark(i){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  const inf=plInfo(P,s,pl,plCover()[s]||plEC()); if(!inf||!inf.cur) return;
  if(!inf.cur.canMark){ showToast('Needs '+PL_PASS+'% first.','warn'); return; }
  const nm=plStageName(inf.cur); inf.cur.b.done=localDayStr(); P.today=null;
  persistSettings(); plRender(); try{ renderHome(); }catch(e){}
  showToast(s+': '+nm.toLowerCase()+' marked complete.','info');
}
function plUndo(i){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  for(let j=pl.blocks.length-1;j>=0;j--){ if(pl.blocks[j].done){ pl.blocks[j].done=null; break; } }
  P.today=null; persistSettings(); plRender(); try{ renderHome(); }catch(e){}
}
/* Behind schedule: how many days the finish moves out at the student's pace */
function plShiftDays(P,cur){
  if(!P||!cur||!cur.b.e||!cur.b.s) return 0;
  if(cur.status!=='behind'&&cur.status!=='overdue') return 0;
  const tn=dayStrN(localDayStr()), days=Math.max(1,Math.ceil(cur.rem/cur.rate)), ne=plNthStudy(tn,days,plCfg(P));
  return Math.max(0,ne-dayStrN(cur.b.e));
}
function plShift(i){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  const inf=plInfo(P,s,pl,plCover()[s]||plEC()); if(!inf||!inf.cur) return;
  const cur=inf.cur, sh=plShiftDays(P,cur); if(sh<1){ showToast('Nothing to shift.','info'); return; }
  const oldEnd=dayStrN(cur.b.e), later=[];
  Object.keys(P.subs).forEach(x=>(P.subs[x].blocks||[]).forEach(b=>{ if(b!==cur.b&&!b.done&&b.s&&b.e&&dayStrN(b.s)>oldEnd) later.push(b); }));
  if(!confirm(s+' '+plStageName(cur).toLowerCase()+' will end '+plFmt(plAdd(cur.b.e,sh))+' ('+sh+' day'+(sh>1?'s':'')+' later), and '+later.length+' later block'+(later.length===1?'':'s')+' move by the same amount. Continue?')) return;
  const cf=plCfg(P), k=plStudyCount(oldEnd+1,dayStrN(plAdd(cur.b.e,sh)),cf);
  later.forEach(b=>{ b.s=plDS(plMoveStudy(dayStrN(b.s),k,cf)); b.e=plDS(plMoveStudy(dayStrN(b.e),k,cf)); });
  cur.b.e=plAdd(cur.b.e,sh); P.today=null; P.shd=(P.shd||0)+sh;   // total days the plan was shifted, shown in Plan check
  persistSettings(); plRender(); try{ renderHome(); }catch(e){}
  showToast('Plan shifted by '+sh+' day'+(sh>1?'s':'')+'.','info');
}
/* ---- Block editor: dates, one block at a time ---- */
function plBkRem(P,pl,cv,t){
  const stg=plStages(pl,cv,P); if(!stg) return 1;
  if(t==='r') return Math.max(1,stg.T1-stg.c1);
  const v=stg.v[(+t.slice(1)||1)-1]; return Math.max(1,v.T-v.done);
}
function plBkOpen(i,bi,t){
  const s=plList[i], P=plP(), pl=P&&P.subs[s]; if(!pl) return;
  const cov=plCover(), cv=cov[s]||plEC();
  let b=null; if(bi>=0){ b=pl.blocks[bi]; t=b.t; }
  const rem=plBkRem(P,pl,cv,t), k=t==='r'?0:(+t.slice(1)||1);
  plEd={i,s,bi,t,rem,endTouched:true,cov};
  let st='',en='';
  if(b){ st=b.s||''; en=b.e||''; }
  else { const pr=plPropose(P,cov,'v',rem,plReviewFrom(pl,k),null); st=pr.s; en=pr.e; plEd.endTouched=false; }
  $h('plBkTitle').textContent=s+' \u00b7 '+(k===0?'Reading':'Review '+k);
  $h('plBkS').value=st; $h('plBkE').value=en;
  $h('plBkDel').style.display=b?'':'none';
  plBkInfo(); $h('plBkOverlay').classList.add('open');
}
function plBkClose(){ $h('plBkOverlay').classList.remove('open'); plEd=null; }
function plBkChange(w){
  if(!plEd) return; const P=plP(), rate=plRate(P,plEd.t==='r'?'r':'v');
  if(w==='s'&&!plEd.endTouched){ const s=$h('plBkS').value; if(s) $h('plBkE').value=plDS(plNthStudy(dayStrN(s),Math.max(1,Math.ceil(plEd.rem/rate)),plCfg(P))); }
  if(w==='e') plEd.endTouched=true;
  plBkInfo();
}
function plBkSuggest(){
  if(!plEd) return; const P=plP(), pl=P.subs[plEd.s], b=plEd.bi>=0?pl.blocks[plEd.bi]:null;
  const from=$h('plBkS').value||localDayStr(), pr=plPropose(P,plEd.cov,plEd.t==='r'?'r':'v',plEd.rem,from,b);
  $h('plBkS').value=pr.s; $h('plBkE').value=pr.e; plEd.endTouched=false; plBkInfo();
}
function plBkUse(e){ $h('plBkE').value=e; plEd.endTouched=false; plBkInfo(); }
function plBkInfo(){
  if(!plEd) return; const P=plP(), pl=P.subs[plEd.s], b=plEd.bi>=0?pl.blocks[plEd.bi]:null, t=plEd.t==='r'?'r':'v';
  const rate=plRate(P,t), rem=plEd.rem, need=Math.max(1,Math.ceil(rem/rate)), B=plBud();
  const s=$h('plBkS').value, e=$h('plBkE').value;
  $h('plBkSize').textContent=fmtN(rem)+' questions to do \u00b7 your pace is '+fmtN(rate)+' a day, so about '+need+' day'+(need>1?'s':'');
  let h='';
  if(s&&e&&dayStrN(e)>=dayStrN(s)){
    const cf=plCfg(P), dur=Math.max(1,plStudyCount(dayStrN(s),dayStrN(e),cf)), per=Math.ceil(rem/dur);
    if(per>rate*1.05){ const sug=plDS(plNthStudy(dayStrN(s),need,cf)); h+='<div class="pl-warn" style="margin-top:10px;">'+fmtN(per)+' a day is above your pace of '+fmtN(rate)+'. At your pace it ends '+plFmt(sug)+'.<div class="row pair" style="margin-top:8px;"><button class="primary sm" onclick="plBkUse(\''+sug+'\')">Use '+plFmt(sug)+'</button><button class="secondary sm" onclick="this.parentNode.parentNode.style.display=\'none\'">Keep my dates</button></div></div>'; }
    else h+='<div class="pl-ok" style="margin-top:10px;">'+fmtN(per)+' a day fits your pace.</div>';
    const m=plLoad(P,plEd.cov,b), bad=[];
    for(let d=dayStrN(s);d<=dayStrN(e);d++){ if(!plIsStudy(d,cf)) continue; const c=m[d]||{tot:0,n:0,v:0}; if(c.tot+rem/dur>B*1.05) bad.push(plFmt(plDS(d))+' ('+fmtN(Math.round(c.tot+rem/dur))+')'); }
    if(bad.length) h+='<div class="pl-warn" style="margin-top:8px;">Above your daily goal of '+fmtN(B)+' on '+bad.slice(0,3).join(', ')+(bad.length>3?' and '+(bad.length-3)+' more':'')+'.</div>';
  }
  $h('plBkInfo').innerHTML=h;
}
function plBkSave(){
  if(!plEd) return; const P=plP(), pl=P.subs[plEd.s]; if(!pl) return;
  const s=$h('plBkS').value, e=$h('plBkE').value;
  if(!!s!==!!e){ showToast('Set both dates, or clear both.','warn'); return; }
  if(s&&dayStrN(e)<dayStrN(s)){ showToast('The end date is before the start.','warn'); return; }
  if(plEd.bi>=0){ const b=pl.blocks[plEd.bi]; b.s=s||null; b.e=e||null; }
  else {
    const o={t:plEd.t,s:s||null,e:e||null,from:'',to:'',done:null};
    pl.blocks.push(o); pl.blocks.sort((a,c)=>(a.t==='r'?0:+a.t.slice(1))-(c.t==='r'?0:+c.t.slice(1)));
    plOpen[plEd.s]=true;
  }
  P.today=null; persistSettings(); plBkClose(); plRender(); try{ renderHome(); }catch(x){}
  showToast('Saved','info');
}
function plBkDelete(){
  if(!plEd||plEd.bi<0) return; const P=plP(), pl=P.subs[plEd.s]; if(!pl) return;
  if(plEd.t==='r'&&pl.blocks.some(b=>b.t!=='r')){ showToast('Delete the reviews first.','warn'); return; }
  if(!confirm('Remove this block from the plan? Your progress stays.')) return;
  pl.blocks.splice(plEd.bi,1); P.today=null;
  persistSettings(); plBkClose(); plRender(); try{ renderHome(); }catch(x){}
}
/* ===== Today's to-do list (build index-86): sits right under the calendar on the Planner tab =====
   Built once a day from today's quota of each subject (plToday), split into topics. State in settings.plTodo:
   it = today's items {id,s,t,q,c0,d,mv}; d = manual tick (true/false), otherwise done when covered questions of that topic grew by q since c0.
   lo = left over from earlier days; later = items moved to a future day {day,...}; base = the engine's total for today. */
const PL_DOTS='<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg>';
function plTdId(){ return Math.random().toString(36).slice(2,8); }
function plTdKey(s,t){ return s+'\u0001'+t; }
function plTdCov(){ const S=plSeen||new Set(), m={}; liveBank().forEach(q=>{ if((q.attemptCount||0)>0||S.has(q.id)){ const k=plTdKey(q.subject||'General',q.topic||'General'); m[k]=(m[k]||0)+1; } }); return m; }
function plTdState(){ let T=settings.plTodo; if(!T||!Array.isArray(T.it)) T=settings.plTodo={d:'',it:[],lo:[],later:[],base:0}; if(!T.lo) T.lo=[]; if(!T.later) T.later=[]; return T; }
function plTdDone(it,cm){ if(it.d===true) return it.q; if(it.d===false||it.c0==null) return 0; return Math.max(0,Math.min(it.q,(cm[plTdKey(it.s,it.t)]||0)-it.c0)); }
function plTdSum(T,cm){ let tot=0,dn=0; T.it.forEach(it=>{ tot+=it.q; dn+=plTdDone(it,cm); }); return {tot:tot,dn:dn}; }
function plTdTake(T,s,t,q){ let r=q; T.it.forEach(it=>{ if(r>0&&it.s===s&&it.t===t&&!it.mv){ const k=Math.min(it.q,r); it.q-=k; r-=k; } }); T.it=T.it.filter(it=>it.q>0); }   // the day's quota already holds a topic's backlog, so moving it takes it out of the quota first
function plTdPut(T,x){ plTdTake(T,x.s,x.t,x.q); T.it.push(x); }
function plTdSync(P,cov,bal){
  const T=plTdState(), td=localDayStr(), cm=plTdCov(), fresh=T.d!==td;
  if(!fresh&&(T.it.length||T.touched)) return T;
  if(fresh){ const sm=plTdSum(T,cm); if(T.it.length) T.prev={dn:sm.dn,tot:sm.tot};
    T.it.forEach(it=>{ const r=it.q-plTdDone(it,cm); if(r>0) T.lo.push({id:it.id,s:it.s,t:it.t,q:r,mv:it.mv||0}); });
    T.it=[]; T.d=td; T.touched=0; }
  const Q=plToday(cov,bal), cf=plCfg(P); let base=0;
  Object.keys((Q&&Q.q)||{}).forEach(s=>{ const x=Q.q[s]; if(!x||!x.n||x.skip||!P.subs[s]) return; base+=x.n;
    if(x.k==='f'){ let left=x.n; plTopicRows(s,P.subs[s]).forEach(o=>{ const rem=o.n-o.c; if(left<=0||rem<=0) return; const q=Math.min(rem,left); T.it.push({id:plTdId(),s:s,t:o.t,q:q,c0:cm[plTdKey(s,o.t)]||0}); left-=q; }); }
    else T.it.push({id:plTdId(),s:s,t:'Review '+x.bk,q:x.n,c0:null});
  });
  T.base=base; const rest=[];
  T.later.forEach(l=>{ if(dayStrN(l.day)<=dayStrN(td)) plTdPut(T,{id:l.id||plTdId(),s:l.s,t:l.t,q:l.q,c0:cm[plTdKey(l.s,l.t)]||0,mv:l.mv||1}); else rest.push(l); });
  T.later=rest; persistSettings(); return T;
}
function plTdHtml(P,cov,bal){
  const T=plTdSync(P,cov,bal), cm=plTdCov(); if(!T.it.length&&!T.lo.length) return '';
  const sm=plTdSum(T,cm), subs=[]; T.it.forEach(it=>{ if(subs.indexOf(it.s)<0) subs.push(it.s); });
  let h='<div class="card pl-card" style="position:relative;"><div class="pl-row1"><b>Today\'s list</b><span class="pl-hr"><span class="pl-chip n">'+fmtN(sm.dn)+' of '+fmtN(sm.tot)+'</span><button type="button" class="pl-kb" aria-label="More options for the list" onclick="plMenuToggle(event,this)">'+PL_DOTS+'</button></span></div>'
   +'<div class="pl-menu"><button type="button" class="pl-mi" onclick="plMenuClose();plTdEdit(null)">Add a topic</button>'+(T.lo.length?'<button type="button" class="pl-mi" onclick="plMenuClose();plLoShow()">Left over from earlier</button>':'')+'</div>'
   +'<div class="pl-bar" style="margin-top:10px;"><i style="width:'+(sm.tot?Math.round(sm.dn/sm.tot*100):0)+'%"></i></div>';
  if(T.lo.length) h+='<button type="button" class="pl-lob" onclick="plLoShow()"><span>'+T.lo.length+' topic'+(T.lo.length>1?'s':'')+' left over from earlier</span><b>Review</b></button>';
  subs.forEach(s=>{ const its=T.it.filter(x=>x.s===s); let q=0,d=0; its.forEach(x=>{ q+=x.q; d+=plTdDone(x,cm); });
    h+='<div class="pl-tds"><b>'+escH(s)+'</b><small>'+fmtN(d)+' of '+fmtN(q)+'</small></div>';
    its.forEach(x=>{ const dn=plTdDone(x,cm)>=x.q;
      h+='<div class="pl-td'+(dn?' d':'')+'"><label><input type="checkbox" '+(dn?'checked ':'')+'onchange="plTdTick(\''+x.id+'\')"><span class="nm">'+escH(x.t)+'</span><small>'+fmtN(x.q)+'</small></label><button type="button" class="pl-kb" aria-label="More options for '+escH(x.t)+'" onclick="plTdMenu(event,this)">'+PL_DOTS+'</button>'
        +'<div class="pl-menu"><button type="button" class="pl-mi" onclick="plMenuClose();plTdEdit(\''+x.id+'\')">Edit</button><button type="button" class="pl-mi" onclick="plMenuClose();plTdMove(\''+x.id+'\')">Move to next study day</button><button type="button" class="pl-mi" onclick="plMenuClose();plTdRemove(\''+x.id+'\')">Remove</button></div></div>'; });
  });
  return h+'</div>';
}
function plTdMenu(ev,btn){ ev.stopPropagation(); const m=btn.parentNode.querySelector('.pl-menu'); if(!m) return; const was=m.classList.contains('open'); plMenuClose(); if(!was) m.classList.add('open'); }
function plTdFind(id){ return plTdState().it.find(x=>x.id===id); }
function plTdSave2(){ persistSettings(); plRender(); try{ renderHome(); }catch(e){} }
function plTdNext(){ return plDS(plNextStudy(dayStrN(localDayStr())+1,plCfg(plP()))); }
function plTdTick(id){ const it=plTdFind(id); if(!it) return; it.d=!(plTdDone(it,plTdCov())>=it.q); plTdSave2(); }
function plTdMove(id){ const T=plTdState(), it=plTdFind(id); if(!it) return; const r=it.q-plTdDone(it,plTdCov()); T.it=T.it.filter(x=>x!==it); T.touched=1;
  if(r>0) T.later.push({id:it.id,day:plTdNext(),s:it.s,t:it.t,q:r,mv:(it.mv||0)+1}); plTdSave2(); showToast('Moved to '+plFmt(plTdNext()),'info'); }
function plTdRemove(id){ const T=plTdState(); T.it=T.it.filter(x=>x.id!==id); T.touched=1; plTdSave2(); }
function plTdOpenSheet(){ $h('plTdOverlay').classList.add('open'); }
function plTdClose(){ $h('plTdOverlay').classList.remove('open'); window._plTd=null; }
function plTdEdit(id){
  const P=plP(), it=id?plTdFind(id):null; if(id&&!it) return;
  window._plTd={id:id,day:'t'}; $h('plTdAdd').style.display=id?'none':'block'; $h('plTdRm').style.display=id?'':'none'; $h('plTdSplit').style.display=id?'':'none';
  $h('plTdTitle').textContent=it?(it.t+' \u00b7 '+it.s):'Add a topic';
  if(!id){ $h('plTdS').innerHTML=Object.keys(P.subs).map(s=>'<option>'+escH(s)+'</option>').join(''); plTdSubj(); }
  $h('plTdQ').value=it?it.q:10; $h('plTdDate').style.display='none'; $h('plTdDate').value=''; plTdDay('t'); plTdOpenSheet();
}
function plTdSubj(){ const P=plP(), s=$h('plTdS').value, rows=P.subs[s]?plTopicRows(s,P.subs[s]):[]; $h('plTdT').innerHTML=(rows.length?rows:[{t:'General'}]).map(o=>'<option>'+escH(o.t)+'</option>').join(''); }
function plTdStep(d){ const q=$h('plTdQ'); q.value=Math.max(1,(parseInt(q.value)||0)+d); plTdInfo(); }
function plTdDay(k){ if(!window._plTd) return; _plTd.day=k; document.querySelectorAll('#plTdDays button').forEach(b=>b.classList.toggle('on',b.dataset.k===k)); $h('plTdDate').style.display=k==='d'?'block':'none'; plTdInfo(); }
function plTdDayStr(){ const k=(window._plTd||{}).day; return k==='t'?localDayStr():(k==='m'?plTdNext():($h('plTdDate').value||'')); }
function plTdInfo(){
  const T=plTdState(), B=plBud(), q=parseInt($h('plTdQ').value)||0, d=plTdDayStr(), it=_plTd&&_plTd.id?plTdFind(_plTd.id):null, td=localDayStr(), box=$h('plTdInfo');
  if(!d||!q){ box.className='pl-warn'; box.textContent=!q?'Enter a number of questions.':'Pick a date.'; return; }
  let x=q; if(d===td){ x+=plTdSum(T,plTdCov()).tot-(it?it.q:0); } else { x+=(T.base||0)+T.later.filter(l=>l.day===d&&!(it&&l.id===it.id)).reduce((a,l)=>a+l.q,0); }
  const ok=x<=B; box.className=ok?'pl-ok':'pl-warn'; box.textContent=(d===td?'Today':plFmt(d))+' becomes about '+fmtN(x)+' of '+fmtN(B)+'. '+(ok?'That fits.':'That is above your daily goal.');
}
function plTdSave(){
  const T=plTdState(), q=parseInt($h('plTdQ').value)||0, d=plTdDayStr(), td=localDayStr(), cm=plTdCov(); if(!q||!d||dayStrN(d)<dayStrN(td)){ showToast('Check the number and the day.','warn'); return; }
  let it=_plTd.id?plTdFind(_plTd.id):null;
  if(!it){ const s=$h('plTdS').value, t=$h('plTdT').value; if(!s||!t){ showToast('Pick a subject and a topic.','warn'); return; } it={id:plTdId(),s:s,t:t,q:q,c0:cm[plTdKey(s,t)]||0}; if(d===td) T.it.push(it); }
  it.q=q;
  if(d!==td){ T.it=T.it.filter(x=>x!==it); T.later.push({id:it.id,day:d,s:it.s,t:it.t,q:q,mv:(it.mv||0)+(_plTd.id?1:0)}); }
  T.touched=1; plTdClose(); plTdSave2();
}
function plTdSplit(){ const T=plTdState(), it=_plTd&&_plTd.id?plTdFind(_plTd.id):null; if(!it||it.q<2){ showToast('Too small to split.','info'); return; }
  const a=Math.ceil(it.q/2); T.later.push({id:plTdId(),day:plTdNext(),s:it.s,t:it.t,q:it.q-a,mv:it.mv||0}); it.q=a; T.touched=1; plTdClose(); plTdSave2(); showToast('Half stays today, half moves to '+plFmt(plTdNext()),'info'); }
/* ---- Left over from earlier: shown on the first open of a day, and from the list ---- */
function plLoShow(){
  const T=plTdState(), lo=T.lo||[]; if(!lo.length){ plLoClose(); return; }
  const cm=plTdCov(), L=lo.reduce((a,x)=>a+x.q,0), B=plBud(), base=T.base||0, per=Math.ceil(L/3), tn=plTdSum(T,cm).tot, sh=plOverList().reduce((a,o)=>Math.max(a,o.sh||0),0);
  const op=(v,t,sub,on,warn)=>'<label class="pl-opt'+(on?' on':'')+'"><input type="radio" name="plLoO" value="'+v+'"'+(on?' checked':'')+' onchange="plLoPick()"><span><b>'+t+'</b><small'+(warn?' class="w"':'')+'>'+sub+'</small></span></label>';
  const hv=lo.filter(x=>(x.mv||0)>=2)[0];
  $h('plLoBody').innerHTML='<p style="margin:10px 0;font-size:14px;line-height:1.45;">'+(T.prev?'You did '+fmtN(T.prev.dn)+' of '+fmtN(T.prev.tot)+'. ':'')+'The other '+fmtN(L)+' are still on your list. Nothing is lost, so choose how to fit them in.</p>'
   +'<div class="pl-lol">'+lo.map(x=>'<div><span>'+escH(x.s)+' \u00b7 '+escH(x.t)+'</span><b>'+fmtN(x.q)+'</b></div>').join('')+'</div>'
   +op('spread','Spread over the next 3 study days','About '+fmtN(per)+' more a day'+(base?' ('+fmtN(base+per)+' of '+fmtN(B)+')':'')+'. Finish date stays.',true,base&&base+per>B)
   +op('today','Keep in today','Today stays at about '+fmtN(tn)+(tn>B?', above your goal of '+fmtN(B)+'.':' of '+fmtN(B)+'. That fits.'),false,tn>B)
   +op('shift','Move the finish date',sh>=1?'The plan ends about '+sh+' day'+(sh>1?'s':'')+' later. These go to the next study day.':'Nothing needs moving right now, so these go to the next study day.')
   +op('drop','Drop these from the plan','You can add them back any time.')
   +(hv?'<div class="pl-hint">'+escH(hv.t)+' has moved '+hv.mv+' times. A smaller piece may be easier to finish: open it from the list and tap Split.</div>':'');
  $h('plLoOverlay').classList.add('open');
}
function plLoPick(){ document.querySelectorAll('#plLoBody .pl-opt').forEach(l=>l.classList.toggle('on',l.querySelector('input').checked)); }
function plLoClose(){ $h('plLoOverlay').classList.remove('open'); setTimeout(plOverMaybe,300); }
function plLoMaybe(){
  try{
    const td=localDayStr(); if(localStorage.getItem('gc_loday')===td) return Promise.resolve(false);
    if(session&&!session.done&&document.body.classList.contains('t-run')) return Promise.resolve(false);
    if(!plHas()||noticeOpen()) return Promise.resolve(false);
    return plSeenLoad().then(()=>{ if(noticeOpen()) return false; const P=plP(), cov=plCover(); plTdSync(P,cov,plBalance(P,cov)); const T=plTdState(); if(!T.lo.length) return false; try{ localStorage.setItem('gc_loday',td); }catch(e){} plLoShow(); return true; }).catch(()=>false);
  }catch(e){ return Promise.resolve(false); }
}
function plShiftSub(s){   // the same move as the Shift button on a subject card, without the question
  const P=plP(), pl=P&&P.subs[s]; if(!pl) return; const inf=plInfo(P,s,pl,plCover()[s]||plEC()); if(!inf||!inf.cur) return;
  const cur=inf.cur, sh=plShiftDays(P,cur); if(sh<1) return; const oldEnd=dayStrN(cur.b.e), later=[];
  Object.keys(P.subs).forEach(x=>(P.subs[x].blocks||[]).forEach(b=>{ if(b!==cur.b&&!b.done&&b.s&&b.e&&dayStrN(b.s)>oldEnd) later.push(b); }));
  const cf=plCfg(P), k=plStudyCount(oldEnd+1,dayStrN(plAdd(cur.b.e,sh)),cf);
  later.forEach(b=>{ b.s=plDS(plMoveStudy(dayStrN(b.s),k,cf)); b.e=plDS(plMoveStudy(dayStrN(b.e),k,cf)); });
  cur.b.e=plAdd(cur.b.e,sh); P.shd=(P.shd||0)+sh;
}
function plLoApply(){
  const T=plTdState(), P=plP(), v=(document.querySelector('#plLoBody input:checked')||{}).value; if(!v) return;
  const lo=T.lo.slice(), cm=plTdCov(), cf=plCfg(P), td=dayStrN(localDayStr()); let msg='Done'; T.touched=1; if(v!=='today') lo.forEach(x=>plTdTake(T,x.s,x.t,x.q));
  if(v==='spread'){ const days=[]; let d=td; for(let i=0;i<3;i++){ d=plNextStudy(d+1,cf); days.push(plDS(d)); }
    lo.forEach(x=>{ days.forEach((day,i)=>{ const q=Math.floor(x.q/3)+(i<x.q%3?1:0); if(q>0) T.later.push({id:plTdId(),day:day,s:x.s,t:x.t,q:q,mv:(x.mv||0)+1}); }); }); msg='Spread over '+plFmt(days[0])+' to '+plFmt(days[2]); }
  else if(v==='today'){ lo.forEach(x=>plTdPut(T,{id:plTdId(),s:x.s,t:x.t,q:x.q,c0:cm[plTdKey(x.s,x.t)]||0,mv:(x.mv||0)+1})); msg='Kept in today'; }
  else if(v==='shift'){ Object.keys(P.subs).forEach(plShiftSub); P.today=null; const nx=plTdNext(); lo.forEach(x=>T.later.push({id:plTdId(),day:nx,s:x.s,t:x.t,q:x.q,mv:(x.mv||0)+1})); msg='Plan moved'; }
  else { msg='Dropped'; }
  T.lo=[]; persistSettings(); $h('plLoOverlay').classList.remove('open'); plRender(); try{ renderHome(); }catch(e){} showToast(msg,'info');
}
/* ---- Setup sheet: pace, style, subjects ---- */
function plSubjectNames(){
  const seen=new Set(), out=[]; liveBank().forEach(q=>{ const s=q.subject||'General'; if(!seen.has(s)){ seen.add(s); out.push(s); } });
  const P=plP(); if(P) Object.keys(P.subs).forEach(s=>{ if(!seen.has(s)){ seen.add(s); out.push(s); } });
  return out;
}
function plOpenSetup(){
  const P=plP()||{min:PL_MIN,pass:PL_PASS,style:'one',split:60,subs:{}}, cov=plCover(), names=plSubjectNames();
  if(!names.length){ showToast('Add some questions first.','warn'); return; }
  $h('plBud').textContent=fmtN(plBud());
  $h('plFrom').value=localDayStr();
  const TB={}; liveBank().forEach(q=>{ const sj=q.subject||'General', tp=q.topic||'General'; TB[sj]=TB[sj]||{}; TB[sj][tp]=(TB[sj][tp]||0)+1; });
  const sum=o=>Object.keys(o||{}).reduce((x,k)=>x+o[k],0), fins=[['Auto',0],['2 weeks',14],['1 month',30],['2 months',60]];
  $h('plSetupRows').innerHTML=names.map((s,i)=>{ const pl=P.subs[s], tp=TB[s]||{}, tn=Object.keys(tp), sel=pl&&pl.topics?pl.topics:tn, rb=((pl&&pl.blocks)||[]).find(b=>b.t==='r');
    const tq=sel.reduce((x,k)=>x+(tp[k]||0),0);
    return '<div class=\"pl-srow\" data-i=\"'+i+'\"><label class=\"pl-sname\" style=\"align-items:center;cursor:pointer;\"><span style=\"display:flex;align-items:center;gap:10px;\"><input type=\"checkbox\" class=\"pl-on\" '+(pl?'checked ':'')+'onchange=\"plSetupCalc(this)\" style=\"width:20px;height:20px;\"><b>'+escH(s)+'</b></span><small>'+fmtN(sum(tp))+' added'+(rb&&rb.s&&rb.e?' \u00b7 reading '+plFmt(rb.s)+' to '+plFmt(rb.e):'')+'</small></label>'
     +'<div class=\"pl-opts\" style=\"display:'+(pl?'block':'none')+';\"><div class=\"pl-cap\" style=\"margin:8px 0 4px;\"><b>Finish by</b></div><div style=\"display:flex;flex-wrap:wrap;gap:6px;\">'+fins.map(f=>'<button type=\"button\" class=\"secondary sm\" onclick=\"plSetFin(this,'+f[1]+')\">'+f[0]+'</button>').join('')+'</div>'
     +'<input type=\"date\" class=\"pf-field pl-e\" value=\"'+(rb&&rb.e?rb.e:'')+'\" oninput=\"plSetupCalc(this)\" style=\"width:100%;box-sizing:border-box;margin:8px 0 0;\">'
     +(tn.length>1?'<details style=\"margin-top:8px;\"><summary style=\"min-height:40px;cursor:pointer;\"><b>Topics</b> <small class=\"muted\">(untick what to skip)</small></summary>'+tn.map(t=>'<label style=\"display:flex;align-items:center;gap:10px;min-height:40px;\"><input type=\"checkbox\" class=\"pl-t\" value=\"'+escH(t)+'\" data-c=\"'+tp[t]+'\" '+(sel.indexOf(t)>=0?'checked ':'')+'onchange=\"plSetupCalc(this)\" style=\"width:20px;height:20px;\"><span style=\"flex:1;\">'+escH(t)+'</span><small class=\"muted\">'+fmtN(tp[t])+' questions</small></label>').join('')+'</details>':'')
     +'<input type=\"hidden\" class=\"pl-n\" value=\"'+tq+'\"><div class=\"pl-line pl-ok\" style=\"margin-top:8px;\"></div></div></div>'; }).join('');
  document.querySelectorAll('#plSetupRows .pl-srow').forEach(r=>plSetupCalc(r.querySelector('.pl-n'),true));
  window._plNames=names; window._plTop=TB;
  $h('plOverlay').classList.add('open');
}
function plSetFin(btn,days){ const row=btn.closest('.pl-srow'), f=$h('plFrom').value||localDayStr(); row.querySelector('.pl-e').value=days?plDS(dayStrN(f)+days):''; plSetupCalc(btn); }
function plSetupCalc(el,init){
  const row=el.closest('.pl-srow'); if(!row) return; const on=row.querySelector('.pl-on').checked, nEl=row.querySelector('.pl-n'), tb=[...row.querySelectorAll('.pl-t')];
  row.querySelector('.pl-opts').style.display=on?'block':'none'; if(!on) return;
  const tq=tb.length?tb.filter(x=>x.checked).reduce((a,x)=>a+(+x.dataset.c||0),0):((window._plTop||{})[(window._plNames||[])[+row.dataset.i]]?Object.values(window._plTop[window._plNames[+row.dataset.i]]).reduce((a,v)=>a+v,0):0);
  nEl.value=tq;
  const n=parseInt(nEl.value)||0, e=row.querySelector('.pl-e').value, B=plBud(), box=row.querySelector('.pl-line'); box.className='pl-line pl-ok';
  if(!n){ box.className='pl-line pl-warn'; box.textContent='Tick at least one topic.'; return; }
  if(e){ const f=$h('plFrom').value||localDayStr(), days=Math.max(1,plStudyCount(dayStrN(f),dayStrN(e),plCfg(plP()))), per=Math.ceil(n/days); if(per>B) box.className='pl-line pl-warn'; box.textContent=fmtN(n)+' questions. About '+fmtN(per)+' a day, done by '+plFmt(e)+'. '+(per>B?'Above your daily goal of '+fmtN(B)+'.':'Fits your daily goal.'); }
  else box.textContent=fmtN(n)+' questions. At your daily goal of '+fmtN(B)+' that is about '+Math.ceil(n/B)+' days.';
}
function plCloseSetup(){ $h('plOverlay').classList.remove('open'); }
function plSaveSetup(){
  const P=plEnsure(), cov=plCover(), td=localDayStr(), names=window._plNames||[];
  const rows=[]; document.querySelectorAll('#plSetupRows .pl-srow').forEach(row=>{ const s=names[+row.dataset.i]; if(s==null) return; const on=row.querySelector('.pl-on').checked, tb=[...row.querySelectorAll('.pl-t')], tk=tb.filter(x=>x.checked).map(x=>x.value); rows.push({s,n:on?Math.max(0,parseInt(row.querySelector('.pl-n').value)||0):0,topics:(!tb.length||tk.length===tb.length)?null:tk,end:row.querySelector('.pl-e').value||null}); });
  const fresh=rows.filter(r=>r.n>0&&!(P.subs[r.s]&&(P.subs[r.s].blocks||[]).some(b=>b.t==='r')));
  if(fresh.length&&dayGoal()<100){
    const tot=fresh.reduce((a,r)=>a+r.n,0);
    if(!confirm('Your daily goal is '+fmtN(dayGoal())+', so '+fmtN(tot)+' new questions would take about '+fmtN(Math.ceil(tot/dayGoal()))+' days. Press OK to plan anyway, or Cancel to raise your goal first (Home > Edit).')) return;
  }
  P.min=PL_MIN; P.pass=PL_PASS; P.v=2;
  let from=$h('plFrom').value||td; if(dayStrN(from)<dayStrN(td)) from=td;
  rows.forEach(r=>{
    const s=r.s, n=r.n;
    if(!n){ delete P.subs[s]; return; }
    let pl=P.subs[s]; if(!pl) pl=P.subs[s]={n:n,blocks:[]}; pl.n=n; if(!pl.blocks) pl.blocks=[]; if(r.topics) pl.topics=r.topics; else delete pl.topics;
    const c=plCover()[s]||plEC();
    if(!pl.blocks.some(b=>b.t==='r')){
      const stg=plStages(pl,c,P), b0=c.a+c.s, rem=stg?Math.max(1,stg.T1-b0):1, pr=plPropose(P,cov,'r',rem,from,null);
      if(r.end&&dayStrN(r.end)>=dayStrN(pr.s)) pr.e=r.end;
      pl.blocks.unshift({t:'r',s:pr.s,e:pr.e,from:'',to:'',done:null,b0});
    }
    else if(r.end){ const rb=pl.blocks.find(b=>b.t==='r'); if(rb&&rb.s&&dayStrN(r.end)>=dayStrN(rb.s)) rb.e=r.end; }
  });
  P.today=null;
  persistSettings(); plCloseSetup(); plRender();
  try{ renderHome(); }catch(e){}
  showToast(Object.keys(P.subs).length?'Plan saved':'No subjects planned','info');
}
(function(){
  const homeTick=()=>{ if(document.hidden||!plHas()||!plSeen) return; try{ plRenderHome(); }catch(e){} };
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) return; homeTick(); try{ const sc=$h('screen-planner'); if(sc&&sc.classList.contains('active')&&plHas()&&plSeen) plRender(); }catch(e){} });
  setInterval(homeTick,60000);
})();


var bkSegV='add';

/* Add questions: the step bar follows what is on screen (Add -> Check -> Save) */
function addStepsSync(){
  const ol=document.getElementById('addSteps'); if(!ol) return;
  const vis=id=>{ const e=document.getElementById(id); return !!e && e.style.display!=='none' && e.offsetParent!==null; };
  const checking = vis('previewCard') || vis('chapterCard') || vis('msCard') || vis('checkCard');
  const named = checking && vis('previewCard') && !!(((document.getElementById('batchSubj')||{}).value)||'').trim();
  { const pk=document.getElementById('pdfPickBtn'), fn=document.getElementById('pdfFileName'); if(pk && fn){ const has=!!fn.textContent.trim(); pk.classList.toggle('primary',!has && !checking); pk.classList.toggle('secondary',has || checking); } }
  const st = named ? 3 : (checking ? 2 : 1);
  ol.querySelectorAll('li').forEach(li=>{ const n=+li.dataset.s; li.classList.toggle('on', n===st); li.classList.toggle('done', n<st); });
}
(function(){ try{
  const ids=['previewCard','chapterCard','msCard','checkCard'];
  const mo=new MutationObserver(addStepsSync);
  ids.forEach(id=>{ const e=document.getElementById(id); if(e) mo.observe(e,{attributes:true,attributeFilter:['style','class']}); });
  document.addEventListener('input',e=>{ if(e.target && e.target.id==='batchSubj') addStepsSync(); });
  const fnEl=document.getElementById('pdfFileName'); if(fnEl) new MutationObserver(addStepsSync).observe(fnEl,{childList:true,characterData:true,subtree:true});
  addStepsSync();
}catch(e){} })();
function bkSet(v){ bkSegV=v==='lib'?'lib':'add'; const a=$h('bkAdd'), l=$h('bkLib'); if(a) a.style.display=bkSegV==='add'?'':'none'; if(l) l.style.display=bkSegV==='lib'?'':'none';
  document.querySelectorAll('#bkSeg button').forEach(b=>b.classList.toggle('on',b.dataset.v===bkSegV)); try{ updateSaveFab(); }catch(e){} if(bkSegV==='lib') try{ renderBank(); }catch(e){} }
function goLib(){ switchTab('bank'); bkSet('lib'); window.scrollTo(0,0); }
function goAdd(){ switchTab('bank'); bkSet('add'); setTimeout(()=>{ const c=$h('addTabs'); if(c) c.scrollIntoView({behavior:'smooth',block:'center'}); },80); }
/* ---------- Mapping (build index-39): mapping.html opens on top of the app; its own cross button closes it. Data: mapping-data.js ---------- */
function mapOpen(){ if($h('mapOv')) return; const ov=document.createElement('div'); ov.id='mapOv'; ov.style.cssText='position:fixed;inset:0;z-index:9000;background:var(--bg);'; const fr=document.createElement('iframe'); fr.src='mapping.html'; fr.title='Mapping'; fr.style.cssText='border:0;width:100%;height:100%;display:block;'; ov.appendChild(fr); document.body.appendChild(ov);
  setTimeout(()=>{ if(!$h('mapOv') || ov.dataset.ready || ov.querySelector('.mapFb')) return; const b=document.createElement('button'); b.type='button'; b.className='secondary mapFb'; b.setAttribute('aria-label','Close'); b.textContent='Close'; b.style.cssText='position:absolute;top:calc(10px + env(safe-area-inset-top,0px));right:12px;z-index:2;'; b.onclick=mapClose; ov.appendChild(b); },6000);   // only if the Mapping page did not start: there is always a way out
}
function mapClose(){ const o=$h('mapOv'); if(o) o.remove(); }
window.addEventListener('message', e=>{ if(e.origin===location.origin && e.data && e.data.gcMap==='close') mapClose(); if(e.origin===location.origin && e.data && e.data.gcMap==='ready'){ const o=$h('mapOv'); if(o){ o.dataset.ready='1'; const f=o.querySelector('.mapFb'); if(f) f.remove(); } } });

/* Starting practice from Home / Smart Practice */
function startPractice(source){
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  if(!source || !source.length){ showToast('Add some questions first.','warn'); switchTab('bank'); bkSet('add'); return; }
  testMode='practice'; try{ setTestMode('practice'); }catch(e){}
  switchTab('test'); beginSession(source,'all');
}
async function startSmart(){ const d=leanBusy('Choosing questions\u2026'); try{ startPractice(await pickUniqA(liveBank(),20)); } finally{ d(); } }
async function practiseMore(){ const left=Math.max(0,dayGoal()-todayCount()), d=leanBusy('Choosing questions\u2026'); try{ startPractice(await pickUniqA(liveBank(),left||10)); } finally{ d(); } }
async function practiseTopic(s,tp){ const d=leanBusy('Choosing questions\u2026'); try{ const pool=liveBank().filter(q=>(q.subject||'General')===s && (q.topic||'General')===tp); startPractice(pool.length ? await pickUniqA(pool,Math.min(20,pool.length)) : []); } finally{ d(); } }
function setQCount(v){ const i=$h('qCount'); if(i) i.value=v; markQCount(); }
function markQCount(){ const i=$h('qCount'), v=i?String(i.value):''; document.querySelectorAll('#qCountChips button').forEach(b=>b.classList.toggle('on',(b.dataset.v||'')===v)); }
function leaveTest(){ if(session && !session.done){ qBank(); session.qAt=null; saveSession(); } switchTab('home'); }

/* Edit my goals */
let goalDraft={big:500,day:25};
function syncGoals(skipInputs){
  if(!skipInputs){ $h('gsBig').value=goalDraft.big; $h('gsDay').value=goalDraft.day; }
  const P=[5000,10000,20000];
  document.querySelectorAll('#gsPresets button[data-v]').forEach(b=>b.classList.toggle('on',+b.dataset.v===goalDraft.big));
  $h('gsOther').classList.toggle('on',!P.includes(goalDraft.big));
}
function openGoals(){ goalDraft={big:settings.target||500, day:dayGoal()}; syncGoals(); $h('goalsOverlay').classList.add('open'); }
function openExamDate(){ $h('exDate').value=settings.examDate||''; $h('examOverlay').classList.add('open'); }
function closeExamDate(){ $h('examOverlay').classList.remove('open'); }
function saveExamDate(clear){
  settings.examDate = clear ? null : ($h('exDate').value||null);
  if(settings.examDate){ try{ smartEnsurePlan(); }catch(e){} }
  persistSettings(); closeExamDate(); renderHome(); showToast(settings.examDate?'Exam date saved':'Exam date removed','info');
}
function closeGoals(){ $h('goalsOverlay').classList.remove('open'); }
function goalStep(k,dir){ if(k==='big'){ goalDraft.big=Math.max(100,goalDraft.big+dir*(goalDraft.big<1000?100:500)); } else { goalDraft.day=Math.max(5,goalDraft.day+dir*5); } syncGoals(); }
function goalSet(v){ goalDraft.big=v; syncGoals(); }
function goalOther(){ const i=$h('gsBig'); i.focus(); i.select(); }
function goalType(k,v){ const n=parseInt(v,10); if(n>0){ goalDraft[k==='big'?'big':'day']=n; syncGoals(true); } }
function saveGoals(){
  settings.target=Math.max(1,goalDraft.big|0); settings.daily=Math.max(1,goalDraft.day|0);
  persistSettings(); closeGoals(); renderProgress(); renderHome(); showToast('Goals saved');
}

/* Squares progress bar (question screen) */
function renderSquares(){
  const box=$h('qSquares'); if(!box || !session) return;
  const n=session.questions.length, exam=session.testMode==='exam' && !session.done;
  if(n>40){ const a=Object.keys(session.answers).length; box.className='qsq bar'; box.innerHTML='<i style="width:'+Math.round(a/n*100)+'%"></i>'; return; }
  let h='';
  session.questions.forEach((q,i)=>{
    const a=session.answers[i]; let c='';
    if(i===session.currentIdx) c='cur';
    else if(a) c = exam ? 'ans' : ((q.correctKey==='*'||a===q.correctKey) ? 'ok' : 'bad');
    h+='<button type="button" class="'+c+'" aria-label="Question '+(i+1)+'" onclick="gotoQ('+i+')"></button>';
  });
  box.className='qsq'; box.innerHTML=h;
}
function gotoQ(i){ if(!session || session.done || i===session.currentIdx) return; qBank(); session.currentIdx=i; qResume(); renderRunning(); focusQuestion(); saveSessionSoon(); }
(function(){
  const _rp=renderProgress; renderProgress=function(){ _rp.apply(this,arguments); if(isHomeOn()){ try{ renderHome(); }catch(e){} } };
  const _rs=renderResults; renderResults=function(){ _rs.apply(this,arguments); try{ enhanceResults.apply(null,arguments); }catch(e){} };
})();

/* Results: accuracy ring + time on each question */
function ringHtml(pct,sub){
  return '<div class="ringbox"><svg viewBox="0 0 100 100"><circle class="rg-bg" cx="50" cy="50" r="42"/><circle class="rg-fg" cx="50" cy="50" r="42" transform="rotate(-90 50 50)" stroke-dasharray="'+(pct/100*263.9).toFixed(1)+' 264"/></svg><span class="ring-pct"><b>'+pct+'%</b>'+(sub?'<small>'+sub+'</small>':'')+'</span></div>';
}
function fmtSec(s){ s=Math.round(s); return s>=60 ? Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s' : s+'s'; }
function enhanceResults(total,correct,incorrect,unattempted,accuracy){
  const el=$h('testResults'), card=el && el.querySelector('.card'); if(!card || !session) return;
  const stats=card.querySelector('.stats'); if(!stats) return;
  const ring=document.createElement('div'); ring.className='res-ring'; ring.innerHTML=ringHtml(accuracy,correct+' of '+(correct+incorrect)+' right');
  card.insertBefore(ring,stats);
  const rb=card.querySelector('button.primary[onclick^="startRetest"]');
  if(rb){ const m=/\((\d+)\)/.exec(rb.textContent); if(m) rb.textContent='Practise my '+m[1]+(m[1]==='1'?' mistake':' mistakes'); }
}

/* Profile and Settings */
function openProfile(){ try{ pfBack(); }catch(e){} switchTab('profile'); }
/* Profile is a short menu; Appearance and Revision & flags open as their own page and the back arrow returns to the menu */
function pfOpen(k){ const h=$h('pfHome'); if(h) h.style.display='none'; ['appearance','revision','pyq','ncert'].forEach(x=>{ const e=$h('pfSub-'+x); if(e) e.style.display = x===k ? '' : 'none'; }); if(k==='ncert'){ try{ ncertRender(); }catch(e){ logIssue('ncert-screen', errBrief(e), String(e&&e.message).slice(0,60)); } } if(k==='pyq'){ try{ pyqEditRender(); }catch(e){ logIssue('pyq-screen', errBrief(e), String(e&&e.message).slice(0,60)); } } window.scrollTo(0,0); }
function pfBack(){ try{ pyqFlush(); }catch(e){} ['appearance','revision','pyq','ncert'].forEach(x=>{ const e=$h('pfSub-'+x); if(e) e.style.display='none'; }); const h=$h('pfHome'); if(h) h.style.display=''; try{ renderProfile(); }catch(e){} window.scrollTo(0,0); }
function accountState(){
  if(typeof inClaudeViewer==='function' && inClaudeViewer()) return 'viewer';
  let u=null;
  try{ if(typeof firebase!=='undefined' && firebase.apps && firebase.apps.length) u=firebase.auth().currentUser; }catch(e){}
  if(!u) return 'none';
  const signed = syncAccount && !u.isAnonymous;
  return (signed?'signed':'anon') + (storageMode==='cloud' ? '' : '-off');
}
function retryConnect(){ if(session && !session.done && !confirm('Reloading will pause your test. Continue?')) return; location.reload(); }
function renderProfile(){
  try{ const sh=document.getElementById('shufToggle'); if(sh) sh.checked=settings.shuffleOpts===true; }catch(e){}
  try{ const ai=document.getElementById('aiToggle'); if(ai) ai.checked=settings.aiOn!==false; }catch(e){}
  try{ const sl=document.getElementById('slToggle'); if(sl) sl.checked=slOn(); }catch(e){}
  if(!$h('pfName')) return;
  const nm=settings.name||'';
  $h('pfName').value=nm; $h('pfAvatar').textContent=(nm.trim().charAt(0)||'S').toUpperCase();
  $h('pfExam').value=settings.examName||'';
  renderThemeSeg(); renderLookSeg(); renderSrSettings(); { const ch=$h('autoUnflagChk'); if(ch) ch.checked=autoUnflagOn(); }
  { const m={afwChk:afwOn(),anCm:anOn('cm'),anCr:anOn('cr'),anDa:anOn('da'),anSf:anOn('sf')}; Object.keys(m).forEach(id=>{ const e=$h(id); if(e) e.checked=m[id]; }); const c=$h('anCr'); if(c) c.disabled=!anOn('cm'); const f=$h('anSf'); if(f) f.disabled=!anOn('da'); }
  { const t=themePref(); const e=$h('pfThemeSub'); if(e) e.textContent=t==='auto'?'Auto':(t==='dark'?'Dark':'Light'); const r=$h('pfRevSub'); if(r) r.textContent=smartOn()?'Smart revision':'Manual spaced repetition'; }
  { const e=$h('pfPyqSub'); if(e){ const n=Object.keys(pyqManual()).length; e.textContent = n ? n+' number'+(n===1?'':'s')+' changed' : 'Past '+(PYQ_TO-PYQ_FROM+1)+' years, '+PYQ_FROM+' to '+PYQ_TO; } }
  { const e=$h('pfNcertSub'); if(e){ const n=Object.values(ncertCounts()).reduce((a,b)=>a+b,0); e.textContent = n ? fmtN(n)+' questions · download' : 'Being added…'; } }
  $h('pfSolved').textContent=fmtN(totalAttempted()); $h('pfStreak').textContent=($h('streakN')||{}).textContent||'0'; $h('pfTests').textContent=(history||[]).length;
}
/* ===== Profile > Previous year questions (builds index-41, index-42) =====
   The list of subjects and subtopics and the starting numbers come from the Civilsdaily "Prelims Microthemes 2008-2026" PDF (pyq-data.js): for every subtopic, how many
   questions were asked in each year. The number shown is the total for the past 10 years, PYQ_FROM to PYQ_TO (counted back from 2026). The student can type another number;
   only a number that differs from the PDF is saved, in settings.pyqN = {'subject\u0001subtopic': n} (a normal synced setting). The topic picker, the "Asked at least N times"
   shortcut and the coverage line use it (see pyqStats). An empty box = the PDF number again. */
const PYQ_TO=2026, PYQ_FROM=PYQ_TO-9;   /* the last 10 papers (5 in builds index-78 and 79) */
let pyqOpenSub=new Set(), pyqTimer=null, _pyqDef=null;
function pyqManual(){ const m=settings && settings.pyqN; return (m && typeof m==='object') ? m : {}; }
function pyqKey(s,t){ return s+'\u0001'+t; }
/* 'subject\u0001subtopic' -> the PDF's count for PYQ_FROM..PYQ_TO (empty until pyq-data.js has loaded) */
function pyqDefaults(){
  const D=window.PYQ_DATA; if(!D || !D.themes) return {};
  if(_pyqDef && _pyqDef.n===D.themes.length) return _pyqDef.m;
  const m={}, i0=PYQ_FROM-D.from, i1=PYQ_TO-D.from;
  D.themes.forEach(t=>{ let n=0; for(let i=Math.max(0,i0);i<=i1 && i<t[2].length;i++) n+=t[2][i]||0; m[pyqKey(t[0],t[1])]=n; });
  _pyqDef={n:D.themes.length, m:m}; return m;
}
function pyqEditRender(){
  const box=$h('pyqList'); if(!box) return;
  const yr=$h('pyqYears'); if(yr) yr.textContent=PYQ_FROM+' to '+PYQ_TO;
  const D=window.PYQ_DATA;
  if(!D || !D.themes){ box.innerHTML='<p class="empty">The subtopic list could not be loaded. Open the app once with an internet connection and try again.</p>'; const c=$h('pyqClear'); if(c) c.style.display='none'; return; }
  const man=pyqManual(), dm=pyqDefaults(), subs=[], by={};
  D.themes.forEach(t=>{ if(!by[t[0]]){ by[t[0]]=[]; subs.push(t[0]); } by[t[0]].push(t[1]); });
  box.innerHTML=subs.map(s=>{
    const qx=pyqQIndex(), open=pyqOpenSub.has(s), tot=(qx && qx.subj[s]!=null) ? qx.subj[s] : by[s].reduce((a,tp)=>{ const v=man[pyqKey(s,tp)]; return a+(typeof v==='number'?v:dm[pyqKey(s,tp)]); },0);
    const rows=open ? by[s].map(tp=>{ const k=pyqKey(s,tp), v=man[k], has=typeof v==='number';
      return '<label class="pyq-row"><span class="pyq-t">'+escH(tp)+'</span><input type="number" class="num-input'+(has?' pyq-ed':'')+'" inputmode="numeric" min="0" max="999" data-s="'+escH(s)+'" data-t="'+escH(tp)+'" value="'+(has?v:dm[k])+'" placeholder="'+dm[k]+'" oninput="pyqSet(this)" aria-label="Questions asked in the past 5 years: '+escH(tp)+'"></label>'; }).join('') : '';
    return '<div class="card pyq-sub"><button type="button" class="pyq-h" data-s="'+escH(s)+'" onclick="pyqToggle(this)"><span class="pyq-t">'+escH(s)+'</span><b class="pyq-tot">'+tot+'</b><span class="chev">'+(open?'\u25BE':'\u25B8')+'</span></button>'+rows+'</div>';
  }).join('');
  const c=$h('pyqClear'); if(c) c.style.display = Object.keys(man).length ? '' : 'none';
}
function pyqToggle(btn){ const s=btn.getAttribute('data-s'); if(pyqOpenSub.has(s)) pyqOpenSub.delete(s); else pyqOpenSub.add(s); pyqEditRender(); }
function pyqSet(inp){
  const s=inp.getAttribute('data-s'), t=inp.getAttribute('data-t'), k=pyqKey(s,t), raw=String(inp.value).trim(), dm=pyqDefaults();
  const m=settings.pyqN=Object.assign({}, pyqManual());
  if(raw===''){ delete m[k]; } else { const n=Math.max(0,Math.min(999,Math.floor(+raw))); if(!isFinite(n)) return; if(n===dm[k]) delete m[k]; else m[k]=n; }
  if(!Object.keys(m).length) delete settings.pyqN;
  inp.classList.toggle('pyq-ed', typeof m[k]==='number');
  // this subject's total, without redrawing (the box being typed in keeps its focus)
  try{ let tot=0; (window.PYQ_DATA.themes||[]).forEach(th=>{ if(th[0]===s){ const kk=pyqKey(s,th[1]), v=m[kk]; tot+=(typeof v==='number')?v:dm[kk]; } }); { const qx=pyqQIndex(); if(qx && qx.subj[s]!=null) tot=qx.subj[s]; }
    document.querySelectorAll('#pyqList .pyq-h').forEach(b=>{ if(b.getAttribute('data-s')===s){ const e=b.querySelector('.pyq-tot'); if(e) e.textContent=tot; } });
    const c=$h('pyqClear'); if(c) c.style.display = settings.pyqN ? '' : 'none'; }catch(e){}
  clearTimeout(pyqTimer); pyqTimer=setTimeout(pyqFlush, 700);
}
function pyqRefreshViews(){ try{ if(typeof renderFilterTree==='function' && $h('filterTree') && $h('filterTree').offsetParent) renderFilterTree(); if(typeof hyRender==='function') hyRender(); }catch(e){} }
function pyqFlush(){ if(pyqTimer){ clearTimeout(pyqTimer); pyqTimer=null; persistSettings(); pyqRefreshViews(); } }
function pyqClearAll(){
  if(!confirm('Go back to the app\u2019s own numbers for every chapter?')) return;
  delete settings.pyqN; persistSettings(); pyqEditRender(); pyqRefreshViews(); try{ renderProfile(); }catch(e){}
}
/* ---- Upload of the PW OnlyIAS PYQ book: every question is filed under its Civilsdaily subtopic ----
   Each question is matched to the Civilsdaily list by year and wording (pyq-keys.js: first 140 letters of question + options, compared by shared letter pairs, needs a clear
   winner). A match takes that question's subject and subtopic. A question with no match (papers before 2008, and the few that cannot be paired) goes to "Older PYQs - <PW subject>"
   under the subject PYQ with the year as topic. */
let _pyqIdx=null;
function pyqLoadKeys(){ return new Promise(res=>{ if(window.PYQ_KEYS && window.PYQ_DATA) return res(true); const sc=document.createElement('script'); sc.src='pyq-keys.js'; sc.onload=()=>res(!!window.PYQ_KEYS && !!window.PYQ_DATA); sc.onerror=()=>res(false); document.head.appendChild(sc); }); }
function pyqLetters(t){ return String(t||'').toLowerCase().replace(/[^a-z]/g,''); }
function pyqBg(k){ const m=new Map(); for(let i=0;i<k.length-1;i++){ const g=k.substr(i,2); m.set(g,(m.get(g)||0)+1); } return {m:m, n:Math.max(0,k.length-1)}; }
function pyqDice(a,b){ let x=0; a.m.forEach((v,g)=>{ const w=b.m.get(g); if(w) x+=Math.min(v,w); }); const d=a.n+b.n; return d ? 2*x/d : 0; }
function pyqClassify(items){
  if(!_pyqIdx){ _pyqIdx={}; window.PYQ_KEYS.forEach(k=>{ (_pyqIdx[k[0]]=_pyqIdx[k[0]]||[]).push({t:k[1], g:pyqBg(k[2])}); }); }
  const th=(window.PYQ_DATA_OLD||window.PYQ_DATA).themes; let hit=0, extra=0;
  items.forEach(q=>{
    let best=0, second=0, bt=-1;
    const cand=(q.year && _pyqIdx[q.year]) || [];
    if(cand.length){ const g=pyqBg(pyqLetters((q.stem||'')+' '+['a','b','c','d'].map(k=>(q.options||{})[k]||'').join(' ')).slice(0,140));
      cand.forEach(c=>{ const sc=pyqDice(g,c.g); if(sc>best){ second=best; best=sc; bt=c.t; } else if(sc>second) second=sc; }); }
    if(bt>=0 && best>=0.65 && best-second>=0.04){ q.subject=th[bt][0]; q.topic=th[bt][1]; hit++; }
    else { q.subject='PYQ'; q.topic=q.year ? String(q.year) : 'Year not printed'; extra++; }   // no Civilsdaily subtopic: it goes under the subject PYQ, one topic per year
  });
  return {hit:hit, extra:extra};
}
/* ===== Built-in NCERT questions (Arihant NCERT MCQs) =====
   ncert-bank.js (window.NCERT_BANK, rows [subject, question, [A,B,C,D], answer letter, explanation]) is added to the student's own bank once, the same way as the PYQs:
   subject = Economics / Geography / History / Polity, topic "NCERT", exam tag "Arihant NCERT MCQs" (no year, so they are Test series questions, not PYQs).
   settings.ncertSeedV remembers it was done; raise NCERT_BANK_VER when ncert-bank.js gets new questions (tools/build_ncert_bank.py adds PDFs to it).
   Profile > NCERT questions lists them by subject and downloads them as a JSON file that Restore from a file puts back into the app. */
const NCERT_BANK_VER=1, NCERT_TAG='Arihant NCERT MCQs', NCERT_TOPIC='NCERT'; let _ncSeedBusy=false;
function ncertLoadBank(){ return new Promise(res=>{ if(window.NCERT_BANK) return res(true); const sc=document.createElement('script'); sc.src='ncert-bank.js?v='+NCERT_BANK_VER; sc.onload=()=>res(!!window.NCERT_BANK); sc.onerror=()=>res(false); document.head.appendChild(sc); }); }
async function ncertSeed(){
  if(_ncSeedBusy || (settings.ncertSeedV|0)>=NCERT_BANK_VER) return;
  if(session && !session.done){ setTimeout(ncertSeed,60000); return; }   // not in the middle of a test
  _ncSeedBusy=true;
  try{
    if(!(await ncertLoadBank())) return;   // offline on the very first open: tried again next time
    try{ showToast('Loading the NCERT questions into your app (one time, please wait)\u2026','info'); }catch(e){}
    const K='ABCD', items=window.NCERT_BANK.map(r=>({subject:r[0], topic:NCERT_TOPIC, text:r[1], options:r[2].map((t,i)=>({key:K[i],text:t})), correctKey:String(r[3]).toUpperCase(), sourceTag:NCERT_TAG, explanation:r[4]||null}));
    await importFromText(JSON.stringify({bank:items}), true);
    settings.ncertSeedV=NCERT_BANK_VER; persistSettings();
    window.NCERT_BANK=null;
    try{ ncertRender(); }catch(e){}
  }catch(e){ try{ logIssue('ncert-seed-failed', errBrief(e), 'ns'); }catch(x){} }
  finally{ _ncSeedBusy=false; }
}
function isNcertQ(q){ return !!q && q.topic===NCERT_TOPIC && /^Arihant NCERT/i.test(String(q.sourceTag||'')); }
function ncertCounts(){ const m={}; liveBank().forEach(q=>{ if(isNcertQ(q)) m[q.subject]=(m[q.subject]||0)+1; }); return m; }
function ncertRender(){
  const box=$h('ncertList'); if(!box) return;
  const m=ncertCounts(), subs=Object.keys(m).sort(), total=subs.reduce((a,k)=>a+m[k],0);
  if(!total){ box.innerHTML='<p class="empty">'+((settings.ncertSeedV|0)>=NCERT_BANK_VER?'There are no NCERT questions in your app right now.':'The NCERT questions are still being added. Keep the app open with an internet connection for a moment and come back.')+'</p>'; return; }
  box.innerHTML=subs.map(k=>'<div class="lrow" style="cursor:default;"><span>'+escH(k)+'<small>'+fmtN(m[k])+' questions</small></span><button class="secondary" onclick="ncertDownload('+escH(JSON.stringify(JSON.stringify(k)))+')">Download</button></div>').join('')
    + '<button class="primary" style="margin-top:14px;width:100%;" onclick="ncertDownload()">Download all ('+fmtN(total)+')</button>';
}
async function ncertDownload(subjJson){
  try{
    const subj = subjJson ? JSON.parse(subjJson) : null;
    const list=liveBank().filter(q=>isNcertQ(q) && (!subj || q.subject===subj));
    if(!list.length){ showToast('There are no NCERT questions to download yet.','info'); return; }
    const out=[];
    await qEach(list, 500, part=>{ part.forEach(q=>out.push({subject:q.subject, topic:q.topic, text:q.text, options:q.options, correctKey:q.correctKey, sourceTag:q.sourceTag||null, explanation:q.explanation||null})); });
    triggerFileDownload(JSON.stringify({app:'ghatnachakra-test-maker', version:2, exportedAt:new Date().toISOString(), bank:out}), 'NCERT-'+sanitizeFilename(subj||'all-subjects')+'-questions.json');
    showToast(out.length+' question'+(out.length===1?'':'s')+' downloaded.','info');
  }catch(e){ try{ logIssue('ncert-download-failed', errBrief(e), 'nd'); }catch(x){} showToast('Could not download the questions. Please try again.','error'); }
}
/* ===== Shared library (Add questions > Shared library) =====
   Students can put the questions they uploaded into one shared pool and anyone can add a whole file to their own app with one tap.
   A file is one Subject > Topic, exactly like the student's own library (build index-66). Exam tags are NOT used for grouping and are not needed.
   Firestore: sharedLib/{uid}_{hash of "Subject > Topic"}  = file card {owner, ownerName, name, subject, topic, subjects, count, parts, sig, v:2, ncert, status, updatedAt}
              sharedLib/{id}/parts/p{i}                    = {i, items:[question, ...]} (at most 30 questions / 400 KB each, counted in UTF-8 bytes)
   Exam tags are never used for grouping: a file is just Subject > Topic. Built-in PYQs (known exam + year) are never shared (they are in every app). The built-in NCERT questions are shared as "Subject > NCERT"; if two students share them, the list shows only the newest file.
   Every other Subject > Topic file is listed once per student, because two students' "Polity > Preamble" hold different questions (adding both is safe: duplicates are skipped on download).
   Nothing is shared by itself (build index-67): after Save the student is asked Yes / No (slAsk); a Yes marks that upload's questions q.shr=true and only marked questions are sent. A file is re-sent only when its questions changed (sig).
   "Delete my shared history" (slDeleteMine) removes all of this student's files and clears the marks.
   Questions added FROM the library are remembered by content in settings.slSkipQ so they are not shared back; settings.slSkip keeps the names for the "Add again" label.
   Older files of this student (v missing: "Untitled: ..." and test-name files) are removed from the library after the new files are safely there. Needs the sharedLib rule in the Firebase console (see CLAUDE.md). */
const SL_COL='sharedLib', SL_V=2; let _slBusy=false, _slAgain=false, _slTimer=null, _slErr='', _slList=null, _slNote='', _slWaitN=0, _slRetryN=0;
const _slEnc = (typeof TextEncoder!=='undefined') ? new TextEncoder() : null;
function slBytes(s){ return _slEnc ? _slEnc.encode(s).length : String(s).length*3; }   // Firestore limits the size in bytes, not characters (Hindi letters take 3 bytes)
function slOn(){ return true; }   // sharing is no longer a switch: only questions the student said Yes to (q.shr) are ever sent
function setSlShare(v){
  settings.slShare=!!v; prefPersist();
  _slErr=''; _slNote=''; _slWaitN=0; _slRetryN=0;
  if(v) slPublishAll(true);   // the toast comes from slPublishAll once it knows what really happened
  else clearTimeout(_slTimer);
  try{ slRenderStatus(); }catch(e){}
}
function slClean(x,d){ x=String(x==null?'':x).replace(/\s+/g,' ').trim(); return x||d; }
function slName(q){ return (slClean(q.subject,'General')+' \u203A '+slClean(q.topic,'General')).slice(0,120); }
function slTagOf(q){ return slClean(q.sourceTag,'').slice(0,120); }
/* Build index-76: ONE file per test name (the tag, e.g. "Vision IAS Test 1 (6310)") holding every subject and topic of that test; each question keeps its own subject and topic, so
   Download rebuilds the same structure in the student's app. Questions with no tag stay one file per Subject > Topic. PYQ-tagged questions are shared too (no PYQ / test series split any more). */
function slTests(){
  const got=new Set(Array.isArray(settings.slSkipQ)?settings.slSkipQ:[]), m=new Map();
  liveBank().forEach(q=>{
    if(!q || q.arch) return;
    if(!q.shr) return;                           // only questions the student chose to share (Yes after Save)
    if(got.has(csig(q))) return;                 // it came from the Shared library
    const tag=slTagOf(q), s=slClean(q.subject,'General'), t=slClean(q.topic,'General'), k=tag ? 'tag\u0001'+tag.toLowerCase() : s.toLowerCase()+'\u0001'+t.toLowerCase();
    let e=m.get(k); if(!e){ e={name:tag||slName(q), tag:!!tag, subject:s.slice(0,60), topic:tag?'':t.slice(0,60), subjects:new Set(), list:[], ncert:true}; m.set(k,e); }
    e.subjects.add(s.slice(0,60)); e.list.push(q); if(!isNcertQ(q)) e.ncert=false;
  });
  return Array.from(m.values()).sort((a,b)=>a.name.localeCompare(b.name));
}
function slSig(list){ return hashStr(list.map(q=>csig(q)).sort().join('|'))+'.'+list.length; }
function slOwnerName(){ const u=(firebase.auth().currentUser||{}); return String(settings.name||(u.email?u.email.split('@')[0]:'')||'Student').slice(0,40); }
function slErrText(e){
  const c=String(e&&e.code||'').toLowerCase(), m=String(e&&e.message||'');
  if(/permission/.test(c)) return 'The Shared library is not switched on in Firebase yet (permission denied). The app owner needs to add the sharedLib rule.';
  if(/unauthenticated/.test(c)) return 'You are signed out of the online account. Sign in again and retry.';
  if(/resource-exhausted/.test(c)) return 'The online storage limit has been reached for now. Try again later.';
  if(/unavailable|deadline|network|cancelled|aborted/.test(c) || /network|offline|failed to fetch/i.test(m)) return 'Could not reach the Shared library right now. Check the connection and try again.';
  if(/invalid-argument|out-of-range/.test(c) || /too large|longer than|unsupported field|nested array/i.test(m)) return 'A file held data the library cannot store, so it was not shared. Details were logged.';
  return 'Sharing did not finish ('+(c||'unknown error')+'). Details were logged.';
}
/* One question as it goes into the library; null when the download side would refuse it (the same checkBank test) or it is too big for one Firestore document */
function slItem(q){
  if(!q || typeof q.text!=='string' || !Array.isArray(q.options) || !q.correctKey) return null;
  const o={subject:slClean(q.subject,'General'), topic:slClean(q.topic,'General'), text:q.text, options:q.options.map(x=>({key:String(x&&x.key!=null?x.key:''), text:String(x&&x.text!=null?x.text:'')})), correctKey:String(q.correctKey)};
  if(q.num) o.num=String(q.num); if(q.sourceTag) o.sourceTag=String(q.sourceTag); if(q.explanation) o.explanation=String(q.explanation);
  if(checkBank([o]).length) return null;
  o._b=slBytes(JSON.stringify(o)); if(o._b>600000) return null;
  return o;
}
function slItemSig(x){ return csig({text:x.text, options:x.options, correctKey:x.correctKey, subject:x.subject||'General', topic:x.topic||'General', sourceTag:x.sourceTag||null, num:x.num||'', explanation:x.explanation||null}); }
async function slDelete(id){
  const ref=firebase.firestore().collection(SL_COL).doc(id), ps=await ref.collection('parts').get();
  for(const d of ps.docs) await d.ref.delete();
  await ref.delete();
}
async function slPublish(t, mine){
  const fs=firebase.firestore(), id=fbUid+'_'+hashStr((t.tag?'tag|':'')+t.name.toLowerCase()), ref=fs.collection(SL_COL).doc(id), sig=slSig(t.list);
  const old=mine.get(id); if(old && old.sig===sig && old.status==='ready' && old.v===SL_V) return {r:'same', bad:0};
  const items=[]; let bad=0, unread=0;
  await qEach(t.list.slice(), 400, part=>{ part.forEach(q=>{ if(LEAN.has(q) && !hasOwn(q,'text')){ unread++; return; } const o=slItem(q); if(o) items.push(o); else bad++; }); });
  if(unread) return {r:'unread', bad:unread};   // the text could not be read from this device: nothing is sent, the next round tries again
  if(!items.length) return {r:'empty', bad};
  const parts=[]; let cur=[], bytes=0;
  items.forEach(o=>{ const b=o._b; delete o._b; if(cur.length && (cur.length>=30 || bytes+b>400000)){ parts.push(cur); cur=[]; bytes=0; } cur.push(o); bytes+=b; });
  if(cur.length) parts.push(cur);
  const FV=firebase.firestore.FieldValue;
  await ref.set({owner:fbUid, ownerName:slOwnerName(), name:t.name, subject:t.subject, topic:t.topic, subjects:Array.from(t.subjects||[t.subject]).slice(0,30), tag:!!t.tag, count:items.length, parts:parts.length, sig, v:SL_V, ncert:!!t.ncert, status:'uploading', updatedAt:FV.serverTimestamp()});
  for(let i=0;i<parts.length;i+=3) await Promise.all(parts.slice(i,i+3).map((p,j)=>ref.collection('parts').doc('p'+(i+j)).set({i:i+j, items:p})));
  for(let i=parts.length;i<((old&&old.parts)|0);i++){ try{ await ref.collection('parts').doc('p'+i).delete(); }catch(e){} }
  await ref.update({status:'ready', updatedAt:FV.serverTimestamp()});
  return {r:'sent', bad};
}
function slWait(){ if(_slWaitN++<8){ clearTimeout(_slTimer); _slTimer=setTimeout(()=>{ slPublishAll(false); }, 20000); } }
async function slPublishAll(manual){
  if(!slOn()) return;
  if(!fbOk()){ _slNote='Sharing starts as soon as you are signed in to the online account.'; if(manual) showToast(_slNote,'info'); slWait(); try{ slRenderStatus(); }catch(e){} return; }
  if(_slBusy){ _slAgain=true; if(manual) showToast('Sharing is already running. Your tests are checked again right after.','info'); return; }
  if(session && !session.done){ _slNote='Sharing waits while a test is open and continues when it ends.'; if(manual) showToast(_slNote,'info'); slSoon(60000); try{ slRenderStatus(); }catch(e){} return; }
  _slBusy=true; _slAgain=false; _slNote=''; let sent=0, same=0, skipped=0, unread=0, removed=0; const fails=[]; let nTests=0;
  try{
    const fs=firebase.firestore(), snap=await fs.collection(SL_COL).where('owner','==',fbUid).get(), mine=new Map(snap.docs.map(d=>[d.id,d.data()]));
    const tests=slTests(); nTests=tests.length;
    for(const t of tests){
      if(!slOn()) break;
      try{ const r=await slPublish(t, mine); if(r.r==='sent') sent++; else if(r.r==='same') same++; else if(r.r==='unread') unread+=r.bad; skipped+=(r.r==='unread'?0:r.bad); }
      catch(e){ fails.push(e); try{ logIssue('shared-library-publish-failed', t.name+': '+errBrief(e), 'slp'); }catch(x){} }   // one failing file no longer stops the others
    }
    if(!fails.length && !unread && slOn() && (sent+same)>0){   // the new files are there: take away this student's older files (test-name and "Untitled" files), which would show the same questions twice
      for(const [id,d] of mine){ if(d.v===SL_V) continue; try{ await slDelete(id); removed++; }catch(e){ try{ logIssue('shared-library-cleanup-failed', errBrief(e), 'slc'); }catch(x){} } }
    }
    _slErr = fails.length ? slErrText(fails[0])+(fails.length>1?' ('+fails.length+' files could not be shared.)':'') : '';
    const notes=[];
    if(skipped) notes.push(skipped+' question'+(skipped===1?' was':'s were')+' not shared because '+(skipped===1?'it is':'they are')+' too long or not in a valid format.');
    if(unread) notes.push(unread+' question'+(unread===1?'':'s')+' could not be read from this device; they will be tried again.');
    if(removed) notes.push(removed+' older file'+(removed===1?'':'s')+' replaced by the Subject \u203A Topic files.');
    _slNote=notes.join(' ');
    if(manual){
      if(fails.length) showToast(_slErr+(sent?' ('+sent+' file'+(sent===1?'':'s')+' were shared.)':''),'error');
      else if(sent) showToast('Shared '+sent+' file'+(sent===1?'':'s')+' (Subject \u203A Topic) to the library.','info');
      else if(!nTests) showToast('Nothing to share yet. After you save questions, choose Yes when asked.','info');
      else showToast('Your questions are already in the Shared library.','info');
    }
    if(fails.length || unread){ if(_slRetryN++<3) slSoon(120000); } else _slRetryN=0;
    if(sent || removed) _slList=null;
  }catch(e){
    _slErr=slErrText(e); try{ logIssue('shared-library-publish-failed', errBrief(e), 'slp'); }catch(x){}
    if(manual) showToast(_slErr,'error'); if(_slRetryN++<3) slSoon(120000);
  }
  finally{
    _slBusy=false; try{ slRenderStatus(); }catch(e){}
    if(_slAgain) slSoon(2000);
    try{ const b=$h('slBody'); if(_slList===null && b && b.style.display!=='none') slLoad(true); }catch(e){}
  }
}
/* Asked once after every Save (build index-67): Yes marks this upload's questions to be shared (q.shr) and sends them; No / the cross leaves them private. */
function slAsk(newQs){
  const m=new Map(); newQs.forEach(q=>{ const k=slName(q); m.set(k,(m.get(k)||0)+1); });
  if(!m.size) return;
  const g=impGroups(newQs.map(q=>({subject:slClean(q.subject,'General'),topic:slClean(q.topic,'General')})));
  const tg=new Set(newQs.map(q=>slTagOf(q))), tag0=(tg.size===1?[...tg][0]:'');   // the one test name of this upload (empty when the questions carry different names)
  const old=document.getElementById('slAskOv'); if(old) old.remove();
  const o=document.createElement('div'); o.id='slAskOv';
  o.style.cssText='position:fixed;left:0;right:0;top:0;bottom:0;z-index:9100;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;';
  const rows='<div class="imp-sum" style="margin:0 0 12px;">'+impRows(g,'share:')+'</div>';
  o.innerHTML='<div style="'+PA_SHEET+'"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><b style="font-size:16px;">Share these questions?</b><button class="secondary sm" id="slAskX" aria-label="Close">\u2715</button></div>'
    +'<label for="slAskTag" class="bt-lab" style="margin-top:8px;">Test name <span>the shared file is named like this, you can change it</span></label>'
    +'<input type="text" id="slAskTag" class="tag-input" style="width:100%;box-sizing:border-box;margin-bottom:8px;" placeholder="e.g. Vision IAS Test 1 (6310)" autocomplete="off" value="'+escH(tag0)+'">'
    +'<p style="margin:4px 0 6px;font-size:13.5px;">Add this upload to the Shared library so other students can download it?</p>'
    +rows
    +'<div style="display:flex;gap:8px;"><button class="secondary" id="slAskNo" style="flex:1;">No</button><button class="primary" id="slAskYes" style="flex:1;">Yes, share</button></div></div>';
  document.body.appendChild(o);
  const shut=()=>{ o.remove(); };
  o.onclick=e=>{ if(e.target===o) shut(); };
  o.querySelector('#slAskX').onclick=shut; o.querySelector('#slAskNo').onclick=shut;
  o.querySelector('#slAskYes').onclick=()=>{
    const nt=((o.querySelector('#slAskTag')||{}).value||'').replace(/\s+/g,' ').trim().slice(0,120);
    shut();
    newQs.forEach(q=>{ if(!q || q.arch) return; q.shr=true; if(nt && nt!==slTagOf(q)){ q.sourceTag=nt; try{ qInvalidate(q); }catch(e){} } try{ markDirty(q); _cs.delete(q.id); persistQuestion(q); }catch(e){} });   // the mark is saved with the question
    slPublishAll(true);
  };
}
/* In-app yes/no box (with a close cross). The browser's own confirm() box can be blocked or silently answered "No" (installed web app, "prevent more dialogs"), which made the button look dead. */
function slConfirm(title, msg, yes){
  return new Promise(res=>{
    const old=document.getElementById('slCfOv'); if(old) old.remove();
    const o=document.createElement('div'); o.id='slCfOv';
    o.style.cssText='position:fixed;left:0;right:0;top:0;bottom:0;z-index:9200;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;';
    o.innerHTML='<div style="'+PA_SHEET+'"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><b style="font-size:16px;">'+escH(title)+'</b><button class="secondary sm" id="slCfX" aria-label="Close">\u2715</button></div>'
      +'<p style="margin:8px 0 12px;font-size:13.5px;">'+escH(msg)+'</p>'
      +'<div style="display:flex;gap:8px;"><button class="secondary" id="slCfNo" style="flex:1;">Cancel</button><button class="primary" id="slCfYes" style="flex:1;">'+escH(yes)+'</button></div></div>';
    document.body.appendChild(o);
    const done=v=>{ o.remove(); res(v); };
    o.onclick=e=>{ if(e.target===o) done(false); };
    o.querySelector('#slCfX').onclick=()=>done(false); o.querySelector('#slCfNo').onclick=()=>done(false); o.querySelector('#slCfYes').onclick=()=>done(true);
  });
}
/* Build index-77: the result of "Delete my shared history" stays on screen under the buttons (toasts vanish in a few seconds) until the student closes it or taps the button again. */
function slDelShow(text, kind){
  const e=$h('slDelMsg'); if(!e) return;
  if(!text){ e.style.display='none'; e.innerHTML=''; return; }
  const col = kind==='error' ? 'var(--red)' : (kind==='ok' ? 'var(--green,#1a7f4b)' : 'var(--muted)');
  e.style.display='flex'; e.style.borderColor=col;
  e.innerHTML='<span style="flex:1;color:'+col+';">'+escH(text)+'</span><button type="button" class="secondary sm" onclick="slDelShow(\'\')" aria-label="Close">\u2715</button>';
}
function slDelErr(e){ return /permission/i.test(String(e&&e.code||'')) ? 'Firebase did not allow the delete (permission denied). The sharedLib rule must let the owner delete the files and their parts.' : slErrText(e); }
/* Each student can delete everything they ever shared (their own files only) and clear the marks, so nothing is re-sent by mistake.
   Build index-73: own yes/no box instead of confirm(); one file that fails no longer stops the others; the marks are cleared even if a file failed; the result always says what happened. */
async function slDeleteMine(btn){
  if(!fbOk()){ showToast('Sign in to the online account first.','error'); return; }
  if(!(await slConfirm('Delete my shared history?','Everything you have shared in the Shared library will be deleted. Questions other students already downloaded stay with them, and your own questions stay in your app.','Delete'))) return;
  const lbl=btn?btn.textContent:'';
  slDelShow('');
  if(btn){ btn.disabled=true; btn.textContent='Deleting\u2026'; }
  let found=0, gone=0, failed=0, firstErr=null;
  try{
    const snap=await firebase.firestore().collection(SL_COL).where('owner','==',fbUid).get();
    found=snap.size;
    for(const d of snap.docs){
      try{ await slDelete(d.id); gone++; }
      catch(e){ failed++; if(!firstErr) firstErr=e; try{ logIssue('shared-library-delete-failed', errBrief(e), 'sldm'); }catch(x){} }
      if(btn) btn.textContent='Deleting '+(gone+failed)+'/'+found+'\u2026';
    }
  }catch(e){ firstErr=e; failed=failed||1; try{ logIssue('shared-library-delete-failed', errBrief(e), 'sldm'); }catch(x){} }
  try{
    const list=bank.filter(q=>q.shr);
    if(list.length){ await qHydrate(list,true); list.forEach(q=>{ delete q.shr; markDirty(q); _cs.delete(q.id); qInvalidate(q); persistQuestion(q); }); }
  }catch(e){ try{ logIssue('shared-library-delete-failed', 'marks: '+errBrief(e), 'sldm'); }catch(x){} }
  _slList=null;
  let msg, kind;
  if(failed){ msg=(found? 'Deleted '+gone+' of '+found+' file'+(found===1?'':'s')+'. ' : '')+slDelErr(firstErr)+' Tap Delete my shared history again to retry.'; kind='error'; }
  else if(!found){ msg='No shared files of yours were found on this sign-in. Nothing was uploaded, or the files were shared before you signed in with Google (they belong to the earlier sign-in and cannot be removed from this account).'; kind='info'; }
  else { msg='Done. '+gone+' shared file'+(gone===1?'':'s')+' deleted from the Shared library. Your own questions are untouched.'; kind='ok'; }
  slDelShow(msg, kind); showToast(msg, kind==='error'?'error':'info');
  if(btn){ btn.disabled=false; btn.textContent=lbl; }
  try{ slLoad(true); }catch(e){}
}
function slToggleOpen(){
  const b=$h('slBody'), btn=$h('slOpenBtn'); if(!b) return;
  const open=b.style.display==='none'; b.style.display=open?'':'none'; if(btn) btn.textContent=open?'Close':'Open';
  if(open){ try{ slLoad(false); }catch(e){} }
}
function slSoon(ms){ if(!slOn()) return; clearTimeout(_slTimer); _slTimer=setTimeout(()=>{ slPublishAll(false); }, ms||15000); }
function slRenderStatus(){
  const e=$h('slStatus'); if(!e) return;
  let t = 'Nothing is shared automatically. After you save questions you are asked once; only a Yes adds them here, one file for each test name.';
  if(_slErr) t+=' '+_slErr; if(_slNote) t+=' '+_slNote;
  e.textContent=t;
  const sw=$h('slToggle'); if(sw) sw.checked=slOn();
}
function slSubj(v){ if(v.subject) return String(v.subject); const i=String(v.name||'').indexOf('\u203A'); return i>0 ? String(v.name).slice(0,i).trim() : 'Other tests'; }
function slTopicOf(v){ if(v.subject && v.topic) return String(v.topic); return String(v.name||''); }
function slIsNcert(v){ return v.ncert===true || /^NCERT:/i.test(String(v.name||'')); }
async function slLoad(force){
  slRenderStatus();
  const box=$h('slList'); if(!box) return;
  if(!fbOk()){ box.innerHTML='<p class="empty">The Shared library needs the online account. Open the app with an internet connection and sign in.</p>'; return; }
  if(_slList && !force){ slDraw(); return; }
  box.innerHTML='<p class="empty">Loading\u2026</p>';
  try{
    const snap=await firebase.firestore().collection(SL_COL).orderBy('updatedAt','desc').limit(500).get();
    const seen=new Set(), out=[];   // only the built-in NCERT files are listed once (the newest); every student's other files are listed
    snap.docs.map(d=>({id:d.id, ...d.data()})).filter(v=>v.status==='ready' && v.name).forEach(v=>{
      if(slIsNcert(v)){ const k=String(v.name).toLowerCase(); if(seen.has(k)) return; seen.add(k); }
      out.push(v);
    });
    _slList=out; _slErr=''; slDraw(); slRenderStatus();
  }catch(e){ _slErr=slErrText(e); box.innerHTML='<p class="empty">'+escH(_slErr)+'</p>'; slRenderStatus(); }
}
function slMs(v){ try{ return v.updatedAt&&v.updatedAt.toMillis ? v.updatedAt.toMillis() : Date.now(); }catch(e){ return Date.now(); } }
function slDraw(){
  const box=$h('slList'); if(!box) return;
  const L=(_slList||[]).slice();
  if(!L.length){ box.innerHTML='<p class="empty">Nothing here yet. When a student chooses to share an upload, it appears here.</p>'; return; }
  L.sort((a,b)=>slMs(b)-slMs(a));   // the latest one is at the top (build index-76)
  const got=new Set((settings.slSkip||[]).map(x=>String(x).toLowerCase()));
  box.innerHTML=L.map(v=>{
    const mine=v.owner===fbUid, when=v.updatedAt&&v.updatedAt.toMillis?new Date(v.updatedAt.toMillis()).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'';
    const subs=Array.isArray(v.subjects)?v.subjects.filter(Boolean):[], st=subs.length>1?' \u00b7 '+escH(subs.slice(0,3).join(', '))+(subs.length>3?' +'+(subs.length-3):''):'';
    const sub=fmtN(v.count)+' question'+((v.count|0)===1?'':'s')+st+' \u00b7 '+(mine?'shared by you':'shared by '+escH(v.ownerName||'a student'))+(when?' \u00b7 '+when:'');
    const btn=mine ? '<button class="secondary sm" onclick="slRemove(\''+escH(v.id)+'\',this)">Remove</button>' : '<button class="primary sm" onclick="slDownload(\''+escH(v.id)+'\',this)">'+(got.has(String(v.name).toLowerCase())?'Add again':'Download')+'</button>';
    return '<div class="lrow" style="cursor:default;"><span>'+escH(String(v.name||'').slice(0,120))+'<small>'+sub+'</small></span>'+btn+'</div>';
  }).join('');
}
async function slDownload(id, btn){
  const old=btn.textContent; btn.disabled=true; btn.textContent='Adding\u2026';
  try{
    const fs=firebase.firestore(), ref=fs.collection(SL_COL).doc(id), m=await ref.get();
    if(!m.exists){ showToast('That file is no longer in the library.','error'); _slList=null; slLoad(true); return; }
    const md=m.data(), ps=await ref.collection('parts').orderBy('i').get();
    if(ps.size<(md.parts|0) || md.status!=='ready'){ showToast('That file is still being uploaded. Try again in a minute.','error'); btn.textContent=old; btn.disabled=false; return; }
    const all=[]; ps.docs.forEach(d=>(d.data().items||[]).forEach(x=>all.push(x)));
    const good=[]; let bad=0, firstErr='';
    all.forEach(x=>{ const e=checkBank([{...x}]); if(e.length){ bad++; if(!firstErr) firstErr=e[0]; } else good.push(x); });   // one bad question no longer spoils the whole file
    if(bad){ try{ logIssue('shared-library-bad-file', bad+' of '+all.length+': '+firstErr, 'slb'); }catch(x){} }
    if(!good.length){ showToast('This file looks damaged and was not added.','error'); btn.textContent=old; btn.disabled=false; return; }
    const r=await importFromText(JSON.stringify({bank:good}), true, true);
    if(!r){ showToast('The questions could not be added to your app. Please try again.','error'); btn.textContent='Try again'; btn.disabled=false; return; }   // before, "Added" showed even when this failed
    const skip=Array.isArray(settings.slSkip)?settings.slSkip.slice():[]; if(!skip.some(x=>String(x).toLowerCase()===String(md.name).toLowerCase())) skip.push(String(md.name).slice(0,120));
    settings.slSkip=skip.slice(-300);
    if(!slIsNcert(md)){ const set=new Set(Array.isArray(settings.slSkipQ)?settings.slSkipQ:[]); good.forEach(x=>set.add(slItemSig(x))); settings.slSkipQ=Array.from(set).slice(-4000); }   // so they are not shared back
    prefPersist();
    showToast((r.added?('Added '+r.added+' question'+(r.added===1?'':'s')):'Nothing new: these questions are already in your app')+(r.added&&r.dupes?(' ('+r.dupes+' already in your app)'):'')+(bad?('. '+bad+' damaged question'+(bad===1?' was':'s were')+' skipped'):'')+'.', bad?'info':'success');
    btn.textContent=r.added?'Added \u2713':'Already added';
  }catch(e){ try{ logIssue('shared-library-download-failed', errBrief(e), 'sld'); }catch(x){} showToast(slErrText(e),'error'); btn.textContent=old; btn.disabled=false; return; }
  btn.disabled=false;
}
async function slRemove(id, btn){
  if(!confirm('Remove this file from the Shared library? Questions already added to other students\u2019 apps stay with them.')) return;
  btn.disabled=true;
  try{ await slDelete(id); _slList=null; showToast('Removed from the Shared library.','info'); slLoad(true); }
  catch(e){ showToast(slErrText(e),'error'); btn.disabled=false; }
}
/* ===== Choose your own: PYQs or Test series (build index-49) =====
   A question is a PYQ when one of its exam tags is a recognised exam with a year ("UPSC Prelims 2019", "UPPSC Pre 2018"); it belongs to Test series when it has any other tag
   ("PW Test 5") or no tag at all. A question with both kinds of tag is in both. The student's choice (settings.tkind) is remembered. PYQs are sorted by Civilsdaily subtopic
   with the year filter; Test series are listed by subject only (a subtopic can still be set when uploading). Flagged questions are always available. */
function testKindNow(){ return 'series'; }   /* the PYQs | Test series buttons are gone (build index-63): the app is test series only */
function examKnown(key){ return !!key && key!=='miscellaneous'; }
function qIsPyq(q){ return examEntries(q.sourceTag).some(e=>e.year && examKnown(e.key)); }
function qIsSeries(q){ const es=examEntries(q.sourceTag); return !es.length || es.some(e=>!(e.year && examKnown(e.key))); }
function qKindOk(q){ return true; }   /* build index-76 (owner's order): no split between PYQs and test series; every question is in the same pool, with or without an exam tag */
function testPool(){ return liveBank().filter(qKindOk); }
function renderKindRow(){
  const el=document.getElementById('kindRow'); if(!el) return; const k=testKindNow();
  el.innerHTML=[['pyq','PYQs','UPSC papers, by subtopic'],['series','Test series','by subject']].map(c=>'<button type="button" class="modebtn'+(k===c[0]?' active-mode':'')+'" onclick="setTestKind(\''+c[0]+'\')">'+c[1]+'</button>').join('');   // no small caption under PYQs / Test series
}
function setTestKind(k){
  k = k==='series' ? 'series' : 'pyq'; if(k===testKindNow()) return;
  settings.tkind=k; persistSettings();
  testFilterSel=null; testMixFlagged=false; examSel=new Set(); serSel=new Set(); yearFrom=null; yearTo=null;   // the choices of the other list do not apply to this one
  renderKindRow(); try{ renderFilterTree(); }catch(e){} try{ updateFilterSummary(); }catch(e){}
}
/* subtopic and subject suggestions for the upload screen: the Civilsdaily list, the student's own names (settings.myTopics) and what the bank already uses */
function pyqSubjects(){ const D=window.PYQ_DATA; return D&&D.themes ? Array.from(new Set(D.themes.map(t=>t[0]))) : []; }
function pyqSubjFor(name){
  const D=window.PYQ_DATA; if(!D||!D.themes) return null; const syn={economy:'economics',economic:'economics',technology:'tech',science:'science',relations:'relations'};
  const tk=x=>(String(x).toLowerCase().replace(/&/g,' and ').match(/[a-z]+/g)||[]).map(w=>syn[w]||w).filter(w=>w!=='and'&&w!=='the'&&w!=='of'&&w!=='indian'&&w!=='india');
  const a=new Set(tk(name)); if(!a.size) return null; let best=null, bs=0;
  pyqSubjects().forEach(sj=>{ const b=new Set(tk(sj)); let n=0; b.forEach(w=>{ if(a.has(w)) n++; }); const sc=n/Math.max(1,Math.min(a.size,b.size)); if(sc>bs){ bs=sc; best=sj; } });
  return bs>=0.5 ? best : null;
}
function pyqTopicsFor(subject){
  const D=window.PYQ_DATA; if(!D||!D.themes) return []; const sj=pyqSubjFor(subject);
  return D.themes.filter(t=>!sj || t[0]===sj).map(t=>t[1]);
}
function myTopicsFor(subject){ const m=settings.myTopics||{}, k=Object.keys(m).find(x=>x.toLowerCase()===String(subject||'').trim().toLowerCase()); return k ? m[k] : []; }
function rememberTopics(list){   // a subtopic name typed for a test is kept for next time, unless the Civilsdaily list already has it
  let ch=false; const m=Object.assign({}, settings.myTopics||{});
  list.forEach(q=>{ const s=(q.subject||'').trim(), t=(q.topic||'').trim(); if(!s||!t||t==='General') return;
    if(chapterTopicsFor(s||'-').some(x=>x.toLowerCase()===t.toLowerCase())) return;
    const k=Object.keys(m).find(x=>x.toLowerCase()===s.toLowerCase())||s; const a=(m[k]||[]).slice();
    if(!a.some(x=>x.toLowerCase()===t.toLowerCase())){ a.push(t); m[k]=a.slice(-200); ch=true; } });
  if(ch){ settings.myTopics=m; persistSettings(); }
}
/* one shared <datalist> for the subtopic boxes that are drawn later (merge screen, question editor) */
function topicDL(){
  let dl=document.getElementById('topicDL'); if(!dl){ dl=document.createElement('datalist'); dl.id='topicDL'; document.body.appendChild(dl); }
  const all=new Set(); chapterTopicsFor('').forEach(t=>all.add(t)); Object.values(settings.myTopics||{}).forEach(a=>a.forEach(t=>all.add(t))); bank.forEach(q=>{ if(q.topic) all.add(q.topic); });
  dl.innerHTML=Array.from(all).sort((x,y)=>x.localeCompare(y)).map(t=>'<option value="'+escH(t)+'">').join(''); return 'topicDL';
}
function saveProfile(){
  settings.name=$h('pfName').value.trim().slice(0,30);
  settings.examName=$h('pfExam').value.trim().slice(0,40);
  persistSettings(); renderHome(); renderProfile();
}
function renderThemeSeg(){
  const cur=themePref();
  ['light','auto','dark'].forEach(k=>{ const b=$h('thm-'+k); if(b) b.classList.toggle('on',k===cur); });
}
function renderLookSeg(){
  const cur=(settings.look==='new')?'new':'classic';
  ['new','classic'].forEach(k=>{ const b=$h('look-'+k); if(b) b.classList.toggle('on',k===cur); });
}
function setLookPref(k){ settings.look=(k==='classic')?'classic':'new'; persistSettings(); applyLook(); renderLookSeg(); }
function setThemePref(k){ saveThemePref(k); settings.theme=k; persistSettings(); applyTheme(); renderThemeSeg(); try{ renderProfile(); }catch(e){} }
function deleteAllFromSettings(){ switchTab('bank'); bkSet('lib'); window.scrollTo(0,0); requestDelete('all'); }

/* ===== Spaced repetition screens: Home tile, start pop-up, review test, Profile settings ===== */
/* Which questions are compared for repeats during revision: the questions of the topics that `seed` belongs to, plus exact repeats of them filed in
   other topics (found with a cheap fingerprint, no word-by-word comparison). The rest of the bank is left alone. */
function revScopeFor(seed, pool){
  const keys=new Set(), sigs=new Set(), tk=q=>(q.subject||'General')+'\u0001'+(q.topic||'General');
  seed.forEach(q=>{ keys.add(tk(q)); sigs.add(qKey1(q)); const s2=qKey2(q); if(s2) sigs.add('2'+s2); });
  return (pool||bank).filter(q=>{ if(keys.has(tk(q)) || sigs.has(qKey1(q))) return true; const s2=qKey2(q); return !!s2 && sigs.has('2'+s2); });
}
function srDue(){
  const c=srCfg(); if(!c.on) return [];
  const today=localDayStr(), seed=[];
  bank.forEach(q=>{ const sr=srClean(q.sr); if((sr && sr.d<=today) || (q.ls && localDayStr(new Date(q.ls))===today)) seed.push(q); });
  if(!seed.length) return [];
  const cl=qClusters(simOn(), revScopeFor(seed)), seenToday=new Set();
  seed.forEach(q=>{ if(q.ls && localDayStr(new Date(q.ls))===today){ const k=cl.map.get(q); if(k) seenToday.add(k); } });   // any copy answered today counts for all copies
  return uniqQs(seed.filter(q=>{ const sr=srClean(q.sr); return sr && sr.d<=today && !seenToday.has(cl.map.get(q)); }), cl);
}
function srFmtDay(day){
  const p=day.split('-').map(Number), d=new Date(p[0],p[1]-1,p[2]), o={day:'numeric',month:'short'};
  if(p[0]!==new Date().getFullYear()) o.year='numeric';
  return d.toLocaleDateString(undefined,o);
}
/* ===== Revision: one pool of questions pending for revision. The student picks how many to revise (100, 200 or their own number) and may set a daily budget. ===== */
function revPending(){ return smartOn() ? smartDue() : srDue(); }
function revBudget(){ const b=+settings.revBudget; return b>0 ? Math.floor(b) : 0; }
function revDoneToday(){ const e=(settings.dayLog||{})[localDayStr()]; return e ? (e.r||0) : 0; }
function renderRevTile(){
  const box=$h('hmRev'); if(!box) return;
  const n=revPending().length, B=revBudget(), done=revDoneToday(), d=examDays();
  /* Line 1: how many are waiting. Line 2: how today is going against the budget, and, when the exam date is known, how many a day it takes to clear everything before it. */
  $h('rvText').innerHTML = n ? '<b>'+n+'</b> to revise' : 'All caught up';
  const need = (n && d!==null && d>0) ? Math.ceil(n/d) : 0;   // a day, to clear what is pending before the exam
  let sub='', warn=false;
  if(B){
    const left=Math.min(B-done,n);   // never more to go than is actually pending
    sub = (done>=B) ? 'Today\u2019s '+B+' done \u2713' : 'Today '+done+'/'+B+(left>0?' \u00b7 '+left+' to go':'');
    if(need && B<need){ sub+=' \u00b7 need '+need+' a day'; warn=true; }
  } else if(n){
    sub = need ? 'About '+need+' a day clears it by the exam' : '';
  }
  const sb=$h('rvSub'); sb.innerHTML = sub ? sub+(B?' <u>edit</u>':'') : (B?'<u>edit</u>':'');
  sb.className = 'muted'+(warn?' warn':'')+(B?' tap':'');
  sb.onclick = B ? rvToggleBudget : null; if(B) sb.setAttribute('role','button'); else sb.removeAttribute('role');
  sb.style.display = (sub || B) ? '' : 'none';
  $h('rvStart').disabled=!n;
  $h('rvBudBtn').style.display = (!B && n) ? '' : 'none';   // only when it is needed: something is pending and no budget is set yet
  if(!B && !n) $h('rvBudBox').style.display='none';
  document.querySelectorAll('#rvBudBox .chips button[data-v]').forEach(b=>b.classList.toggle('on',+b.dataset.v===B));
  $h('rvBudCustom').classList.toggle('on', B>0 && B!==100 && B!==200);
  $h('rvBudClear').style.display = B ? '' : 'none';
}
function rvToggleBudget(){ const b=$h('rvBudBox'); b.style.display = b.style.display==='none' ? '' : 'none'; }
function rvSetBudget(n){ settings.revBudget = n>0 ? Math.min(5000,Math.floor(n)) : 0; persistSettings(); $h('rvBudCustomRow').style.display='none'; $h('rvBudBox').style.display='none'; renderRevTile(); }
function rvBudgetCustom(){ $h('rvBudCustomRow').style.display='flex'; const i=$h('rvBudInput'), B=revBudget(); i.value = (B && B!==100 && B!==200) ? B : ''; i.focus(); }
function rvSaveCustomBudget(){ const n=parseInt($h('rvBudInput').value,10); if(!(n>0)){ showToast('Type a number first.','info'); return; } rvSetBudget(n); }
function openRevision(){
  const due=revPending();
  if(!due.length){ renderRevTile(); showToast('Nothing is pending for revision right now.','info'); return; }
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  const N=due.length, B=revBudget(), left=Math.max(0,B-revDoneToday());
  $h('srTitle').textContent='Revision';
  $h('srPending').textContent=N+' question'+(N===1?'':'s')+' pending.';
  $h('srChoices').innerHTML='<button class="sr-pick" onclick="startReview(10)"><b>10</b></button>'
    +'<button class="sr-pick" onclick="startReview(50)"><b>50</b></button>'
    +'<button class="sr-pick" onclick="startReview(100)"><b>100</b></button>'
    +'<button class="sr-pick" onclick="rvCustom()"><b>Custom</b></button>'
    +((B && left>0) ? '<button class="sr-pick all" onclick="startReview('+left+')"><b>Today\'s budget: '+left+'</b></button>' : '');
  $h('srCustomRow').style.display='none';
  if(smartOn()){ $h('srBreakWrap').style.display='none'; }
  else { $h('srBreakWrap').style.display=''; const g={}; due.forEach(q=>{ const o=srClean(q.sr).o; g[o]=(g[o]||0)+1; });
    $h('srBreak').innerHTML = Object.keys(g).sort().map(o=>'<div class="sr-line"><b>'+g[o]+'</b> question'+(g[o]===1?'':'s')+' from '+srFmtDay(o)+'</div>').join(''); }
  $h('srOverlay').classList.add('open');
}
function rvCustom(){ $h('srCustomRow').style.display='flex'; const i=$h('srCustomInput'); i.value=''; i.focus(); }
function rvStartCustom(){ const n=parseInt($h('srCustomInput').value,10); if(!(n>0)){ showToast('Type how many questions first.','info'); return; } startReview(n); }
function closeSr(){ $h('srOverlay').classList.remove('open'); }
function startReview(n){     // n = how many to revise; 0 = everything pending. The timer starts here.
  closeSr();
  if(session && !session.done){ switchTab('test'); showToast('Finish your current test first.','warn'); return; }
  const smart=smartOn(), due=revPending();
  if(!due.length){ showToast('Nothing is pending for revision right now.','info'); renderHome(); return; }
  const k=(n>0 && n<due.length) ? n : due.length;
  const picked = smart ? due.slice(0,k)   // already ordered: most forgotten and most important first
    : shuffle(due).sort((a,b)=>srClean(a.sr).d.localeCompare(srClean(b.sr).d)).slice(0,k);   // longest-waiting first
  testMode='practice'; try{ setTestMode('practice'); }catch(e){}
  switchTab('test'); beginSession(shuffle(picked), smart?'smart':'review');
}
/* Profile: on/off switch and the day schedule */
function renderSrSettings(){
  try{ renderRevMode(); }catch(e){}
  { const w=$h('wyOnChk'); if(w) w.checked=wyOn(); }
  const c=srCfg(), chk=$h('srOnChk'); if(!chk) return;
  c.on = settings.srOn!==false;
  chk.checked=c.on; $h('srSettingsBody').style.display = c.on ? '' : 'none';
  $h('srSchedChips').innerHTML = c.sched.map((d,i)=>'<button class="on" onclick="srRemoveStep('+i+')" aria-label="Remove day '+d+'">Day '+d+' ✕</button>').join('');
}
/* Profile: automatic un-flagging after 2 right answers in a row (off unless the student turns it on) */
function autoUnflagOn(){ return !!(settings && settings.autoUnflag===true); }
function setAutoUnflag(on){ settings.autoUnflag=!!on; persistSettings(); }

/* ---------- Duplicate cleaner (Profile) ----------
   "Duplicate" = the same test as the import guard: identical text, options and correct answer (importSig). Copies inside ONE topic are merged
   automatically; a question that sits in DIFFERENT topics is shown to the student, who picks the topic to keep it in. Nothing is lost:
   attempts, wrong counts, flag, issue mark, review schedule, exam tags and explanation of every copy are folded into the kept question. */
let dupState = null;
function dupTopicKey(q){ return (q.subject||'General')+'\u0001'+(q.topic||'General'); }
function dupScan(){
  const m=new Map();
  liveBank().forEach(q=>{ const k=qKey0(q); if(!k) return; if(!m.has(k)) m.set(k,[]); m.get(k).push(q); });
  return [...m.values()].filter(g=>g.length>1);
}
function dupBetter(a,b){ return ((b.attemptCount||0)-(a.attemptCount||0)) || (((b.explanation?1:0))-((a.explanation?1:0))); }
function dupMerge(keep, others){
  const all=[keep,...others];
  keep.attemptCount = all.reduce((n,x)=>n+(x.attemptCount||0),0);
  keep.wc = all.reduce((n,x)=>n+(x.wc||0),0);
  const latest = all.reduce((a,b)=>((b.ls||0)>(a.ls||0)?b:a), keep);
  keep.rs = (latest.ls||0)>0 ? (latest.rs||0) : Math.max(...all.map(x=>x.rs||0));   // right-in-a-row follows the copy answered most recently
  keep.ls = Math.max(...all.map(x=>x.ls||0));
  keep.flagged = all.some(x=>x.flagged);
  keep.issue = all.some(x=>x.issue);
  const srs = all.map(x=>srClean(x.sr)).filter(Boolean).sort((a,b)=>a.d.localeCompare(b.d));
  keep.sr = srs[0] || null;                                                           // the most urgent review date wins
  if(keep.flagged && !srClean(keep.sr)) srOnFlag(keep,true);
  const have=tagParts(keep.sourceTag), low=new Set(have.map(x=>x.toLowerCase())); let add=[];
  others.forEach(o=>tagParts(o.sourceTag).forEach(t=>{ if(!low.has(t.toLowerCase())){ low.add(t.toLowerCase()); add.push(t); } }));
  if(add.length) keep.sourceTag = have.concat(add).join(', ');
  if(!keep.explanation){ const o=others.find(x=>x.explanation); if(o) keep.explanation=o.explanation; }
  if(!keep.num){ const o=others.find(x=>x.num); if(o) keep.num=o.num; }
}
function dupApply(keep, others){   // merge, save the kept question, then remove the extra copies
  dupMerge(keep, others);
  persistQuestion(keep);
  const rb=renderBank, rh=renderHistory; renderBank=function(){}; renderHistory=function(){};
  try{ others.forEach(o=>deleteQuestion(o.id)); } finally { renderBank=rb; renderHistory=rh; }
}
function dupBox(html){
  let o=document.getElementById('dupBox');
  if(!o){ o=document.createElement('div'); o.id='dupBox'; o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10002;display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;'; document.body.appendChild(o); }
  o.innerHTML='<div class="card" style="max-width:420px;width:100%;max-height:92vh;overflow:auto;margin:0;">'+html+'</div>';
}
function dupClose(){ const o=document.getElementById('dupBox'); if(o) o.remove(); }
function dupOpen(){
  if(session && !session.done){ showToast('Finish or leave your current test first.','warn'); return; }
  const groups=dupScan();
  if(!groups.length){ showToast('No duplicate questions found.','success'); return; }
  let same=0, cross=0;
  const plan=groups.map(g=>{ const by=new Map(); g.forEach(q=>{ const k=dupTopicKey(q); if(!by.has(k)) by.set(k,[]); by.get(k).push(q); });
    const lists=[...by.values()]; same+=lists.reduce((n,l)=>n+l.length-1,0); if(lists.length>1) cross++; return lists; });
  dupState={plan, removed:0, auto:0, chosen:0, queue:[], i:0};
  dupBox('<h3 style="margin:0 0 8px;">Remove duplicates</h3>'
    +'<p style="margin:0 0 6px;">Found <b>'+groups.length+'</b> repeated question'+(groups.length===1?'':'s')+'.</p>'
    +''
    +''
    +''
    +'<div class="row pair" style="justify-content:flex-end;gap:8px;"><button class="secondary" onclick="dupClose()">Cancel</button><button class="primary" onclick="dupStart()">Merge now</button></div>');
}
const DUP_GENERIC=/^(general|other|others|misc|miscellaneous|mixed|uncategori[sz]ed|unsorted|default|none|untitled|various)$/i;
function dupTopicSize(q){ const k=dupTopicKey(q); let n=0; liveBank().forEach(x=>{ if(dupTopicKey(x)===k) n++; }); return n; }
/* Which copy stays when the same question sits in several topics: the most specific topic first, then the one with an explanation,
   then the one practised most, then the one added first (that is where it was originally filed). */
function dupBestHome(reps){
  const sc=r=>[ (DUP_GENERIC.test(String(r.topic||'General').trim())?0:2) + (DUP_GENERIC.test(String(r.subject||'General').trim())?0:1),
                r.explanation?1:0, r.attemptCount||0, -qCreated(r, bank.indexOf(r)) ];
  return reps.slice().sort((a,b)=>{ const x=sc(a), y=sc(b); for(let i=0;i<x.length;i++){ if(x[i]!==y[i]) return y[i]-x[i]; } return String(a.id).localeCompare(String(b.id)); })[0];
}
async function dupStart(){
  const st=dupState; if(!st) return;
  if(LEAN_ACTIVE){   // merging needs the real text: load the questions that are repeats, check they really are identical, then merge
    const all=[]; st.plan.forEach(lists=>lists.forEach(l=>l.forEach(q=>all.push(q))));
    const d=leanBusy('Checking '+all.length.toLocaleString('en-IN')+' questions\u2026');
    qPin('dup', new Set(all.map(q=>q.id)));
    try{ await qHydrate(all); } finally{ d(); }
    st.plan=st.plan.filter(lists=>{ const sigs=new Set(); lists.forEach(l=>l.forEach(q=>sigs.add(LEAN.has(q) ? '\u0000lean'+q.id : importSig(q)))); return sigs.size===1; });   // not identical (or not loaded): left alone
  }
  try{ await dupStart0(st); } finally{ qPin('dup', null); }
}
async function dupStart0(st){
  if(st.running) return; st.running=true;
  const total=st.plan.reduce((n,lists)=>n+lists.reduce((m,l)=>m+Math.max(0,l.length-1),0)+Math.max(0,lists.length-1),0)||1;
  let did=0, last=0;
  const show=()=>{ const p=Math.min(100,Math.round(did/total*100)); dupBox('<h3 style="margin:0 0 10px;">Removing duplicates\u2026</h3><div style="height:12px;border-radius:6px;background:var(--border);overflow:hidden;"><div id="dupBar" style="height:100%;width:'+p+'%;background:var(--green,#16a34a);transition:width .15s;"></div></div><p class="muted" style="margin:8px 0 0;font-size:13px;">'+did.toLocaleString('en-IN')+' of '+total.toLocaleString('en-IN')+' removed ('+p+'%). Please keep the app open.</p>'); };
  show();
  const rb=renderBank, rh=renderHistory; renderBank=function(){}; renderHistory=function(){};   // the lists are redrawn once at the end
  try{
    for(const lists of st.plan){
      const reps=lists.map(l=>{ if(l.length<2) return l[0]; l.sort(dupBetter); const keep=l[0], rest=l.slice(1); dupApply(keep,rest); st.removed+=rest.length; st.auto+=rest.length; did+=rest.length; return keep; });
      if(reps.length>1){ const keep=dupBestHome(reps), rest=reps.filter(r=>r!==keep); dupApply(keep,rest); st.removed+=rest.length; st.chosen+=rest.length; did+=rest.length; }
      if(Date.now()-last>120){ last=Date.now(); show(); await _tick(); }
    }
  } finally { renderBank=rb; renderHistory=rh; }
  did=total; show(); await _tick();
  dupDone();
}
function dupStat(q){ const w=q.wc||0, a=q.attemptCount||0; return (a? a+' attempt'+(a===1?'':'s')+', '+w+' wrong' : 'not attempted')+(q.flagged?', flagged':''); }
function dupDone(){
  const st=dupState; dupState=null; dupClose();
  try{ renderBank(); renderHistory(); renderHome(); renderProfile(); }catch(e){}
  showToast(st&&st.removed ? st.removed+' duplicate'+(st.removed===1?'':'s')+' removed. Your progress was kept.' : 'No questions were removed.', st&&st.removed?'success':'info');
}
function srSetOn(on){ settings.srOn=!!on; persistSettings(); if(on){ try{ srEnsure(); }catch(e){} } renderSrSettings(); renderHome(); }
function srReschedule(){   // after the schedule changes: future review dates follow the new days; anything already due stays due
  const c=srCfg(), today=localDayStr(), tomorrow=srAdd(today,1);
  bank.forEach(q=>{
    const sr=srClean(q.sr); if(!sr) return;
    const k=Math.min(sr.k,c.sched.length-1); let d=sr.d;
    if(sr.d>today){ const nd=srAdd(sr.o,c.sched[k]); d=(nd>tomorrow?nd:tomorrow); }
    if(k!==sr.k || d!==sr.d){ q.sr={o:sr.o,k:k,d:d,w:sr.w}; persistQuestion(q); }
  });
}
function srSaveSched(arr){
  settings.srSched=arr.slice(); persistSettings();
  srReschedule(); renderSrSettings(); renderHome();
}
function srAddStep(){
  const inp=$h('srAddDay'), v=Math.round(Number(inp.value)), cur=srCfg().sched;
  if(!(v>=1 && v<=365)){ showToast('Enter a day between 1 and 365.','warn'); return; }
  if(cur.includes(v)){ showToast('Day '+v+' is already in your list.','info'); return; }
  if(cur.length>=6){ showToast('Six review days is the most.','info'); return; }
  inp.value=''; srSaveSched(cur.concat(v).sort((a,b)=>a-b));
}
function srRemoveStep(i){
  const cur=srCfg().sched; if(cur.length<=1){ showToast('Keep at least one review day.','info'); return; }
  srSaveSched(cur.filter((_,j)=>j!==i));
}
function srUseTemplate(){ srSaveSched([1,7,30]); showToast('Back to 1, 7 and 30 days.','info'); }
document.addEventListener('visibilitychange',()=>{ if(!document.hidden && isHomeOn()){ try{ renderHome(); }catch(e){} } });   // a new day may have made questions due

/* See all: every topic under 60% */
function openWeak(){
  const wv=weakView(), w=wv.rows, box=$h('weakList');
  box.innerHTML = w.length ? w.map(x=>wkRowHtml(x,wv.mode,true)).join('')
    : '<p class="wk-empty">Nothing here right now. Keep it up.</p>';
  $h('weakGo').style.display = w.length ? '' : 'none';
  $h('weakOverlay').classList.add('open');
}
function closeWeak(){ $h('weakOverlay').classList.remove('open'); }
function practiseWeakAll(){
  const keys=new Set(weakView().rows.map(x=>x.s+'\u0001'+x.t));
  const pool=uniqQs(liveBank().filter(q=>keys.has((q.subject||'General')+'\u0001'+(q.topic||'General'))));
  closeWeak(); startPractice(pool.length?pickSmart(pool,Math.min(20,pool.length)):[]);
}
setTimeout(renderHome,400); setTimeout(renderHome,2000);

/* ===== v4 helpers ===== */
function isHomeOn(){ const s=document.getElementById('screen-home'); return !!(s && s.classList.contains('active')); }
/* Keep the screen awake while a test (or a live duel) is running */
const _wk={reasons:new Set(),lock:null,busy:false,again:false};
function wakeSet(reason,on){ if(on) _wk.reasons.add(reason); else _wk.reasons.delete(reason); wakeApply(); }
async function wakeApply(){
  if(_wk.busy){ _wk.again=true; return; }
  _wk.busy=true;
  try{ do{ _wk.again=false;
    if(!navigator.wakeLock) break;
    const want=_wk.reasons.size>0 && !document.hidden;
    if(want && !_wk.lock){ const l=await navigator.wakeLock.request('screen'); l.addEventListener('release',()=>{ if(_wk.lock===l) _wk.lock=null; }); _wk.lock=l; }
    else if(!want && _wk.lock){ const l=_wk.lock; _wk.lock=null; await l.release(); }
  }while(_wk.again); }catch(e){}
  _wk.busy=false;
}
document.addEventListener('visibilitychange',()=>{ wakeApply(); });
function syncBody(){
  const b=document.body, a=document.querySelector('section.screen.active'), name=a?a.id.replace('screen-',''):'home';
  const r=document.getElementById('testRunning'), s=document.getElementById('testResults');
  b.dataset.tab=name;
  b.classList.toggle('t-run', name==='test' && !!r && r.style.display==='block');
  b.classList.toggle('t-res', name==='test' && !!s && s.style.display==='block');
  try{ wakeSet('test', b.classList.contains('t-run')); }catch(e){}
}
(function(){ const mo=new MutationObserver(syncBody);
  ['testIdle','testRunning','testResults'].forEach(id=>{ const e=document.getElementById(id); if(e) mo.observe(e,{attributes:true,attributeFilter:['style']}); });
  syncBody(); })();
document.addEventListener('visibilitychange',()=>{ if(!document.hidden && isHomeOn()) try{ renderHome(); }catch(e){} });

/* Timers stop when the test is left or the app goes to the background, and carry on when the student returns */
function pauseTest(){ if(!session||session.done||session.pausedAt) return; qBank(); session.qAt=null; session.qv=null; session.pausedAt=Date.now(); }
function unpauseTest(){ if(!session||session.done||!session.pausedAt) return; session.startTime+=Date.now()-session.pausedAt; session.pausedAt=null; qResume(); updateFooter(); }
document.addEventListener('visibilitychange',()=>{ if(document.hidden) pauseTest(); else if(document.body.dataset.tab==='test') unpauseTest(); });
window.addEventListener('pagehide',pauseTest);
window.addEventListener('pageshow',()=>{ if(document.body.dataset.tab==='test') unpauseTest(); });

/* No repeated questions: the same text with the same options counts as one question */
const _sigC=new WeakMap(), _sig2C=new WeakMap();
function _qs(x){ return String(x==null?'':x).normalize('NFKC').toLowerCase()
  .replace(/^\s*(?:q(?:uestion)?\s*)?\d{1,4}\s*[.):\-]\s*/,'')
  .replace(/^\s*[\[(][^\])]*\b(?:19|20)\d{2}\b[^\])]*[\])]\s*/,'').replace(/\s*[\[(][^\])]*\b(?:19|20)\d{2}\b[^\])]*[\])]\s*$/,''); }   // question number and exam tags like [NEET 2019]
function _qn(x){ return _qs(x).replace(/[^\p{L}\p{N}]+/gu,' ').trim(); }
function _qo(x){ return _qn(String(x==null?'':x).replace(/^\s*(?:\(?[a-e1-5]\)\s*|\(?[a-e1-5][.:\]]\s+)/i,'')); }   // option labels such as "(a)" or "B." are ignored
function qSig(q){
  let s=_sigC.get(q); if(s!==undefined) return s;
  s=_qn(q.text)+'#'+(q.options||[]).map(o=>_qo(o&&o.text)).sort().join('|');
  _sigC.set(q,s); return s;
}
function qAnsSig(q){ const ck=q.correctKey; if(ck==null) return '?'; if(ck==='*') return '*'; const c=(q.options||[]).find(o=>o&&o.key===ck); return c ? (_qo(c.text)||'?') : '?'; }
let _bankRev=0;   // bumped whenever a question is edited, so old comparison results are thrown away
function qInvalidate(q){ if(q){ _sigC.delete(q); _sig2C.delete(q); _featC.delete(q); _lfC.delete(q); delete q._sg; delete q._kw; delete q._g0; delete q._g1; delete q._g2; delete q._cm; } _bankRev++; }
/* The similarity index is no longer built for the whole bank in the background. It is built only for the questions a screen really needs
   (for a test: the topics that are selected), when they are needed, and remembered while that selection stays the same. */
function qReady(){ return true; }
function qWarm(cb){ if(cb) setTimeout(()=>{ try{ cb(); }catch(e){} },0); }
function qSig2(q){ let s=_sig2C.get(q); if(s!==undefined) return s; s=_qSig2Calc(q); _sig2C.set(q,s); return s; }
function _qSig2Calc(q){   // same question text + same correct answer = the same question even if a wrong option was reworded
  const ck=q.correctKey; if(ck==null||ck==='*') return null;
  const c=(q.options||[]).find(o=>o&&o.key===ck); if(!c) return null;
  const t=_qn(q.text), an=_qo(c.text); return (t&&an) ? t+'@'+an : null;
}
/* ---- Very similar questions (reworded, other exam/year): the same idea asked again counts as one question ---- */
const _SW=new Set('the a an of in on at to is are was were be been which what who whom whose following given below above statement statements correct incorrect true false one these those this that and or for with by from as it its into than then'.split(' '));
const _NEG=/\b(not|except|incorrect|false|wrong|never|least|cannot|unless)\b|\u0928\u0939\u0940\u0902|\u0917\u0932\u0924|\u0905\u0938\u0924\u094d\u092f|\u091b\u094b\u0921\u093c\u0915\u0930/;
const _GEN=/\b(all|none|both|neither|above|either)\b|\b[a-e1-5]\s*(?:and|&|,)\s*[a-e1-5]\b|\u0938\u092d\u0940|\u0909\u092a\u0930\u094b\u0915\u094d\u0924/;
const _featC=new WeakMap();
const h24=s=>h52(s)%16777216;   // words are compared as 24-bit numbers: the same sets, a fraction of the space
function _feat(q){
  let f=_featC.get(q); if(f) return f;
  if(LEAN.has(q) && q._sg && q._sg.length>=7){ f=_sgFeat(q).b; _featC.set(q,f); return f; }
  const raw=_qs(q.text), toks=_qn(q.text).split(' ').filter(w=>w.length>=2&&!_SW.has(w));
  const nums=(raw.match(/\d+(?:\.\d+)?/g)||[]).sort().join(',');
  const ck=q.correctKey, c=(ck!=null&&ck!=='*')?(q.options||[]).find(o=>o&&o.key===ck):null;
  const at=c?_qo(c.text):'';
  f={st:new Set(toks.map(h24)), nums:nums?h24(nums):0, neg:_NEG.test(raw), an:new Set(at.split(' ').filter(Boolean).map(h24)), gen:!c||_GEN.test(at)||!at,
     op:new Set((q.options||[]).map(o=>_qo(o&&o.text)).filter(Boolean).map(h24)), hasAns:!!at};
  _featC.set(q,f); return f;
}
/* The word signature of a question: flags, a number for the figures in it, and its word sets (stem, answer, options, loose stem, loose answer) as 24-bit numbers */
function sgPack(q){
  _featC.delete(q); _lfC.delete(q);
  const b=_feat(q), l=_lfeat(q), st=[...b.st], an=[...b.an], op=[...b.op], ls=[...l.st], la=[...l.an];
  const a=new Uint32Array(7+st.length+an.length+op.length+ls.length+la.length);
  a[0]=(b.neg?1:0)|(b.gen?2:0)|(b.hasAns?4:0)|(l.info?8:0); a[1]=b.nums; a[2]=st.length; a[3]=an.length; a[4]=op.length; a[5]=ls.length; a[6]=la.length;
  let p=7; [st,an,op,ls,la].forEach(x=>x.forEach(v=>{ a[p++]=v; }));
  return a;
}
function _sgFeat(q){
  const a=q._sg; let p=7; const take=n=>{ const s=new Set(); for(let i=0;i<n;i++) s.add(a[p++]); return s; };
  const fl=a[0], nums=a[1], st=take(a[2]), an=take(a[3]), op=take(a[4]), ls=take(a[5]), la=take(a[6]), neg=!!(fl&1);
  return {b:{st, nums, neg, an, gen:!!(fl&2), op, hasAns:!!(fl&4)}, l:{st:ls, an:la, info:!!(fl&8), nums, neg}};
}
function _jac(a,b){ if(!a.size||!b.size) return 0; let i=0; const [s,l]=a.size<b.size?[a,b]:[b,a]; s.forEach(x=>{ if(l.has(x)) i++; }); return i/(a.size+b.size-i); }
function _near(a,b){
  if(a.neg!==b.neg || a.nums!==b.nums || a.st.size<3 || b.st.size<3) return false;
  const sj=_jac(a.st,b.st); if(sj<.75) return false;
  if(!a.hasAns||!b.hasAns) return false;
  if(a.gen||b.gen) return sj>=.9 && _jac(a.op,b.op)>=.5;   // answers like "All of the above" say little, so the options must match too
  return _jac(a.an,b.an)>=.8;
}
function simOn(){ return loadLS('gc_similar',true)!==false; }
const _QW=new Set('who when where what how did does do has have had among amongst following called known named termed given by under during which whom whose'.split(' '));
const _AW=new Set('the a an of in on at to is are was were and or for with by from as it its'.split(' '));
function _stm(w){ return (w.length>4 ? w.replace(/(?:ing|ed|es|s)$/,'') : w); }
const _lfC=new WeakMap();
function _lfeat(q){
  let f=_lfC.get(q); if(f) return f;
  if(LEAN.has(q) && q._sg && q._sg.length>=7){ f=_sgFeat(q).l; _lfC.set(q,f); return f; }
  const base=_feat(q), raw=_qs(q.text);
  const toks=_qn(q.text).split(' ').filter(w=>w.length>=2&&!_SW.has(w)&&!_QW.has(w)&&!_NEG.test(w)).map(_stm);
  const ck=q.correctKey, c=(ck!=null&&ck!=='*')?(q.options||[]).find(o=>o&&o.key===ck):null;
  const at=(c?_qo(c.text):'').split(' ').filter(w=>w&&!_AW.has(w)&&(w.length>=2)).map(_stm);
  const info=at.some(w=>/^\d{3,}$/.test(w)||(/\p{L}{4,}/u.test(w)));   // codes like "4 3 2 1" or "1, 2 and 3" say nothing about the fact
  f={st:new Set(toks.map(h24)), an:new Set(at.map(h24)), info, nums:base.nums, neg:base.neg};
  _lfC.set(q,f); return f;
}
function _ovl(a,b){ if(!a.size||!b.size) return 0; let i=0; const [s,l]=a.size<b.size?[a,b]:[b,a]; s.forEach(x=>{ if(l.has(x)) i++; }); return i/s.size; }
function _inter(a,b){ let i=0; a.forEach(x=>{ if(b.has(x)) i++; }); return i; }
function _nearLoose(a,b){
  if(!a.info||!b.info) return false;
  if(a.nums&&b.nums&&a.nums!==b.nums) return false;           // different numbers, e.g. 5 kg vs 6 kg
  if(_ovl(a.an,b.an)<.8) return false;                         // same correct answer
  const n=_inter(a.st,b.st); if(n<2) return false;
  const o=n/Math.min(a.st.size,b.st.size);
  return a.neg===b.neg ? o>=.6 : o>=.8;                        // "NOT" questions need a closer match
}

/* ===== Scoped similarity index =====
   Everything below works on a LIST of questions (the scope): the topics selected for a test, the topics of the questions being revised, and so on.
   Nothing is computed for questions outside the scope, and nothing is computed until a screen asks for it. */
const _scCache=new Map(), SC_MAX=8;   // scope fingerprint -> result (a few recent ones, so picking a topic and un-picking it again is instant)
let _scSeq=0;
function _scFp(list, tag){   // order-independent fingerprint of a list of questions
  let a=0, x=0;
  for(let i=0;i<list.length;i++){
    const q=list[i], t=String(q.id==null?'':q.id); let h=2166136261;
    for(let j=0;j<t.length;j++){ h^=t.charCodeAt(j); h=Math.imul(h,16777619); }
    h^=(qKey1(q)%1000003); h=Math.imul(h,16777619);
    h^=(q.correctKey?String(q.correctKey).charCodeAt(0):0); h=Math.imul(h,16777619);
    a=(a+h)>>>0; x=(x^h)>>>0;
  }
  return tag+'|'+list.length+'|'+a.toString(36)+'|'+x.toString(36)+'|'+_bankRev;
}
function _scGet(k){ const v=_scCache.get(k); if(v){ _scCache.delete(k); _scCache.set(k,v); } return v; }
function _scPut(k,v){ _scCache.set(k,v); while(_scCache.size>SC_MAX) _scCache.delete(_scCache.keys().next().value); return v; }
function _simPair(a,b){   // are these two questions the same fact? (exact copy, reworded copy, or same answer + similar key words)
  if(qKey1(a)===qKey1(b)) return true;
  const k2=qKey2(a); if(k2 && k2===qKey2(b)) return true;
  if((LEAN.has(a) && !(a._sg&&a._sg.length>=7)) || (LEAN.has(b) && !(b._sg&&b._sg.length>=7))) return false;   // a question with neither its text nor its word signature cannot be compared
  if(simVetoed(a,b)) return false;   // the student said these two are different questions
  if(_near(_feat(a),_feat(b))) return true;
  return _nearLoose(_lfeat(a),_lfeat(b));
}
/* "Looks like the same fact": same correct answer + similar key words. Used only to suggest archive candidates (you decide), never to skip or delete anything. */
function qNeighbors(scope){
  const list=scope||bank, fp=_scFp(list,'n'), hit=_scGet(fp); if(hit) return hit;
  const adj=new Map(); list.forEach(q=>adj.set(q,new Set()));
  const link=(a,b)=>{ if(a!==b){ adj.get(a).add(b); adj.get(b).add(a); } };
  qClusters(true,list).mem.forEach(arr=>{ for(let i=1;i<arr.length;i++) link(arr[0],arr[i]); });   // exact + reworded copies
  const inv=new Map(), CAP=400;
  list.forEach((q,i)=>{
    if(LEAN.has(q) && !(q._sg&&q._sg.length>=7)) return;
    const f=_lfeat(q), tk=[...f.st], cnt=new Map();
    if(f.info) tk.forEach(w=>{ const l=inv.get(w); if(l && l.length<=CAP) l.forEach(j=>cnt.set(j,(cnt.get(j)||0)+1)); });
    cnt.forEach((c,j)=>{ if(c>=2 && !simVetoed(q,list[j]) && _nearLoose(f,_lfeat(list[j]))) link(q,list[j]); });
    if(f.info) tk.forEach(w=>{ let l=inv.get(w); if(!l){ l=[]; inv.set(w,l); } if(l.length<=CAP) l.push(i); });
  });
  return _scPut(fp,adj);
}
/* qClusters(fuzzy, scope): groups of questions that count as ONE question. fuzzy=false: exact copies only. fuzzy=true: also reworded copies.
   `scope` is the list of questions to compare (default: the whole bank, which no screen needs any more). */
function qClusters(fuzzy, scope){
  const list=scope||bank, fp=_scFp(list,fuzzy?'f':'e'), hit=_scGet(fp); if(hit) return hit;
  const n=list.length, par=Array.from({length:n},(_,i)=>i);
  const find=x=>{ while(par[x]!==x){ par[x]=par[par[x]]; x=par[x]; } return x; }, uni=(x,y)=>{ x=find(x); y=find(y); if(x!==y) par[Math.max(x,y)]=Math.min(x,y); };
  const s1=new Map(), s2=new Map();
  list.forEach((q,i)=>{ const k=qKey1(q); if(s1.has(k)) uni(i,s1.get(k)); else s1.set(k,i); const k2=qKey2(q); if(k2){ if(s2.has(k2)) uni(i,s2.get(k2)); else s2.set(k2,i); } });
  if(fuzzy){
    const inv=new Map(), CAP=400;
    list.forEach((q,i)=>{
      if(LEAN.has(q) && !(q._sg&&q._sg.length>=7)) return;   // reworded copies are found from the text or from the saved word signature; a question with neither is compared by its fingerprints only
      const f=_feat(q), tk=[...f.st], cnt=new Map();
      tk.forEach(w=>{ const l=inv.get(w); if(l && l.length<=CAP) l.forEach(j=>cnt.set(j,(cnt.get(j)||0)+1)); });
      const need=Math.max(1,Math.floor(tk.length*.5));
      cnt.forEach((c,j)=>{ if(c>=need && find(i)!==find(j) && !simVetoed(q,list[j]) && _near(f,_feat(list[j]))) uni(i,j); });
      tk.forEach(w=>{ let l=inv.get(w); if(!l){ l=[]; inv.set(w,l); } if(l.length<=CAP) l.push(i); });
    });
  }
  const pre='\u0000c'+(++_scSeq)+'.', map=new WeakMap(), mem=new Map();
  list.forEach((q,i)=>{ const k=pre+find(i); map.set(q,k); let a=mem.get(k); if(!a){ a=[]; mem.set(k,a); } a.push(q); });
  return _scPut(fp,{map,mem});
}
/* One copy of each repeated question. Only the questions in `list` are compared (pass `cl` to reuse clusters that were already built for a wider scope). */
function uniqQs(list, cl){
  if(!list || list.length<2) return list ? list.slice() : [];
  const map=(cl||qClusters(simOn(),list)).map, m=new Map();
  list.forEach(q=>{ const k=map.get(q)||('k'+qKey1(q)), c=m.get(k); if(!c || (q.attemptCount||0)>(c.attemptCount||0)) m.set(k,q); });
  return [...m.values()];
}
function setSimilar(v){ saveLS('gc_similar', !!v); settings.simOn=!!v; prefPersist(); updateSimNote(); if(typeof renderBank==='function'){ try{ renderBank(); }catch(e){} } }
function simScope(){   // only the topics selected for the test
  let sel=[]; try{ sel=subjectPool(); if(examActive()) sel=sel.filter(examOk); if(kwActive()) sel=kwFilter(sel); }catch(e){ sel=liveBank(); }
  return sel;
}
function simGroups(list){ if(!list||list.length<2) return []; return [...qClusters(simOn(),list).mem.values()].map(a=>a.filter(q=>!q.arch)).filter(a=>a.length>1); }
function updateSimNote(){
  const t=document.getElementById('simToggle'), n=document.getElementById('simNote'); if(!t||!n) return;
  t.checked=simOn();
  const det=n.closest?n.closest('details'):null; if(det && !det.open) return;   // nothing is calculated while this panel is closed
  const skipped=simGroups(simScope()).reduce((s,a)=>s+a.length-1,0), lead='';
  n.innerHTML = skipped ? lead+'<span role="button" tabindex="0" onclick="simOpen()" style="text-decoration:underline;color:var(--accent);cursor:pointer;font-weight:600;">'+skipped+' similar question'+(skipped===1?'':'s')+' found \u2013 tap to review</span>' : '';
}
/* ===== Review of similar questions: groups of at most 50 questions at a time. Ticked = archived; the unticked copy stays and receives every exam / year tag ===== */
let SIM=null;
const NOTSIM=new Set();   // pairs of question ids the student marked "not the same question" (kept on this device)
function simPairKey(a,b){ const x=String(a.id), y=String(b.id); return x<y ? x+'|'+y : y+'|'+x; }
function simVetoed(a,b){ return NOTSIM.size>0 && NOTSIM.has(simPairKey(a,b)); }
function simVetoSave(){ _bankRev++; try{ idbSet('gc_notsim',[...NOTSIM]); }catch(e){} try{ settings.notSim=[...NOTSIM]; _notSimSig=JSON.stringify(settings.notSim); prefPersist(); }catch(e){} }
try{ idbGet('gc_notsim').then(v=>{ if(Array.isArray(v) && v.length){ v.forEach(k=>NOTSIM.add(k)); _bankRev++; try{ if(_setBase && _notSimSig!==null && NOTSIM.size>(Array.isArray(settings.notSim)?settings.notSim.length:0)){ settings.notSim=[...NOTSIM]; _notSimSig=JSON.stringify(settings.notSim); prefPersist(); } }catch(e){} } }).catch(()=>{}); }catch(e){}
/* Why two questions were put together: [strength, text]. 3 = exact, 2 = reworded copy, 1 = same answer + similar key words (a guess), 0 = only linked through other questions */
function simWhy(a,b){
  if(qKey1(a)===qKey1(b)) return [3,'Exact copy'];
  const k=qKey2(a); if(k && k===qKey2(b)) return [3,'Same question and answer (a wrong option reworded)'];
  const ok=x=>!LEAN.has(x)||(x._sg&&x._sg.length>=7);
  if(ok(a)&&ok(b)){
    const fa=_feat(a), fb=_feat(b); if(_near(fa,fb)) return [2,'Reworded copy ('+Math.round(_jac(fa.st,fb.st)*100)+'% same words)'];
    const la=_lfeat(a), lb=_lfeat(b); if(_nearLoose(la,lb)) return [1,'Same answer + similar key words ('+Math.round(_inter(la.st,lb.st)/Math.max(1,Math.min(la.st.size,lb.st.size))*100)+'% shared)'];
  }
  return [0,'Linked only through the other questions in this group'];
}
function simBest(q,g){ let b=[-1,'']; g.forEach(o=>{ if(o!==q){ const w=simWhy(q,o); if(w[0]>b[0]) b=w; } }); return b; }
function simPick(a){   // the copy that stays: flagged first, then most attempted, then one with an explanation, then most tags
  return a.slice().sort((x,y)=>((y.flagged?1:0)-(x.flagged?1:0))||((y.attemptCount||0)-(x.attemptCount||0))||((hasExpl(y)?1:0)-(hasExpl(x)?1:0))||(tagParts(y.sourceTag).length-tagParts(x.sourceTag).length));
}
function simOpen(){
  const G=simGroups(simScope()).map(simPick); if(!G.length){ showToast('No similar questions found.','info'); return; }
  const pages=[]; let cur=[], n=0;
  G.forEach((g,i)=>{ const c=Math.min(g.length,50); if(cur.length && n+c>50){ pages.push(cur); cur=[]; n=0; } cur.push(i); n+=c; });
  if(cur.length) pages.push(cur);
  SIM={G, pages, p:0, archived:0, keep:new Set(G.map(g=>g[0].id))};
  simRender();
}
function simClose(){ archClose(); SIM=null; try{ updateSimNote(); }catch(e){} }
function simRows(pg){ const r=[]; pg.filter(gi=>SIM.G[gi].length>1).forEach(gi=>SIM.G[gi].slice(0,50).forEach(q=>r.push(q))); return r; }
function simTickN(){ return simRows(SIM.pages[SIM.p]||[]).filter(q=>!SIM.keep.has(q.id)).length; }
function simRow(q,g,gi){
  const on=!SIM.keep.has(q.id), w=simBest(q,g.slice(0,50)), col=w[0]>=2?'var(--green,#16a34a)':'var(--warn,#b45309)';
  return '<div style="margin:6px 0;"><label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;"><input type="checkbox" data-id="'+escH(q.id)+'" '+(on?'checked':'')+' onchange="simTick(this)" style="margin-top:3px;"><span style="font-size:13px;">'+escH(archSnip(q.text,220))
    +'<span class="muted" style="display:block;font-size:11.5px;">Answer: '+escH(archSnip(archAns(q),80))+'</span><span class="muted" style="display:block;font-size:11.5px;">'+escH((q.subject||'General')+' \u203A '+(q.topic||'General'))+(q.sourceTag?' \u00B7 '+escH(q.sourceTag):'')
    +'</span><b class="sml" style="font-size:11.5px;color:'+(on?'var(--muted)':'var(--green,#16a34a)')+';">'+(on?'Will be archived':'Stays in your tests')+'</b></span></label>'
    +'<div style="margin:2px 0 0 26px;font-size:11.5px;color:'+col+';">Why grouped: '+escH(w[1])+' <span role="button" tabindex="0" data-gi="'+gi+'" data-id="'+escH(q.id)+'" onclick="simSplit(+this.dataset.gi,this.dataset.id)" style="text-decoration:underline;cursor:pointer;margin-left:6px;color:var(--muted);">Not the same</span></div></div>';
}
function simRender(){
  if(!SIM) return;
  const all=SIM.pages[SIM.p], head=(sub)=>'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><h3 style="margin:0;">Similar questions</h3><button class="secondary" onclick="simClose()" aria-label="Close">\u2715</button></div>'+sub;
  if(!all){ archBox(head('')+'<p style="font-size:14px;margin:14px 0;">All reviewed \u2713 '+SIM.archived+' question'+(SIM.archived===1?'':'s')+' archived.</p><button class="primary" onclick="simClose()">Done</button>'); return; }
  const pg=all.filter(gi=>SIM.G[gi].length>1); if(!pg.length){ SIM.p++; return simRender(); }
  const rows=simRows(pg); if(leanGuard(rows, simRender)) return;
  const body=pg.map(gi=>{ const g=SIM.G[gi].slice(0,50), sure=g.every(q=>simBest(q,g)[0]>=2);
    return '<div class="pq" style="margin:8px 0;padding:8px;"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><span class="muted" style="font-size:11.5px;">Group '+(gi+1)+' of '+SIM.G.length+' \u00B7 <b style="color:'+(sure?'var(--green,#16a34a)':'var(--warn,#b45309)')+';">'+(sure?'Sure match':'Check carefully')+'</b></span><button class="secondary" style="font-size:11.5px;padding:3px 10px;" onclick="simSplit('+gi+',null)">Not similar</button></div>'+g.map(q=>simRow(q,g,gi)).join('')+'</div>'; }).join('');
  archBox(head('<p class="muted" style="font-size:12px;margin:6px 0;">Batch '+(SIM.p+1)+' of '+SIM.pages.length+' \u00B7 '+rows.length+' questions'
    +(NOTSIM.size?' <span role="button" tabindex="0" onclick="simForget()" style="text-decoration:underline;cursor:pointer;">Forget my "not similar" choices ('+NOTSIM.size+')</span>':'')+'</p>')
    +body+'<div style="position:sticky;bottom:-14px;background:var(--card);padding:10px 0 2px;border-top:1px solid var(--border);margin-top:8px;"><span class="pair"><button class="secondary" onclick="simNext()">Skip this batch</button><button class="primary" id="simGo" onclick="simApply()">Archive ticked ('+simTickN()+') &amp; next</button></span></div>');
  const o=document.getElementById('archBox'); if(o&&o.firstElementChild) o.firstElementChild.scrollTop=0;
}
/* "Not the same" on one question takes it out of the group; "Not similar" on a group dissolves it. The app remembers the choice and will not group those questions again. */
function simSplit(gi,id){
  const g=SIM&&SIM.G[gi]; if(!g) return;
  const out=id==null ? g : g.filter(q=>String(q.id)===String(id)); if(!out.length) return;
  out.forEach(q=>g.forEach(o=>{ if(o!==q) NOTSIM.add(simPairKey(q,o)); }));
  simVetoSave();
  const rest=id==null ? [] : g.filter(q=>String(q.id)!==String(id)); SIM.G[gi]=rest;
  if(rest.length && !rest.some(q=>SIM.keep.has(q.id))) SIM.keep.add(rest[0].id);   // a group always keeps one copy
  showToast(id==null?'Marked as different questions. They will not be grouped again.':'Taken out of the group. It will not be grouped with these again.','info');
  const sc=document.getElementById('archBox'); const top=sc&&sc.firstElementChild?sc.firstElementChild.scrollTop:0;
  simRender(); const o=document.getElementById('archBox'); if(o&&o.firstElementChild) o.firstElementChild.scrollTop=top;
}
function simForget(){ NOTSIM.clear(); simVetoSave(); showToast('Your "not similar" choices were cleared. New reviews can group them again.','info'); simRender(); }
function simTick(el){
  const id=el.dataset.id; if(el.checked) SIM.keep.delete(id); else SIM.keep.add(id);
  const s=el.parentNode.querySelector('.sml'); if(s){ s.textContent=el.checked?'Will be archived':'Stays in your tests'; s.style.color=el.checked?'var(--muted)':'var(--green,#16a34a)'; }
  const b=document.getElementById('simGo'); if(b) b.innerHTML='Archive ticked ('+simTickN()+') &amp; next';
}
function simNext(){ SIM.p++; simRender(); }
function simApply(){
  const pg=SIM.pages[SIM.p]; if(!pg) return;
  let n=0, bad=0;
  pg.forEach(gi=>{
    const g=SIM.G[gi].slice(0,50), out=g.filter(q=>!SIM.keep.has(q.id)), stay=g.filter(q=>SIM.keep.has(q.id));
    if(!out.length) return;
    if(!stay.length){ bad++; return; }   // every copy was ticked: nothing is archived in that group, one copy always stays
    const t=stay[0];
    dupMerge(t,out);   // exam / year tags, attempts, wrong counts, streak, flag, issue mark, review date and explanation all move to the copy that stays
    const rows=[t,...out].flatMap(hRows); if(rows.length){ rows.sort((x,y)=>(x[0]||0)-(y[0]||0)); t.h=rows.slice(-8); }   // the per-attempt history too (the app keeps the latest 8)
    persistQuestion(t);
    out.forEach(q=>{ archiveQ(q); n++; });
  });
  SIM.archived+=n; renderBank();
  showToast(n+' question'+(n===1?'':'s')+' archived'+(bad?'. '+bad+' group'+(bad===1?' had':'s had')+' every copy ticked, so nothing was archived there':'')+'.', bad?'warn':'success');
  SIM.p++; simRender();
}
/* ===== Archive: questions you never want in a test again (hidden everywhere, never deleted, restorable) ===== */
function liveBank(){ return bank.filter(q=>!q.arch); }
function archivedBank(){ return bank.filter(q=>q.arch); }
function archiveQ(q){ q.arch={at:Date.now()}; q.flagged=false; q.sr=null; persistQuestion(q); }
function restoreQ(q){ delete q.arch; persistQuestion(q); }
/* Questions that are the same fact as q. Pass a prebuilt neighbour map (qNeighbors) when many questions are checked at once. */
function similarCopies(q, nb){
  if(nb){ const a=nb.get(q); return a ? [...a].filter(x=>!x.arch) : []; }
  const out=[], L=liveBank(); for(let i=0;i<L.length;i++){ const x=L[i]; if(x!==q && _simPair(q,x)) out.push(x); } return out;
}
function clusterLive(q){   // q plus everything reachable through "similar" links among questions still active (used by the keep-one safety rule)
  const seen=new Set([q]), todo=[q];
  while(todo.length && seen.size<200){ const x=todo.pop(); similarCopies(x).forEach(y=>{ if(!seen.has(y)){ seen.add(y); todo.push(y); } }); }
  return [...seen];
}
function archSnip(t,n){ t=String(t==null?'':t).replace(/\s+/g,' ').trim(); return t.length>n ? t.slice(0,n)+'\u2026' : t; }
function archAns(q){ const c=(q.options||[]).find(o=>o&&o.key===q.correctKey); return c ? c.text : ''; }
function archBox(html){
  let o=document.getElementById('archBox');
  if(!o){ o=document.createElement('div'); o.id='archBox'; o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10002;display:flex;align-items:center;justify-content:center;padding:16px;'; o.addEventListener('click',ev=>{ if(ev.target===o) archClose(); }); document.body.appendChild(o); }
  const old=o.firstElementChild, st=old?old.scrollTop:0;
  o.innerHTML='<div class="card" style="max-width:560px;width:100%;max-height:92vh;overflow:auto;margin:0;">'+html+'</div>';
  o.firstElementChild.scrollTop=st;
}
function archClose(){ const o=document.getElementById('archBox'); if(o) o.remove(); }

/* --- during a test --- */
const ARCH_ICON='<svg class="archico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="17" height="5" rx="0.8" fill="#8fd19e" stroke="#7a7a7a" stroke-width="1.3"/><path d="M4.5 8.5v11.2c0 .4.3.8.8.8h13.4c.5 0 .8-.4.8-.8V8.5" fill="#fff" stroke="#7a7a7a" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 12.5h6" stroke="#3b3b3b" stroke-width="1.6" stroke-linecap="round"/></svg>';
function archBtnHtml(q, idx){
  const on=!!q.arch;
  return '<button class="flagbtn archbtn '+(on?'on':'')+'" onclick="archBtnTap('+idx+')" title="'+(on?'Archived. Tap to undo.':'Archive: hide this question from future tests (Shift)')+'" aria-label="Archive this question (Shift)">'+ARCH_ICON+'<span>'+(on?'Archived':'Archive')+'</span></button>';
}
function archBtnTap(idx){ toggleArchMark(idx); }
/* One tap archives the question straight away (no review afterwards); one more tap undoes it. The exam / year tags move to a similar copy that stays active. */
function toggleArchMark(idx){
  if(!session||session.done||session.testMode==='exam') return;
  const q=session.questions[idx]; if(!q) return;
  const was=(session.archWasFlagged=session.archWasFlagged||{});
  if(q.arch){
    restoreQ(q); if(was[q.id]){ q.flagged=true; srOnFlag(q,true); persistQuestion(q); } delete was[q.id];
    renderBank(); showToast('Restored. It is back in your tests.','info');
  } else {
    was[q.id]=!!q.flagged;
    const moved=archMoveTags(new Set([q.id]), new Map(bank.map(x=>[x.id,x])));
    archiveQ(q); renderBank();
    showToast('Archived'+(moved?' (exam tags moved to the similar copy that stays)':'')+'. Tap again to undo.','info');
  }
  saveSessionSoon(); renderRunning();
}
/* Shift on its own (pressed and released, not used with another key) marks / unmarks the question being shown */
(function(){
  let down=false, used=false;
  document.addEventListener('keydown', e=>{ if(e.key==='Shift'){ if(!e.repeat){ down=true; used=false; } } else if(down) used=true; });
  document.addEventListener('keyup', e=>{
    if(e.key!=='Shift') return;
    const clean=down && !used; down=false; used=false;
    if(!clean || !session || session.done || !document.body.classList.contains('t-run') || document.getElementById('archBox')) return;
    const tag=document.activeElement ? document.activeElement.tagName : '';
    if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT') return;
    toggleArchMark(session.currentIdx);
  });
})();

/* --- tags move to the copy that stays; marks left by an older version (an unfinished test) are archived when that test ends --- */
/* The exam / year tags of archived copies move to the copy that stays active, so the tags show how often a question was asked.
   (The archived question keeps its own tags too, so restoring it brings it back exactly as it was.) */
function archMoveTags(plan, byId){
  let moved=0;
  const nb = plan.size>6 ? qNeighbors(bank) : null;   // many at once: one index for all of them instead of one search each
  plan.forEach(id=>{
    const q=byId.get(id); if(!q) return;
    const cands=similarCopies(q,nb).filter(x=>!plan.has(x.id)); if(!cands.length) return;
    const t=cands.slice().sort((a,b)=>((b.attemptCount||0)-(a.attemptCount||0))||((hasExpl(b)?1:0)-(hasExpl(a)?1:0)))[0];
    const have=tagParts(t.sourceTag), low=new Set(have.map(x=>x.toLowerCase())), add=[];
    tagParts(q.sourceTag).forEach(x=>{ if(!low.has(x.toLowerCase())){ low.add(x.toLowerCase()); add.push(x); } });
    if(add.length){ t.sourceTag=have.concat(add).join(', '); persistQuestion(t); moved+=add.length; }
  });
  return moved;
}
function archLegacyMarks(){
  const ids=Object.keys((session&&session.arch)||{}); if(!ids.length) return;
  const byId=new Map(bank.map(q=>[q.id,q])), plan=new Set(ids.filter(id=>byId.get(id)&&!byId.get(id).arch));
  session.arch={}; if(!plan.size) return;
  archMoveTags(plan, byId); plan.forEach(id=>archiveQ(byId.get(id))); renderBank();
  showToast('Archived '+plan.size+' question'+(plan.size===1?'':'s')+' you marked earlier.','info');
}

/* --- Library > More options > Archive --- */
let archSel=new Set(), archQ='';
function toggleArchList(){
  const b=document.getElementById('archListBox'); if(!b) return;
  if(b.style.display==='none'){ b.style.display='block'; renderArchList(); } else b.style.display='none';
}
function renderArchList(){
  const b=document.getElementById('archListBox'); if(!b) return;
  b.innerHTML='<div class="row" style="gap:8px;margin-bottom:8px;"><input type="text" class="tag-input" id="archSearch" placeholder="Search archived questions" value="'+escH(archQ)+'" oninput="archQ=this.value;renderArchRows()" style="flex:1 1 200px;"><span class="pair" style="flex:1 1 260px;"><button class="secondary" onclick="archSelAll()">Select all</button><button class="primary" id="archRestoreBtn" onclick="archRestore()">Restore selected</button></span></div><div id="archRows"></div>';
  renderArchRows();
}
function archFiltered(){
  const k=archQ.trim().toLowerCase();
  return archivedBank().filter(q=>!k || ((LEAN.has(q) ? '' : String(q.text||''))+' '+(q.subject||'')+' '+(q.topic||'')+' '+(q.sourceTag||'')).toLowerCase().includes(k)).sort((a,b)=>(b.arch.at||0)-(a.arch.at||0));
}
function renderArchRows(){
  const box=document.getElementById('archRows'); if(!box) return;
  { const A=archivedBank(); if(archQ.trim() && A.length<=3000 && leanGuard(A, renderArchRows)) return; }
  const all=archivedBank(), items=archFiltered(); archSel=new Set([...archSel].filter(id=>all.some(q=>q.id===id)));
  const btn=document.getElementById('archRestoreBtn'); if(btn){ btn.textContent='Restore selected ('+archSel.size+')'; btn.disabled=!archSel.size; }
  if(!all.length){ box.innerHTML='<p class="empty">No archived questions yet.</p>'; return; }
  if(!items.length){ box.innerHTML='<p class="empty">No archived question matches your search.</p>'; return; }
  if(leanGuard(items.slice(0,200), renderArchRows)) return;
  box.innerHTML=items.slice(0,200).map(q=>'<div class="pq" style="margin:6px 0;"><label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;"><input type="checkbox" data-id="'+escH(q.id)+'" '+(archSel.has(q.id)?'checked':'')+' onchange="archToggleSel(this.dataset.id,this.checked)" style="margin-top:3px;"><span style="font-size:13px;">'+escH(archSnip(q.text,150))
    +'<span class="muted" style="display:block;font-size:11.5px;">'+escH((q.subject||'General')+' \u203A '+(q.topic||'General'))+(q.sourceTag?' \u00B7 '+escH(q.sourceTag):'')+' \u00B7 Archived '+new Date(q.arch.at||Date.now()).toLocaleDateString()+'</span></span></label></div>').join('')
    +(items.length>200?'<p class="muted" style="font-size:12px;">Showing the newest 200 of '+items.length+'. Search to narrow the list.</p>':'');
}
function archToggleSel(id,on){ if(on) archSel.add(id); else archSel.delete(id); const btn=document.getElementById('archRestoreBtn'); if(btn){ btn.textContent='Restore selected ('+archSel.size+')'; btn.disabled=!archSel.size; } }
function archSelAll(){ const items=archFiltered().slice(0,200); const allOn=items.length && items.every(q=>archSel.has(q.id)); items.forEach(q=>{ if(allOn) archSel.delete(q.id); else archSel.add(q.id); }); renderArchRows(); }
function archRestore(){
  const ids=[...archSel], by=new Map(bank.map(q=>[q.id,q])); let n=0;
  ids.forEach(id=>{ const q=by.get(id); if(q&&q.arch){ restoreQ(q); n++; } });
  archSel=new Set(); renderBank(); showToast(n?('Restored '+n+' question'+(n===1?'':'s')+'.'):'Nothing selected.','info');
}

/* ===== Smart Revision: a daily plan built from your exam date ===== */
const SMART={g:2.2, gEarly:1.3, gLate:1.6, w0:2, maxGap:45};
function revMode(){ return (settings && settings.revMode==='manual') ? 'manual' : 'smart'; }   // Smart revision is the default; Manual only when the student chooses it
function smartOn(){ return revMode()==='smart'; }
function dayOf(ts){ return Math.floor((ts - new Date(ts).getTimezoneOffset()*60000)/864e5); }
function dayStrN(s){ const p=String(s).split('-').map(Number); return Math.floor(Date.UTC(p[0],p[1]-1,p[2])/864e5); }
function smartToday(){ return dayOf(Date.now()); }
function smartDaysLeft(){ const d=examDays(); return d===null ? null : Math.max(0,d); }
function smartCap(){ const d=smartDaysLeft(); return d===null ? SMART.maxGap : Math.max(2, Math.min(SMART.maxGap, d/3)); }
function smartHorizon(){ if(!settings.examDate||!settings.planStart) return 0; return Math.max(1, dayStrN(settings.examDate)-dayStrN(settings.planStart)); }
function smartEnsurePlan(){
  if(!smartOn() || !settings.examDate) return;
  const today=localDayStr();
  if(!settings.planStart || dayStrN(settings.planStart)>=dayStrN(settings.examDate)){ settings.planStart=today; persistSettings(); }
}
function smartElapsed(){ const H=smartHorizon(); if(!H) return 0; return Math.max(0, Math.min(1, (smartToday()-dayStrN(settings.planStart))/H)); }

/* what counts as "revision": a question you got wrong (or flagged) and have not yet mastered */
function smartInPile(q){ return !q.arch && q.ls>0 && !q.gd && ((q.wc||0)>0 || q.flagged); }
function smartWait(q){
  let w = q.w>0 ? q.w : ((q.rs||0)>0 ? SMART.w0*Math.pow(SMART.g, Math.min(q.rs,4)) : SMART.w0);
  return Math.max(1, Math.min(w, smartCap()));
}
function smartRatio(q){ return (smartToday()-dayOf(q.ls)) / smartWait(q); }
function smartMisses(q){
  const cf=Math.min(2,q.cf||0);      // wrong answers given after saying "I recall it" count extra
  const hr=hRows(q); if(hr.length>=3){ let n=0; hr.slice(-8).forEach(e=>{ if(e[1]===0) n++; }); return Math.max(1,n)+cf; }
  return Math.max(1,(q.wc||0)-(q.rv||0))+cf;
}
let _tagCtx=null;   // set only while the revision list is being ranked: repeats are looked up among the questions of the revision topics
function qTags(q){
  const s=new Map(); const add=t=>{ const k=String(t).toLowerCase().replace(/\s+/g,' ').trim(); if(k&&!s.has(k)) s.set(k,t); };
  tagParts(q.sourceTag).forEach(add);
  if(_tagCtx){ const nb=(_tagCtx.nb||(_tagCtx.nb=qNeighbors(_tagCtx.scope))).get(q); if(nb) nb.forEach(x=>tagParts(x.sourceTag).forEach(add)); }
  return [...s.values()];
}
function smartImportance(q){
  const tags=qTags(q); if(!tags.length) return 1;
  const yr=new Date().getFullYear(); let newest=0;
  tags.forEach(t=>{ (t.match(/\b(?:19|20)\d{2}\b/g)||[]).forEach(y=>{ y=+y; if(y<=yr+1 && y>newest) newest=y; }); });
  let v=1.15; if(newest){ const age=yr-newest; v += age<=5 ? .35 : (age<=10 ? .15 : 0); }
  v += Math.min(4, tags.length-1)*0.1;
  return Math.min(2, v);
}
function smartScore(q, gamma){
  let s = Math.min(4, smartRatio(q)) * Math.pow(smartImportance(q), gamma) * (1+0.2*(Math.min(6,smartMisses(q))-1));
  if(smartWait(q) >= smartCap()) s*=0.6;       // already at the longest gap: lower priority upkeep
  return s;
}
function smartDue(){
  const dl=smartDaysLeft(), gamma=1+smartElapsed();
  const seed=bank.filter(smartInPile);   // revision = questions you got wrong or flagged; only their topics are compared for repeats
  if(!seed.length) return [];
  const scope=revScopeFor(seed), cl=qClusters(simOn(), scope);
  _tagCtx={scope, nb:null};
  try{
    /* A question and its repeats in the bank count as ONE question. A test only ever contains one copy, so the copy that was
       revised carries the new date; the others must follow it, otherwise they stay "pending" and the same question comes back. */
    const latest=new Map();
    scope.forEach(q=>{ if(q.arch) return; const k=cl.map.get(q); if(!k) return; const b=latest.get(k); if(!b || (q.ls||0)>(b.ls||0)) latest.set(k,q); });
    let pile=seed.filter(q=>{
      const l=latest.get(cl.map.get(q));
      if(l && l!==q && (l.ls||0)>(q.ls||0)) return smartRatio(Object.assign({},q,{ls:l.ls, w:(l.w>0?l.w:q.w)}))>=1;   // a repeat was answered more recently
      return smartRatio(q)>=1;
    });
    if(dl!==null && dl<=7) pile=pile.filter(q=>(q.wc||0)>0 || smartMisses(q)>=2 || smartImportance(q)>=1.5);   // in the last week, still keep anything you have ever got wrong
    pile=uniqQs(pile, cl);
    return pile.map(q=>({q,s:smartScore(q,gamma)})).sort((a,b)=>b.s-a.s).map(x=>x.q);
  } finally { _tagCtx=null; }
}
/* after each answered question in a finished test */
function smartAfter(q, ok, prevLs, first, ev){      // ev: 'strong' = recalled before seeing options, 'weak' = looked first, null = normal
  if(!smartOn()) return;
  if(!ok){ q.w=Math.max(SMART.w0, Math.round(smartWait(q)/3*100)/100); q.rv=0; q.gd=0; if(ev==='strong') q.cf=Math.min(5,(q.cf||0)+1); return; }   // wait drops to about a third of the previous gap, minimum 2 days
  if(ev==='miss'){   // "I recalled it" but only got it right after seeing the options: half a miss. No recall credit, the streak is halved (not reset) and the wait is halved.
    q.cf=Math.min(5,(q.cf||0)+0.5); q.rv=Math.floor((q.rv||0)/2); q.gd=0;
    q.w=Math.max(SMART.w0, Math.round(smartWait(Object.assign({},q,{ls:prevLs}))/2*100)/100);
    return;
  }
  if(ev==='strong') q.rc=(q.rc||0)+1;
  if(first || !((q.wc||0)>0 || q.flagged) || q.gd) return;      // right on the first try, or not a revision question
  const w=smartWait(Object.assign({},q,{ls:prevLs})), r=(dayOf(Date.now())-dayOf(prevLs||Date.now()))/w;
  let g, onTime=false, late=false;
  if(ev==='weak'){ g = r>2 ? SMART.gEarly : SMART.gEarly; }                       // looked at the options first: small step, no streak credit
  else if(r<(ev==='strong'?0.5:0.8)) g=SMART.gEarly;
  else if(r<=2){ g=SMART.g; onTime=true; }
  else { g=SMART.gLate; late=true; }                                              // remembered it long after it was due: half a revision of credit
  q.w=Math.min(smartCap(), Math.max(1, Math.round(w*g*100)/100));
  if(onTime || late){
    q.rv=(q.rv||0)+(onTime?1:0.5);
    const maskOn=(settings.maskMode||'off')!=='off', needRecall = maskOn && canMask(q) && q.rv<5;   // a question that can be recalled must be recalled once before it counts as learned
    if(q.rv>=3 && (!needRecall || (q.rc||0)>0)){ q.gd=1; q.flagged=false; q.sr=null; }
  }
}
function attemptLog(q, ok, idx, ms){
  const sec=Math.min(255, Math.round((session.qt&&session.qt[idx])||0));
  const day=Math.floor((Date.now()-Date.UTC(2020,0,1))/864e5);
  const h=q.h||(q.h=[]); const e=[day, ok?1:0, sec]; if(ms==='rec'||ms==='show'||ms==='miss') e.push(ms==='rec'?2:(ms==='miss'?3:1)); h.push(e); while(h.length>8) h.shift();
}
function recordDay(n, r){
  if(!n && !r) return;
  const k=localDayStr(), L=(settings.dayLog=settings.dayLog||{}), e=L[k]||(L[k]={n:0,r:0});
  if(!e.b && !e.d){ e.b=[e.n||0,e.r||0]; e.d={}; }   // a day saved by an older build keeps its numbers as the starting amount
  const c=(e.d=e.d||{})[DEVICE]||(e.d[DEVICE]=[0,0]); c[0]+=n; c[1]+=r; dlSum(e);   // this device only ever adds to its own counter
  const keys=Object.keys(L).sort(); if(keys.length>400) keys.slice(0,keys.length-400).forEach(x=>delete L[x]);
  persistSettings();
}
/* Profile: choose the revision method */
function setRevMode(m){
  settings.revMode = (m==='smart') ? 'smart' : 'manual';
  if(m==='smart'){ smartEnsurePlan(); }
  persistSettings(); renderSrSettings(); renderHome();
}
function renderRevMode(){
  const sm=smartOn(); const a=$h('rm-smart'), b=$h('rm-manual'); if(!a) return;
  a.classList.toggle('on',sm); b.classList.toggle('on',!sm);
  $h('rmText').textContent = sm ? 'The app keeps one pool of the questions you got wrong or flagged and are most likely to be forgetting, most important first. You see it on Home and choose how many to revise each time. No fixed review dates, so nothing piles up.' : 'You choose fixed review days (for example 1, 7 and 30 days after a mistake). Change them below.';
  $h('srManualHead').style.display = sm ? 'none' : '';
  $h('srManualCard').style.display = sm ? 'none' : '';
}
/* Progress: new vs revised, per day */
let dayRange=14;
function setDayRange(n){ dayRange=n; renderDayChart(); }
function renderDayChart(){
  const el=$h('dcChart'); if(!el) return;
  document.querySelectorAll('#dcRange button').forEach(b=>b.classList.toggle('on', +b.dataset.v===dayRange));
  const L=settings.dayLog||{}, days=[], today=new Date();
  for(let i=dayRange-1;i>=0;i--){ const d=new Date(today.getFullYear(),today.getMonth(),today.getDate()-i), k=localDayStr(d), e=L[k]||{n:0,r:0}; days.push({k,d,n:e.n||0,r:e.r||0}); }
  const tn=days.reduce((a,x)=>a+x.n,0), tr=days.reduce((a,x)=>a+x.r,0);
  $h('dcSum').textContent = (tn||tr) ? ('Last '+dayRange+' days: '+fmtN(tn)+' new · '+fmtN(tr)+' revised') : '';
  const tot=days.map(x=>x.n+x.r), max=Math.max(10,...tot), pad=14, top=24, Ht=150, slot=days.length<=14?Math.floor(312/days.length):26;
  const W=Math.max(340, pad*2+slot*days.length), base=Ht-6, hh=base-top;
  const X=i=>pad+slot*(i+0.5), Y=v=>base-(v/max)*hh;
  const line=(vals,col,w,dash)=>'<polyline fill="none" stroke="'+col+'" stroke-width="'+w+'" stroke-linejoin="round" stroke-linecap="round"'+(dash?' stroke-dasharray="'+dash+'"':'')+' points="'+vals.map((v,i)=>X(i).toFixed(1)+','+Y(v).toFixed(1)).join(' ')+'"/>';
  let s='<svg viewBox="0 0 '+W+' '+(Ht+20)+'" '+(W>340?'width="'+W+'"':'width="100%"')+' role="img" aria-label="Questions per day: total, new and revised">';
  s+='<line x1="'+pad+'" y1="'+base+'" x2="'+(W-pad)+'" y2="'+base+'" stroke="currentColor" opacity=".25"/>';
  s+='<polygon fill="var(--accent)" opacity=".12" points="'+X(0).toFixed(1)+','+base+' '+tot.map((v,i)=>X(i).toFixed(1)+','+Y(v).toFixed(1)).join(' ')+' '+X(days.length-1).toFixed(1)+','+base+'"/>';
  s+=line(days.map(x=>x.r),'var(--green)',1.5,'4 3');
  s+=line(days.map(x=>x.n),'var(--brand)',1.5,'4 3');
  s+=line(tot,'var(--accent)',2.6);
  days.forEach((x,i)=>{
    const cx=X(i), cy=Y(tot[i]);
    s+='<circle cx="'+cx.toFixed(1)+'" cy="'+cy.toFixed(1)+'" r="3.6" fill="var(--accent)" stroke="var(--card)" stroke-width="1.5"><title>'+x.k+': '+tot[i]+' total ('+x.n+' new, '+x.r+' revised)</title></circle>';
    s+='<text x="'+cx.toFixed(1)+'" y="'+(cy-8).toFixed(1)+'" font-size="9.5" font-weight="700" text-anchor="middle" fill="currentColor">'+tot[i]+'</text>';
    if(days.length<=14 || slot>=24 || i%Math.ceil(days.length/10)===0) s+='<text x="'+cx.toFixed(1)+'" y="'+(Ht+12)+'" font-size="8.5" text-anchor="middle" fill="currentColor" opacity=".65">'+x.d.getDate()+'</text>';
  });
  s+='</svg>';
  el.style.overflowX='auto'; el.innerHTML=s; el.scrollLeft=el.scrollWidth;   // 30 days is wider than the screen: it opens on the latest days
}

/* ===== Hide options first: recall before recognition (Practice mode only) ===== */
/* An option like "None of the above / More than one of the above" or "All of these" can only be judged by looking at the other options. */
function isCatchAllOpt(o){
  const t=String((o&&o.text)||'').replace(/\s+/g,' ').trim();
  return /\b(all|none|both|neither|more than one|one or more|any one|any of|only one)\b[^.]*\b(above|these|following)\b/i.test(t);
}
/* A question can start with its options hidden unless it has no usable answer key, the stem is too short to recall from, or the
   CORRECT answer is a catch-all option (none / all / more than one of the above). Statement, Assertion-Reason, Match and code
   questions are fine: the student works out each statement first, then finds the matching option. */
function canMask(q){
  if(LEAN.has(q) && q._cm!==undefined && !Object.prototype.hasOwnProperty.call(q,'text')) return q._cm===1;
  return canMaskFull(q);
}
function canMaskFull(q){
  const o=q.options||[]; if(o.length<2 || q.correctKey==null || q.correctKey==='*') return false;
  if(String(q.text||'').replace(/\s+/g,' ').trim().length<15) return false;
  const right=o.find(x=>x.key===q.correctKey);
  if(!right || isCatchAllOpt(right)) return false;
  return o.filter(x=>String(x.text||'').trim().length>0).length>=2;
}
/* How many of these questions can have their options hidden, and how many would actually start hidden with the current setting. */
function hideCount(list){
  const m=settings.maskMode||'off'; let can=0, will=0;
  for(const q of list){ if(canMask(q)){ can++; if(m!=='off' && maskActive(q,'all')) will++; } }
  return {can, will};
}
function renderMaskCount(list){
  const el=document.getElementById('maskCount'); if(!el) return;
  const n=list.length;
  if(!n || testMode==='exam'){ el.style.display='none'; el.textContent=''; return; }
  const m=settings.maskMode||'off', c=hideCount(list);
  let t=c.can+' of '+n+' question'+(n===1?'':'s')+' can have options hidden';
  if(m==='repeats') t+=' \u00B7 '+c.will+' would start hidden now';
  el.textContent=t; el.style.display='';
}
function maskAttempts(){ const a=settings.maskAttempts; return (a&&a.length)?a:[2,3]; }
let _maskForceSrc=null;   // build index-88: the list of a mistakes test (History "Practice mistakes", yesterday's "Give test"); its options always start hidden
function maskActive(q, mode, force){
  if(force) return canMask(q);
  const m=settings.maskMode||'off'; if(m==='off' || !canMask(q)) return false;
  if(m==='all') return true;
  const next=(q.attemptCount||0)+1; if(next<2) return false;                 // never seen before: nothing to recall yet
  if(mode==='flagged' || mode==='review' || (mode==='smart' && q.flagged)) return true;   // mistakes under revision: always recall first
  return maskAttempts().includes(next>=5?5:next);
}
function buildMasks(list, mode, force){ const m={}; list.forEach((q,i)=>{ if(maskActive(q,mode,force)) m[i]='hide'; }); return m; }
function maskBoxHtml(idx){
  return '<div style="border:1.5px dashed var(--border);border-radius:14px;padding:16px;margin:10px 0;text-align:center;"><div style="font-size:22px;">🧠</div><p style="margin:6px 0 2px;font-weight:700;">Recall first</p><div class="row pair" style="justify-content:center;gap:8px;"><button class="primary" onclick="maskReveal('+idx+',\'rec\')" title="Press R">I recall it (R)</button><button class="secondary" onclick="maskReveal('+idx+',\'show\')" title="Not recalled. Press T">Show options (T)</button></div></div>';
}
function maskReveal(idx, how){
  if(!session || session.done || !session.mask || session.mask[idx]!=='hide') return;
  session.mask[idx]=(how==='rec')?'rec':'show'; saveSessionSoon(); renderRunning();
}
function renderMaskControls(){
  const m=settings.maskMode||'off', at=maskAttempts();
  document.querySelectorAll('#maskModeChips button').forEach(b=>b.classList.toggle('on', b.dataset.v===m));
  const ac=$h('maskAttChips');
  if(ac){ ac.style.display = (m==='repeats') ? '' : 'none'; ac.querySelectorAll('button').forEach(b=>b.classList.toggle('on', at.includes(+b.dataset.a))); }
  const n=$h('maskNote'); if(!n) return;
  n.textContent = '';
}
function setMaskMode(v){ settings.maskMode=(v==='repeats'||v==='all')?v:'off'; persistSettings(); renderMaskControls(); try{ updateFilterSummary(); }catch(e){} }
function toggleMaskAtt(a){
  const at=maskAttempts().slice(), i=at.indexOf(a);
  if(i>=0){ if(at.length>1) at.splice(i,1); } else at.push(a);
  settings.maskAttempts=at.sort((x,y)=>x-y); persistSettings(); renderMaskControls(); try{ updateFilterSummary(); }catch(e){}
}
function renderMaskCard(){
  const el=$h('testResults'); if(!el) return;
  const old=$h('maskCard'); if(old) old.remove();
  const m=session&&session.maskStats; if(!m) return;
  const r=m.rec||{n:0,ok:0}, s=m.show||{n:0,ok:0}; if(!(r.n+s.n)) return;
  const pct=(a,b)=>b?Math.round(a/b*100):0;
  let t='<b>🧠 Recall check</b><div class="muted" style="font-size:13px;margin-top:4px;">';
  t+=(r.n ? 'You said you recalled <b>'+r.n+'</b> and got <b>'+r.ok+'</b> right ('+pct(r.ok,r.n)+'%). ' : '')+((r.miss) ? '<b>'+r.miss+'</b> of them you marked as wrong until you saw the options. ' : '');
  t+=(s.n ? 'You looked at the options first for <b>'+s.n+'</b> and got <b>'+s.ok+'</b> right ('+pct(s.ok,s.n)+'%). ' : '');
  if(smartOn()) t+='Answers you recalled before seeing the options count most toward marking a question as learned.';
  t+='</div>';
  el.insertAdjacentHTML('afterbegin','<div class="card" id="maskCard">'+t+'</div>');
}

(function(){
  /* The test list is made from the topics you selected, and only those questions are compared for repeats. While you tick topics, the screen shows
     the count at once; the "repeats skipped" count follows a moment later (it is calculated once the selection has settled). */
  let _summaryPass=false, _sumT=null;
  const _g=getFilteredBank;
  const _qCached=list=>_scCache.has(_scFp(list, simOn()?'f':'e'));
  getFilteredBank=function(){
    const raw=_g.apply(this,arguments);
    if(_summaryPass && simOn() && raw.length>1 && !_qCached(raw)){
      clearTimeout(_sumT); _sumT=setTimeout(()=>{ try{ uniqQs(raw); }catch(e){} try{ updateFilterSummary(); }catch(e){} },250);
      return raw;
    }
    return uniqQs(raw);
  };
  const _u=updateFilterSummary;
  updateFilterSummary=function(){ _summaryPass=true; try{ return _u.apply(this,arguments); } finally{ _summaryPass=false; } };
  const _b=beginSession; let _beginBusy=false;
  beginSession=function(source,mode){
    if(!source || !source.length) return;
    const go=src=>{ const u=uniqQs(src); if(u.length<src.length) showToast((src.length-u.length)+' repeated question'+(src.length-u.length===1?'':'s')+' skipped','info'); return _b.call(this,u,mode); };
    if(!LEAN_ACTIVE || !source.some(q=>LEAN.has(q))) return go(source);
    if(_beginBusy) return; _beginBusy=true;
    const done=leanBusy('Loading '+source.length.toLocaleString('en-IN')+' questions\u2026');
    return qHydrate(source, true).then(()=>{
      const ok=source.filter(q=>!LEAN.has(q));
      done(); _beginBusy=false;
      if(!ok.length){ showToast('Could not load those questions from this device. Please try again.','error'); return; }
      if(ok.length<source.length) showToast((source.length-ok.length)+' question'+(source.length-ok.length===1?'':'s')+' could not be loaded and '+(source.length-ok.length===1?'was':'were')+' left out.','warn');
      return go(ok);
    }, e=>{ done(); _beginBusy=false; showToast('Could not load the questions: '+errBrief(e),'error'); });
  };
})();

/* ---- Analyse one finished test with Claude: same no-API share flow as Insights. The reply is kept in the test's history entry, so it syncs. ---- */
function anAiHtml(){
  const left=_anW.filter(r=>!r.g).length, saved=_anE.aiReply||'';
  return '<div class="card"><button type="button" class="primary" style="width:100%;min-height:46px;" onclick="anAiAsk()"'+(left?' disabled':'')+'>Analyse your test by AI</button>'
   +(left?'<div class="muted" style="font-size:12px;margin-top:6px;">Tag '+left+' more wrong answer'+(left>1?'s':'')+' in Review to unlock.</div>':'<div class="muted" style="font-size:12px;margin-top:6px;">Copies your test data and opens Claude. Long-press the message box, tap Paste, then send.</div>')
   +'<textarea id="anAiBox" rows="3" style="width:100%;margin-top:10px;" placeholder="Paste Claude\u2019s reply here">'+escH(saved)+'</textarea>'
   +'<button type="button" class="secondary" style="width:100%;margin-top:6px;" onclick="anAiSave()">Save reply</button>'
   +(saved?'<div style="white-space:pre-wrap;font-size:13px;margin-top:10px;">'+escH(saved)+'</div>':'')+'</div>';
}
function anAiSave(){ const t=document.getElementById('anAiBox'); if(!t) return; _anE.aiReply=t.value.trim().slice(0,20000); anSave(); anRefresh(); showToast('Reply saved with this test.','success'); }
function anAiAsk(){
  const e=_anE, nm={c:'Conceptual',s:'Silly',r:'Revision void',k:'Knowledge gap'}, cf={s:'Sure',b:'50-50',t:'1 in 3',g:'Guess'};
  const test=Object.assign({},e); delete test.qr; delete test.aiReply;
  const questions=(e.qr||[]).map(r=>{ const q=qById(r.i)||{}; return {no:r.n, subject:r.s, topic:r.t, right:!!r.o, seconds:r.d, confidence:cf[r.c], mistakeType:r.o?undefined:nm[r.g], sourceRevised:r.sr?true:undefined, explanationRead:r.er?true:undefined, question:String(q.text||'').slice(0,r.o?200:700), options:r.o?undefined:(q.options||[]).map(o=>o.key+') '+o.text), yourAnswer:r.a, correct:r.k}; });
  const earlier=(history||[]).filter(x=>x.qr && x.date!==e.date).sort((x,y)=>new Date(y.date)-new Date(x.date)).slice(0,10).map(x=>{ const t={}; x.qr.filter(r=>!r.o).forEach(r=>{ const k=nm[r.g]||'Not tagged'; t[k]=(t[k]||0)+1; }); return {date:x.date, total:x.total, answered:x.qr.length, wrong:t, seconds:x.qr.reduce((s,r)=>s+(r.d||0),0)}; });
  const prompt=[
    'You are my exam mentor for UPSC / State PCS. Analyse my test data (JSON, at the end of this message) in detail.',
    '',
    '1. Scorecard: right, wrong, unanswered, and marks gained and lost using the marking scheme in the data.',
    '2. Why I lost marks: split by mistake type (Conceptual, Silly, Revision void, Knowledge gap) with the marks each cost, and what causes each one for me.',
    '3. Weak areas: subject and topic wise, worst first, saying what kind of weakness each is.',
    '4. Every wrong question, by its number: why the correct answer is right, what trapped me, and the one fact or concept to remember.',
    '5. Mistake patterns: in this test and compared with my earlier tests. Am I improving or repeating?',
    '6. Time management (I struggled with this in my last attempt): average time per question, slowest questions, rushed ones I got wrong, time sunk into wrong answers, and a pacing plan with a skip limit and checkpoints for the next test.',
    '7. Guessing strategy: accuracy and net marks for Sure, 50-50, 1 in 3 and Guess, and when I should attempt or leave a question.',
    '8. What to revise next: a priority list and a 7-day plan.',
    '9. Three measurable targets for my next test, and anything else that would help me do well.',
    '',
    'Rules: be direct and honest, no empty praise. Take my numbers only from the data and say when there is not enough data. If an answer key looks wrong, tell me. Write in plain text with short headings and short lines, no tables, so it reads well when pasted back into my app.'
  ].join('\n');
  const data=JSON.stringify({note:'Unanswered questions are not listed. seconds is time spent on that question.', test, questions, earlierTests:earlier});
  const copied=copyText(prompt+'\n\nTEST DATA:\n'+data);   // prompt and data as one text: phones dropped the shared file
  window.open('https://claude.ai/new','_blank','noopener');   // opened in the same tap so it is not blocked
  copied.then(ok=>showToast(ok?'Copied \u2713 Paste it in Claude and send.':'Could not copy. Come back and tap the button again.', ok?'success':'error'));
}

/* ---- Unfinished test, hidden Mapping places and notifications follow the account (users/{uid}/meta). Written only when something changed. ---- */
(function(){
  const SIG='gc_sess_sig', MB='gc_map_base';
  const sig=s=>s?JSON.stringify([s.ids,s.answers,s.cur,s.cf]):'';
  const ref=n=>dbNS.doc('meta/'+n);
  const push=(s,t)=>{ if(!dbNS) return; const g=sig(s); if(g===(localStorage.getItem(SIG)||'')) return; ref('session1').set({j:s?JSON.stringify(s):'', t}).then(()=>localStorage.setItem(SIG,g)).catch(()=>{}); };
  const clear0=clearSession;
  clearSession=function(){ clear0(); push(null,Date.now()); };
  const leave=()=>{ const s=loadLS(SESS_KEY,null); if(s) push(s,s.savedAt); };
  async function pullSession(){
    if(session && !session.done) return;
    const snap=await ref('session1').get(), d=snap.exists?snap.data():null, local=await loadSavedSession(), g=sig(local);
    if(local && g!==(localStorage.getItem(SIG)||'') && (!d || local.savedAt>d.t)){ push(local,local.savedAt); return; }
    if(!d || (session && !session.done)) return;
    const box=document.getElementById('resumeBox');
    if(d.j){ const r=JSON.parse(d.j); localStorage.setItem(SIG,sig(r)); if(sig(r)===g) return;
      localStorage.setItem(SESS_KEY,d.j); if(useIdb) await idbSet(SESS_KEY,r); if(box) box.remove(); askResumeTest(r); }
    else if(local && d.t>local.savedAt){ clear0(); if(box) box.remove(); localStorage.setItem(SIG,''); }
  }
  async function pullDevice(){
    const snap=await ref('device1').get(), d=snap.exists?snap.data():{};
    const L=loadLS('gc_map_gone',[]), B=loadLS(MB,[]), R=d.map||[];
    const map=[...new Set([...R,...L])].filter(x=>!(B.includes(x) && (!L.includes(x) || !R.includes(x))));
    const seen=new Map(); [...(d.notif||[]),...loadLS('gc_notif',[])].forEach(n=>{ const k=n.t+'|'+n.m, o=seen.get(k); seen.set(k,{t:n.t,m:n.m,s:(n.s||(o&&o.s))?1:0}); });
    const notif=[...seen.values()].sort((x,y)=>y.t-x.t).slice(0,50);
    saveLS('gc_map_gone',map); saveLS('gc_notif',notif); if(window.tmNotifReload) window.tmNotifReload();
    if(JSON.stringify([map,notif])!==JSON.stringify([R,d.notif||[]])) await ref('device1').set({map,notif});
    saveLS(MB,map);
  }
  let last=0;
  const sync=async()=>{ if(!dbNS || Date.now()-last<60000) return; last=Date.now(); try{ await pullSession(); }catch(e){ console.warn(e); } try{ await pullDevice(); }catch(e){ console.warn(e); } };
  const boot=setInterval(()=>{ if(dbNS && _setRead){ clearInterval(boot); sync(); } },2000);
  document.addEventListener('visibilitychange',()=>{ if(document.hidden){ leave(); last=0; if(dbNS) pullDevice().catch(()=>{}); } else sync(); });
  window.addEventListener('pagehide',leave);
})();
