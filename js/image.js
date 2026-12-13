/* 图片处理引擎 —— 浏览器版本
 * 全部在浏览器本地 canvas 完成，不联网、不上传。
 * 图像统一用 dataURL / blobURL 表示，exportCanvas 直接返回 dataURL。
 */
(function (global) {
  'use strict';

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      let settled = false;
      const done = (ok, val) => { if (!settled) { settled = true; ok ? resolve(val) : reject(val); } };
      img.onload = () => done(true, img);
      img.onerror = e => done(false, e || new Error('图片加载失败'));
      img.src = src;
    });
  }

  function getImgInfo(src) {
    return loadImage(src).then(img => ({ width: img.naturalWidth, height: img.naturalHeight }));
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function exportCanvas(canvas, quality) {
    try {
      return canvas.toDataURL('image/jpeg', quality || 0.92);
    } catch (e) {
      return canvas.toDataURL('image/png');
    }
  }

  // 整图画到 canvas（用于像素分析）
  function drawToCanvas(src, maxSide) {
    return loadImage(src).then(img => {
      let w = img.naturalWidth, h = img.naturalHeight;
      const limit = maxSide || 1200;
      const scale = Math.min(1, limit / Math.max(w, h));
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
      const canvas = makeCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return { canvas, ctx, w, h };
    });
  }

  // 从原图直接裁剪像素矩形 {x,y,w,h}
  function cropFromSource(src, rect, maxSide, quality) {
    return loadImage(src).then(img => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const sx = Math.max(0, Math.min(iw - 1, Math.round(rect.x)));
      const sy = Math.max(0, Math.min(ih - 1, Math.round(rect.y)));
      const sw = Math.max(1, Math.min(iw - sx, Math.round(rect.w)));
      const sh = Math.max(1, Math.min(ih - sy, Math.round(rect.h)));
      const limit = maxSide || 1600;
      const scale = Math.min(1, limit / Math.max(sw, sh));
      const ow = Math.max(1, Math.round(sw * scale));
      const oh = Math.max(1, Math.round(sh * scale));
      const canvas = makeCanvas(ow, oh);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, ow, oh);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, ow, oh);
      return exportCanvas(canvas, quality || 0.92);
    });
  }

  // 水平投影检测空白行 → 归一化切分点
  function detectSplits(src, sensitivity) {
    return drawToCanvas(src, 900).then(({ ctx, w, h }) => {
      const data = ctx.getImageData(0, 0, w, h).data;
      const inkPerRow = new Array(h).fill(0);
      const stepX = Math.max(1, Math.floor(w / 300));
      for (let y = 0; y < h; y++) {
        let cnt = 0;
        for (let x = 0; x < w; x += stepX) {
          const i = (y * w + x) * 4;
          if (data[i] < 200 && data[i + 1] < 200 && data[i + 2] < 200) cnt++;
        }
        inkPerRow[y] = cnt;
      }
      const samples = Math.ceil(w / stepX);
      const blankRatio = sensitivity === 'high' ? 0.06 : (sensitivity === 'low' ? 0.015 : 0.03);
      const threshold = samples * blankRatio;
      const minGap = Math.max(6, Math.round(h * 0.02));
      const gaps = [];
      let start = -1;
      for (let y = 0; y < h; y++) {
        if (inkPerRow[y] <= threshold) {
          if (start < 0) start = y;
        } else {
          if (start >= 0) { if (y - start >= minGap) gaps.push([start, y]); start = -1; }
        }
      }
      if (start >= 0 && h - start >= minGap) gaps.push([start, h]);
      let cuts = gaps.map(g => (g[0] + g[1]) / 2 / h).filter(r => r > 0.08 && r < 0.92);
      const merged = [];
      cuts.forEach(r => { if (!merged.length || r - merged[merged.length - 1] > 0.06) merged.push(r); });
      if (!merged.length) merged.push(1);
      return { cuts: merged, width: w, height: h };
    });
  }

  // 擦除彩色笔迹（红/蓝/绿/紫），保留黑字与填空线
  function eraseRedMarks(src, opts) {
    const maxSide = (opts && opts.maxSide) || 1800;
    return drawToCanvas(src, maxSide).then(({ canvas, ctx, w, h }) => {
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      const n = w * h;
      const stepX = Math.max(1, Math.floor(w / 200));
      const raw = new Array(h);
      let ar = 0, ag = 0, ab = 0, ac = 0;
      for (let y = 0; y < h; y++) {
        const base = y * w;
        let sr = 0, sg = 0, sb = 0, c = 0;
        for (let x = 0; x < w; x += stepX) {
          const i = (base + x) << 2;
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r > 150 && g > 150 && b > 140) { sr += r; sg += g; sb += b; c++; }
        }
        if (c > 2) {
          raw[y] = [sr / c, sg / c, sb / c];
          ar += sr / c; ag += sg / c; ab += sb / c; ac++;
        } else raw[y] = null;
      }
      const fr = ac ? ar / ac : 244, fg = ac ? ag / ac : 242, fb = ac ? ab / ac : 236;
      for (let y = 0; y < h; y++) if (!raw[y]) raw[y] = [fr, fg, fb];
      const rowBg = new Array(h);
      for (let y = 0; y < h; y++) {
        const a = raw[y > 0 ? y - 1 : 0], m = raw[y], z = raw[y < h - 1 ? y + 1 : h - 1];
        rowBg[y] = [(a[0] + m[0] * 2 + z[0]) / 4, (a[1] + m[1] * 2 + z[1]) / 4, (a[2] + m[2] * 2 + z[2]) / 4];
      }
      const score = new Uint8Array(n), mask = new Uint8Array(n);
      let marked = 0;
      for (let y = 0; y < h; y++) {
        const bg = rowBg[y];
        const pr = bg[0] > 1 ? bg[0] : 1, pg = bg[1] > 1 ? bg[1] : 1, pb = bg[2] > 1 ? bg[2] : 1;
        const pSum = pr + pg + pb;
        const paperLum = pr * 0.3 + pg * 0.59 + pb * 0.11;
        const dark = paperLum * 0.62;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x, i = p << 2;
          const R = d[i], G = d[i + 1], B = d[i + 2];
          const t = (R + G + B) / pSum;
          const er = R - pr * t, eg = G - pg * t, eb = B - pb * t;
          let s = Math.abs(er);
          if (Math.abs(eg) > s) s = Math.abs(eg);
          if (Math.abs(eb) > s) s = Math.abs(eb);
          if (s > 255) s = 255;
          score[p] = s;
          const lum = R * 0.3 + G * 0.59 + B * 0.11;
          const th = lum < dark ? 28 : 11;
          if (s >= th) { mask[p] = 1; marked++; }
        }
      }
      if (marked < 300) return { dataUrl: exportCanvas(canvas, 0.94), changed: false };
      if (marked > n * 0.3) return { dataUrl: exportCanvas(canvas, 0.94), changed: false };
      const dilate = need => {
        const copy = mask.slice();
        for (let y = 0; y < h; y++) {
          const bg = rowBg[y];
          const paperLum = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11;
          const base = y * w;
          for (let x = 0; x < w; x++) {
            const p = base + x;
            if (copy[p] || score[p] < need) continue;
            const i = p << 2;
            if (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < paperLum * 0.6) continue;
            if ((x > 0 && copy[p - 1]) || (x < w - 1 && copy[p + 1]) ||
                (y > 0 && copy[p - w]) || (y < h - 1 && copy[p + w])) mask[p] = 1;
          }
        }
      };
      dilate(8); dilate(4);
      for (let y = 0; y < h; y++) {
        const bg = rowBg[y];
        const br = bg[0] | 0, bgc = bg[1] | 0, bb = bg[2] | 0;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x;
          if (!mask[p]) continue;
          const i = p << 2;
          const j = ((x * 7 + y * 13) % 5) - 2;
          d[i] = br + j; d[i + 1] = bgc + j; d[i + 2] = bb + j; d[i + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return { dataUrl: exportCanvas(canvas, 0.94), changed: true };
    });
  }

  // 纸面底色网格
  function computePaperGrid(d, w, h, cols, rows) {
    const cells = new Array(cols * rows);
    let ar = 0, ag = 0, ab = 0, ac = 0;
    for (let cy = 0; cy < rows; cy++) {
      const y0 = Math.floor((cy * h) / rows), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * h) / rows));
      for (let cx = 0; cx < cols; cx++) {
        const x0 = Math.floor((cx * w) / cols), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cols));
        let sr = 0, sg = 0, sb = 0, c = 0;
        for (let y = y0; y < y1; y++) {
          const base = y * w;
          for (let x = x0; x < x1; x += 2) {
            const i = (base + x) << 2;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            if (r > 185 && g > 185 && b > 175) { sr += r; sg += g; sb += b; c++; }
          }
        }
        if (c > 3) {
          const cell = [sr / c, sg / c, sb / c];
          cells[cy * cols + cx] = cell;
          ar += cell[0]; ag += cell[1]; ab += cell[2]; ac++;
        } else cells[cy * cols + cx] = null;
      }
    }
    const avg = ac ? [ar / ac, ag / ac, ab / ac] : [251, 251, 248];
    for (let k = 0; k < cells.length; k++) if (!cells[k]) cells[k] = avg;
    return { cols, rows, cells, avg };
  }

  function paperGrid(src, opts) {
    const cols = (opts && opts.cols) || 10, rows = (opts && opts.rows) || 14;
    return drawToCanvas(src, 320).then(({ ctx, w, h }) =>
      computePaperGrid(ctx.getImageData(0, 0, w, h).data, w, h, cols, rows)
    ).catch(() => ({ cols: 1, rows: 1, cells: [[251, 251, 248]], avg: [251, 251, 248] }));
  }

  function gridColor(grid, x, y) {
    if (!grid || !grid.cells || !grid.cells.length) return 'rgb(251,251,248)';
    const cols = grid.cols, rows = grid.rows, cells = grid.cells;
    if (cols === 1 && rows === 1) {
      const c = cells[0];
      return 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')';
    }
    const fx = Math.max(0, Math.min(1, x || 0)) * (cols - 1);
    const fy = Math.max(0, Math.min(1, y || 0)) * (rows - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const c00 = cells[y0 * cols + x0], c10 = cells[y0 * cols + x1];
    const c01 = cells[y1 * cols + x0], c11 = cells[y1 * cols + x1];
    const mix = i => (c00[i] * (1 - tx) + c10[i] * tx) * (1 - ty) + (c01[i] * (1 - tx) + c11[i] * tx) * ty;
    return 'rgb(' + Math.round(mix(0)) + ',' + Math.round(mix(1)) + ',' + Math.round(mix(2)) + ')';
  }

  // 按涂抹轨迹擦除
  function eraseByStrokes(src, strokes, opts) {
    const maxSide = (opts && opts.maxSide) || 1600;
    return drawToCanvas(src, maxSide).then(({ canvas, ctx, w, h }) => {
      if (!strokes || !strokes.length) return exportCanvas(canvas, 0.94);
      const minSide = Math.min(w, h);
      const maskCanvas = makeCanvas(w, h);
      const mctx = maskCanvas.getContext('2d', { willReadFrequently: true });
      mctx.clearRect(0, 0, w, h);
      mctx.fillStyle = '#ffffff'; mctx.strokeStyle = '#ffffff';
      mctx.lineCap = 'round'; mctx.lineJoin = 'round';
      strokes.forEach(s => {
        const pts = (s && s.pts) || [];
        if (!pts.length) return;
        const lw = Math.max(4, (s.r || 0.03) * minSide);
        mctx.lineWidth = lw;
        if (pts.length === 1) {
          mctx.beginPath(); mctx.arc(pts[0].x * w, pts[0].y * h, lw / 2, 0, Math.PI * 2); mctx.fill();
          return;
        }
        mctx.beginPath(); mctx.moveTo(pts[0].x * w, pts[0].y * h);
        for (let k = 1; k < pts.length; k++) mctx.lineTo(pts[k].x * w, pts[k].y * h);
        mctx.stroke();
        mctx.beginPath(); mctx.arc(pts[0].x * w, pts[0].y * h, lw / 2, 0, Math.PI * 2); mctx.fill();
        const last = pts[pts.length - 1];
        mctx.beginPath(); mctx.arc(last.x * w, last.y * h, lw / 2, 0, Math.PI * 2); mctx.fill();
      });
      const md = mctx.getImageData(0, 0, w, h).data;
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      const g = (opts && opts.grid && opts.grid.cells && opts.grid.cells.length)
        ? opts.grid : computePaperGrid(d, w, h, 10, 14);
      const cols = g.cols, rows = g.rows;
      const flat = new Float32Array(cols * rows * 3);
      for (let i = 0; i < cols * rows; i++) {
        const c = g.cells[i];
        flat[i * 3] = c[0]; flat[i * 3 + 1] = c[1]; flat[i * 3 + 2] = c[2];
      }
      const spanX = Math.max(1, w - 1), spanY = Math.max(1, h - 1);
      for (let y = 0; y < h; y++) {
        const fy = (y * (rows - 1)) / spanY;
        const y0 = fy | 0, y1 = y0 < rows - 1 ? y0 + 1 : y0, ty = fy - y0;
        const base00 = y0 * cols * 3, base10 = y1 * cols * 3, rowBase = y * w;
        for (let x = 0; x < w; x++) {
          const p = rowBase + x, a = md[(p << 2) + 3];
          if (!a) continue;
          const fx = (x * (cols - 1)) / spanX;
          const x0 = fx | 0, x1 = x0 < cols - 1 ? x0 + 1 : x0, tx = fx - x0;
          const i00 = base00 + x0 * 3, i10 = base00 + x1 * 3;
          const j00 = base10 + x0 * 3, j10 = base10 + x1 * 3;
          const nz = ((x * 7 + y * 13) % 5) - 2;
          const pr = (flat[i00] * (1 - tx) + flat[i10] * tx) * (1 - ty) + (flat[j00] * (1 - tx) + flat[j10] * tx) * ty + nz;
          const pg = (flat[i00 + 1] * (1 - tx) + flat[i10 + 1] * tx) * (1 - ty) + (flat[j00 + 1] * (1 - tx) + flat[j10 + 1] * tx) * ty + nz;
          const pb = (flat[i00 + 2] * (1 - tx) + flat[i10 + 2] * tx) * (1 - ty) + (flat[j00 + 2] * (1 - tx) + flat[j10 + 2] * tx) * ty + nz;
          const q = p << 2;
          if (a >= 248) { d[q] = pr; d[q + 1] = pg; d[q + 2] = pb; d[q + 3] = 255; }
          else {
            const t = a / 255;
            d[q] = d[q] * (1 - t) + pr * t;
            d[q + 1] = d[q + 1] * (1 - t) + pg * t;
            d[q + 2] = d[q + 2] * (1 - t) + pb * t;
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return exportCanvas(canvas, 0.94);
    });
  }

  // 去纸底，打印白底化
  const PAPER_FLOOR = 185;
  function buildPaperField(d, w, h, cols, rows) {
    const BINS = 32;
    const cells = new Array(cols * rows);
    const hr = new Float64Array(BINS), hg = new Float64Array(BINS), hb = new Float64Array(BINS), hc = new Int32Array(BINS);
    let gsr = 0, gsg = 0, gsb = 0, gsc = 0;
    for (let cy = 0; cy < rows; cy++) {
      const y0 = Math.floor((cy * h) / rows), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * h) / rows));
      for (let cx = 0; cx < cols; cx++) {
        const x0 = Math.floor((cx * w) / cols), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cols));
        hr.fill(0); hg.fill(0); hb.fill(0); hc.fill(0);
        let total = 0;
        for (let y = y0; y < y1; y++) {
          const rowBase = y * w;
          for (let x = x0; x < x1; x++) {
            const i = (rowBase + x) << 2;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const bi = ((r * 77 + g * 150 + b * 29) >> 8) >> 3;
            hr[bi] += r; hg[bi] += g; hb[bi] += b; hc[bi]++; total++;
          }
        }
        const need = Math.max(6, total * 0.25);
        let acc = 0, sr = 0, sg = 0, sb = 0, sc = 0;
        for (let bi = BINS - 1; bi >= 0 && acc < need; bi--) {
          const c = hc[bi];
          if (!c) continue;
          acc += c; sr += hr[bi]; sg += hg[bi]; sb += hb[bi]; sc += c;
        }
        if (sc > 0) {
          const cell = [sr / sc, sg / sc, sb / sc];
          cells[cy * cols + cx] = cell;
          gsr += cell[0]; gsg += cell[1]; gsb += cell[2]; gsc++;
        } else cells[cy * cols + cx] = null;
      }
    }
    const avg = gsc ? [gsr / gsc, gsg / gsc, gsb / gsc] : [246, 246, 242];
    for (let k = 0; k < cells.length; k++) if (!cells[k]) cells[k] = avg;
    const out = new Float32Array(cols * rows * 3);
    const pick = [];
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        pick.length = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = Math.min(rows - 1, Math.max(0, cy + dy));
          const xx = Math.min(cols - 1, Math.max(0, cx + dx));
          pick.push(cells[yy * cols + xx]);
        }
        pick.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
        const m = pick[4], idx = (cy * cols + cx) * 3;
        out[idx] = Math.max(PAPER_FLOOR, Math.min(255, m[0]));
        out[idx + 1] = Math.max(PAPER_FLOOR, Math.min(255, m[1]));
        out[idx + 2] = Math.max(PAPER_FLOOR, Math.min(255, m[2]));
      }
    }
    return { cols, rows, flat: out, avgLum: avg[0] * 0.3 + avg[1] * 0.59 + avg[2] * 0.11 };
  }

  function flattenPaper(src, opts) {
    const maxSide = (opts && opts.maxSide) || 1400;
    const quality = (opts && opts.quality) || 0.94;
    return drawToCanvas(src, maxSide).then(({ canvas, ctx, w, h }) => {
      let imgData;
      try { imgData = ctx.getImageData(0, 0, w, h); }
      catch (e) { return exportCanvas(canvas, quality); }
      const d = imgData.data;
      const field = buildPaperField(d, w, h, 12, 16);
      if (field.avgLum < 150) return exportCanvas(canvas, quality);
      const cols = field.cols, rows = field.rows, flat = field.flat;
      const spanX = Math.max(1, w - 1), spanY = Math.max(1, h - 1);
      for (let y = 0; y < h; y++) {
        const fy = (y * (rows - 1)) / spanY, y0 = fy | 0;
        const y1 = y0 < rows - 1 ? y0 + 1 : y0, ty = fy - y0;
        const b00 = y0 * cols * 3, b10 = y1 * cols * 3, rowBase = y * w;
        for (let x = 0; x < w; x++) {
          const fx = (x * (cols - 1)) / spanX, x0 = fx | 0;
          const x1 = x0 < cols - 1 ? x0 + 1 : x0, tx = fx - x0;
          const i00 = b00 + x0 * 3, i10 = b00 + x1 * 3;
          const j00 = b10 + x0 * 3, j10 = b10 + x1 * 3;
          const a00 = (1 - tx) * (1 - ty), a10 = tx * (1 - ty);
          const a01 = (1 - tx) * ty, a11 = tx * ty;
          const pr = flat[i00] * a00 + flat[i10] * a10 + flat[j00] * a01 + flat[j10] * a11;
          const pg = flat[i00 + 1] * a00 + flat[i10 + 1] * a10 + flat[j00 + 1] * a01 + flat[j10 + 1] * a11;
          const pb = flat[i00 + 2] * a00 + flat[i10 + 2] * a10 + flat[j00 + 2] * a01 + flat[j10 + 2] * a11;
          const q = (rowBase + x) << 2;
          let r = (d[q] * 255) / pr, g = (d[q + 1] * 255) / pg, b = (d[q + 2] * 255) / pb;
          if (r >= 248) r = 255;
          if (g >= 248) g = 255;
          if (b >= 248) b = 255;
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          if (mn > 45 && mx - mn < 22) { const m = (r + g + b) / 3; r = m; g = m; b = m; }
          d[q] = r; d[q + 1] = g; d[q + 2] = b; d[q + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return exportCanvas(canvas, quality);
    });
  }

  function rotateImage(src, degree) {
    const deg = typeof degree === 'number' ? degree : 90;
    return loadImage(src).then(img => {
      const w = img.naturalWidth, h = img.naturalHeight;
      const swap = Math.abs(deg % 180) === 90;
      const nw = swap ? h : w, nh = swap ? w : h;
      const canvas = makeCanvas(nw, nh);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, nw, nh);
      ctx.translate(nw / 2, nh / 2);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      return exportCanvas(canvas, 0.94);
    });
  }

  function cropVertical(src, top, bottom) {
    return getImgInfo(src).then(info => {
      const h = info.height;
      const y0 = Math.max(0, Math.round(top * h)), y1 = Math.min(h, Math.round(bottom * h));
      const ch = Math.max(1, y1 - y0);
      return cropFromSource(src, { x: 0, y: y0, w: info.width, h: ch }, 1800, 0.92);
    });
  }

  function cropRegion(src, rect) {
    return getImgInfo(src).then(info => {
      const x = Math.max(0, Math.min(info.width - 1, Math.round((rect.x || 0) * info.width)));
      const y = Math.max(0, Math.min(info.height - 1, Math.round((rect.y || 0) * info.height)));
      const w = Math.max(1, Math.min(info.width - x, Math.round((rect.w || 1) * info.width)));
      const h = Math.max(1, Math.min(info.height - y, Math.round((rect.h || 1) * info.height)));
      return cropFromSource(src, { x, y, w, h }, 2000, 0.95);
    });
  }

  // ---------- 智能提取：自动擦除做题痕迹（无需用户涂抹） ----------
  // 思路：印刷题干 = 成行、规整、灰度稳定的深色像素；做题痕迹 =
  //   1) 彩色笔（红/蓝/绿/紫）—— 色偏残差，可靠；
  //   2) 铅笔 / 黑笔手写 —— 像素层面与印刷体同色，靠「行结构」判断：
  //      手写往往落在填空线右侧、题末空白、行与行之间，且笔画连笔成团、
  //      比正文字号大。用水平投影找「正文行带」，带外的孤立墨迹判为手写。
  // 保守优先：宁可留一点痕迹，也不擦掉题干。擦净程度由 level 控制。
  function estimateRowBg(d, w, h) {
    const stepX = Math.max(1, Math.floor(w / 180));
    const raw = new Array(h);
    let ar = 0, ag = 0, ab = 0, ac = 0;
    for (let y = 0; y < h; y++) {
      const base = y * w;
      let sr = 0, sg = 0, sb = 0, c = 0;
      for (let x = 0; x < w; x += stepX) {
        const i = (base + x) << 2;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (r > 140 && g > 140 && b > 135) { sr += r; sg += g; sb += b; c++; }
      }
      if (c > 2) { raw[y] = [sr / c, sg / c, sb / c]; ar += sr / c; ag += sg / c; ab += sb / c; ac++; }
      else raw[y] = null;
    }
    const fr = ac ? ar / ac : 245, fg = ac ? ag / ac : 243, fb = ac ? ab / ac : 238;
    for (let y = 0; y < h; y++) if (!raw[y]) raw[y] = [fr, fg, fb];
    const rowBg = new Array(h);
    for (let y = 0; y < h; y++) {
      const a = raw[y > 0 ? y - 1 : 0], m = raw[y], z = raw[y < h - 1 ? y + 1 : h - 1];
      rowBg[y] = [(a[0] + m[0] * 2 + z[0]) / 4, (a[1] + m[1] * 2 + z[1]) / 4, (a[2] + m[2] * 2 + z[2]) / 4];
    }
    return rowBg;
  }

  // opts.level: 'safe'(最保守) | 'normal'(默认) | 'strong'(尽量擦净)
  function smartErase(src, opts) {
    const o = opts || {};
    const level = o.level || 'normal';
    const maxSide = o.maxSide || 1700;
    const CFG = {
      safe:   { colorBright: 14, colorDark: 32, sparse: 0.20, outside: 0.30, dilate: 1 },
      normal: { colorBright: 10, colorDark: 27, sparse: 0.34, outside: 0.42, dilate: 2 },
      strong: { colorBright: 8,  colorDark: 23, sparse: 0.48, outside: 0.55, dilate: 2 }
    }[level] || { colorBright: 10, colorDark: 27, sparse: 0.34, outside: 0.42, dilate: 2 };

    return drawToCanvas(src, maxSide).then(({ canvas, ctx, w, h }) => {
      let imgData;
      try { imgData = ctx.getImageData(0, 0, w, h); }
      catch (e) { return { dataUrl: exportCanvas(canvas, 0.94), changed: false, marked: 0 }; }
      const d = imgData.data, n = w * h;
      const rowBg = estimateRowBg(d, w, h);

      // 1) 逐像素亮度 / 色偏 / 墨迹
      const lum = new Float32Array(n);
      const color = new Float32Array(n);
      const dark = new Uint8Array(n);
      const rowInk = new Int32Array(h);
      for (let y = 0; y < h; y++) {
        const bg = rowBg[y];
        const pr = bg[0] > 1 ? bg[0] : 1, pg = bg[1] > 1 ? bg[1] : 1, pb = bg[2] > 1 ? bg[2] : 1;
        const pSum = pr + pg + pb;
        const paperLum = pr * 0.3 + pg * 0.59 + pb * 0.11;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x, i = p << 2;
          const R = d[i], G = d[i + 1], B = d[i + 2];
          const L = R * 0.3 + G * 0.59 + B * 0.11;
          lum[p] = L;
          const t = (R + G + B) / pSum;
          const er = R - pr * t, eg = G - pg * t, eb = B - pb * t;
          let s = Math.abs(er);
          if (Math.abs(eg) > s) s = Math.abs(eg);
          if (Math.abs(eb) > s) s = Math.abs(eb);
          color[p] = s > 255 ? 255 : s;
          if (L < paperLum * 0.70) { dark[p] = 1; rowInk[y]++; }
        }
      }

      const mask = new Uint8Array(n);
      let marked = 0;
      const mark = p => { if (!mask[p]) { mask[p] = 1; marked++; } };

      // 2) 彩色笔：色偏残差
      for (let y = 0; y < h; y++) {
        const bg = rowBg[y];
        const paperLum = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x;
          if (!dark[p] && lum[p] > paperLum * 0.94) continue;
          const th = lum[p] < paperLum * 0.6 ? CFG.colorDark : CFG.colorBright;
          if (color[p] >= th) mark(p);
        }
      }

      // 3) 行结构：正文行带之外的孤立手写墨迹
      const sm = new Float32Array(h);
      const kw = Math.max(2, Math.round(h * 0.006));
      for (let y = 0; y < h; y++) {
        let s = 0, c = 0;
        for (let k = -kw; k <= kw; k++) {
          const yy = y + k;
          if (yy >= 0 && yy < h) { s += rowInk[yy]; c++; }
        }
        sm[y] = s / (c || 1);
      }
      // 正文行 = 墨迹量 >= 中位值的行（只统计有墨的行）
      const nz = [];
      for (let y = 0; y < h; y++) if (sm[y] > 0) nz.push(sm[y]);
      nz.sort((a, b) => a - b);
      const med = nz.length ? nz[nz.length >> 1] : 0;
      const textTh = Math.max(2, med * 0.55);
      // 正文带：对正文行向上下扩张约 0.6 个行高，避免擦到字的抗锯齿边缘
      const textBand = new Uint8Array(h);
      let run = 0, runs = 0, runSum = 0;
      for (let y = 0; y < h; y++) {
        if (sm[y] >= textTh) run++;
        else if (run > 0) { runs++; runSum += run; run = 0; }
      }
      if (run > 0) { runs++; runSum += run; }
      const lineH = runs ? Math.max(6, Math.round(runSum / runs)) : Math.round(h * 0.035);
      const pad = Math.max(2, Math.round(lineH * 0.35));
      for (let y = 0; y < h; y++) {
        if (sm[y] < textTh) continue;
        for (let k = -pad; k <= pad; k++) {
          const yy = y + k;
          if (yy >= 0 && yy < h) textBand[yy] = 1;
        }
      }
      // 稀疏行（正文带之外）里的孤立墨迹 = 手写答案 / 勾选 / 划线
      const sparseTh = Math.max(1, med * CFG.sparse);
      for (let y = 0; y < h; y++) {
        if (textBand[y]) continue;
        if (sm[y] >= sparseTh) continue;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x;
          if (dark[p]) mark(p);
        }
      }
      // 题末/页面边缘大片空白区的孤立墨迹
      const outsideBand = Math.max(2, Math.round(h * 0.012));
      for (let y = 0; y < h; y++) {
        if (textBand[y]) continue;
        if (sm[y] >= med * CFG.outside) continue;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x;
          if (dark[p]) mark(p);
        }
      }

      if (marked < 30 || marked > n * 0.26) {
        return { dataUrl: exportCanvas(canvas, 0.94), changed: false, marked: 0 };
      }

      // 4) 轻度膨胀，覆盖抗锯齿边缘（贴着纸色，避免白斑）
      let cur = mask;
      for (let t = 0; t < CFG.dilate; t++) {
        const next = cur.slice();
        for (let y = 1; y < h - 1; y++) {
          const base = y * w;
          for (let x = 1; x < w - 1; x++) {
            const p = base + x;
            if (cur[p]) continue;
            if (color[p] < 3) continue;
            if (cur[p - 1] || cur[p + 1] || cur[p - w] || cur[p + w]) next[p] = 1;
          }
        }
        cur = next;
      }

      // 5) 纸色填充
      for (let y = 0; y < h; y++) {
        const bg = rowBg[y];
        const br = bg[0] | 0, bgc = bg[1] | 0, bb = bg[2] | 0;
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const p = base + x;
          if (!cur[p]) continue;
          const j = ((x * 7 + y * 13) % 5) - 2;
          const i = p << 2;
          d[i] = Math.max(0, Math.min(255, br + j));
          d[i + 1] = Math.max(0, Math.min(255, bgc + j));
          d[i + 2] = Math.max(0, Math.min(255, bb + j));
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return { dataUrl: exportCanvas(canvas, 0.94), changed: true, marked };
    });
  }

  // 一键智能提取：自动拆题 + 智能擦除 + 白底化，产出干净题干图数组
  // 返回 Promise<Array<{ path, subject }>>
  function autoExtract(src, opts) {
    const o = opts || {};
    const level = o.level || 'normal';
    return detectSplits(src).then(res => {
      const cuts = (res.cuts || []).filter(c => c > 0.03 && c < 0.97);
      const bounds = [0].concat(cuts).concat([1]);
      return smartErase(src, { level, maxSide: 1800 }).then(erased => {
        const base = erased.changed ? erased.dataUrl : src;
        const tasks = [];
        for (let i = 0; i < bounds.length - 1; i++) {
          const a = bounds[i], b = bounds[i + 1];
          if (b - a < 0.05) continue;
          tasks.push(
            cropVertical(base, a, b)
              .then(p => flattenPaper(p, { maxSide: 1500 }).catch(() => p))
              .catch(() => cropVertical(src, a, b))
          );
        }
        return Promise.all(tasks);
      });
    });
  }

  global.Img = {
    loadImage, getImgInfo, exportCanvas, drawToCanvas, cropFromSource,
    detectSplits, eraseRedMarks, paperGrid, gridColor, eraseByStrokes,
    flattenPaper, rotateImage, cropVertical, cropRegion,
    smartErase, autoExtract
  };
})(window);
