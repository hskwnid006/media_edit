// HDR 影片測試：前 4 秒加上浮水印，試著保留 HDR（10-bit HEVC），另外做一般顏色版當對照。
// 全部在手機裡處理，不上傳；結果文字給使用者複製回傳。
import {
  Input, BlobSource, ALL_FORMATS, EncodedPacketSink,
  Output, Mp4OutputFormat, BufferTarget, EncodedVideoPacketSource, EncodedAudioPacketSource, EncodedPacket,
} from './vendor/mediabunny.min.mjs';

const TEST_SECONDS = 4;
const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lines = [];
function log(...a) {
  const s = a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  lines.push(s);
  $('#log').textContent = lines.join('\n');
}
const status = s => { $('#status').textContent = s; };
const progress = f => { $('#prog').hidden = f == null; if (f != null) $('#progFill').style.width = `${Math.round(f * 100)}%`; };

/* ---------- 1. 這支手機支援什麼 ---------- */
async function envReport() {
  log('== 環境');
  log('UA:', navigator.userAgent);
  log('VideoDecoder:', String('VideoDecoder' in window), 'VideoEncoder:', String('VideoEncoder' in window), 'WebGPU:', String(!!navigator.gpu));
  if (!('VideoEncoder' in window)) return;
  const cfgs = [
    ['HEVC Main10 4K', { codec: 'hvc1.2.4.L153.B0', width: 3840, height: 2160, bitrate: 40e6, framerate: 30 }],
    ['HEVC Main10 1080p', { codec: 'hvc1.2.4.L123.B0', width: 1920, height: 1080, bitrate: 15e6, framerate: 30 }],
    ['HEVC Main 1080p', { codec: 'hvc1.1.6.L123.B0', width: 1920, height: 1080, bitrate: 15e6, framerate: 30 }],
    ['H.264 High 4K', { codec: 'avc1.640033', width: 3840, height: 2160, bitrate: 40e6, framerate: 30 }],
  ];
  for (const [name, c] of cfgs) {
    try { const r = await VideoEncoder.isConfigSupported(c); log(`編碼 ${name}:`, r.supported ? '可以' : '不行'); }
    catch (e) { log(`編碼 ${name}: 錯誤`, e.message); }
  }
  log('自製 10-bit HDR 畫面壓 HEVC Main10:', await tinyMain10Test());
}

// 一步一步試：能不能自己做出 10-bit HDR 畫面，能不能拿去壓 HEVC Main10（每一步分開記錄，看卡在哪）
async function tinyMain10Test() {
  const w = 640, h = 360, cw = w / 2, ch = h / 2;
  const cs = { primaries: 'bt2020', transfer: 'hlg', matrix: 'bt2020-ncl', fullRange: false };
  const res = [];
  const ab = new ArrayBuffer((w * h + 2 * cw * ch) * 2);
  const u16 = new Uint16Array(ab); u16.fill(512); u16.fill(400, 0, w * h);
  const layout = [{ offset: 0, stride: w * 2 }, { offset: w * h * 2, stride: cw * 2 }, { offset: w * h * 2 + cw * ch * 2, stride: cw * 2 }];
  const tries = [
    ['I420P10＋ArrayBuffer', () => new VideoFrame(ab, { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: 0, duration: 33333, colorSpace: cs })],
    ['I420P10＋Uint16Array', () => new VideoFrame(u16, { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: 0, duration: 33333, colorSpace: cs })],
    ['I420P10＋layout', () => new VideoFrame(ab, { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: 0, duration: 33333, colorSpace: cs, layout })],
    ['I420P10 不帶色彩標記', () => new VideoFrame(ab, { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: 0, duration: 33333 })],
  ];
  let frame = null;
  for (const [name, mk] of tries) {
    try { const f = mk(); res.push(`${name}：可以（format=${f.format}）`); if (!frame) frame = f; else f.close(); }
    catch (e) { res.push(`${name}：不行（${e.name}: ${e.message}）`); }
  }
  // 8-bit 對照：確定 VideoFrame 本身能用
  try { const f8 = new VideoFrame(new Uint8Array(w * h * 3 / 2), { format: 'I420', codedWidth: w, codedHeight: h, timestamp: 0 }); res.push('8-bit I420：可以'); f8.close(); }
  catch (e) { res.push(`8-bit I420：不行（${e.name}: ${e.message}）`); }
  if (frame) {
    try {
      let chunks = 0, meta = null, err = null;
      const enc = new VideoEncoder({ output: (c, m) => { chunks++; if (m && m.decoderConfig) meta = m.decoderConfig; }, error: e => { err = e; } });
      enc.configure({ codec: 'hvc1.2.4.L93.B0', width: w, height: h, bitrate: 2e6, framerate: 30 });
      enc.encode(frame, { keyFrame: true });
      await enc.flush(); enc.close();
      res.push(err ? `壓 HEVC Main10：不行（${err.message}）` : `壓 HEVC Main10：${chunks ? '可以' : '沒有輸出'}（色彩標記 ${meta && meta.colorSpace ? JSON.stringify(meta.colorSpace) : '沒有'}）`);
    } catch (e) { res.push(`壓 HEVC Main10：不行（${e.name}: ${e.message}）`); }
    frame.close();
  }
  // HDR 畫布：Safari 有沒有支援 HDR 色彩空間的 canvas（另一條疊字的路）
  for (const csName of ['rec2100-hlg', 'rec2100-pq', 'display-p3']) {
    try { const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d', { colorSpace: csName }); res.push(`canvas ${csName}：${x && x.getContextAttributes().colorSpace === csName ? '可以' : '不行'}`); }
    catch (e) { res.push(`canvas ${csName}：不行（${e.message}）`); }
  }
  return '\n  ' + res.join('\n  ');
}

/* ---------- 2. 讀影片、看解碼出來的畫面是什麼格式 ---------- */
let file = null, vt = null, at = null, info = {};

async function onPick(f) {
  file = f;
  $('#runHdr').disabled = $('#runSdr').disabled = true;
  $('#outSec').hidden = true;
  status('讀取影片中…');
  log('');
  log('== 影片');
  try {
    const input = new Input({ source: new BlobSource(f), formats: ALL_FORMATS });
    vt = await input.getPrimaryVideoTrack();
    at = await input.getPrimaryAudioTrack();
    if (!vt) { log('找不到影像軌'); status('這個檔案沒有影像'); return; }
    const stats = await vt.computePacketStats(120);
    info = {
      codec: vt.codec, param: await vt.getCodecParameterString(),
      coded: [vt.codedWidth, vt.codedHeight], display: [vt.displayWidth, vt.displayHeight], rotation: vt.rotation,
      colorSpace: await vt.getColorSpace(), hdr: await vt.hasHighDynamicRange(),
      duration: +(await vt.computeDuration()).toFixed(2), fps: +stats.averagePacketRate.toFixed(2), bitrate: Math.round(stats.averageBitrate),
    };
    log('檔案:', f.name, f.type, `${(f.size / 1048576).toFixed(1)}MB`);
    log('影像:', info);
    log('聲音:', at ? { codec: at.codec, rate: at.sampleRate, ch: at.numberOfChannels } : '沒有');
    status('檢查解碼後的畫面格式…');
    info.probe = await probeDecode({});
    log('解碼（預設）:', info.probe);
    info.useSoftware = false;
    if (!info.probe.ok10) {
      const sw = await probeDecode({ hardwareAcceleration: 'prefer-software' });
      log('解碼（軟體）:', sw);
      if (sw.ok10) { info.useSoftware = true; info.probe = sw; }
    }
    $('#runHdr').disabled = $('#runSdr').disabled = false;
    if (!info.hdr) {
      log('注意：這支影片不是 HDR（一般顏色）。要測 HDR 請換一支相簿裡有「HDR」標示的影片。');
      status(`這支影片不是 HDR（${info.codec === 'avc' ? 'H.264、' : ''}一般顏色），請換一支有「HDR」標示的影片。如果找不到，可能是相機格式設成「最相容」`);
      return;
    }
    status(info.probe.ok10 ? '可以拿到 10-bit 畫面，按「保留 HDR 版」試試看' : '拿不到 10-bit 畫面，HDR 版可能會失敗，還是可以試');
  } catch (e) {
    log('讀取失敗:', e.message);
    status('讀取失敗：' + e.message);
  }
}

async function probeDecode(extra) {
  const res = { supported: false };
  try {
    const cfg = Object.assign({}, await vt.getDecoderConfig(), extra);
    res.supported = (await VideoDecoder.isConfigSupported(cfg)).supported;
    if (!res.supported) return res;
    const frames = [];
    let err = null;
    const dec = new VideoDecoder({ output: fr => frames.push(fr), error: e => { err = e; } });
    dec.configure(cfg);
    const sink = new EncodedPacketSink(vt);
    let n = 0;
    for await (const p of sink.packets()) {
      dec.decode(p.toEncodedVideoChunk());
      if (++n >= 12) break;
    }
    await Promise.race([dec.flush(), sleep(5000)]);
    if (err) res.error = err.message;
    const fr = frames[0];
    if (fr) {
      res.format = fr.format;
      res.coded = [fr.codedWidth, fr.codedHeight];
      res.visible = fr.visibleRect ? [fr.visibleRect.x, fr.visibleRect.y, fr.visibleRect.width, fr.visibleRect.height] : null;
      res.colorSpace = fr.colorSpace && fr.colorSpace.toJSON ? fr.colorSpace.toJSON() : null;
      try {
        const size = fr.allocationSize();
        const buf = new ArrayBuffer(size);
        const layout = await fr.copyTo(buf);
        res.copyOK = true;
        res.layout = layout;
        if (/P1[02]/.test(fr.format || '')) {   // 10-bit：看亮度數值有沒有超過 8-bit 的 255
          const y = new Uint16Array(buf, layout[0].offset, Math.min(200000, (size - layout[0].offset) >> 1));
          let max = 0; for (let i = 0; i < y.length; i++) if (y[i] > max) max = y[i];
          res.maxY = max;
        }
      } catch (e) { res.copyOK = false; res.copyError = e.message; }
    }
    res.frames = frames.length;
    res.ok10 = !!(res.copyOK && res.format === 'I420P10');
    frames.forEach(f => f.close());
    dec.close();
  } catch (e) { res.error = e.message; }
  return res;
}

/* ---------- 3. 浮水印圖層（照影片的旋轉方向畫，存回去後是正的） ---------- */
function makeOverlay(w, h, rotation) {
  const rot = ((rotation % 360) + 360) % 360;
  const dw = rot % 180 ? h : w, dh = rot % 180 ? w : h;
  const disp = document.createElement('canvas'); disp.width = dw; disp.height = dh;
  const x = disp.getContext('2d');
  const px = Math.round(Math.min(dw, dh) * 0.07);
  x.font = `700 ${px}px -apple-system, "PingFang TC", sans-serif`;
  x.textAlign = 'right'; x.textBaseline = 'alphabetic';
  x.shadowColor = 'rgba(0,0,0,0.55)'; x.shadowBlur = px * 0.18; x.shadowOffsetY = px * 0.04;
  x.fillStyle = '#ffffff';
  x.fillText('© HDR TEST', dw - Math.min(dw, dh) * 0.05, dh - Math.min(dw, dh) * 0.06);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d');
  cx.translate(w / 2, h / 2); cx.rotate(-rot * Math.PI / 180); cx.drawImage(disp, -dw / 2, -dh / 2);
  const all = cx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if (all[(yy * w + xx) * 4 + 3]) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
  x0 &= ~1; y0 &= ~1; x1 = Math.min(w, (x1 + 2) & ~1); y1 = Math.min(h, (y1 + 2) & ~1);   // 對齊 2 的倍數（色彩平面是一半大小）
  return { canvas: c, x0, y0, x1, y1, data: cx.getImageData(x0, y0, x1 - x0, y1 - y0).data };
}

// 一般顏色（sRGB）→ HDR 的 10-bit YCbCr（BT.2020），讓白字在 HDR 影片上是「參考白」亮度，不會刺眼
const srgbToLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
function hlgOETF(e) { const a = 0.17883277, b = 0.28466892, c = 0.55991073; return e <= 1 / 12 ? Math.sqrt(3 * e) : a * Math.log(12 * e - b) + c; }
function pqOETF(l) {
  const m1 = 2610 / 16384, m2 = 2523 / 4096 * 128, c1 = 3424 / 4096, c2 = 2413 / 4096 * 32, c3 = 2392 / 4096 * 32;
  const p = Math.pow(Math.max(0, l), m1); return Math.pow((c1 + c2 * p) / (1 + c3 * p), m2);
}
function rgbToHdrYuv(r8, g8, b8, transfer) {
  const r = srgbToLin(r8 / 255), g = srgbToLin(g8 / 255), b = srgbToLin(b8 / 255);
  // BT.709 → BT.2020 原色
  const R = 0.6274 * r + 0.3293 * g + 0.0433 * b, G = 0.0691 * r + 0.9195 * g + 0.0114 * b, B = 0.0164 * r + 0.0880 * g + 0.8956 * b;
  const f = transfer === 'pq' ? v => pqOETF(v * 203 / 10000) : v => hlgOETF(v * 0.265);   // 參考白：PQ 203 nits、HLG 75%
  const Rp = f(R), Gp = f(G), Bp = f(B);
  const Y = 0.2627 * Rp + 0.6780 * Gp + 0.0593 * Bp;
  const Cb = (Bp - Y) / 1.8814, Cr = (Rp - Y) / 1.4746;
  return [64 + 876 * Y, 512 + 896 * Cb, 512 + 896 * Cr];
}

function prepareHdrOverlay(ov, transfer) {
  const n = (ov.x1 - ov.x0) * (ov.y1 - ov.y0);
  ov.Y = new Float32Array(n); ov.U = new Float32Array(n); ov.V = new Float32Array(n); ov.A = new Float32Array(n);
  const cache = new Map();
  for (let i = 0; i < n; i++) {
    const a = ov.data[i * 4 + 3] / 255; ov.A[i] = a;
    if (!a) continue;
    const key = (ov.data[i * 4] << 16) | (ov.data[i * 4 + 1] << 8) | ov.data[i * 4 + 2];
    let yuv = cache.get(key);
    if (!yuv) { yuv = rgbToHdrYuv(ov.data[i * 4], ov.data[i * 4 + 1], ov.data[i * 4 + 2], transfer); cache.set(key, yuv); }
    ov.Y[i] = yuv[0]; ov.U[i] = yuv[1]; ov.V[i] = yuv[2];
  }
}

// 把浮水印疊到 I420P10 畫面上（只動浮水印那一小塊）
function compositeI420P10(u16, layout, ov) {
  const Yo = layout[0].offset >> 1, Ys = layout[0].stride >> 1;
  const Uo = layout[1].offset >> 1, Us = layout[1].stride >> 1;
  const Vo = layout[2].offset >> 1, Vs = layout[2].stride >> 1;
  const bw = ov.x1 - ov.x0;
  for (let y = ov.y0; y < ov.y1; y++) {
    for (let x = ov.x0; x < ov.x1; x++) {
      const i = (y - ov.y0) * bw + (x - ov.x0), a = ov.A[i];
      if (!a) continue;
      const p = Yo + y * Ys + x;
      u16[p] = Math.round(u16[p] * (1 - a) + ov.Y[i] * a);
    }
  }
  for (let cy = ov.y0 >> 1; cy < ov.y1 >> 1; cy++) {
    for (let cx = ov.x0 >> 1; cx < ov.x1 >> 1; cx++) {
      let a = 0, u = 0, v = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const i = (cy * 2 + dy - ov.y0) * bw + (cx * 2 + dx - ov.x0), ai = ov.A[i];
        a += ai; u += ov.U[i] * ai; v += ov.V[i] * ai;
      }
      if (!a) continue;
      u /= a; v /= a; a /= 4;
      const pu = Uo + cy * Us + cx, pv = Vo + cy * Vs + cx;
      u16[pu] = Math.round(u16[pu] * (1 - a) + u * a);
      u16[pv] = Math.round(u16[pv] * (1 - a) + v * a);
    }
  }
}

/* ---------- 4. 轉檔 ---------- */
async function transcode(mode) {
  const hdr = mode === 'hdr';
  const fps = info.fps || 30;
  const N = Math.min(TEST_SECONDS, info.duration || TEST_SECONDS);
  const decCfg = Object.assign({}, await vt.getDecoderConfig(), info.useSoftware ? { hardwareAcceleration: 'prefer-software' } : {});
  let encoder = null, overlay = null, canvas = null, ctx = null, hdrCs = null, idx = 0, w = 0, h = 0, err = null;
  const chunks = [];
  const queue = [];
  const decoder = new VideoDecoder({ output: f => queue.push(f), error: e => { err = e; } });
  decoder.configure(decCfg);

  async function setup(frame) {
    w = frame.visibleRect ? frame.visibleRect.width : frame.codedWidth;
    h = frame.visibleRect ? frame.visibleRect.height : frame.codedHeight;
    overlay = makeOverlay(w, h, info.rotation || 0);
    const big = w * h > 1920 * 1088;
    const cfg = hdr
      ? { codec: big ? 'hvc1.2.4.L153.B0' : 'hvc1.2.4.L123.B0', width: w, height: h, bitrate: Math.max(info.bitrate * 1.3 || 0, big ? 40e6 : 15e6), framerate: fps }
      : { codec: big ? 'avc1.640033' : 'avc1.640028', width: w, height: h, bitrate: Math.max(info.bitrate * 1.3 || 0, big ? 40e6 : 15e6), framerate: fps };
    const sup = await VideoEncoder.isConfigSupported(cfg);
    if (!sup.supported) throw new Error(`這支手機不能用 ${cfg.codec} 壓縮 ${w}×${h}`);
    encoder = new VideoEncoder({ output: (c, m) => chunks.push({ c, m }), error: e => { err = e; } });
    encoder.configure(cfg);
    log(`編碼設定（${mode}）:`, cfg);
    if (hdr) {
      if (frame.format !== 'I420P10') throw new Error(`解碼出來的畫面格式是 ${frame.format}，拿不到 10-bit 資料，沒辦法保留 HDR`);
      const fcs = frame.colorSpace && frame.colorSpace.toJSON ? frame.colorSpace.toJSON() : {};
      const tcs = info.colorSpace || {};
      const transfer = fcs.transfer === 'pq' || tcs.transfer === 'pq' ? 'pq' : 'hlg';
      hdrCs = { primaries: 'bt2020', transfer, matrix: 'bt2020-ncl', fullRange: false };
      prepareHdrOverlay(overlay, transfer);
      log('HDR 色彩（輸出）:', hdrCs, '原畫面標記:', fcs);
    } else {
      canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      ctx = canvas.getContext('2d');
    }
  }

  async function handle(frame) {
    try {
      if (frame.timestamp >= N * 1e6) return;
      if (!encoder) await setup(frame);
      const dur = frame.duration || Math.round(1e6 / fps);
      let out;
      if (hdr) {
        const cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
        const layout = [{ offset: 0, stride: w * 2 }, { offset: w * h * 2, stride: cw * 2 }, { offset: w * h * 2 + cw * ch * 2, stride: cw * 2 }];
        const buf = new ArrayBuffer(w * h * 2 + cw * ch * 4);
        await frame.copyTo(buf, { layout });
        compositeI420P10(new Uint16Array(buf), layout, overlay);
        out = new VideoFrame(buf, { format: 'I420P10', codedWidth: w, codedHeight: h, timestamp: frame.timestamp, duration: dur, colorSpace: hdrCs, layout });
      } else {
        ctx.drawImage(frame, 0, 0, w, h);
        ctx.drawImage(overlay.canvas, 0, 0);
        out = new VideoFrame(canvas, { timestamp: frame.timestamp, duration: dur });
      }
      encoder.encode(out, { keyFrame: idx % Math.max(1, Math.round(fps * 2)) === 0 });
      out.close();
      idx++;
      progress(Math.min(1, frame.timestamp / 1e6 / N));
      status(`處理中：第 ${idx} 個畫面`);
      while (encoder.encodeQueueSize > 4) await sleep(2);
    } finally { frame.close(); }
  }
  const drain = async limit => { while (queue.length > limit) await handle(queue.shift()); };

  const sink = new EncodedPacketSink(vt);
  for await (const p of sink.packets()) {
    if (err) throw err;
    if (p.timestamp > N + 1) break;
    decoder.decode(p.toEncodedVideoChunk());
    await drain(2);
    while (decoder.decodeQueueSize > 6) { await sleep(2); await drain(2); }
  }
  let flushed = false;
  decoder.flush().then(() => { flushed = true; }, e => { err = e; flushed = true; });
  while (!flushed || queue.length) { await drain(0); if (!flushed) await sleep(4); }
  decoder.close();
  if (err) throw err;
  if (!encoder) throw new Error('沒有解出任何畫面');
  await encoder.flush();
  encoder.close();
  if (err) throw err;

  // 聲音：原封不動複製（不重新壓縮）
  const audio = [];
  let audioCfg = null;
  if (at && at.codec) {
    audioCfg = await at.getDecoderConfig();
    for await (const p of new EncodedPacketSink(at).packets()) { if (p.timestamp >= N) break; audio.push(p); }
  }
  status('封裝成影片檔…');
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const vsrc = new EncodedVideoPacketSource(hdr ? 'hevc' : 'avc');
  output.addVideoTrack(vsrc, { rotation: info.rotation || 0 });
  let asrc = null;
  if (audio.length) { asrc = new EncodedAudioPacketSource(at.codec); output.addAudioTrack(asrc); }
  await output.start();
  let vi = 0, ai = 0, firstV = true, firstA = true;
  while (vi < chunks.length || ai < audio.length) {
    const vt_ = vi < chunks.length ? chunks[vi].c.timestamp / 1e6 : Infinity;
    const at_ = ai < audio.length ? audio[ai].timestamp : Infinity;
    if (vt_ <= at_) {
      const { c, m } = chunks[vi++];
      let meta = m;
      if (firstV) {
        meta = Object.assign({}, m, { decoderConfig: Object.assign({}, m && m.decoderConfig, hdr && !(m && m.decoderConfig && m.decoderConfig.colorSpace) ? { colorSpace: hdrCs } : {}) });
        log('編碼器給的設定:', m && m.decoderConfig ? { codec: m.decoderConfig.codec, colorSpace: m.decoderConfig.colorSpace || null } : null);
        firstV = false;
      }
      await vsrc.add(EncodedPacket.fromEncodedChunk(c), meta);
    } else {
      await asrc.add(audio[ai++], firstA ? { decoderConfig: audioCfg } : undefined);
      firstA = false;
    }
  }
  await output.finalize();
  const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
  const outFile = new File([blob], hdr ? 'hdr_test_HDR.mp4' : 'hdr_test_SDR.mp4', { type: 'video/mp4' });
  // 檢查輸出檔
  const chk = new Input({ source: new BlobSource(outFile), formats: ALL_FORMATS });
  const ovt = await chk.getPrimaryVideoTrack();
  const outInfo = { codec: ovt.codec, param: await ovt.getCodecParameterString(), size: `${(outFile.size / 1048576).toFixed(1)}MB`, colorSpace: await ovt.getColorSpace(), hdr: await ovt.hasHighDynamicRange(), rotation: ovt.rotation, audio: !!(await chk.getPrimaryAudioTrack()) };
  return { file: outFile, frames: idx, outInfo };
}

let lastFile = null;
async function run(mode) {
  if (!vt) return;
  $('#runHdr').disabled = $('#runSdr').disabled = true;
  $('#outSec').hidden = true;
  progress(0);
  const t0 = performance.now();
  log('');
  log(`== 試做 ${mode === 'hdr' ? '保留 HDR 版' : '一般顏色版'}`);
  try {
    const r = await transcode(mode);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    log('成功:', { 畫面數: r.frames, 秒數: secs, 輸出: r.outInfo });
    lastFile = r.file;
    const v = $('#outVideo');
    if (v.src) URL.revokeObjectURL(v.src);
    v.src = URL.createObjectURL(r.file);
    $('#outSec').hidden = false;
    status(`做好了（${secs} 秒）。${mode === 'hdr' ? (r.outInfo.hdr ? '輸出檔有 HDR 標記。' : '注意：輸出檔沒有 HDR 標記。') : ''}按「存到相簿」存起來比較`);
  } catch (e) {
    log('失敗:', e && e.message ? e.message : String(e));
    status('失敗：' + (e && e.message ? e.message : e));
  } finally {
    progress(null);
    $('#runHdr').disabled = $('#runSdr').disabled = false;
  }
}

$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', e => { if (e.target.files[0]) onPick(e.target.files[0]); e.target.value = ''; });
$('#runHdr').addEventListener('click', () => run('hdr'));
$('#runSdr').addEventListener('click', () => run('sdr'));
$('#share').addEventListener('click', async () => {
  if (!lastFile) return;
  if (navigator.canShare && navigator.canShare({ files: [lastFile] })) {
    try { await navigator.share({ files: [lastFile] }); } catch (e) { /* 取消 */ }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(lastFile); a.download = lastFile.name; a.click();
  }
});
$('#copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(lines.join('\n')); $('#copy').textContent = '已複製，貼給我就好'; }
  catch (e) { $('#copy').textContent = '複製失敗，請長按下面的文字選取'; }
  setTimeout(() => { $('#copy').textContent = '複製測試結果'; }, 2500);
});

// 給自動測試用
window.__hdrtest = { onPick, run, get info() { return info; }, lines, rgbToHdrYuv, compositeI420P10, prepareHdrOverlay, makeOverlay };
envReport();
