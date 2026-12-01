'use strict';
// 浮水印 App：照片全部在瀏覽器裡處理（畫布 canvas），不會上傳到任何地方。

const MAX_FILES = 5;
const MAX_PIXELS = 16000000;   // iPhone Safari 一張畫布最多約 1677 萬像素（只有 PNG 會受這個限制；JPEG 用分段處理，保持原尺寸）
let STRIP = 4000000;           // 分段處理時，每一段最多幾個像素（測試時可以改小）
const JPEG_QUALITY = 95;       // 高品質、不縮小色彩（4:4:4），肉眼看不出跟原圖的差別
const PREVIEW_MAX = 1400;      // 預覽圖最長邊
const SETTINGS_KEY = 'watermark_settings_v1';
const DEFAULTS = { text: '', size: 5, color: '#ffffff', opacity: 80, pos: 'br', shadow: true };
const COLORS = ['#ffffff', '#000000', '#14469f', '#e53935', '#ffd60a'];
const POSITIONS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
const POS_NAMES = { tl: '左上', tc: '上方中間', tr: '右上', ml: '左邊中間', mc: '正中間', mr: '右邊中間', bl: '左下', bc: '下方中間', br: '右下' };

const $ = s => document.querySelector(s);
const IC = {
  x: '<svg class="ic" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  plus: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg class="ic" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  save: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>',
  drop: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 4l-5 6.5a6 6 0 1 0 10 0z"/></svg>',
};

let S = loadSettings();
const state = {
  items: [],      // { id, file, name, w, h, prev(canvas), thumb(canvas), error }
  cur: 0,         // 正在預覽第幾張
  busy: false,    // 正在加浮水印
  results: null,  // 做好的檔案（File[]），設定一改就清掉
  pendingReload: false,
};
let nextId = 1;

function loadSettings() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); }
  catch (e) { return Object.assign({}, DEFAULTS); }
}
function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); } catch (e) {} }

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ---------- 畫浮水印（照片、預覽、之後的影片都用同一個公式） ----------
   字的大小 = 短邊 × 大小%，所以不管照片解析度多少，看起來的比例都一樣。 */
function wmFont(px) { return `600 ${px}px -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`; }

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

// 算出字的大小和位置（字太長就自動縮小，不會超出畫面）
function wmLayout(ctx, W, H, s) {
  const text = (s.text || '').trim();
  if (!text) return null;
  const base = Math.min(W, H);
  const margin = base * 0.04;
  let px = base * s.size / 100;
  ctx.font = wmFont(px);
  let tw = ctx.measureText(text).width;
  const maxW = W - margin * 2;
  if (tw > maxW) { px *= maxW / tw; ctx.font = wmFont(px); tw = ctx.measureText(text).width; }
  const row = s.pos[0], col = s.pos[1];
  const align = col === 'l' ? 'left' : col === 'c' ? 'center' : 'right';
  const x = col === 'l' ? margin : col === 'c' ? W / 2 : W - margin;
  const y = row === 't' ? margin + px * 0.6 : row === 'm' ? H / 2 : H - margin - px * 0.6;
  const left = align === 'left' ? x : align === 'center' ? x - tw / 2 : x - tw;
  return { text, px, tw, x, y, align, left };
}

function drawWatermark(ctx, W, H, s) {
  ctx.save();
  const L = wmLayout(ctx, W, H, s);
  if (!L) { ctx.restore(); return; }
  ctx.textAlign = L.align;
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = Math.max(0, Math.min(1, s.opacity / 100));
  if (s.shadow) {
    ctx.shadowColor = luminance(s.color) > 0.5 ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.6)';
    ctx.shadowBlur = L.px * 0.18;
    ctx.shadowOffsetY = L.px * 0.04;
  }
  ctx.fillStyle = s.color;
  ctx.fillText(L.text, L.x, L.y);
  ctx.restore();
}

// 原尺寸照片是一段一段處理的，所以先把「字」單獨畫在一小塊透明圖層上，每一段再把圖層疊上去（跟直接畫在照片上結果一樣）
function watermarkLayer(W, H, s, colorSpace) {
  const probe = makeCanvas(1, 1, colorSpace).getContext('2d');
  const L = wmLayout(probe, W, H, s);
  if (!L) return null;
  const pad = Math.ceil(L.px * 0.7) + 8;   // 留給陰影的空間
  const left = Math.max(0, Math.floor(L.left - pad)), right = Math.min(W, Math.ceil(L.left + L.tw + pad));
  const top = Math.max(0, Math.floor(L.y - L.px * 0.8 - pad)), bottom = Math.min(H, Math.ceil(L.y + L.px * 0.8 + pad));
  if (right <= left || bottom <= top) return null;
  const c = makeCanvas(right - left, bottom - top, colorSpace);
  const ctx = c.getContext('2d', { colorSpace });
  ctx.translate(-left, -top);
  drawWatermark(ctx, W, H, s);
  return { canvas: c, left, top };
}

/* ---------- 色彩：iPhone 照片是 Display P3（比一般網頁更鮮豔的色彩範圍），要用同樣的色彩空間處理，舞台燈光的顏色才不會變淡 ---------- */
const P3_OK = (() => {
  try {
    const ctx = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' });
    return !!ctx && ctx.getContextAttributes && ctx.getContextAttributes().colorSpace === 'display-p3';
  } catch (e) { return false; }
})();
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function ctx2d(c, colorSpace = P3_OK ? 'display-p3' : 'srgb', extra = {}) { return c.getContext('2d', Object.assign({ colorSpace }, extra)); }

/* ---------- 讀照片 ---------- */
function decodeImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('這張照片的格式打不開')); };
    img.src = url;
  });
}
function releaseImage(d) { URL.revokeObjectURL(d.url); d.img.src = ''; }
function freeCanvas(c) { c.width = 0; c.height = 0; }

async function addFiles(fileList) {
  let files = Array.from(fileList || []).filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name));
  const room = MAX_FILES - state.items.length;
  if (!files.length) return;
  if (files.length > room) {
    toast(room > 0 ? `最多 ${MAX_FILES} 張，只加了前 ${room} 張` : `最多 ${MAX_FILES} 張`);
    files = files.slice(0, Math.max(0, room));
  }
  const firstNew = state.items.length;
  for (const file of files) {
    const item = { id: nextId++, file, name: file.name || 'photo.jpg', w: 0, h: 0, prev: null, thumb: null, error: null };
    try {
      const d = await decodeImage(file);
      item.w = d.img.naturalWidth; item.h = d.img.naturalHeight;
      const k = Math.min(1, PREVIEW_MAX / Math.max(item.w, item.h));
      const pc = document.createElement('canvas');
      pc.width = Math.max(1, Math.round(item.w * k)); pc.height = Math.max(1, Math.round(item.h * k));
      ctx2d(pc).drawImage(d.img, 0, 0, pc.width, pc.height);
      releaseImage(d);
      item.prev = pc;
    } catch (e) { item.error = e.message; }
    item.thumb = makeThumb(item);
    state.items.push(item);
  }
  state.cur = Math.min(firstNew, state.items.length - 1);
  invalidate();
  render();
}

function makeThumb(item) {
  const c = document.createElement('canvas');
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  c.width = c.height = Math.round(62 * dpr);
  const ctx = ctx2d(c);
  ctx.fillStyle = '#e3e8f0'; ctx.fillRect(0, 0, c.width, c.height);
  if (item.prev) {
    const p = item.prev, s = Math.min(p.width, p.height);
    ctx.drawImage(p, (p.width - s) / 2, (p.height - s) / 2, s, s, 0, 0, c.width, c.height);
  }
  return c;
}

function removeItem(id) {
  const i = state.items.findIndex(it => it.id === id);
  if (i < 0) return;
  const [it] = state.items.splice(i, 1);
  if (it.prev) freeCanvas(it.prev);
  if (it.thumb) freeCanvas(it.thumb);
  if (state.cur >= state.items.length) state.cur = Math.max(0, state.items.length - 1);
  else if (state.cur > i) state.cur--;
  invalidate();
  render();
}

function clearAll() {
  for (const it of state.items) { if (it.prev) freeCanvas(it.prev); if (it.thumb) freeCanvas(it.thumb); }
  state.items = []; state.cur = 0;
  invalidate();
  render();
  if (state.pendingReload) location.reload();
}

/* ---------- 做出最後的檔案 ----------
   JPEG（還有 HEIC 等）：保持原尺寸。照片一段一段畫到小畫布上、疊上浮水印，再交給 vendor/jpeg-encoder.js 一段一段壓成 JPEG，
   所以再大的照片都不用縮小。品質 95、色彩不縮減（4:4:4），原本的 Display P3 色彩描述檔和拍攝日期也會放回去。
   PNG（例如截圖）：照舊輸出 PNG。 */
const tick = () => new Promise(r => setTimeout(r, 0));

async function renderFull(item, onProgress) {
  const png = item.file.type === 'image/png';
  return png ? renderPng(item) : renderJpeg(item, onProgress);
}

async function renderJpeg(item, onProgress) {
  const meta = await readMeta(item.file);
  const colorSpace = meta.p3 && P3_OK ? 'display-p3' : 'srgb';
  const d = await decodeImage(item.file);
  try {
    const W = d.img.naturalWidth, H = d.img.naturalHeight;
    const layer = watermarkLayer(W, H, S, colorSpace);
    const stripH = Math.max(8, Math.min(H, Math.floor(STRIP / W / 8) * 8));
    const c = makeCanvas(W, stripH);
    const ctx = ctx2d(c, colorSpace, { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    const enc = createJpegEncoder(W, H, JPEG_QUALITY, [meta.exif, ...(colorSpace === 'display-p3' ? meta.icc : [])]);
    for (let y = 0; y < H; y += stripH) {
      const h = Math.min(stripH, H - y);
      ctx.clearRect(0, 0, W, stripH);
      ctx.drawImage(d.img, 0, y, W, h, 0, 0, W, h);
      if (layer && layer.top < y + h && layer.top + layer.canvas.height > y) ctx.drawImage(layer.canvas, layer.left, layer.top - y);
      enc.addRows(ctx.getImageData(0, 0, W, h, { colorSpace }).data, h);
      if (onProgress) onProgress((y + h) / H);
      await tick();
    }
    freeCanvas(c);
    if (layer) freeCanvas(layer.canvas);
    const baseName = item.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([enc.finish()], `${baseName}_wm.jpg`, { type: 'image/jpeg', lastModified: item.file.lastModified || Date.now() });
  } finally {
    releaseImage(d);
  }
}

async function renderPng(item) {
  const d = await decodeImage(item.file);
  const w = d.img.naturalWidth, h = d.img.naturalHeight;
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  const c = makeCanvas(Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k)));
  const ctx = c.getContext('2d');
  ctx.drawImage(d.img, 0, 0, c.width, c.height);
  releaseImage(d);
  drawWatermark(ctx, c.width, c.height, S);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  freeCanvas(c);
  if (!blob) throw new Error('照片太大，手機記憶體不夠');
  const baseName = item.name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([blob], `${baseName}_wm.png`, { type: 'image/png', lastModified: item.file.lastModified || Date.now() });
}

async function processAll() {
  if (state.busy) return;
  const items = state.items.filter(it => !it.error);
  if (!items.length) return;
  state.busy = true;
  render();
  const out = [];
  let failed = 0;
  for (let i = 0; i < items.length; i++) {
    setProgress(i, items.length, 0);
    await tick();
    try { out.push(await renderFull(items[i], f => setProgress(i, items.length, f))); }
    catch (e) { failed++; console.warn(e); }
  }
  setProgress(items.length, items.length, 0);
  state.busy = false;
  state.results = out.length ? out : null;
  render();
  if (failed) toast(`有 ${failed} 張沒做成功（可能照片太大）`);
}

function setProgress(done, total, frac) {
  $('#prog').hidden = false;
  $('#progFill').style.width = `${Math.round((done + frac) / total * 100)}%`;
  $('#go').textContent = `處理中 ${Math.min(done + 1, total)}／${total}`;
}

async function saveResults() {
  const files = state.results;
  if (!files || !files.length) return;
  // 只放檔案、不要加文字，iPhone 的分享選單才會出現「儲存影像」
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files });
      toast('完成');
    } catch (e) {
      if (e.name !== 'AbortError') toast('沒有存成功，請再按一次');
    }
    return;
  }
  // 電腦（沒有分享功能）：直接下載
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  toast(`已下載 ${files.length} 個檔案`);
}

/* ---------- EXIF：保留拍攝日期，拿掉 GPS 地點與內嵌小縮圖，方向設回正向 ---------- */
// 讀原本 JPEG 開頭的資料：EXIF（拍攝日期等）和 ICC 色彩描述檔（iPhone 是 Display P3）
async function readMeta(file) {
  const meta = { exif: null, icc: [], p3: false };
  try {
    const buf = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
    if (buf[0] !== 0xFF || buf[1] !== 0xD8) {
      // 不是 JPEG（例如 HEIC）：iPhone 拍的一律是 P3，但沒有描述檔可以放回去，所以用一般色彩處理
      return meta;
    }
    let p = 2;
    while (p + 4 <= buf.length) {
      if (buf[p] !== 0xFF) break;
      const m = buf[p + 1];
      if (m === 0xFF) { p++; continue; }
      if (m === 0x01 || (m >= 0xD0 && m <= 0xD8)) { p += 2; continue; }
      if (m === 0xDA || m === 0xD9) break;
      const len = (buf[p + 2] << 8) | buf[p + 3];
      if (p + 2 + len > buf.length) break;
      const tag = String.fromCharCode(...buf.subarray(p + 4, p + 4 + Math.min(12, len - 2)));
      if (m === 0xE1 && !meta.exif && tag.startsWith('Exif\0\0') && len > 16) meta.exif = cleanExif(buf.slice(p, p + 2 + len));
      if (m === 0xE2 && tag === 'ICC_PROFILE\0') meta.icc.push(buf.slice(p, p + 2 + len));
      p += 2 + len;
    }
    if (meta.icc.length) meta.p3 = isP3Profile(meta.icc);
  } catch (e) {}
  return meta;
}

function isP3Profile(segs) {
  const bytes = [];
  for (const s of segs) for (let i = 18; i < s.length; i++) bytes.push(s[i]);   // 跳過標記和 "ICC_PROFILE\0" + 序號
  const ascii = String.fromCharCode(...bytes.map(b => (b >= 32 && b < 127 ? b : 32)));
  let utf16 = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) utf16 += bytes[i] === 0 && bytes[i + 1] >= 32 && bytes[i + 1] < 127 ? String.fromCharCode(bytes[i + 1]) : ' ';
  let utf16b = '';
  for (let i = 1; i + 1 < bytes.length; i += 2) utf16b += bytes[i] === 0 && bytes[i + 1] >= 32 && bytes[i + 1] < 127 ? String.fromCharCode(bytes[i + 1]) : ' ';
  return /Display P3/i.test(ascii + ' ' + utf16 + ' ' + utf16b);
}

async function readExif(file) { return (await readMeta(file)).exif; }

function cleanExif(seg) {
  const t = 10;   // TIFF 開頭的位置（FFE1 + 長度 + "Exif\0\0"）
  const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  const tiffLen = seg.length - t;
  const order = dv.getUint16(t);
  if (order !== 0x4949 && order !== 0x4D4D) return null;
  const le = order === 0x4949;
  const ok = (o, n) => o >= 8 && o + n <= tiffLen;
  const g16 = o => dv.getUint16(t + o, le), g32 = o => dv.getUint32(t + o, le);
  const s16 = (o, v) => dv.setUint16(t + o, v, le), s32 = (o, v) => dv.setUint32(t + o, v, le);
  const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
  const wipeIfd = o => {   // 把整個 IFD（含它指到的資料）清成 0
    const n = g16(o);
    if (!ok(o + 2, n * 12 + 4)) return;
    for (let j = 0; j < n; j++) {
      const e = o + 2 + j * 12, sz = (SIZES[g16(e + 2)] || 1) * g32(e + 4);
      if (sz > 4) { const vo = g32(e + 8); if (ok(vo, sz)) seg.fill(0, t + vo, t + vo + sz); }
    }
    seg.fill(0, t + o, t + o + 2 + n * 12 + 4);
  };
  const ifd0 = g32(4);
  if (!ok(ifd0, 2)) return null;
  const n = g16(ifd0);
  if (!ok(ifd0 + 2, n * 12 + 4)) return null;
  for (let i = 0; i < n; i++) {
    const e = ifd0 + 2 + i * 12, tag = g16(e);
    if (tag === 0x0112) s16(e + 8, 1);                       // 方向：畫面已經轉正了
    if (tag === 0x8825) { const g = g32(e + 8); if (ok(g, 2)) wipeIfd(g); }   // GPS 地點
  }
  const ifd1 = g32(ifd0 + 2 + n * 12);
  if (ifd1 && ok(ifd1, 2)) {                                  // 內嵌小縮圖（沒有浮水印的原圖）
    const m = g16(ifd1);
    if (ok(ifd1 + 2, m * 12)) {
      let off = 0, len = 0;
      for (let j = 0; j < m; j++) { const e = ifd1 + 2 + j * 12; if (g16(e) === 0x0201) off = g32(e + 8); if (g16(e) === 0x0202) len = g32(e + 8); }
      if (off && len && ok(off, len)) seg.fill(0, t + off, t + off + len);
      wipeIfd(ifd1);
    }
  }
  s32(ifd0 + 2 + n * 12, 0);
  return seg;
}

/* ---------- 畫面 ---------- */
function invalidate() { state.results = null; }

function render() {
  const has = state.items.length > 0;
  $('#empty').hidden = has;
  $('#work').hidden = !has;
  $('#bar').hidden = !has;
  $('#clear').hidden = !has || state.busy;
  const okCount = state.items.filter(it => !it.error).length;
  $('#sub').textContent = has ? `已選 ${state.items.length}／${MAX_FILES} 張，只在這支手機處理` : '只在這支手機處理，不會上傳';
  if (!has) return;
  renderThumbs();
  renderPreview();
  const go = $('#go'), note = $('#note');
  $('#prog').hidden = !state.busy;
  if (state.busy) { go.disabled = true; return; }
  if (state.results) {
    go.disabled = false;
    go.innerHTML = `${IC.save}<span>存到相簿（${state.results.length} 張）</span>`;
    note.textContent = `做好了。按下去後，在選單裡選「儲存${state.results.length > 1 ? ` ${state.results.length} 張` : ''}影像」`;
  } else {
    const noText = !S.text.trim();
    go.disabled = noText || !okCount;
    go.textContent = okCount > 1 ? `加上浮水印（${okCount} 張）` : '加上浮水印';
    note.textContent = noText ? '先在下面輸入浮水印文字' : '';
  }
}

function renderThumbs() {
  const box = $('#thumbs');
  box.textContent = '';
  state.items.forEach((it, i) => {
    const b = document.createElement('button');
    b.className = 'th' + (i === state.cur ? ' on' : '') + (it.error ? ' err' : '');
    b.setAttribute('aria-label', `第 ${i + 1} 張`);
    b.appendChild(it.thumb);
    b.addEventListener('click', () => { state.cur = i; render(); });
    if (state.results && !it.error) b.insertAdjacentHTML('beforeend', `<span class="badge">${IC.check}</span>`);
    if (!state.busy) {
      const x = document.createElement('span');
      x.className = 'x'; x.innerHTML = IC.x; x.setAttribute('role', 'button'); x.setAttribute('aria-label', '移除');
      x.addEventListener('click', e => { e.stopPropagation(); removeItem(it.id); });
      b.appendChild(x);
    }
    box.appendChild(b);
  });
  if (state.items.length < MAX_FILES && !state.busy) {
    const add = document.createElement('button');
    add.className = 'th add'; add.innerHTML = IC.plus; add.setAttribute('aria-label', '再加照片');
    add.addEventListener('click', pick);
    box.appendChild(add);
  }
}

function renderPreview() {
  const it = state.items[state.cur];
  const c = $('#preview');
  if (!it || !it.prev) {
    c.width = 300; c.height = 200;
    const ctx = ctx2d(c);
    ctx.fillStyle = '#e6eaf1'; ctx.fillRect(0, 0, 300, 200);
    ctx.fillStyle = '#6b7487'; ctx.font = wmFont(15); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(it && it.error ? it.error : '', 150, 100);
    return;
  }
  if (c.width !== it.prev.width || c.height !== it.prev.height) { c.width = it.prev.width; c.height = it.prev.height; }
  const ctx = ctx2d(c);
  ctx.drawImage(it.prev, 0, 0);
  drawWatermark(ctx, c.width, c.height, S);
}

let rafPending = false;
function onSettingChange() {
  saveSettings();
  syncOutputs();
  if (state.results) { invalidate(); render(); return; }
  if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; renderPreview(); render(); }); }
}

function syncOutputs() {
  $('#sizeOut').textContent = S.size;
  $('#opacityOut').textContent = `${S.opacity}%`;
  document.querySelectorAll('.sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === S.color));
  const custom = $('.sw.custom');
  const isCustom = !COLORS.includes(S.color);
  custom.classList.toggle('on', isCustom);
  custom.style.background = isCustom ? S.color : '';
  custom.style.color = isCustom ? (luminance(S.color) > 0.5 ? '#0e1630' : '#fff') : '';
  document.querySelectorAll('.grid9 button').forEach(b => b.classList.toggle('on', b.dataset.p === S.pos));
}

function buildControls() {
  $('#text').value = S.text;
  $('#size').value = S.size;
  $('#opacity').value = S.opacity;
  $('#shadow').checked = S.shadow;
  const sw = $('#swatches');
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'sw'; b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', `顏色 ${c}`);
    b.addEventListener('click', () => { S.color = c; onSettingChange(); });
    sw.appendChild(b);
  }
  const lab = document.createElement('label');
  lab.className = 'sw custom'; lab.setAttribute('aria-label', '自己選顏色');
  lab.innerHTML = `${IC.drop}<input type="color">`;
  const ci = lab.querySelector('input');
  ci.value = COLORS.includes(S.color) ? '#ff9500' : S.color;
  ci.addEventListener('input', () => { S.color = ci.value.toLowerCase(); onSettingChange(); });
  sw.appendChild(lab);
  const g = $('#grid9');
  for (const p of POSITIONS) {
    const b = document.createElement('button');
    b.dataset.p = p; b.innerHTML = '<i></i>'; b.setAttribute('aria-label', POS_NAMES[p]);
    b.addEventListener('click', () => { S.pos = p; onSettingChange(); });
    g.appendChild(b);
  }
  $('#text').addEventListener('input', e => { S.text = e.target.value; onSettingChange(); });
  $('#text').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('#size').addEventListener('input', e => { S.size = +e.target.value; onSettingChange(); });
  $('#opacity').addEventListener('input', e => { S.opacity = +e.target.value; onSettingChange(); });
  $('#shadow').addEventListener('change', e => { S.shadow = e.target.checked; onSettingChange(); });
  syncOutputs();
}

function pick() { if (!state.busy) $('#file').click(); }

$('#pick').addEventListener('click', pick);
$('#file').addEventListener('change', async e => {
  const files = e.target.files;
  await addFiles(files);
  e.target.value = '';   // 同一張照片可以再選一次
});
$('#clear').addEventListener('click', clearAll);
$('#go').addEventListener('click', () => { if (state.results) saveResults(); else processAll(); });
buildControls();
render();

// 給自動測試用（不會連到任何地方）
window.__wm = { addFiles, processAll, state, get settings() { return S; }, drawWatermark, readExif, readMeta, P3_OK, setStripPixels: n => { STRIP = n; } };

/* ---------- 離線與自動更新 ---------- */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});

// 每次上傳新版都會改 version.json。網站打開、切回來、每 30 分鐘檢查一次；有新版就重新載入（正在處理照片時先不換，清除後才換）。
const APP_VER = (document.querySelector('meta[name=app-version]') || {}).content;
async function checkNewVersion() {
  if (!location.protocol.startsWith('http') || APP_VER === 'dev') return;
  let v;
  try { v = (await (await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' })).json()).version; } catch (e) { return; }
  if (!v || v === APP_VER || sessionStorage.getItem('watermark-reloaded') === v) return;
  sessionStorage.setItem('watermark-reloaded', v);
  try {
    await fetch(location.pathname, { cache: 'reload' });
    const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
    await Promise.all(regs.map(r => r.update()));
  } catch (e) {}
  if (state.items.length || state.busy) state.pendingReload = true;
  else location.reload();
}
checkNewVersion();
setInterval(checkNewVersion, 30 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNewVersion(); });
