'use strict';
// 首頁「濾鏡」：選一張照片，套上濾鏡（filter.js）後存到相簿。全部在手機裡處理，不上傳。
// 一次一張（使用者 2026/12/17 決定）；右上角「換照片」換成另一張。
// 存出來的是原尺寸：走 app.js 的 renderFull（JPEG 分段壓縮、保留 P3 與拍攝日期、移除 GPS；PNG 照舊輸出 PNG）。
// 跟 app.js／sign.js 共用：$、state、showPage、makeCanvas、ctx2d、decodeImage、releaseImage、isImage、fillTiles、renderFull、shareOrDownload、toast…

const FLT_PREV_MAX = 1400;     // 畫面上用的縮小版（最長邊）

const fp = {
  photo: null,                 // { file, name, prev（縮小版）, view: { key, c }（套好濾鏡的縮小版） }
  id: Object.keys(FILTERS)[0],
  strength: 100,
  busy: false,
  result: null,                // 做好的檔案（任何改動就作廢）
  hold: false,                 // 按住照片：暫時看原圖
};
const fltCv = $('#fltCanvas');

// 套好濾鏡的縮小版（濾鏡和強度沒變就沿用，不重算）
function fltView(p) {
  const key = `${fp.id}|${fp.strength}`;
  if (p.view.c && p.view.key === key) return p.view.c;
  const c = p.view.c || makeCanvas(1, 1);
  c.width = p.prev.width; c.height = p.prev.height;
  const x = ctx2d(c, undefined, { willReadFrequently: true });
  x.drawImage(p.prev, 0, 0);
  const fn = makeFilterFn(fp.id, fp.strength);
  if (fn) {
    const im = x.getImageData(0, 0, c.width, c.height, { colorSpace: 'srgb' });   // 濾鏡是照 sRGB 算出來的（跟原尺寸輸出一致）
    fn(im.data);
    x.putImageData(im, 0, 0);
  }
  p.view = { key, c };
  return c;
}

function fltClear() {
  if (fp.photo) { freeCanvas(fp.photo.prev); freeCanvas(fp.photo.view.c); }
  fp.photo = null; fp.result = null; fp.hold = false;
}

// 選了照片：換掉原本那張
async function fltSetPhoto(file) {
  if (!file || !isImage(file)) return;
  let d;
  try { d = await decodeImage(file); } catch (e) { toast('這張照片打不開'); return; }
  const w = d.img.naturalWidth, h = d.img.naturalHeight, k = Math.min(1, FLT_PREV_MAX / Math.max(w, h));
  const prev = makeCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  ctx2d(prev).drawImage(d.img, 0, 0, prev.width, prev.height);
  releaseImage(d);
  fltClear();
  fp.photo = { file, name: file.name || 'photo.jpg', prev, view: {} };
  renderFlt();
}

/* ---------- 畫面 ---------- */
function drawFlt() {
  const p = fp.photo;
  $('#fltAdd').hidden = !!p;
  fltCv.hidden = !p;
  $('#fltTag').hidden = !p;
  if (!p) {
    const r = $('#fltAdd').getBoundingClientRect();
    if (r.width > 10) fillTiles($('#fltTiles'), r.width, r.height, '選照片', () => $('#fltFile').click());
    return;
  }
  const wrap = $('#fltWrap').getBoundingClientRect();
  if (wrap.width < 10) return;
  const src = fp.hold ? p.prev : fltView(p);
  const sc = Math.min(wrap.width / src.width, wrap.height / src.height);   // 照片撐滿整塊（不留內距）
  const cw = Math.max(1, Math.round(src.width * sc)), ch = Math.max(1, Math.round(src.height * sc)), dpr = getDpr();
  fltCv.style.width = `${cw}px`; fltCv.style.height = `${ch}px`;
  fltCv.width = Math.round(cw * dpr); fltCv.height = Math.round(ch * dpr);
  const x = ctx2d(fltCv);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, fltCv.width, fltCv.height);
  $('#fltTag').textContent = fp.hold ? '原圖' : `${FILTERS[fp.id].name} ${fp.strength}%`;
}
function renderFlt() {
  const has = !!fp.photo;
  document.body.classList.toggle('flt-none', !has);
  document.body.classList.toggle('flt-busy', fp.busy);
  $('#fltPick').hidden = !has || fp.busy;
  document.querySelectorAll('#fltList .chip').forEach(b => b.classList.toggle('on', b.dataset.f === fp.id));
  const r = $('#fltStrength');
  r.value = fp.strength; setRangeFill(r);
  $('#fltStrengthOut').textContent = `${fp.strength}%`;
  const ready = !!fp.result;
  $('#fltMake').hidden = ready;
  $('#fltSave').hidden = !ready;
  $('#fltMake').disabled = !has || fp.busy;
  $('#fltMake').textContent = fp.busy ? '處理中…' : '套用濾鏡';
  drawFlt();
}

/* ---------- 做出原尺寸檔案、存到相簿 ---------- */
async function fltMake() {
  const p = fp.photo;
  if (fp.busy || !p) return;
  fp.busy = true; renderFlt();
  toastLoading('正在套用濾鏡');
  await tick();
  try {
    fp.result = await renderFull({ file: p.file, name: p.name, texts: [], stickers: [], filter: { id: fp.id, strength: fp.strength }, suffix: '_filter' });
    toastDone('做好了');
  } catch (e) {
    console.warn(e);
    fp.result = null;
    toast('沒有做成功（可能照片太大），請再試一次', 4000);
  }
  fp.busy = false;
  renderFlt();
}
async function fltSave() {
  if (!fp.result) return;
  if (await shareOrDownload([fp.result])) { fp.result = null; renderFlt(); }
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
function fltSet(patch) { if (fp.busy) return; Object.assign(fp, patch); fp.result = null; renderFlt(); }

(function initFlt() {
  $('#fltBtn').addEventListener('click', openFltPage);
  $('#fltBack').innerHTML = IC_SIG.back;
  $('#fltBack').addEventListener('click', fltLeave);
  $('#fltPick').addEventListener('click', () => { if (!fp.busy) $('#fltFile').click(); });
  $('#fltFile').addEventListener('change', async e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; await fltSetPhoto(f); });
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
  $('#fltSave').innerHTML = `${IC.save}<span>存到相簿</span>`;
  // 按住照片：看原圖；放開：回到套濾鏡的樣子
  const wrap = $('#fltWrap');
  const holdOn = e => { if (!fp.photo) return; try { wrap.setPointerCapture(e.pointerId); } catch (err) {} fp.hold = true; drawFlt(); };
  const holdOff = () => { if (!fp.hold) return; fp.hold = false; drawFlt(); };
  wrap.addEventListener('pointerdown', holdOn);
  wrap.addEventListener('pointerup', holdOff);
  wrap.addEventListener('pointercancel', holdOff);
  window.addEventListener('resize', () => { if (state.page === 'fltp') drawFlt(); });
  if (window.ResizeObserver) new ResizeObserver(() => { if (state.page === 'fltp') drawFlt(); }).observe(wrap);
})();

// 給自動測試用
window.__flt = { fp, fltSetPhoto, fltMake, fltSave, fltSet, openFltPage, renderFlt };
