/* 离线科目推测 —— 浏览器版本（从小程序版移植）
 * 不上传、不联网，只看图片的排版/笔画特征。
 * 没有 OCR，只给「初步推测」，先猜一个、用户一键改。
 */
(function (global) {
  'use strict';
  const Img = global.Img;
  const SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理'];

  function avg(a) {
    if (!a || !a.length) return 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function median(a) {
    if (!a || !a.length) return 0;
    const b = a.slice().sort((x, y) => x - y);
    return b[Math.floor(b.length / 2)];
  }

  function analyze(d, w, h) {
    let sr = 0, sg = 0, sb = 0, c = 0;
    const step = Math.max(1, Math.floor((w * h) / 8000));
    for (let p = 0; p < w * h; p += step) {
      const i = p << 2;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const L = r * 0.3 + g * 0.59 + b * 0.11;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (L > 185 && mx - mn < 46) { sr += r; sg += g; sb += b; c++; }
    }
    const pr = c ? sr / c : 250, pg = c ? sg / c : 249, pb = c ? sb / c : 245;
    const paperLum = pr * 0.3 + pg * 0.59 + pb * 0.11;
    const threshold = paperLum - 46;

    const bin = new Uint8Array(w * h);
    let ink = 0;
    for (let y = 0; y < h; y++) {
      const base = y * w;
      for (let x = 0; x < w; x++) {
        const i = (base + x) << 2;
        const L = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
        if (L < threshold) { bin[base + x] = 1; ink++; }
      }
    }

    const rowInk = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      let n = 0;
      const base = y * w;
      for (let x = 0; x < w; x++) n += bin[base + x];
      rowInk[y] = n;
    }
    const rowTh = Math.max(3, w * 0.004);
    const lines = [];
    let y = 0;
    while (y < h) {
      while (y < h && rowInk[y] < rowTh) y++;
      if (y >= h) break;
      const s = y;
      while (y < h && rowInk[y] >= rowTh) y++;
      const e = y;
      if (e - s >= 4) lines.push([s, e]);
    }

    const charW = [], charH = [], gaps = [];
    lines.forEach(pair => {
      const s = pair[0], e = pair[1];
      const cols = new Int32Array(w);
      for (let yy = s; yy < e; yy++) {
        const base = yy * w;
        for (let x = 0; x < w; x++) cols[x] += bin[base + x];
      }
      const colTh = Math.max(1, Math.floor((e - s) * 0.1));
      let x = 0, prevEnd = -1;
      while (x < w) {
        while (x < w && cols[x] < colTh) x++;
        if (x >= w) break;
        const cs = x;
        while (x < w && cols[x] >= colTh) x++;
        const ce = x;
        const cw = ce - cs, ch = e - s;
        if (cw >= 2 && cw <= Math.min(70, w * 0.12) && ch >= 4) {
          charW.push(cw);
          charH.push(ch);
          if (prevEnd >= 0) gaps.push(cs - prevEnd);
          prevEnd = ce;
        }
      }
    });

    let longH = 0, longV = 0;
    for (let yy = 0; yy < h; yy++) {
      let run = 0, maxRun = 0;
      const base = yy * w;
      for (let x = 0; x < w; x++) {
        if (bin[base + x]) { run++; if (run > maxRun) maxRun = run; } else run = 0;
      }
      if (maxRun > w * 0.14) longH++;
    }
    for (let x = 0; x < w; x++) {
      let run = 0, maxRun = 0;
      for (let yy = 0; yy < h; yy++) {
        if (bin[yy * w + x]) { run++; if (run > maxRun) maxRun = run; } else run = 0;
      }
      if (maxRun > h * 0.16) longV++;
    }

    const aw = avg(charW), ah = avg(charH);
    const medH = median(charH);
    return {
      w, h, lines: lines.length, charCount: charH.length,
      avgW: aw, avgH: ah, ratio: ah ? aw / ah : 1,
      smallRatio: charH.length ? charH.filter(v => v < medH * 0.72).length / charH.length : 0,
      longH, longV, inkDensity: ink / (w * h), avgGap: avg(gaps)
    };
  }

  function decide(f) {
    if (!f || f.charCount < 6) return { name: '', confidence: 0, features: f };
    const score = {};
    SUBJECTS.forEach(n => { score[n] = 0; });
    const geo = f.longH + f.longV;
    if (geo >= 4) { score.数学 += 3; score.物理 += 2; }
    else if (geo >= 1) { score.数学 += 1; score.物理 += 1; }
    if (f.ratio < 0.62) { score.英语 += 3; score.数学 += 1; }
    else if (f.ratio < 0.78) { score.英语 += 1; score.数学 += 1; }
    else if (f.ratio <= 1.18) { score.语文 += 2; score.历史 += 1; score.政治 += 1; score.地理 += 1; }
    else { score.语文 += 1; score.生物 += 1; }
    if (f.smallRatio > 0.32) { score.数学 += 2; score.化学 += 2; }
    else if (f.smallRatio > 0.2) { score.数学 += 1; score.化学 += 1; }
    if (f.charCount > 110 && f.ratio < 0.78) score.英语 += 2;
    if (f.charCount > 70 && f.ratio >= 0.85) score.语文 += 1;
    if (f.inkDensity > 0.11) score.语文 += 1;
    score.语文 += 1;
    let best = '', top = -1, total = 0;
    SUBJECTS.forEach(n => {
      total += score[n];
      if (score[n] > top) { top = score[n]; best = n; }
    });
    return { name: best, confidence: total ? Math.round((top / total) * 100) / 100 : 0, features: f };
  }

  function guess(src, opts) {
    const maxSide = (opts && opts.maxSide) || 1200;
    return Img.drawToCanvas(src, maxSide).then(({ ctx, w, h }) => {
      const imgData = ctx.getImageData(0, 0, w, h);
      return decide(analyze(imgData.data, w, h));
    }).catch(() => ({ name: '', confidence: 0, features: null }));
  }

  global.Classify = { guess, analyze, decide, SUBJECTS };
})(window);
