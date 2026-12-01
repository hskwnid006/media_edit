'use strict';
// 讀寫照片的附帶資料（EXIF 拍攝日期、ICC 色彩描述檔）。只在本機處理。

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
