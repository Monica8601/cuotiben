/* 错题本网页版 —— 主逻辑
 * 全部浏览器本地处理，不联网、不上传。
 */
(function () {
  'use strict';

  const HISTORY_KEY = 'cuotiben_web_history';
  const Img = window.Img, Doc = window.Doc, Exporter = window.Exporter;

  // ---------- 会话状态 ----------
  const session = {
    images: [],   // 处理页：{ id, path, erasedPath, crop:{x,y,w,h}, blocks:[{a,b,del}] }
    items: [],    // 排版/导出页：{ id, imagePath, erasedPath, flatPath, flatBase, adj }
    settings: { size: 'a4', mark: 'keep', space: 'yes', gap: 'normal', flat: true },
    ansHeight: 110,
    docName: ''
  };
  let uid = 1;
  const nextId = () => Date.now() + '_' + (uid++);

  // ---------- 工具 ----------
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.prototype.slice.call(document.querySelectorAll(sel));
  function show(id) {
    $$('.screen').forEach(s => s.classList.remove('active'));
    $('#' + id).classList.add('active');
    window.scrollTo(0, 0);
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
  function readFiles(fileList) {
    const files = Array.prototype.slice.call(fileList).filter(f => /^image\//.test(f.type));
    return Promise.all(files.map(f => new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(f);
    })));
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
      box.innerHTML = '<div class="empty"><div class="empty-icon">◌</div><div class="empty-text">还没有整理记录，拍一张试试吧</div></div>';
      return;
    }
    box.innerHTML = list.map(r =>
      '<div class="h-item" data-id="' + r.id + '">' +
        '<div class="h-thumb">文</div>' +
        '<div class="h-info" data-id="' + r.id + '">' +
          '<div class="h-title">' + escapeHtml(r.name) + '</div>' +
          '<div class="h-meta">' + escapeHtml(r.time || '') + ' · ' + (r.count || 0) + ' 道题 · ' + (r.size || 'A4') + '</div>' +
        '</div>' +
        '<div class="h-rename" data-act="rename" data-id="' + r.id + '">命名</div>' +
        '<div class="h-del" data-act="del" data-id="' + r.id + '">删除</div>' +
      '</div>'
    ).join('');
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- 导入 ----------
  let pendingSource = null; // 'camera' | 'album' | 'add'
  function pickFiles(source, input) {
    pendingSource = source;
    input.value = '';
    input.click();
  }
  function onPicked(e) {
    const files = e.target.files;
    if (!files || !files.length) return;
    busy(true, '正在读取照片…');
    readFiles(files).then(paths => {
      busy(false);
      if (pendingSource === 'add') {
        paths.forEach(p => session.images.push(newImage(p)));
      } else {
        session.images = paths.map(newImage);
      }
      renderProcess();
      show('screen-process');
    }).catch(err => {
      busy(false);
      toast('读取照片失败：' + (err.message || '未知错误'));
    });
  }
  function newImage(path) {
    return { id: nextId(), path, erasedPath: '', crop: { x: 0, y: 0, w: 1, h: 1 }, blocks: [{ a: 0, b: 1, del: false }] };
  }

  // ---------- 处理页 ----------
  let cur = 0;
  const brush = { strokes: [], drawing: false, grid: null, r: 0.03 };

  function renderProcess() {
    renderThumbs();
    renderEditor();
  }
  function renderThumbs() {
    const box = $('#proc-thumbs');
    if (!session.images.length) {
      box.innerHTML = '<div class="proc-empty">还没有照片，请从下方添加</div>';
      return;
    }
    box.innerHTML = session.images.map((im, i) =>
      '<div class="thumb ' + (i === cur ? 'on' : '') + '" data-i="' + i + '">' +
        '<img src="' + (im.erasedPath || im.path) + '" alt="">' +
        '<span class="thumb-x" data-act="delimg" data-i="' + i + '">×</span>' +
      '</div>'
    ).join('') +
    '<div class="thumb add" data-act="addimg">+</div>';
  }
  function currentImage() { return session.images[cur]; }

  function renderEditor() {
    const im = currentImage();
    const box = $('#editor');
    if (!im) {
      box.innerHTML = '<div class="editor-empty">请先添加一张照片</div>';
      return;
    }
    const src = session.settings.mark === 'erase' && im.erasedPath ? im.erasedPath : im.path;
    box.innerHTML =
      '<div class="editor-stage" id="editor-stage">' +
        '<img id="editor-img" src="' + src + '" alt="错题照片">' +
        '<div class="crop-box" id="crop-box">' +
          '<div class="crop-h tl" data-h="tl"></div><div class="crop-h tr" data-h="tr"></div>' +
          '<div class="crop-h bl" data-h="bl"></div><div class="crop-h br" data-h="br"></div>' +
          '<div class="crop-h et" data-h="t"></div><div class="crop-h eb" data-h="b"></div>' +
          '<div class="crop-h el" data-h="l"></div><div class="crop-h er" data-h="r"></div>' +
        '</div>' +
        '<canvas id="brush-canvas" class="brush-canvas"></canvas>' +
      '</div>';
    applyCropBox();
    const img = $('#editor-img');
    const setup = () => {
      syncCropBox();
      const cv = $('#brush-canvas');
      if (cv) sizeBrushCanvas(cv, img);
      if (brush.grid) drawStrokeOverlay();
    };
    if (img.complete) setup(); else img.onload = setup;
    renderBlocks();
  }

  function applyCropBox() {
    const box = $('#crop-box');
    if (!box) return;
    const c = currentImage().crop;
    box.style.left = (c.x * 100) + '%';
    box.style.top = (c.y * 100) + '%';
    box.style.width = (c.w * 100) + '%';
    box.style.height = (c.h * 100) + '%';
  }
  function syncCropBox() { applyCropBox(); }

  // 处理页模式：view / crop / brush
  let procMode = 'view';
  function setProcMode(mode) {
    procMode = mode;
    $$('.proc-tab').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    const box = $('#crop-box'), cv = $('#brush-canvas');
    if (box) box.style.display = mode === 'crop' ? 'block' : 'none';
    if (cv) {
      cv.style.display = mode === 'brush' ? 'block' : 'none';
      cv.style.pointerEvents = mode === 'brush' ? 'auto' : 'none';
    }
    $('#crop-actions').style.display = mode === 'crop' ? 'flex' : 'none';
    $('#brush-actions').style.display = mode === 'brush' ? 'flex' : 'none';
    $('#split-actions').style.display = mode === 'view' ? 'flex' : 'none';
    if (mode === 'brush') {
      const im = currentImage();
      const src = (session.settings.mark === 'erase' && im.erasedPath) ? im.erasedPath : im.path;
      busy(true, '正在分析纸色…');
      Img.paperGrid(src).then(g => { brush.grid = g; busy(false); }).catch(() => { brush.grid = null; busy(false); });
    }
  }

  // 裁剪拖动（鼠标 + 触摸统一）
  let cropDrag = null;
  function touchPos(e) {
    if (e.touches && e.touches.length) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    if (e.changedTouches && e.changedTouches.length) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    return { x: e.clientX || 0, y: e.clientY || 0 };
  }
  function onCropStart(e) {
    if (procMode !== 'crop') return;
    const h = e.target.dataset.h || 'move';
    const p = touchPos(e);
    cropDrag = { h, start: p, rect: Object.assign({}, currentImage().crop) };
    const stage = $('#editor-stage').getBoundingClientRect();
    cropDrag.stage = { w: stage.width, h: stage.height };
    e.preventDefault();
  }
  function onCropMove(e) {
    if (!cropDrag) return;
    const p = touchPos(e);
    const dx = (p.x - cropDrag.start.x) / cropDrag.stage.w;
    const dy = (p.y - cropDrag.start.y) / cropDrag.stage.h;
    const s = cropDrag.rect, MIN = 0.12;
    const r = Object.assign({}, s);
    const h = cropDrag.h;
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
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function applyCrop() {
    const im = currentImage(), c = im.crop;
    const base = (session.settings.mark === 'erase' && im.erasedPath) ? im.erasedPath : im.path;
    busy(true, '正在裁剪…');
    Img.cropRegion(base, c).then(p => {
      im.path = p; im.erasedPath = '';
      im.crop = { x: 0, y: 0, w: 1, h: 1 };
      im.blocks = [{ a: 0, b: 1, del: false }];
      busy(false);
      setProcMode('view');
      renderProcess();
      toast('裁剪已应用');
    }).catch(err => { busy(false); toast('裁剪失败：' + (err.message || '未知')); });
  }
  function resetCrop() {
    currentImage().crop = { x: 0, y: 0, w: 1, h: 1 };
    applyCropBox();
  }

  // 涂抹擦除
  function sizeBrushCanvas(cv, img) {
    const stage = $('#editor-stage').getBoundingClientRect();
    cv.width = Math.round(stage.width * devicePixelRatio);
    cv.height = Math.round(stage.height * devicePixelRatio);
    cv.style.width = stage.width + 'px';
    cv.style.height = stage.height + 'px';
    drawStrokeOverlay();
  }
  function posToNorm(e, cv) {
    const r = cv.getBoundingClientRect();
    const p = touchPos(e);
    return { x: clamp((p.x - r.left) / r.width, 0, 1), y: clamp((p.y - r.top) / r.height, 0, 1) };
  }
  function onBrushStart(e) {
    if (procMode !== 'brush') return;
    const cv = $('#brush-canvas');
    brush.drawing = true;
    brush.strokes.push({ r: brush.r, pts: [posToNorm(e, cv)] });
    drawStrokeOverlay();
    e.preventDefault();
  }
  function onBrushMove(e) {
    if (!brush.drawing) return;
    const cv = $('#brush-canvas');
    brush.strokes[brush.strokes.length - 1].pts.push(posToNorm(e, cv));
    drawStrokeOverlay();
    e.preventDefault();
  }
  function onBrushEnd() { brush.drawing = false; }
  function drawStrokeOverlay() {
    const cv = $('#brush-canvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = 'rgba(79,70,229,0.35)';
    ctx.strokeStyle = 'rgba(79,70,229,0.35)';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const minSidePx = Math.min(cv.width, cv.height);
    brush.strokes.forEach(s => {
      const pts = s.pts || [];
      if (!pts.length) return;
      const lw = Math.max(4, (s.r || 0.03) * minSidePx);
      ctx.lineWidth = lw;
      if (pts.length === 1) {
        ctx.beginPath(); ctx.arc(pts[0].x * cv.width, pts[0].y * cv.height, lw / 2, 0, Math.PI * 2); ctx.fill();
        return;
      }
      ctx.beginPath(); ctx.moveTo(pts[0].x * cv.width, pts[0].y * cv.height);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x * cv.width, pts[k].y * cv.height);
      ctx.stroke();
    });
  }
  function undoBrush() { brush.strokes.pop(); drawStrokeOverlay(); }
  function clearBrush() { brush.strokes = []; drawStrokeOverlay(); }
  function applyBrush() {
    if (!brush.strokes.length) { toast('请先在照片上涂抹要擦除的位置'); return; }
    const im = currentImage();
    const base = im.erasedPath || im.path;
    busy(true, '正在擦除…');
    Img.eraseByStrokes(base, brush.strokes, { grid: brush.grid }).then(p => {
      im.erasedPath = p;
      busy(false);
      brush.strokes = [];
      session.settings.mark = 'erase';
      syncMarkUI();
      setProcMode('view');
      renderProcess();
      toast('已擦除，切到「擦除」预览可见');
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
        toast('没识别到彩色笔，请用「手动涂抹」擦除');
      }
    }).catch(err => { busy(false); toast('擦除失败：' + (err.message || '未知')); });
  }

  // 拆题 / 分块
  function renderBlocks() {
    const im = currentImage();
    const box = $('#block-list');
    if (!im) { box.innerHTML = ''; return; }
    const bs = im.blocks.filter(b => !b.del);
    box.innerHTML = bs.map((b, i) =>
      '<div class="block-row" data-i="' + im.blocks.indexOf(b) + '">' +
        '<span class="block-no">' + (i + 1) + '</span>' +
        '<span class="block-range">' + Math.round(b.a * 100) + '% – ' + Math.round(b.b * 100) + '%</span>' +
        '<span class="block-del" data-act="delblock" data-i="' + im.blocks.indexOf(b) + '">删除</span>' +
      '</div>'
    ).join('');
    if (bs.length > 1) {
      box.innerHTML += '<div class="block-hint">可删除中间某块，剩下的会自动合并成一道题</div>';
    }
  }
  function addSplit() {
    const im = currentImage();
    if (!im) return;
    const bs = im.blocks.filter(b => !b.del);
    // 在最大的块中点切一刀
    let target = bs[0], maxLen = 0;
    bs.forEach(b => { if (b.b - b.a > maxLen) { maxLen = b.b - b.a; target = b; } });
    if (!target || maxLen < 0.12) { toast('这一块太小，不能再切'); return; }
    const mid = (target.a + target.b) / 2;
    const idx = im.blocks.indexOf(target);
    im.blocks.splice(idx, 1, { a: target.a, b: mid, del: false }, { a: mid, b: target.b, del: false });
    renderBlocks();
    toast('已加一道分割，可继续切分');
  }
  function autoSplit() {
    const im = currentImage();
    if (!im) return;
    busy(true, '正在识别题目间隔…');
    Img.detectSplits(im.path).then(res => {
      busy(false);
      if (!res.cuts || res.cuts.length === 1) { toast('没识别到明显间隔，请用「手动分割」'); return; }
      const cuts = res.cuts.filter(c => c < 1);
      const bounds = [0].concat(cuts).concat([1]);
      im.blocks = [];
      for (let i = 0; i < bounds.length - 1; i++) im.blocks.push({ a: bounds[i], b: bounds[i + 1], del: false });
      im.blocks.sort((x, y) => x.a - y.a);
      renderBlocks();
      toast('已自动拆成 ' + im.blocks.length + ' 块，请核对');
    }).catch(err => { busy(false); toast('自动拆题失败：' + (err.message || '未知')); });
  }
  function resetSplit() {
    const im = currentImage();
    if (!im) return;
    im.blocks = [{ a: 0, b: 1, del: false }];
    renderBlocks();
  }
  function delBlock(i) {
    const im = currentImage();
    if (!im) return;
    im.blocks[i].del = true;
    renderBlocks();
    toast('已删除该题块');
  }

  // 切换保留/擦除
  function syncMarkUI() {
    $$('.mark-btn').forEach(b => b.classList.toggle('on', b.dataset.mark === session.settings.mark));
  }
  function switchMark(mark) {
    session.settings.mark = mark;
    syncMarkUI();
    renderEditor();
  }

  // 下一步：生成题目
  function confirmSplit() {
    const imgs = session.images.filter(im => im.blocks.some(b => !b.del));
    if (!imgs.length) { toast('没有可整理的题目，请检查分块'); return; }
    busy(true, '正在生成题目…');
    const tasks = [];
    imgs.forEach(im => {
      im.blocks.filter(b => !b.del).forEach(b => {
        tasks.push(
          Img.cropVertical(im.path, b.a, b.b).then(p => {
            const item = { id: nextId(), imagePath: p, erasedPath: '', flatPath: '', flatBase: '', adj: null };
            if (im.erasedPath) return Img.cropVertical(im.erasedPath, b.a, b.b).then(ep => { item.erasedPath = ep; return item; }).catch(() => item);
            return item;
          })
        );
      });
    });
    Promise.all(tasks).then(items => {
      session.items = items;
      busy(false);
      show('screen-layout');
      renderLayout();
    }).catch(err => { busy(false); toast('生成失败：' + (err.message || '未知')); });
  }

  // ---------- 排版页 ----------
  let pagesGeo = [], pageIndex = 0;
  function renderLayout() {
    syncSettingUI();
    busy(true, '正在排版…');
    Doc.layout(session.items, session.settings.size, session.settings.space, {
      mark: session.settings.mark, flat: session.settings.flat,
      answerH: session.ansHeight, gap: session.settings.gap
    }).then(pages => {
      pagesGeo = pages;
      busy(false);
      drawLayoutPreview();
    }).catch(err => { busy(false); toast('排版失败：' + (err.message || '未知')); });
  }
  function syncSettingUI() {
    const s = session.settings;
    [['size', s.size], ['mark', s.mark], ['space', s.space], ['gap', s.gap]].forEach(([k, v]) => {
      $$('.set-btn[data-key="' + k + '"]').forEach(b => b.classList.toggle('on', b.dataset.val === v));
    });
    const flatBtn = $('#flat-toggle');
    if (flatBtn) flatBtn.classList.toggle('on', s.flat);
  }
  function drawLayoutPreview() {
    const paper = $('#paper');
    const size = session.settings.size;
    const ratio = size === 'b5' ? 1.2 : 1.414;
    const wrapW = $('#paper-wrap').clientWidth || 340;
    const maxH = Math.max(320, window.innerHeight * 0.5);
    let w = wrapW - 8, h = w * ratio;
    if (h > maxH) { h = maxH; w = h / ratio; }
    paper.style.width = w + 'px';
    paper.style.height = h + 'px';
    const pg = pagesGeo[pageIndex];
    if (!pg) { paper.innerHTML = ''; return; }
    const srcFor = idx => Doc.pickImage(session.items[idx], session.settings.mark, session.settings.flat);
    paper.innerHTML = pg.blocks.map(b => {
      const src = srcFor(b.i);
      return '<div class="paper-item" data-i="' + b.i + '" ' +
        'style="left:' + (b.x * 100) + '%;top:' + (b.y * 100) + '%;' +
        'width:' + (b.w * 100) + '%;height:' + (b.h * 100) + '%">' +
        '<img src="' + src + '" alt="题目">' +
        '<span class="item-del" data-del="' + b.i + '">×</span>' +
        '</div>';
    }).join('');
    $('#page-info').textContent = (pageIndex + 1) + ' / ' + pagesGeo.length;
    $('#prev-page').disabled = pageIndex <= 0;
    $('#next-page').disabled = pageIndex >= pagesGeo.length - 1;
  }
  function changeSetting(key, val) {
    session.settings[key] = val;
    syncSettingUI();
    if (key === 'flat' && val) { ensureFlat().then(() => renderLayout()); return; }
    renderLayout();
  }
  function toggleFlat() {
    session.settings.flat = !session.settings.flat;
    syncSettingUI();
    if (session.settings.flat) { ensureFlat().then(() => renderLayout()); }
    else renderLayout();
  }
  function ensureFlat() {
    const tasks = session.items.map(it => {
      const base = session.settings.mark === 'erase' ? (it.erasedPath || it.imagePath) : it.imagePath;
      if (it.flatPath && it.flatBase === base) return Promise.resolve();
      return Img.flattenPaper(base).then(p => { it.flatPath = p; it.flatBase = base; }).catch(() => {});
    });
    busy(true, '正在生成白底…');
    return Promise.all(tasks).then(() => busy(false));
  }
  function delItem(idx) {
    session.items.splice(idx, 1);
    if (!session.items.length) { toast('已删完所有题目'); }
    closeItemBar();
    renderLayout();
  }

  // 单题拖动/缩放
  let dragItem = null;
  function onItemDown(e) {
    const img = e.target.closest('.paper-item');
    if (!img) return;
    const idx = +img.dataset.i;
    openItemBar(idx);
    if (e.target.closest('.item-del')) return;
    const paper = $('#paper').getBoundingClientRect();
    const r = img.getBoundingClientRect();
    dragItem = {
      idx, start: touchPos(e), paper,
      rect: { left: r.left, top: r.top, w: r.width, h: r.height }
    };
    e.preventDefault();
  }
  function onItemMove(e) {
    if (!dragItem) return;
    const p = touchPos(e);
    const it = session.items[dragItem.idx];
    if (!it) return;
    const adj = it.adj || (it.adj = { x: 0, y: 0, s: 1 });
    const imgNode = $$('.paper-item').find(n => +n.dataset.i === dragItem.idx);
    if (!imgNode) return;
    const pb = $('#paper').getBoundingClientRect();
    const nx = clamp((dragItem.rect.left + (p.x - dragItem.start.x) - pb.left) / pb.width, 0, 1);
    const ny = clamp((dragItem.rect.top + (p.y - dragItem.start.y) - pb.top) / pb.height, 0, 1);
    adj.x = nx; adj.y = ny;
    imgNode.style.left = (nx * 100) + '%';
    imgNode.style.top = (ny * 100) + '%';
    e.preventDefault();
  }
  function onItemUp() { dragItem = null; }
  let selectedItem = -1;
  function openItemBar(idx) {
    selectedItem = idx;
    $('#item-bar').classList.add('show');
  }
  function closeItemBar() { $('#item-bar').classList.remove('show'); selectedItem = -1; }
  function scaleItem(delta) {
    const it = session.items[selectedItem];
    if (!it) return;
    const adj = it.adj || (it.adj = { x: 0.1, y: 0.1, s: 1 });
    adj.s = clamp((adj.s || 1) + delta, 0.3, 3);
    renderLayout();
  }
  function resetItem() {
    const it = session.items[selectedItem];
    if (!it) return;
    it.adj = null;
    renderLayout();
  }

  // ---------- 导出页 ----------
  let exportPages = [];
  function goExport() {
    show('screen-export');
    busy(true, '正在生成文档…');
    Doc.buildPages(session.items, session.settings.size, session.settings.space, {
      mark: session.settings.mark, flat: session.settings.flat,
      answerH: session.ansHeight, gap: session.settings.gap
    }).then(pages => {
      exportPages = pages;
      busy(false);
      const s = session.settings;
      const sizeText = s.size === 'b5' ? 'B5' : 'A4';
      const markText = s.mark === 'erase' ? '已擦除痕迹' : '保留痕迹';
      const spaceText = s.space === 'yes' ? '预留答区' : '不预留答区';
      $('#export-name').value = session.docName || '';
      $('#export-summary').textContent = session.items.length + ' 道题 · ' + sizeText + ' · ' + markText +
        ' · ' + spaceText + ' · 整理时间 ' + formatTime(Date.now());
      const prev = $('#export-preview');
      prev.innerHTML = pages.slice(0, 3).map(p =>
        '<div class="exp-page"><img src="' + p.path + '" alt="预览"></div>'
      ).join('') + (pages.length > 3 ? '<div class="exp-more">还有 ' + (pages.length - 3) + ' 页…</div>' : '');
    }).catch(err => { busy(false); toast('生成失败：' + (err.message || '未知')); });
  }
  function exportName() {
    session.docName = ($('#export-name').value || '').trim() || '未命名';
    return session.docName;
  }
  function recordHistory() {
    return addHistory({
      name: exportName(),
      time: formatTime(Date.now()),
      count: session.items.length,
      size: session.settings.size === 'b5' ? 'B5' : 'A4'
    });
  }
  function doExport(kind) {
    if (!exportPages.length) { toast('文档还没生成好，请稍候'); return; }
    const name = Exporter.safeName(exportName());
    busy(true, '正在导出…');
    let p;
    if (kind === 'pdf') p = Exporter.buildPDF(exportPages, session.settings.size).then(b => {
      Exporter.download(b, name + '.pdf');
    });
    else if (kind === 'docx') p = Exporter.buildDOCX(exportPages, session.settings.size).then(b => {
      Exporter.download(b, name + '.docx');
    });
    else {
      p = Promise.resolve();
      exportPages.forEach((pg, i) => Exporter.downloadDataUrl(pg.path, name + '_第' + (i + 1) + '页.jpg'));
    }
    p.then(() => {
      recordHistory();
      busy(false);
      toast('已开始下载：' + name);
    }).catch(err => { busy(false); toast('导出失败：' + (err.message || '未知')); });
  }

  // ---------- 命名弹层 ----------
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
    closeRename();
    renderHome();
    toast('已命名');
  }

  // ---------- 事件绑定 ----------
  function bind() {
    // 首页导入
    $('#btn-camera').addEventListener('click', () => pickFiles('camera', $('#file-camera')));
    $('#btn-album').addEventListener('click', () => pickFiles('album', $('#file-album')));
    $('#file-camera').addEventListener('change', onPicked);
    $('#file-album').addEventListener('change', onPicked);
    $('#file-add').addEventListener('change', onPicked);
    $('#btn-clear-history').addEventListener('click', () => {
      if (confirm('确定清空全部整理记录吗？（只删除本机记录，不影响已下载的文件）')) {
        setHistory([]); renderHome(); toast('已清空');
      }
    });
    $('#history-list').addEventListener('click', e => {
      const act = e.target.dataset.act;
      const id = e.target.dataset.id;
      if (act === 'del') {
        if (confirm('删除这条整理记录？')) { removeHistory(id); renderHome(); toast('已删除'); }
      } else if (act === 'rename') {
        openRename(id);
      }
    });

    // 处理页
    $('#proc-thumbs').addEventListener('click', e => {
      const add = e.target.closest('[data-act="addimg"]');
      if (add) { $('#file-add').click(); return; }
      const del = e.target.closest('[data-act="delimg"]');
      if (del) {
        e.stopPropagation();
        session.images.splice(+del.dataset.i, 1);
        cur = Math.min(cur, Math.max(0, session.images.length - 1));
        renderProcess();
        return;
      }
      const th = e.target.closest('.thumb[data-i]');
      if (th) { cur = +th.dataset.i; brush.strokes = []; renderProcess(); setProcMode(procMode); }
    });
    $$('.proc-tab').forEach(b => b.addEventListener('click', () => setProcMode(b.dataset.mode)));
    $$('.mark-btn').forEach(b => b.addEventListener('click', () => switchMark(b.dataset.mark)));
    $('#btn-autosplit').addEventListener('click', autoSplit);
    $('#btn-addsplit').addEventListener('click', addSplit);
    $('#btn-resetsplit').addEventListener('click', resetSplit);
    $('#block-list').addEventListener('click', e => {
      const d = e.target.closest('[data-act="delblock"]');
      if (d) delBlock(+d.dataset.i);
    });
    $('#btn-applycrop').addEventListener('click', applyCrop);
    $('#btn-resetcrop').addEventListener('click', resetCrop);
    $('#btn-autosmudge').addEventListener('click', autoErase);
    $('#btn-undo').addEventListener('click', undoBrush);
    $('#btn-clearbrush').addEventListener('click', clearBrush);
    $('#btn-applybrush').addEventListener('click', applyBrush);
    $('#brush-size').addEventListener('input', e => { brush.r = (+e.target.value) / 100; });
    $('#btn-next').addEventListener('click', confirmSplit);
    $('#btn-back-home').addEventListener('click', () => show('screen-home'));

    // 裁剪事件
    const stage = $('#editor');
    stage.addEventListener('mousedown', onCropStart);
    stage.addEventListener('mousemove', onCropMove);
    window.addEventListener('mouseup', () => { onCropEnd(); onBrushEnd(); });
    stage.addEventListener('touchstart', e => {
      if (procMode === 'brush') onBrushStart(e); else onCropStart(e);
    }, { passive: false });
    stage.addEventListener('touchmove', e => {
      if (procMode === 'brush') onBrushMove(e); else onCropMove(e);
    }, { passive: false });
    stage.addEventListener('touchend', e => {
      if (procMode === 'brush') onBrushEnd(); else onCropEnd();
    });

    // 排版页
    $$('.set-btn').forEach(b => b.addEventListener('click', () => changeSetting(b.dataset.key, b.dataset.val)));
    $('#flat-toggle').addEventListener('click', toggleFlat);
    $('#prev-page').addEventListener('click', () => { if (pageIndex > 0) { pageIndex--; drawLayoutPreview(); } });
    $('#next-page').addEventListener('click', () => { if (pageIndex < pagesGeo.length - 1) { pageIndex++; drawLayoutPreview(); } });
    $('#paper').addEventListener('mousedown', onItemDown);
    $('#paper').addEventListener('touchstart', onItemDown, { passive: false });
    window.addEventListener('mousemove', onItemMove);
    $('#paper').addEventListener('touchmove', onItemMove, { passive: false });
    window.addEventListener('mouseup', onItemUp);
    $('#paper').addEventListener('touchend', onItemUp);
    $('#paper').addEventListener('click', e => {
      const d = e.target.closest('[data-del]');
      if (d) { e.stopPropagation(); delItem(+d.dataset.del); }
    });
    $('#item-scale-down').addEventListener('click', () => scaleItem(-0.15));
    $('#item-scale-up').addEventListener('click', () => scaleItem(0.15));
    $('#item-reset').addEventListener('click', resetItem);
    $('#item-delete').addEventListener('click', () => { if (selectedItem >= 0) delItem(selectedItem); });
    $('#btn-to-export').addEventListener('click', goExport);
    $('#btn-back-process').addEventListener('click', () => show('screen-process'));

    // 导出页
    $('#btn-export-pdf').addEventListener('click', () => doExport('pdf'));
    $('#btn-export-docx').addEventListener('click', () => doExport('docx'));
    $('#btn-export-img').addEventListener('click', () => doExport('img'));
    $('#btn-export-home').addEventListener('click', () => { renderHome(); show('screen-home'); });

    // 命名弹层
    $('#rename-cancel').addEventListener('click', closeRename);
    $('#rename-ok').addEventListener('click', confirmRename);
    $('#rename-modal').addEventListener('click', e => { if (e.target.id === 'rename-modal') closeRename(); });
  }

  // ---------- 启动 ----------
  bind();
  renderHome();
  setProcMode('view');
})();
