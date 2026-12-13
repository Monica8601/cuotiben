/* 错题本网页版 —— 主逻辑（按小程序版 1:1 交互重写）
 * 全部浏览器本地处理，不联网、不上传。
 */
(function () {
  'use strict';

  const HISTORY_KEY = 'cuotiben_web_history';
  const Img = window.Img, Doc = window.Doc, Exporter = window.Exporter, Classify = window.Classify;

  // ---------- 会话状态 ----------
  const session = {
    images: [],   // 处理页：{ id, path, erasedPath, crop:{x,y,w,h}, blocks:[{a,b,del,subject,guessed}] }
    items: [],    // 排版/导出页：{ id, imagePath, erasedPath, flatPath, flatBase, adj, subject }
    settings: { size: 'a4', mark: 'keep', space: 'yes', gap: 'normal', flat: true },
    ansHeight: 110,
    docName: '',
    createdAt: ''
  };
  let recleanIdx = -1;   // 补擦模式：来源 item 下标（-1 表示普通处理）
  let smartLevel = 'normal'; // 智能擦除力度：safe / normal / strong
  let uid = 1;
  const nextId = () => Date.now() + '_' + (uid++);

  // ---------- 工具 ----------
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.prototype.slice.call(document.querySelectorAll(sel));
  function show(id) {
    $$('.screen').forEach(s => s.classList.remove('active'));
    $('#' + id).classList.add('active');
  }
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), ms || 2000);
  }
  function busy(on, text) {
    const b = $('#busy');
    b.classList.toggle('show', !!on);
    if (text) $('#busy-text').textContent = text;
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function formatTime(ts) {
    const n = Number(ts);
    if (!n || !isFinite(n)) return '';
    const d = new Date(n);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function readFiles(fileList) {
    const files = Array.prototype.slice.call(fileList).filter(f => /^image\//.test(f.type));
    return Promise.all(files.map(f => new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(f);
    })));
  }
  function touchPos(e) {
    if (e.touches && e.touches.length) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    if (e.changedTouches && e.changedTouches.length) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    return { x: e.clientX || 0, y: e.clientY || 0 };
  }

  // ---------- 历史记录 ----------
  function getHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  function setHistory(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 30))); } catch (e) {}
  }
  function addHistory(rec) {
    const list = getHistory();
    const r = Object.assign({ id: Date.now() + '_' + nextId(), name: '未命名' }, rec);
    if (!r.time) r.time = formatTime(Date.now());
    list.unshift(r);
    setHistory(list);
    return r;
  }
  function removeHistory(id) {
    setHistory(getHistory().filter(r => String(r.id) !== String(id)));
  }
  function renameHistory(id, name) {
    const clean = String(name == null ? '' : name).trim() || '未命名';
    setHistory(getHistory().map(r => String(r.id) === String(id) ? Object.assign({}, r, { name: clean }) : r));
  }

  // ---------- 首页 ----------
  function renderHome() {
    const list = getHistory();
    const box = $('#history-list');
    if (!list.length) {
      box.innerHTML = '<div class="empty"><span class="empty-icon">◌</span><span class="empty-text">还没有整理记录，拍一张试试吧</span></div>';
      return;
    }
    box.innerHTML = list.map(r =>
      '<div class="h-item" data-id="' + r.id + '">' +
        '<div class="h-thumb">文</div>' +
        '<div class="h-info" data-act="rename" data-id="' + r.id + '">' +
          '<span class="h-title">' + escapeHtml(r.name) + '</span>' +
          '<span class="h-meta">' + escapeHtml(r.time || '') + ' · ' + (r.count || 0) + ' 道题 · ' + (r.size || 'A4') + '</span>' +
        '</div>' +
        '<div class="h-rename" data-act="rename" data-id="' + r.id + '">命名</div>' +
        '<div class="h-del" data-act="del" data-id="' + r.id + '">删除</div>' +
      '</div>'
    ).join('');
  }

  // ---------- 导入 ----------
  let pendingKind = null; // 'process' | 'panel'
  function pickFiles(source, input) {
    pendingSource = source;
    input.value = '';
    input.click();
  }
  let pendingSource = null;
  function onPicked(e) {
    const files = e.target.files;
    if (!files || !files.length) return;
    busy(true, '正在读取照片…');
    readFiles(files).then(paths => {
      busy(false);
      if (!paths.length) return;
      if (pendingKind === 'panel') {
        paths.forEach(p => session.items.push(newItem(p, guessSubjectOf(p))));
        pendingKind = null;
        renderPanel();
        renderLayout();
      } else if (pendingKind === 'smart') {
        pendingKind = null; recleanIdx = -1;
        smartExtract(paths);
      } else if (pendingSource === 'add') {
        paths.forEach(p => session.images.push(newImage(p)));
        autoGuessSubjects();
        renderProcess();
      } else {
        recleanIdx = -1;
        session.images = paths.map(newImage);
        cur = 0;
        autoGuessSubjects();
        renderProcess();
        show('screen-process');
      }
    }).catch(err => {
      busy(false);
      toast('读取照片失败：' + (err.message || '未知错误'));
    });
  }
  function newImage(path) {
    return { id: nextId(), path, erasedPath: '', crop: { x: 0, y: 0, w: 1, h: 1 },
      blocks: [{ a: 0, b: 1, del: false, subject: '', guessed: true }] };
  }
  function newItem(path, subject) {
    return { id: nextId(), imagePath: path, erasedPath: '', flatPath: '', flatBase: '', adj: null, subject: subject || '' };
  }

  // ---------- 一键智能提取 ----------
  // 自动拆题 + 智能擦除笔迹 + 白底化，直接生成干净题干并进入排版页。
  function smartExtract(paths) {
    busy(true, '正在智能提取题目…');
    const tasks = paths.map(p => Img.autoExtract(p, { level: smartLevel }));
    Promise.all(tasks).then(groups => {
      const imgs = [];
      groups.forEach(list => (list || []).forEach(p => imgs.push(p)));
      busy(false);
      if (!imgs.length) { toast('没有识别到题目，请换张更清晰的照片'); return; }
      session.images = imgs.map(newImage);
      session.images.forEach(im => { im.erasedPath = im.path; }); // 擦除已完成，保留/擦除两种模式都显示干净图
      session.items = imgs.map(p => {
        const it = newItem(p, '');
        it.erasedPath = p; // 干净题干，两种痕迹模式通用
        return it;
      });
      session.settings.mark = 'erase';
      session.settings.space = 'yes';
      session.settings.flat = true;
      session.createdAt = formatTime(Date.now());
      pageIndex = 0;
      show('screen-layout');
      renderLayout();
      toast('已提取 ' + session.items.length + ' 道题，确认后可删除或调整');
    }).catch(err => { busy(false); toast('智能提取失败：' + (err.message || '未知')); });
  }
  function openSmartSheet(source) {
    const sheet = $('#smart-sheet');
    if (!sheet) { // 无弹层时直接用当前力度开始
      pendingKind = 'smart';
      pickFiles(source, source === 'camera' ? $('#file-camera') : $('#file-album'));
      return;
    }
    sheet.classList.add('show');
    sheet.dataset.src = source;
  }

  // ---------- 处理页 ----------
  let cur = 0;
  let procMode = 'view'; // view / crop / brush
  const brush = { strokes: [], drawing: false, grid: null, r: 0.03, zoom: 1, panX: 0, panY: 0 };

  function currentImage() { return session.images[cur]; }
  function keptBlocks(im) { return im ? im.blocks.filter(b => !b.del) : []; }
  function subjectOfImage(im) {
    const bs = keptBlocks(im);
    if (!bs.length) return '';
    const names = [];
    bs.forEach(b => { const n = b.subject || ''; if (n && names.indexOf(n) < 0) names.push(n); });
    if (!names.length) return '';
    return names.length === 1 ? names[0] : '混合';
  }
  function guessSubjectOf(src) {
    // 异步识别在 autoGuessSubjects 中处理；这里返回空，稍后回填
    return '';
  }

  function renderProcess() {
    const im = currentImage();
    // 拆分状态条
    const n = im ? keptBlocks(im).length : 0;
    $('#split-t1').textContent = '题目拆分 · ' + n + ' 道';
    $('#split-t2').textContent = n > 1 ? '拖紫线微调 · 线上✕合并 · 块✕去掉' : '一张图默认一道题，需要再拆';
    // 预览区
    const hasImg = !!im;
    $('#empty-stage').style.display = hasImg ? 'none' : 'flex';
    $('#preview-wrap').style.display = hasImg ? 'block' : 'none';
    $('#tool-bar').style.display = (hasImg && procMode === 'view') ? 'flex' : 'none';
    $('#proc-card').style.display = hasImg ? 'block' : 'none';
    $('#img-nav').style.display = session.images.length > 1 ? 'flex' : 'none';
    if (!hasImg) {
      $('#img-dots').textContent = '0 / 0';
      $('#img-prev').classList.add('disabled');
      $('#img-next').classList.add('disabled');
      return;
    }
    $('#img-dots').textContent = (cur + 1) + ' / ' + session.images.length;
    $('#img-prev').classList.toggle('disabled', cur === 0);
    $('#img-next').classList.toggle('disabled', cur >= session.images.length - 1);

    const src = session.settings.mark === 'erase' && im.erasedPath ? im.erasedPath : im.path;
    const imgEl = $('#preview-img');
    imgEl.src = src;
    const setup = () => {
      fitPreview(imgEl.naturalWidth, imgEl.naturalHeight);
      applyCropBox();
      sizeBrushCanvas();
      if (brush.grid) drawStrokeOverlay();
    };
    if (imgEl.complete && imgEl.naturalWidth) setup(); else imgEl.onload = setup;

    renderBlockZones();
    renderSplitLines();
    syncMarkUI();
    syncSubjectUI();
    setProcMode(procMode);
  }

  function fitPreview(iw, ih) {
    const area = $('#preview-area');
    const availW = Math.max(120, area.clientWidth - 12);
    const availH = Math.max(120, area.clientHeight - 12);
    if (!iw || !ih) { iw = availW; ih = availH; }
    const scale = Math.min(availW / iw, availH / ih);
    const w = Math.max(1, Math.round(iw * scale));
    const h = Math.max(1, Math.round(ih * scale));
    const wrap = $('#preview-wrap');
    wrap.style.width = w + 'px';
    wrap.style.height = h + 'px';
  }

  // 块标记（序号 / 删除 / 恢复）—— 叠加在预览图上
  function renderBlockZones() {
    const im = currentImage();
    const layer = $('#blk-layer');
    if (!im) { layer.innerHTML = ''; return; }
    layer.innerHTML = im.blocks.map((b, i) => {
      const nm = b.subject || (i + 1);
      const cls = 'bz-idx' + (b.del ? ' dim' : '') + (b.subject ? ' tagged' : '');
      const action = b.del
        ? '<div class="bz-restore" data-act="restore" data-i="' + i + '">恢复</div>'
        : '<div class="bz-del" data-act="delblock" data-i="' + i + '">✕</div>';
      return '<div class="blk-zone ' + (b.del ? 'off' : '') + '" style="top:' + (b.a * 100) + '%;height:' + ((b.b - b.a) * 100) + '%">' +
        '<div class="' + cls + '" data-act="subject" data-i="' + i + '">' + escapeHtml(nm) + '</div>' +
        action + '</div>';
    }).join('');
  }

  // 分割线：相邻块之间的边界，可拖动微调、可删除
  function renderSplitLines() {
    const im = currentImage();
    const box = $('#split-lines');
    if (!im) { box.innerHTML = ''; return; }
    const bs = im.blocks;
    let html = '';
    for (let i = 0; i < bs.length - 1; i++) {
      const pos = bs[i].b;
      html += '<div class="split-line" data-line="' + i + '" style="top:' + (pos * 100) + '%">' +
        '<div class="grip">分割线 ' + (i + 1) + '</div>' +
        '<div class="rm" data-act="rmline" data-i="' + i + '">✕</div></div>';
    }
    box.innerHTML = html;
  }

  function applyCropBox() {
    const box = $('#crop-box');
    if (!box) return;
    const im = currentImage();
    if (!im) return;
    const c = im.crop;
    box.style.left = (c.x * 100) + '%';
    box.style.top = (c.y * 100) + '%';
    box.style.width = (c.w * 100) + '%';
    box.style.height = (c.h * 100) + '%';
  }

  function setProcMode(mode) {
    procMode = mode;
    const im = currentImage();
    if (!im) mode = 'view';
    $('#crop-layer').style.display = (mode === 'crop' && im) ? 'block' : 'none';
    $('#erase-canvas').style.display = (mode === 'brush' && im) ? 'block' : 'none';
    $('#brush-bar').style.display = (mode === 'brush' && im) ? 'block' : 'none';
    $('#crop-tip').style.display = (mode === 'crop' && im) ? 'block' : 'none';
    $('#crop-actions').style.display = (mode === 'crop' && im) ? 'flex' : 'none';
    $('#tool-bar').style.display = (mode === 'view' && im) ? 'flex' : 'none';
    $('#blk-layer').style.display = (mode === 'view' && im) ? 'block' : 'none';
    $('#split-lines').style.display = (mode === 'view' && im) ? 'block' : 'none';
    $('#edit-fab').style.display = (mode === 'view' && im) ? 'block' : 'none';
    $('#erase-actions').style.display = (session.settings.mark === 'erase' && mode === 'view' && im) ? 'flex' : 'none';
    // 涂抹模式要显示底图，非涂抹隐藏分割线等
    if (mode === 'brush' && im) {
      const src = im.erasedPath || im.path;
      const cv = $('#erase-canvas');
      sizeBrushCanvas();
      const ctx = cv.getContext('2d');
      Img.loadImage(src).then(pic => {
        drawBrushScene(pic);
      }).catch(() => {});
    }
  }

  function syncMarkUI() {
    $$('.seg-btn[data-mark]').forEach(b => b.classList.toggle('on', b.dataset.mark === session.settings.mark));
    $('#erase-actions').style.display = (session.settings.mark === 'erase' && procMode === 'view' && currentImage()) ? 'flex' : 'none';
  }
  function syncSubjectUI() {
    const im = currentImage();
    const name = subjectOfImage(im);
    const v = $('#subject-val');
    v.textContent = name || '未识别';
    v.classList.toggle('dim', !name);
  }
  function switchMark(mark) {
    session.settings.mark = mark;
    syncMarkUI();
    renderProcess();
  }
  function switchSpace(space) {
    session.settings.space = space;
    $$('.seg-btn[data-space]').forEach(b => b.classList.toggle('on', b.dataset.space === space));
  }

  // ---- 拆分：加分割 / 自动分割 / 删除边界 / 删块 / 恢复 ----
  function addSplit() {
    const im = currentImage();
    if (!im) return;
    const bs = im.blocks.filter(b => !b.del);
    let target = bs[0], maxLen = 0;
    bs.forEach(b => { if (b.b - b.a > maxLen) { maxLen = b.b - b.a; target = b; } });
    if (!target || maxLen < 0.12) { toast('这一块太小，不能再切'); return; }
    const mid = (target.a + target.b) / 2;
    const idx = im.blocks.indexOf(target);
    const nb = { a: target.a, b: mid, del: false, subject: target.subject || '', guessed: target.guessed !== false };
    im.blocks.splice(idx, 1, nb, { a: mid, b: target.b, del: false, subject: target.subject || '', guessed: nb.guessed });
    renderBlockZones(); renderSplitLines();
    toast('已加一道分割，可继续切分');
  }
  function autoSplit() {
    const im = currentImage();
    if (!im) return;
    busy(true, '正在识别题目间隔…');
    Img.detectSplits(im.path).then(res => {
      busy(false);
      if (!res.cuts || res.cuts.length === 1) { toast('没识别到明显间隔，请用「＋分割」'); return; }
      const cuts = res.cuts.filter(c => c > 0.04 && c < 0.96);
      const bounds = [0].concat(cuts).concat([1]);
      im.blocks = [];
      for (let i = 0; i < bounds.length - 1; i++) {
        im.blocks.push({ a: bounds[i], b: bounds[i + 1], del: false, subject: '', guessed: true });
      }
      im.blocks.sort((x, y) => x.a - y.a);
      renderBlockZones(); renderSplitLines();
      autoGuessSubjects();
      toast('已自动拆成 ' + im.blocks.length + ' 块，请核对');
    }).catch(err => { busy(false); toast('自动拆题失败：' + (err.message || '未知')); });
  }
  function rmLine(i) {
    const im = currentImage();
    if (!im || i < 0 || i >= im.blocks.length - 1) return;
    // 合并相邻两块
    const left = im.blocks[i], right = im.blocks[i + 1];
    left.b = right.b;
    im.blocks.splice(i + 1, 1);
    renderBlockZones(); renderSplitLines();
    toast('已合并分割线');
  }
  function delBlock(i) {
    const im = currentImage();
    if (!im || !im.blocks[i]) return;
    im.blocks[i].del = true;
    renderBlockZones(); renderSplitLines(); syncSubjectUI();
    $('#split-t1').textContent = '题目拆分 · ' + keptBlocks(im).length + ' 道';
  }
  function restoreBlock(i) {
    const im = currentImage();
    if (!im || !im.blocks[i]) return;
    im.blocks[i].del = false;
    renderBlockZones(); renderSplitLines(); syncSubjectUI();
    $('#split-t1').textContent = '题目拆分 · ' + keptBlocks(im).length + ' 道';
  }

  // 拖动分割线
  let lineDrag = null;
  function onLineStart(e) {
    if (procMode !== 'view') return;
    const line = e.target.closest('[data-line]');
    if (!line) return;
    const i = +line.dataset.line;
    const im = currentImage();
    lineDrag = { i, start: touchPos(e), a: im.blocks[i].b,
      lo: im.blocks[i].a + 0.03, hi: im.blocks[i + 1].b - 0.03 };
    e.preventDefault();
  }
  function onLineMove(e) {
    if (!lineDrag) return;
    const wrap = $('#preview-wrap').getBoundingClientRect();
    if (!wrap.height) return;
    const p = touchPos(e);
    const im = currentImage();
    const dy = (p.y - lineDrag.start.y) / wrap.height;
    const pos = clamp(lineDrag.a + dy, lineDrag.lo, lineDrag.hi);
    im.blocks[lineDrag.i].b = pos;
    im.blocks[lineDrag.i + 1].a = pos;
    renderSplitLines(); renderBlockZones();
    e.preventDefault();
  }
  function onLineEnd() { lineDrag = null; }

  // 可拖动的编辑 FAB
  let fabDrag = null;
  function onFabStart(e) {
    if (e.target.id !== 'edit-fab') return;
    const fab = $('#edit-fab');
    const r = fab.getBoundingClientRect();
    const wrap = $('#preview-wrap').getBoundingClientRect();
    fabDrag = { start: touchPos(e), x: r.left - wrap.left, y: r.top - wrap.top, moved: false };
    e.preventDefault();
  }
  function onFabMove(e) {
    if (!fabDrag) return;
    const p = touchPos(e);
    const wrap = $('#preview-wrap').getBoundingClientRect();
    const dx = p.x - fabDrag.start.x, dy = p.y - fabDrag.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) fabDrag.moved = true;
    const fab = $('#edit-fab');
    fab.style.left = clamp(fabDrag.x + dx, 0, Math.max(0, wrap.width - fab.offsetWidth)) + 'px';
    fab.style.top = clamp(fabDrag.y + dy, 0, Math.max(0, wrap.height - fab.offsetHeight)) + 'px';
    fab.style.right = 'auto';
    e.preventDefault();
  }
  function onFabEnd() {
    if (fabDrag && !fabDrag.moved) enterCrop();
    fabDrag = null;
  }

  // ---- 裁剪 ----
  let cropDrag = null;
  function onCropStart(e) {
    if (procMode !== 'crop') return;
    const hEl = e.target.closest('[data-crop]');
    if (!hEl) return;
    const h = hEl.dataset.h || 'move';
    const p = touchPos(e);
    const wrap = $('#preview-wrap').getBoundingClientRect();
    cropDrag = { h, start: p, rect: Object.assign({}, currentImage().crop), w: wrap.width, h2: wrap.height };
    e.preventDefault();
  }
  function onCropMove(e) {
    if (!cropDrag) return;
    const p = touchPos(e);
    const dx = (p.x - cropDrag.start.x) / (cropDrag.w || 1);
    const dy = (p.y - cropDrag.start.y) / (cropDrag.h2 || 1);
    const s = cropDrag.rect, MIN = 0.12, r = Object.assign({}, s), h = cropDrag.h;
    if (h === 'move') {
      r.x = clamp(s.x + dx, 0, 1 - s.w);
      r.y = clamp(s.y + dy, 0, 1 - s.h);
    } else {
      if (h.indexOf('l') >= 0) { r.x = clamp(s.x + dx, 0, s.x + s.w - MIN); r.w = s.w + (s.x - r.x); }
      if (h.indexOf('r') >= 0) r.w = clamp(s.w + dx, MIN, 1 - s.x);
      if (h.indexOf('t') >= 0) { r.y = clamp(s.y + dy, 0, s.y + s.h - MIN); r.h = s.h + (s.y - r.y); }
      if (h.indexOf('b') >= 0) r.h = clamp(s.h + dy, MIN, 1 - s.y);
    }
    currentImage().crop = r;
    applyCropBox();
    e.preventDefault();
  }
  function onCropEnd() { cropDrag = null; }
  function enterCrop() {
    if (!currentImage()) return;
    setProcMode('crop');
  }
  function resetCrop() {
    const im = currentImage();
    if (!im) return;
    im.crop = { x: 0, y: 0, w: 1, h: 1 };
    applyCropBox();
  }
  function applyCrop() {
    const im = currentImage(), c = im.crop;
    const base = (session.settings.mark === 'erase' && im.erasedPath) ? im.erasedPath : im.path;
    busy(true, '正在裁剪…');
    Img.cropRegion(base, c).then(p => {
      im.path = p; im.erasedPath = '';
      im.crop = { x: 0, y: 0, w: 1, h: 1 };
      im.blocks = [{ a: 0, b: 1, del: false, subject: im.blocks[0] && im.blocks[0].subject || '', guessed: false }];
      busy(false);
      setProcMode('view');
      renderProcess();
      toast('裁剪已应用');
    }).catch(err => { busy(false); toast('裁剪失败：' + (err.message || '未知')); });
  }
  function rotateCurrent() {
    const im = currentImage();
    if (!im) return;
    busy(true, '正在旋转…');
    Img.rotateImage(im.path).then(p => {
      im.path = p;
      if (im.erasedPath) Img.rotateImage(im.erasedPath).then(ep => { im.erasedPath = ep; }).catch(() => {});
      busy(false);
      renderProcess();
      toast('已旋转 90°');
    }).catch(err => { busy(false); toast('旋转失败：' + (err.message || '未知')); });
  }
  function deleteCurrent() {
    const im = currentImage();
    if (!im) return;
    session.images.splice(cur, 1);
    cur = clamp(cur, 0, Math.max(0, session.images.length - 1));
    renderProcess();
  }

  // ---- 涂抹擦除（带缩放/平移） ----
  function sizeBrushCanvas() {
    const cv = $('#erase-canvas');
    const wrap = $('#preview-wrap').getBoundingClientRect();
    cv.width = Math.round(wrap.width * devicePixelRatio);
    cv.height = Math.round(wrap.height * devicePixelRatio);
    cv.style.width = wrap.width + 'px';
    cv.style.height = wrap.height + 'px';
  }
  function sceneToNorm(e, cv) {
    const r = cv.getBoundingClientRect();
    const p = touchPos(e);
    // 逆变换：去掉 pan 与 zoom
    const lx = (p.x - r.left - brush.panX) / (brush.zoom || 1);
    const ly = (p.y - r.top - brush.panY) / (brush.zoom || 1);
    return { x: clamp(lx / r.width, 0, 1), y: clamp(ly / r.height, 0, 1) };
  }
  function drawBrushScene(pic) {
    const cv = $('#erase-canvas');
    if (!cv || !cv.width) return;
    const ctx = cv.getContext('2d');
    const dpr = devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr * brush.zoom, 0, 0, dpr * brush.zoom, dpr * brush.panX, dpr * brush.panY);
    const W = cv.width / dpr, H = cv.height / dpr;
    if (pic) ctx.drawImage(pic, 0, 0, W, H);
    // 笔迹叠加
    ctx.fillStyle = 'rgba(79,70,229,0.32)';
    ctx.strokeStyle = 'rgba(79,70,229,0.32)';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    brush.strokes.forEach(s => {
      const pts = s.pts || [];
      if (!pts.length) return;
      const lw = Math.max(4, (s.r || 0.03) * Math.min(W, H));
      ctx.lineWidth = lw;
      if (pts.length === 1) {
        ctx.beginPath(); ctx.arc(pts[0].x * W, pts[0].y * H, lw / 2, 0, Math.PI * 2); ctx.fill();
        return;
      }
      ctx.beginPath(); ctx.moveTo(pts[0].x * W, pts[0].y * H);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x * W, pts[k].y * H);
      ctx.stroke();
    });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  function redrawBrush() {
    const im = currentImage();
    if (!im) return;
    const src = im.erasedPath || im.path;
    Img.loadImage(src).then(drawBrushScene).catch(() => drawBrushScene(null));
  }
  function onBrushStart(e) {
    if (procMode !== 'brush') return;
    if (e.touches && e.touches.length === 2) { brush.drawing = false; return; }
    const cv = $('#erase-canvas');
    brush.drawing = true;
    brush.strokes.push({ r: brush.r, pts: [sceneToNorm(e, cv)] });
    redrawBrush();
    $('#brush-cnt').textContent = brush.strokes.length + ' 笔';
    e.preventDefault();
  }
  function onBrushMove(e) {
    if (procMode !== 'brush') return;
    if (e.touches && e.touches.length === 2) { brush.drawing = false; return; }
    if (!brush.drawing) return;
    const cv = $('#erase-canvas');
    brush.strokes[brush.strokes.length - 1].pts.push(sceneToNorm(e, cv));
    redrawBrush();
    e.preventDefault();
  }
  function onBrushEnd() { brush.drawing = false; }
  function setBrush(v) {
    brush.r = v === 's' ? 0.015 : (v === 'l' ? 0.06 : 0.03);
    ['s', 'm', 'l'].forEach(x => $('#bs-' + x).classList.toggle('on', x === v));
  }
  function changeZoom(delta) {
    brush.zoom = clamp(Math.round((brush.zoom + delta) * 100) / 100, 0.5, 4);
    $('#zoom-val').textContent = Math.round(brush.zoom * 100) + '%';
    redrawBrush();
  }
  function resetZoom() {
    brush.zoom = 1; brush.panX = 0; brush.panY = 0;
    $('#zoom-val').textContent = '100%';
    redrawBrush();
  }
  function undoBrush() {
    brush.strokes.pop();
    $('#brush-cnt').textContent = brush.strokes.length + ' 笔';
    redrawBrush();
  }
  function clearBrush() {
    brush.strokes = [];
    $('#brush-cnt').textContent = '0 笔';
    redrawBrush();
  }
  function exitBrush() {
    brush.strokes = []; brush.zoom = 1; brush.panX = 0; brush.panY = 0;
    $('#zoom-val').textContent = '100%';
    setProcMode('view');
  }
  function applyBrush() {
    if (!brush.strokes.length) { toast('请先在照片上涂抹要擦除的位置'); return; }
    const im = currentImage();
    const base = im.erasedPath || im.path;
    busy(true, '正在擦除…');
    Img.eraseByStrokes(base, brush.strokes, { grid: brush.grid }).then(p => {
      im.erasedPath = p;
      busy(false);
      brush.strokes = []; brush.zoom = 1; brush.panX = 0; brush.panY = 0;
      session.settings.mark = 'erase';
      syncMarkUI();
      setProcMode('view');
      renderProcess();
      toast('已擦除，切到「擦除」可见');
    }).catch(err => { busy(false); toast('擦除失败：' + (err.message || '未知')); });
  }
  function autoErase() {
    const im = currentImage();
    if (!im) return;
    const base = im.erasedPath || im.path;
    busy(true, '正在识别彩色笔迹…');
    Img.eraseRedMarks(base).then(res => {
      busy(false);
      if (res.changed) {
        im.erasedPath = res.dataUrl;
        session.settings.mark = 'erase';
        syncMarkUI();
        renderProcess();
        toast('已擦除彩色笔迹');
      } else {
        toast('没识别到彩色笔，请用「涂抹擦除」');
      }
    }).catch(err => { busy(false); toast('擦除失败：' + (err.message || '未知')); });
  }

  // ---- 科目识别与标注 ----
  function autoGuessSubjects() {
    const imgs = session.images.slice();
    let chain = Promise.resolve();
    imgs.forEach(im => {
      chain = chain.then(() => {
        const tasks = keptBlocks(im).filter(b => b.guessed !== false && !b.subject).map(b => {
          return Classify.guess(im.path).then(r => { if (r && r.name) b.subject = r.name; });
        });
        return Promise.all(tasks);
      });
    });
    chain.then(() => { syncSubjectUI(); renderBlockZones(); });
  }
  let subjPos = 0;
  function openSubject(i) {
    const im = currentImage();
    if (!im) return;
    const kept = keptBlocks(im);
    if (typeof i === 'number') {
      subjPos = Math.max(0, kept.findIndex(b => b === im.blocks[i]));
    } else {
      subjPos = 0;
    }
    renderSubjectSheet();
    $('#subject-mask').classList.add('show');
  }
  function renderSubjectSheet() {
    const im = currentImage();
    const kept = im ? keptBlocks(im) : [];
    const curB = kept[subjPos];
    $('#subject-pos').textContent = kept.length > 1 ? '第 ' + (subjPos + 1) + ' / ' + kept.length + ' 题' : '';
    $('#subject-tip').textContent = (curB && curB.guessed === false)
      ? '你已手动确认这一题的科目。多种科目会显示为「混合」'
      : '系统根据图片特征推测，可能不准——点下面的科目即可改正。多种科目会显示为「混合」';
    const chosen = curB ? (curB.subject || '') : '';
    const chips = Classify.SUBJECTS.map(n =>
      '<div class="sub-chip ' + (chosen === n ? 'on' : '') + '" data-sub="' + n + '">' + n + '</div>'
    ).join('') + '<div class="sub-chip ' + (chosen === '' ? 'on' : '') + '" data-sub="">未标注</div>';
    $('#subject-chips').innerHTML = chips;
    $('#subject-next').style.display = kept.length > 1 ? 'block' : 'none';
  }
  function chooseSubject(name) {
    const im = currentImage();
    if (!im) return;
    const kept = keptBlocks(im);
    const b = kept[subjPos];
    if (!b) return;
    b.subject = name;
    b.guessed = false;
    renderSubjectSheet();
    renderBlockZones();
    syncSubjectUI();
  }
  function subjectNav() {
    const im = currentImage();
    if (!im) return;
    const kept = keptBlocks(im);
    subjPos = (subjPos + 1) % Math.max(1, kept.length);
    renderSubjectSheet();
  }
  function applySubjectAll() {
    const im = currentImage();
    if (!im) return;
    const kept = keptBlocks(im);
    const b = kept[subjPos];
    if (!b) return;
    const name = b.subject || '';
    kept.forEach(x => { x.subject = name; x.guessed = false; });
    renderSubjectSheet(); renderBlockZones(); syncSubjectUI();
    toast('已套用到全部题目');
  }
  function clearSubjectAll() {
    const im = currentImage();
    if (!im) return;
    keptBlocks(im).forEach(x => { x.subject = ''; x.guessed = true; });
    renderSubjectSheet(); renderBlockZones(); syncSubjectUI();
    toast('已清除全部科目');
  }
  function reGuessSubject() {
    const im = currentImage();
    if (!im) return;
    keptBlocks(im).forEach(b => { b.subject = ''; b.guessed = true; });
    busy(true, '正在重新识别…');
    const tasks = keptBlocks(im).map(b => Classify.guess(im.path).then(r => { if (r && r.name) b.subject = r.name; }));
    Promise.all(tasks).then(() => {
      busy(false); renderBlockZones(); syncSubjectUI();
      toast('已按图片特征重新识别');
    }).catch(() => { busy(false); toast('识别失败'); });
  }

  // ---- 下一步：生成题目 ----
  function confirmSplit() {
    const imgs = session.images.filter(im => keptBlocks(im).length);
    if (!imgs.length) { toast('没有可整理的题目，请检查分块'); return; }
    // 补擦模式：把擦除结果写回来源题目，直接回排版页
    if (recleanIdx >= 0 && session.items[recleanIdx]) {
      const im = imgs[0];
      const src = im.erasedPath || im.path;
      busy(true, '正在写回…');
      const clean = src === im.path ? Promise.resolve(src) : Img.flattenPaper(src, { maxSide: 1500 }).catch(() => src);
      clean.then(p => {
        const it = session.items[recleanIdx];
        it.imagePath = p; it.erasedPath = p; it.flatPath = ''; it.adj = null;
        busy(false); recleanIdx = -1;
        selectedItem = -1; $('#blk-bar').classList.remove('show');
        show('screen-layout'); renderLayout();
        toast('已补擦并更新该题');
      }).catch(err => { busy(false); toast('写回失败：' + (err.message || '未知')); });
      return;
    }
    busy(true, '正在生成题目…');
    const tasks = [];
    imgs.forEach(im => {
      keptBlocks(im).forEach(b => {
        tasks.push(
          Img.cropVertical(im.path, b.a, b.b).then(p => {
            const item = newItem(p, b.subject || '');
            if (im.erasedPath) return Img.cropVertical(im.erasedPath, b.a, b.b).then(ep => { item.erasedPath = ep; return item; }).catch(() => item);
            return item;
          })
        );
      });
    });
    Promise.all(tasks).then(items => {
      session.items = items;
      busy(false);
      session.createdAt = formatTime(Date.now());
      show('screen-layout');
      pageIndex = 0;
      renderLayout();
    }).catch(err => { busy(false); toast('生成失败：' + (err.message || '未知')); });
  }

  // ---------- 排版页 ----------
  let pagesGeo = [], pageIndex = 0;
  function renderLayout() {
    syncSettingUI();
    $('#layout-info').textContent = '共 ' + Math.max(1, pagesGeo.length || 1) + ' 页 · ' + session.items.length + ' 道题';
    busy(true, '正在排版…');
    Doc.layout(session.items, session.settings.size, session.settings.space, {
      mark: session.settings.mark, flat: session.settings.flat,
      answerH: session.ansHeight, gap: session.settings.gap
    }).then(pages => {
      pagesGeo = pages;
      pageIndex = clamp(pageIndex, 0, Math.max(0, pages.length - 1));
      busy(false);
      $('#paper-empty').style.display = 'none';
      $('#paper-stage').style.display = 'block';
      drawLayoutPreview();
    }).catch(err => { busy(false); toast('排版失败：' + (err.message || '未知')); });
  }
  function syncSettingUI() {
    const s = session.settings;
    [['size', s.size], ['mark', s.mark], ['space', s.space], ['gap', s.gap]].forEach(([k, v]) => {
      $$('.mbtn[data-key="' + k + '"]').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    });
    $$('.mbtn[data-key="flat"]').forEach(b => b.classList.toggle('on', (b.dataset.v === 'on') === !!s.flat));
  }
  function drawLayoutPreview() {
    const size = session.settings.size;
    const ratio = size === 'b5' ? 1.2 : 1.414;
    const area = $('#paper-area');
    const availW = Math.max(120, area.clientWidth - 12);
    const availH = Math.max(140, area.clientHeight - 6);
    let w = availW, h = w * ratio;
    if (h > availH) { h = availH; w = h / ratio; }
    const stage = $('#paper-stage');
    stage.style.width = w + 'px';
    stage.style.height = h + 'px';
    const pg = pagesGeo[pageIndex];
    $('#layout-label').textContent = '文档预览 · 第 ' + (pageIndex + 1) + '/' + Math.max(1, pagesGeo.length) + ' 页';
    $('#page-dots').innerHTML = pagesGeo.map((_, i) => '<span class="dot2 ' + (i === pageIndex ? 'on' : '') + '">●</span>').join('');
    $('#prev-page').classList.toggle('disabled', pageIndex <= 0);
    $('#next-page').classList.toggle('disabled', pageIndex >= pagesGeo.length - 1);
    if (!pg) { $('#paper').innerHTML = ''; return; }
    const srcFor = idx => Doc.pickImage(session.items[idx], session.settings.mark, session.settings.flat);
    $('#paper').innerHTML = pg.blocks.map(b => {
      const src = srcFor(b.i) || (session.items[b.i] && session.items[b.i].imagePath) || '';
      return '<div class="blk' + (selectedItem === b.i ? ' on' : '') + '" data-i="' + b.i + '" ' +
        'style="left:' + (b.x * 100) + '%;top:' + (b.y * 100) + '%;' +
        'width:' + (b.w * 100) + '%;height:' + (b.h * 100) + '%">' +
        '<img class="blk-img" src="' + src + '" alt="题目">' +
        (selectedItem === b.i ? '<div class="blk-frame"><div class="fh tl"></div><div class="fh tr"></div><div class="fh bl"></div><div class="fh br"></div></div>' : '') +
        '</div>';
    }).join('');
  }
  function changeSetting(key, val) {
    if (key === 'flat') {
      session.settings.flat = (val === 'on');
    } else {
      session.settings[key] = val;
    }
    syncSettingUI();
    if (session.settings.flat) {
      ensureFlat().then(() => renderLayout());
    } else {
      renderLayout();
    }
  }
  function ensureFlat() {
    const tasks = session.items.map(it => {
      const base = session.settings.mark === 'erase' ? (it.erasedPath || it.imagePath) : it.imagePath;
      if (!base) return Promise.resolve();
      if (it.flatPath && it.flatBase === base) return Promise.resolve();
      return Img.flattenPaper(base).then(p => { it.flatPath = p; it.flatBase = base; }).catch(() => {});
    });
    busy(true, '正在生成白底…');
    return Promise.all(tasks).then(() => busy(false));
  }

  // 单题选中 / 拖动 / 缩放
  let selectedItem = -1;
  let itemDrag = null;
  function selectItem(idx) {
    selectedItem = idx;
    $('#blk-bar').classList.add('show');
    $('#bb-title').textContent = '第 ' + (idx + 1) + ' 题 · 拖动移动 / 双指缩放';
    drawLayoutPreview();
  }
  function unselectItem() {
    selectedItem = -1;
    $('#blk-bar').classList.remove('show');
    drawLayoutPreview();
  }
  function onItemStart(e) {
    if (e.touches && e.touches.length === 2) { itemDrag = null; return; }
    const blk = e.target.closest('[data-i]');
    if (!blk) { if (selectedItem >= 0) unselectItem(); return; }
    const idx = +blk.dataset.i;
    if (selectedItem !== idx) { selectItem(idx); }
    const paper = $('#paper').getBoundingClientRect();
    const r = blk.getBoundingClientRect();
    itemDrag = { idx, start: touchPos(e), rect: { left: r.left, top: r.top }, paper };
    e.preventDefault();
  }
  function onItemMove(e) {
    if (!itemDrag) return;
    if (e.touches && e.touches.length === 2) return;
    const p = touchPos(e);
    const it = session.items[itemDrag.idx];
    if (!it) return;
    const adj = it.adj || (it.adj = { x: 0.04, y: 0.04, s: 1 });
    // 用当前几何块作为基准
    const pg = pagesGeo[pageIndex];
    const b = pg && pg.blocks.find(x => x.i === itemDrag.idx);
    if (!b) return;
    const baseX = typeof b._adjX === 'number' ? b._adjX : b.x;
    const baseY = typeof b._adjY === 'number' ? b._adjY : b.y;
    const paperRect = $('#paper').getBoundingClientRect();
    const nx = clamp(baseX + (p.x - itemDrag.start.x) / paperRect.width, 0, 1 - b.w);
    const ny = clamp(baseY + (p.y - itemDrag.start.y) / paperRect.height, 0, 1 - b.h);
    adj.x = nx; adj.y = ny;
    b._adjX = nx; b._adjY = ny;
    const node = $$('.blk').find(n => +n.dataset.i === itemDrag.idx);
    if (node) { node.style.left = (nx * 100) + '%'; node.style.top = (ny * 100) + '%'; }
    e.preventDefault();
  }
  function onItemEnd() { itemDrag = null; }
  function scaleSelected(delta) {
    const it = session.items[selectedItem];
    if (!it) return;
    const adj = it.adj || (it.adj = { x: 0.04, y: 0.04, s: 1 });
    adj.s = clamp((adj.s || 1) + delta, 0.3, 3);
    renderLayout();
  }
  function resetSelected() {
    const it = session.items[selectedItem];
    if (!it) return;
    it.adj = null;
    renderLayout();
  }
  function deleteSelected() {
    if (selectedItem < 0) return;
    session.items.splice(selectedItem, 1);
    selectedItem = -1;
    $('#blk-bar').classList.remove('show');
    renderLayout();
  }
  function deleteItemAt(idx) {
    session.items.splice(idx, 1);
    renderPanel();
    renderLayout();
  }
  function startReclean() {
    if (selectedItem < 0) return;
    const it = session.items[selectedItem];
    if (!it || !it.imagePath) return;
    recleanIdx = selectedItem;
    const im = newImage(it.imagePath);
    im.erasedPath = ''; // 从干净图起，让用户针对残留笔迹涂抹
    session.images = [im];
    cur = 0; brush.strokes = [];
    $('#split-t1').textContent = '补擦 · 1 张';
    $('#split-t2').textContent = '涂抹要擦掉的位置，完成后「确认拆分，去排版」写回';
    setProcMode('view');
    renderProcess();
    show('screen-process');
    toast('涂抹残留笔迹，完成后写回这道题');
  }

  // 题目管理面板
  function renderPanel() {
    $('#panel-title').textContent = '题目管理 · ' + session.items.length + ' 道';
    $('#panel-list').innerHTML = session.items.map((it, i) =>
      '<div class="p-item"><span class="p-idx">' + (i + 1) + '</span>' +
        '<img class="p-thumb" src="' + (it.imagePath || '') + '" alt="题目">' +
        '<span class="p-del" data-act="delitem" data-i="' + i + '">删除</span></div>'
    ).join('');
  }

  // ---------- 导出页 ----------
  let exportPages = [], exportIndex = 0;
  function goExport() {
    show('screen-export');
    exportIndex = 0;
    exportNameSync();
    $('#export-meta').textContent = (session.createdAt || formatTime(Date.now())) + ' · ' + buildSummary();
    busy(true, '正在生成文档…');
    Doc.buildPages(session.items, session.settings.size, session.settings.space, {
      mark: session.settings.mark, flat: session.settings.flat,
      answerH: session.ansHeight, gap: session.settings.gap
    }).then(pages => {
      exportPages = pages;
      busy(false);
      $('#export-loading').style.display = 'none';
      $('#export-img').style.display = 'block';
      drawExportPreview();
    }).catch(err => { busy(false); toast('生成失败：' + (err.message || '未知')); });
  }
  function buildSummary() {
    const s = session.settings;
    return session.items.length + ' 道题 · ' + (s.size === 'b5' ? 'B5' : 'A4') +
      ' · ' + (s.mark === 'erase' ? '已擦除痕迹' : '保留痕迹') +
      ' · ' + (s.space === 'yes' ? '预留答区' : '不预留答区') +
      ' · ' + (s.flat ? '白底' : '原底色');
  }
  function drawExportPreview() {
    const pg = exportPages[exportIndex];
    if (!pg) return;
    $('#export-img').src = pg.path;
    $('#export-label').textContent = '文档预览 · 第 ' + (exportIndex + 1) + '/' + exportPages.length + ' 页';
    $('#exp-prev').classList.toggle('disabled', exportIndex <= 0);
    $('#exp-next').classList.toggle('disabled', exportIndex >= exportPages.length - 1);
  }
  function exportNameSync() {
    let v = ($('#export-name').value || '').trim();
    session.docName = v || '未命名';
    return session.docName;
  }
  function recordHistory() {
    return addHistory({
      name: exportNameSync(),
      time: session.createdAt || formatTime(Date.now()),
      count: session.items.length,
      size: session.settings.size === 'b5' ? 'B5' : 'A4'
    });
  }
  function doExport(kind) {
    if (!exportPages.length) { toast('文档还没生成好，请稍候'); return; }
    const name = Exporter.safeName(exportNameSync());
    busy(true, '正在导出…');
    let p;
    if (kind === 'pdf') p = Exporter.buildPDF(exportPages, session.settings.size).then(b => Exporter.download(b, name + '.pdf'));
    else if (kind === 'docx') p = Exporter.buildDOCX(exportPages, session.settings.size).then(b => Exporter.download(b, name + '.docx'));
    else {
      p = Promise.resolve();
      exportPages.forEach((pg, i) => Exporter.downloadDataUrl(pg.path, name + '_第' + (i + 1) + '页.jpg'));
    }
    p.then(() => { recordHistory(); busy(false); toast('已开始下载：' + name); })
      .catch(err => { busy(false); toast('导出失败：' + (err.message || '未知')); });
  }
  function shareTo(kind) {
    const url = location.href.split('?')[0];
    if (kind === 'print') { window.print(); return; }
    if (navigator.share) {
      navigator.share({ title: '错题本', text: '我整理的错题文档，点开看看', url }).catch(() => {});
    } else {
      copyText(url);
      toast('链接已复制，发给' + (kind === 'wechat' ? '微信好友' : '钉钉') + '即可');
    }
  }
  function copyText(text) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  // ---------- 大图 ----------
  function openBig(src) {
    if (!src) return;
    $('#bigview-img').src = src;
    $('#bigview').classList.add('show');
  }

  // ---------- 命名弹层（历史记录） ----------
  let renameTarget = null;
  function openRename(id) {
    const rec = getHistory().find(r => String(r.id) === String(id));
    renameTarget = id;
    $('#rename-input').value = '';
    $('#rename-current').textContent = rec ? '当前：' + rec.name : '';
    $('#rename-modal').classList.add('show');
    setTimeout(() => $('#rename-input').focus(), 50);
  }
  function closeRename() { $('#rename-modal').classList.remove('show'); renameTarget = null; }
  function confirmRename() {
    if (renameTarget == null) return;
    renameHistory(renameTarget, $('#rename-input').value);
    closeRename(); renderHome(); toast('已命名');
  }

  // ---------- 事件绑定 ----------
  function bind() {
    // 首页
    $('#btn-camera').addEventListener('click', () => { pendingKind = 'process'; pickFiles('camera', $('#file-camera')); });
    $('#btn-album').addEventListener('click', () => { pendingKind = 'process'; pickFiles('album', $('#file-album')); });
    $('#btn-smart').addEventListener('click', () => openSmartSheet('album'));
    $('#btn-smart-cam').addEventListener('click', () => openSmartSheet('camera'));
    $('#smart-cancel').addEventListener('click', () => $('#smart-sheet').classList.remove('show'));
    $('#smart-go').addEventListener('click', () => {
      const src = $('#smart-sheet').dataset.src || 'album';
      $('#smart-sheet').classList.remove('show');
      pendingKind = 'smart';
      pickFiles(src, src === 'camera' ? $('#file-camera') : $('#file-album'));
    });
    $$('.level-seg .lv').forEach(el => el.addEventListener('click', () => {
      smartLevel = el.dataset.level;
      $$('.level-seg .lv').forEach(x => x.classList.toggle('on', x === el));
    }));
    $('#smart-sheet').addEventListener('click', e => { if (e.target.id === 'smart-sheet') $('#smart-sheet').classList.remove('show'); });
    $('#file-camera').addEventListener('change', onPicked);
    $('#file-album').addEventListener('change', onPicked);
    $('#file-add').addEventListener('change', onPicked);
    $('#btn-clear-history').addEventListener('click', () => {
      if (confirm('确定清空全部整理记录吗？（只删除本机记录，不影响已下载的文件）')) {
        setHistory([]); renderHome(); toast('已清空');
      }
    });
    $('#history-list').addEventListener('click', e => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act, id = el.dataset.id;
      if (act === 'del') { if (confirm('删除这条整理记录？')) { removeHistory(id); renderHome(); toast('已删除'); } }
      else if (act === 'rename') openRename(id);
    });

    // 处理页 - 空入口
    $('#es-camera').addEventListener('click', () => { pendingKind = 'process'; pickFiles('camera', $('#file-camera')); });
    $('#es-album').addEventListener('click', () => { pendingKind = 'process'; pickFiles('album', $('#file-album')); });

    // 处理页 - 拆分状态条
    $('#btn-autosplit').addEventListener('click', autoSplit);
    $('#btn-addsplit').addEventListener('click', addSplit);

    // 处理页 - 工具条
    $('#tool-crop').addEventListener('click', enterCrop);
    $('#tool-rotate').addEventListener('click', rotateCurrent);
    $('#tool-delete').addEventListener('click', deleteCurrent);
    $('#tool-add').addEventListener('click', () => { pendingKind = 'process'; pickFiles('add', $('#file-add')); });
    $('#tool-big').addEventListener('click', () => { const im = currentImage(); if (im) openBig(session.settings.mark === 'erase' && im.erasedPath ? im.erasedPath : im.path); });

    // 预览图上的块标记交互
    $('#blk-layer').addEventListener('click', e => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act, i = +el.dataset.i;
      if (act === 'delblock') delBlock(i);
      else if (act === 'restore') restoreBlock(i);
      else if (act === 'subject') openSubject(i);
    });
    $('#split-lines').addEventListener('click', e => {
      const el = e.target.closest('[data-act="rmline"]');
      if (el) { e.stopPropagation(); rmLine(+el.dataset.i); }
    });

    // 分割线拖动 / FAB 拖动 / 裁剪 —— 统一挂在预览区
    const wrap = $('#preview-wrap');
    wrap.addEventListener('touchstart', onLineStart, { passive: false });
    wrap.addEventListener('touchmove', onLineMove, { passive: false });
    wrap.addEventListener('touchend', onLineEnd);
    wrap.addEventListener('mousedown', onLineStart);
    window.addEventListener('mousemove', onLineMove);
    window.addEventListener('mouseup', onLineEnd);
    // FAB
    $('#edit-fab').addEventListener('touchstart', onFabStart, { passive: false });
    $('#edit-fab').addEventListener('touchmove', onFabMove, { passive: false });
    $('#edit-fab').addEventListener('touchend', onFabEnd);
    // 裁剪：用事件委托，触摸/鼠标
    wrap.addEventListener('touchstart', onCropStart, { passive: false });
    wrap.addEventListener('touchmove', onCropMove, { passive: false });
    wrap.addEventListener('touchend', onCropEnd);
    // 涂抹擦除
    const cv = $('#erase-canvas');
    cv.addEventListener('touchstart', onBrushStart, { passive: false });
    cv.addEventListener('touchmove', onBrushMove, { passive: false });
    cv.addEventListener('touchend', onBrushEnd);
    cv.addEventListener('mousedown', onBrushStart);
    window.addEventListener('mousemove', e => { if (procMode === 'brush' && brush.drawing) onBrushMove(e); });
    window.addEventListener('mouseup', onBrushEnd);

    // 裁剪动作
    $('#crop-reset').addEventListener('click', resetCrop);
    $('#crop-cancel').addEventListener('click', () => setProcMode('view'));
    $('#crop-apply').addEventListener('click', applyCrop);

    // 涂抹动作
    ['s', 'm', 'l'].forEach(x => $('#bs-' + x).addEventListener('click', () => setBrush(x)));
    $('#zoom-out').addEventListener('click', () => changeZoom(-0.25));
    $('#zoom-in').addEventListener('click', () => changeZoom(0.25));
    $('#zoom-reset').addEventListener('click', resetZoom);
    $('#brush-undo').addEventListener('click', undoBrush);
    $('#brush-clear').addEventListener('click', clearBrush);
    $('#brush-cancel').addEventListener('click', exitBrush);
    $('#brush-done').addEventListener('click', applyBrush);
    $('#ea-brush').addEventListener('click', () => { setProcMode('brush'); if (currentImage()) Img.paperGrid(currentImage().erasedPath || currentImage().path).then(g => { brush.grid = g; }).catch(() => { brush.grid = null; }); });
    $('#ea-auto').addEventListener('click', autoErase);

    // 多图切换
    $('#img-prev').addEventListener('click', () => { if (cur > 0) { cur--; brush.strokes = []; renderProcess(); } });
    $('#img-next').addEventListener('click', () => { if (cur < session.images.length - 1) { cur++; brush.strokes = []; renderProcess(); } });

    // 设置行
    $$('.seg-btn[data-mark]').forEach(b => b.addEventListener('click', () => switchMark(b.dataset.mark)));
    $$('.seg-btn[data-space]').forEach(b => b.addEventListener('click', () => switchSpace(b.dataset.space)));
    $('#opt-subject').addEventListener('click', () => openSubject());
    $('#opt-reguess').addEventListener('click', reGuessSubject);
    $('#btn-next').addEventListener('click', confirmSplit);

    // 科目面板
    $('#subject-close').addEventListener('click', () => $('#subject-mask').classList.remove('show'));
    $('#subject-chips').addEventListener('click', e => { const el = e.target.closest('[data-sub]'); if (el) chooseSubject(el.dataset.sub); });
    $('#subject-next').addEventListener('click', subjectNav);
    $('#subject-all').addEventListener('click', applySubjectAll);
    $('#subject-clear').addEventListener('click', clearSubjectAll);
    $('#subject-mask').addEventListener('click', e => { if (e.target.id === 'subject-mask') $('#subject-mask').classList.remove('show'); });

    // 排版页
    $$('.mbtn[data-key]').forEach(b => b.addEventListener('click', () => changeSetting(b.dataset.key, b.dataset.v)));
    $('#prev-page').addEventListener('click', () => { if (pageIndex > 0) { pageIndex--; selectedItem = -1; $('#blk-bar').classList.remove('show'); drawLayoutPreview(); } });
    $('#next-page').addEventListener('click', () => { if (pageIndex < pagesGeo.length - 1) { pageIndex++; selectedItem = -1; $('#blk-bar').classList.remove('show'); drawLayoutPreview(); } });
    const paper = $('#paper');
    paper.addEventListener('touchstart', onItemStart, { passive: false });
    paper.addEventListener('touchmove', onItemMove, { passive: false });
    paper.addEventListener('touchend', onItemEnd);
    paper.addEventListener('mousedown', onItemStart);
    window.addEventListener('mousemove', e => { if (itemDrag) onItemMove(e); });
    window.addEventListener('mouseup', onItemEnd);
    $('#blk-delete').addEventListener('click', deleteSelected);
    $('#blk-reclean').addEventListener('click', startReclean);
    $('#blk-smaller').addEventListener('click', () => scaleSelected(-0.15));
    $('#blk-bigger').addEventListener('click', () => scaleSelected(0.15));
    $('#blk-reset').addEventListener('click', resetSelected);
    $('#blk-done').addEventListener('click', unselectItem);
    $('#layout-big').addEventListener('click', () => { const pg = pagesGeo[pageIndex]; if (pg && pg.blocks.length) { const it = session.items[pg.blocks[0].i]; Doc.buildPages(session.items, session.settings.size, session.settings.space, { mark: session.settings.mark, flat: session.settings.flat, answerH: session.ansHeight, gap: session.settings.gap }).then(ps => openBig(ps[pageIndex] && ps[pageIndex].path)); } });
    $('#manage-count').addEventListener('click', () => { renderPanel(); $('#panel-mask').classList.add('show'); });
    $('#panel-done').addEventListener('click', () => $('#panel-mask').classList.remove('show'));
    $('#panel-mask').addEventListener('click', e => { if (e.target.id === 'panel-mask') $('#panel-mask').classList.remove('show'); });
    $('#panel-list').addEventListener('click', e => { const el = e.target.closest('[data-act="delitem"]'); if (el) deleteItemAt(+el.dataset.i); });
    $$('.p-add-btn').forEach(b => b.addEventListener('click', () => { pendingKind = 'panel'; pickFiles(b.dataset.src, b.dataset.src === 'camera' ? $('#file-camera') : $('#file-album')); }));
    $('#btn-to-export').addEventListener('click', goExport);

    // 导出页
    $('#export-name').addEventListener('input', exportNameSync);
    $('#exp-preview').addEventListener('click', () => { const pg = exportPages[exportIndex]; if (pg) openBig(pg.path); });
    $('#exp-home').addEventListener('click', () => { renderHome(); show('screen-home'); });
    $('#exp-prev').addEventListener('click', () => { if (exportIndex > 0) { exportIndex--; drawExportPreview(); } });
    $('#exp-next').addEventListener('click', () => { if (exportIndex < exportPages.length - 1) { exportIndex++; drawExportPreview(); } });
    $('#share-wechat').addEventListener('click', () => shareTo('wechat'));
    $('#share-ding').addEventListener('click', () => shareTo('ding'));
    $('#share-print').addEventListener('click', () => shareTo('print'));
    $$('.dl-item').forEach(b => b.addEventListener('click', () => doExport(b.dataset.t)));

    // 命名弹层
    $('#rename-cancel').addEventListener('click', closeRename);
    $('#rename-ok').addEventListener('click', confirmRename);
    $('#rename-modal').addEventListener('click', e => { if (e.target.id === 'rename-modal') closeRename(); });

    // 大图
    $('#bigview').addEventListener('click', () => $('#bigview').classList.remove('show'));

    // 窗口尺寸变化：重排预览
    let rz;
    window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => {
      const im = currentImage();
      if (im && im.path && $('#screen-process').classList.contains('active')) {
        Img.getImgInfo(im.path).then(info => fitPreview(info.width, info.height)).catch(() => {});
      }
      if ($('#screen-layout').classList.contains('active')) drawLayoutPreview();
    }, 150); });
  }

  // ---------- 启动 ----------
  bind();
  renderHome();
  setProcMode('view');
})();
