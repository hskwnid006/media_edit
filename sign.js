'use strict';
// 我的簽名：用手指畫簽名 → 存在這支手機的 App 裡（localStorage，不會上傳）→ 編輯時放到照片／影片上，可以換顏色、調透明度。
// 筆跡存成「一筆一筆的軌跡」（不是圖片），放到 4K 影片或原尺寸照片上，都是照那個大小重新畫，所以很清楚。
// 匯出：透明背景的 PNG，裡面另外藏一份筆跡資料（PNG 的 tEXt 區塊），匯入時讀回來，跟原本完全一樣。
// 跟 app.js 共用：state、render、makeCanvas、toast、COLORS、IC、nextId、invalidate、luminance、clamp、hasText、wmLayout…

const SIG_KEY = 'media_edit_signatures_v1';
const SIG_STYLE_KEY = 'media_edit_sig_style_v1';
const SIG_ASKED_KEY = 'media_edit_sig_backup_asked_v1';
const DRAW_OP_KEY = 'media_edit_draw_opacity_v1';   // 畫簽名時上次用的透明度
const SIG_CHUNK = 'media-edit-signature';   // PNG 裡藏筆跡資料的標籤
const SIG_MAX = 30;                         // 最多存幾個
const SIG_INK = '#1D1D1F';                  // 畫的時候、清單裡的筆跡顏色（深黑，淺色主題）
const SIG_EXPORT_W = 1200;                  // 匯出 PNG 的寬度
const SIG_EXPORT_INK = '#1A1917';           // 匯出 PNG 的筆跡顏色（深色，在相簿裡看得到）
const SIG_RASTER_MAX = 4096;                // 放到照片上時，簽名最多畫成多大（再大就放大顯示）
const LANDSCAPE_PHONE = '(orientation: landscape) and (max-height: 520px) and (pointer: coarse)';   // 手機橫著拿（跟 app.css 一樣）

const IC_SIG = {
  undo: '<svg class="ic" viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  redo: '<svg class="ic" viewBox="0 0 24 24"><path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
  trash: '<svg class="ic" viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
  back: '<svg class="ic" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
};

const sig = {
  list: loadSigs(),
  style: loadSigStyle(),   // 放到照片上時的顏色、透明度（沿用上次）
  back: 'home',            // 畫完回到哪裡：'home'（我的簽名頁）或 'editor'（編輯中的照片）
  files: new Map(),        // 先做好的匯出檔（iPhone 規定要在按下按鈕的當下叫出分享選單，來不及現做）
  thumbs: new Map(),       // 清單用的小圖
};

// 簽名有兩種：手畫的（strokes：一筆一筆的軌跡）、照片去背的（kind 'img'：img 是去背後的 PNG，mono＝單色可換顏色）
function validSig(o) {
  if (!o || typeof o.id !== 'string' || !(o.w > 0) || !(o.h > 0)) return false;
  if (o.kind === 'img') return typeof o.img === 'string' && o.img.startsWith('data:image/png;base64,');
  return Array.isArray(o.strokes) && o.strokes.length > 0
    && o.strokes.every(a => Array.isArray(a) && a.length >= 3 && a.length % 3 === 0 && a.every(v => typeof v === 'number' && isFinite(v)));
}
function loadSigs() {
  try { const l = JSON.parse(localStorage.getItem(SIG_KEY) || '[]'); return Array.isArray(l) ? l.filter(validSig) : []; }
  catch (e) { return []; }
}
function saveSigs() {
  try { localStorage.setItem(SIG_KEY, JSON.stringify(sig.list)); return true; }
  catch (e) { toast('手機空間不夠，沒有存成功'); return false; }
}
function loadSigStyle() {
  const d = { color: '#ffffff', opacity: 80 };
  try { return Object.assign(d, JSON.parse(localStorage.getItem(SIG_STYLE_KEY) || '{}')); } catch (e) { return d; }
}
function saveSigStyle() { try { localStorage.setItem(SIG_STYLE_KEY, JSON.stringify(sig.style)); } catch (e) {} }
// 跟系統說「這個 App 的資料不要自動清掉」（手機空間快滿時）
function requestPersist() { try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {} }

/* ---------- 畫筆跡 ----------
   一筆 = [x, y, 粗細, x, y, 粗細, …]。用中點連成平滑曲線；每一小段用那一點的粗細，圓頭接起來看不出接縫。
   一筆有 n 個點時分成 n 段：第 0 段 起點→第 0、1 點中間；中間各段是彎曲線；最後一段接到最後一點。
   邊畫邊顯示時，每多一個點就能畫前一段，放開手指再補最後一段，跟整筆重畫結果一樣。 */
function inkStyle(ctx, color) {
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
}
function strokePiece(ctx, a, i, k) {
  const n = a.length / 3;
  const X = j => a[j * 3] * k, Y = j => a[j * 3 + 1] * k, Wd = j => a[j * 3 + 2] * k;
  ctx.beginPath();
  if (n === 1) { ctx.arc(X(0), Y(0), Wd(0) / 2, 0, Math.PI * 2); ctx.fill(); return; }
  if (i === 0) {
    ctx.moveTo(X(0), Y(0)); ctx.lineTo((X(0) + X(1)) / 2, (Y(0) + Y(1)) / 2);
    ctx.lineWidth = (Wd(0) + Wd(1)) / 2;
  } else if (i >= n - 1) {
    ctx.moveTo((X(n - 2) + X(n - 1)) / 2, (Y(n - 2) + Y(n - 1)) / 2); ctx.lineTo(X(n - 1), Y(n - 1));
    ctx.lineWidth = Wd(n - 1);
  } else {
    ctx.moveTo((X(i - 1) + X(i)) / 2, (Y(i - 1) + Y(i)) / 2);
    ctx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    ctx.lineWidth = Wd(i);
  }
  ctx.stroke();
}
function drawStroke(ctx, a, k) {
  const n = a.length / 3;
  if (n === 1) { strokePiece(ctx, a, 0, k); return; }
  for (let i = 0; i < n; i++) strokePiece(ctx, a, i, k);
}
// 照片去背的簽名：解碼好的圖片（第一次用到時才解碼；解碼好之後重畫清單和照片）
const sigImgs = new Map();
function sigImg(s) {
  let e = sigImgs.get(s.id);
  if (!e) {
    e = { img: new Image(), ready: false };
    sigImgs.set(s.id, e);
    e.img.onload = () => {
      e.ready = true;
      sig.thumbs.delete(s.id); sig.files.delete(s.id);
      if (state.page === 'sigs') { renderSigs(); prepareExports(); }
      render();
    };
    e.img.src = s.img;
  }
  return e.ready ? e.img : null;
}
const sigReady = s => s.kind !== 'img' || !!sigImg(s);
function drawSigInk(ctx, s, k, color) {
  if (s.kind === 'img') {
    const im = sigImg(s);
    if (!im) return;
    const w = Math.max(1, Math.round(s.w * k)), h = Math.max(1, Math.round(s.h * k));
    if (s.mono === false) { ctx.drawImage(im, 0, 0, w, h); return; }   // 保留原本的顏色
    const t = makeCanvas(w, h), tx = t.getContext('2d');   // 單色：只用透明度，塗上指定的顏色
    tx.imageSmoothingQuality = 'high';
    tx.drawImage(im, 0, 0, w, h);
    tx.globalCompositeOperation = 'source-in';
    tx.fillStyle = color; tx.fillRect(0, 0, w, h);
    ctx.drawImage(t, 0, 0);
    return;
  }
  inkStyle(ctx, color);
  for (const a of s.strokes) drawStroke(ctx, a, k);
}
// 把簽名畫成寬 pxW 的透明圖（筆跡不透明；透明度在疊上照片時才套用，筆畫交叉的地方才不會比較深）
function sigCanvas(s, pxW, color) {
  const k = pxW / s.w;
  const c = makeCanvas(Math.max(1, Math.ceil(s.w * k)), Math.max(1, Math.ceil(s.h * k)));
  drawSigInk(c.getContext('2d'), s, k, color);
  return c;
}
// 把簽名置中縮進一個框裡（清單、卡片用）
function sigFit(s, w, h, color, pad = 0.12) {
  const c = makeCanvas(w, h), x = c.getContext('2d');
  const k = Math.min(w * (1 - 2 * pad) / s.w, h * (1 - 2 * pad) / s.h);
  x.translate((w - s.w * k) / 2, (h - s.h * k) / 2);
  drawSigInk(x, s, k, color);
  return c;
}

// 照片／影片上的簽名（app.js 的 drawStickers 呼叫；畫布已經移到簽名中心、轉好角度）
function drawSigSticker(ctx, st, W) {
  const dw = st.w * W, dh = dw * st.ar;
  const px = clamp(Math.round(dw / 4) * 4, 8, SIG_RASTER_MAX);
  const key = `${px}|${st.color}|${sigReady(st.sig)}`;
  if (!st._r || st._r.key !== key) st._r = { key, c: sigCanvas(st.sig, px, st.color) };
  ctx.globalAlpha = clamp(st.opacity / 100, 0, 1);
  ctx.drawImage(st._r.c, -dw / 2, -dh / 2, dw, dh);
}

/* ---------- 放到照片上 ---------- */
function addSigToItem(s) {
  const it = state.items[state.cur];
  if (!it || !it.prev || state.busy) return;
  const W = it.prev.width, H = it.prev.height, ar = s.h / s.w;
  let w = 0.36;                                   // 一開始佔寬度 36%
  if (w * W * ar > 0.22 * H) w = 0.22 * H / (W * ar);   // 太高的簽名，高度最多 22%
  const m = Math.min(W, H) * 0.04, hpx = w * W * ar;
  let cy = H - m - hpx / 2;
  // 右下角已經有文字：放在文字上面
  const brText = it.texts.find(t => (t.text || '').trim() && t.pos === 'br');
  if (brText) {
    const L = wmLayout(makeCanvas(1, 1).getContext('2d'), W, H, brText);
    if (L) cy = L.cy - L.boxH / 2 - m * 0.5 - hpx / 2;
  }
  const st = {
    id: nextId++, sig: s, src: sigFit(s, 160, 160, SIG_INK, 0.05), ar,
    cx: (W - m - w * W / 2) / W, cy: clamp(cy / H, 0, 1), w, rot: 0, shape: 'rect',
    color: sig.style.color, opacity: s.opacity || sig.style.opacity,   // 透明度先用簽名自己的（我的簽名裡設的）
  };
  it.stickers.push(st);
  state.sel = { type: 'sticker', id: st.id };
  state.tab = 'sig';
  invalidate();
  render();
}
function selectedSig() {
  const it = state.items[state.cur];
  if (!it || !state.sel || state.sel.type !== 'sticker') return null;
  const st = it.stickers.find(x => x.id === state.sel.id);
  return st && st.sig ? st : null;
}
// 簽名分頁的透明度、顏色要改哪一個：選中的那個；沒選的話，就是這張照片上最後放的簽名（只改這張，存好的簽名不會變）
function targetSig() {
  const it = state.items[state.cur];
  if (!it) return null;
  return selectedSig() || [...it.stickers].reverse().find(x => x.sig) || null;
}

/* ---------- 編輯頁的「簽名」分頁 ---------- */
function sigThumb(s) {
  if (!sig.thumbs.has(s.id)) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    sig.thumbs.set(s.id, sigFit(s, Math.round(84 * dpr), Math.round(56 * dpr), SIG_INK));
  }
  const src = sig.thumbs.get(s.id), c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  c.style.opacity = String((s.opacity || 100) / 100);   // 簽名自己的透明度
  return c;
}
function renderSigTab(cur) {
  const box = $('#sigList');
  box.textContent = '';
  const add = document.createElement('button');
  add.className = 'sgi add'; add.innerHTML = IC.plus; add.setAttribute('aria-label', '畫一個新簽名');
  add.disabled = state.busy;
  add.addEventListener('click', () => openDraw('editor'));
  box.appendChild(add);
  const st = targetSig();
  const selSigId = st && st.sig ? st.sig.id : null;
  for (const s of sig.list) {
    const b = document.createElement('button');
    b.className = 'sgi' + (selSigId && s.id === selSigId ? ' on' : ''); b.setAttribute('aria-label', '把這個簽名放到這' + unitOne(cur));
    b.disabled = state.busy || !cur || !cur.prev;
    b.appendChild(sigThumb(s));
    b.addEventListener('click', () => addSigToItem(s));
    box.appendChild(b);
  }
  const look = st || sig.style;
  $('#sigOpts').classList.toggle('off', !st);
  const op = $('#sigOpacity');
  op.disabled = !st || state.busy;
  op.value = look.opacity;
  $('#sigOpacityOut').textContent = `${look.opacity}%`;
  setRangeFill(op);
  const colorOk = !!st && !(st.sig.kind === 'img' && st.sig.mono === false);   // 保留原本顏色的照片簽名不能換顏色
  $('#sigSwatches').classList.toggle('off', !!st && !colorOk);
  document.querySelectorAll('#sigSwatches .sw').forEach(b => { b.disabled = !colorOk || state.busy; });
  document.querySelectorAll('#sigSwatches .sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === look.color));
  const custom = $('#sigSwatches .sw.custom'), isCustom = !COLORS.includes(look.color);
  custom.classList.toggle('on', isCustom);
  custom.style.background = isCustom ? look.color : '';
  custom.style.color = isCustom ? (luminance(look.color) > 0.5 ? '#010102' : '#fff') : '';
  custom.querySelector('input').disabled = !colorOk || state.busy;
}
function setSigLook(patch) {
  const st = targetSig();
  if (!st || state.busy) return;
  Object.assign(st, patch);
  Object.assign(sig.style, patch);
  saveSigStyle();
  invalidate();
  render();
}

/* ---------- 頁面切換 ---------- */
function showPage(page) {
  state.page = page;
  $('#sigs').hidden = page !== 'sigs';
  $('#draw').hidden = page !== 'draw';
  $('#collage').hidden = page !== 'collage';
  $('#cut').hidden = page !== 'cut';
  $('#stks').hidden = page !== 'stks';
  render();
  if (page === 'main' && state.pendingReload && !state.items.length) location.reload();
}
function openSigs() { showPage('sigs'); renderSigs(); prepareExports(); }
function closeSigs() { showPage('main'); }

/* ---------- 我的簽名（清單） ---------- */
function renderSigs() {
  const n = sig.list.length;
  $('#sigsLbl').textContent = `My Signatures · ${String(n).padStart(2, '0')} / ${SIG_MAX}`;
  $('#sigsLead').hidden = n > 0;
  $('#sigExportAll').disabled = !n;   // 沒有簽名時灰的、不能按
  $('#sigNew').disabled = n >= SIG_MAX;
  const grid = $('#sigGrid');
  grid.textContent = '';
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  for (const s of sig.list) {
    const card = document.createElement('div');
    card.className = 'sigcard';
    const isImg = s.kind === 'img';
    // 手畫簽名點卡片或「編輯」進入畫筆編輯；照片匯入簽名改為僅供預覽（支援放大縮小檢查）
    const pv = document.createElement('button');
    pv.className = 'sigpv'; pv.setAttribute('aria-label', isImg ? '預覽這個簽名' : '編輯這個簽名');
    const pc = sigFit(s, Math.round(160 * dpr), Math.round(100 * dpr), SIG_INK);
    pc.style.opacity = String((s.opacity || 100) / 100);
    pv.appendChild(pc);
    pv.addEventListener('click', () => { if (isImg) openSigPreview(s); else openDraw('home', s); });
    card.appendChild(pv);
    const acts = document.createElement('div');
    acts.className = 'sigacts';
    const ed = document.createElement('button');
    ed.textContent = isImg ? '預覽' : '編輯';
    ed.addEventListener('click', () => { if (isImg) openSigPreview(s); else openDraw('home', s); });
    const ex = document.createElement('button'); ex.textContent = '匯出';
    ex.addEventListener('click', () => exportSigs([s]));
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '刪除';
    del.addEventListener('click', () => deleteSig(s));
    acts.append(ed, ex, del);
    card.appendChild(acts);
    grid.appendChild(card);
  }
}
async function openSigPreview(s) {
  if (typeof openCanvasZoom !== 'function') return;
  const e = sigImg(s);
  if (!e.ready) {
    await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { e.img = img; e.ready = true; resolve(); };
      img.onerror = reject;
      img.src = s.img;
    }).catch(() => {});
  }
  if (!e.ready || !e.img.naturalWidth) { toast('簽名載入中，請稍後再試'); return; }
  const w = e.img.naturalWidth, h = e.img.naturalHeight;
  const cv = makeCanvas(w, h);
  const ctx = cv.getContext('2d');
  ctx.globalAlpha = (s.opacity || 100) / 100;
  ctx.drawImage(e.img, 0, 0, w, h);
  openCanvasZoom(cv, w, h);
}
async function deleteSig(s) {
  if (!await ask({ t: '刪除這個簽名？', d: '已經放到照片或影片上的不會受影響。', ok: '刪除', danger: true })) return;
  const i = sig.list.findIndex(x => x.id === s.id);
  if (i < 0) return;
  sig.list.splice(i, 1);
  if (!saveSigs()) { sig.list.splice(i, 0, s); return; }
  sig.files.delete(s.id); sig.thumbs.delete(s.id);
  renderSigs(); render();
}

/* ---------- 匯出／匯入（PNG 裡藏筆跡資料） ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
const latin1 = s => Uint8Array.from(s, ch => ch.charCodeAt(0) & 255);

function pngChunks(u8) {
  const out = [];
  if (u8.length < 8 || u8[0] !== 137 || u8[1] !== 80 || u8[2] !== 78 || u8[3] !== 71) return out;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  for (let p = 8; p + 12 <= u8.length;) {
    const len = dv.getUint32(p), type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    if (p + 12 + len > u8.length) break;
    out.push({ type, start: p, data: u8.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
  }
  return out;
}
function pngAddText(u8, key, text) {
  const iend = pngChunks(u8).find(c => c.type === 'IEND');
  if (!iend) return u8;
  const body = latin1(`tEXt${key}\0${text}`);
  const chunk = new Uint8Array(body.length + 8);
  new DataView(chunk.buffer).setUint32(0, body.length - 4);
  chunk.set(body, 4);
  new DataView(chunk.buffer).setUint32(4 + body.length, crc32(body));
  const out = new Uint8Array(u8.length + chunk.length);
  out.set(u8.subarray(0, iend.start)); out.set(chunk, iend.start); out.set(u8.subarray(iend.start), iend.start + chunk.length);
  return out;
}
function pngReadText(u8, key) {
  for (const c of pngChunks(u8)) {
    if (c.type !== 'tEXt') continue;
    const z = c.data.indexOf(0);
    if (z < 0 || String.fromCharCode(...c.data.subarray(0, z)) !== key) continue;
    let s = ''; for (let i = z + 1; i < c.data.length; i++) s += String.fromCharCode(c.data[i]);
    return s;
  }
  return null;
}
const sigFileName = (s, i) => {
  const d = new Date(s.created || Date.now()), p = n => String(n).padStart(2, '0');
  return `signature-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${i ? '-' + (i + 1) : ''}.png`;
};
async function makeSigFile(s) {
  const c = sigFit(s, SIG_EXPORT_W, Math.max(1, Math.round(SIG_EXPORT_W * (s.h / s.w))), SIG_EXPORT_INK, 0);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  if (!blob) throw new Error('png');
  const data = s.kind === 'img'
    ? { v: 1, id: s.id, created: s.created, kind: 'img', mono: s.mono, opacity: s.opacity, w: s.w, h: s.h, img: s.img }
    : { v: 1, id: s.id, created: s.created, u: s.u, opacity: s.opacity, w: s.w, h: s.h, strokes: s.strokes };
  const u8 = pngAddText(new Uint8Array(await blob.arrayBuffer()), SIG_CHUNK, JSON.stringify(data));
  return new File([u8], sigFileName(s, 0), { type: 'image/png', lastModified: s.created || Date.now() });
}
function sigFile(s) {
  if (!sig.files.has(s.id)) sig.files.set(s.id, makeSigFile(s).catch(e => { sig.files.delete(s.id); throw e; }));
  return sig.files.get(s.id);
}
function prepareExports() { for (const s of sig.list) sigFile(s).catch(() => {}); }

async function exportSigs(list) {
  if (!list.length) return;
  let files;
  try { files = await Promise.all(list.map(sigFile)); } catch (e) { toast('匯出失敗，請再試一次'); return; }
  files = files.map((f, i) => (list.length > 1 ? new File([f], sigFileName(list[i], i), { type: f.type }) : f));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); toastDone('匯出好了'); }
    catch (e) { if (e.name !== 'AbortError') toast('沒有匯出成功，請再按一次'); }
    return;
  }
  // 電腦（沒有分享功能）：直接下載
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  toastDone(`已下載 ${files.length} 個檔案`);
}

// 「匯入」：這個 App 匯出的備份檔 → 直接還原；一般照片（拍的、相簿裡的、別的 App 畫的）→ 進去背頁（cutout.js）
async function importSigFiles(fileList) {
  let added = 0, bad = 0, dup = 0;
  const photos = [];
  for (const f of Array.from(fileList || [])) {
    try {
      const text = /png$/i.test(f.type) || /\.png$/i.test(f.name) ? pngReadText(new Uint8Array(await f.arrayBuffer()), SIG_CHUNK) : null;
      if (!text) { if (isImage(f)) photos.push(f); else bad++; continue; }
      const o = JSON.parse(text);
      if (!validSig(o)) { bad++; continue; }
      if (sig.list.some(x => x.id === o.id)) { dup++; continue; }
      if (sig.list.length >= SIG_MAX) { toast(`最多存 ${SIG_MAX} 個簽名`); break; }
      const op = o.opacity > 0 ? clamp(Math.round(o.opacity), 10, 100) : undefined;
      sig.list.unshift(o.kind === 'img'
        ? { id: o.id, created: o.created || Date.now(), kind: 'img', mono: o.mono !== false, opacity: op, w: o.w, h: o.h, img: o.img }
        : { id: o.id, created: o.created || Date.now(), u: o.u ? 1 : undefined, opacity: op, w: o.w, h: o.h, strokes: o.strokes });
      added++;
    } catch (e) { bad++; }
  }
  if (photos.length && !added && !dup && !bad) {   // 只有一般照片：去背
    if (photos.length > 1) toast('一次去背一張，先處理第一張', 3000);
    openCut(photos[0], 'sigs');
    return;
  }
  if (added && !saveSigs()) { sig.list = loadSigs(); renderSigs(); return; }
  if (added) requestPersist();
  renderSigs(); prepareExports(); render();
  if (added) toastDone(`匯入了 ${added} 個簽名`);
  else if (dup && !bad) toast('這個簽名已經在清單裡了');
  else if (bad) toast('這個檔案不是從這個 App 匯出的簽名', 3600);
}

/* ---------- 畫簽名 ---------- */
const pad = $('#pad');
// 畫紙：填滿整個可以畫的區域（App 只能直著用，2026/12/02 使用者要求填滿）。
// 座標用「畫紙單位」：寬固定 1000，高照畫紙的比例（draw.ph），不是螢幕像素；手機大小不同也是同一套座標。
const PAPER_W = 1000;
const PEN_UNIT = 2.5;   // 粗細滑桿 1 格 = 畫紙 2.5 單位
const draw = { strokes: [], redo: [], cur: null, w: 6, op: loadDrawOpacity(), dpr: 1, k: 1, ph: 1600, editing: null, start: '[]', view: { scale: 1, tx: 0, ty: 0 } };
function applyPadZoom() {
  const paper = $('#paper');
  if (!paper) return;
  draw.view.scale = clamp(draw.view.scale, 1, 6);
  if (draw.view.scale <= 1.01) {
    draw.view.scale = 1; draw.view.tx = 0; draw.view.ty = 0;
  } else {
    const maxX = Math.max(40, (paper.clientWidth * draw.view.scale - paper.clientWidth) / 2 + 40);
    const maxY = Math.max(40, (paper.clientHeight * draw.view.scale - paper.clientHeight) / 2 + 40);
    draw.view.tx = clamp(draw.view.tx, -maxX, maxX);
    draw.view.ty = clamp(draw.view.ty, -maxY, maxY);
  }
  pad.style.transform = `translate3d(${draw.view.tx.toFixed(1)}px, ${draw.view.ty.toFixed(1)}px, 0) scale(${draw.view.scale.toFixed(3)})`;
  const title = $('#drawTitle');
  if (title) {
    const base = draw.editing ? '編輯簽名' : '畫簽名';
    title.textContent = draw.view.scale > 1.04 ? `${base} · ${draw.view.scale.toFixed(1)}×` : base;
  }
}
function resetPadZoom() { draw.view.scale = 1; draw.view.tx = 0; draw.view.ty = 0; applyPadZoom(); }
function loadDrawOpacity() { try { return clamp(+localStorage.getItem(DRAW_OP_KEY) || 100, 10, 100); } catch (e) { return 100; } }
// 筆跡的外框（含筆的粗細）
function strokesBox(list) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of list) for (let i = 0; i < a.length; i += 3) {
    const r = a[i + 2] / 2;
    x0 = Math.min(x0, a[i] - r); y0 = Math.min(y0, a[i + 1] - r); x1 = Math.max(x1, a[i] + r); y1 = Math.max(y1, a[i + 1] + r);
  }
  return { x0, y0, x1, y1 };
}
// 打開存好的簽名來編輯：放到畫紙中間（新版存的照原本大小；舊版用螢幕像素存的放大到畫紙寬度的八成）
function placeOnPaper(s) {
  const H = draw.ph;
  const k = s.u ? Math.min(1, (PAPER_W - 60) / s.w, (H - 60) / s.h) : Math.min(PAPER_W * 0.8 / s.w, H * 0.8 / s.h);
  return s.strokes.map(a => a.map((v, i) => (i % 3 === 0 ? round1((v - s.w / 2) * k + PAPER_W / 2) : i % 3 === 1 ? round1((v - s.h / 2) * k + H / 2) : Math.round(v * k * 100) / 100)));
}
function padCtx() { return pad.getContext('2d'); }
// 畫紙填滿可以畫的區域
function paperSize() {
  const wr = $('#padWrap').getBoundingClientRect();
  return { pw: Math.floor(wr.width), ph: Math.floor(wr.height) };
}
// 畫布的像素大小要跟畫面上的大小一致，不然手指和筆跡會對不上。
// iPhone 轉橫／轉直時，resize 事件常常比畫面排好還早，所以：畫面大小一變就重算（ResizeObserver），每次落筆前也再檢查一次
function sizePad() {
  const { pw, ph } = paperSize();
  if (pw < 10 || ph < 10) return;
  const paper = $('#paper');
  paper.style.width = `${pw}px`; paper.style.height = `${ph}px`;
  draw.dpr = Math.min(3, window.devicePixelRatio || 1);
  pad.width = Math.round(pw * draw.dpr); pad.height = Math.round(ph * draw.dpr);
  draw.k = pw / PAPER_W;
  draw.ph = ph / draw.k;   // 畫紙高度（單位）
  redrawPad();
}
function padSizeWrong() {
  const { pw, ph } = paperSize(), dpr = Math.min(3, window.devicePixelRatio || 1);
  return pw >= 10 && (Math.abs(pad.width - Math.round(pw * dpr)) > 1 || Math.abs(pad.height - Math.round(ph * dpr)) > 1 || dpr !== draw.dpr);
}
function redrawPad() {
  const x = padCtx();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, pad.width, pad.height);
  x.setTransform(draw.dpr * draw.k, 0, 0, draw.dpr * draw.k, 0, 0);   // 之後都用畫紙單位畫
  inkStyle(x, SIG_INK);
  for (const a of draw.strokes) drawStroke(x, a, 1);
}
function renderDraw() {
  const has = draw.strokes.length > 0;
  $('#drawSave').disabled = !has;
  $('#undo').disabled = !has;
  $('#redo').disabled = !draw.redo.length;
  $('#padClear').disabled = !has;
  $('#penWOut').textContent = String(draw.w).padStart(2, '0');
  setRangeFill($('#penW'));
  // 透明度：畫的時候就看得到效果
  $('#penOp').value = draw.op;
  $('#penOpOut').textContent = `${draw.op}%`;
  setRangeFill($('#penOp'));
  pad.style.opacity = String(draw.op / 100);
}
// 畫新的簽名，或打開存好的簽名繼續修改（old：要編輯的那個）
function openDraw(back, old) {
  if (state.busy) return;
  if (!old && sig.list.length >= SIG_MAX) { toast(`最多存 ${SIG_MAX} 個簽名，先刪掉幾個`); return; }
  pauseVideo();
  sig.back = back;
  draw.editing = old ? old.id : null;
  if (old) draw.op = old.opacity || 100;
  draw.startOp = draw.op;
  draw.strokes = []; draw.redo = []; draw.cur = null;
  draw.start = '[]';
  resetPadZoom();
  $('#drawTitle').textContent = old ? '編輯簽名' : '畫簽名';
  showPage('draw');
  renderDraw();
  requestAnimationFrame(() => {
    sizePad();   // 先知道畫紙多大，舊簽名才放得到中間
    if (old) { draw.strokes = placeOnPaper(old); draw.start = JSON.stringify(draw.strokes); redrawPad(); }
    renderDraw();
  });
}
const drawChanged = () => JSON.stringify(draw.strokes) !== draw.start || draw.op !== draw.startOp;
function leaveDraw() { draw.editing = null; resetPadZoom(); if (sig.back === 'editor') showPage('main'); else openSigs(); }
async function cancelDraw() {
  if (drawChanged() && draw.strokes.length && !await ask(draw.editing
    ? { t: '不存這次的修改？', d: '會保留原本的簽名。', ok: '不存了', danger: true, cancel: '繼續改' }
    : { t: '不存這個簽名？', d: '畫好的筆跡不會留下來。', ok: '不存了', danger: true, cancel: '繼續畫' })) return;
  leaveDraw();
}

const round1 = v => Math.round(v * 10) / 10;
// 手指位置 → 畫紙單位（px：1 單位是幾個螢幕像素）
function padPoint(e) { const r = pad.getBoundingClientRect(), k = r.width / PAPER_W; return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k, px: k }; }
function addPadPoint(e) {
  const c = draw.cur, a = c.a, p = padPoint(e);
  if (a.length) {
    const d = Math.hypot(p.x - a[a.length - 3], p.y - a[a.length - 2]) * p.px;   // 螢幕上移動了幾個像素
    if (d < 1.2) return;   // 太近的點不要（線才順）
    const dt = Math.max(1, e.timeStamp - c.t);
    c.v = 0.7 * c.v + 0.3 * (d / dt);   // 手指的速度（像素／毫秒）
  }
  c.t = e.timeStamp;
  // 粗細：Apple Pencil 看壓力；手指看速度（慢粗、快細，像真的筆）
  const base = draw.w * PEN_UNIT;
  const target = c.pen && e.pressure > 0 ? base * (0.35 + e.pressure * 1.1) : base * clamp(1.3 - c.v * 0.45, 0.45, 1.3);
  c.w = c.w == null ? target * 0.9 : c.w * 0.65 + target * 0.35;
  a.push(round1(p.x), round1(p.y), Math.round(c.w * 100) / 100);
  const n = a.length / 3;
  if (n >= 2) { const x = padCtx(); inkStyle(x, SIG_INK); strokePiece(x, a, n - 2, 1); }
}
const padPtrs = new Map();
let padPinch = null;
function padMidRel(a, b) {
  const pr = $('#paper').getBoundingClientRect();
  return { x: (a.x + b.x) / 2 - (pr.left + pr.width / 2), y: (a.y + b.y) / 2 - (pr.top + pr.height / 2) };
}
pad.addEventListener('pointerdown', e => {
  e.preventDefault();
  if (padSizeWrong()) sizePad();
  try { pad.setPointerCapture(e.pointerId); } catch (err) {}
  padPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (padPtrs.size === 2) {
    // 第二指放下 → 切到兩指縮放／平移模式，並取消剛落下的第一指未完成筆跡（避免留下誤觸黑點）
    if (draw.cur) { draw.cur = null; redrawPad(); }
    const [a, b] = [...padPtrs.values()];
    padPinch = {
      d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
      m0: padMidRel(a, b),
      s0: draw.view.scale, tx0: draw.view.tx, ty0: draw.view.ty,
    };
    return;
  }
  if (padPinch || padPtrs.size > 1 || draw.cur) return;
  draw.cur = { id: e.pointerId, a: [], t: e.timeStamp, v: 0, w: null, pen: e.pointerType === 'pen' };
  addPadPoint(e);
});
pad.addEventListener('pointermove', e => {
  if (!padPtrs.has(e.pointerId)) return;
  e.preventDefault();
  padPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (padPinch && padPtrs.size >= 2) {
    const [a, b] = [...padPtrs.values()];
    const dist = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
    const ns = clamp(padPinch.s0 * (dist / padPinch.d0), 1, 6);
    const m = padMidRel(a, b);
    const ratio = ns / padPinch.s0;
    draw.view.scale = ns;
    draw.view.tx = m.x - (padPinch.m0.x - padPinch.tx0) * ratio;
    draw.view.ty = m.y - (padPinch.m0.y - padPinch.ty0) * ratio;
    applyPadZoom();
    return;
  }
  if (!draw.cur || e.pointerId !== draw.cur.id) return;
  const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const ev of (list.length ? list : [e])) addPadPoint(ev);
});
function endPadStroke(e) {
  padPtrs.delete(e.pointerId);
  if (padPinch) {
    if (padPtrs.size === 0) padPinch = null;
    return;
  }
  if (!draw.cur || e.pointerId !== draw.cur.id) return;
  const a = draw.cur.a;
  draw.cur = null;
  if (a.length) {
    const x = padCtx(); inkStyle(x, SIG_INK);
    const n = a.length / 3;
    strokePiece(x, a, n === 1 ? 0 : n - 1, 1);
    draw.strokes.push(a);
    draw.redo = [];
  }
  renderDraw();
}
pad.addEventListener('pointerup', endPadStroke);
pad.addEventListener('pointercancel', endPadStroke);
pad.addEventListener('lostpointercapture', endPadStroke);
$('#drawTitle').addEventListener('click', () => { if (draw.view.scale > 1.01) resetPadZoom(); });
// 手機轉向時 iPhone 有時候不會送「手指放開」：把畫到一半的那筆收起來，不然會一直卡著
function finishStuckStroke() {
  padPtrs.clear(); padPinch = null;
  if (!draw.cur) return;
  const id = draw.cur.id;
  try { pad.releasePointerCapture(id); } catch (err) {}
  endPadStroke({ pointerId: id });
}
pad.addEventListener('touchstart', e => e.preventDefault(), { passive: false });   // 畫的時候畫面不要跟著捲／放大

async function saveDrawing() {
  if (!draw.strokes.length) return;
  // 外框（含筆的粗細），存成相對外框左上角的座標
  let { x0, y0, x1, y1 } = strokesBox(draw.strokes);
  x0 -= 2; y0 -= 2; x1 += 2; y1 += 2;
  const strokes = draw.strokes.map(a => a.map((v, i) => (i % 3 === 0 ? round1(v - x0) : i % 3 === 1 ? round1(v - y0) : v)));
  const s = { id: 'sig' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), created: Date.now(), u: 1, opacity: draw.op, w: round1(x1 - x0), h: round1(y1 - y0), strokes };   // u：座標是畫紙單位
  // 編輯：換掉原本那個（同一個位置；換新的 id，舊的備份檔匯入時會變成另一個）。已經放到照片上的不受影響
  const oldIdx = draw.editing ? sig.list.findIndex(x => x.id === draw.editing) : -1;
  const old = oldIdx >= 0 ? sig.list[oldIdx] : null;
  if (old) sig.list[oldIdx] = s; else sig.list.unshift(s);
  if (!saveSigs()) { if (old) sig.list[oldIdx] = old; else sig.list.shift(); return; }
  if (old) { sig.files.delete(old.id); sig.thumbs.delete(old.id); }
  draw.editing = null;
  requestPersist();
  const fileReady = sigFile(s).catch(() => null);
  // 從編輯頁來的：放到照片上、回編輯頁；從我的簽名來的：回我的簽名
  if (sig.back === 'editor' && !old) { showPage('main'); addSigToItem(s); }
  else openSigs();
  toastDone(old ? '修改好了' : '簽名存好了');
  if (old) return;
  await askBackupOnce(s, fileReady);
}
// 第一次存：問要不要匯出備份（App 被刪掉或換手機時可以用「匯入」拿回來）
async function askBackupOnce(s, fileReady) {
  let asked = false;
  try { asked = !!localStorage.getItem(SIG_ASKED_KEY); localStorage.setItem(SIG_ASKED_KEY, '1'); } catch (e) {}
  if (asked) return;
  await fileReady;   // 先做好檔案，按「匯出備份」時才能馬上叫出分享選單
  if (await ask({ t: '要匯出一份備份嗎？', d: '簽名存在這個 App 裡。把 App 刪掉或換手機會不見，匯出的檔案可以用「匯入」拿回來。', ok: '匯出備份', cancel: '之後再說' })) exportSigs([s]);
}

/* ---------- 確認視窗（共用） ---------- */
function ask({ t, d, ok, cancel = '取消', danger = false }) {
  return new Promise(resolve => {
    const bg = $('#ask');
    $('#askT').textContent = t; $('#askD').textContent = d || ''; $('#askD').hidden = !d;
    const okb = $('#askOk'), nob = $('#askCancel');
    okb.textContent = ok; okb.className = 'primary' + (danger ? ' danger' : '');
    nob.textContent = cancel;
    const done = v => { bg.hidden = true; okb.onclick = nob.onclick = bg.onclick = null; resolve(v); };
    okb.onclick = () => done(true);
    nob.onclick = () => done(false);
    bg.onclick = e => { if (e.target === bg) done(false); };
    bg.hidden = false;
  });
}

/* ---------- 按鈕 ---------- */
(function initSig() {
  $('#sigBtn').addEventListener('click', openSigs);
  $('#sigsBack').addEventListener('click', closeSigs);
  $('#sigNew').addEventListener('click', () => openDraw('home'));
  $('#sigImport').addEventListener('click', () => $('#sigFile').click());
  $('#sigFile').addEventListener('change', async e => { await importSigFiles(e.target.files); e.target.value = ''; });
  $('#sigExportAll').addEventListener('click', () => exportSigs(sig.list.slice()));
  $('#drawCancel').addEventListener('click', cancelDraw);
  // 畫簽名頁的「首頁」：有選好的照片時，跟編輯頁一樣先問（會移除照片）；沒有照片時，畫了東西才問要不要存
  $('#drawHome').addEventListener('click', async () => {
    if (state.items.length) { goHome(); return; }
    if (drawChanged() && draw.strokes.length && !await ask({ t: '不存這個簽名就回首頁？', d: '畫好的筆跡不會留下來。', ok: '回到首頁', danger: true, cancel: '繼續畫' })) return;
    draw.editing = null;
    showPage('main');
  });
  $('#drawSave').addEventListener('click', saveDrawing);
  $('#undo').addEventListener('click', () => { if (draw.strokes.length) { draw.redo.push(draw.strokes.pop()); redrawPad(); renderDraw(); } });
  $('#redo').addEventListener('click', () => { if (draw.redo.length) { draw.strokes.push(draw.redo.pop()); redrawPad(); renderDraw(); } });
  $('#padClear').addEventListener('click', () => { if (draw.strokes.length) { draw.redo = draw.strokes.slice().reverse(); draw.strokes = []; redrawPad(); renderDraw(); } });
  const pw = $('#penW');
  pw.value = draw.w;
  pw.addEventListener('input', () => { draw.w = +pw.value; renderDraw(); });
  $('#penOp').addEventListener('input', e => { draw.op = +e.target.value; try { localStorage.setItem(DRAW_OP_KEY, String(draw.op)); } catch (err) {} renderDraw(); });
  const resized = () => { if (state.page === 'draw' && !draw.cur && padSizeWrong()) sizePad(); };
  window.addEventListener('resize', resized);
  // iPhone 轉向後：畫面可能停在捲動／放大過的位置，按鈕看起來在那裡、實際按的位置卻跑掉 → 捲回最上面、讓畫面重排一次
  const settle = () => {
    finishStuckStroke();
    window.scrollTo(0, 0);
    for (const el of [document.scrollingElement, document.documentElement]) if (el) { el.scrollTop = 0; el.scrollLeft = 0; }
    const pg = state.page === 'draw' ? $('#draw') : state.page === 'sigs' ? $('#sigs') : null;
    if (pg) { pg.style.display = 'none'; void pg.offsetHeight; pg.style.display = ''; }
    resized();
  };
  window.__settleRotate = settle;
  const onTurn = () => { for (const ms of [60, 250, 600, 1200]) setTimeout(settle, ms); };
  window.addEventListener('orientationchange', onTurn);
  if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', onTurn);
  if (window.ResizeObserver) new ResizeObserver(resized).observe($('#padWrap'));
  // 轉橫了：會蓋上「請把手機轉直」，影片先暫停、畫到一半的那筆收起來
  const land = window.matchMedia(LANDSCAPE_PHONE);
  const onLand = () => { if (land.matches) { pauseVideo(); finishStuckStroke(); } onTurn(); };
  if (land.addEventListener) land.addEventListener('change', onLand);
  // 編輯頁「簽名」分頁的顏色、透明度
  const sw = $('#sigSwatches');
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'sw'; b.dataset.c = c; b.style.background = c; b.setAttribute('aria-label', `顏色 ${c}`);
    b.addEventListener('click', () => setSigLook({ color: c }));
    sw.appendChild(b);
  }
  const lab = document.createElement('label');
  lab.className = 'sw custom'; lab.setAttribute('aria-label', '自己選顏色');
  lab.innerHTML = `${IC.drop}<input type="color">`;
  const ci = lab.querySelector('input');
  ci.value = COLORS.includes(sig.style.color) ? '#ff9500' : sig.style.color;
  ci.addEventListener('input', () => setSigLook({ color: ci.value.toLowerCase() }));
  sw.appendChild(lab);
  $('#sigOpacity').addEventListener('input', e => setSigLook({ opacity: +e.target.value }));
  $('#sigsBack').innerHTML = IC_SIG.back;   // 返回只用圖示（‹）
  $('#drawCancel').innerHTML = IC_SIG.back;   // 返回（‹）＝不存，回到剛剛的畫面
  $('#undo').innerHTML = IC_SIG.undo; $('#redo').innerHTML = IC_SIG.redo; $('#padClear').innerHTML = IC_SIG.trash;
  render();
})();

// 給自動測試用
window.__sig = { sig, draw, padSizeWrong, sizePad, PAPER_W, openSigs, openDraw, renderDraw, redrawPad, saveDrawing, addSigToItem, exportSigs, importSigFiles, makeSigFile, pngReadText, sigCanvas, renderSigs, ask };
