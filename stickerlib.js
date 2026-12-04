'use strict';
// 貼紙庫（IndexedDB 本機儲存，不上傳、離線可用）：
// 專門收納在 iPhone 相簿摳好的人物／透明 PNG 貼紙，首頁「貼紙」頁統一管理，編輯頁「貼紙」分頁一鍵貼到照片或影片上。

const STK_DB = 'media_edit_stickers_db';
const STK_STORE = 'stickers';
const STK_MAX = 60;
const STK_MAX_SIDE = 1200;

const stkLib = {
  db: null,
  list: [],        // [{ id, created, w, h, blob }]，最新在最前面
  canvases: {},    // id -> decoded HTMLCanvasElement
  thumbs: {},      // id -> 縮圖 canvas（編輯頁橫列用）
  from: 'home',    // 'home' | 'editor'
  ready: false,
  busy: false,
};

function stkOpenDB() {
  if (stkLib.db) return Promise.resolve(stkLib.db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(STK_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STK_STORE)) db.createObjectStore(STK_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // iOS Safari 切到背景（例如去「照片」App 拷貝）時會主動關閉連線，這裡立刻清掉快取，下次自動重連
      db.onclose = () => { if (stkLib.db === db) stkLib.db = null; };
      db.onversionchange = () => { try { db.close(); } catch (e) {} if (stkLib.db === db) stkLib.db = null; };
      stkLib.db = db;
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('無法開啟本機資料庫'));
  });
}

// 執行資料庫操作；若 iOS 在背景偷偷關掉舊連線導致失敗，自動重開連線重試一次
async function stkWithDB(fn) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await stkOpenDB();
      return await fn(db);
    } catch (e) {
      if (attempt === 0) {
        try { if (stkLib.db) stkLib.db.close(); } catch (_) {}
        stkLib.db = null;
        continue;
      }
      throw e;
    }
  }
}

async function stkLoadAll() {
  try {
    const items = await stkWithDB(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STK_STORE, 'readonly');
      const req = tx.objectStore(STK_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
    items.sort((a, b) => (b.created || 0) - (a.created || 0));
    stkLib.list = items;
  } catch (e) {
    stkLib.list = [];
  }
  stkLib.ready = true;
  renderStksPage();
  renderStkTab(state.items[state.cur]);
}

async function stkPutDB(rec) {
  return stkWithDB(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STK_STORE, 'readwrite');
    tx.objectStore(STK_STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('儲存失敗'));
    tx.onabort = () => reject(tx.error || new Error('儲存中斷'));
  }));
}

async function stkDeleteDB(id) {
  return stkWithDB(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STK_STORE, 'readwrite');
    tx.objectStore(STK_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('刪除失敗'));
    tx.onabort = () => reject(tx.error || new Error('刪除中斷'));
  }));
}

// 解碼貼紙資料 → Canvas（帶快取；同時相容新版 ArrayBuffer 與舊版 Blob）
async function stkEnsureCanvas(rec) {
  if (stkLib.canvases[rec.id]) return stkLib.canvases[rec.id];
  const srcBlob = rec.buf ? new Blob([rec.buf], { type: 'image/png' }) : rec.blob;
  const d = await decodeImage(srcBlob);
  const c = makeCanvas(d.img.naturalWidth, d.img.naturalHeight);
  ctx2d(c).drawImage(d.img, 0, 0);
  releaseImage(d);
  stkLib.canvases[rec.id] = c;
  return c;
}

// 處理匯入／貼上的圖片：縮到最長邊 1200、自動裁掉四周透明空白、回傳 { blob, w, h, hasAlpha }
async function stkNormalizeBlob(inputBlob) {
  const d = await decodeImage(inputBlob);
  let sw = d.img.naturalWidth, sh = d.img.naturalHeight;
  const k = Math.min(1, STK_MAX_SIDE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c, 'srgb', { willReadFrequently: true });
  ctx.drawImage(d.img, 0, 0, w, h);
  releaseImage(d);

  const im = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1, trans = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = im[(y * w + x) * 4 + 3];
      if (a < 240) trans++;
      if (a > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const hasAlpha = trans / (w * h) > 0.01;
  let outC = c;
  if (maxX >= minX && maxY >= minY && hasAlpha) {
    const pad = Math.round(Math.max(maxX - minX + 1, maxY - minY + 1) * 0.02);
    const x0 = Math.max(0, minX - pad), y0 = Math.max(0, minY - pad);
    const x1 = Math.min(w - 1, maxX + pad), y1 = Math.min(h - 1, maxY + pad);
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    if (cw < w - 4 || ch < h - 4) {
      outC = makeCanvas(cw, ch);
      ctx2d(outC).drawImage(c, x0, y0, cw, ch, 0, 0, cw, ch);
      freeCanvas(c);
    }
  }
  const blob = await new Promise(r => outC.toBlob(r, 'image/png'));
  const ow = outC.width, oh = outC.height;
  if (!blob) { freeCanvas(outC); throw new Error('貼紙處理失敗'); }
  return { blob, w: ow, h: oh, hasAlpha, canvas: outC };
}

async function stkAddBlobs(blobs, autoPlace, metaInfo = '') {
  if (!blobs || !blobs.length || stkLib.busy) return 0;
  stkLib.busy = true;
  let added = 0, cancelled = 0, lastRec = null, lastErr = null;
  try {
    for (const b of blobs) {
      if (stkLib.list.length >= STK_MAX) { toast(`最多存 ${STK_MAX} 張貼紙`); break; }
      try {
        const res = await stkNormalizeBlob(b);
        if (!res.hasAlpha) {
          const detail = metaInfo ? `\n（收到格式：${metaInfo}）` : (b.type ? `\n（收到格式：${b.type}）` : '');
          const ok = await ask({
            t: '這張沒有透明背景',
            d: `這看起來是整張照片，不是去背好的摳圖。確定要存成貼紙嗎？${detail}`,
            ok: '仍然存入',
            cancel: '取消',
          });
          if (!ok) { freeCanvas(res.canvas); cancelled++; continue; }
        }
        // 存成 ArrayBuffer 而非 Blob，避開 iOS WebKit IndexedDB 寫入 Blob 偶發失敗的問題
        const buf = await res.blob.arrayBuffer();
        const rec = { id: `stk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, created: Date.now(), w: res.w, h: res.h, buf };
        await stkPutDB(rec);
        stkLib.canvases[rec.id] = res.canvas;
        stkLib.list.unshift(rec);
        lastRec = rec;
        added++;
      } catch (e) {
        lastErr = e;
      }
    }
    if (added && typeof requestPersist === 'function') requestPersist();
    renderStksPage();
    renderStkTab(state.items[state.cur]);
    if (autoPlace && lastRec) await addStkToItem(lastRec);
    if (added) {
      toastDone(added === 1 ? '已存入貼紙' : `已存入 ${added} 張貼紙`);
    } else if (!cancelled) {
      if (lastErr && lastErr.name === 'QuotaExceededError') toast('手機儲存空間不足，請先刪幾張貼紙', 3600);
      else toast(lastErr && lastErr.name ? `無法存入圖片（${lastErr.name}）` : '無法讀取這張圖片', 3600);
    }
  } finally {
    stkLib.busy = false;
  }
  return added;
}

// 從 HTML 剪貼簿內容抽出 data:image/... 圖片（部分 iOS 複製會把圖塞在 text/html）
async function stkExtractHtmlImage(htmlText) {
  const m = /src=["'](data:image\/[^"']+)["']/i.exec(htmlText || '');
  if (!m) return null;
  try {
    const res = await fetch(m[1]);
    const b = await res.blob();
    return b && b.size > 0 ? b : null;
  } catch (e) { return null; }
}

let stkNpAutoPlace = false;
function openStkNativePaste(autoPlace) {
  stkNpAutoPlace = !!autoPlace;
  const box = $('#stkPasteBox');
  if (box) box.textContent = '';
  $('#stkNativePaste').hidden = false;
}
function closeStkNativePaste() {
  const box = $('#stkPasteBox');
  if (box) { box.textContent = ''; box.blur(); }
  $('#stkNativePaste').hidden = true;
}

// 從系統剪貼簿讀取圖片（iPhone 照片長按人物「拷貝」→ 切回來按「從剪貼簿貼上」）
async function stkPaste(autoPlace = false) {
  if (stkLib.busy) return;
  if (!navigator.clipboard || !navigator.clipboard.read) {
    openStkNativePaste(autoPlace);
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    const blobs = [];
    const seenTypes = [];
    let readErr = '';
    for (const ci of items) {
      const allTypes = Array.from(ci.types || []);
      seenTypes.push(...allTypes);
      // 1. 優先 image/png（保留透明），若讀不到或為空再試其他 image/* 格式
      const imgTypes = allTypes.filter(t => t.startsWith('image/')).sort((a, b) => (a === 'image/png' ? -1 : b === 'image/png' ? 1 : 0));
      let got = null;
      for (const t of imgTypes) {
        try {
          const b = await ci.getType(t);
          if (b && b.size > 0) { got = b; break; }
        } catch (e) { readErr = e && e.name ? e.name : '讀取失敗'; }
      }
      // 2. 備援：檢查 text/html 是否內嵌 data:image/...
      if (!got && allTypes.includes('text/html')) {
        try {
          const hb = await ci.getType('text/html');
          got = await stkExtractHtmlImage(await hb.text());
        } catch (e) {}
      }
      if (got) blobs.push(got);
    }
    if (!blobs.length) {
      // 第一性原理備援：iOS PWA 切到背景再切回後，WebKit 的 navigator.clipboard.read() 連線常失效回傳空 types；
      // 改開原生 contenteditable 貼上框，讓 iOS 走系統底層原生 paste 管線把圖片送進來。
      openStkNativePaste(autoPlace);
      return;
    }
    await stkAddBlobs(blobs, autoPlace);
  } catch (e) {
    openStkNativePaste(autoPlace);
  }
}

async function stkHandlePasteData(cd, autoPlace) {
  if (!cd) return false;
  // 同時掃描 clipboardData.items 與 clipboardData.files，避免 Safari 只把去背 PNG 放在 items 裡而 files 給的是原圖 JPEG
  const cands = [];
  const seen = new Set();
  const pushCand = (f, src) => {
    if (!f || !f.size) return;
    const key = `${f.type}|${f.size}`;
    if (seen.has(key)) return;
    seen.add(key);
    cands.push({ blob: f, type: f.type || '', src });
  };
  if (cd.items) {
    for (const it of cd.items) {
      if (it.type && it.type.startsWith('image/')) pushCand(it.getAsFile(), 'item');
    }
  }
  if (cd.files && cd.files.length) {
    for (const f of cd.files) if (isImage(f)) pushCand(f, 'file');
  }
  if (!cands.length && typeof cd.getData === 'function') {
    const html = cd.getData('text/html');
    if (html) {
      const b = await stkExtractHtmlImage(html);
      if (b) pushCand(b, 'html');
    }
  }
  if (!cands.length) return false;
  // 優先挑 image/png（去背透明圖），其次才是其他格式；記錄實際收到的所有格式以便診斷
  cands.sort((a, b) => (a.type === 'image/png' ? -1 : b.type === 'image/png' ? 1 : 0));
  const metaInfo = cands.map(c => `${c.type || 'unknown'} ${Math.round(c.blob.size / 1024)}KB`).join(', ');
  // 若有多個候選（例如同時有 PNG 摳圖與 JPEG 原圖），優先只取第一個 PNG，不要重複存入原圖
  const chosen = cands.some(c => c.type === 'image/png') ? [cands.find(c => c.type === 'image/png').blob] : [cands[0].blob];
  closeStkNativePaste();
  await stkAddBlobs(chosen, autoPlace, metaInfo);
  return true;
}

// 備援：監聽原生 paste 事件（Safari 原生貼上管線不經過 navigator.clipboard.read()，背景切換後依然穩定）
window.addEventListener('paste', async e => {
  const npOpen = !$('#stkNativePaste').hidden;
  const onStkPage = state.page === 'stks';
  const onStkTab = state.page === 'main' && state.editing && state.tab === 'stk' && state.items.length > 0;
  if (!npOpen && !onStkPage && !onStkTab) return;
  if (!npOpen && e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  const autoPlace = npOpen ? stkNpAutoPlace : onStkTab;
  const ok = await stkHandlePasteData(e.clipboardData, autoPlace);
  if (ok) { e.preventDefault(); return; }
  // 若 Safari 在原生貼上框裡直接插入 <img> 標籤而非放進 clipboardData，稍微等一幀再從 DOM 取出
  if (npOpen) {
    setTimeout(async () => {
      const box = $('#stkPasteBox');
      const img = box && box.querySelector('img');
      if (img && img.src) {
        try {
          const res = await fetch(img.src);
          const b = await res.blob();
          if (b && b.size > 0) { closeStkNativePaste(); await stkAddBlobs([b], autoPlace); return; }
        } catch (err) {}
      }
      if (box) box.textContent = '';
      toast('剪貼簿裡沒有圖片，請先在「照片」長按人物按「拷貝」', 3600);
    }, 80);
  }
});

async function stkImportFiles(fileList) {
  const files = Array.from(fileList || []).filter(isImage);
  if (!files.length) { toast('請選擇圖片檔'); return; }
  await stkAddBlobs(files, false);
}

async function stkRemove(id) {
  if (!await ask({ t: '刪除這張貼紙？', d: '刪除後會從貼紙庫移除（已經貼在照片上的不受影響）。', ok: '刪除', danger: true })) return;
  try {
    await stkDeleteDB(id);
    stkLib.list = stkLib.list.filter(x => x.id !== id);
    const cv = stkLib.canvases[id];
    // 已經貼在照片上的貼紙若仍共用這張畫布，就不要清空寬高（只解除貼紙庫參考），避免重繪或輸出報錯
    const inUse = !!cv && state.items.some(it => it.stickers && it.stickers.some(s => s.src === cv));
    if (!inUse) freeCanvas(cv);
    delete stkLib.canvases[id];
    freeCanvas(stkLib.thumbs[id]); delete stkLib.thumbs[id];
    renderStksPage();
    renderStkTab(state.items[state.cur]);
    toastDone('已刪除貼紙');
  } catch (e) {
    toast('刪除失敗');
  }
}

// 把貼紙庫裡的一張貼紙貼到目前編輯的照片／影片上
async function addStkToItem(rec) {
  const it = state.items[state.cur];
  if (!it || !it.prev || state.busy) return;
  try {
    const src = await stkEnsureCanvas(rec);
    const ar = src.height / src.width;
    const photoAr = it.prev.height / it.prev.width;
    let sw = 0.42;
    if (sw * ar / photoAr > 0.45) sw = 0.45 * photoAr / ar;
    const st = { id: nextId++, src, ar, cx: 0.5, cy: 0.5, w: sw, rot: 0, shape: 'rect', isLib: true, libId: rec.id };
    it.stickers.push(st);
    state.sel = { type: 'sticker', id: st.id };
    state.tab = 'stk';
    invalidate();
    render();
    toast('拖曳移動，兩指旋轉縮放');
  } catch (e) {
    toast('貼紙讀取失敗');
  }
}

function stkDrawContain(cv, src) {
  const ctx = ctx2d(cv);
  ctx.clearRect(0, 0, cv.width, cv.height);
  const pad = Math.round(Math.min(cv.width, cv.height) * 0.08);
  const mw = cv.width - pad * 2, mh = cv.height - pad * 2;
  const k = Math.min(mw / src.width, mh / src.height);
  const dw = src.width * k, dh = src.height * k;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
}

// 首頁進來的「貼紙」管理頁
function renderStksPage() {
  const grid = $('#stkGrid'), empty = $('#stkEmpty');
  if (!grid) return;
  const n = stkLib.list.length;
  $('#stksLbl').textContent = `My Stickers · ${String(n).padStart(2, '0')} / ${STK_MAX}`;
  empty.hidden = n > 0;
  grid.textContent = '';
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  for (const rec of stkLib.list) {
    const card = document.createElement('div');
    card.className = 'sigcard stkcard';
    const pv = document.createElement('button');
    pv.className = 'stkpv checker';
    pv.setAttribute('aria-label', '放大查看貼紙');
    const cv = makeCanvas(Math.round(160 * dpr), Math.round(130 * dpr));
    pv.appendChild(cv);
    stkEnsureCanvas(rec).then(src => stkDrawContain(cv, src)).catch(() => {});
    pv.addEventListener('click', () => openStkZoom(rec));
    const acts = document.createElement('div');
    acts.className = 'sigacts';
    if (stkLib.from === 'editor' && state.items[state.cur]) {
      const use = document.createElement('button');
      use.textContent = '貼上這張';
      use.addEventListener('click', async () => { showPage('main'); await addStkToItem(rec); });
      acts.appendChild(use);
    }
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '刪除';
    del.addEventListener('click', () => stkRemove(rec.id));
    acts.appendChild(del);
    card.append(pv, acts);
    grid.appendChild(card);
  }
}

// 編輯頁「貼紙」分頁（在「圖片」右邊）
function renderStkTab(cur) {
  const box = $('#stkTabList');
  if (!box) return;
  box.textContent = '';
  const add = document.createElement('button');
  add.className = 'sgi add'; add.innerHTML = IC.plus; add.setAttribute('aria-label', '管理或新增貼紙');
  add.disabled = state.busy;
  add.addEventListener('click', () => openStksPage('editor'));
  box.appendChild(add);
  const selSt = (state.sel && state.sel.type === 'sticker' && cur) ? cur.stickers.find(s => s.id === state.sel.id && s.isLib) : null;
  const selLibId = selSt ? selSt.libId : null;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  for (const rec of stkLib.list) {
    const b = document.createElement('button');
    b.className = 'sgi checker' + (selLibId && rec.id === selLibId ? ' on' : ''); b.setAttribute('aria-label', '把這張貼紙放到這' + unitOne(cur));
    b.disabled = state.busy || !cur || !cur.prev;
    let th = stkLib.thumbs[rec.id];
    if (!th) {
      th = makeCanvas(Math.round(84 * dpr), Math.round(56 * dpr));
      stkLib.thumbs[rec.id] = th;
      stkEnsureCanvas(rec).then(src => stkDrawContain(th, src)).catch(() => {});
    }
    b.appendChild(th);
    b.addEventListener('click', () => addStkToItem(rec));
    box.appendChild(b);
  }
  $('#stkTabPaste').disabled = state.busy || !cur || !cur.prev;
  $('#delLibStk').hidden = !selSt || state.busy;
  $('#stkTabHint').hidden = !!(selSt && !state.busy);
}

function openStksPage(from = 'home') {
  if (state.busy) return;
  pauseVideo();
  stkLib.from = from;
  showPage('stks');
  renderStksPage();
}

let stkZoomRec = null;
const stkZoomView = { scale: 1, tx: 0, ty: 0 };
function applyStkZoom() {
  const st = $('#stkZoomStage'), cv = $('#stkZoomCv');
  if (!st || !cv) return;
  stkZoomView.scale = clamp(stkZoomView.scale, 1, 6);
  if (stkZoomView.scale <= 1.01) {
    stkZoomView.scale = 1; stkZoomView.tx = 0; stkZoomView.ty = 0;
  } else {
    const maxX = Math.max(40, (cv.offsetWidth * stkZoomView.scale - st.clientWidth) / 2 + 40);
    const maxY = Math.max(40, (cv.offsetHeight * stkZoomView.scale - st.clientHeight) / 2 + 40);
    stkZoomView.tx = clamp(stkZoomView.tx, -maxX, maxX);
    stkZoomView.ty = clamp(stkZoomView.ty, -maxY, maxY);
  }
  cv.style.transform = `translate3d(${stkZoomView.tx.toFixed(1)}px, ${stkZoomView.ty.toFixed(1)}px, 0) scale(${stkZoomView.scale.toFixed(3)})`;
  if (stkZoomRec) {
    $('#stkZoomMeta').textContent = stkZoomView.scale > 1.04
      ? `${stkZoomRec.w} × ${stkZoomRec.h} · ${stkZoomView.scale.toFixed(1)}×`
      : `${stkZoomRec.w} × ${stkZoomRec.h}`;
  }
}
function resetStkZoom() { stkZoomView.scale = 1; stkZoomView.tx = 0; stkZoomView.ty = 0; applyStkZoom(); }
async function openStkZoom(rec) {
  stkZoomRec = rec;
  $('#stkZoom').hidden = false;
  resetStkZoom();
  setStkZoomBg('checker');
  const src = await stkEnsureCanvas(rec);
  requestAnimationFrame(() => { drawStkZoom(src); resetStkZoom(); });
}
function drawStkZoom(src) {
  const st = $('#stkZoomStage'), cv = $('#stkZoomCv');
  const r = st.getBoundingClientRect();
  const mw = Math.max(120, r.width - 24), mh = Math.max(120, r.height - 24);
  const k = Math.min(mw / src.width, mh / src.height);
  const cssW = Math.max(1, Math.round(src.width * k)), cssH = Math.max(1, Math.round(src.height * k));
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
  cv.style.width = `${cssW}px`; cv.style.height = `${cssH}px`;
  const ctx = ctx2d(cv);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, cv.width, cv.height);
}
function setStkZoomBg(mode) {
  const st = $('#stkZoomStage');
  st.classList.toggle('checker', mode === 'checker');
  st.classList.toggle('bg-dark', mode === 'dark');
  st.classList.toggle('bg-light', mode === 'light');
  document.querySelectorAll('#stkZoomBg .chip').forEach(b => b.classList.toggle('on', b.dataset.bg === mode));
}
function closeStkZoom() { $('#stkZoom').hidden = true; stkZoomRec = null; resetStkZoom(); }

// 貼紙預覽區的兩指縮放、單指拖曳移動、雙擊放大／還原（只做檢視，不改變貼紙本身尺寸）
function bindStkZoomGestures() {
  const st = $('#stkZoomStage');
  const pts = new Map();
  let mode = null, pan = null, pinch = null, lastTap = 0;
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid2 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  st.addEventListener('pointerdown', e => {
    try { st.setPointerCapture(e.pointerId); } catch (err) {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      mode = 'pan';
      pan = { x0: e.clientX, y0: e.clientY, tx0: stkZoomView.tx, ty0: stkZoomView.ty, moved: false };
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      mode = 'pinch';
      pinch = { d0: Math.max(10, dist2(a, b)), m0: mid2(a, b), s0: stkZoomView.scale, tx0: stkZoomView.tx, ty0: stkZoomView.ty };
    }
  });
  st.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = dist2(a, b), m = mid2(a, b);
      const r = st.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const ns = clamp(pinch.s0 * (d / pinch.d0), 1, 6);
      const ratio = ns / pinch.s0;
      stkZoomView.scale = ns;
      stkZoomView.tx = (m.x - cx) - ((pinch.m0.x - cx) - pinch.tx0) * ratio;
      stkZoomView.ty = (m.y - cy) - ((pinch.m0.y - cy) - pinch.ty0) * ratio;
      applyStkZoom();
    } else if (mode === 'pan' && pts.size === 1 && pan) {
      const dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
      if (Math.hypot(dx, dy) > 6) pan.moved = true;
      if (stkZoomView.scale > 1.01) {
        stkZoomView.tx = pan.tx0 + dx;
        stkZoomView.ty = pan.ty0 + dy;
        applyStkZoom();
      }
    }
  });
  const end = e => {
    pts.delete(e.pointerId);
    if (pts.size === 0) {
      if (mode === 'pan' && pan && !pan.moved) {
        const now = Date.now();
        if (now - lastTap < 320) {
          lastTap = 0;
          if (stkZoomView.scale > 1.05) {
            resetStkZoom();
          } else {
            const r = st.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            stkZoomView.scale = 2.5;
            stkZoomView.tx = (cx - e.clientX) * 1.5;
            stkZoomView.ty = (cy - e.clientY) * 1.5;
            applyStkZoom();
          }
        } else {
          lastTap = now;
        }
      }
      mode = null; pan = null; pinch = null;
    } else if (pts.size === 1) {
      const [p] = [...pts.values()];
      mode = 'pan';
      pan = { x0: p.x, y0: p.y, tx0: stkZoomView.tx, ty0: stkZoomView.ty, moved: true };
      pinch = null;
    }
  };
  st.addEventListener('pointerup', end);
  st.addEventListener('pointercancel', end);
  st.addEventListener('wheel', e => {
    e.preventDefault();
    const ns = clamp(stkZoomView.scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 1, 6);
    const r = st.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const ratio = ns / stkZoomView.scale;
    stkZoomView.tx = (e.clientX - cx) - ((e.clientX - cx) - stkZoomView.tx) * ratio;
    stkZoomView.ty = (e.clientY - cy) - ((e.clientY - cy) - stkZoomView.ty) * ratio;
    stkZoomView.scale = ns;
    applyStkZoom();
  }, { passive: false });
}

(() => {
  $('#stksBack').innerHTML = IC_SIG.back;
  $('#stkZoomClose').innerHTML = IC.x;
  $('#stkBtn').addEventListener('click', () => openStksPage('home'));
  $('#stksBack').addEventListener('click', () => { closeStkZoom(); showPage('main'); });
  $('#stkZoomClose').addEventListener('click', closeStkZoom);
  $('#stkZoomMeta').addEventListener('click', resetStkZoom);
  bindStkZoomGestures();
  document.querySelectorAll('#stkZoomBg .chip').forEach(b => b.addEventListener('click', () => setStkZoomBg(b.dataset.bg)));
  $('#stkImport').addEventListener('click', () => { if (!stkLib.busy) $('#stkFile').click(); });
  $('#stkFile').addEventListener('change', async e => {
    const fs = e.target.files;
    if (fs && fs.length) await stkImportFiles(fs);
    e.target.value = '';
  });
  $('#stkPasteBtn').addEventListener('click', () => stkPaste(false));
  $('#stkTabPaste').addEventListener('click', () => stkPaste(true));
  $('#stkNpCancel').addEventListener('click', closeStkNativePaste);
  $('#stkNativePaste').addEventListener('click', e => { if (e.target.id === 'stkNativePaste') closeStkNativePaste(); });
  $('#delLibStk').addEventListener('click', () => {
    if (state.sel && state.sel.type === 'sticker') removeSticker(state.sel.id);
  });
  stkLoadAll();
})();

window.__stk = { stkLib, stkLoadAll, stkAddBlobs, stkPaste, stkImportFiles, stkRemove, addStkToItem, openStksPage, renderStksPage, renderStkTab, stkZoomView, applyStkZoom, resetStkZoom };
