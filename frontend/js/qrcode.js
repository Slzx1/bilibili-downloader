// =========================================================
// qrcode.js - 轻量零依赖 QR Code Model 2 SVG 生成器（Byte 模式，ECC-L）
// 支持 Version 1–10（最多 271 字节，完整覆盖 B站扫码登录 URL）
// =========================================================

(function (global) {
  "use strict";

  // Version 1..10 (ECC Level L): [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCwGroup1, numBlocksGroup2, dataCwGroup2]
  const VERSION_SPECS = [
    null,
    [26, 7, 1, 19, 0, 0],     // V1  (21x21)  max 17 bytes
    [44, 10, 1, 34, 0, 0],    // V2  (25x25)  max 32 bytes
    [70, 15, 1, 55, 0, 0],    // V3  (29x29)  max 53 bytes
    [100, 20, 1, 80, 0, 0],   // V4  (33x33)  max 78 bytes
    [134, 26, 1, 108, 0, 0],  // V5  (37x37)  max 106 bytes
    [172, 18, 2, 68, 0, 0],   // V6  (41x41)  max 134 bytes
    [196, 20, 2, 78, 0, 0],   // V7  (45x45)  max 154 bytes
    [242, 24, 2, 97, 0, 0],   // V8  (49x49)  max 192 bytes
    [292, 30, 2, 116, 0, 0],  // V9  (53x53)  max 230 bytes
    [346, 18, 2, 68, 2, 69],  // V10 (57x57)  max 271 bytes
  ];

  // Alignment pattern center coordinates for V1..V10
  const ALIGN_POS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
  ];

  // GF(256) with primitive polynomial 0x11D
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      for (let j = 0; j < ecLen - 1; j++) res[j] = res[j + 1];
      res[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          res[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return res;
  }

  function encodeUTF8(str) {
    return new TextEncoder().encode(str);
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS.length; v++) {
      const spec = VERSION_SPECS[v];
      const totalDataCw = spec[2] * spec[3] + spec[4] * spec[5];
      const countBits = v <= 9 ? 8 : 16;
      const capacityBytes = Math.floor((totalDataCw * 8 - 4 - countBits) / 8);
      if (byteLen <= capacityBytes) return v;
    }
    throw new Error("QR payload too long");
  }

  function buildCodewords(bytes, version) {
    const spec = VERSION_SPECS[version];
    const [, ecLen, b1, d1, b2, d2] = spec;
    const totalDataCw = b1 * d1 + b2 * d2;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode indicator (0100) + length + payload
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator up to 4 zero bits
    const maxBits = totalDataCw * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = new Uint8Array(totalDataCw);
    let idx = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataCw[idx++] = b;
    }
    const padBytes = [0xec, 0x11];
    let p = 0;
    while (idx < totalDataCw) {
      dataCw[idx++] = padBytes[p++ & 1];
    }

    // Split into RS blocks
    const blocks = [];
    let offset = 0;
    for (let i = 0; i < b1; i++) {
      const slice = dataCw.slice(offset, offset + d1);
      offset += d1;
      blocks.push({ data: slice, ec: rsCompute(slice, ecLen) });
    }
    for (let i = 0; i < b2; i++) {
      const slice = dataCw.slice(offset, offset + d2);
      offset += d2;
      blocks.push({ data: slice, ec: rsCompute(slice, ecLen) });
    }

    // Interleave data codewords, then EC codewords
    const out = [];
    const maxDataLen = Math.max(d1, d2);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) {
        if (i < blk.data.length) out.push(blk.data[i]);
      }
    }
    for (let i = 0; i < ecLen; i++) {
      for (const blk of blocks) out.push(blk.ec[i]);
    }
    return out;
  }

  function makeMatrix(version, codewords) {
    const size = version * 4 + 17;
    // modules: 0/1, isFunction: boolean
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const fn = Array.from({ length: size }, () => new Uint8Array(size));

    const setFn = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      mod[r][c] = dark ? 1 : 0;
      fn[r][c] = 1;
    };

    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr;
          const c = tc + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          setFn(r, c, dist !== 2 && dist !== 4);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }

    // Alignment patterns (only skip the 3 finder corners, never skip centers on timing lines)
    const aligns = ALIGN_POS[version];
    const lastAlign = aligns.length - 1;
    for (let i = 0; i < aligns.length; i++) {
      for (let j = 0; j < aligns.length; j++) {
        if (
          (i === 0 && j === 0) ||
          (i === 0 && j === lastAlign) ||
          (i === lastAlign && j === 0)
        ) {
          continue;
        }
        const cr = aligns[i];
        const cc = aligns[j];
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFn(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }

    // Reserve format information areas + dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFn(8, i, false);
        setFn(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFn(8, size - 1 - i, false);
      setFn(size - 1 - i, 8, false);
    }
    setFn(size - 8, 8, true); // Dark module

    // Version info (required for version >= 7)
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFn(a, b, dark);
        setFn(b, a, dark);
      }
    }

    // Place data bits in upward/downward zig-zag columns
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!fn[r][c]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            mod[r][c] = dark;
          }
        }
      }
    }

    // Evaluate all 8 mask patterns and pick lowest penalty
    const maskCond = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    const applyMask = (m) => {
      const copy = mod.map((row) => row.slice());
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!fn[r][c] && maskCond[m](r, c)) {
            copy[r][c] ^= 1;
          }
        }
      }
      // Write format info (ECC L = 01)
      const data = (0b01 << 3) | m;
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const fmt = ((data << 10) | rem) ^ 0x5412;

      for (let i = 0; i <= 5; i++) copy[8][i] = (fmt >>> (14 - i)) & 1;
      copy[8][7] = (fmt >>> 8) & 1;
      copy[8][8] = (fmt >>> 7) & 1;
      copy[7][8] = (fmt >>> 6) & 1;
      for (let i = 9; i < 15; i++) copy[14 - i][8] = (fmt >>> (14 - i)) & 1;

      for (let i = 0; i < 8; i++) copy[8][size - 1 - i] = (fmt >>> i) & 1;
      for (let i = 0; i < 7; i++) copy[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
      return copy;
    };

    const penalty = (grid) => {
      let score = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (grid[r][c] === grid[r][c - 1]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (grid[r][c] === grid[r - 1][c]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = grid[r][c];
          if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
            score += 3;
          }
        }
      }
      return score;
    };

    let bestGrid = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const g = applyMask(m);
      const s = penalty(g);
      if (s < bestScore) {
        bestScore = s;
        bestGrid = g;
      }
    }
    return bestGrid;
  }

  function toSvg(text, quietZone = 4) {
    const bytes = encodeUTF8(String(text || ""));
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const grid = makeMatrix(version, codewords);
    const size = grid.length;
    const total = size + quietZone * 2;
    let path = "";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c]) {
          path += `M${c + quietZone},${r + quietZone}h1v1h-1z`;
        }
      }
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
      `shape-rendering="crispEdges" role="img" aria-label="登录二维码">` +
      `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
      `<path d="${path}" fill="#0f172a"/>` +
      `</svg>`
    );
  }

  global.QRCodeSVG = { toSvg };
})(window);
