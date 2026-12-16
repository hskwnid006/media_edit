'use strict';
// 首頁「濾鏡」：選一張或好幾張照片，套上同一個濾鏡（filter.js）後存到相簿。全部在手機裡處理，不上傳。
// 存出來的是原尺寸：走 app.js 的 renderFull（JPEG 分段壓縮、保留 P3 與拍攝日期、移除 GPS；PNG 照舊輸出 PNG）。
// 跟 app.js／sign.js 共用：$、state、showPage、makeCanvas、ctx2d、decodeImage、releaseImage、isImage、fillTiles、renderFull、shareOrDownload、toast…

const FLT_MAX = 10;            // 一次最多幾張
const FLT_PREV_MAX = 1400;     // 畫面上用的縮小版（最長邊）

const fp = {
  items: [],                   // { id, file, name, prev（縮小版）, view: { key, c }（套好濾鏡的縮小版）, thumb }
  cur: 0,
  id: Object.keys(FILTERS)[0],
  strength: 100,
  busy: false,
  results: null,               // 做好的檔案（任何改動就作廢）
  hold: false,                 // 按住照片：暫時看原圖
};
let fltNextId = 1;
const fltCv = $('#fltCanvas');
const fltKey = () => `${fp.id}|${fp.strength}`;

// 套好濾鏡的版本（濾鏡和強度沒變就沿用，不重算）
function fltApplied(src, cache) {
  const key = fltKey();
  if (cache.c && cache.key === key) return cache.c;
  const c = cache.c || makeCanvas(1, 1);
  c.width = src.width; c.height = src.height;
  const x = ctx2d(c, undefined, { willReadFrequently: true });
  x.drawImage(src, 0, 0);
  const fn = makeFilterFn(fp.id, fp.strength);
  if (fn) {
    const im = x.getImageData(0, 0, c.width, c.height, { colorSpace: 'srgb' });   // 濾鏡是照 sRGB 算出來的（跟原尺寸輸出一致）
    fn(im.data);
    x.putImageData(im, 0, 0);
  }
  cache.key = key; cache.c = c;
  return c;
}

function fltFree(it) { freeCanvas(it.prev); freeCanvas(it.tsrc); freeCanvas(it.view.c); freeCanvas(it.tview.c); }
function fltClear() { fp.items.forEach(fltFree); fp.items = []; fp.cur = 0; fp.results = null; fp.hold = false; }

async function fltAddFiles(fileList) {
  let files = Array.from(fileList || []).filter(isImage);
  if (!files.length) return;
  const room = FLT_MAX - fp.items.length;
  if (files.length > room) { toast(room > 0 ? `最多 ${FLT_MAX} 張，只加了前 ${room} 張` : `最多 ${FLT_MAX} 張`); files = files.slice(0, Math.max(0, room)); }
  const first = fp.items.length;
  for (const file of files) {
    try {
      const d = await decodeImage(file);
      const w = d.img.naturalWidth, h = d.img.naturalHeight, k = Math.min(1, FLT_PREV_MAX / Math.max(w, h));
      const prev = makeCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
      ctx2d(prev).drawImage(d.img, 0, 0, prev.width, prev.height);
      releaseImage(d);
      // 縮圖用的小正方形（中間裁切）
      const s = Math.round(62 * getDpr()), side = Math.min(prev.width, prev.height), tsrc = makeCanvas(s, s);
      ctx2d(tsrc).drawImage(prev, (prev.width - side) / 2, (prev.height - side) / 2, side, side, 0, 0, s, s);
      fp.items.push({ id: fltNextId++, file, name: file.name || 'photo.jpg', prev, tsrc, view: {}, tview: {} });
    } catch (e) { toast('這張照片打不開'); }
  }
  if (fp.items.length > first) fp.cur = first;
  fp.results = null;
  renderFlt();
}
function fltRemove(id) {
  if (fp.busy) return;
  const i = fp.items.findIndex(it => it.id === id);
  if (i < 0) return;
  fltFree(fp.items[i]);
  fp.items.splice(i, 1);
  if (fp.cur >= fp.items.length) fp.cur = Math.max(0, fp.items.length - 1);
  else if (fp.cur > i) fp.cur--;
  fp.results = null;
  renderFlt();
}

/* ---------- 畫面 ---------- */
function drawFlt() {
  const none = !fp.items.length, it = fp.items[fp.cur];
  $('#fltAdd').hidden = !none;
  fltCv.hidden = none;
  if (none) {
    const r = $('#fltAdd').getBoundingClientRect();
    if (r.width > 10) fillTiles($('#fltTiles'), r.width, r.height, '選照片', () => $('#fltFile').click());
    $('#fltTag').hidden = true;
    return;
  }
  const wrap = $('#fltWrap').getBoundingClientRect();
  if (wrap.width < 10) return;
  const src = fp.hold ? it.prev : fltApplied(it.prev, it.view);
  const sc = Math.min((wrap.width - 16) / src.width, (wrap.height - 16) / src.height);
  const cw = Math.max(1, Math.round(src.width * sc)), ch = Math.max(1, Math.round(src.height * sc)), dpr = getDpr();
  fltCv.style.width = `${cw}px`; fltCv.style.height = `${ch}px`;
  fltCv.width = Math.round(cw * dpr); fltCv.height = Math.round(ch * dpr);
  const x = ctx2d(fltCv);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, fltCv.width, fltCv.height);
  const tag = $('#fltTag');
  tag.hidden = false;
  tag.textContent = fp.hold ? '原圖' : `${FILTERS[fp.id].name} ${fp.strength}%`;
}
function renderFltThumbs() {
  const box = $('#fltThumbs');
  box.textContent = '';
  box.hidden = fp.items.length < 2;   // 只有一張時不用縮圖列
  if (box.hidden) return;
  fp.items.forEach((it, i) => {
    const b = document.createElement('button');
    b.className = 'th' + (i === fp.cur ? ' on' : '');
    b.setAttribute('aria-label', `第 ${i + 1} 張`);
    b.appendChild(fltApplied(it.tsrc, it.tview));
    b.addEventListener('click', () => { if (fp.cur !== i) { fp.cur = i; renderFlt(); } });
    if (!fp.busy) {
      const xb = document.createElement('span');
      xb.className = 'x'; xb.innerHTML = IC.x; xb.setAttribute('role', 'button'); xb.setAttribute('aria-label', '移除');
      xb.addEventListener('click', e => { e.stopPropagation(); fltRemove(it.id); });
      b.appendChild(xb);
    }
    box.appendChild(b);
  });
}
function renderFlt() {
  const n = fp.items.length;
  document.body.classList.toggle('flt-none', !n);
  document.body.classList.toggle('flt-busy', fp.busy);
  $('#fltPick').hidden = !n || n >= FLT_MAX || fp.busy;
  document.querySelectorAll('#fltList .chip').forEach(b => b.classList.toggle('on', b.dataset.f === fp.id));
  const r = $('#fltStrength');
  r.value = fp.strength; setRangeFill(r);
  $('#fltStrengthOut').textContent = `${fp.strength}%`;
  const ready = !!fp.results;
  $('#fltMake').hidden = ready;
  $('#fltSave').hidden = !ready;
  $('#fltMake').disabled = !n || fp.busy;
  $('#fltMake').textContent = fp.busy ? '處理中…' : n > 1 ? `套用濾鏡（${n} 張）` : '套用濾鏡';
  if (ready) $('#fltSave').innerHTML = `${IC.save}<span>存到相簿${fp.results.length > 1 ? `（${fp.results.length} 張）` : ''}</span>`;
  renderFltThumbs();
  drawFlt();
}

/* ---------- 做出原尺寸檔案、存到相簿 ---------- */
async function fltMake() {
  if (fp.busy || !fp.items.length) return;
  fp.busy = true; renderFlt();
  const out = [];
  let failed = 0;
  for (let i = 0; i < fp.items.length; i++) {
    const it = fp.items[i];
    const head = fp.items.length > 1 ? `正在套用第 ${i + 1}／${fp.items.length} 張` : '正在套用濾鏡';
    toastLoading(head);
    await tick();
    try {
      out.push(await renderFull({ file: it.file, name: it.name, texts: [], stickers: [], filter: { id: fp.id, strength: fp.strength }, suffix: '_filter' }));
    } catch (e) { failed++; console.warn(e); }
  }
  fp.busy = false;
  fp.results = out.length ? out : null;
  if (failed) toast(`有 ${failed} 張沒做成功（可能檔案太大）`);
  else toastDone(out.length > 1 ? `${out.length} 張都做好了` : '做好了');
  renderFlt();
}
async function fltSave() {
  if (!fp.results) return;
  if (await shareOrDownload(fp.results)) { fp.results = null; renderFlt(); }
}

/* ---------- 開關頁面、按鈕 ---------- */
function openFltPage() {
  if (state.busy) return;
  pauseVideo();
  showPage('fltp');
  renderFlt();
  requestAnimationFrame(drawFlt);
}
function fltLeave() { if (fp.busy) return; fltClear(); showPage('main'); }
// 只要改了濾鏡或強度：做好的檔案作廢
function fltSet(patch) { if (fp.busy) return; Object.assign(fp, patch); fp.results = null; renderFlt(); }

(function initFlt() {
  $('#fltBtn').addEventListener('click', openFltPage);
  $('#fltBack').innerHTML = IC_SIG.back;
  $('#fltBack').addEventListener('click', fltLeave);
  $('#fltPick').addEventListener('click', () => { if (!fp.busy) $('#fltFile').click(); });
  $('#fltFile').addEventListener('change', async e => { const fs = e.target.files; await fltAddFiles(fs); e.target.value = ''; });
  const box = $('#fltList');
  for (const [id, f] of Object.entries(FILTERS)) {
    const b = document.createElement('button');
    b.className = 'chip'; b.dataset.f = id; b.textContent = f.name;
    b.addEventListener('click', () => fltSet({ id }));
    box.appendChild(b);
  }
  $('#fltStrength').addEventListener('input', e => fltSet({ strength: +e.target.value }));
  $('#fltMake').addEventListener('click', fltMake);
  $('#fltSave').addEventListener('click', fltSave);
  // 按住照片：看原圖；放開：回到套濾鏡的樣子
  const wrap = $('#fltWrap');
  const holdOn = e => { if (!fp.items.length) return; try { wrap.setPointerCapture(e.pointerId); } catch (err) {} fp.hold = true; drawFlt(); };
  const holdOff = () => { if (!fp.hold) return; fp.hold = false; drawFlt(); };
  wrap.addEventListener('pointerdown', holdOn);
  wrap.addEventListener('pointerup', holdOff);
  wrap.addEventListener('pointercancel', holdOff);
  window.addEventListener('resize', () => { if (state.page === 'fltp') drawFlt(); });
  if (window.ResizeObserver) new ResizeObserver(() => { if (state.page === 'fltp') drawFlt(); }).observe(wrap);
})();

// 給自動測試用
window.__flt = { fp, fltAddFiles, fltMake, fltSave, fltRemove, fltSet, openFltPage, renderFlt };
