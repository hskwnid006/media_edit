/*
  Copyright (c) 2008, Adobe Systems Incorporated
  All rights reserved.

  Redistribution and use in source and binary forms, with or without
  modification, are permitted provided that the following conditions are
  met:

  * Redistributions of source code must retain the above copyright notice,
    this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

  * Neither the name of Adobe Systems Incorporated nor the names of its
    contributors may be used to endorse or promote products derived from
    this software without specific prior written permission.

  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
  IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
  THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
  PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
  CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
  EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
  PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
  LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
  NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
  SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/
/*
  JPEG encoder ported to JavaScript by Andreas Ritter (2009), as found in
  jpeg-js (BSD-3-Clause, Copyright (c) 2014 Eugene Ware).

  2026 changes for this app: rewritten to encode *streaming*, a few rows at a
  time, so that a full-resolution photo (24–48 MP) never has to fit into one
  canvas. Baseline JPEG, 4:4:4 (no chroma subsampling), typed arrays,
  optional extra marker segments (EXIF / ICC profile) written after SOI.

  用法：
    const enc = createJpegEncoder(width, height, quality, [exifSegment, iccSegment]);
    enc.addRows(rgbaData, rows);   // 可以呼叫很多次，由上到下
    const blob = enc.finish();
*/
(function (global) {
  'use strict';

  const ZigZag = new Uint8Array([
    0, 1, 5, 6, 14, 15, 27, 28,
    2, 4, 7, 13, 16, 26, 29, 42,
    3, 8, 12, 17, 25, 30, 41, 43,
    9, 11, 18, 24, 31, 40, 44, 53,
    10, 19, 23, 32, 39, 45, 52, 54,
    20, 22, 33, 38, 46, 51, 55, 60,
    21, 34, 37, 47, 50, 56, 59, 61,
    35, 36, 48, 49, 57, 58, 62, 63,
  ]);

  const DC_LUM_NR = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const DC_LUM_VAL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const AC_LUM_NR = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
  const AC_LUM_VAL = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
  ];
  const DC_CHR_NR = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
  const DC_CHR_VAL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const AC_CHR_NR = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
  const AC_CHR_VAL = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
  ];

  const YQT = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
  ];
  const UVQT = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
    24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  ];
  const AASF = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.541196100, 0.275899379];

  function huffTable(nr, values) {
    const code = new Uint16Array(256), len = new Uint8Array(256);
    let c = 0, p = 0;
    for (let k = 1; k <= 16; k++) {
      for (let j = 1; j <= nr[k]; j++) { code[values[p]] = c; len[values[p]] = k; p++; c++; }
      c <<= 1;
    }
    return { code, len };
  }
  const YDC = huffTable(DC_LUM_NR, DC_LUM_VAL), UVDC = huffTable(DC_CHR_NR, DC_CHR_VAL);
  const YAC = huffTable(AC_LUM_NR, AC_LUM_VAL), UVAC = huffTable(AC_CHR_NR, AC_CHR_VAL);

  function quantTables(quality) {
    quality = Math.max(1, Math.min(100, quality | 0));
    const sf = quality < 50 ? Math.floor(5000 / quality) : Math.floor(200 - quality * 2);
    const YTable = new Uint8Array(64), UVTable = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      YTable[ZigZag[i]] = Math.max(1, Math.min(255, Math.floor((YQT[i] * sf + 50) / 100)));
      UVTable[ZigZag[i]] = Math.max(1, Math.min(255, Math.floor((UVQT[i] * sf + 50) / 100)));
    }
    const fdY = new Float64Array(64), fdUV = new Float64Array(64);
    let k = 0;
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        fdY[k] = 1.0 / (YTable[ZigZag[k]] * AASF[row] * AASF[col] * 8.0);
        fdUV[k] = 1.0 / (UVTable[ZigZag[k]] * AASF[row] * AASF[col] * 8.0);
        k++;
      }
    }
    return { YTable, UVTable, fdY, fdUV };
  }

  function createJpegEncoder(width, height, quality, segments) {
    if (!(width > 0 && height > 0 && width < 65536 && height < 65536)) throw new Error('bad size');
    const { YTable, UVTable, fdY, fdUV } = quantTables(quality);
    const w4 = width * 4;

    // ---- 輸出 ----
    const chunks = [];
    let buf = new Uint8Array(1 << 20), pos = 0;
    function writeByte(v) {
      if (pos === buf.length) { chunks.push(buf); buf = new Uint8Array(1 << 20); pos = 0; }
      buf[pos++] = v;
    }
    function writeWord(v) { writeByte((v >> 8) & 0xFF); writeByte(v & 0xFF); }
    function writeBytes(arr) { for (let i = 0; i < arr.length; i++) writeByte(arr[i]); }

    let bitBuf = 0, bitCnt = 0;
    function putBits(code, len) {
      bitBuf = (bitBuf << len) | code;
      bitCnt += len;
      while (bitCnt >= 8) {
        const b = (bitBuf >>> (bitCnt - 8)) & 0xFF;
        writeByte(b);
        if (b === 0xFF) writeByte(0);
        bitCnt -= 8;
      }
      bitBuf &= (1 << bitCnt) - 1;
    }

    // ---- 檔頭 ----
    writeWord(0xFFD8);
    const segs = (segments || []).filter(Boolean);
    if (!segs.length) {   // 沒有 EXIF 時才寫 JFIF
      writeBytes([0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    }
    for (const s of segs) writeBytes(s);
    writeWord(0xFFDB); writeWord(132);
    writeByte(0); writeBytes(YTable);
    writeByte(1); writeBytes(UVTable);
    writeWord(0xFFC0); writeWord(17); writeByte(8); writeWord(height); writeWord(width);
    writeByte(3); writeByte(1); writeByte(0x11); writeByte(0); writeByte(2); writeByte(0x11); writeByte(1); writeByte(3); writeByte(0x11); writeByte(1);
    writeWord(0xFFC4); writeWord(0x01A2);
    writeByte(0); for (let i = 1; i <= 16; i++) writeByte(DC_LUM_NR[i]); writeBytes(DC_LUM_VAL);
    writeByte(0x10); for (let i = 1; i <= 16; i++) writeByte(AC_LUM_NR[i]); writeBytes(AC_LUM_VAL);
    writeByte(1); for (let i = 1; i <= 16; i++) writeByte(DC_CHR_NR[i]); writeBytes(DC_CHR_VAL);
    writeByte(0x11); for (let i = 1; i <= 16; i++) writeByte(AC_CHR_NR[i]); writeBytes(AC_CHR_VAL);
    writeWord(0xFFDA); writeWord(12); writeByte(3);
    writeByte(1); writeByte(0); writeByte(2); writeByte(0x11); writeByte(3); writeByte(0x11);
    writeByte(0); writeByte(0x3f); writeByte(0);

    // ---- 8×8 區塊 ----
    const YDU = new Float64Array(64), UDU = new Float64Array(64), VDU = new Float64Array(64);
    const QOUT = new Int32Array(64), DU = new Int32Array(64);
    let DCY = 0, DCU = 0, DCV = 0;

    function fDCTQuant(data, fdtbl) {
      let off = 0;
      for (let i = 0; i < 8; i++, off += 8) {
        const d0 = data[off], d1 = data[off + 1], d2 = data[off + 2], d3 = data[off + 3];
        const d4 = data[off + 4], d5 = data[off + 5], d6 = data[off + 6], d7 = data[off + 7];
        const t0 = d0 + d7, t7 = d0 - d7, t1 = d1 + d6, t6 = d1 - d6, t2 = d2 + d5, t5 = d2 - d5, t3 = d3 + d4, t4 = d3 - d4;
        let t10 = t0 + t3; const t13 = t0 - t3; let t11 = t1 + t2; let t12 = t1 - t2;
        data[off] = t10 + t11; data[off + 4] = t10 - t11;
        const z1 = (t12 + t13) * 0.707106781;
        data[off + 2] = t13 + z1; data[off + 6] = t13 - z1;
        t10 = t4 + t5; t11 = t5 + t6; t12 = t6 + t7;
        const z5 = (t10 - t12) * 0.382683433, z2 = 0.541196100 * t10 + z5, z4 = 1.306562965 * t12 + z5, z3 = t11 * 0.707106781;
        const z11 = t7 + z3, z13 = t7 - z3;
        data[off + 5] = z13 + z2; data[off + 3] = z13 - z2; data[off + 1] = z11 + z4; data[off + 7] = z11 - z4;
      }
      for (let i = 0; i < 8; i++) {
        const d0 = data[i], d1 = data[i + 8], d2 = data[i + 16], d3 = data[i + 24];
        const d4 = data[i + 32], d5 = data[i + 40], d6 = data[i + 48], d7 = data[i + 56];
        const t0 = d0 + d7, t7 = d0 - d7, t1 = d1 + d6, t6 = d1 - d6, t2 = d2 + d5, t5 = d2 - d5, t3 = d3 + d4, t4 = d3 - d4;
        let t10 = t0 + t3; const t13 = t0 - t3; let t11 = t1 + t2; let t12 = t1 - t2;
        data[i] = t10 + t11; data[i + 32] = t10 - t11;
        const z1 = (t12 + t13) * 0.707106781;
        data[i + 16] = t13 + z1; data[i + 48] = t13 - z1;
        t10 = t4 + t5; t11 = t5 + t6; t12 = t6 + t7;
        const z5 = (t10 - t12) * 0.382683433, z2 = 0.541196100 * t10 + z5, z4 = 1.306562965 * t12 + z5, z3 = t11 * 0.707106781;
        const z11 = t7 + z3, z13 = t7 - z3;
        data[i + 40] = z13 + z2; data[i + 24] = z13 - z2; data[i + 8] = z11 + z4; data[i + 56] = z11 - z4;
      }
      for (let i = 0; i < 64; i++) {
        const v = data[i] * fdtbl[i];
        QOUT[i] = v > 0 ? (v + 0.5) | 0 : (v - 0.5) | 0;
      }
    }

    function putValue(v, ht, run) {   // 寫入 (run, 類別) 的霍夫曼碼，再寫數值本身
      const a = v < 0 ? -v : v;
      const cat = a === 0 ? 0 : 32 - Math.clz32(a);
      const sym = (run << 4) | cat;
      putBits(ht.code[sym], ht.len[sym]);
      if (cat) putBits(v < 0 ? v + (1 << cat) - 1 : v, cat);
    }

    function processDU(CDU, fdtbl, DC, HTDC, HTAC) {
      fDCTQuant(CDU, fdtbl);
      for (let j = 0; j < 64; j++) DU[ZigZag[j]] = QOUT[j];
      const diff = DU[0] - DC;
      putValue(diff, HTDC, 0);
      let end0 = 63;
      while (end0 > 0 && DU[end0] === 0) end0--;
      if (end0 === 0) { putBits(HTAC.code[0], HTAC.len[0]); return DU[0]; }
      let i = 1;
      while (i <= end0) {
        const start = i;
        while (DU[i] === 0 && i <= end0) i++;
        let zeros = i - start;
        while (zeros >= 16) { putBits(HTAC.code[0xF0], HTAC.len[0xF0]); zeros -= 16; }
        putValue(DU[i], HTAC, zeros);
        i++;
      }
      if (end0 !== 63) putBits(HTAC.code[0], HTAC.len[0]);
      return DU[0];
    }

    // 編一整排 8 列（rows 不足 8 時，用最後一列補）
    function encodeBand(src, base, rows) {
      for (let x = 0; x < width; x += 8) {
        let k = 0;
        for (let row = 0; row < 8; row++) {
          const rowOff = base + (row < rows ? row : rows - 1) * w4;
          for (let col = 0; col < 8; col++, k++) {
            const px = x + col < width ? x + col : width - 1;
            const p = rowOff + px * 4;
            const r = src[p], g = src[p + 1], b = src[p + 2];
            YDU[k] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
            UDU[k] = -0.16874 * r - 0.33126 * g + 0.5 * b;
            VDU[k] = 0.5 * r - 0.41869 * g - 0.08131 * b;
          }
        }
        DCY = processDU(YDU, fdY, DCY, YDC, YAC);
        DCU = processDU(UDU, fdUV, DCU, UVDC, UVAC);
        DCV = processDU(VDU, fdUV, DCV, UVDC, UVAC);
      }
    }

    const band = new Uint8ClampedArray(w4 * 8);
    let bandRows = 0, rowsDone = 0;

    return {
      addRows(data, rows) {
        let r = 0;
        if (bandRows) {   // 上一次剩下不到 8 列，先補滿
          while (bandRows < 8 && r < rows) { band.set(data.subarray(r * w4, (r + 1) * w4), bandRows * w4); bandRows++; r++; }
          if (bandRows === 8) { encodeBand(band, 0, 8); bandRows = 0; }
        }
        while (rows - r >= 8) { encodeBand(data, r * w4, 8); r += 8; }
        while (r < rows) { band.set(data.subarray(r * w4, (r + 1) * w4), bandRows * w4); bandRows++; r++; }
        rowsDone += rows;
      },
      finish() {
        if (rowsDone !== height) throw new Error(`rows ${rowsDone} != ${height}`);
        if (bandRows) { encodeBand(band, 0, bandRows); bandRows = 0; }
        if (bitCnt > 0) putBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);
        writeWord(0xFFD9);
        chunks.push(buf.subarray(0, pos));
        return new Blob(chunks, { type: 'image/jpeg' });
      },
    };
  }

  global.createJpegEncoder = createJpegEncoder;
})(typeof self !== 'undefined' ? self : this);
