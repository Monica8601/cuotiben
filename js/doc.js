/* 文档排版 —— 浏览器版本
 * layout 只算几何（0~1 归一化），buildPages 用同一几何渲染整页图。
 * 预览与导出同源。
 */
(function (global) {
  'use strict';
  const PAGE_W = 1000;
  const PAD = 46;
  const GAP_LEVELS = { tight: 16, normal: 40, loose: 76 };

  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function pageHeight(size) { return size === 'b5' ? Math.round(PAGE_W * 1.2) : Math.round(PAGE_W * 1.414); }
  function perPage(size) { return size === 'b5' ? 2 : 3; }
  function gapValue(level) { return GAP_LEVELS[level] || GAP_LEVELS.normal; }

  function pickImage(item, mark, flat) {
    if (!item) return '';
    const base = mark === 'erase'
      ? (item.erasedPath || item.imagePath || '')
      : (item.imagePath || '');
    if (flat && item.flatPath && item.flatBase === base) return item.flatPath;
    return base;
  }

  function buildPageBlocks(items, infos, start, end, pageH, answerH, gapLevel) {
    const imgW = PAGE_W - PAD * 2;
    const contentH = pageH - PAD * 2;
    const n = Math.max(0, end - start);
    const hs = [], ws = [];
    for (let k = 0; k < n; k++) {
      const info = infos[start + k] || {};
      const iw = info.width || imgW, ih = info.height || Math.round(imgW * 0.4);
      const ratio = Math.min(imgW / iw, 1);
      hs.push(Math.max(36, ih * ratio));
      ws.push(Math.min(imgW, iw * ratio));
    }
    let sumImg = hs.reduce((a, b) => a + b, 0);
    const ansTotal = answerH * n;
    let gap = gapValue(gapLevel);
    let gapTotal = n > 1 ? gap * (n - 1) : 0;
    if (sumImg + gapTotal + ansTotal > contentH) {
      const minGapTotal = n > 1 ? 8 * (n - 1) : 0;
      const roomForGap = contentH - sumImg - ansTotal;
      if (roomForGap >= minGapTotal) {
        gapTotal = roomForGap;
        gap = n > 1 ? gapTotal / (n - 1) : 0;
      } else {
        gap = 8; gapTotal = minGapTotal;
        const avail = contentH - gapTotal - ansTotal;
        const ratio = Math.max(0.12, avail / (sumImg || 1));
        for (let k = 0; k < n; k++) hs[k] *= ratio;
        sumImg = hs.reduce((a, b) => a + b, 0);
      }
    }
    const blocks = [];
    let top = PAD;
    for (let k = 0; k < n; k++) {
      const idx = start + k;
      const it = items[idx] || {};
      const adj = it.adj;
      const w0 = ws[k], h0 = hs[k];
      let x = PAD, y = top, s = 1;
      if (adj) {
        s = clamp(typeof adj.s === 'number' ? adj.s : 1, 0.3, 3);
        if (typeof adj.x === 'number') x = adj.x * PAGE_W;
        if (typeof adj.y === 'number') y = adj.y * pageH;
      }
      blocks.push({
        i: idx, s,
        x: x / PAGE_W, y: y / pageH,
        w: (w0 * s) / PAGE_W, h: (h0 * s) / pageH,
        w0: w0 / PAGE_W, h0: h0 / pageH
      });
      top += h0;
      if (answerH) top += answerH;
      if (k < n - 1) top += gap;
    }
    return blocks;
  }

  function layout(items, size, space, opts) {
    const o = opts || {};
    const mark = o.mark || 'keep';
    const flat = !!o.flat;
    const answerH = space === 'yes' ? (o.answerH || 110) : 0;
    const pageH = pageHeight(size);
    const per = perPage(size);
    const list = items || [];
    return Promise.all(list.map(it => {
      const src = pickImage(it, mark, flat);
      if (!src) return Promise.resolve({ width: 0, height: 0 });
      return global.Img.getImgInfo(src).catch(() => ({ width: 0, height: 0 }));
    })).then(infos => {
      const pages = [];
      for (let i = 0; i < list.length; i += per) {
        pages.push({
          blocks: buildPageBlocks(list, infos, i, Math.min(list.length, i + per), pageH, answerH, o.gap)
        });
      }
      if (!pages.length) pages.push({ blocks: [] });
      return pages;
    });
  }

  function drawPage(blocks, items, size, mark, flat) {
    const h = pageHeight(size);
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, h);
    const exportIt = () => ({ path: global.Img.exportCanvas(canvas, 0.92), width: PAGE_W, height: h });
    if (!blocks.length) return Promise.resolve(exportIt());
    return Promise.all(blocks.map(b => {
      const src = pickImage(items[b.i], mark, flat);
      if (!src) return Promise.resolve(null);
      return global.Img.loadImage(src).catch(() => null);
    })).then(imgs => {
      blocks.forEach((b, k) => {
        const img = imgs[k];
        if (!img) return;
        ctx.drawImage(img, b.x * PAGE_W, b.y * h, Math.max(1, b.w * PAGE_W), Math.max(1, b.h * h));
      });
      return exportIt();
    });
  }

  function buildPages(items, size, space, opts) {
    const mark = (opts && opts.mark) || 'keep';
    const flat = !!(opts && opts.flat);
    return layout(items, size, space, opts).then(pages =>
      Promise.all(pages.map(pg => drawPage(pg.blocks, items || [], size, mark, flat)))
    );
  }

  global.Doc = { PAGE_W, pageHeight, perPage, gapValue, pickImage, layout, buildPages };
})(window);
