'use strict';
// 獨立實驗頁「閃光 G7X2」：模擬 Canon PowerShot G7 X Mark II 直打閃光燈質感，完全不改動原本編輯頁。
// 純本機像素運算、原尺寸分段輸出（保留 Display P3 與拍攝日期、移除 GPS），不上傳。

const g7x = {
  file: null, prev: null, glow: null, out: null,
  strength: 70, holding: false, busy: false, result: null,
};

function g7xFree() {
  freeCanvas(g7x.prev); g7x.prev = null;
  freeCanvas(g7x.glow); g7x.glow = null;
  freeCanvas(g7x.out); g7x.out = null;
  g7x.file = null; g7x.result = null; g7x.holding = false;
}

// 做一張約 160px 的高光柔光底圖（只留亮部並做 2 次可分離方框模糊；不靠 ctx.filter，iOS Safari 一致）
function g7xBuildGlow(src, colorSpace) {
  const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
  if (!sw || !sh) return null;
  const k = Math.min(1, 160 / Math.max(sw, sh));
  const gw = Math.max(8, Math.round(sw * k)), gh = Math.max(8, Math.round(sh * k));
  const c = makeCanvas(gw, gh);
  const ctx = ctx2d(c, colorSpace, { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, gw, gh);
  const im = ctx.getImageData(0, 0, gw, gh, { colorSpace });
  const d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const w = lum > 0.60 ? Math.min(1, (lum - 0.60) / 0.35) : 0;
    const w2 = w * w;
    d[i] = Math.min(255, Math.round(r * w2 * 255));
    d[i + 1] = Math.min(255, Math.round(g * w2 * 252));
    d[i + 2] = Math.min(255, Math.round(b * w2 * 255 * 1.04));
    d[i + 3] = 255;
  }
  const tmp = new Uint8ClampedArray(d.length);
  const rad = 4, span = rad * 2 + 1;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < gh; y++) {
      const row = y * gw * 4;
      for (let x = 0; x < gw; x++) {
        let sr = 0, sg = 0, sb = 0;
        for (let dx = -rad; dx <= rad; dx++) {
          const o = row + Math.max(0, Math.min(gw - 1, x + dx)) * 4;
          sr += d[o]; sg += d[o + 1]; sb += d[o + 2];
        }
        const o = row + x * 4;
        tmp[o] = sr / span; tmp[o + 1] = sg / span; tmp[o + 2] = sb / span; tmp[o + 3] = 255;
      }
    }
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sr = 0, sg = 0, sb = 0;
        for (let dy = -rad; dy <= rad; dy++) {
          const o = (Math.max(0, Math.min(gh - 1, y + dy)) * gw + x) * 4;
          sr += tmp[o]; sg += tmp[o + 1]; sb += tmp[o + 2];
        }
        const o = (y * gw + x) * 4;
        d[o] = sr / span; d[o + 1] = sg / span; d[o + 2] = sb / span; d[o + 3] = 255;
      }
    }
  }
  ctx.putImageData(im, 0, 0);
  return c;
}

function g7xSoftHi(v) {
  if (v <= 0.76) return v < 0 ? 0 : v;
  const t = (v - 0.76) / 0.24;
  return 0.76 + 0.24 * (t / (1 + t * 0.85));
}

// 四層物理模擬：1.距離平方反比光衰減 2.氙氣去黃冷白＋Canon膚色血色＋高光滾降 3.閃光柔光暈 4.1吋感光元件微細顆粒
function g7xApplyStrip(ctx, W, H, y0, h, strength, glowCanvas, colorSpace) {
  const s = clamp((strength || 0) / 100, 0, 1);
  if (s <= 0) return;
  const im = ctx.getImageData(0, 0, W, h, { colorSpace });
  const d = im.data;
  const cx = 0.5, cy = 0.44;
  const invW = 1 / W, invH = 1 / H;
  const asp = W / H;
  const rxScale = asp > 1 ? 1.15 : 1.0;
  const ryScale = asp > 1 ? 1.0 : 1.08;
  const grainStep = Math.max(1, Math.round(Math.min(W, H) / 1100));

  for (let row = 0; row < h; row++) {
    const gy = y0 + row;
    const ny = (gy * invH - cy) * ryScale;
    const ny2 = ny * ny;
    const gyBucket = (gy / grainStep) | 0;
    const rowOff = row * W * 4;
    for (let x = 0; x < W; x++) {
      const nx = (x * invW - cx) * rxScale;
      const fall = Math.exp(-(nx * nx + ny2) * 2.2);
      const gain = 1 + s * (0.34 * fall - 0.17 * (1 - fall));

      const o = rowOff + x * 4;
      let r = d[o] / 255, g = d[o + 1] / 255, b = d[o + 2] / 255;
      const lum0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      const shadowLift = s * 0.08 * fall * (1 - lum0) * (1 - lum0) * Math.min(1, lum0 * 5.5);
      r = r * gain + shadowLift;
      g = g * gain + shadowLift;
      b = b * gain + shadowLift;

      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const skinW = clamp((r - b) * 3.0, 0, 1) * clamp((r - g) * 4.2 + 0.35, 0, 1) * clamp(1 - Math.abs(lum - 0.52) * 1.9, 0, 1);
      b += s * (0.044 * Math.min(1, lum) + 0.014 * fall);
      g -= s * 0.015 * (1 - 0.35 * Math.min(1, lum));
      if (skinW > 0) {
        r += s * 0.036 * skinW;
        g -= s * 0.010 * skinW;
        b += s * 0.016 * skinW;
      }

      const cAmt = s * 0.11;
      const sr = g7xSoftHi(r), sg = g7xSoftHi(g), sb = g7xSoftHi(b);
      r = sr + cAmt * sr * (1 - sr) * (sr - 0.48) * 3.6;
      g = sg + cAmt * sg * (1 - sg) * (sg - 0.48) * 3.6;
      b = sb + cAmt * sb * (1 - sb) * (sb - 0.48) * 3.6;

      const lum1 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const satK = 1 - s * 0.05 * (1 - skinW * 0.8);
      r = lum1 + (r - lum1) * satK;
      g = lum1 + (g - lum1) * satK;
      b = lum1 + (b - lum1) * satK;

      const gxBucket = (x / grainStep) | 0;
      let hh = (gxBucket * 374761393 + gyBucket * 668265263) ^ 0x5bf03635;
      hh = Math.imul(hh ^ (hh >>> 13), 1274126177);
      const nz = (((hh ^ (hh >>> 16)) >>> 0) / 4294967295 - 0.5) * 2;
      const gAmp = s * 0.024 * (4 * clamp(lum1, 0, 1) * (1 - clamp(lum1, 0, 1)) * 0.8 + 0.2);
      const gn = nz * gAmp;

      d[o] = clamp(Math.round((r + gn) * 255), 0, 255);
      d[o + 1] = clamp(Math.round((g + gn) * 255), 0, 255);
      d[o + 2] = clamp(Math.round((b + gn) * 255), 0, 255);
    }
  }
  ctx.putImageData(im, 0, 0);

  if (glowCanvas) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.24 * s;
    ctx.drawImage(glowCanvas, 0, (y0 / H) * glowCanvas.height, glowCanvas.width, (h / H) * glowCanvas.height, 0, 0, W, h);
    ctx.restore();
  }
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
  if (!g7x.holding) g7xApplyStrip(octx, pw, ph, 0, ph, g7x.strength, g7x.glow, cs);
  g7xDrawCanvas();
}

function g7xDrawCanvas() {
  const cv = $('#g7xCanvas'), wrap = $('#g7xWrap');
  if (!g7x.prev || !g7x.out) { cv.hidden = true; return; }
  cv.hidden = false;
  const r = wrap.getBoundingClientRect();
  const mw = Math.max(100, r.width), mh = Math.max(100, r.height);
  const src = g7x.holding ? g7x.prev : g7x.out;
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
  $('#g7xHint').hidden = !has;
  $('#g7xHint').textContent = g7x.holding ? '原圖' : '長按畫面可看原圖對比';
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
}

async function openG7xFile(file) {
  if (!file || !isImage(file)) { toast('請選擇照片'); return; }
  g7xFree();
  g7x.file = file;
  try {
    const d = await decodeImage(file);
    const w = d.img.naturalWidth, h = d.img.naturalHeight;
    const k = Math.min(1, PREVIEW_MAX / Math.max(w, h));
    g7x.prev = makeCanvas(Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k)));
    ctx2d(g7x.prev).drawImage(d.img, 0, 0, g7x.prev.width, g7x.prev.height);
    releaseImage(d);
    g7x.glow = g7xBuildGlow(g7x.prev, P3_OK ? 'display-p3' : 'srgb');
    g7xRenderPreview();
    g7xSyncUI();
  } catch (e) {
    g7xFree();
    g7xSyncUI();
    toast('這張照片打不開');
  }
}

async function g7xMakeFull() {
  if (!g7x.file || g7x.busy) return;
  if (g7x.result) { shareFiles([g7x.result]); return; }
  g7x.busy = true; g7xSyncUI();
  toastLoading('正在處理原尺寸照片…');
  let d = null, c = null, glow = null;
  try {
    const meta = await readMeta(g7x.file);
    const colorSpace = meta.p3 && P3_OK ? 'display-p3' : 'srgb';
    d = await decodeImage(g7x.file);
    const W = d.img.naturalWidth, H = d.img.naturalHeight;
    glow = g7xBuildGlow(d.img, colorSpace);
    const stripH = Math.max(8, Math.min(H, Math.floor(STRIP / W / 8) * 8));
    c = makeCanvas(W, stripH);
    const ctx = ctx2d(c, colorSpace, { willReadFrequently: true });
    const enc = createJpegEncoder(W, H, JPEG_QUALITY, [meta.exif, ...(colorSpace === 'display-p3' ? meta.icc : [])]);
    for (let y = 0; y < H; y += stripH) {
      const h = Math.min(stripH, H - y);
      ctx.clearRect(0, 0, W, stripH);
      ctx.drawImage(d.img, 0, y, W, h, 0, 0, W, h);
      g7xApplyStrip(ctx, W, H, y, h, g7x.strength, glow, colorSpace);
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
    freeCanvas(c); freeCanvas(glow);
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
    g7x.result = null;
    g7xRenderPreview();
    g7xSyncUI();
  });
  $('#g7xSave').addEventListener('click', g7xMakeFull);
  // 長按預覽圖可看原圖對比
  const cv = $('#g7xCanvas');
  const holdOn = () => { if (!g7x.prev || g7x.busy) return; g7x.holding = true; g7xDrawCanvas(); g7xSyncUI(); };
  const holdOff = () => { if (!g7x.holding) return; g7x.holding = false; g7xDrawCanvas(); g7xSyncUI(); };
  cv.addEventListener('pointerdown', e => { try { cv.setPointerCapture(e.pointerId); } catch (err) {} holdOn(); });
  cv.addEventListener('pointerup', holdOff);
  cv.addEventListener('pointercancel', holdOff);
  cv.addEventListener('lostpointercapture', holdOff);
  window.addEventListener('resize', () => { if (state.page === 'g7x') { g7xSyncUI(); if (g7x.prev) g7xDrawCanvas(); } });
})();

window.__g7x = { g7x, openG7xPage, openG7xFile, g7xMakeFull, g7xRenderPreview };
