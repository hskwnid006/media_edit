'use strict';
// 影片：讀取、預覽（時間軸）、加上文字和梗圖後存成新影片。全部在手機裡處理（WebCodecs＋Mediabunny），不上傳。
// 跟 app.js 共用：state、drawStickers、watermarkLayer、compositeLayer、makeCanvas、ctx2d、freeCanvas、drawPreview、toast…

let MB = null, MB_LOAD_MS = 0, MB_LOADING = null;
// 第一次用到時才載入（約 760KB）。記下載入花了多久（暫時的匯入計時用）
const loadMB = async () => MB || (MB_LOADING || (MB_LOADING = (async () => { const t = performance.now(); const m = await import('./vendor/mediabunny.min.mjs'); MB_LOAD_MS = performance.now() - t; MB = m; return m; })()));
const isVideoFile = f => /^video\//.test(f.type || '') || /\.(mov|mp4|m4v)$/i.test(f.name || '');
const fmtTime = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m}:${String(r).padStart(2, '0')}`; };

/* ---------- 讀影片：資訊、第一個畫面 ---------- */
async function addVideoItem(item) {
  const t0 = performance.now();
  const mb = await loadMB();
  const input = new mb.Input({ source: new mb.BlobSource(item.file), formats: mb.ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt) throw new Error('這支影片沒有畫面');
  if (!(await vt.canDecode())) throw new Error('這支手機讀不了這種影片格式');
  const w = vt.displayWidth, h = vt.displayHeight;
  const k = Math.min(1, PREVIEW_MAX / Math.max(w, h));
  const pw = Math.max(2, Math.round(w * k)), ph = Math.max(2, Math.round(h * k));
  const prev = makeCanvas(pw, ph);
  // 加快匯入：第一個畫面只解最前面那一格（關鍵畫面，不用往後多解幾格），而且跟聲音、長度同時讀。
  // 幀率、位元率（存檔才用得到）等到存檔時才算（videoStats）。畫質不受影響：預覽本來就是縮小圖，存檔仍然從原檔每一格處理。
  const firstFrame = async () => {
    const sm = await new mb.VideoSampleSink(vt).getSample(await vt.getFirstTimestamp());
    if (sm) { sm.drawWithFit(ctx2d(prev), { fit: 'fill' }); sm.close(); return; }   // 會自動照影片的旋轉方向轉正
    const sink = new mb.CanvasSink(vt, { width: pw, height: ph, fit: 'fill' });
    let wc = null;
    for await (const c of sink.canvases()) { wc = c; break; }
    if (!wc) throw new Error('讀不到影片畫面');
    ctx2d(prev).drawImage(wc.canvas, 0, 0, pw, ph);
  };
  const [at, duration] = await Promise.all([input.getPrimaryAudioTrack(), input.computeDuration(), firstFrame()]);
  const v = {
    input, vt, at,
    w, h, rotation: vt.rotation || 0,
    duration,
    fps: 0, bitrate: 0, stats: null,
    t: 0, el: null,
    sink: new mb.CanvasSink(vt, { width: pw, height: ph, fit: 'fill' }),   // 拖時間軸用；會自動照影片的旋轉方向轉正
  };
  item.kind = 'video';
  item.v = v;
  item.w = w; item.h = h;
  item.prev = prev;
  item.importMs = performance.now() - t0;
}

// 幀率、位元率：存檔時才算一次（匯入時不用等）
async function videoStats(v) {
  if (!v.stats) {
    v.stats = await v.vt.computePacketStats(150);
    v.fps = v.stats.averagePacketRate || 30;
    v.bitrate = v.stats.averageBitrate || 0;
  }
  return v;
}

/* ---------- 暫時：在 iPhone 上量匯入影片花多久（新做法 vs 舊做法），量完會拿掉 ---------- */
// 舊做法：依序讀聲音、算幀率位元率（讀前 150 個封包）、算長度，第一個畫面解到 0.1 秒
async function oldVideoImportMs(file) {
  const t = performance.now();
  const mb = await loadMB();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  await vt.canDecode();
  await input.getPrimaryAudioTrack();
  await vt.computePacketStats(150);
  const duration = await input.computeDuration();
  const k = Math.min(1, PREVIEW_MAX / Math.max(vt.displayWidth, vt.displayHeight));
  const pw = Math.max(2, Math.round(vt.displayWidth * k)), ph = Math.max(2, Math.round(vt.displayHeight * k));
  const sink = new mb.CanvasSink(vt, { width: pw, height: ph, fit: 'fill' });
  const c = makeCanvas(pw, ph);
  const wc = await sink.getCanvas(Math.min(0.1, duration / 2));
  if (wc) ctx2d(c).drawImage(wc.canvas, 0, 0, pw, ph);
  freeCanvas(c);
  return performance.now() - t;
}
let hadVideoImport = false;
async function reportVideoImportTime(files, totalMs) {
  const vids = files.filter(isVideoFile);
  if (!vids.length || state.busy) return;
  const first = !hadVideoImport; hadVideoImport = true;
  const sec = ms => (ms / 1000).toFixed(2);
  let newCore = 0, oldCore = 0;
  for (const it of state.items) if (vids.includes(it.file) && it.importMs) newCore += it.importMs;
  for (const f of vids) { try { oldCore += await oldVideoImportMs(f); } catch (e) { return; } }
  // 舊做法：沒有在選單開著時先載入讀影片的程式，第一次匯入要多等它載入
  const oldTotal = totalMs - newCore + oldCore + (first ? MB_LOAD_MS : 0);
  // 收到的檔案：名稱、格式、大小（跟「照片」App 裡的資訊比，看 iPhone 有沒有先轉檔）
  const info = vids.map(f => { const it = state.items.find(x => x.file === f); const c = it && it.v && it.v.vt ? String(it.v.vt.codec || '').toUpperCase().replace('AVC', 'H.264') : '?'; const res = it && it.v ? `${Math.max(it.v.w, it.v.h) >= 3800 ? '4K' : Math.min(it.v.w, it.v.h) + 'p'}` : ''; return `${f.name}\n${c}｜${res}｜${(f.size / 1048576).toFixed(0)} MB`; }).join('\n');
  toast(`${info}\n讀取 ${sec(totalMs)} 秒（舊 ${sec(oldTotal)}）`, 15000);
}

function freeVideo(it) {
  if (!it.v) return;
  if (it.v.el) { it.v.el.pause(); URL.revokeObjectURL(it.v.el.src); it.v.el.removeAttribute('src'); it.v.el.load(); it.v.el = null; }
}

/* ---------- 時間軸：拖曳看任何一秒、播放 ---------- */
let seekBusy = false, seekWant = null;
async function seekPreview(it, t) {
  seekWant = { it, t };
  if (seekBusy) return;
  seekBusy = true;
  while (seekWant) {
    const { it: i2, t: t2 } = seekWant;
    seekWant = null;
    try {
      const wc = await i2.v.sink.getCanvas(t2);
      if (wc) { ctx2d(i2.prev).drawImage(wc.canvas, 0, 0, i2.prev.width, i2.prev.height); if (state.items[state.cur] === i2) drawPreview(); }
    } catch (e) { /* 拖太快時略過 */ }
  }
  seekBusy = false;
}

function curVideo() { const it = state.items[state.cur]; return it && it.kind === 'video' && it.v ? it : null; }

function syncTimeline() {
  const it = curVideo();
  const show = !!it && !state.busy;
  $('#vbar').hidden = !show;
  document.body.classList.toggle('has-vbar', show);   // 提示框要移到時間軸上面
  if (!it) return;
  const playing = !!(it.v.el && !it.v.el.paused);
  $('#vplay').innerHTML = playing ? IC.pause : IC.play;
  $('#vplay').setAttribute('aria-label', playing ? '暫停' : '播放');
  const seek = $('#vseek');
  if (!seek.dragging) seek.value = String(Math.round((it.v.t / (it.v.duration || 1)) * 1000));
  seek.style.setProperty('--p', `${seek.value / 10}%`);
  $('#vtime').textContent = `${fmtTime(it.v.t)} / ${fmtTime(it.v.duration)}`;
}

function pauseVideo() {
  for (const it of state.items) if (it.v && it.v.el && !it.v.el.paused) it.v.el.pause();
}

async function togglePlay() {
  const it = curVideo();
  if (!it || state.busy) return;
  if (!it.v.el) {
    const el = document.createElement('video');
    el.playsInline = true; el.setAttribute('playsinline', ''); el.preload = 'auto';
    el.src = URL.createObjectURL(it.file);
    el.addEventListener('ended', () => { it.v.t = 0; syncTimeline(); });
    el.addEventListener('pause', syncTimeline);
    it.v.el = el;
  }
  const el = it.v.el;
  if (!el.paused) { el.pause(); return; }
  if (it.v.t >= it.v.duration - 0.05) it.v.t = 0;
  try { el.currentTime = it.v.t; await el.play(); }
  catch (e) { toast('沒辦法播放這支影片'); return; }
  const step = () => {
    if (el.paused || state.items[state.cur] !== it) { syncTimeline(); return; }
    ctx2d(it.prev).drawImage(el, 0, 0, it.prev.width, it.prev.height);
    it.v.t = el.currentTime;
    drawPreview();
    syncTimeline();
    requestAnimationFrame(step);
  };
  syncTimeline();
  requestAnimationFrame(step);
}

(() => {
  const seek = $('#vseek');
  seek.addEventListener('input', () => {
    const it = curVideo(); if (!it) return;
    seek.dragging = true;
    if (it.v.el && !it.v.el.paused) it.v.el.pause();
    it.v.t = (seek.value / 1000) * it.v.duration;
    syncTimeline();
    seekPreview(it, it.v.t);
  });
  seek.addEventListener('change', () => { seek.dragging = false; syncTimeline(); });
  $('#vplay').addEventListener('click', togglePlay);
})();

/* ---------- 加上文字和梗圖，存成新影片 ----------
   每個畫面：解碼 → 只在浮水印那一小塊改像素（NV12／I420 直接改，顏色完全不變）→ 重新壓縮（HEVC，不行就 H.264）。
   聲音原封不動複製；旋轉方向照原本的標記。 */
function overlayToYuv(r, g, b, matrix, full) {
  const bt601 = matrix === 'smpte170m' || matrix === 'bt470bg';
  const kr = bt601 ? 0.299 : 0.2126, kb = bt601 ? 0.114 : 0.0722;
  const R = r / 255, G = g / 255, B = b / 255;
  const Y = kr * R + (1 - kr - kb) * G + kb * B;
  const Cb = (B - Y) / (2 * (1 - kb)), Cr = (R - Y) / (2 * (1 - kr));
  return full ? [Y * 255, 128 + Cb * 255, 128 + Cr * 255] : [16 + 219 * Y, 128 + 224 * Cb, 128 + 224 * Cr];
}

// 浮水印圖層：照「看到的方向」畫好，再轉回影片存檔的方向
function buildVideoOverlay(item, w, h, rotation) {
  const rot = ((rotation % 360) + 360) % 360;
  const dw = rot % 180 ? h : w, dh = rot % 180 ? w : h;
  const disp = makeCanvas(dw, dh), dctx = disp.getContext('2d');
  drawStickers(dctx, dw, dh, item.stickers);
  for (const t of item.texts || [item.t]) {   // 每一串字
    const layer = watermarkLayer(dw, dh, t, 'srgb');
    compositeLayer(dctx, layer, t);
    if (layer) freeCanvas(layer.canvas);
  }
  const c = makeCanvas(w, h), cx = c.getContext('2d', { willReadFrequently: true });
  cx.translate(w / 2, h / 2); cx.rotate(-rot * Math.PI / 180); cx.drawImage(disp, -dw / 2, -dh / 2);
  freeCanvas(disp);
  const all = cx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) { const row = y * w * 4; for (let x = 0; x < w; x++) if (all[row + x * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (x1 < 0) return { canvas: c, empty: true };
  x0 &= ~1; y0 &= ~1; x1 = Math.min(w, (x1 + 2) & ~1); y1 = Math.min(h, (y1 + 2) & ~1);
  return { canvas: c, x0, y0, x1, y1, data: cx.getImageData(x0, y0, x1 - x0, y1 - y0).data };
}

function prepareYuvOverlay(ov, matrix, full) {
  const n = (ov.x1 - ov.x0) * (ov.y1 - ov.y0);
  ov.Y = new Float32Array(n); ov.U = new Float32Array(n); ov.V = new Float32Array(n); ov.A = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = ov.data[i * 4 + 3] / 255; ov.A[i] = a;
    if (!a) continue;
    const [Y, U, V] = overlayToYuv(ov.data[i * 4], ov.data[i * 4 + 1], ov.data[i * 4 + 2], matrix, full);
    ov.Y[i] = Y; ov.U[i] = U; ov.V[i] = V;
  }
}

// 8-bit NV12（UV 交錯）或 I420（U、V 分開）：只改浮水印那一塊
function compositeYuv8(u8, layout, ov, nv12) {
  const bw = ov.x1 - ov.x0;
  const Yo = layout[0].offset, Ys = layout[0].stride;
  for (let y = ov.y0; y < ov.y1; y++) for (let x = ov.x0; x < ov.x1; x++) {
    const i = (y - ov.y0) * bw + (x - ov.x0), a = ov.A[i];
    if (!a) continue;
    const p = Yo + y * Ys + x;
    u8[p] = u8[p] * (1 - a) + ov.Y[i] * a + 0.5;
  }
  for (let cy = ov.y0 >> 1; cy < ov.y1 >> 1; cy++) for (let cx = ov.x0 >> 1; cx < ov.x1 >> 1; cx++) {
    let a = 0, u = 0, v = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (cy * 2 + dy - ov.y0) * bw + (cx * 2 + dx - ov.x0), ai = ov.A[i];
      a += ai; u += ov.U[i] * ai; v += ov.V[i] * ai;
    }
    if (!a) continue;
    u /= a; v /= a; a /= 4;
    let pu, pv;
    if (nv12) { pu = layout[1].offset + cy * layout[1].stride + cx * 2; pv = pu + 1; }
    else { pu = layout[1].offset + cy * layout[1].stride + cx; pv = layout[2].offset + cy * layout[2].stride + cx; }
    u8[pu] = u8[pu] * (1 - a) + u * a + 0.5;
    u8[pv] = u8[pv] * (1 - a) + v * a + 0.5;
  }
}

async function pickVideoEncoder(w, h, fps, srcBitrate) {
  const big = w * h > 1920 * 1088;
  const minRate = w * h * fps * 0.1;   // 4K30 約 25Mbps、1080p30 約 6Mbps
  const bitrate = Math.round(Math.min(100e6, Math.max(minRate, srcBitrate * 1.15)));
  const cands = [
    ['hevc', { codec: big ? 'hvc1.1.6.L153.B0' : 'hvc1.1.6.L123.B0', width: w, height: h, bitrate, framerate: fps }],
    ['avc', { codec: big ? 'avc1.640034' : 'avc1.64002a', width: w, height: h, bitrate, framerate: fps }],
  ];
  for (const [kind, cfg] of cands) {
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { kind, cfg }; } catch (e) { /* 試下一個 */ }
  }
  throw new Error(`這支手機沒辦法壓縮 ${w}×${h} 的影片`);
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* 不支援就算了 */ }
}

async function renderVideo(item, onProgress) {
  const mb = await loadMB();
  const v = item.v, vt = v.vt;
  pauseVideo();
  await videoStats(v);
  const fps = v.fps || 30, duration = v.duration || 1;
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const decCfg = await vt.getDecoderConfig();
  let encoder = null, ov = null, canvas = null, cctx = null, mode = '', err = null, done = 0, w = 0, h = 0;
  const t0 = performance.now();
  const queue = [];
  const decoder = new VideoDecoder({ output: f => queue.push(f), error: e => { err = e; } });
  decoder.configure(decCfg);

  // 聲音：先全部讀出來（很小），跟著影像依時間順序放進新檔
  const audio = [];
  let audioCfg = null;
  if (v.at && v.at.codec) {
    audioCfg = await v.at.getDecoderConfig();
    for await (const p of new mb.EncodedPacketSink(v.at).packets()) audio.push(p);
  }
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
  let vsrc = null, asrc = null, started = false, ai = 0, firstV = true, firstA = true, mux = Promise.resolve();
  const addAudioUntil = async ts => {
    while (asrc && ai < audio.length && audio[ai].timestamp <= ts) {
      await asrc.add(audio[ai++], firstA ? { decoderConfig: audioCfg } : undefined);
      firstA = false;
    }
  };

  async function setup(frame) {
    w = frame.visibleRect ? frame.visibleRect.width : frame.codedWidth;
    h = frame.visibleRect ? frame.visibleRect.height : frame.codedHeight;
    ov = buildVideoOverlay(item, w, h, v.rotation);
    const cs = frame.colorSpace && frame.colorSpace.toJSON ? frame.colorSpace.toJSON() : {};
    if (!ov.empty && (frame.format === 'NV12' || frame.format === 'I420')) {
      mode = frame.format;
      prepareYuvOverlay(ov, cs.matrix, !!cs.fullRange);
    } else {
      mode = 'canvas';
      canvas = makeCanvas(w, h); cctx = canvas.getContext('2d');
    }
    const enc = await pickVideoEncoder(w, h, fps, v.bitrate);
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        mux = mux.then(async () => {
          const ts = chunk.timestamp / 1e6;
          await addAudioUntil(ts);
          await vsrc.add(mb.EncodedPacket.fromEncodedChunk(chunk), firstV ? meta : undefined);
          firstV = false;
        }).catch(e => { err = err || e; });
      },
      error: e => { err = e; },
    });
    encoder.configure(enc.cfg);
    vsrc = new mb.EncodedVideoPacketSource(enc.kind);
    output.addVideoTrack(vsrc, { rotation: v.rotation });
    if (audio.length) { asrc = new mb.EncodedAudioPacketSource(v.at.codec); output.addAudioTrack(asrc); }
    await output.start();
    started = true;
  }

  async function handle(frame) {
    try {
      if (!encoder) await setup(frame);
      const dur = frame.duration || Math.round(1e6 / fps);
      let out;
      if (ov.empty) {
        out = new VideoFrame(frame, { timestamp: frame.timestamp, duration: dur });
      } else if (mode === 'canvas') {
        cctx.drawImage(frame, 0, 0, w, h);
        cctx.drawImage(ov.canvas, 0, 0);
        out = new VideoFrame(canvas, { timestamp: frame.timestamp, duration: dur });
      } else {
        const nv12 = mode === 'NV12';
        const cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
        const layout = nv12
          ? [{ offset: 0, stride: w }, { offset: w * h, stride: cw * 2 }]
          : [{ offset: 0, stride: w }, { offset: w * h, stride: cw }, { offset: w * h + cw * ch, stride: cw }];
        const buf = new Uint8Array(w * h + cw * ch * 2);
        await frame.copyTo(buf, { layout });
        compositeYuv8(buf, layout, ov, nv12);
        out = new VideoFrame(buf, { format: mode, codedWidth: w, codedHeight: h, timestamp: frame.timestamp, duration: dur, colorSpace: frame.colorSpace.toJSON(), layout });
      }
      encoder.encode(out, { keyFrame: done % Math.max(1, Math.round(fps * 2)) === 0 });
      out.close();
      done++;
      if (done % 3 === 0 || done === totalFrames) {
        const el = (performance.now() - t0) / 1000, frac = Math.min(1, done / totalFrames);
        if (onProgress) onProgress(frac, frac > 0.03 ? el / frac - el : null);
      }
      while (encoder.encodeQueueSize > 6) await sleep(2);
    } finally { frame.close(); }
  }
  const drain = async limit => { while (queue.length > limit) await handle(queue.shift()); };

  await keepAwake(true);
  try {
    for await (const p of new mb.EncodedPacketSink(vt).packets()) {
      if (err) throw err;
      decoder.decode(p.toEncodedVideoChunk());
      await drain(2);
      while (decoder.decodeQueueSize > 6) { await sleep(2); await drain(2); }
    }
    let flushed = false;
    decoder.flush().then(() => { flushed = true; }, e => { err = err || e; flushed = true; });
    while (!flushed || queue.length) { await drain(0); if (!flushed) await sleep(4); }
    decoder.close();
    if (err) throw err;
    if (!encoder) throw new Error('影片裡沒有讀到任何畫面');
    await encoder.flush();
    encoder.close();
    await mux;
    if (err) throw err;
    await addAudioUntil(Infinity);
    await output.finalize();
  } catch (e) {
    try { decoder.close(); } catch (x) { /* 已關 */ }
    try { if (encoder) encoder.close(); } catch (x) { /* 已關 */ }
    if (started) { try { await output.cancel(); } catch (x) { /* 略過 */ } }
    throw e;
  } finally {
    await keepAwake(false);
    if (ov && ov.canvas) freeCanvas(ov.canvas);
    freeCanvas(canvas);
  }
  const baseName = item.name.replace(/\.[^.]+$/, '') || 'video';
  return new File([output.target.buffer], `${baseName}_wm.mp4`, { type: 'video/mp4', lastModified: item.file.lastModified || Date.now() });
}
