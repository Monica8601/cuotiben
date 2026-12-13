/* 文件导出 —— 浏览器版本
 * - PDF：JPEG 以 DCTDecode 直嵌，一页一张整页图
 * - Word：store 模式 zip 打包最小 OOXML docx
 * 生成后用浏览器 Blob 下载。全程不联网、不上传。
 */
(function (global) {
  'use strict';

  const PAPER_PT = { a4: [595.28, 841.89], b5: [498.9, 708.7] };
  const PAPER_TWIP = { a4: { w: 11906, h: 16838 }, b5: { w: 9979, h: 14173 } };

  function dataUrlToBytes(dataUrl) {
    const parts = String(dataUrl).split(',');
    const b64 = parts[1] || '';
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i) & 0xff;
    return u8;
  }
  function str2u8(s) {
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 0xff;
    return u;
  }
  function concatBytes(list) {
    let len = 0;
    for (let i = 0; i < list.length; i++) len += list[i].length;
    const out = new Uint8Array(len);
    let off = 0;
    for (let i = 0; i < list.length; i++) { out.set(list[i], off); off += list[i].length; }
    return out;
  }
  function pad10(n) { let s = String(n); while (s.length < 10) s = '0' + s; return s; }

  function buildPDF(pages, size) {
    if (!pages || !pages.length) return Promise.reject(new Error('没有可导出的页面'));
    const pk = PAPER_PT[size === 'b5' ? 'b5' : 'a4'];
    const pw = pk[0], ph = pk[1];
    const loads = pages.map(p => Promise.all([
      Promise.resolve(dataUrlToBytes(p.path)),
      global.Img.getImgInfo(p.path)
    ]));
    return Promise.all(loads).then(pairs => {
      const parts = [], offsets = {};
      let pos = 0;
      const push = u8 => { parts.push(u8); pos += u8.length; };
      const pushStr = s => push(str2u8(s));
      pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
      const N = pairs.length, total = 3 * N + 2;
      const obj = (num, body) => {
        offsets[num] = pos;
        pushStr(num + ' 0 obj\n' + body + '\nendobj\n');
      };
      const streamObj = (num, dictInner, data) => {
        offsets[num] = pos;
        pushStr(num + ' 0 obj\n<< ' + (dictInner ? dictInner + ' ' : '') +
          '/Length ' + data.length + ' >>\nstream\n');
        push(data);
        pushStr('\nendstream\nendobj\n');
      };
      const kids = [];
      for (let i = 0; i < N; i++) kids.push((3 + i * 3) + ' 0 R');
      obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
      obj(2, '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + N + ' >>');
      pairs.forEach((pair, i) => {
        const jpeg = pair[0], info = pair[1] || {};
        const pageObj = 3 + i * 3, contentObj = pageObj + 1, imageObj = pageObj + 2;
        obj(pageObj, '<< /Type /Page /Parent 2 0 R ' +
          '/MediaBox [0 0 ' + pw + ' ' + ph + '] ' +
          '/Resources << /XObject << /Im0 ' + imageObj + ' 0 R >> >> ' +
          '/Contents ' + contentObj + ' 0 R >>');
        const content = str2u8('q\n' + pw + ' 0 0 ' + ph + ' 0 0 cm\n/Im0 Do\nQ\n');
        streamObj(contentObj, '', content);
        streamObj(imageObj,
          '/Type /XObject /Subtype /Image /Width ' + (info.width || 1000) +
          ' /Height ' + (info.height || 1414) +
          ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
          jpeg);
      });
      const xrefStart = pos;
      let xref = 'xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n';
      for (let n = 1; n <= total; n++) xref += pad10(offsets[n] || 0) + ' 00000 n \n';
      pushStr(xref);
      pushStr('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n');
      return new Blob([concatBytes(parts)], { type: 'application/pdf' });
    });
  }

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = ((c >>> 8) ^ CRC_TABLE[(c ^ u8[i]) & 0xff]) >>> 0;
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    const chunks = [], central = [];
    let offset = 0;
    files.forEach(f => {
      const nameU8 = str2u8(f.name), data = f.data, crc = crc32(data), size = data.length;
      const lh = new Uint8Array(30 + nameU8.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true); dv.setUint16(10, 0, true); dv.setUint16(12, 0x2821, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, size, true); dv.setUint32(22, size, true);
      dv.setUint16(26, nameU8.length, true); dv.setUint16(28, 0, true);
      lh.set(nameU8, 30);
      chunks.push(lh, data);
      const cd = new Uint8Array(46 + nameU8.length), cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x2821, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, size, true); cv.setUint32(24, size, true);
      cv.setUint16(28, nameU8.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameU8, 46);
      central.push(cd);
      offset += lh.length + size;
    });
    const cdStart = offset;
    let cdSize = 0;
    for (let i = 0; i < central.length; i++) cdSize += central[i].length;
    const eocd = new Uint8Array(22), ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, cdStart, true);
    const all = chunks.concat(central);
    all.push(eocd);
    return concatBytes(all);
  }

  const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

  function buildDOCX(pages, size) {
    if (!pages || !pages.length) return Promise.reject(new Error('没有可导出的页面'));
    const tw = PAPER_TWIP[size === 'b5' ? 'b5' : 'a4'];
    const emuW = Math.round(tw.w * 635);
    const emuH = Math.round(tw.h * 635 * 0.995);
    const bufs = pages.map(p => dataUrlToBytes(p.path));
    const media = [], rels = [];
    let body = '';
    pages.forEach((p, i) => {
      const n = i + 1;
      media.push({ name: 'word/media/image' + n + '.jpg', data: bufs[i] });
      rels.push('<Relationship Id="rIdImg' + n +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"' +
        ' Target="media/image' + n + '.jpg"/>');
      const pPr = '<w:pPr>' +
        '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>' +
        (i > 0 ? '<w:pageBreakBefore/>' : '') +
        '<w:jc w:val="center"/></w:pPr>';
      const drawing =
        '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
        '<wp:extent cx="' + emuW + '" cy="' + emuH + '"/>' +
        '<wp:docPr id="' + n + '" name="Picture ' + n + '"/>' +
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:pic>' +
        '<pic:nvPicPr><pic:cNvPr id="' + n + '" name="image' + n + '.jpg"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="rIdImg' + n + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + emuW + '" cy="' + emuH + '"/></a:xfrm>' +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
        '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
      body += '<w:p>' + pPr + '<w:r>' + drawing + '</w:r></w:p>';
    });
    const contentTypes = XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="jpg" ContentType="image/jpeg"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';
    const rootRels = XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';
    const docRels = XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      rels.join('') + '</Relationships>';
    const styles = XML_HEAD +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="SimSun" w:hAnsi="Calibri"/><w:sz w:val="21"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults></w:styles>';
    const documentXml = XML_HEAD +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"' +
      ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' +
      ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
      ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
      ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<w:body>' + body +
      '<w:sectPr><w:pgSz w:w="' + tw.w + '" w:h="' + tw.h + '"/>' +
      '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/>' +
      '</w:sectPr></w:body></w:document>';
    const zipFiles = [
      { name: '[Content_Types].xml', data: str2u8(contentTypes) },
      { name: '_rels/.rels', data: str2u8(rootRels) },
      { name: 'word/document.xml', data: str2u8(documentXml) },
      { name: 'word/_rels/document.xml.rels', data: str2u8(docRels) },
      { name: 'word/styles.xml', data: str2u8(styles) }
    ].concat(media);
    return new Blob([zipStore(zipFiles)], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
  }

  function safeName(name) {
    return String(name || '错题整理').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
  }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
  }
  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl; a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => document.body.removeChild(a), 500);
  }

  global.Exporter = { buildPDF, buildDOCX, download, downloadDataUrl, safeName, dataUrlToBytes };
})(window);
