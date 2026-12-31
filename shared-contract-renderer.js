/* ── Contract renderer ───────────────────────────────────────────────────
   Draws a contract PDF from editable text (headings, paragraphs, lists,
   tables, checkbox choices, signature-block titles) with every DocuSign
   marker built in, so changing the wording never means re-adding fields by
   hand.

   Template shape
     { key, title, hdr:{eff,exp}, fields:{ "Label": {token, w} }, pages:[{blocks:[...]}] }
   (a template may also give a flat `blocks` array = one flowing page list)

   In paragraph / list / checkbox text:
     ______        a run of 3+ underscores = a blank the SIGNER types into
                   on the DocuSign page (S_LINE_S/M/L/XL by width)
     {Label}       a deal-term blank YOU fill in the Hub's "Fill Contract
                   Details" panel (looked up in template.fields)
     **text**      bold

   Anchors are invisible (size 1, fully transparent text). Coordinates are
   "top-based" points on a US Letter page (792 high), the space DocuSign
   anchors are measured in; a text anchor whose top edge sits at T is drawn
   with baseline y = 791.282 - T. */
(function (root) {
  'use strict';

  const PAGE_W = 612, PAGE_H = 792;
  const MARGIN_L = 43, MARGIN_R = 569;
  const GRAY = [0.7333, 0.7294, 0.7333];
  const CONTENT_TOP = 128, CONTENT_BOTTOM = 776;
  const BODY = 10, LEAD = 14.2;

  const DEFAULT_TEMPLATES = {};
  const TEMPLATE_MATCHERS = [];   // [{ key, all:[substring,...] }] matched against label+filename

  /* ── text layout ─────────────────────────────────────────────────── */

  function parseRuns(text) {
    const runs = [];
    String(text || '').split('**').forEach((chunk, i) => { if (chunk) runs.push({ text: chunk, bold: i % 2 === 1 }); });
    return runs;
  }

  // Words: {text,bold,blank?,field?,w}
  function layoutParagraph(text, fonts, size, maxW, fieldDefs) {
    const words = [];
    parseRuns(text).forEach(run => {
      run.text.split(/(\{[^{}]+\})/).forEach(seg => {
       if (!seg) return;
       const isField = /^\{[^{}]+\}$/.test(seg);
       (isField ? [seg] : seg.split(/(\s+)/)).forEach(tok => {
        if (!tok) return;
        if (/^\s+$/.test(tok)) { words.push({ space: true }); return; }
        tok.split(/(\{[^{}]+\}|_{3,})/).forEach(part => {
          if (!part) return;
          const f = /^\{([^{}]+)\}$/.exec(part);
          if (f) {
            const def = (fieldDefs && fieldDefs[f[1]]) || { token: null, w: 140 };
            words.push({ field: f[1], def, bold: run.bold, w: def.w || 140 });
          } else if (/^_{3,}$/.test(part)) {
            const w = fonts.reg.widthOfTextAtSize(part, size);
            words.push({ blank: true, text: part, bold: run.bold, w });
          } else {
            words.push({ text: part, bold: run.bold, w: (run.bold ? fonts.bold : fonts.reg).widthOfTextAtSize(part, size) });
          }
        });
       });
      });
    });
    const lines = [];
    let cur = { items: [], w: 0 };
    const spaceW = fonts.reg.widthOfTextAtSize(' ', size);
    let pendingSpace = false;
    words.forEach(w => {
      if (w.space) { pendingSpace = cur.items.length > 0; return; }
      const gap = pendingSpace ? spaceW : 0;
      if (cur.items.length && cur.w + gap + w.w > maxW) { lines.push(cur); cur = { items: [], w: 0 }; pendingSpace = false; }
      const x = cur.w + (cur.items.length && pendingSpace ? spaceW : 0);
      cur.items.push(Object.assign({}, w, { x }));
      cur.w = x + w.w;
      pendingSpace = false;
    });
    if (cur.items.length) lines.push(cur);
    return lines;
  }

  function blankToken(width) {
    return width < 110 ? 'S_LINE_S' : width < 200 ? 'S_LINE_M' : width < 320 ? 'S_LINE_L' : 'S_LINE_XL';
  }

  /* ── measuring ───────────────────────────────────────────────────── */

  const LIST_INDENT = 22;
  function listTextX(lvl) { return MARGIN_L + 6 + lvl * 24 + LIST_INDENT; }

  function tableRowHeights(b, fonts, fieldDefs) {
    return b.rows.map(r => {
      let h = r.h || 30;
      if (!r.h) {
        r.cells.forEach((c, i) => {
          const cell = typeof c === 'string' ? { text: c } : (c || {});
          if (cell.text) {
            const lines = layoutParagraph(cell.text, fonts, 10, b.cols[i] - 14, fieldDefs).length;
            h = Math.max(h, lines * 13 + 16);
          }
          if (cell.tall) h = Math.max(h, 76);
        });
      }
      return h;
    });
  }

  function signatureHeight(b) {
    const colH = (col) => col.rows.reduce((s, r) => s + (/date$/.test(r.kind) ? 34 : 38), 0);
    return 46 + Math.max(colH(b.left), colH(b.right));
  }

  function blockHeight(b, fonts, fieldDefs) {
    const W = MARGIN_R - MARGIN_L;
    switch (b.t) {
      case 'fields': return b.rows.length * (b.size && b.size > 11 ? 34 : 28) + 10;
      case 'heading': return (b.gapBefore === 0 ? 0 : 6) + (b.size || 13) + 8;
      case 'subheading': return 4 + 12 + 4;
      case 'para': return layoutParagraph(b.text, fonts, BODY, W, fieldDefs).length * LEAD + 8;
      case 'list': return b.items.reduce((s, it) => s + layoutParagraph(it.text, fonts, BODY, MARGIN_R - listTextX(it.lvl || 0), fieldDefs).length * LEAD + 3, 0) + 5;
      case 'checks': return b.items.reduce((s, it) => s + Math.max(25, layoutParagraph(it, fonts, BODY, MARGIN_R - 75, fieldDefs).length * LEAD + 11), 0) + 6;
      case 'choices': return 30;
      case 'lines': return b.count * 40 + 6;
      case 'rule': return 20;
      case 'spacer': return b.h || 12;
      case 'table': return tableRowHeights(b, fonts, fieldDefs).reduce((s, h) => s + h, 0) + 12;
      case 'signatures': return signatureHeight(b);
      default: return 0;
    }
  }

  /* ── drawing ─────────────────────────────────────────────────────── */

  async function renderContractPdf(template, logoBytes, opts) {
    const PDFLib = (opts && opts.PDFLib) || root.PDFLib;
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const doc = await PDFDocument.create();
    const fonts = {
      reg: await doc.embedFont(StandardFonts.Helvetica),
      bold: await doc.embedFont(StandardFonts.HelveticaBold)
    };
    const logo = logoBytes ? await doc.embedPng(logoBytes) : null;
    const grayC = rgb(GRAY[0], GRAY[1], GRAY[2]);
    const black = rgb(0, 0, 0);
    const warnings = [];
    const fieldDefs = template.fields || {};
    const hdr = template.hdr || { eff: 'EFFECTIVE_DATE', exp: 'EXPIRATION_DATE' };
    const checkShape = template.checkShape || 'circle';

    const Y = (top) => PAGE_H - top;
    const anchorY = (T) => 791.282 - T;

    let page = null;
    let pageAnchors = [];
    function flushAnchors() {
      if (!page) return;
      pageAnchors.forEach(a => page.drawText('[[' + a.token + ']]', {
        x: a.x, y: anchorY(a.T), size: 1, font: fonts.reg, color: rgb(1, 1, 1), opacity: 0
      }));
      pageAnchors = [];
    }
    // Checkboxes and signer blanks get a unique anchor per occurrence
    // (TOKEN.CODE.n). DocuSign links tabs that share a label, so one shared
    // anchor made ticking one checkbox tick them all.
    const CODE = /^HDR_E_/.test(hdr.eff || '') ? hdr.eff.slice(6) : 'MODEL';
    const anchorCounts = {};
    const NUMBERED = /^(C_BOX|R_BOX|S_PRINTED_NAME|S_TITLE|S_COMPANY|S_EMAIL|S_TAXID|R_PRINTED_NAME|R_TITLE|S_LINE_(S|M|L|XL)|S_CELL_(S|M|L))$/;
    const anchorWidths = {};
    const anchor = (token, x, T, w) => {
      if (!token) return;
      if (NUMBERED.test(token)) { anchorCounts[token] = (anchorCounts[token] || 0) + 1; token = token + '.' + CODE + '.' + anchorCounts[token]; if (w) anchorWidths[token] = Math.max(24, Math.round(w)); }
      pageAnchors.push({ token, x, T });
    };

    function centered(text, f, size, cx, top) {
      const w = f.widthOfTextAtSize(text, size);
      page.drawText(text, { x: cx - w / 2, y: Y(top), size, font: f, color: black });
    }
    function line(x1, x2, top, w) {
      page.drawLine({ start: { x: x1, y: Y(top) }, end: { x: x2, y: Y(top) }, thickness: w || 0.8, color: black });
    }

    function newPage() {
      flushAnchors();
      page = doc.addPage([PAGE_W, PAGE_H]);
      page.drawRectangle({ x: 0, y: Y(110), width: PAGE_W, height: 110, color: grayC });
      if (logo) page.drawImage(logo, { x: 32, y: Y(6.09 + 27.82), width: 80, height: 27.82 });
      const words = String(template.title || '').split(/\s+/);
      let tSize = 30; const maxTitleW = 330;
      let lines = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        lines = []; let cur = '';
        words.forEach(w => {
          const trial = cur ? cur + ' ' + w : w;
          if (cur && fonts.bold.widthOfTextAtSize(trial, tSize) > maxTitleW) { lines.push(cur); cur = w; } else cur = trial;
        });
        if (cur) lines.push(cur);
        if (lines.length <= 2) break;
        tSize = 25;
      }
      const startTop = lines.length === 1 ? 62 : 38;
      lines.slice(0, 3).forEach((ln, i) => centered(ln, fonts.bold, tSize, 283, startTop + i * (tSize + 20)));
      page.drawText('Effective Date', { x: 486, y: Y(26 + 11), size: 13, font: fonts.bold, color: black });
      page.drawText('Expiration Date', { x: 486, y: Y(69 + 11), size: 13, font: fonts.bold, color: black });
      anchor(hdr.eff, 486, 51.6);
      anchor(hdr.exp, 486, 95.6);
      return CONTENT_TOP;
    }

    // underscore text sized to a width
    const underscoreW = fonts.reg.widthOfTextAtSize('_', BODY);
    function drawWords(ln, baseX, base, size) {
      ln.items.forEach(it => {
        const x = baseX + it.x;
        if (it.field) {
          const n = Math.max(3, Math.round(it.w / fonts.reg.widthOfTextAtSize('_', size)));
          page.drawText('_'.repeat(n), { x, y: Y(base), size, font: fonts.reg, color: black });
          anchor(it.def.token, x, base + 1.4);
        } else if (it.blank) {
          page.drawText(it.text, { x, y: Y(base), size, font: fonts.reg, color: black });
          anchor(blankToken(it.w), x + 2, base + 1.4, it.w - 4);
        } else {
          page.drawText(it.text, { x, y: Y(base), size, font: it.bold ? fonts.bold : fonts.reg, color: black });
        }
      });
    }

    function drawParagraph(text, x0, maxW, y, size, lead) {
      const lines = layoutParagraph(text, fonts, size || BODY, maxW, fieldDefs);
      lines.forEach((ln, i) => drawWords(ln, x0, y + (size || BODY) + i * (lead || LEAD), size || BODY));
      return lines.length;
    }

    function drawSignatureBlock(b, y) {
      const lx = 48, lw = 180, rx = 346, rw = 220;
      const lc = lx + lw / 2, rc = rx + rw / 2;
      centered('SIGNATURES', fonts.bold, 14, 306, y + 10);
      const colTitle = (title, cx, rowTop) => {
        const parts = String(title || '').split(/\s*\(/);
        centered(parts[0], fonts.bold, 10, cx, rowTop);
        if (parts[1]) centered('(' + parts[1], fonts.bold, 10, cx, rowTop + 14);
      };
      colTitle(b.left.title, lc, y + 32);
      colTitle(b.right.title, rc, y + 32);
      const drawCol = (col, w, cx, rowsTop) => {
        let ry = rowsTop;
        col.rows.forEach(row => {
          const isDate = /date$/.test(row.kind);
          const lineW = isDate ? 100 : w;
          const lx1 = cx - lineW / 2;
          const lineY = ry + 22;
          line(lx1, lx1 + lineW, lineY, 0.8);
          const labelBase = lineY + 16;
          const labelW = fonts.reg.widthOfTextAtSize(row.label, 11);
          page.drawText(row.label, { x: cx - labelW / 2, y: Y(labelBase), size: 11, font: fonts.reg, color: black });
          const labelX = cx - labelW / 2, sigT = labelBase - 0.72, lineT = lineY + 0.8;
          const map = {
            'sig': ['SIG_CLIENT', labelX, sigT], 'date': ['DATE_CLIENT', labelX, sigT],
            'rev-sig': ['SIG_REVITAL', labelX, sigT], 'rev-date': ['DATE_REVITAL', labelX, sigT],
            'guardian-sig': ['SIG_GUARDIAN', labelX, sigT], 'guardian-date': ['DATE_GUARDIAN', labelX, sigT],
            'printed': ['S_PRINTED_NAME', lx1 + 2, lineT], 'email': ['S_EMAIL', lx1 + 2, lineT],
            'title': ['S_TITLE', lx1 + 2, lineT], 'company': ['S_COMPANY', lx1 + 2, lineT],
            'taxid': ['S_TAXID', lx1 + 2, lineT], 'relationship': ['G_RELATIONSHIP', lx1 + 2, lineT],
            'rev-printed': ['R_PRINTED_NAME', lx1 + 2, lineT], 'rev-title': ['R_TITLE', lx1 + 2, lineT]
          };
          const m = map[row.kind];
          if (m) anchor(m[0], m[1], m[2]);
          ry += isDate ? 34 : 38;
        });
      };
      drawCol(b.left, lw, lc, y + 46);
      drawCol(b.right, rw, rc, y + 46);
      return y + signatureHeight(b);
    }

    function drawTable(b, y) {
      const heights = tableRowHeights(b, fonts, fieldDefs);
      let ty = y + 4;
      b.rows.forEach((r, ri) => {
        let cx = MARGIN_L;
        const h = heights[ri];
        r.cells.forEach((c, ci) => {
          const cw = b.cols[ci];
          const cell = typeof c === 'string' ? { text: c } : (c || {});
          page.drawRectangle({ x: cx, y: Y(ty + h), width: cw, height: h, borderColor: black, borderWidth: 0.8 });
          const bold = r.head || cell.bold;
          if (cell.text) {
            const lines = layoutParagraph(cell.text, fonts, 10, cw - 14, fieldDefs);
            const blockH = lines.length * 13;
            const startY = ty + (h - blockH) / 2 + 1;
            lines.forEach((ln, li) => {
              const base = startY + 10 + li * 13;
              const lw2 = ln.items.length ? ln.items[ln.items.length - 1].x + ln.items[ln.items.length - 1].w : 0;
              const off = (r.head || cell.center) ? (cw - 14 - lw2) / 2 : 0;
              ln.items.forEach(it => {
                const x = cx + 7 + off + it.x;
                if (it.field) {
                  const n = Math.max(3, Math.round(it.w / fonts.reg.widthOfTextAtSize('_', 10)));
                  page.drawText('_'.repeat(n), { x, y: Y(base), size: 10, font: fonts.reg, color: black });
                  anchor(it.def.token, x, base + 1.4);
                } else {
                  page.drawText(it.text, { x, y: Y(base), size: 10, font: (it.bold || bold) ? fonts.bold : fonts.reg, color: black });
                }
              });
            });
          }
          if (cell.signer) {
            const tok = (cw - 8) < 90 ? 'S_CELL_S' : (cw - 8) < 150 ? 'S_CELL_M' : 'S_CELL_L';
            anchor(tok, cx + 4, ty + h / 2 - 6, cw - 8);
          }
          if (cell.field) {
            const def = fieldDefs[cell.field] || {};
            const fx = cx + 6 + (cell.dollar ? 10 : 0);
            if (cell.dollar) page.drawText('$', { x: cx + 6, y: Y(ty + h / 2 + 3.5), size: 10, font: fonts.reg, color: black });
            const fTop = cell.tall ? ty + 8 : ty + (h - 14) / 2;
            anchor(def.token, fx - 2, fTop + 9);
          }
          cx += cw;
        });
        ty += h;
      });
      return y + heights.reduce((s, h) => s + h, 0) + 12;
    }

    const pages = template.pages || [{ blocks: template.blocks || [] }];
    let y = newPage();
    pages.forEach((pg, pi) => {
      if (pi > 0) y = newPage();
      const blocks = pg.blocks;
      blocks.forEach((b, bi) => {
        if (b.t === 'pagebreak') { y = newPage(); return; }
        let h = blockHeight(b, fonts, fieldDefs);
        // keep a heading with the block that follows it
        if (b.t === 'heading' || b.t === 'subheading') {
          const nxt = blocks[bi + 1];
          if (nxt) h += Math.min(blockHeight(nxt, fonts, fieldDefs), 48);
        }
        if (y + h > CONTENT_BOTTOM && y > CONTENT_TOP + 5) {
          // long lists/tables/paragraphs may split across pages at item/row boundaries
          if (!(b.t === 'list' || b.t === 'table' || b.t === 'para')) y = newPage();
        }
        switch (b.t) {
          case 'fields': {
            const big = b.size && b.size > 11;
            b.rows.forEach((r, i) => {
              const size = big ? 14 : 10;
              const pitch = big ? 34 : 28;
              const base = y + size + i * pitch;
              const f = (big || r.bold) ? fonts.bold : fonts.reg;
              page.drawText(r.label, { x: MARGIN_L, y: Y(base), size, font: f, color: black });
              const x1 = MARGIN_L + f.widthOfTextAtSize(r.label, size);
              if (r.w) {
                const n = Math.max(3, Math.round(r.w / fonts.reg.widthOfTextAtSize('_', size)));
                page.drawText('_'.repeat(n), { x: x1 + 4, y: Y(base), size, font: fonts.reg, color: black });
                anchor(r.token, x1 + 4, base + 1.6);
              } else anchor(r.token, x1 + 3, base + 1.3);
            });
            y += h; break;
          }
          case 'heading': {
            const size = b.size || 13;
            y += (b.gapBefore === 0 ? 0 : 6);
            page.drawText(String(b.text || ''), { x: MARGIN_L, y: Y(y + size), size, font: fonts.bold, color: black });
            y += size + 8; break;
          }
          case 'subheading': {
            page.drawText(String(b.text || ''), { x: MARGIN_L, y: Y(y + 4 + 10), size: 10.5, font: fonts.bold, color: black });
            y += h; break;
          }
          case 'para': {
            const lines = layoutParagraph(b.text, fonts, BODY, MARGIN_R - MARGIN_L, fieldDefs);
            let i = 0;
            while (i < lines.length) {
              const room = Math.floor((CONTENT_BOTTOM - y) / LEAD);
              if (room < 1 || (room < 2 && lines.length - i > 1)) { y = newPage(); continue; }
              const take = Math.min(room, lines.length - i);
              for (let k = 0; k < take; k++) drawWords(lines[i + k], MARGIN_L, y + BODY + k * LEAD, BODY);
              y += take * LEAD; i += take;
              if (i < lines.length) y = newPage();
            }
            y += 8; break;
          }
          case 'list': {
            b.items.forEach(it => {
              const lvl = it.lvl || 0;
              const tx = listTextX(lvl);
              const lines = layoutParagraph(it.text, fonts, BODY, MARGIN_R - tx, fieldDefs);
              const ih = lines.length * LEAD + 3;
              if (y + ih > CONTENT_BOTTOM) y = newPage();
              if (it.m) page.drawText(it.m, { x: MARGIN_L + 6 + lvl * 24, y: Y(y + BODY), size: BODY, font: it.mBold ? fonts.bold : fonts.reg, color: black });
              lines.forEach((ln, i) => drawWords(ln, tx, y + BODY + i * LEAD, BODY));
              y += ih;
            });
            y += 5; break;
          }
          case 'checks': {
            b.items.forEach((label) => {
              const lines = layoutParagraph(label, fonts, BODY, MARGIN_R - 75, fieldDefs);
              const ih = Math.max(25, lines.length * LEAD + 11);
              if (y + ih > CONTENT_BOTTOM) y = newPage();
              const cy = y + 11;
              if (checkShape === 'square') page.drawRectangle({ x: 53, y: Y(cy + 8.5), width: 17, height: 17, borderColor: black, borderWidth: 0.8 });
              else page.drawCircle({ x: 62, y: Y(cy), size: 8.5, borderColor: black, borderWidth: 0.8 });
              lines.forEach((ln, i) => drawWords(ln, 75, cy + 3.5 + i * LEAD, BODY));
              anchor(b.rev ? 'R_BOX' : 'C_BOX', 62 - 12.5, cy - 6 + 6.6);
              y += ih;
            });
            y += 6; break;
          }
          case 'choices': {
            let x = MARGIN_L;
            const base = y + 14;
            if (b.prefix) {
              page.drawText(b.prefix, { x, y: Y(base), size: 11, font: fonts.bold, color: black });
              x += fonts.bold.widthOfTextAtSize(b.prefix, 11) + 14;
            }
            b.options.forEach(opt => {
              page.drawRectangle({ x, y: Y(base + 3), width: 11, height: 11, borderColor: black, borderWidth: 0.8 });
              anchor('C_BOX', x - 1 - 5.5, base - 9 + 6.6);
              x += 16;
              page.drawText(opt, { x, y: Y(base), size: 10.5, font: fonts.reg, color: black });
              x += fonts.reg.widthOfTextAtSize(opt, 10.5) + 18;
            });
            y += h; break;
          }
          case 'lines': {
            for (let i = 0; i < b.count; i++) {
              const ly = y + 26 + i * 40;
              line(MARGIN_L + 30, MARGIN_R - 20, ly, 0.8);
              anchor('S_LINE_XL', MARGIN_L + 32, ly + 0.8, MARGIN_R - MARGIN_L - 54);
            }
            y += h; break;
          }
          case 'rule': {
            page.drawRectangle({ x: 48, y: Y(y + 10 + 1.5), width: 502, height: 3, color: black });
            y += h; break;
          }
          case 'spacer': y += h; break;
          case 'table': {
            // split long tables between rows
            const heights = tableRowHeights(b, fonts, fieldDefs);
            const total = heights.reduce((s, v) => s + v, 0) + 12;
            if (y + total > CONTENT_BOTTOM && b.rows.length > 2) {
              let acc = y + 4, cut = 0;
              for (let i = 0; i < heights.length; i++) { if (acc + heights[i] > CONTENT_BOTTOM) break; acc += heights[i]; cut = i + 1; }
              if (cut >= 2 && cut < b.rows.length) {
                const head = b.rows[0].head ? [b.rows[0]] : [];
                y = drawTable({ cols: b.cols, rows: b.rows.slice(0, cut) }, y);
                y = newPage();
                y = drawTable({ cols: b.cols, rows: head.concat(b.rows.slice(cut)) }, y);
                break;
              }
              y = newPage();
            }
            y = drawTable(b, y); break;
          }
          case 'signatures': {
            if (y + h > CONTENT_BOTTOM) y = newPage();
            y = drawSignatureBlock(b, y); break;
          }
          default: break;
        }
      });
    });
    flushAnchors();
    const bytes = await doc.save();
    return { bytes, warnings, pageCount: doc.getPageCount(), anchorCode: CODE, anchorCounts, anchorWidths };
  }

  root.ContractRenderer = { DEFAULT_TEMPLATES, TEMPLATE_MATCHERS, renderContractPdf, blockHeight };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ContractRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
