'use strict';
// 照片去背：把拍的、相簿裡的、別的繪圖 App 匯出的簽名照片，去掉白紙（或淺色）背景，只留筆跡，存成「我的簽名」。
// 全部在這支手機上計算（不上傳、不用外部服務）。做法：
//   1. 照片縮到最長邊 1600 來算。原本就是透明背景的 PNG：直接用它的透明度。
//   2. 分區域找「紙」的亮度（每一小塊裡偏亮的那些點），拍照時一邊亮一邊暗也能各自判斷。
//   3. 每個點比那一區的紙暗多少 → 筆跡有多濃 → 透明度。「去背強度」決定多淡的痕跡要當成背景去掉。
//   4. 深色背景配淺色筆跡（例如黑底白字）：自動判斷，反過來算。
//   5. 自動裁掉四周的空白。
// 跟 sign.js 共用：sig、saveSigs、requestPersist、sigFile、askBackupOnce、openSigs、showPage、IC_SIG、SIG_MAX…

const CUT_MAX = 1600;     // 計算用的最長邊
const CUT_SAVE_MAX = 1200; // 存起來的最長邊（存在手機的 App 資料裡，太大會塞不下）
const CUT_INK = [26, 25, 23];   // 單色時的筆跡顏色（之後放到照片上可以換任何顏色）

const cut = { W: 0, H: 0, rgba: null, v: null, bg: null, hasAlpha: false, dark: false, strength: 40, mono: true, out: null, timer: 0,
  from: 'sigs',   // 從哪裡來的：'home'（首頁的「圖片去背」）或 'sigs'（我的簽名的匯入）；按返回回到那裡
  file: null,     // 先做好的「存到相簿」PNG（iPhone 規定要在按下按鈕的當下叫出分享選單，來不及現做）
  fileTimer: 0,
  view: { scale: 1, tx: 0, ty: 0 } };
const cutCv = $('#cutCanvas');
function applyCutZoom() {
  const wrap = $('#cutWrap');
  if (!wrap) return;
  cut.view.scale = clamp(cut.view.scale, 1, 6);
  if (cut.view.scale <= 1.01) {
    cut.view.scale = 1; cut.view.tx = 0; cut.view.ty = 0;
  } else {
    const maxX = Math.max(40, (cutCv.offsetWidth * cut.view.scale - wrap.clientWidth) / 2 + 40);
    const maxY = Math.max(40, (cutCv.offsetHeight * cut.view.scale - wrap.clientHeight) / 2 + 40);
    cut.view.tx = clamp(cut.view.tx, -maxX, maxX);
    cut.view.ty = clamp(cut.view.ty, -maxY, maxY);
  }
  cutCv.style.transform = `translate3d(${cut.view.tx.toFixed(1)}px, ${cut.view.ty.toFixed(1)}px, 0) scale(${cut.view.scale.toFixed(3)})`;
  const meta = $('#cutZoomMeta');
  if (meta) {
    meta.hidden = cut.view.scale <= 1.04;
    if (!meta.hidden) meta.textContent = `${cut.view.scale.toFixed(1)}×`;
  }
}
function resetCutZoom() { cut.view.scale = 1; cut.view.tx = 0; cut.view.ty = 0; applyCutZoom(); }

// 首頁「圖片去背」：先進去背頁（還沒有照片），在裡面選照片
function openCutPage() {
  if (state.busy) return;
  cutClose();
  cut.from = 'home';
  showPage('cut');
  renderCut();
  drawCut();
}
// 讀照片、先算好每個點的亮度和背景
async function openCut(file, from) {
  if (from) cut.from = from;
  let d;
  try { d = await decodeImage(file); } catch (e) { toast('這張照片打不開'); return; }
  try {
    const w0 = d.img.naturalWidth, h0 = d.img.naturalHeight, k = Math.min(1, CUT_MAX / Math.max(w0, h0));
    const W = Math.max(1, Math.round(w0 * k)), H = Math.max(1, Math.round(h0 * k));
    const c = makeCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(d.img, 0, 0, W, H);
    const rgba = x.getImageData(0, 0, W, H).data;
    freeCanvas(c);
    Object.assign(cut, { W, H, rgba, strength: 40, mono: true, out: null });
    cutAnalyze();
  } finally { releaseImage(d); }
  showPage('cut');
  resetCutZoom();
  renderCut();
  cutRun();
}

function cutAnalyze() {
  const { W, H, rgba } = cut, n = W * H;
  // 原本就有透明的地方（透明背景的 PNG）
  let clear = 0;
  for (let i = 3; i < rgba.length; i += 4 * 7) if (rgba[i] < 240) clear++;
  cut.hasAlpha = clear > n / 7 * 0.05;
  // 亮度（0～1）；深色背景就反過來（讓「紙」一律是亮的）
  const lum = new Float32Array(n), hist = new Uint32Array(64);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const L = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
    lum[i] = L;
    if ((i & 3) === 0) hist[Math.min(63, L * 64 | 0)]++;
  }
  let tot = 0; for (const h of hist) tot += h;
  let acc = 0, med = 0; for (let b = 0; b < 64; b++) { acc += hist[b]; if (acc >= tot / 2) { med = (b + 0.5) / 64; break; } }
  cut.dark = !cut.hasAlpha && med < 0.4;
  if (cut.dark) for (let i = 0; i < n; i++) lum[i] = 1 - lum[i];
  cut.v = lum;
  // 分區域的「紙」亮度：每一塊取偏亮的那 10%（筆跡比紙暗），再跟鄰居比、抹平
  const B = Math.max(16, Math.round(Math.max(W, H) / 40));
  const gw = Math.ceil(W / B), gh = Math.ceil(H / B), g = new Float32Array(gw * gh);
  const hb = new Uint32Array(64);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    hb.fill(0); let cnt = 0;
    const x1 = Math.min(W, (gx + 1) * B), y1 = Math.min(H, (gy + 1) * B);
    for (let y = gy * B; y < y1; y += 2) for (let x = gx * B; x < x1; x += 2) { hb[Math.min(63, lum[y * W + x] * 64 | 0)]++; cnt++; }
    let a = 0, v = 1; for (let b = 63; b >= 0; b--) { a += hb[b]; if (a >= cnt * 0.1) { v = (b + 0.5) / 64; break; } }
    g[gy * gw + gx] = v;
  }
  const g2 = new Float32Array(gw * gh), g3 = new Float32Array(gw * gh);
  const at = (arr, x, y) => arr[clamp(y, 0, gh - 1) * gw + clamp(x, 0, gw - 1)];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m = Math.max(m, at(g, x + dx, y + dy)); g2[y * gw + x] = m; }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let s = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += at(g2, x + dx, y + dy); g3[y * gw + x] = s / 9; }
  // 每個點的背景亮度（用四周的格子平滑內插）
  const bg = new Float32Array(n);
  for (let y = 0; y < H; y++) {
    const fy = clamp(y / B - 0.5, 0, gh - 1), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = clamp(x / B - 0.5, 0, gw - 1), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const a = g3[y0 * gw + x0] * (1 - tx) + g3[y0 * gw + x1] * tx, b = g3[y1 * gw + x0] * (1 - tx) + g3[y1 * gw + x1] * tx;
      bg[y * W + x] = a * (1 - ty) + b * ty;
    }
  }
  cut.bg = bg;
}

// 照目前的強度算出去背結果（裁好空白）
function cutCompute() {
  const { W, H, rgba, v, bg } = cut, n = W * H;
  const t0 = 0.05 + 0.3 * cut.strength / 100, t1 = t0 + 0.16;
  const A = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    let a;
    if (cut.hasAlpha) {
      a = rgba[i * 4 + 3] / 255;
      if (a < t0) a = 0;
    } else {
      const b = Math.max(bg[i], 0.08), ink = clamp((b - v[i]) / b, 0, 1);
      a = ink <= t0 ? 0 : ink >= t1 ? 1 : ((ink - t0) / (t1 - t0)) ** 2 * (3 - 2 * (ink - t0) / (t1 - t0));
    }
    A[i] = Math.round(a * 255);
  }
  // 裁空白：每一列、每一行至少要有幾個明顯的點才算（紙上零星的雜點不會把範圍撐大）
  const need = Math.max(2, Math.round(Math.min(W, H) * 0.003));
  const colC = new Uint32Array(W), rowC = new Uint32Array(H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (A[y * W + x] > 60) { colC[x]++; rowC[y]++; }
  let x0 = 0, x1 = W - 1, y0 = 0, y1 = H - 1;
  while (x0 < W && colC[x0] < need) x0++;
  while (x1 > x0 && colC[x1] < need) x1--;
  while (y0 < H && rowC[y0] < need) y0++;
  while (y1 > y0 && rowC[y1] < need) y1--;
  if (x0 >= W || y0 >= H || x1 - x0 < 3 || y1 - y0 < 3) return null;
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.02) + 2;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const c = makeCanvas(cw, ch), x = c.getContext('2d'), img = x.createImageData(cw, ch), o = img.data;
  for (let y = 0; y < ch; y++) for (let xx = 0; xx < cw; xx++) {
    const i = (y + y0) * W + xx + x0, q = (y * cw + xx) * 4;
    if (cut.mono) { o[q] = CUT_INK[0]; o[q + 1] = CUT_INK[1]; o[q + 2] = CUT_INK[2]; }
    else { o[q] = rgba[i * 4]; o[q + 1] = rgba[i * 4 + 1]; o[q + 2] = rgba[i * 4 + 2]; }
    o[q + 3] = A[i];
  }
  x.putImageData(img, 0, 0);
  return c;
}

function cutRun() {
  if (cut.out) freeCanvas(cut.out);
  cut.out = cutCompute();
  drawCut();
  cutPrepareFile();
}
// 「存到相簿」用的透明背景 PNG：結果一變就重新準備
function cutPrepareFile() {
  cut.file = null;
  clearTimeout(cut.fileTimer);
  const o = cut.out;
  if (!o) return;
  cut.fileTimer = setTimeout(() => o.toBlob(b => {
    if (!b || o !== cut.out) return;
    const t = new Date(), p = n => String(n).padStart(2, '0');
    cut.file = new File([b], `cutout_${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}.png`, { type: 'image/png', lastModified: Date.now() });
  }, 'image/png'), 250);
}
function cutAlbum() {
  if (!cut.out) return;
  if (!cut.file) { toast('還在準備，請再按一次'); return; }
  shareFiles([cut.file]);
}
function cutSchedule() { clearTimeout(cut.timer); cut.timer = setTimeout(cutRun, 30); }

function drawCut() {
  const wrap = $('#cutWrap').getBoundingClientRect(), none = !cut.rgba, empty = !cut.out;
  $('#cutAdd').hidden = !none;                  // 還沒選照片
  $('#cutEmpty').hidden = none || !empty;       // 選了但找不到筆跡
  $('#cutPick').hidden = none;
  cutCv.hidden = empty;
  $('#cutSave').disabled = $('#cutAlbum').disabled = empty;
  document.body.classList.toggle('cut-none', none);
  if (none) { const r = $('#cutAdd').getBoundingClientRect(); if (r.width > 10) fillTiles($('#cutTiles'), r.width, r.height, '選一張照片', () => $('#cutFile').click()); }
  if (empty || wrap.width < 10) return;
  const o = cut.out, dpr = Math.min(3, window.devicePixelRatio || 1);
  const k = Math.min(1, (wrap.width - 16) / o.width, (wrap.height - 16) / o.height) || 1;
  const sc = Math.min(k, ((wrap.width - 16) / o.width), ((wrap.height - 16) / o.height));
  const cw = Math.max(1, Math.round(o.width * sc)), ch = Math.max(1, Math.round(o.height * sc));
  cutCv.style.width = `${cw}px`; cutCv.style.height = `${ch}px`;
  cutCv.width = Math.round(cw * dpr); cutCv.height = Math.round(ch * dpr);
  const x = cutCv.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(o, 0, 0, cutCv.width, cutCv.height);
}
function renderCut() {
  // 滑桿是「粗細」（往右＝筆畫留比較多、比較粗），跟內部的去背強度剛好相反（使用者 2026/12/03：原本的方向感覺弄反了）
  const r = $('#cutStrength'), thick = 100 - cut.strength;
  r.value = thick; setRangeFill(r);
  $('#cutStrengthOut').textContent = String(thick).padStart(2, '0');
  $('#cutStrengthRow').hidden = false;
  document.querySelectorAll('#cutColor .chip').forEach(b => b.classList.toggle('on', (b.dataset.m === 'mono') === cut.mono));
}

// 存成「我的簽名」
async function cutSave() {
  if (!cut.out) return;
  if (sig.list.length >= SIG_MAX) { toast(`最多存 ${SIG_MAX} 個簽名，先刪掉幾個`); return; }
  const o = cut.out, k = Math.min(1, CUT_SAVE_MAX / Math.max(o.width, o.height));
  const c = makeCanvas(Math.max(1, Math.round(o.width * k)), Math.max(1, Math.round(o.height * k)));
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(o, 0, 0, c.width, c.height);
  const s = { id: 'sig' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), created: Date.now(), kind: 'img', mono: cut.mono, opacity: 100, w: c.width, h: c.height, img: c.toDataURL('image/png') };
  freeCanvas(c);
  sig.list.unshift(s);
  if (!saveSigs()) { sig.list.shift(); return; }
  requestPersist();
  cutClose();
  openSigs();
  toastDone('簽名存好了');
  await askBackupOnce(s, sigFile(s).catch(() => null));
}
function cutClose() {
  if (cut.out) freeCanvas(cut.out);
  clearTimeout(cut.fileTimer);
  Object.assign(cut, { rgba: null, v: null, bg: null, out: null, file: null });
  resetCutZoom();
}
function cutLeave() { const from = cut.from; cutClose(); if (from === 'home') showPage('main'); else openSigs(); }

// 簽名去背預覽區的兩指縮放、單指拖曳移動、雙擊放大／還原（與預覽頁一致，不影響實際輸出）
function bindCutZoomGestures() {
  const wrap = $('#cutWrap');
  const pts = new Map();
  let mode = null, pan = null, pinch = null, lastTap = 0;
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid2 = (a, b) => {
    const r = wrap.getBoundingClientRect();
    return { x: (a.x + b.x) / 2 - (r.left + r.width / 2), y: (a.y + b.y) / 2 - (r.top + r.height / 2) };
  };
  wrap.addEventListener('pointerdown', e => {
    if (!cut.out) return;   // 還沒選照片時保留 #cutTiles 點擊選檔
    try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      mode = 'pan';
      pan = { x0: e.clientX, y0: e.clientY, tx0: cut.view.tx, ty0: cut.view.ty, moved: false };
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      mode = 'pinch';
      pinch = { d0: Math.max(10, dist2(a, b)), m0: mid2(a, b), s0: cut.view.scale, tx0: cut.view.tx, ty0: cut.view.ty };
    }
  });
  wrap.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const ns = clamp(pinch.s0 * (Math.max(10, dist2(a, b)) / pinch.d0), 1, 6);
      const m = mid2(a, b);
      const ratio = ns / pinch.s0;
      cut.view.scale = ns;
      cut.view.tx = m.x - (pinch.m0.x - pinch.tx0) * ratio;
      cut.view.ty = m.y - (pinch.m0.y - pinch.ty0) * ratio;
      applyCutZoom();
    } else if (mode === 'pan' && pan && cut.view.scale > 1.01) {
      const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
      if (Math.hypot(dx, dy) > 4) pan.moved = true;
      cut.view.tx = pan.tx0 + dx;
      cut.view.ty = pan.ty0 + dy;
      applyCutZoom();
    } else if (mode === 'pan' && pan) {
      if (Math.hypot(e.clientX - pan.x0, e.clientY - pan.y0) > 6) pan.moved = true;
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (mode === 'pan' && pan && !pan.moved && pts.size === 0) {
      const now = Date.now();
      if (now - lastTap < 300) {
        lastTap = 0;
        if (cut.view.scale > 1.05) resetCutZoom();
        else { cut.view.scale = 2.5; cut.view.tx = 0; cut.view.ty = 0; applyCutZoom(); }
      } else lastTap = now;
    }
    if (pts.size < 2 && mode === 'pinch') mode = null;
    if (pts.size === 0) { mode = null; pan = null; pinch = null; }
  };
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
}

(function initCut() {
  $('#cutBack').innerHTML = IC_SIG.back;
  $('#cutBack').addEventListener('click', cutLeave);
  bindCutZoomGestures();
  $('#cutBtn').addEventListener('click', openCutPage);
  $('#cutPick').addEventListener('click', () => $('#cutFile').click());
  $('#cutFile').addEventListener('change', async e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) await openCut(f); });
  $('#cutAlbum').addEventListener('click', cutAlbum);
  $('#cutAlbum').innerHTML = `${IC.save}<span>存到相簿</span>`;
  $('#cutStrength').addEventListener('input', e => { cut.strength = 100 - +e.target.value; renderCut(); cutSchedule(); });
  document.querySelectorAll('#cutColor .chip').forEach(b => b.addEventListener('click', () => { cut.mono = b.dataset.m === 'mono'; renderCut(); cutRun(); }));
  $('#cutSave').addEventListener('click', cutSave);
  window.addEventListener('resize', () => { if (state.page === 'cut') drawCut(); });
})();

// 給自動測試用
window.__cut = { cut, openCut, openCutPage, cutCompute, cutSave, cutRun, cutAlbum, resetCutZoom };
