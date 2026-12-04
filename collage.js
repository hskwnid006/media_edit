'use strict';
// 照片拼貼：把 2～6 張照片拼成一張。全部在這支手機處理，不會上傳。
// 每一格：空的時候中間有「＋」，點一下選照片；放好後可以在格子裡拖曳、兩指放大縮小。
// 下面可以選幾張、版型、比例、邊框粗細和顏色。改張數時已經放好的照片會留著。
// 跟 app.js／sign.js 共用：$、state、showPage、makeCanvas、decodeImage、releaseImage、isImage、COLORS、IC、IC_SIG、toast…

const COLLAGE_KEY = 'media_edit_collage_v1';
const COLLAGE_MAX = 6;
const COLLAGE_PREV_MAX = 1600;   // 每張照片在畫面上用的縮小版（最長邊）
const COLLAGE_OUT = 3600;        // 存出來的拼貼最長邊（iPhone 一張畫布最多約 1677 萬像素，3600×3600 在範圍內）
const COLLAGE_ZOOM_MAX = 5;

// 版型：每一格是 [x, y, 寬, 高]（整張當成 1×1）
const C3 = 1 / 3, C2 = 1 / 2, C4 = 1 / 4;
const COLLAGE_LAYOUTS = {
  2: [
    [[0, 0, C2, 1], [C2, 0, C2, 1]],                                             // 左右
    [[0, 0, 1, C2], [0, C2, 1, C2]],                                             // 上下
  ],
  3: [
    [[0, 0, C2, 1], [C2, 0, C2, C2], [C2, C2, C2, C2]],                          // 左一大＋右二
    [[0, 0, 1, C2], [0, C2, C2, C2], [C2, C2, C2, C2]],                          // 上一大＋下二
    [[0, 0, C3, 1], [C3, 0, C3, 1], [2 * C3, 0, C3, 1]],                              // 三直條
    [[0, 0, 1, C3], [0, C3, 1, C3], [0, 2 * C3, 1, C3]],                              // 三橫條
  ],
  4: [
    [[0, 0, C2, C2], [C2, 0, C2, C2], [0, C2, C2, C2], [C2, C2, C2, C2]],        // 田字
    [[0, 0, 2 * C3, 1], [2 * C3, 0, C3, C3], [2 * C3, C3, C3, C3], [2 * C3, 2 * C3, C3, C3]],   // 左一大＋右三
    [[0, 0, 1, 2 * C3], [0, 2 * C3, C3, C3], [C3, 2 * C3, C3, C3], [2 * C3, 2 * C3, C3, C3]],   // 上一大＋下三
  ],
  5: [
    [[0, 0, C2, C2], [C2, 0, C2, C2], [0, C2, C3, C2], [C3, C2, C3, C2], [2 * C3, C2, C3, C2]],   // 上二＋下三
    [[0, 0, C3, C2], [C3, 0, C3, C2], [2 * C3, 0, C3, C2], [0, C2, C2, C2], [C2, C2, C2, C2]],   // 上三＋下二
    [[0, 0, C2, 1], [C2, 0, C4, C2], [C2 + C4, 0, C4, C2], [C2, C2, C4, C2], [C2 + C4, C2, C4, C2]],   // 左一大＋右四
    [[0, 0, 1, C2], [0, C2, C4, C2], [C4, C2, C4, C2], [C2, C2, C4, C2], [C2 + C4, C2, C4, C2]],       // 上一大＋下四
  ],
  6: [
    [[0, 0, C3, C2], [C3, 0, C3, C2], [2 * C3, 0, C3, C2], [0, C2, C3, C2], [C3, C2, C3, C2], [2 * C3, C2, C3, C2]],   // 兩排各三
    [[0, 0, C2, C3], [C2, 0, C2, C3], [0, C3, C2, C3], [C2, C3, C2, C3], [0, 2 * C3, C2, C3], [C2, 2 * C3, C2, C3]],   // 三排各二
    [[0, 0, 2 * C3, 2 * C3], [2 * C3, 0, C3, C3], [2 * C3, C3, C3, C3], [0, 2 * C3, C3, C3], [C3, 2 * C3, C3, C3], [2 * C3, 2 * C3, C3, C3]],   // 左上一大＋旁邊五
  ],
};
const COLLAGE_RATIOS = [['1:1', 1, 1], ['3:4', 3, 4], ['4:3', 4, 3], ['9:16', 9, 16]];
const COLLAGE_COLORS = ['#ffffff', '#000000', '#f5f5f7', '#ff5fa2', '#ffd60a', '#4d8dff'];

const col = Object.assign({
  n: 4, layout: { 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, ratio: 0, border: 2, color: '#ffffff',
}, loadCollage(), {
  slots: Array.from({ length: COLLAGE_MAX }, () => null),   // 每一格的照片：{ file, w, h, prev, z（放大倍數）, cx, cy（格子中心對到照片的哪裡，0～1）}
  sel: -1,          // 選中的格子
  pickFor: -1,      // 正在幫哪一格選照片
  busy: false,
  result: null,     // 做好的檔案（有任何改動就作廢）
});
function loadCollage() { try { return JSON.parse(localStorage.getItem(COLLAGE_KEY) || '{}') || {}; } catch (e) { return {}; } }
function saveCollage() { try { localStorage.setItem(COLLAGE_KEY, JSON.stringify({ n: col.n, layout: col.layout, ratio: col.ratio, border: col.border, color: col.color })); } catch (e) {} }

const colCv = $('#colCanvas');
const colLayout = () => { const list = COLLAGE_LAYOUTS[col.n]; return list[Math.min(col.layout[col.n] || 0, list.length - 1)]; };
const colRatio = () => COLLAGE_RATIOS[col.ratio] || COLLAGE_RATIOS[0];
const colFilled = () => col.slots.slice(0, col.n).filter(Boolean).length;

// 每一格在畫面（或輸出）上的位置。邊框粗細＝短邊的 border%；外框和格子之間的線一樣粗
function colRects(W, H) {
  const b = Math.min(W, H) * col.border / 100;
  return colLayout().map(([x, y, w, h]) => ({ x: x * (W - b) + b, y: y * (H - b) + b, w: Math.max(1, w * (W - b) - b), h: Math.max(1, h * (H - b) - b) }));
}
// 這一格要畫照片的哪一塊（照片一定蓋滿格子；z＝再放大幾倍；cx、cy 夾在不會露出空白的範圍內）
function colCrop(slot, r, sw, sh) {
  const s = Math.max(r.w / sw, r.h / sh) * slot.z;
  const vw = r.w / s, vh = r.h / s;
  const sx = clamp(slot.cx * sw - vw / 2, 0, sw - vw), sy = clamp(slot.cy * sh - vh / 2, 0, sh - vh);
  return { sx, sy, vw, vh, s };
}
function colClamp(slot, r) {
  const c = colCrop(slot, r, slot.w, slot.h);
  slot.cx = (c.sx + c.vw / 2) / slot.w; slot.cy = (c.sy + c.vh / 2) / slot.h;
}

/* ---------- 畫面 ---------- */
function sizeCollage() {
  const wrap = $('#colWrap').getBoundingClientRect();
  if (wrap.width < 10 || wrap.height < 10) return;
  const [, rw, rh] = colRatio();
  const k = Math.min(wrap.width / rw, wrap.height / rh);
  const cw = Math.floor(rw * k), ch = Math.floor(rh * k);
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  colCv.style.width = `${cw}px`; colCv.style.height = `${ch}px`;
  if (colCv.width !== Math.round(cw * dpr) || colCv.height !== Math.round(ch * dpr)) { colCv.width = Math.round(cw * dpr); colCv.height = Math.round(ch * dpr); }
  drawCollage();
}
function drawCollage() {
  const W = colCv.width, H = colCv.height, x = colCv.getContext('2d');
  const k = W / (parseFloat(colCv.style.width) || W);   // 1 個畫面像素＝幾個畫布像素
  x.fillStyle = col.color; x.fillRect(0, 0, W, H);
  colRects(W, H).forEach((r, i) => {
    const slot = col.slots[i];
    if (slot) {
      const c = colCrop(slot, r, slot.prev.width, slot.prev.height);
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(slot.prev, c.sx, c.sy, c.vw, c.vh, r.x, r.y, r.w, r.h);
    } else {
      // 空的格子：淺灰底（中間的「＋」是蓋在上面的按鈕，見 placePlus）
      x.fillStyle = '#E8E8ED'; x.fillRect(r.x, r.y, r.w, r.h);
    }
    if (i === col.sel && !col.busy) {   // 選中的格子：藍色框
      x.strokeStyle = '#0066CC'; x.lineWidth = 3 * k;
      x.strokeRect(r.x + 1.5 * k, r.y + 1.5 * k, r.w - 3 * k, r.h - 3 * k);
    }
  });
  placePlus();
}
// 空格子：＋畫在正中間，上面鋪滿小的透明按鈕（有照片的格子、超過張數的藏起來）
function placePlus() {
  const box = $('#colPlus'), k = (parseFloat(colCv.style.width) || colCv.width) / colCv.width;
  const ox = colCv.offsetLeft, oy = colCv.offsetTop;
  const rects = colRects(colCv.width, colCv.height);
  [...box.children].forEach((cell, i) => {
    const r = rects[i], show = !!r && !col.slots[i] && !col.busy;
    cell.hidden = !show;
    if (!show) return;
    // 蓋滿整個空格子，裡面鋪滿小的透明按鈕（app.js 的 fillTiles）：點格子裡任何地方都算，iPhone 也不會出現大圓
    Object.assign(cell.style, { width: `${r.w * k}px`, height: `${r.h * k}px`, left: `${ox + r.x * k}px`, top: `${oy + r.y * k}px` });
    fillTiles(cell.querySelector('.tiles'), r.w * k, r.h * k, `在第 ${i + 1} 格加照片`, b => colPick(i, b));
  });
}
// 版型的小圖
function layoutIcon(rects, on) {
  const dpr = Math.min(3, window.devicePixelRatio || 1), S = Math.round(30 * dpr);
  const c = makeCanvas(S, S), x = c.getContext('2d'), g = 1.5 * dpr;
  x.fillStyle = on ? '#FFFFFF' : '#6E6E73';
  for (const [rx, ry, rw, rh] of rects) x.fillRect(rx * (S - g) + g, ry * (S - g) + g, rw * (S - g) - g, rh * (S - g) - g);
  return c;
}
function renderCollage() {
  // 幾張
  document.querySelectorAll('#colCount .chip').forEach(b => b.classList.toggle('on', +b.dataset.n === col.n));
  // 版型
  const lb = $('#colLayouts');
  lb.textContent = '';
  COLLAGE_LAYOUTS[col.n].forEach((rects, i) => {
    const on = i === (col.layout[col.n] || 0);
    const b = document.createElement('button');
    b.className = 'lay' + (on ? ' on' : ''); b.setAttribute('aria-label', `版型 ${i + 1}`);
    b.disabled = col.busy;
    b.appendChild(layoutIcon(rects, on));
    b.addEventListener('click', () => { col.layout[col.n] = i; colChanged(true); });
    lb.appendChild(b);
  });
  // 比例
  document.querySelectorAll('#colRatio .chip').forEach(b => b.classList.toggle('on', +b.dataset.r === col.ratio));
  // 邊框
  const bw = $('#colBorder');
  bw.value = col.border; setRangeFill(bw);
  $('#colBorderOut').textContent = String(col.border).padStart(2, '0');
  document.querySelectorAll('#colColors .sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === col.color));
  const custom = $('#colColors .sw.custom'), isCustom = !COLLAGE_COLORS.includes(col.color);
  custom.classList.toggle('on', isCustom);
  custom.style.background = isCustom ? col.color : '';
  custom.style.color = isCustom ? (luminance(col.color) > 0.5 ? '#1D1D1F' : '#fff') : '';
  // 選中一格（有照片）：換照片／還原／移除
  const selSlot = col.sel >= 0 && col.sel < col.n ? col.slots[col.sel] : null;
  $('#colActs').hidden = !selSlot || col.busy;
  $('#colResetSlot').disabled = !selSlot || col.busy || (selSlot.z <= 1.001 && Math.abs(selSlot.cx - 0.5) < 0.005 && Math.abs(selSlot.cy - 0.5) < 0.005);
  // 最下面的按鈕
  const full = colFilled() === col.n;
  $('#colReset').disabled = col.busy || colIsDefault();
  $('#colClear').disabled = col.busy || !col.slots.some(Boolean);
  $('#colMake').hidden = !!col.result;
  $('#colDone').hidden = !col.result;
  $('#colMake').disabled = col.busy || !full;
  $('#colMake').textContent = col.busy ? '處理中…' : full ? '完成拼貼' : `還差 ${col.n - colFilled()} 張`;
  document.body.classList.toggle('col-busy', col.busy);
  sizeCollage();
}
// 有改動：做好的檔案作廢、重畫；keep＝順便記住設定
function colChanged(keep) {
  col.result = null;
  if (keep) saveCollage();
  const rects = colRects(1000, 1000 * colRatio()[2] / colRatio()[1]);
  col.slots.forEach((s, i) => { if (s && rects[i]) colClamp(s, rects[i]); });
  renderCollage();
}

/* ---------- 放照片 ---------- */
async function colAddFiles(fileList, at) {
  const files = Array.from(fileList || []).filter(isImage);
  if (!files.length) return;
  // 第一張放進點的那一格，其他的依序放進空的格子
  const targets = [];
  if (at >= 0 && at < col.n) targets.push(at);
  for (let i = 0; i < col.n; i++) if (!col.slots[i] && !targets.includes(i)) targets.push(i);
  let skipped = 0;
  for (const file of files) {
    const i = targets.shift();
    if (i == null) { skipped++; continue; }
    try {
      const d = await decodeImage(file);
      const w = d.img.naturalWidth, h = d.img.naturalHeight;
      const k = Math.min(1, COLLAGE_PREV_MAX / Math.max(w, h));
      const prev = makeCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
      ctx2d(prev).drawImage(d.img, 0, 0, prev.width, prev.height);
      releaseImage(d);
      if (col.slots[i]) freeCanvas(col.slots[i].prev);
      col.slots[i] = { file, w, h, prev, z: 1, cx: 0.5, cy: 0.5 };
    } catch (e) { toast('這張照片打不開'); }
  }
  if (skipped) toast(`格子放滿了，有 ${skipped} 張沒放進去`);
  col.sel = -1;
  colChanged();
}
// 選照片。iPhone 的選單（照片圖庫／拍照／選擇檔案）會從「選檔案的元件」的位置長出來；
// 那個元件原本藏在畫面外，iPhone 就在手指點的地方畫一個很大的圓（2026/12/02 使用者回報）。
// 所以先把它（透明的）移到「＋」或按鈕的位置、大小跟按鈕差不多，選單就像從那裡長出來；選完再藏回去。
function colPick(i, anchor) {
  if (col.busy) return;
  col.pickFor = i;
  const f = $('#colFile');
  let box = anchor ? anchor.getBoundingClientRect() : null;
  if (!box) {
    const r = colRects(colCv.width, colCv.height)[i], b = colCv.getBoundingClientRect(), k = b.width / colCv.width;
    if (r) { const cx = b.left + (r.x + r.w / 2) * k, cy = b.top + (r.y + r.h / 2) * k; box = { left: cx - 22, top: cy - 22, width: 44, height: 44 }; }
  }
  if (box) Object.assign(f.style, { left: `${Math.round(box.left + window.scrollX)}px`, top: `${Math.round(box.top + window.scrollY)}px`, width: `${Math.round(box.width)}px`, height: `${Math.round(box.height)}px` });
  f.click();
}
function colPickDone() { const f = $('#colFile'); f.style.left = f.style.top = f.style.width = f.style.height = ''; }
function colRemove(i) {
  const s = col.slots[i];
  if (!s) return;
  freeCanvas(s.prev);
  col.slots[i] = null;
  col.sel = -1;
  colChanged();
}
function colIsDefault() {
  if (col.n !== 4 || col.ratio !== 0 || col.border !== 2 || col.color !== '#ffffff') return false;
  if ((col.layout[col.n] || 0) !== 0) return false;
  return !col.slots.some(s => s && (s.z > 1.001 || Math.abs(s.cx - 0.5) >= 0.005 || Math.abs(s.cy - 0.5) >= 0.005));
}
function colResetSlot(i) {
  const s = col.slots[i];
  if (!s || col.busy) return;
  s.z = 1; s.cx = 0.5; s.cy = 0.5;
  colChanged();
  toast('已還原這格位置');
}
function colResetAll() {
  if (col.busy || colIsDefault()) return;
  col.n = 4;
  col.layout = { 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  col.ratio = 0;
  col.border = 2;
  col.color = '#ffffff';
  col.slots.forEach(s => { if (s) { s.z = 1; s.cx = 0.5; s.cy = 0.5; } });
  if (col.sel >= col.n) col.sel = -1;
  colChanged(true);
  toastDone('已還原預設設定');
}
async function colClearAll() {
  if (col.busy || !col.slots.some(Boolean)) return;
  if (!await ask({ t: '清除全部照片？', d: '拼貼裡的照片都會拿掉，版型和邊框設定會留著。', ok: '清除', danger: true })) return;
  col.slots.forEach(s => { if (s) freeCanvas(s.prev); });
  col.slots = col.slots.map(() => null);
  col.sel = -1;
  colChanged();
}

/* ---------- 在格子裡拖曳、兩指放大縮小 ---------- */
const colPtrs = new Map();
let colG = null;   // 目前的手勢
function colPoint(e) { const r = colCv.getBoundingClientRect(); return { x: (e.clientX - r.left) * colCv.width / r.width, y: (e.clientY - r.top) * colCv.height / r.height }; }
function colCellAt(p) {
  const rects = colRects(colCv.width, colCv.height);
  for (let i = 0; i < rects.length; i++) { const r = rects[i]; if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return i; }
  // 點在邊框上：算最近的那一格
  let best = -1, bd = Infinity;
  rects.forEach((r, i) => { const dx = Math.max(r.x - p.x, 0, p.x - r.x - r.w), dy = Math.max(r.y - p.y, 0, p.y - r.y - r.h), d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } });
  return best;
}
colCv.addEventListener('pointerdown', e => {
  if (col.busy) return;
  e.preventDefault();
  try { colCv.setPointerCapture(e.pointerId); } catch (err) {}
  const p = colPoint(e);
  colPtrs.set(e.pointerId, p);
  if (colPtrs.size === 1) {
    const i = colCellAt(p), s = col.slots[i];
    colG = { i, start: p, moved: false, cx0: s ? s.cx : 0, cy0: s ? s.cy : 0, pinch: false };
  } else if (colPtrs.size === 2 && colG && col.slots[colG.i]) {
    const [a, b] = [...colPtrs.values()];
    Object.assign(colG, { pinch: true, moved: true, d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), z0: col.slots[colG.i].z });
  }
});
colCv.addEventListener('pointermove', e => {
  if (!colPtrs.has(e.pointerId) || !colG) return;
  e.preventDefault();
  const p = colPoint(e);
  colPtrs.set(e.pointerId, p);
  const s = col.slots[colG.i];
  if (!s) return;
  const r = colRects(colCv.width, colCv.height)[colG.i];
  if (colG.pinch) {
    if (colPtrs.size < 2) return;
    const [a, b] = [...colPtrs.values()];
    s.z = clamp(colG.z0 * Math.hypot(a.x - b.x, a.y - b.y) / colG.d0, 1, COLLAGE_ZOOM_MAX);
  } else {
    if (!colG.moved && Math.hypot(p.x - colG.start.x, p.y - colG.start.y) < 5 * (colCv.width / (parseFloat(colCv.style.width) || colCv.width))) return;
    colG.moved = true;
    const c = colCrop(s, r, s.w, s.h);   // c.s＝照片 1 像素畫成幾個畫布像素
    s.cx = colG.cx0 - (p.x - colG.start.x) / (s.w * c.s);
    s.cy = colG.cy0 - (p.y - colG.start.y) / (s.h * c.s);
  }
  colClamp(s, r);
  col.result = null;
  drawCollage();
});
function colEnd(e) {
  if (!colPtrs.has(e.pointerId)) return;
  colPtrs.delete(e.pointerId);
  if (colPtrs.size) { if (colG && colG.pinch) { colG.pinch = false; const s = col.slots[colG.i]; const p = [...colPtrs.values()][0]; if (s) Object.assign(colG, { start: p, cx0: s.cx, cy0: s.cy }); } return; }
  const g = colG; colG = null;
  if (!g) return;
  if (g.moved) { renderCollage(); return; }
  // 點一下：有照片＝選取／取消選取（選中後下面有「換照片」「移除」）；空的格子要點中間的「＋」按鈕
  if (!col.slots[g.i]) col.sel = -1;
  else col.sel = col.sel === g.i ? -1 : g.i;
  renderCollage();
}
colCv.addEventListener('pointerup', colEnd);
colCv.addEventListener('pointercancel', colEnd);
colCv.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
// 電腦：滑鼠滾輪放大縮小
colCv.addEventListener('wheel', e => {
  const i = colCellAt(colPoint(e)), s = col.slots[i];
  if (!s || col.busy) return;
  e.preventDefault();
  s.z = clamp(s.z * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 1, COLLAGE_ZOOM_MAX);
  colClamp(s, colRects(colCv.width, colCv.height)[i]);
  col.result = null;
  renderCollage();
}, { passive: false });

/* ---------- 做出拼貼的檔案 ----------
   每張照片用原本的檔案重新讀（不是用畫面上的縮小版），一張一張畫上去再放掉，省記憶體。 */
async function colMake() {
  if (col.busy || colFilled() !== col.n) return;
  col.busy = true; col.sel = -1;
  renderCollage();
  toastLoading('正在拼貼');
  await tick();
  let c = null;
  try {
    const [, rw, rh] = colRatio();
    const k = COLLAGE_OUT / Math.max(rw, rh);
    const W = Math.round(rw * k / 8) * 8, H = Math.round(rh * k / 8) * 8;
    // 色彩：有 Display P3 的照片就用 P3 處理，並把那張的色彩描述檔放進輸出（顏色才不會變淡或跑掉）
    let icc = [], colorSpace = 'srgb';
    if (P3_OK) for (const s of col.slots.slice(0, col.n)) { const m = await readMeta(s.file); if (m.p3 && m.icc.length) { icc = m.icc; colorSpace = 'display-p3'; break; } }
    c = makeCanvas(W, H);
    const x = c.getContext('2d', { colorSpace, willReadFrequently: true });
    x.fillStyle = col.color; x.fillRect(0, 0, W, H);
    const rects = colRects(W, H);
    for (let i = 0; i < col.n; i++) {
      const s = col.slots[i], r = rects[i];
      const d = await decodeImage(s.file);
      try {
        const cr = colCrop(s, r, d.img.naturalWidth, d.img.naturalHeight);
        x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
        x.drawImage(d.img, cr.sx, cr.sy, cr.vw, cr.vh, r.x, r.y, r.w, r.h);
      } finally { releaseImage(d); }
      toastLoading(`正在拼貼 ${i + 1}／${col.n}`);
      await tick();
    }
    const enc = createJpegEncoder(W, H, JPEG_QUALITY, icc);
    const strip = Math.max(8, Math.floor(2000000 / W / 8) * 8);
    for (let y = 0; y < H; y += strip) {
      const h = Math.min(strip, H - y);
      enc.addRows(x.getImageData(0, y, W, h, { colorSpace }).data, h);
      await tick();
    }
    const t = new Date(), p = n => String(n).padStart(2, '0');
    col.result = new File([enc.finish()], `collage_${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    toastDone('拼好了');
  } catch (e) {
    console.warn(e);
    col.result = null;
    toast('沒有拼成功（可能照片太大），請再試一次', 4000);
  } finally {
    freeCanvas(c);
    col.busy = false;
    renderCollage();
  }
}
// 把做好的拼貼送去編輯頁，加文字、簽名、圖片
async function colToEditor() {
  if (!col.result) return;
  if (state.items.length >= MAX_FILES) { toast(`編輯頁已經有 ${MAX_FILES} 個了，先移除一些`); return; }
  const f = col.result;
  showPage('main');
  await addFiles([f]);
  const it = state.items.find(x => x.file === f);
  state.fromCollage = it ? it.id : null;
  render();
}
// 從編輯頁回到拼貼頁：把剛剛送過去的那張從編輯頁拿掉（加了東西會先問），拼貼的照片和設定都還在
async function colBackFromEditor() {
  if (state.busy) return;
  const it = state.items.find(x => x.id === state.fromCollage);
  if (it && hasContent(it) && !await ask({ t: '回到拼貼？', d: '這張拼貼上加的文字、簽名和圖片不會留下來。', ok: '回到拼貼', danger: true })) return;
  pauseVideo();
  if (it) removeItem(it.id);
  state.fromCollage = null;
  if (!state.items.length) state.editing = false;   // 編輯頁沒有別的東西：之後從拼貼按返回是回首頁
  showPage('collage');
  renderCollage();
  requestAnimationFrame(sizeCollage);
}

/* ---------- 開關頁面、按鈕 ---------- */
function openCollage() { if (state.busy) return; pauseVideo(); showPage('collage'); renderCollage(); requestAnimationFrame(sizeCollage); }
(function initCollage() {
  $('#colBtn').addEventListener('click', openCollage);
  for (let i = 0; i < COLLAGE_MAX; i++) {
    const cell = document.createElement('div');
    cell.className = 'colplus'; cell.hidden = true;
    cell.innerHTML = `${IC.plus}<div class="tiles"></div>`;
    $('#colPlus').appendChild(cell);
  }
  $('#colBack').innerHTML = IC_SIG.back;
  $('#colBack').addEventListener('click', () => { if (!col.busy) showPage('main'); });
  $('#colReset').addEventListener('click', colResetAll);
  $('#colClear').addEventListener('click', colClearAll);
  $('#colResetSlot').addEventListener('click', () => { if (col.sel >= 0) colResetSlot(col.sel); });
  const cnt = $('#colCount');
  for (let n = 2; n <= COLLAGE_MAX; n++) {
    const b = document.createElement('button');
    b.className = 'chip'; b.dataset.n = n; b.textContent = `${n} 張`;
    b.addEventListener('click', () => { if (col.busy || col.n === n) return; col.n = n; if (col.sel >= n) col.sel = -1; colChanged(true); });
    cnt.appendChild(b);
  }
  const rt = $('#colRatio');
  COLLAGE_RATIOS.forEach(([name], i) => {
    const b = document.createElement('button');
    b.className = 'chip'; b.dataset.r = i; b.textContent = name;
    b.addEventListener('click', () => { if (col.busy || col.ratio === i) return; col.ratio = i; colChanged(true); });
    rt.appendChild(b);
  });
  $('#colBorder').addEventListener('input', e => { col.border = +e.target.value; colChanged(true); });
  const sw = $('#colColors');
  for (const c of COLLAGE_COLORS) {
    const b = document.createElement('button');
    b.className = 'sw'; b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', `邊框顏色 ${c}`);
    b.addEventListener('click', () => { col.color = c; colChanged(true); });
    sw.appendChild(b);
  }
  const lab = document.createElement('label');
  lab.className = 'sw custom'; lab.setAttribute('aria-label', '自己選邊框顏色');
  lab.innerHTML = `${IC.drop}<input type="color">`;
  const ci = lab.querySelector('input');
  ci.value = COLLAGE_COLORS.includes(col.color) ? '#ff9500' : col.color;
  ci.addEventListener('input', () => { col.color = ci.value.toLowerCase(); colChanged(true); });
  sw.appendChild(lab);
  $('#colFile').addEventListener('change', async e => { colPickDone(); const at = col.pickFor; col.pickFor = -1; await colAddFiles(e.target.files, at); e.target.value = ''; });
  $('#colFile').addEventListener('cancel', colPickDone);
  $('#colSwap').addEventListener('click', e => { if (col.sel >= 0) colPick(col.sel, e.currentTarget); });
  // 編輯頁左上的「返回拼貼」（這張是從拼貼送過去的才會出現）
  $('#backCol').innerHTML = IC_SIG.back;
  $('#backCol').addEventListener('click', colBackFromEditor);
  $('#colRemove').addEventListener('click', () => { if (col.sel >= 0) colRemove(col.sel); });
  $('#colMake').addEventListener('click', colMake);
  $('#colSave').addEventListener('click', () => { if (col.result) shareFiles([col.result]); });
  $('#colEdit').addEventListener('click', colToEditor);
  $('#colSave').innerHTML = `${IC.save}<span>存到相簿</span>`;
  window.addEventListener('resize', () => { if (state.page === 'collage') sizeCollage(); });
  if (window.ResizeObserver) new ResizeObserver(() => { if (state.page === 'collage') sizeCollage(); }).observe($('#colWrap'));
})();

// 給自動測試用
window.__col = { col, colBackFromEditor, colPick, COLLAGE_LAYOUTS, colRects, colCrop, colAddFiles, colMake, colRemove, renderCollage, openCollage, colToEditor };
