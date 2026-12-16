'use strict';
// 媒體編輯 App：照片全部在瀏覽器裡處理（畫布 canvas），不會上傳到任何地方。
// 檔案：vendor/jpeg-encoder.js（分段壓 JPEG）、meta.js（EXIF／色彩描述檔）、這個檔（畫面與編輯）。

const MAX_FILES = 5;
const MAX_PIXELS = 16000000;   // iPhone Safari 一張畫布最多約 1677 萬像素（只有 PNG 會受這個限制；JPEG 用分段處理，保持原尺寸）
let STRIP = 4000000;           // 分段處理時，每一段最多幾個像素（測試時可以改小）
const JPEG_QUALITY = 95;       // 高品質、不縮小色彩（4:4:4），肉眼看不出跟原圖的差別
const PREVIEW_MAX = 1400;      // 預覽圖最長邊
const STICKER_MAX = 4000;      // 加上去的圖片最長邊（太大的先縮到這個大小）
const SETTINGS_KEY = 'watermark_settings_v1';
const DEFAULTS = { text: '', style: 'bold', size: 5, color: '#ffffff', opacity: 80, pos: 'br', cx: 0.5, cy: 0.5, shadow: true };
const COLORS = ['#ffffff', '#000000', '#ff5fa2', '#e53935', '#ffd60a', '#4d8dff'];

// 文字樣式：都用 iPhone 內建的字型（不用下載，離線也能用）
const SANS = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
const SERIF = '"Songti TC", "Hiragino Mincho ProN", "Noto Serif TC", "Noto Serif CJK TC", "PMingLiU", serif';
const STYLES = [
  { id: 'bold', name: '粗黑', font: px => `700 ${px}px ${SANS}` },
  { id: 'light', name: '細黑', font: px => `300 ${px}px ${SANS}` },
  { id: 'serif', name: '明體', font: px => `600 ${px}px ${SERIF}` },
  { id: 'outline', name: '描邊', font: px => `800 ${px}px ${SANS}` },
  { id: 'tag', name: '標籤', font: px => `600 ${px}px ${SANS}` },
  { id: 'neon', name: '霓虹', font: px => `600 ${px}px ${SANS}` },
  { id: 'script', name: '手寫', font: px => `600 ${px}px "Snell Roundhand", "Savoye LET", "Bradley Hand", cursive, ${SANS}` },
  { id: 'type', name: '打字機', font: px => `400 ${px}px "American Typewriter", "Courier New", Courier, monospace, ${SANS}` },
];
const styleOf = id => STYLES.find(s => s.id === id) || STYLES[0];

const $ = s => document.querySelector(s);
const IC = {
  x: '<svg class="ic" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  plus: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg class="ic" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  save: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>',
  drop: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 4l-5 6.5a6 6 0 1 0 10 0z"/></svg>',
  play: '<svg class="ic" viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/></svg>',
  pause: '<svg class="ic" viewBox="0 0 24 24"><path d="M8 5.5v13M16 5.5v13" stroke-width="3"/></svg>',
};

let S = loadSettings();   // 上次用的樣式（字型、大小、顏色…）：新加進來的照片沿用這些，但**沒有文字**；只有「套用到其他張」才會把文字帶過去
const state = {
  items: [],      // { id, file, name, w, h, prev(canvas), thumb(canvas), t(這張的文字設定), stickers: [], result(做好的檔案，這張一改就清掉), error }
  cur: 0,         // 正在預覽第幾張
  sel: null,      // 照片上選中的東西：{ type: 'text' } 或 { type: 'sticker', id }
  busy: false,    // 正在加浮水印
  results: null,  // （測試用）processAll 做好的檔案
  pending: null,  // 做好、等著按「存到相簿」的照片（item[]）
  pendingReload: false,
  loading: 0,     // 還在讀的照片張數（顯示灰色骨架）
  tab: 'text',    // 面板目前的分頁：text／sig／img／apply
  page: 'main',   // 目前的頁面：main（首頁或編輯）／sigs（我的簽名）／draw（畫簽名），後兩個在 sign.js
  pullFrom: null, // 「從其他張套用」選中的那張照片 id
  editing: false,      // 在編輯頁裡（從首頁按「編輯照片或影片」進來；裡面可以是空的，要回首頁按左上的房子）
  fromCollage: null,   // 從拼貼頁送過來的那張照片的 id（編輯頁左上會多一顆「返回拼貼」）
};
let nextId = 1;

function loadSettings() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); }
  catch (e) { return Object.assign({}, DEFAULTS); }
}
function newTextSettings() { return Object.assign({}, S, { text: '', pos: DEFAULTS.pos, cx: DEFAULTS.cx, cy: DEFAULTS.cy }); }

// 目前這張照片的文字設定（還沒選照片時用 S）
function T() { const it = state.items[state.cur]; return it && it.t ? it.t : S; }
function saveSettings() {
  S = Object.assign({}, T());
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); } catch (e) {}
}

let toastTimer;
const CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function showToast(msg, icon, ms) {
  const t = $('#toast');
  $('#toastText').textContent = msg;
  const ic = $('#toastIcon');
  ic.className = 'ti' + (icon ? ` ${icon}` : '');
  ic.innerHTML = icon === 'done' ? CHECK_SVG : '';
  t.style.transform = ''; t.style.opacity = '';
  t.classList.add('on');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
function toast(msg, ms = 2600) { showToast(msg, '', ms); }
function toastLoading(msg) { showToast(msg, 'spin', 0); }          // 一直轉圈，直到 toastDone
function toastDone(msg, ms = 2200) { showToast(msg, 'done', ms); }  // 轉圈變成打勾
function hideToast() { clearTimeout(toastTimer); $('#toast').classList.remove('on'); }
(() => {   // 往左或往右滑掉提示
  const t = $('#toast');
  let x0 = null;
  t.addEventListener('pointerdown', e => { x0 = e.clientX; try { t.setPointerCapture(e.pointerId); } catch (err) {} t.classList.add('drag'); });
  t.addEventListener('pointermove', e => { if (x0 === null) return; const dx = e.clientX - x0; t.style.transform = `translate(calc(-50% + ${dx}px), 0)`; t.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 160)); });
  const end = e => {
    if (x0 === null) return;
    const dx = e.clientX - x0; x0 = null; t.classList.remove('drag');
    if (Math.abs(dx) > 60) { hideToast(); setTimeout(() => { t.style.transform = ''; t.style.opacity = ''; }, 250); }
    else { t.style.transform = ''; t.style.opacity = ''; }
  };
  t.addEventListener('pointerup', end); t.addEventListener('pointercancel', end);
})();

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const getDpr = () => Math.min(3, window.devicePixelRatio || 1);
function fmtStamp(d = new Date(), withSec = true) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${withSec ? p(d.getSeconds()) : ''}`;
}
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
function mixWhite(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const f = c => Math.round(c + (255 - c) * k).toString(16).padStart(2, '0');
  return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

/* ---------- 色彩：iPhone 照片是 Display P3（比一般網頁更鮮豔的色彩範圍），要用同樣的色彩空間處理，舞台燈光的顏色才不會變淡 ---------- */
const P3_OK = (() => {
  try {
    const ctx = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' });
    return !!ctx && ctx.getContextAttributes && ctx.getContextAttributes().colorSpace === 'display-p3';
  } catch (e) { return false; }
})();
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
const measureCtx = makeCanvas(1, 1).getContext('2d');   // 共用的量測畫布，避免每次量文字寬度都建新 canvas
function ctx2d(c, colorSpace = P3_OK ? 'display-p3' : 'srgb', extra = {}) { return c.getContext('2d', Object.assign({ colorSpace }, extra)); }
function freeCanvas(c) { if (c) { c.width = 0; c.height = 0; } }

// 共用：把縮放狀態套用到畫布（編輯頁、畫簽名、去背頁、預覽頁統一使用）
function applyZoomView(view, targetEl, boxEl, contentW, contentH) {
  if (!boxEl || !targetEl) return;
  view.scale = clamp(view.scale, 1, 6);
  if (view.scale <= 1.01) {
    view.scale = 1; view.tx = 0; view.ty = 0;
  } else {
    const maxX = Math.max(40, (contentW * view.scale - boxEl.clientWidth) / 2 + 40);
    const maxY = Math.max(40, (contentH * view.scale - boxEl.clientHeight) / 2 + 40);
    view.tx = clamp(view.tx, -maxX, maxX);
    view.ty = clamp(view.ty, -maxY, maxY);
  }
  targetEl.style.transform = `translate3d(${view.tx.toFixed(1)}px, ${view.ty.toFixed(1)}px, 0) scale(${view.scale.toFixed(3)})`;
}

// 共用：兩指縮放、放大後單指拖曳移動、雙擊放大／還原（去背頁、預覽頁共用）
function bindZoomGestures(boxEl, view, { onChange, onReset, canStart = () => true, wheel = false, doubleTapAtPointer = false }) {
  const pts = new Map();
  let mode = null, pan = null, pinch = null, lastTap = 0;
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const midRel = (a, b) => {
    const r = boxEl.getBoundingClientRect();
    return { x: (a.x + b.x) / 2 - (r.left + r.width / 2), y: (a.y + b.y) / 2 - (r.top + r.height / 2) };
  };
  boxEl.addEventListener('pointerdown', e => {
    if (!canStart(e)) return;
    try { boxEl.setPointerCapture(e.pointerId); } catch (err) {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      mode = 'pan';
      pan = { x0: e.clientX, y0: e.clientY, tx0: view.tx, ty0: view.ty, moved: false };
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      mode = 'pinch';
      pinch = { d0: Math.max(10, dist2(a, b)), m0: midRel(a, b), s0: view.scale, tx0: view.tx, ty0: view.ty };
    }
  });
  boxEl.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const ns = clamp(pinch.s0 * (Math.max(10, dist2(a, b)) / pinch.d0), 1, 6);
      const m = midRel(a, b), ratio = ns / pinch.s0;
      view.scale = ns;
      view.tx = m.x - (pinch.m0.x - pinch.tx0) * ratio;
      view.ty = m.y - (pinch.m0.y - pinch.ty0) * ratio;
      onChange();
    } else if (mode === 'pan' && pts.size === 1 && pan) {
      const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
      if (Math.hypot(dx, dy) > 5) pan.moved = true;
      if (view.scale > 1.01) {
        view.tx = pan.tx0 + dx;
        view.ty = pan.ty0 + dy;
        onChange();
      }
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size === 0) {
      if (mode === 'pan' && pan && !pan.moved) {
        const now = Date.now();
        if (now - lastTap < 320) {
          lastTap = 0;
          if (view.scale > 1.05) {
            onReset();
          } else if (doubleTapAtPointer) {
            const r = boxEl.getBoundingClientRect();
            view.scale = 2.5;
            view.tx = (r.left + r.width / 2 - e.clientX) * 1.5;
            view.ty = (r.top + r.height / 2 - e.clientY) * 1.5;
            onChange();
          } else {
            view.scale = 2.5; view.tx = 0; view.ty = 0;
            onChange();
          }
        } else lastTap = now;
      }
      mode = null; pan = null; pinch = null;
    } else if (pts.size === 1 && mode === 'pinch') {
      const [p] = [...pts.values()];
      mode = 'pan';
      pan = { x0: p.x, y0: p.y, tx0: view.tx, ty0: view.ty, moved: true };
      pinch = null;
    }
  };
  boxEl.addEventListener('pointerup', end);
  boxEl.addEventListener('pointercancel', end);
  if (wheel) {
    boxEl.addEventListener('wheel', e => {
      e.preventDefault();
      const ns = clamp(view.scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 1, 6);
      const r = boxEl.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const ratio = ns / view.scale;
      view.tx = (e.clientX - cx) - ((e.clientX - cx) - view.tx) * ratio;
      view.ty = (e.clientY - cy) - ((e.clientY - cy) - view.ty) * ratio;
      view.scale = ns;
      onChange();
    }, { passive: false });
  }
}

// 共用：色票列建立與狀態同步（文字、簽名、拼貼邊框共用）
function buildSwatches(container, colors, initialColor, onPick, labelPrefix = '') {
  for (const c of colors) {
    const b = document.createElement('button');
    b.className = 'sw'; b.dataset.c = c; b.style.background = c;
    b.setAttribute('aria-label', `${labelPrefix}顏色 ${c}`);
    b.addEventListener('click', () => onPick(c));
    container.appendChild(b);
  }
  const lab = document.createElement('label');
  lab.className = 'sw custom';
  lab.setAttribute('aria-label', `自己選${labelPrefix}顏色`);
  lab.innerHTML = `${IC.drop}<input type="color">`;
  const ci = lab.querySelector('input');
  ci.value = colors.includes(initialColor) ? '#ff9500' : initialColor;
  ci.addEventListener('input', () => onPick(ci.value.toLowerCase()));
  container.appendChild(lab);
}
function syncSwatches(container, colors, currentColor, darkText = '#010102') {
  container.querySelectorAll('.sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === currentColor));
  const custom = container.querySelector('.sw.custom');
  const isCustom = !colors.includes(currentColor);
  custom.classList.toggle('on', isCustom);
  custom.style.background = isCustom ? currentColor : '';
  custom.style.color = isCustom ? (luminance(currentColor) > 0.5 ? darkText : '#fff') : '';
  return custom;
}

/* ---------- 文字浮水印 ----------
   字的大小 = 短邊 × 大小%，所以不管照片解析度多少，看起來的比例都一樣（之後影片也用同一個公式）。
   位置：還沒拖過的照片放在右下角（pos 'br'，依每張照片自己算）；拖曳後存成照片寬高的比例（pos 'custom'）。 */
function wmLayout(ctx, W, H, s) {
  const text = (s.text || '').trim();
  if (!text) return null;
  const st = styleOf(s.style);
  const base = Math.min(W, H);
  const margin = base * 0.04;
  let px = base * s.size / 100;
  const padXk = st.id === 'tag' ? 0.5 : st.id === 'outline' ? 0.08 : st.id === 'neon' ? 0.1 : 0;
  const padYk = st.id === 'tag' ? 0.3 : 0;
  ctx.font = st.font(px);
  let tw = ctx.measureText(text).width;
  const maxW = W - margin * 2;
  if (tw + 2 * padXk * px > maxW) {   // 字太長就自動縮小，不會超出畫面
    px *= maxW / (tw + 2 * padXk * px);
    ctx.font = st.font(px);
    tw = ctx.measureText(text).width;
  }
  const boxW = tw + 2 * padXk * px, boxH = px * 1.2 + 2 * padYk * px;
  let cx, cy;
  if (s.pos === 'custom') { cx = s.cx * W; cy = s.cy * H; }
  else {
    const row = s.pos[0], col = s.pos[1];
    cx = col === 'l' ? margin + boxW / 2 : col === 'c' ? W / 2 : W - margin - boxW / 2;
    cy = row === 't' ? margin + boxH / 2 : row === 'm' ? H / 2 : H - margin - boxH / 2;
  }
  cx = clamp(cx, boxW / 2, W - boxW / 2);
  cy = clamp(cy, boxH / 2, H - boxH / 2);
  return { text, st, px, tw, boxW, boxH, cx, cy };
}

function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// 把字畫在 (L.cx, L.cy)，不透明度在疊上照片時才套用
function paintText(ctx, L, s) {
  const { st, px, cx, cy, text } = L;
  ctx.font = st.font(px);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const light = luminance(s.color) > 0.55;
  const shadow = on => {
    if (on && s.shadow) {
      ctx.shadowColor = light ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.6)';
      ctx.shadowBlur = px * 0.18; ctx.shadowOffsetY = px * 0.04;
    } else { ctx.shadowColor = 'rgba(0,0,0,0)'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; }
  };
  if (st.id === 'tag') {
    shadow(true);
    ctx.fillStyle = s.color;
    roundRectPath(ctx, cx - L.boxW / 2, cy - L.boxH / 2, L.boxW, L.boxH, px * 0.38);
    ctx.fill();
    shadow(false);
    ctx.fillStyle = light ? '#111522' : '#ffffff';
    ctx.fillText(text, cx, cy);
  } else if (st.id === 'outline') {
    shadow(true);
    ctx.lineJoin = 'round';
    ctx.lineWidth = px * 0.14;
    ctx.strokeStyle = light ? '#111522' : '#ffffff';
    ctx.strokeText(text, cx, cy);
    shadow(false);
    ctx.fillStyle = s.color;
    ctx.fillText(text, cx, cy);
  } else if (st.id === 'neon') {
    ctx.fillStyle = s.color;
    ctx.shadowColor = s.color;
    ctx.shadowBlur = px * 0.5;
    ctx.fillText(text, cx, cy);
    ctx.fillText(text, cx, cy);
    ctx.shadowBlur = px * 0.15;
    ctx.fillStyle = mixWhite(s.color, 0.6);
    ctx.fillText(text, cx, cy);
  } else {
    shadow(true);
    ctx.fillStyle = s.color;
    ctx.fillText(text, cx, cy);
  }
}

// 把「字」單獨畫在一小塊透明圖層上（含陰影）。原尺寸照片是一段一段處理的，每一段再把圖層疊上去（跟直接畫在照片上結果一樣）
function watermarkLayer(W, H, s, colorSpace) {
  const L = wmLayout(measureCtx, W, H, s);
  if (!L) return null;
  const pad = Math.ceil(L.px * 1.1) + 8;   // 留給陰影、霓虹光暈的空間
  const left = Math.max(0, Math.floor(L.cx - L.boxW / 2 - pad)), right = Math.min(W, Math.ceil(L.cx + L.boxW / 2 + pad));
  const top = Math.max(0, Math.floor(L.cy - L.boxH / 2 - pad)), bottom = Math.min(H, Math.ceil(L.cy + L.boxH / 2 + pad));
  if (right <= left || bottom <= top) return null;
  const c = makeCanvas(right - left, bottom - top);
  const ctx = c.getContext('2d', { colorSpace });
  ctx.translate(-left, -top);
  paintText(ctx, L, s);
  return { canvas: c, left, top, L };
}

function compositeLayer(ctx, layer, s, offsetY = 0) {
  if (!layer) return;
  ctx.save();
  ctx.globalAlpha = clamp(s.opacity / 100, 0, 1);
  ctx.drawImage(layer.canvas, layer.left, layer.top - offsetY);
  ctx.restore();
}

function drawWatermark(ctx, W, H, s) {
  const attrs = ctx.getContextAttributes ? ctx.getContextAttributes() : {};
  const layer = watermarkLayer(W, H, s, attrs.colorSpace || 'srgb');
  compositeLayer(ctx, layer, s);
  if (layer) freeCanvas(layer.canvas);
}

/* ---------- 加上去的圖片（梗圖）：每張照片各自的，位置／大小用照片寬高的比例存，所以預覽和原尺寸一樣 ----------
   形狀（跟 IG 一樣，點一下選中的梗圖就換下一個）：原本 → 圓形 → 愛心 → 星形。
   圓形／愛心／星形是把圖片中間裁成正方形，再剪成那個形狀。 */
const SHAPES = ['rect', 'circle', 'heart', 'star'];

// 愛心和星形的外框：先算好一圈點，縮放到剛好塞進 1×1 的正方形（中心在 0,0）
function normalizeShape(pts) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const k = 1 / Math.max(maxX - minX, maxY - minY), mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
  return pts.map(([x, y]) => [(x - mx) * k, (y - my) * k]);
}
const HEART_PTS = normalizeShape(Array.from({ length: 120 }, (_, i) => {
  const t = i / 120 * Math.PI * 2;
  return [16 * Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))];
}));
const STAR_PTS = normalizeShape(Array.from({ length: 10 }, (_, i) => {
  const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.5 * 0.48 : 0.5;
  return [Math.cos(a) * r, Math.sin(a) * r];
}));

function shapePath(ctx, shape, m) {   // m：正方形邊長，中心在 (0,0)
  ctx.beginPath();
  if (shape === 'circle') { ctx.arc(0, 0, m / 2, 0, Math.PI * 2); return; }
  const pts = shape === 'heart' ? HEART_PTS : STAR_PTS;
  ctx.moveTo(pts[0][0] * m, pts[0][1] * m);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * m, pts[i][1] * m);
  ctx.closePath();
}

// 梗圖實際佔的大小（原本：整張圖片；其他形狀：短邊的正方形）
function stickerSize(s, W) {
  const dw = s.w * W, dh = dw * s.ar;
  if (!s.shape || s.shape === 'rect') return { w: dw, h: dh };
  const m = Math.min(dw, dh);
  return { w: m, h: m };
}

function drawStickers(ctx, W, H, list) {
  if (!list || !list.length) return;
  for (const s of list) {
    ctx.save();
    ctx.translate(s.cx * W, s.cy * H);
    ctx.rotate(s.rot);
    if (s.sig) { drawSigSticker(ctx, s, W); ctx.restore(); continue; }   // 我的簽名（sign.js）：照這個大小重新畫筆跡
    ctx.globalAlpha = clamp((s.opacity ?? 100) / 100, 0, 1);   // 圖片／貼紙的透明度（舊資料沒有這個欄位＝100%）
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (!s.shape || s.shape === 'rect') {
      const dw = s.w * W, dh = dw * s.ar;
      ctx.drawImage(s.src, -dw / 2, -dh / 2, dw, dh);
    } else {
      const m = stickerSize(s, W).w;
      const side = Math.min(s.src.width, s.src.height);
      shapePath(ctx, s.shape, m);
      ctx.clip();
      ctx.drawImage(s.src, (s.src.width - side) / 2, (s.src.height - side) / 2, side, side, -m / 2, -m / 2, m, m);
    }
    ctx.restore();
  }
}

function setShape(s, shape) {
  if ((s.shape || 'rect') === shape) return;
  s.shape = shape;
  invalidate();
  render();
}
function cycleShape(s) {
  if (s.sig || s.isLib) return;   // 簽名和貼紙庫貼紙不換形狀
  const i = SHAPES.indexOf(s.shape || 'rect');
  setShape(s, SHAPES[(i + 1) % SHAPES.length]);
}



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
const isImage = f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name);
const isMedia = f => isImage(f) || isVideoFile(f);   // 照片或影片（影片的部分在 video.js）
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 量詞：照片「張」、影片「支」、混在一起「個」
const unitOf = list => list.length && list.every(it => it.kind === 'video') ? '支' : list.some(it => it.kind === 'video') ? '個' : '張';
const unitOne = it => (it && it.kind === 'video' ? '支' : '張');   // 這「張」照片／這「支」影片

async function addFiles(fileList) {
  let files = Array.from(fileList || []).filter(isMedia);
  const room = MAX_FILES - state.items.length;
  if (!files.length) return;
  state.editing = true;
  if (files.length > room) {
    toast(room > 0 ? `最多 ${MAX_FILES} 個，只加了前 ${room} 個` : `最多 ${MAX_FILES} 個`);
    files = files.slice(0, Math.max(0, room));
  }
  const firstNew = state.items.length;
  state.loading = files.length;
  render();
  for (const file of files) {
    const t0 = newTextSettings();
    const item = { id: nextId++, file, name: file.name || 'photo.jpg', w: 0, h: 0, prev: null, thumb: null, t: t0, texts: [t0], stickers: [], result: null, error: null };   // texts：這張的每一串字；t：正在編輯的那一串
    try {
      if (isVideoFile(file)) {
        await addVideoItem(item);   // 影片：讀資訊和第一個畫面（video.js）
      } else {
        const d = await decodeImage(file);
        item.w = d.img.naturalWidth; item.h = d.img.naturalHeight;
        const k = Math.min(1, PREVIEW_MAX / Math.max(item.w, item.h));
        const pc = makeCanvas(Math.max(1, Math.round(item.w * k)), Math.max(1, Math.round(item.h * k)));
        ctx2d(pc).drawImage(d.img, 0, 0, pc.width, pc.height);
        releaseImage(d);
        item.prev = pc;
      }
    } catch (e) { item.error = (e && e.message) || '這個檔案打不開'; }
    item.thumb = makeThumb(item);
    state.items.push(item);
    state.loading--;
    if (state.items.length === firstNew + 1) state.cur = firstNew;   // 第一張讀好就先顯示
    render();
  }
  state.loading = 0;
  state.cur = Math.min(firstNew, state.items.length - 1);
  state.sel = null;
  resetPending();
  render();
}

async function addStickers(fileList) {
  const it = state.items[state.cur];
  if (!it || !it.prev) return;
  const files = Array.from(fileList || []).filter(isImage);
  let n = 0;
  for (const file of files) {
    try {
      const d = await decodeImage(file);
      const w = d.img.naturalWidth, h = d.img.naturalHeight;
      const k = Math.min(1, STICKER_MAX / Math.max(w, h));
      const src = makeCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
      ctx2d(src).drawImage(d.img, 0, 0, src.width, src.height);
      releaseImage(d);
      const ar = src.height / src.width;
      const photoAr = it.prev.height / it.prev.width;
      let sw = 0.4;                                           // 一開始佔照片寬度 4 成
      if (sw * ar / photoAr > 0.4) sw = 0.4 * photoAr / ar;   // 太高的圖片，高度最多佔 4 成
      const st = { id: nextId++, src, ar, cx: 0.5 + n * 0.04, cy: 0.5 + n * 0.04, w: sw, rot: 0, shape: 'rect' };
      it.stickers.push(st);
      state.sel = { type: 'sticker', id: st.id };
      state.tab = 'img';
      n++;
    } catch (e) { toast('這張圖片打不開'); }
  }
  if (n) { invalidate(); render(); toast('拖曳移動，兩指旋轉縮放'); }
}

function removeSticker(id) {
  const it = state.items[state.cur];
  if (!it) return;
  const i = it.stickers.findIndex(s => s.id === id);
  if (i < 0) return;
  it.stickers.splice(i, 1);
  if (state.sel && state.sel.id === id) state.sel = null;
  invalidate();
  render();
}

function drawThumb(item) {
  if (!item || !item.thumb) return;
  const c = item.thumb, ctx = ctx2d(c);
  ctx.fillStyle = '#E8E8ED'; ctx.fillRect(0, 0, c.width, c.height);
  if (!item.prev) return;
  const p = viewOf(item), s = Math.min(p.width, p.height);
  const sx = (p.width - s) / 2, sy = (p.height - s) / 2;
  ctx.drawImage(p, sx, sy, s, s, 0, 0, c.width, c.height);
  if (item.stickers.length || hasText(item)) {
    const k = c.width / s;
    ctx.save();
    ctx.translate(-sx * k, -sy * k);
    ctx.scale(k, k);
    drawStickers(ctx, p.width, p.height, item.stickers);
    for (const t of item.texts) drawWatermark(ctx, p.width, p.height, t);
    ctx.restore();
  }
}

function makeThumb(item) {
  const s = Math.round(62 * getDpr());
  const c = makeCanvas(s, s);
  item.thumb = c;
  drawThumb(item);
  return c;
}

function freeItem(it) {
  freeCanvas(it.prev); freeCanvas(it.thumb);
  if (it._fprev) freeCanvas(it._fprev.c);
  if (it.kind === 'video') freeVideo(it);
}

async function removeItem(id, skipConfirm = false) {
  if (state.busy) return;
  const idx = state.items.findIndex(it => it.id === id);
  if (idx < 0) return;
  const target = state.items[idx];
  if (!skipConfirm && hasContent(target)) {
    const noun = target.kind === 'video' ? '影片' : '照片';
    const u = unitOne(target);
    if (!await ask({ t: `刪除這${u}${noun}？`, d: `這${u}${noun}已經有編輯內容，刪除後不會保留。`, ok: '刪除', danger: true })) return;
  }
  const i = state.items.findIndex(it => it.id === id);
  if (i < 0) return;
  const [it] = state.items.splice(i, 1);
  freeItem(it);
  if (state.cur >= state.items.length) state.cur = Math.max(0, state.items.length - 1);
  else if (state.cur > i) state.cur--;
  state.sel = null;
  resetPending();
  render();
}

function clearAll() {
  for (const it of state.items) freeItem(it);
  state.items = []; state.cur = 0; state.sel = null; state.tab = 'text';
  state.editing = false; state.fromCollage = null;   // 回首頁
  setBodyH(BODY_H, false);
  resetPending();
  render();
  if (state.pendingReload) location.reload();
}

/* ---------- 做出最後的檔案 ----------
   JPEG（還有 HEIC 等）：保持原尺寸。照片一段一段畫到小畫布上、疊上圖片和文字，再交給 vendor/jpeg-encoder.js 一段一段壓成 JPEG，
   所以再大的照片都不用縮小。品質 95、色彩不縮減（4:4:4），原本的 Display P3 色彩描述檔和拍攝日期也會放回去。
   PNG（例如截圖）：照舊輸出 PNG。 */
const tick = () => new Promise(r => setTimeout(r, 0));

async function renderFull(item, onProgress) {
  if (item.kind === 'video') return renderVideo(item, onProgress);
  return item.file.type === 'image/png' ? renderPng(item) : renderJpeg(item, onProgress);
}

async function renderJpeg(item, onProgress) {
  const meta = await readMeta(item.file);
  const colorSpace = meta.p3 && P3_OK ? 'display-p3' : 'srgb';
  const d = await decodeImage(item.file);
  let layers = [], c = null;
  try {
    const W = d.img.naturalWidth, H = d.img.naturalHeight;
    layers = item.texts.map(t => ({ t, layer: watermarkLayer(W, H, t, colorSpace) })).filter(x => x.layer);
    const stripH = Math.max(8, Math.min(H, Math.floor(STRIP / W / 8) * 8));
    const fFn = filterFnOf(item);
    c = makeCanvas(W, stripH);
    const ctx = ctx2d(c, colorSpace, { willReadFrequently: true });
    const enc = createJpegEncoder(W, H, JPEG_QUALITY, [meta.exif, ...(colorSpace === 'display-p3' ? meta.icc : [])]);
    for (let y = 0; y < H; y += stripH) {
      const h = Math.min(stripH, H - y);
      ctx.clearRect(0, 0, W, stripH);
      ctx.drawImage(d.img, 0, y, W, h, 0, 0, W, h);
      if (fFn) { const im = ctx.getImageData(0, 0, W, h, { colorSpace: 'srgb' }); fFn(im.data); ctx.putImageData(im, 0, 0); }   // 濾鏡只套在照片上（文字、簽名、貼紙不變色）；一律在 sRGB 算，跟預覽一致
      if (item.stickers.length) {
        ctx.save(); ctx.translate(0, -y);
        drawStickers(ctx, W, H, item.stickers);
        ctx.restore();
      }
      for (const { t, layer } of layers) if (layer.top < y + h && layer.top + layer.canvas.height > y) compositeLayer(ctx, layer, t, y);
      enc.addRows(ctx.getImageData(0, 0, W, h, { colorSpace }).data, h);
      if (onProgress) onProgress((y + h) / H);
      await tick();
    }
    const baseName = item.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([enc.finish()], `${baseName}_wm.jpg`, { type: 'image/jpeg', lastModified: item.file.lastModified || Date.now() });
  } finally {
    releaseImage(d);
    freeCanvas(c);
    for (const { layer } of layers) freeCanvas(layer.canvas);
  }
}

async function renderPng(item) {
  const d = await decodeImage(item.file);
  const w = d.img.naturalWidth, h = d.img.naturalHeight;
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  const c = makeCanvas(Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k)));
  const ctx = c.getContext('2d');
  ctx.drawImage(d.img, 0, 0, c.width, c.height);
  const fFn = filterFnOf(item);
  if (fFn) { const im = ctx.getImageData(0, 0, c.width, c.height); fFn(im.data); ctx.putImageData(im, 0, 0); }
  releaseImage(d);
  drawStickers(ctx, c.width, c.height, item.stickers);
  for (const t of item.texts) drawWatermark(ctx, c.width, c.height, t);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  freeCanvas(c);
  if (!blob) throw new Error('照片太大，手機記憶體不夠');
  const baseName = item.name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([blob], `${baseName}_wm.png`, { type: 'image/png', lastModified: item.file.lastModified || Date.now() });
}

// 處理中、做好了：把內容捲到最下面，讓進度和「存到相簿」看得到（按鈕在內容區最後面）
function revealSaveBar() {
  if (bodyH < BODY_H) setBodyH(BODY_H, true);
  const go = () => { const b = $('#sheetBody'); b.scrollTop = b.scrollHeight; };
  go(); requestAnimationFrame(go);
}
/* 濾鏡（filter.js）：每張照片各自的 it.filter = { id, strength }；影片目前不套濾鏡 */
const hasFilter = it => !!(it && it.kind !== 'video' && it.filter && FILTERS[it.filter.id] && it.filter.strength > 0);
const filterFnOf = it => (hasFilter(it) ? makeFilterFn(it.filter.id, it.filter.strength) : null);
// 畫面上用的照片：有濾鏡就用套好的縮小版（濾鏡沒變就沿用，不重算）
function viewOf(it) {
  if (!it.prev || !hasFilter(it)) return it.prev;
  const key = `${it.filter.id}|${it.filter.strength}`;
  if (it._fprev && it._fprev.key === key) return it._fprev.c;
  const c = it._fprev ? it._fprev.c : makeCanvas(1, 1);
  c.width = it.prev.width; c.height = it.prev.height;
  const x = ctx2d(c, undefined, { willReadFrequently: true });
  x.drawImage(it.prev, 0, 0);
  const im = x.getImageData(0, 0, c.width, c.height, { colorSpace: 'srgb' });   // 濾鏡是照 sRGB 算出來的
  filterFnOf(it)(im.data);
  x.putImageData(im, 0, 0);
  it._fprev = { key, c };
  return c;
}
const hasContent = it => it.texts.some(t => (t.text || '').trim()) || it.stickers.length > 0 || hasFilter(it);

// 把還沒做好的照片做出來（做好的存在 it.result，沒再修改就不用重做）
async function renderItems(items, force) {
  const todo = force ? items : items.filter(it => !it.result);
  if (!todo.length) return;
  pauseVideo();
  state.busy = true;
  state.sel = null;
  render();
  revealSaveBar();
  let failed = 0;
  for (let i = 0; i < todo.length; i++) {
    const it = todo[i], isV = it.kind === 'video';
    const head = todo.length > 1 ? `正在處理第 ${i + 1}／${todo.length} ${isV ? '個' : '張'}` : isV ? '正在處理影片' : '正在處理照片';
    setProgress(i, todo.length, 0);
    toastLoading(isV ? `${head}，請停在這個畫面` : head);
    await tick();
    try {
      it.result = await renderFull(it, (f, eta) => {
        setProgress(i, todo.length, f);
        if (isV) toastLoading(`${head} ${Math.round(f * 100)}%${eta != null ? `，剩約 ${eta < 60 ? Math.ceil(eta) + ' 秒' : Math.ceil(eta / 60) + ' 分鐘'}` : ''}`);
      });
    }
    catch (e) { failed++; it.result = null; console.warn(e); if (isV) toast(`影片沒做成功：${e && e.message ? e.message : e}`, 5000); }
  }
  setProgress(todo.length, todo.length, 0);
  state.busy = false;
  if (failed) toast(`有 ${failed} 個沒做成功（可能檔案太大）`);
  else toastDone(todo.length > 1 ? `${todo.length} ${unitOf(todo)}都做好了` : '做好了');
}

// （測試用）全部重做一次
async function processAll() {
  if (state.busy) return;
  const items = state.items.filter(it => !it.error);
  if (!items.length) return;
  await renderItems(items, true);
  state.results = items.map(it => it.result).filter(Boolean);
  render();
}

// 儲存：'one' 目前這張、'all' 全部有加文字或圖片的
function saveTargets(which) {
  const cur = state.items[state.cur];
  return which === 'one' ? [cur].filter(it => it && !it.error && hasContent(it)) : state.items.filter(it => !it.error && hasContent(it));
}
async function save(which) {
  if (state.busy) return;
  const items = saveTargets(which);
  if (!items.length) return;
  // 都做好了：直接跳出分享選單（iPhone 規定要在按下按鈕的當下叫出來）
  if (items.every(it => it.result)) { await shareFiles(items.map(it => it.result)); return; }
  await renderItems(items, false);
  const ready = items.filter(it => it.result);
  state.pending = ready.length ? ready : null;
  render();
  if (state.pending) revealSaveBar();
}

function setProgress(done, total, frac) {
  $('#prog').hidden = false;
  $('#progFill').style.width = `${Math.round((done + frac) / total * 100)}%`;
  $('#go').textContent = `處理中 ${Math.min(done + 1, total)}／${total}`;
}

async function shareOrDownload(files, { okMsg = '完成', failMsg = '沒有存成功，請再按一次', doneIcon = false } = {}) {
  if (!files || !files.length) return false;
  const notify = doneIcon ? toastDone : toast;
  // 只放檔案、不要加文字，iPhone 的分享選單才會出現「儲存影像」
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files });
      notify(okMsg);
      return true;
    } catch (e) {
      if (e.name !== 'AbortError') toast(failMsg);
      return false;
    }
  }
  // 電腦（沒有分享功能）：直接下載
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  notify(`已下載 ${files.length} 個檔案`);
  return true;
}
async function shareFiles(files) {
  if (await shareOrDownload(files)) { state.pending = null; render(); }
}

/* ---------- 畫面 ---------- */
// 目前這張改過了：它做好的檔案作廢，並同步更新縮圖
function invalidate() {
  const it = state.items[state.cur];
  if (it) { it.result = null; drawThumb(it); }
  resetPending();
}
function resetPending() { state.results = null; state.pending = null; }

// 畫面更新完，馬上量面板高度 → 照片區同一個畫格就跟著變（不用等 ResizeObserver）
function render() { renderInner(); measureTextNatural(); updateSheetH(); }
// 面板高度 = 上面（橫槓＋縮圖）＋內容區（固定高度，收起時是 0）＋儲存列。用算的，不用量，拖曳和動畫時照片區才會跟面板完全同步
function updateSheetH() {
  if ($('#work').hidden) {
    // 編輯中暫時切到「畫簽名／貼紙」等子頁時保留原本 --sheetH，返回編輯頁才不會從 0 拉回造成照片縮放動畫
    if (!state.editing && !state.items.length) document.documentElement.style.setProperty('--sheetH', '0px');
    return;
  }
  const h = $('#sheetHd').offsetHeight + bodyH + (parseFloat(getComputedStyle($('#sheet')).paddingBottom) || 0);   // 儲存按鈕在內容區裡面，不另外算
  document.documentElement.style.setProperty('--sheetH', `${Math.round(Math.max(0, h))}px`);
}
function renderInner() {
  const has = state.editing || state.items.length > 0 || state.loading > 0;   // 在編輯頁（可以還沒有照片）
  const blank = has && !state.items.length && !state.loading;                 // 編輯頁是空的
  $('#stage').classList.toggle('skel', !state.items.length && state.loading > 0);
  $('#stage').classList.toggle('blank', blank);
  document.body.classList.toggle('no-items', blank);
  const onMain = state.page === 'main';
  $('#empty').hidden = has || !onMain;
  $('#work').hidden = !has || !onMain;
  document.body.classList.toggle('on-page', !onMain);
  $('#clear').hidden = $('#home').hidden = !has || state.busy || state.loading > 0;
  if (blank) $('#clear').disabled = true;
  $('#backCol').hidden = $('#home').hidden || !state.items.some(it => it.id === state.fromCollage);   // 有從拼貼送來的那張才顯示
  document.body.classList.toggle('busy', state.busy);
  const okItems = state.items.filter(it => !it.error);
  const curForZoom = state.items[state.cur];
  const curZoomId = curForZoom ? curForZoom.id : null;
  if (curZoomId !== stageZoomItemId) { stageZoomItemId = curZoomId; resetStageZoom(); }
  if (!has) return;
  $('#counter').textContent = blank ? '0 / 0' : `${Math.min(state.cur + 1, Math.max(1, state.items.length))} / ${state.items.length + state.loading}`;
  // 分頁（即使還沒選照片也要同步，確保從首頁進編輯頁永遠先顯示「文字」）
  document.querySelectorAll('.tab').forEach(t => { const on = t.dataset.tab === state.tab; t.classList.toggle('on', on); t.setAttribute('aria-selected', String(on)); });
  document.querySelectorAll('.panel').forEach(pn => { pn.hidden = pn.dataset.panel !== state.tab; });
  if (!state.items.length) {
    if (controlsFor !== null) { controlsFor = null; loadControls(); }
    $('#text').value = '';
    renderThumbs(); $('#bar').hidden = true; syncTimeline(); renderAddText(null);
    $('#addSticker').disabled = true; $('#stickCount').textContent = 'Images · 0'; renderStickerList(null); renderLayerOpacity(null); renderFilterTab(null);
    if (typeof renderSigTab === 'function') renderSigTab(null);
    if (typeof renderStkTab === 'function') renderStkTab(null);
    renderPull(null, 0);
    if (blank) renderStageTiles();
    return;
  }   // 編輯頁是空的，或第一張還在讀
  $('#bar').hidden = false;
  const cur = state.items[state.cur];
  $('#clear').disabled = !(cur && !cur.error && hasContent(cur));   // 這張沒有編輯就不能清除
  const ck = cur && `${cur.id}:${cur.texts.indexOf(cur.t)}`;
  if (controlsFor !== ck) { controlsFor = ck; loadControls(); }
  renderAddText(cur);
  renderThumbs();
  drawPreview();
  syncTimeline();
  // 圖片（刪除用照片上左上角的紅叉）
  $('#addSticker').disabled = state.busy || !cur || !cur.prev;
  $('#stickCount').textContent = `Images · ${cur ? cur.stickers.filter(s => !s.sig && !s.isLib).length : 0}`;
  renderStickerList(cur);
  renderLayerOpacity(cur);
  renderFilterTab(cur);  if (typeof renderSigTab === 'function') renderSigTab(cur);   // 簽名分頁（sign.js）
  if (typeof renderStkTab === 'function') renderStkTab(cur);   // 貼紙分頁（stickerlib.js）
  // 套用到其他張（統一整包套用）
  const others = state.items.filter(it => it !== cur && !it.error).length;
  const hasEd = !!(cur && hasContent(cur));
  const U = unitOne(cur), ou = unitOf(state.items.filter(it => it !== cur && !it.error));
  $('#applyDesc').textContent = !others ? `只選了一個。多選幾個照片或影片之後，可以把這${U}的編輯複製過去。`
    : !hasEd ? `這${U}還沒有編輯。先加上文字、簽名、圖片或貼紙，再套用到其他${ou}。`
    : `把這${U}的編輯套用到其他 ${others} ${ou}，原本的會被換掉。套用後每${ou}還是可以各自調整。`;
  const aa = $('#applyAll');
  aa.hidden = false;
  aa.textContent = '套用';
  aa.disabled = !others || !hasEd || state.busy;
  renderPull(cur, others);
  // 儲存列
  const go = $('#go');
  $('#prog').hidden = !state.busy;
  const ready = !!state.pending;
  $('#btns').hidden = state.busy || ready;
  $('#readyBtns').hidden = !(state.busy || ready);
  if (state.busy) { go.disabled = true; return; }
  if (ready) {
    const n = state.pending.length;
    go.disabled = false;
    go.innerHTML = `${IC.save}<span>存到相簿（${n} ${unitOf(state.pending)}）</span>`;
    return;
  }
  const curOk = !!(cur && !cur.error && hasContent(cur));
  const allN = okItems.filter(hasContent).length;
  const multi = okItems.length > 1;
  const one = $('#saveOne'), all = $('#saveAll');
  one.className = multi ? 'outline' : 'primary';
  one.style.flex = multi ? '' : '1';
  one.disabled = !curOk;
  const curDone = !!(curOk && cur.result);
  const allDone = allN > 0 && okItems.filter(hasContent).every(it => it.result);
  const u = cur && cur.kind === 'video' ? '支' : '張';
  one.textContent = curDone ? `這${u}存到相簿` : `完成編輯這${u}`;
  all.hidden = !multi;
  all.disabled = !allN;
  all.textContent = allDone ? `全部存到相簿（${allN}）` : `完成編輯全部（${allN}）`;
}

// 套用分頁下半部：從其他張套用到這張（先點要從哪一張拿）
function renderPull(cur, others) {
  $('#pullSec').hidden = !others;
  if (!others) return;
  const candidates = state.items.filter(it => it !== cur && !it.error);
  if (!candidates.some(it => it.id === state.pullFrom)) state.pullFrom = null;
  const box = $('#pullThumbs');
  box.textContent = '';
  for (const it of candidates) {
    const b = document.createElement('button');
    const usable = hasText(it) || it.stickers.length > 0 || hasFilter(it);
    b.className = 'pth' + (it.id === state.pullFrom ? ' on' : '');
    b.disabled = !usable || state.busy;
    b.setAttribute('aria-label', `從第 ${state.items.indexOf(it) + 1} ${unitOne(it)}`);
    const c = makeCanvas(it.thumb.width, it.thumb.height);
    c.getContext('2d').drawImage(it.thumb, 0, 0);
    b.appendChild(c);
    b.insertAdjacentHTML('beforeend', `<span class="n mono">${String(state.items.indexOf(it) + 1).padStart(2, '0')}</span>`);
    b.addEventListener('click', () => { state.pullFrom = state.pullFrom === it.id ? null : it.id; render(); });
    box.appendChild(b);
  }
  const src = state.items.find(it => it.id === state.pullFrom);
  $('#pullDesc').textContent = !candidates.some(hasContent)
    ? `其他${unitOf(candidates)}都還沒有編輯。`
    : !src ? `點一個縮圖，把它的編輯套用到這${unitOne(cur)}。`
    : `把第 ${state.items.indexOf(src) + 1} ${unitOne(src)}的編輯套用到這${unitOne(cur)}，這${unitOne(cur)}原本的會被換掉。`;
  $('#pullBtns').hidden = !src;
  const pa = $('#pullAll');
  pa.hidden = false;
  pa.textContent = '套用';
  pa.disabled = !src || !hasContent(src) || state.busy;
}

/* 圖片／貼紙分頁的透明度（跟簽名分頁一樣）：調的是選中的那一個；沒選的話，就是這張照片上最後放的那一個 */
const LAYER_KINDS = {
  img: { match: s => !s.sig && !s.isLib, row: '#imgOpts', input: '#imgOpacity', out: '#imgOpacityOut' },
  stk: { match: s => !!s.isLib, row: '#stkOpts', input: '#stkOpacity', out: '#stkOpacityOut' },
};
function layerTarget(kind, cur = state.items[state.cur]) {
  if (!cur) return null;
  const { match } = LAYER_KINDS[kind];
  const sel = state.sel && state.sel.type === 'sticker' ? cur.stickers.find(s => s.id === state.sel.id) : null;
  if (sel && match(sel)) return sel;
  return [...cur.stickers].reverse().find(match) || null;
}
function renderLayerOpacity(cur) {
  for (const kind of Object.keys(LAYER_KINDS)) {
    const k = LAYER_KINDS[kind], st = layerTarget(kind, cur), v = st ? (st.opacity ?? 100) : 100;
    if (kind === 'stk') {   // 貼紙：照片上有貼紙才出現滑桿，取代說明小字
      $(k.row).hidden = !st;
      $('#stkTabHint').hidden = !!st;
    } else $(k.row).classList.toggle('off', !st);
    const r = $(k.input);
    r.disabled = !st || state.busy;
    r.value = v;
    $(k.out).textContent = `${v}%`;
    setRangeFill(r);
  }
}
function setLayerOpacity(kind, v) {
  const st = layerTarget(kind);
  if (!st || state.busy) return;
  st.opacity = v;
  invalidate();
  render();
}

// 圖片分頁：這張照片上的梗圖，點一下選取
function renderStickerList(cur) {
  const box = $('#stickers');
  box.textContent = '';
  if (!cur) return;
  const dpr = getDpr();
  for (const st of cur.stickers) {
    if (st.sig || st.isLib) continue;   // 簽名在「簽名」分頁、貼紙在「貼紙」分頁
    if (!st.thumb) {
      const c = makeCanvas(Math.round(54 * dpr), Math.round(54 * dpr)), x = c.getContext('2d');
      const side = Math.min(st.src.width, st.src.height);
      x.drawImage(st.src, (st.src.width - side) / 2, (st.src.height - side) / 2, side, side, 0, 0, c.width, c.height);
      st.thumb = c;
    }
    const b = document.createElement('button');
    b.className = 'stk' + (state.sel && state.sel.id === st.id ? ' on' : '');
    b.setAttribute('aria-label', '選這張圖片');
    st.thumb.style.opacity = String((st.opacity ?? 100) / 100);
    b.appendChild(st.thumb);
    b.addEventListener('click', () => { state.sel = { type: 'sticker', id: st.id }; render(); });
    box.appendChild(b);
  }
}

function renderThumbs() {
  const box = $('#thumbs');
  box.textContent = '';
  state.items.forEach((it, i) => {
    const b = document.createElement('button');
    b.className = 'th' + (i === state.cur ? ' on' : '') + (it.error ? ' err' : '');
    b.setAttribute('aria-label', `第 ${i + 1} ${unitOne(it)}`);
    b.appendChild(it.thumb);
    b.addEventListener('click', () => { if (state.cur !== i) { pauseVideo(); state.cur = i; state.sel = null; state.pending = null; state.pullFrom = null; render(); } });
    if (it.kind === 'video' && it.v) b.insertAdjacentHTML('beforeend', `<span class="vdur mono">${fmtTime(it.v.duration)}</span>`);
    if (it.result && !it.error) b.insertAdjacentHTML('beforeend', `<span class="badge" title="已做好">${IC.check}</span>`);
    if (!state.busy) {
      const x = document.createElement('span');
      x.className = 'x'; x.innerHTML = IC.x; x.setAttribute('role', 'button'); x.setAttribute('aria-label', '移除');
      x.addEventListener('click', e => { e.stopPropagation(); removeItem(it.id); });
      b.appendChild(x);
    }
    box.appendChild(b);
  });
  for (let i = 0; i < state.loading; i++) {
    const sk = document.createElement('div');
    sk.className = 'th skel'; sk.setAttribute('aria-hidden', 'true');
    box.appendChild(sk);
  }
  if (state.items.length + state.loading < MAX_FILES && !state.busy && !state.loading) {
    const add = document.createElement('button');
    add.className = 'th add'; add.innerHTML = IC.plus; add.setAttribute('aria-label', '再加照片或影片');
    add.addEventListener('click', pick);
    box.appendChild(add);
  }
}

/* ---------- 預覽與在照片上直接操作 ---------- */
const cv = $('#preview');
const cssScale = () => { const r = cv.getBoundingClientRect(); return r.width ? cv.width / r.width : 1; };   // 畫布的 1 個 CSS 像素 = 幾個畫布像素

function stickerGeom(s, W, H) {
  const sz = stickerSize(s, W);
  const hw = sz.w / 2, hh = sz.h / 2, cos = Math.cos(s.rot), sin = Math.sin(s.rot);
  const cx = s.cx * W, cy = s.cy * H;
  const at = (lx, ly) => ({ x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos });
  return { cx, cy, hw, hh, cos, sin, at, del: at(-hw, -hh), rot: at(hw, hh) };
}
function hitSticker(s, p, W, H, tol) {
  const g = stickerGeom(s, W, H);
  const dx = p.x - g.cx, dy = p.y - g.cy;
  const lx = dx * g.cos + dy * g.sin, ly = -dx * g.sin + dy * g.cos;
  return Math.abs(lx) <= g.hw + tol && Math.abs(ly) <= g.hh + tol;
}
function textBox(W, H) {
  return wmLayout(measureCtx, W, H, T());
}
// 文字選取框左上角的刪除鈕位置
function textDelPos(L, k) { const pad = 6 * k; return { x: L.cx - L.boxW / 2 - pad, y: L.cy - L.boxH / 2 - pad }; }
function drawDelBtn(ctx, x, y, r, k) {
  ctx.fillStyle = '#EB5757'; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2 * k; ctx.lineCap = 'round';
  const q = r * 0.4;
  ctx.beginPath(); ctx.moveTo(x - q, y - q); ctx.lineTo(x + q, y + q); ctx.moveTo(x + q, y - q); ctx.lineTo(x - q, y + q); ctx.stroke();
}
// 刪掉選中的這一串字（只剩一串時就清空它）
function deleteText() {
  const it = state.items[state.cur];
  if (!it) return;
  if (it.texts.length > 1) {
    it.texts.splice(it.texts.indexOf(it.t), 1);
    it.t = it.texts[it.texts.length - 1];
  } else it.t.text = '';
  controlsFor = null;
  state.sel = null;
  onSettingChange();
}
// 新增一串字：沿用目前的樣式，放在照片中間（空白沒打字的先收掉）
function addText() {
  const it = state.items[state.cur];
  if (!it || state.busy) return;
  it.texts = it.texts.filter(t => (t.text || '').trim());
  const t = Object.assign({}, it.t, { text: '', pos: 'custom', cx: 0.5, cy: 0.5 });
  it.texts.push(t);
  it.t = t;
  state.sel = { type: 'text' };
  state.tab = 'text';
  controlsFor = null;
  render();
  $('#text').focus();
}
// 選一串字來編輯
function selectText(it, t) {
  if (it.t !== t) {
    it.texts = it.texts.filter(x => x === t || (x.text || '').trim());   // 沒打字的空白那串收掉
    it.t = t;
    controlsFor = null;
  }
  state.sel = { type: 'text' };
  state.tab = 'text';
}
// 照片上這個點碰到哪一串字（上面的先）
function hitTextAt(it, p, W, H, tol, k) {
  for (let i = it.texts.length - 1; i >= 0; i--) {
    const L = wmLayout(measureCtx, W, H, it.texts[i]);
    if (L && Math.abs(p.x - L.cx) <= L.boxW / 2 + tol * 1.5 && Math.abs(p.y - L.cy) <= Math.max(L.boxH / 2, 22 * k) + tol) return it.texts[i];
  }
  return null;
}
// 輸入框右邊的「＋ 新增文字」：這串打了字才能按
function renderAddText(cur) {
  $('#addText').disabled = state.busy || !cur || !(cur.t.text || '').trim();
}

function drawPreview() {
  const it = state.items[state.cur];
  if (!it || !it.prev) {
    cv.width = 300; cv.height = 200;
    const ctx = ctx2d(cv);
    ctx.fillStyle = '#F5F5F7'; ctx.fillRect(0, 0, 300, 200);
    ctx.fillStyle = '#6E6E73'; ctx.font = `15px ${SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(it && it.error ? it.error : '', 150, 100);
    return;
  }
  if (cv.width !== it.prev.width || cv.height !== it.prev.height) { cv.width = it.prev.width; cv.height = it.prev.height; }
  const W = cv.width, H = cv.height;
  const ctx = ctx2d(cv);
  ctx.drawImage(viewOf(it), 0, 0);
  drawStickers(ctx, W, H, it.stickers);
  for (const t of it.texts) drawWatermark(ctx, W, H, t);
  if (state.sel && !state.busy) drawSelection(ctx, it, W, H);
}

function drawSelection(ctx, it, W, H) {
  const k = cssScale();
  ctx.save();
  ctx.lineWidth = 1.5 * k;
  const dashed = path => {
    ctx.setLineDash([]); ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 3 * k; path(); ctx.stroke();
    ctx.setLineDash([6 * k, 4 * k]); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5 * k; path(); ctx.stroke();
  };
  if (state.sel.type === 'text') {
    const L = textBox(W, H);
    if (L) {
      const pad = 6 * k;
      dashed(() => { ctx.beginPath(); ctx.rect(L.cx - L.boxW / 2 - pad, L.cy - L.boxH / 2 - pad, L.boxW + 2 * pad, L.boxH + 2 * pad); });
      ctx.setLineDash([]);
      const d = textDelPos(L, k);
      drawDelBtn(ctx, d.x, d.y, 13 * k, k);   // 左上：刪除文字
    }
  } else {
    const s = it.stickers.find(x => x.id === state.sel.id);
    if (s) {
      const g = stickerGeom(s, W, H);
      dashed(() => { ctx.beginPath(); const a = g.at(-g.hw, -g.hh), b = g.at(g.hw, -g.hh), c = g.at(g.hw, g.hh), d = g.at(-g.hw, g.hh); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath(); });
      ctx.setLineDash([]);
      const r = 13 * k;
      // 左上：刪除
      drawDelBtn(ctx, g.del.x, g.del.y, r, k);
      // 右下：旋轉＋縮放
      ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(g.rot.x, g.rot.y, r, 0, 7); ctx.fill();
      ctx.strokeStyle = '#1D1D1F'; ctx.lineWidth = 2 * k;
      ctx.beginPath(); ctx.arc(g.rot.x, g.rot.y, r * 0.48, -Math.PI * 0.9, Math.PI * 0.55); ctx.stroke();
      const ea = Math.PI * 0.55, ex = g.rot.x + Math.cos(ea) * r * 0.48, ey = g.rot.y + Math.sin(ea) * r * 0.48;
      ctx.beginPath(); ctx.moveTo(ex - r * 0.32, ey - r * 0.05); ctx.lineTo(ex, ey); ctx.lineTo(ex + r * 0.05, ey - r * 0.34); ctx.stroke();
    }
  }
  ctx.restore();
}

const BODY_H = 214;     // 面板內容區的一般高度（含縮圖列；2026/12/14 使用者選「方案 1」從 250＋縮圖列調矮，照片變大）
const MIN_PHOTO = 120;  // 面板拉到最高時，照片區至少留這麼高（從左上「1 / 3」下面算起）
// 面板最高一段：剛好讓「文字」分頁的選項全部看得到（下面不留多餘空白）；螢幕太小時，最多到照片只剩一小塊
let textNaturalH = 340;   // 文字分頁內容的實際高度（在畫面上量）
function measureTextNatural() {
  const pn = $('[data-panel=text]');
  if ($('#work').hidden || pn.hidden) return;
  textNaturalH = $('#thumbs').offsetHeight + $('.tabs').offsetHeight + pn.offsetHeight + ($('#bar').hidden ? 0 : $('#bar').offsetHeight);   // 拉到最高：縮圖、文字選項＋完成編輯按鈕都看得到
}
function screenMaxBodyH() {
  const top = $('.topbar').getBoundingClientRect().bottom + MIN_PHOTO;
  const kb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--kb')) || 0;
  return Math.round(fullH() - kb - top - $('#sheetHd').offsetHeight);
}
function maxBodyH() {
  measureTextNatural();
  return Math.max(BODY_H, Math.min(textNaturalH, screenMaxBodyH()));
}
let bodyH = BODY_H;
let rafPending = false;
function schedulePreview() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; drawPreview(); });
}

const pointers = new Map();
let gesture = null;

function canvasPoint(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height, cx: e.clientX, cy: e.clientY };
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const distC = (a, b) => Math.hypot(a.cx - b.cx, a.cy - b.cy);
const ROT_SNAP = 4 * Math.PI / 180;
function snapRot(a) {
  const q = Math.PI / 2, n = Math.round(a / q);
  return Math.abs(a - n * q) < ROT_SNAP ? n * q : a;   // 接近 0°／90°／180° 時自動對齊
}

// 編輯照片／影片畫布縮放（與預覽頁一致：兩指 1×～6× 縮放、放大後單指拖曳移動、雙擊放大／還原；不影響實際輸出尺寸）
const stageView = { scale: 1, tx: 0, ty: 0 };
let stageZoomItemId = null, stageLastTap = 0;
function applyStageZoom() {
  applyZoomView(stageView, cv, $('#stage'), cv.offsetWidth, cv.offsetHeight);
  const meta = $('#stageZoomMeta');
  if (meta) {
    meta.hidden = stageView.scale <= 1.04;
    if (!meta.hidden) meta.textContent = `${stageView.scale.toFixed(1)}×`;
  }
}
function resetStageZoom() { stageView.scale = 1; stageView.tx = 0; stageView.ty = 0; applyStageZoom(); }
function stageMidRel(a, b) {
  const sr = $('#stage').getBoundingClientRect();
  return { x: (a.cx + b.cx) / 2 - (sr.left + sr.width / 2), y: (a.cy + b.cy) / 2 - (sr.top + sr.height / 2) };
}

function changed() {
  const it = state.items[state.cur];
  if (it && (it.result || state.pending)) { invalidate(); render(); }
  if (gesture) gesture.changed = true;
  schedulePreview();
}

function startPinch(it) {
  const [p1, p2] = [...pointers.values()];
  const W = cv.width, H = cv.height;
  let target = state.sel;
  if (!target) {
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const s = [...it.stickers].reverse().find(s => hitSticker(s, mid, W, H, 20 * cssScale()));
    if (s) target = state.sel = { type: 'sticker', id: s.id };
  }
  if (!target) {
    // 沒有選中文字／貼圖：兩指改為縮放與平移整個照片／影片畫面（跟預覽頁一致）
    gesture = {
      mode: 'stage-pinch',
      d0: Math.max(10, distC(p1, p2)),
      m0: stageMidRel(p1, p2),
      s0: stageView.scale, tx0: stageView.tx, ty0: stageView.ty,
    };
    return;
  }
  const g = { mode: 'pinch', target, d0: dist(p1, p2), a0: Math.atan2(p2.y - p1.y, p2.x - p1.x), m0: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, changed: false };
  if (target.type === 'sticker') {
    const s = it.stickers.find(x => x.id === target.id);
    if (!s) { gesture = null; return; }
    Object.assign(g, { s, w0: s.w, rot0: s.rot, cx0: s.cx, cy0: s.cy });
  } else {
    const L = textBox(W, H);
    if (!L) { gesture = null; return; }
    Object.assign(g, { size0: T().size, cx0: L.cx / W, cy0: L.cy / H });
  }
  gesture = g;
  schedulePreview();
}

// 這個點有沒有碰到可以編輯的東西（選中梗圖的圓點、文字、梗圖）
function hitAnything(p) {
  const it = state.items[state.cur];
  if (state.busy || !it || !it.prev) return false;
  const W = cv.width, H = cv.height, k = cssScale(), tol = 10 * k, hr = 22 * k;
  const sel = state.sel && state.sel.type === 'sticker' ? it.stickers.find(x => x.id === state.sel.id) : null;
  if (sel) { const g = stickerGeom(sel, W, H); if (dist(p, g.del) <= hr || dist(p, g.rot) <= hr) return true; }
  if (state.sel && state.sel.type === 'text') { const Lt = textBox(W, H); if (Lt && dist(p, textDelPos(Lt, k)) <= hr) return true; }
  if (hitTextAt(it, p, W, H, tol, k)) return true;
  return it.stickers.some(s => hitSticker(s, p, W, H, tol));
}
// 擋掉 iOS 預設的頁面捲動與縮放，讓拖曳物件與兩指縮放正常運作
let touchEditing = false;
cv.addEventListener('touchstart', e => {
  const t = e.touches[e.touches.length - 1];
  const p = canvasPoint(t);
  if (e.touches.length === 1) touchEditing = hitAnything(p) || stageView.scale > 1.01;
  else touchEditing = true;   // 兩指一律擋掉系統頁面縮放，交給物件或畫布縮放
  if (touchEditing) e.preventDefault();
}, { passive: false });
cv.addEventListener('touchmove', e => { if (touchEditing) e.preventDefault(); }, { passive: false });
cv.addEventListener('touchend', e => { if (!e.touches.length) touchEditing = false; });

cv.addEventListener('pointerdown', e => {
  const it = state.items[state.cur];
  if (state.busy || !it || !it.prev) return;
  try { cv.setPointerCapture(e.pointerId); } catch (err) {}
  const p = canvasPoint(e);
  pointers.set(e.pointerId, p);
  if (pointers.size === 2) { startPinch(it); return; }
  if (pointers.size > 2) return;
  const W = cv.width, H = cv.height, k = cssScale(), tol = 10 * k, hr = 22 * k;
  // 0. 選中的文字：左上刪除
  if (state.sel && state.sel.type === 'text') {
    const Lt = textBox(W, H);
    if (Lt && dist(p, textDelPos(Lt, k)) <= hr) { pointers.delete(e.pointerId); deleteText(); return; }
  }
  // 1. 選中的圖片：左上刪除、右下旋轉縮放
  if (state.sel && state.sel.type === 'sticker') {
    const s = it.stickers.find(x => x.id === state.sel.id);
    if (s) {
      const g = stickerGeom(s, W, H);
      if (dist(p, g.del) <= hr) { pointers.delete(e.pointerId); removeSticker(s.id); return; }
      if (dist(p, g.rot) <= hr) {
        gesture = { mode: 'rotate', s, a0: Math.atan2(p.y - g.cy, p.x - g.cx), d0: Math.max(1, Math.hypot(p.x - g.cx, p.y - g.cy)), w0: s.w, rot0: s.rot, changed: false };
        return;
      }
    }
  }
  // 2. 文字（在最上層；有好幾串時，點到哪串就選哪串）
  const ht = hitTextAt(it, p, W, H, tol, k);
  if (ht) {
    selectText(it, ht);
    const L = textBox(W, H);
    gesture = { mode: 'move', target: 'text', start: p, offX: p.x - L.cx, offY: p.y - L.cy, moved: false, changed: false };
    schedulePreview(); render();
    return;
  }
  // 3. 圖片（上面的先）
  for (let i = it.stickers.length - 1; i >= 0; i--) {
    const s = it.stickers[i];
    if (hitSticker(s, p, W, H, tol)) {
      const wasSelected = !!(state.sel && state.sel.type === 'sticker' && state.sel.id === s.id);
      it.stickers.splice(i, 1); it.stickers.push(s);   // 點到的移到最上面
      state.sel = { type: 'sticker', id: s.id };
      state.tab = s.sig ? 'sig' : s.isLib ? 'stk' : 'img';
      gesture = { mode: 'move', target: 'sticker', s, start: p, offX: p.x - s.cx * W, offY: p.y - s.cy * H, moved: false, changed: false, tapToCycle: wasSelected };
      schedulePreview(); render();
      return;
    }
  }
  // 4. 點到空白：取消選取；放大狀態下單指拖曳可移動畫面，雙擊可放大／還原
  const hadSel = !!state.sel;
  if (state.sel) { state.sel = null; render(); }
  if (stageView.scale > 1.01) {
    gesture = { mode: 'stage-pan', x0: e.clientX, y0: e.clientY, tx0: stageView.tx, ty0: stageView.ty, moved: false, hadSel };
  } else {
    gesture = { mode: 'stage-tap', x0: e.clientX, y0: e.clientY, moved: false, hadSel };
  }
});

cv.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  const p = canvasPoint(e);
  pointers.set(e.pointerId, p);
  if (!gesture) return;
  e.preventDefault();
  if (gesture.mode === 'stage-pinch') {
    if (pointers.size < 2) return;
    const [p1, p2] = [...pointers.values()];
    const g = gesture;
    const ns = clamp(g.s0 * (Math.max(10, distC(p1, p2)) / g.d0), 1, 6);
    const m = stageMidRel(p1, p2);
    const ratio = ns / g.s0;
    stageView.scale = ns;
    stageView.tx = m.x - (g.m0.x - g.tx0) * ratio;
    stageView.ty = m.y - (g.m0.y - g.ty0) * ratio;
    applyStageZoom();
    return;
  }
  if (gesture.mode === 'stage-pan') {
    const dx = e.clientX - gesture.x0, dy = e.clientY - gesture.y0;
    if (Math.hypot(dx, dy) > 4) gesture.moved = true;
    stageView.tx = gesture.tx0 + dx;
    stageView.ty = gesture.ty0 + dy;
    applyStageZoom();
    return;
  }
  if (gesture.mode === 'stage-tap') {
    if (Math.hypot(e.clientX - gesture.x0, e.clientY - gesture.y0) > 6) gesture.moved = true;
    return;
  }
  const W = cv.width, H = cv.height;
  if (gesture.mode === 'pinch') {
    if (pointers.size < 2) return;
    const [p1, p2] = [...pointers.values()];
    const g = gesture, d = dist(p1, p2), m = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const scale = d / Math.max(1, g.d0);
    if (g.target.type === 'sticker') {
      g.s.w = clamp(g.w0 * scale, 0.03, 4);
      g.s.rot = snapRot(g.rot0 + Math.atan2(p2.y - p1.y, p2.x - p1.x) - g.a0);
      g.s.cx = clamp(g.cx0 + (m.x - g.m0.x) / W, 0, 1);
      g.s.cy = clamp(g.cy0 + (m.y - g.m0.y) / H, 0, 1);
    } else {
      T().size = Math.round(clamp(g.size0 * scale, 2, 15) * 2) / 2;
      T().pos = 'custom';
      T().cx = clamp(g.cx0 + (m.x - g.m0.x) / W, 0, 1);
      T().cy = clamp(g.cy0 + (m.y - g.m0.y) / H, 0, 1);
      $('#size').value = T().size; syncOutputs();
    }
    changed();
  } else if (gesture.mode === 'rotate') {
    const g = gesture, s = g.s, cx = s.cx * W, cy = s.cy * H;
    s.rot = snapRot(g.rot0 + Math.atan2(p.y - cy, p.x - cx) - g.a0);
    s.w = clamp(g.w0 * Math.hypot(p.x - cx, p.y - cy) / g.d0, 0.03, 4);
    changed();
  } else if (gesture.mode === 'move') {
    const g = gesture;
    if (!g.moved && dist(p, g.start) < 4 * cssScale()) return;
    g.moved = true;
    if (g.target === 'sticker') {
      g.s.cx = clamp((p.x - g.offX) / W, 0, 1);
      g.s.cy = clamp((p.y - g.offY) / H, 0, 1);
    } else {
      T().pos = 'custom';
      T().cx = clamp((p.x - g.offX) / W, 0, 1);
      T().cy = clamp((p.y - g.offY) / H, 0, 1);
      syncOutputs();
    }
    changed();
  }
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size === 0) {
    const g = gesture;
    gesture = null;
    if (g && g.changed) { saveSettings(); invalidate(); render(); }
    else if (g && g.mode === 'move' && g.target === 'sticker' && g.tapToCycle && !g.moved) cycleShape(g.s);
    else if (g && (g.mode === 'stage-tap' || g.mode === 'stage-pan') && !g.moved && !g.hadSel) {
      const now = Date.now();
      if (now - stageLastTap < 300) {
        stageLastTap = 0;
        if (stageView.scale > 1.05) resetStageZoom();
        else { stageView.scale = 2.5; stageView.tx = 0; stageView.ty = 0; applyStageZoom(); }
      } else stageLastTap = now;
    }
  }
}
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', endPointer);
window.addEventListener('resize', () => { if (bodyH > BODY_H) setBodyH(Math.min(bodyH, maxBodyH()), true); schedulePreview(); });

/* ---------- 套用到其他張：把這張的文字（和圖片）複製過去，之後每張還是各自獨立 ---------- */
const hasText = it => !!(it && it.texts.some(t => (t.text || '').trim()));
// 把 src 的編輯複製到 dst：預設整包套用（文字、簽名、圖片、貼紙一起換成 src 的）
function copyEdit(src, dst, withStickers = true) {
  const nonEmpty = src.texts.filter(t => (t.text || '').trim());
  if (nonEmpty.length) {   // 所有文字一起複製（每串各自一份，之後各改各的）
    dst.texts = nonEmpty.map(t => Object.assign({}, t));
    const i = nonEmpty.indexOf(src.t);
    dst.t = dst.texts[i >= 0 ? i : dst.texts.length - 1];
  } else if (withStickers) {
    dst.t = newTextSettings();
    dst.texts = [dst.t];
  }
  if (withStickers) {
    // 圖片／簽名／貼紙大小照「短邊的比例」換算，直的、橫的照片看起來一樣大
    const srcShort = Math.min(src.w, src.h) || 1, short = Math.min(dst.w, dst.h) || 1;
    dst.stickers = src.stickers.map(st => Object.assign({}, st, { thumb: null, _r: null, id: nextId++, w: st.w * src.w / srcShort * short / (dst.w || 1) }));
    if (dst.kind !== 'video') dst.filter = src.filter ? Object.assign({}, src.filter) : null;   // 濾鏡一起帶過去（影片不套）
  }
  dst.result = null;
  drawThumb(dst);
}
const canCopy = (src, withStickers = true) => withStickers ? (hasText(src) || src.stickers.length > 0 || hasFilter(src)) : hasText(src);

// 把這張的編輯套用到其他張
function applyToOthers(withStickers = true) {
  const src = state.items[state.cur];
  if (!src || !canCopy(src, withStickers)) return;
  let n = 0;
  for (const it of state.items) {
    if (it === src || it.error) continue;
    copyEdit(src, it, withStickers);
    n++;
  }
  resetPending();
  render();
  const ou = unitOf(state.items.filter(it => it !== src && !it.error));
  toast(`已套用到其他 ${n} ${ou}，每${ou}還是可以各自調整`);
}

// 從其他張拿編輯過來，套用到這張
function pullFrom(withStickers = true) {
  const dst = state.items[state.cur];
  const src = state.items.find(it => it.id === state.pullFrom);
  if (!dst || !src || src === dst || !canCopy(src, withStickers)) return;
  copyEdit(src, dst, withStickers);
  controlsFor = null;   // 輸入框、滑桿換成新的設定
  state.sel = null;
  resetPending();
  render();
  toast(`已把第 ${state.items.indexOf(src) + 1} ${unitOne(src)}的編輯套用到這${unitOne(dst)}`);
}

/* ---------- 設定 ---------- */
function onSettingChange() {
  saveSettings();
  syncOutputs();
  invalidate();
  render();
}

function setRangeFill(el) { el.style.setProperty('--p', `${(el.value - el.min) / (el.max - el.min) * 100}%`); }
function syncOutputs() {
  $('#sizeOut').textContent = String(T().size).padStart(2, '0');
  $('#opacityOut').textContent = `${T().opacity}%`;
  setRangeFill($('#size')); setRangeFill($('#opacity'));
  syncSwatches($('#swatches'), COLORS, T().color);
  document.querySelectorAll('.chip[data-s]').forEach(b => b.classList.toggle('on', b.dataset.s === T().style));
}

// 換到別張照片時，把那張的設定放進輸入框和滑桿
let controlsFor = null;
function loadControls() {
  const t = T();
  $('#text').value = t.text;
  $('#size').value = t.size;
  $('#opacity').value = t.opacity;
  $('#shadow').checked = t.shadow;
  syncOutputs();
}

function buildControls() {
  const chips = $('#styles');
  for (const st of STYLES) {
    const b = document.createElement('button');
    b.className = `chip st-${st.id}`; b.dataset.s = st.id;
    b.textContent = st.name;
    b.addEventListener('click', () => { T().style = st.id; onSettingChange(); });
    chips.appendChild(b);
  }
  buildSwatches($('#swatches'), COLORS, T().color, c => { T().color = c; onSettingChange(); });
  $('#text').addEventListener('input', e => { T().text = e.target.value; onSettingChange(); });
  $('#text').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('#size').addEventListener('input', e => { T().size = +e.target.value; onSettingChange(); });
  $('#opacity').addEventListener('input', e => { T().opacity = +e.target.value; onSettingChange(); });
  $('#shadow').addEventListener('change', e => { T().shadow = e.target.checked; onSettingChange(); });
  loadControls();
}

function pick() {
  if (state.busy) return;
  $('#file').click();
  // 選照片選單開著的時候，先在背景把讀影片的程式載好（選了影片就不用再等它載入）
  setTimeout(() => { loadMB().catch(() => {}); }, 300);
}

// 首頁「編輯照片或影片」：直接進編輯頁（一開始是空的），在裡面再加照片或影片
function enterEditor() {
  if (state.busy) return;
  state.editing = true;
  state.tab = 'text';
  setBodyH(BODY_H, false);
  render();
}
$('#pick').addEventListener('click', enterEditor);
/* 大片可以點的區域（空的編輯頁中間那一塊、拼貼的空格子）：鋪滿一顆一顆小的透明按鈕。
   iPhone（iOS 26）跳出「照片圖庫／拍照／選擇檔案」選單時，會把「被點到的那個元件」變成一個圓當作選單的起點；
   元件很大（整張畫布、整塊大按鈕）就會出現一個大圓（2026/12/02 使用者截圖）。小按鈕（縮圖列的＋）不會。
   所以點到的一定要是小按鈕：整塊鋪滿小按鈕，點哪裡都點得到，又不會有大圓。 */
function fillTiles(box, w, h, label, onTap) {
  const sig = `${Math.round(w)}x${Math.round(h)}`;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.textContent = '';
  const cols = Math.max(1, Math.round(w / 48)), rows = Math.max(1, Math.round(h / 48));
  box.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  box.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  for (let i = 0; i < cols * rows; i++) {
    const b = document.createElement('button');
    b.className = 'tile'; b.setAttribute('aria-label', label);
    if (i) b.tabIndex = -1;
    b.addEventListener('click', () => onTap(b));
    box.appendChild(b);
  }
}
function renderStageTiles() {
  const r = $('#stageAdd').getBoundingClientRect();
  if (r.width > 10) fillTiles($('#stageTiles'), r.width, r.height, '加入照片或影片', pick);
}
$('#file').addEventListener('change', async e => {
  await addFiles(e.target.files);
  e.target.value = '';   // 同一張照片可以再選一次
});
$('#addText').addEventListener('click', addText);
$('#addSticker').addEventListener('click', () => { if (!state.busy) $('#stickerFile').click(); });
$('#stickerFile').addEventListener('change', async e => {
  await addStickers(e.target.files);
  e.target.value = '';
});
$('#imgOpacity').addEventListener('input', e => setLayerOpacity('img', +e.target.value));
$('#stkOpacity').addEventListener('input', e => setLayerOpacity('stk', +e.target.value));
// 濾鏡分頁：「原圖」＋每個濾鏡一顆選項，下面是強度
function renderFilterTab(cur) {
  const ok = !!(cur && cur.prev && cur.kind !== 'video') && !state.busy;
  const id = hasFilter(cur) || (cur && cur.filter && FILTERS[cur.filter.id]) ? cur.filter.id : '';
  document.querySelectorAll('#fltList .chip').forEach(b => { b.classList.toggle('on', b.dataset.f === id); b.disabled = !ok; });
  const r = $('#fltStrength'), v = id ? cur.filter.strength : 100;
  r.disabled = !ok || !id;
  r.value = v; setRangeFill(r);
  $('#fltStrengthOut').textContent = `${v}%`;
  $('#fltNote').hidden = !(cur && cur.kind === 'video');
}
function setFilter(patch) {
  const it = state.items[state.cur];
  if (!it || !it.prev || it.kind === 'video' || state.busy) return;
  if ('id' in patch && !patch.id) it.filter = null;
  else it.filter = Object.assign({ id: (it.filter && it.filter.id) || Object.keys(FILTERS)[0], strength: (it.filter && it.filter.strength) || 100 }, patch);
  invalidate();
  render();
}
(() => {
  const box = $('#fltList');
  for (const [id, name] of [['', '原圖'], ...Object.entries(FILTERS).map(([k, f]) => [k, f.name])]) {
    const b = document.createElement('button');
    b.className = 'chip'; b.dataset.f = id; b.textContent = name;
    b.addEventListener('click', () => setFilter({ id }));
    box.appendChild(b);
  }
  $('#fltStrength').addEventListener('input', e => setFilter({ strength: +e.target.value }));
})();
// 清除：只把這張的文字、簽名和圖片拿掉（照片本身還在），先確認
async function clearCurrentEdit() {
  const it = state.items[state.cur];
  if (state.busy || !it || !hasContent(it)) return;
  const u = unitOne(it);
  if (!await ask({ t: `清除這${u}的編輯？`, d: `文字、簽名、圖片和濾鏡會從這${u}拿掉，${it.kind === 'video' ? '影片' : '照片'}本身還在。`, ok: '清除', danger: true })) return;
  pauseVideo();
  it.t = Object.assign({}, it.t, { text: '', pos: DEFAULTS.pos, cx: DEFAULTS.cx, cy: DEFAULTS.cy });
  it.texts = [it.t];
  it.stickers = [];
  it.filter = null;
  it.result = null;
  drawThumb(it);
  state.sel = null;
  controlsFor = null;   // 輸入框跟著清空
  resetPending();
  render();
  toastDone('已清除');
}
$('#clear').addEventListener('click', clearCurrentEdit);
// 首頁：回到最開始的畫面（選好的照片和影片會移除），先確認
function goHome() {
  if (state.busy) return;
  if (state.items.length) { $('#confirm').hidden = false; return; }
  state.editing = false;   // 編輯頁是空的：直接回首頁，不用問
  showPage('main');
}
$('#home').addEventListener('click', goHome);
$('#confirmOk').addEventListener('click', () => { $('#confirm').hidden = true; clearAll(); if (state.page !== 'main') showPage('main'); });
$('#confirmCancel').addEventListener('click', () => { $('#confirm').hidden = true; });
$('#confirm').addEventListener('click', e => { if (e.target.id === 'confirm') $('#confirm').hidden = true; });
$('#applyAll').addEventListener('click', () => applyToOthers(true));
$('#pullAll').addEventListener('click', () => pullFrom(true));
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => { state.tab = t.dataset.tab; render(); $('#sheetBody').scrollTop = 0; }));   // 換分頁後回到最上面

/* ---------- 面板：跟著手指拉（往下收起看完整照片、往上打開），放開後順順地滑到定位 ----------
   內容區固定高度（BODY_H），不管哪個分頁照片都一樣大；文字分頁放不下的選項在裡面上下滑。 */
function setBodyH(h, animate) {
  const sheet = $('#sheet');
  bodyH = h;
  document.body.classList.toggle('sheet-drag', !animate);
  sheet.style.setProperty('--bodyH', `${h}px`);
  sheet.classList.toggle('collapsed', h < 1);
  updateSheetH();
  if (animate) schedulePreview();
}
function setCollapsed(on) { setBodyH(on ? 0 : BODY_H, true); }
let sheetDragged = 0;
$('#grab').addEventListener('click', () => { if (Date.now() - sheetDragged < 400) return; setCollapsed(bodyH > BODY_H / 2); });   // 點一下：收起 ↔ 一般高度
(() => {
  const hd = $('#sheetHd');
  let start = null;   // { x, y, h, id }
  let dragging = false, lastY = 0, lastT = 0, vel = 0;
  hd.addEventListener('pointerdown', e => {
    if (state.busy) return;
    start = { x: e.clientX, y: e.clientY, h: bodyH, id: e.pointerId };
    dragging = false; lastY = e.clientY; lastT = performance.now(); vel = 0;
  });
  hd.addEventListener('pointermove', e => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.y, dx = e.clientX - start.x;
    if (!dragging) {
      if (Math.abs(dy) < 6 || Math.abs(dy) < Math.abs(dx)) return;   // 左右滑是在捲縮圖
      dragging = true;
      try { hd.setPointerCapture(e.pointerId); } catch (err) {}   // 確定是上下拉才抓住手指（不然點縮圖會點不到）
    }
    e.preventDefault();
    let h = start.h - dy;
    const max = maxBodyH();
    if (h > max) h = max + Math.min(28, (h - max) * 0.25);   // 超過最高會有一點彈性
    if (h < 0) h = 0;
    setBodyH(h, false);
    const now = performance.now(), dt = Math.max(1, now - lastT);
    vel = 0.7 * vel + 0.3 * ((e.clientY - lastY) / dt);   // 速度（像素／毫秒，往下是正）
    lastY = e.clientY; lastT = now;
  });
  const end = e => {
    if (!start || (e && e.pointerId !== start.id)) return;
    const wasDragging = dragging;
    start = null; dragging = false;
    if (!wasDragging) return;
    sheetDragged = Date.now();
    // 三段：收起（0）、一般（BODY_H）、拉高（最高）。甩得快就往甩的方向跳一段，不然停在最近的一段
    const stops = [...new Set([0, BODY_H, maxBodyH()])].sort((a, b) => a - b);
    let target;
    if (vel > 0.35) target = [...stops].reverse().find(v => v < bodyH - 4) ?? 0;
    else if (vel < -0.35) target = stops.find(v => v > bodyH + 4) ?? stops[stops.length - 1];
    else target = stops.reduce((a, b) => (Math.abs(b - bodyH) < Math.abs(a - bodyH) ? b : a));
    setBodyH(target, true);
  };
  hd.addEventListener('pointerup', end);
  hd.addEventListener('pointercancel', end);
})();
// 儲存列等高度變了 → 重算照片區
const sheetRO = new ResizeObserver(() => { updateSheetH(); });
sheetRO.observe($('#sheet'));
// iPhone 鍵盤跳出來時，面板跟著往上移，不會被鍵盤蓋住
let kbNow = 0;
if (window.visualViewport) {
  const vv = window.visualViewport;
  const onVV = () => {
    // 鍵盤蓋住多少（從 body 最底下算起）。用 pageTop 是因為區塊都是 absolute（跟著頁面，不是跟著視窗）
    const full = fullH();
    const up = full - vv.height > 80;
    kbNow = up ? Math.max(0, full - vv.pageTop - vv.height) : 0;
    if (!up && (window.scrollY || vv.pageTop)) window.scrollTo(0, 0);   // 鍵盤收起來：頁面不該停在捲動過的位置
    document.documentElement.style.setProperty('--kb', `${Math.round(kbNow)}px`);
    updateSheetH();
  };
  vv.addEventListener('resize', onVV); vv.addEventListener('scroll', onVV);
}
/* iPhone 主畫面 App 的「下面空一條」：
   實測（2026/12/02 使用者的 iPhone，iOS 26）：螢幕高 874；App 一打開網頁高度是 874，不到一秒就變成 812，少的 62 剛好是狀態列的高度。
   iOS 把網頁高度算短了，position:fixed 的東西只能排在 812 裡面，下面空一條。要 iOS 重算（改 viewport、重排…）都沒用。
   做法：整頁高度直接定成螢幕的高度（boot.js 的 __fullHeight → CSS --fullh），所有區塊用 absolute 排在 body 裡，就能排到螢幕最底下。
   一打開就定好（boot.js 在 <head> 最先執行），不用等 iOS 變矮才補，所以不會慢、也不會跳。 */
let fullPx = 0;                          // 定下來的整頁高度（0＝沒有特別定，照瀏覽器的）
const H0 = window.innerHeight;          // 一打開時的網頁高度（找問題用）
// 整個版面的高度（body；iPhone 主畫面 App 就是整個螢幕）。版面計算一律用這個，不要用 window.innerHeight
function fullH() { return document.body.clientHeight || window.innerHeight; }
function checkViewport() {
  const h = window.__fullHeight ? window.__fullHeight() : 0;
  if (h !== fullPx) {
    fullPx = h;
    updateSheetH();
    if (typeof schedulePreview === 'function') schedulePreview();
    window.dispatchEvent(new Event('resize'));   // 讓畫簽名的畫紙等跟著重算（下面的 resize 監聽會再進來一次，但高度沒變就不會再做）
  }
  if (!kbNow && window.scrollY) window.scrollTo(0, 0);
}
function recheckViewport() { checkViewport(); setTimeout(checkViewport, 300); }
// 轉向、切回 App、選完照片：重新確認一次
window.addEventListener('pageshow', recheckViewport);
window.addEventListener('focus', recheckViewport);
window.addEventListener('resize', checkViewport);
window.addEventListener('scroll', () => { if (!kbNow && window.scrollY) window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recheckViewport(); });
for (const id of ['#file', '#stickerFile']) { $(id).addEventListener('change', recheckViewport); $(id).addEventListener('cancel', recheckViewport); }
window.addEventListener('orientationchange', () => setTimeout(recheckViewport, 300));
checkViewport();

// （找問題用）連點「1 / 3」五下：顯示畫面高度的數字
(() => {
  let n = 0, t0 = 0;
  $('#counter').addEventListener('click', () => {
    const now = Date.now(); n = now - t0 < 600 ? n + 1 : 1; t0 = now;
    if (n < 5) return;
    n = 0;
    const vv = window.visualViewport;
    const bb = document.body.getBoundingClientRect(), sb = $('#sheet').getBoundingClientRect();
    const txt = `螢幕 ${screen.width}×${screen.height}｜網頁 ${innerWidth}×${innerHeight}｜一打開 ${H0}｜看得到 ${vv ? Math.round(vv.height) : '-'}｜版面 ${fullPx || '自動'}／${Math.round(fullH())}｜body ${Math.round(bb.top)}～${Math.round(bb.bottom)}｜面板底 ${Math.round(sb.bottom)}｜捲 ${Math.round(window.scrollY)}｜鍵盤 ${Math.round(kbNow)}｜版本 ${APP_VER}`;
    if (typeof ask === 'function') ask({ t: '畫面數字', d: txt, ok: '好', cancel: '關閉' });
    else toast(txt, 8000);
  });
})();
$('#saveOne').addEventListener('click', () => save('one'));
$('#saveAll').addEventListener('click', () => save('all'));
$('#go').addEventListener('click', () => { if (state.pending) shareFiles(state.pending.map(it => it.result).filter(Boolean)); });
buildControls();
setBodyH(BODY_H, false);
render();

// 給自動測試用（不會連到任何地方）
window.__wm = {
  addFiles, addStickers, processAll, save, state, get settings() { return T(); }, get defaults() { return S; }, drawWatermark, wmLayout, readExif, readMeta, P3_OK,
  setStripPixels: n => { STRIP = n; }, enterEditor, checkViewport, fullH, get fullPx() { return fullPx; }, deleteText, addText, onSettingChange, render, applyToOthers, pullFrom, renderFull, seekPreview: (t) => { const it = state.items[state.cur]; if (it && it.kind === 'video') { it.v.t = t; return seekPreview(it, t); } }, reloadControls: () => loadControls(), cycleShape, removeSticker, stageView, resetStageZoom,
};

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
  if (state.items.length || state.busy || state.page !== 'main') state.pendingReload = true;   // 正在編輯或畫簽名：先不換
  else location.reload();
}
checkNewVersion();
setInterval(checkNewVersion, 30 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNewVersion(); });
