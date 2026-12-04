'use strict';
// 獨立實驗頁「閃光 G7X2」：100% 本機 AI 人像分割（MediaPipe Selfie Segmentation，不上傳、可離線）
// ＋ 依實拍對照圖反推的「人像閃光補光＋冷白奶油肌＋陰影白衣去藍偏＋背景保護壓暗」公式。
// 完全不改動原本編輯頁；原尺寸分段輸出（保留 Display P3 與拍攝日期、移除 GPS）。

const g7x = {
  file: null, prev: null, mask: null, maskW: 0, maskH: 0, glow: null, out: null,
  strength: 75, showOrig: false, busy: false, result: null, hasPerson: false,
};
let G7X_SEG = null, G7X_SEG_PROM = null;

async function loadG7xSegmenter() {
  if (G7X_SEG) return G7X_SEG;
  if (G7X_SEG_PROM) return G7X_SEG_PROM;
  G7X_SEG_PROM = (async () => {
    const mp = await import('./vendor/mp/vision_bundle.mjs');
    const vision = await mp.FilesetResolver.forVisionTasks('./vendor/mp/wasm');
    const seg = await mp.ImageSegmenter.createFromOptions(vision, {
      baseOptions: { modelAssetPath: './vendor/mp/selfie_segmenter.tflite' },
      runningMode: 'IMAGE',
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
    G7X_SEG = seg;
    return seg;
  })();
  try { return await G7X_SEG_PROM; } catch (e) { G7X_SEG_PROM = null; throw e; }
}

function g7xFree() {
  freeCanvas(g7x.prev); g7x.prev = null;
  freeCanvas(g7x.glow); g7x.glow = null;
  freeCanvas(g7x.out); g7x.out = null;
  g7x.file = null; g7x.mask = null; g7x.maskW = 0; g7x.maskH = 0;
  g7x.result = null; g7x.showOrig = false; g7x.hasPerson = false;
}

// 取得柔邊人像遮罩（Float32Array 0..1，1＝人物、0＝背景），輕微羽化邊緣避免髮絲／手指生硬白邊
async function g7xComputeMask(srcCanvas) {
  const seg = await loadG7xSegmenter();
  const res = seg.segment(srcCanvas);
  const cm = res.confidenceMasks && (res.confidenceMasks[0] || res.confidenceMasks[1]);
  if (!cm) { if (res.close) res.close(); return null; }
  const mw = cm.width, mh = cm.height;
  const raw = new Float32Array(cm.getAsFloat32Array());
  if (res.close) res.close();
  // 確認人物比例，若畫面幾乎沒有人像（< 1.5%）則回傳 null 改走柔和全域補光
  let sum = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i] > 0.35) sum++;
  if (sum / raw.length < 0.015) return null;
  // 2px 水平＋垂直柔化羽化，讓人物與背景交界自然過渡
  const tmp = new Float32Array(raw.length);
  const out = new Float32Array(raw.length);
  const rad = 2, span = rad * 2 + 1;
  for (let y = 0; y < mh; y++) {
    const row = y * mw;
    for (let x = 0; x < mw; x++) {
      let a = 0;
      for (let dx = -rad; dx <= rad; dx++) a += raw[row + Math.max(0, Math.min(mw - 1, x + dx))];
      tmp[row + x] = a / span;
    }
  }
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      let a = 0;
      for (let dy = -rad; dy <= rad; dy++) a += tmp[Math.max(0, Math.min(mh - 1, y + dy)) * mw + x];
      // 稍微拉陡 S 曲線讓主體紮實（0.25 以下當背景、0.75 以上滿補光）
      const v = a / span;
      out[y * mw + x] = clamp((v - 0.15) / 0.70, 0, 1);
    }
  }
  return { data: out, w: mw, h: mh };
}

function g7xSoftHi(v) {
  if (v <= 0.78) return v < 0 ? 0 : v;
  const t = (v - 0.78) / 0.22;
  return 0.78 + 0.22 * (t / (1 + t * 0.90));
}

// 雙線性取樣人像遮罩（任何原圖尺寸都能平滑對齊，分段輸出無接縫）
function g7xSampleMask(mask, mw, mh, fx, fy) {
  const gx = clamp(fx, 0, 1) * (mw - 1);
  const gy = clamp(fy, 0, 1) * (mh - 1);
  const x0 = gx | 0, y0 = gy | 0;
  const x1 = Math.min(mw - 1, x0 + 1), y1 = Math.min(mh - 1, y0 + 1);
  const tx = gx - x0, ty = gy - y0;
  const r0 = y0 * mw, r1 = y1 * mw;
  const a = mask[r0 + x0] * (1 - tx) + mask[r0 + x1] * tx;
  const b = mask[r1 + x0] * (1 - tx) + mask[r1 + x1] * tx;
  return a * (1 - ty) + b * ty;
}

// 依實拍三組對照反推的人像閃光補光公式
function g7xApplyStrip(ctx, W, H, y0, h, strength, maskObj, colorSpace) {
  const s = clamp((strength || 0) / 100, 0, 1);
  if (s <= 0) return;
  const im = ctx.getImageData(0, 0, W, h, { colorSpace });
  const d = im.data;
  const invW = 1 / W, invH = 1 / H;
  const hasM = !!(maskObj && maskObj.data);
  const md = hasM ? maskObj.data : null, mw = hasM ? maskObj.w : 0, mh = hasM ? maskObj.h : 0;

  for (let row = 0; row < h; row++) {
    const fy = (y0 + row) * invH;
    const rowOff = row * W * 4;
    for (let x = 0; x < W; x++) {
      const fx = x * invW;
      // 有人像遮罩用精準 AI 遮罩；若畫面無人像則退回柔和中心補光
      const m = hasM ? g7xSampleMask(md, mw, mh, fx, fy) : Math.exp(-((fx - 0.5) * (fx - 0.5) + (fy - 0.48) * (fy - 0.48)) * 3.0) * 0.55;
      const o = rowOff + x * 4;
      let r = d[o] / 255, g = d[o + 1] / 255, b = d[o + 2] / 255;
      const lum0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      // 1. 人物前景強力閃光補光（陰影膚色／衣服大幅提亮，深黑頭髮與黑褲保住深沉不泛灰，高光柔順保護不爆）
      const fm = s * m;
      if (fm > 0.001) {
        const darkKeep = clamp((lum0 - 0.06) / 0.15, 0.18, 1);
        const gain = 1 + fm * darkKeep * (1.32 * (1 - lum0 * 0.72));
        const baseLift = fm * darkKeep * 0.036 * (1 - lum0) * (1 - lum0);
        r = r * gain + baseLift;
        g = g * gain + baseLift;
        b = b * gain + baseLift;

        // 陰影白衣去藍灰偏色（戶外陰影中 b > r，閃光燈將色溫拉回乾淨柔白）
        if (b > r) {
          const avg = (r + g + b) / 3;
          const coolExcess = Math.min(0.18, b - r);
          const neut = fm * 0.52 * clamp(coolExcess * 6.0, 0, 1);
          r += (avg - r) * neut * 0.65;
          b -= (b - avg) * neut * 0.85;
        }

        // 膚色冷白微粉奶油肌（去蠟黃、微提紅潤與通透冷白）
        const lum1 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const skinW = clamp((r - b) * 3.2, 0, 1) * clamp((r - g) * 4.5 + 0.35, 0, 1) * clamp(1 - Math.abs(lum1 - 0.54) * 1.85, 0, 1);
        if (skinW > 0) {
          const sw = fm * skinW;
          r += 0.028 * sw;
          g -= 0.006 * sw;
          b += 0.022 * sw;
          // 柔和奶油低反差：稍微壓低膚色過度飽和的橘黃感
          const lumS = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const desat = 1 - 0.08 * sw;
          r = lumS + (r - lumS) * desat;
          g = lumS + (g - lumS) * desat;
          b = lumS + (b - lumS) * desat;
        }
      }

      // 2. 背景保護：亮部背景（逆光街道／天空）微壓暗微偏冷，讓打亮的人物立體跳出來
      const bm = s * (1 - m);
      if (bm > 0.001 && lum0 > 0.42) {
        const hiW = bm * clamp((lum0 - 0.42) / 0.45, 0, 1);
        r -= 0.036 * hiW;
        g -= 0.028 * hiW;
        b -= 0.008 * hiW;
      }

      d[o] = clamp(Math.round(g7xSoftHi(r) * 255), 0, 255);
      d[o + 1] = clamp(Math.round(g7xSoftHi(g) * 255), 0, 255);
      d[o + 2] = clamp(Math.round(g7xSoftHi(b) * 255), 0, 255);
    }
  }
  ctx.putImageData(im, 0, 0);
}

function g7xRenderPreview() {
  const cv = $('#g7xCanvas');
  if (!g7x.prev) { cv.hidden = true; return; }
  const cs = P3_OK ? 'display-p3' : 'srgb';
  const pw = g7x.prev.width, ph = g7x.prev.height;
  if (!g7x.out || g7x.out.width !== pw || g7x.out.height !== ph) {
    freeCanvas(g7x.out);
    g7x.out = makeCanvas(pw, ph);
  }
  const octx = ctx2d(g7x.out, cs, { willReadFrequently: true });
  octx.drawImage(g7x.prev, 0, 0);
  g7xApplyStrip(octx, pw, ph, 0, ph, g7x.strength, g7x.mask ? { data: g7x.mask, w: g7x.maskW, h: g7x.maskH } : null, cs);
  g7xDrawCanvas();
}

function g7xDrawCanvas() {
  const cv = $('#g7xCanvas'), wrap = $('#g7xWrap');
  if (!g7x.prev || !g7x.out) { cv.hidden = true; return; }
  cv.hidden = false;
  const r = wrap.getBoundingClientRect();
  const mw = Math.max(100, r.width), mh = Math.max(100, r.height);
  const src = g7x.showOrig ? g7x.prev : g7x.out;
  const k = Math.min(mw / src.width, mh / src.height);
  const cssW = Math.max(1, Math.round(src.width * k)), cssH = Math.max(1, Math.round(src.height * k));
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
  cv.style.width = `${cssW}px`; cv.style.height = `${cssH}px`;
  const ctx = ctx2d(cv);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, cv.width, cv.height);
}

function g7xSyncUI() {
  const has = !!g7x.prev;
  document.body.classList.toggle('g7x-none', !has);
  document.body.classList.toggle('g7x-busy', g7x.busy);
  $('#g7xAdd').hidden = has;
  $('#g7xPick').hidden = !has;
  const cmp = $('#g7xCompare');
  cmp.hidden = !has;
  cmp.disabled = g7x.busy;
  cmp.classList.toggle('on', g7x.showOrig);
  cmp.textContent = g7x.showOrig ? '目前：原圖（點一下看特效）' : '對比原圖';
  const sl = $('#g7xStrength');
  sl.disabled = !has || g7x.busy;
  sl.value = g7x.strength;
  $('#g7xStrengthOut').textContent = `${g7x.strength}%`;
  setRangeFill(sl);
  const btn = $('#g7xSave');
  btn.disabled = !has || g7x.busy;
  btn.innerHTML = g7x.result ? `${IC.save}<span>存到相簿</span>` : '完成處理';
  if (!has) {
    const r = $('#g7xAdd').getBoundingClientRect();
    if (r.width > 10) fillTiles($('#g7xTiles'), r.width, r.height, '選一張照片', () => { if (!g7x.busy) $('#g7xFile').click(); });
  }
}

function openG7xPage() {
  if (state.busy) return;
  pauseVideo();
  showPage('g7x');
  g7xSyncUI();
  requestAnimationFrame(() => { g7xSyncUI(); if (g7x.prev) g7xDrawCanvas(); });
  // 打開頁面時先在背景預載本機 AI 模型
  setTimeout(() => { loadG7xSegmenter().catch(() => {}); }, 200);
}

async function openG7xFile(file) {
  if (!file || !isImage(file)) { toast('請選擇照片'); return; }
  g7xFree();
  g7x.file = file;
  g7x.busy = true; g7xSyncUI();
  toastLoading('正在偵測人物並套用閃光…');
  try {
    const d = await decodeImage(file);
    const w = d.img.naturalWidth, h = d.img.naturalHeight;
    const k = Math.min(1, PREVIEW_MAX / Math.max(w, h));
    g7x.prev = makeCanvas(Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k)));
    ctx2d(g7x.prev).drawImage(d.img, 0, 0, g7x.prev.width, g7x.prev.height);
    releaseImage(d);
    try {
      const m = await g7xComputeMask(g7x.prev);
      if (m) { g7x.mask = m.data; g7x.maskW = m.w; g7x.maskH = m.h; g7x.hasPerson = true; }
    } catch (segErr) {
      // 模型若失敗仍可退回柔和中心補光
    }
    g7xRenderPreview();
    hideToast();
  } catch (e) {
    g7xFree();
    toast('這張照片打不開');
  } finally {
    g7x.busy = false;
    g7xSyncUI();
  }
}

async function g7xMakeFull() {
  if (!g7x.file || g7x.busy) return;
  if (g7x.result) { shareFiles([g7x.result]); return; }
  g7x.busy = true; g7xSyncUI();
  toastLoading('正在處理原尺寸照片…');
  let d = null, c = null;
  try {
    const meta = await readMeta(g7x.file);
    const colorSpace = meta.p3 && P3_OK ? 'display-p3' : 'srgb';
    d = await decodeImage(g7x.file);
    const W = d.img.naturalWidth, H = d.img.naturalHeight;
    const stripH = Math.max(8, Math.min(H, Math.floor(STRIP / W / 8) * 8));
    c = makeCanvas(W, stripH);
    const ctx = ctx2d(c, colorSpace, { willReadFrequently: true });
    const enc = createJpegEncoder(W, H, JPEG_QUALITY, [meta.exif, ...(colorSpace === 'display-p3' ? meta.icc : [])]);
    const maskObj = g7x.mask ? { data: g7x.mask, w: g7x.maskW, h: g7x.maskH } : null;
    for (let y = 0; y < H; y += stripH) {
      const h = Math.min(stripH, H - y);
      ctx.clearRect(0, 0, W, stripH);
      ctx.drawImage(d.img, 0, y, W, h, 0, 0, W, h);
      g7xApplyStrip(ctx, W, H, y, h, g7x.strength, maskObj, colorSpace);
      enc.addRows(ctx.getImageData(0, 0, W, h, { colorSpace }).data, h);
      await tick();
    }
    const baseName = (g7x.file.name || 'photo').replace(/\.[^.]+$/, '') || 'photo';
    g7x.result = new File([enc.finish()], `${baseName}_g7x2.jpg`, { type: 'image/jpeg', lastModified: g7x.file.lastModified || Date.now() });
    toastDone('做好了，按「存到相簿」');
  } catch (e) {
    toast(e && e.message ? e.message : '處理失敗');
  } finally {
    if (d) releaseImage(d);
    freeCanvas(c);
    g7x.busy = false;
    g7xSyncUI();
  }
}

(() => {
  $('#g7xBack').innerHTML = IC_SIG.back;
  $('#g7xBtn').addEventListener('click', openG7xPage);
  $('#g7xBack').addEventListener('click', () => { if (!g7x.busy) showPage('main'); });
  $('#g7xPick').addEventListener('click', () => { if (!g7x.busy) $('#g7xFile').click(); });
  $('#g7xFile').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) await openG7xFile(f);
  });
  $('#g7xStrength').addEventListener('input', e => {
    g7x.strength = Number(e.target.value);
    g7x.showOrig = false;
    g7x.result = null;
    g7xRenderPreview();
    g7xSyncUI();
  });
  $('#g7xSave').addEventListener('click', g7xMakeFull);
  $('#g7xCompare').addEventListener('click', () => {
    if (!g7x.prev || g7x.busy) return;
    g7x.showOrig = !g7x.showOrig;
    g7xDrawCanvas();
    g7xSyncUI();
  });
  window.addEventListener('resize', () => { if (state.page === 'g7x') { g7xSyncUI(); if (g7x.prev) g7xDrawCanvas(); } });
})();

window.__g7x = { g7x, openG7xPage, openG7xFile, g7xMakeFull, g7xRenderPreview, loadG7xSegmenter };
