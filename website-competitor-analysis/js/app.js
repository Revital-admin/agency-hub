/* ============================================================
   website-app.js — builds the UI and handles all interactions
   Connected Mode: Interfaces directly with the parent workspace database
   ============================================================ */

// ── Check if embedded in parent Revital Hub ──
const isEmbedded = (window.parent && typeof window.parent.getActiveClient === 'function');
let parentClient = null;
let webComp = null;

if (isEmbedded) {
  parentClient = window.parent.getActiveClient();
  if (parentClient) {
    if (!parentClient.webComp) { parentClient.webComp = { stars: [0,0,0], names: ["","",""], rows: {}, swot: {}, insight: "" }; }
    webComp = parentClient.webComp;
    if (!webComp.stars) {
      webComp.stars = [0, 0, 0];
    }
  }
}

/* ── Set today's date and sync meta fields ── */
(function initMetaFields() {
  const companyEl = document.getElementById('company');
  const dateEl = document.getElementById('date');
  const nicheEl = document.getElementById('niche');
  const preparedbyEl = document.getElementById('preparedby');

  if (isEmbedded && parentClient && webComp) {
    if (companyEl) companyEl.value = parentClient.name || '';
    if (dateEl) dateEl.value = webComp.date || '';
    if (nicheEl) nicheEl.value = webComp.market || '';
    if (preparedbyEl) preparedbyEl.value = webComp.preparedby || '';

    // Listeners to sync back to parent
    if (dateEl) {
      dateEl.addEventListener('input', function() {
        webComp.date = dateEl.value;
        window.parent.saveDatabase();
      });
    }
    if (nicheEl) {
      nicheEl.addEventListener('input', function() {
        webComp.market = nicheEl.value;
        window.parent.saveDatabase();
      });
    }
    if (preparedbyEl) {
      preparedbyEl.addEventListener('input', function() {
        webComp.preparedby = preparedbyEl.value;
        window.parent.saveDatabase();
      });
    }
  } else {
    // Standalone mode: initialize default date
    if (dateEl && !dateEl.value) {
      dateEl.value = new Date().toLocaleDateString('en-US', {
        month: 'long', day: 'numeric', year: 'numeric',
      });
    }
  }
})();

/* ── Build competitor table body ── */
(function buildTable() {
  const tbody = document.getElementById('compTableBody');
  if (!tbody) return;

  // Render headers
  const headerInputs = document.querySelectorAll('.comp-name');
  if (isEmbedded && webComp && headerInputs.length === 3) {
    headerInputs.forEach(function(input, idx) {
      input.value = webComp.names[idx] || '';
      input.addEventListener('input', function() {
        webComp.names[idx] = input.value;
        window.parent.saveDatabase();
        window.parent.renderDashboard();
      });
    });
  }

  // Competitor website + social handle (shown in the PDF report)
  const siteInputs = document.querySelectorAll('.comp-site');
  const handleInputs = document.querySelectorAll('.comp-handle');
  if (isEmbedded && webComp) {
    if (!Array.isArray(webComp.sites)) webComp.sites = ['', '', ''];
    if (!Array.isArray(webComp.handles)) webComp.handles = ['', '', ''];
    siteInputs.forEach(function(input, idx) {
      input.value = webComp.sites[idx] || '';
      input.addEventListener('input', function() { webComp.sites[idx] = input.value; window.parent.saveDatabase(); });
    });
    handleInputs.forEach(function(input, idx) {
      input.value = webComp.handles[idx] || '';
      input.addEventListener('input', function() { webComp.handles[idx] = input.value; window.parent.saveDatabase(); });
    });
  }

  TABLE_ROWS.forEach(function(row) {
    const tr = document.createElement('tr');

    const labelTd = document.createElement('td');
    labelTd.className = 'row-label';
    labelTd.textContent = row.label;
    tr.appendChild(labelTd);

    ['a', 'b', 'c'].forEach(function(comp, compIdx) {
      const td = document.createElement('td');
      const ta = document.createElement('textarea');
      ta.className = 'cell-input';
      ta.rows = 2;
      ta.placeholder = row.placeholder;

      // Sync saved value
      if (isEmbedded && webComp && webComp.rows[row.key]) {
        ta.value = webComp.rows[row.key][compIdx] || '';
      }

      // Sync back on edit
      ta.addEventListener('input', function() {
        if (isEmbedded && webComp) {
          if (!webComp.rows[row.key]) {
            webComp.rows[row.key] = ['', '', ''];
          }
          webComp.rows[row.key][compIdx] = ta.value;
          window.parent.saveDatabase();
          window.parent.renderDashboard();
        }
      });

      td.appendChild(ta);
      tr.appendChild(td);
    });

    tbody.appendChild(tr);
  });

  /* Overall score row */
  const scoreRow = document.createElement('tr');

  const scoreLabelTd = document.createElement('td');
  scoreLabelTd.className = 'row-label';
  scoreLabelTd.textContent = 'Overall Score';
  scoreRow.appendChild(scoreLabelTd);

  ['a', 'b', 'c'].forEach(function(comp, compIdx) {
    const td = document.createElement('td');

    const starsDiv = document.createElement('div');
    starsDiv.className = 'stars';
    starsDiv.dataset.comp = comp;

    let savedStars = 0;
    if (isEmbedded && webComp && webComp.stars) {
      savedStars = webComp.stars[compIdx] || 0;
    }

    const barDiv = document.createElement('div');
    barDiv.className = 'score-bar';
    const fill = document.createElement('div');
    fill.className = 'score-fill';
    fill.id = 'fill-' + comp;
    fill.style.width = (savedStars / 5 * 100) + '%';
    fill.style.background = COMPETITOR_COLORS[comp];
    barDiv.appendChild(fill);

    for (let i = 1; i <= 5; i++) {
      const star = document.createElement('span');
      star.className = 'star';
      star.textContent = '★';
      star.dataset.val = i;
      if (i <= savedStars) {
        star.classList.add('on');
      }

      star.addEventListener('click', function() {
        const allStars = starsDiv.querySelectorAll('.star');
        allStars.forEach(function(s) {
          s.classList.toggle('on', parseInt(s.dataset.val) <= i);
        });
        fill.style.width = (i / 5 * 100) + '%';

        if (isEmbedded && webComp) {
          if (!webComp.stars) webComp.stars = [0, 0, 0];
          webComp.stars[compIdx] = i;
          window.parent.saveDatabase();
          window.parent.renderDashboard();
        }
      });
      starsDiv.appendChild(star);
    }

    td.appendChild(starsDiv);
    td.appendChild(barDiv);
    scoreRow.appendChild(td);
  });

  tbody.appendChild(scoreRow);
})();

/* ── Build SWOT grid ── */
(function buildSwot() {
  const grid = document.getElementById('swotGrid');
  if (!grid) return;

  SWOT_DATA.forEach(function(sw) {
    const card = document.createElement('div');
    card.className = 'swot-card';
    card.style.borderColor = sw.borderColor;

    /* Heading */
    const h3 = document.createElement('h3');
    h3.className = sw.headClass;
    h3.innerHTML = sw.label + ' <span style="font-weight:400;opacity:.65;">(' + sw.sub + ')</span>';
    card.appendChild(h3);

    /* Toggle button */
    const toggle = document.createElement('button');
    toggle.className = 'prompt-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML =
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>' +
      'Quick-add prompts' +
      '<svg class="chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
    card.appendChild(toggle);

    /* Prompts panel */
    const panel = document.createElement('div');
    panel.className = 'prompt-panel';
    panel.id = 'panel-' + sw.key;

    sw.prompts.forEach(function(promptText, idx) {
      const item = document.createElement('div');
      item.className = 'prompt-item';
      item.id = 'item-' + sw.key + '-' + idx;

      const chkWrap = document.createElement('label');
      chkWrap.className = 'custom-checkbox';
      chkWrap.style.marginRight = '8px';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.id = 'chk-' + sw.key + '-' + idx;
      
      const checkmark = document.createElement('span');
      checkmark.className = 'checkmark';
      
      chkWrap.appendChild(chk);
      chkWrap.appendChild(checkmark);

      const lbl = document.createElement('label');
      lbl.setAttribute('for', 'chk-' + sw.key + '-' + idx);
      lbl.textContent = promptText;

      item.appendChild(chkWrap);
      item.appendChild(lbl);
      panel.appendChild(item);
    });

    card.appendChild(panel);

    /* Textarea */
    const ta = document.createElement('textarea');
    ta.className = 'swot-ta';
    ta.id = 'ta-' + sw.key;
    ta.rows = 3;
    ta.placeholder = sw.placeholder;
    
    // Sync saved value
    if (isEmbedded && webComp) {
      ta.value = webComp.swot[sw.key] || '';
    }
    
    card.appendChild(ta);
    grid.appendChild(card);

    /* Toggle interaction */
    toggle.addEventListener('click', function() {
      const isOpen = panel.classList.toggle('open');
      toggle.classList.toggle('open', isOpen);
      toggle.setAttribute('aria-expanded', isOpen);
    });

    /* Checkbox interactions */
    panel.querySelectorAll('input[type="checkbox"]').forEach(function(chk, idx) {
      chk.addEventListener('change', function() {
        const item = chk.closest('.prompt-item');
        const promptText = item.querySelector('label').textContent;

        if (chk.checked) {
          item.classList.add('checked');
          const current = ta.value.trim();
          ta.value = current ? current + '\n• ' + promptText : '• ' + promptText;
        } else {
          item.classList.remove('checked');
          const lines = ta.value.split('\n').filter(function(line) {
            return !line.includes(promptText.substring(0, 25));
          });
          ta.value = lines.join('\n');
        }

        // Trigger text input save
        ta.dispatchEvent(new Event('input'));
      });
    });

    // Save SWOT inputs
    ta.addEventListener('input', function() {
      if (isEmbedded && webComp) {
        webComp.swot[sw.key] = ta.value;
        window.parent.saveDatabase();
      }
    });
  });
})();

/* ── Key Takeaway Sync ── */
(function initTakeaway() {
  const insight = document.querySelector('.insight-text');
  if (!insight) return;

  if (isEmbedded && webComp) {
    if (webComp.insight) {
      insight.textContent = webComp.insight;
    }

    insight.addEventListener('input', function() {
      webComp.insight = insight.textContent;
      window.parent.saveDatabase();
    });
  }
})();

/* ── Objective / Immediate Priorities / Conclusion Sync (Oct 2026) ──
   Three new report-only fields feeding the client-presentable PDF's cover
   page, executive overview, and closing page. Deliberately plain <textarea>
   elements bound the same way as every other field in this file (.value,
   'input' listener) rather than contenteditable - a contenteditable span's
   placeholder text got literally concatenated into saved data earlier this
   session, which a real textarea's .value can't do. */
(function initReportFields() {
  const fields = [
    { id: 'objectiveField', key: 'objective' },
    { id: 'positioningField', key: 'positioning' },
    { id: 'qaField', key: 'qa' },
    { id: 'targetsField', key: 'targets' },
    { id: 'directionField', key: 'direction' },
    { id: 'messageField', key: 'message' },
    { id: 'prioritiesField', key: 'priorities' },
    { id: 'conclusionField', key: 'conclusion' },
    { id: 'planField', key: 'plan' },
    { id: 'evidenceField', key: 'evidence' },
    { id: 'swotImplicationField', key: 'swotImplication' },
  ];
  fields.forEach(function(f) {
    const el = document.getElementById(f.id);
    if (!el) return;
    if (isEmbedded && webComp) {
      el.value = webComp[f.key] || '';
      el.addEventListener('input', function() {
        webComp[f.key] = el.value;
        window.parent.saveDatabase();
      });
    }
  });
})();

/* ── Download as PDF ──
   Oct 2026 rebuild: replaced the html2canvas/html2pdf screenshot pipeline
   entirely with native jsPDF vector text. Two confirmed, unfixable-at-the-
   config-level bugs in the old approach are structurally impossible here:
   (1) html2canvas's backgroundColor option was silently ignored by the
   bundled version, so anything without its own opaque CSS background came
   out white-on-white; (2) html2canvas sliced one long screenshot across PDF
   pages with zero awareness of content boundaries, so paragraphs and table
   cells got cut mid-sentence at page breaks. Real text drawn with real
   pagination logic can't do either. This also restructures the export from
   "a screenshot of the editing UI" into an actual client-presentable report:
   cover page, executive overview, per-competitor findings, SWOT/positioning,
   and a conclusion - modeled directly on the client-facing report format
   Ronald asked this to match. */
function downloadPDF() {
  if (typeof window.RevitalPDF === 'undefined') {
    alert('PDF generator library failed to load. Please check your internet connection or disable ad-blockers.');
    return;
  }

  const pdfBtn = document.querySelector('.download-pdf-btn');
  const origText = pdfBtn ? pdfBtn.innerHTML : '';
  if (pdfBtn) { pdfBtn.disabled = true; pdfBtn.innerHTML = '⏳ Generating...'; }

  try {
    const companyName = (document.getElementById('company') && document.getElementById('company').value.trim()) || 'Client';
    const dateVal = (document.getElementById('date') && document.getElementById('date').value.trim()) || '';
    const marketVal = (document.getElementById('niche') && document.getElementById('niche').value.trim()) || '';
    const names = (webComp && webComp.names) ? webComp.names.map(function(n, i) { return n || ('Competitor ' + String.fromCharCode(65 + i)); }) : ['Competitor A', 'Competitor B', 'Competitor C'];
    const tiers = ['Top Competitor', 'Mid Competitor', 'Low Competitor'];
    const objective = (webComp && webComp.objective) ? webComp.objective.trim() : '';
    const prioritiesRaw = (webComp && webComp.priorities) ? webComp.priorities.trim() : '';
    const priorities = prioritiesRaw ? prioritiesRaw.split('\n').map(function(s) { return s.trim(); }).filter(Boolean) : [];
    const conclusion = (webComp && webComp.conclusion) ? webComp.conclusion.trim() : '';
    const insightText = (webComp && webComp.insight) ? webComp.insight.trim() : '';
    const swot = (webComp && webComp.swot) || {};
    const rowsData = (webComp && webComp.rows) || {};

    function rowText(key, idx) {
      return (rowsData[key] && rowsData[key][idx]) ? rowsData[key][idx].trim() : '';
    }

    // Competitor website + handle (entered under each competitor name)
    function listVal(arr, sel, i) {
      const v = (arr && arr[i]) ? String(arr[i]).trim() : '';
      if (v) return v;
      const els = document.querySelectorAll(sel);
      return els[i] ? els[i].value.trim() : '';
    }
    const sites = [0, 1, 2].map(function(i) { return listVal(webComp && webComp.sites, '.comp-site', i); });
    const handles = [0, 1, 2].map(function(i) {
      const v = listVal(webComp && webComp.handles, '.comp-handle', i);
      return v && !/^@/.test(v) && !/[\/.]/.test(v) ? '@' + v : v;
    });
    const siteLabel = function(s) { return s.replace(/^https?:\/\//i, '').replace(/\/$/, ''); };
    const siteHref = function(s) { return /^https?:\/\//i.test(s) ? s : 'https://' + s; };

    const r = RevitalPDF.create({ reportTitle: 'WEBSITE COMPETITOR ANALYSIS', companyName: companyName, light: true, numbered: true });
    const doc = r.doc;
    const C = r.colors;

    // ================= COVER =================
    function drawContactLine(i, extra) {
      const parts = [];
      if (handles[i]) parts.push({ t: handles[i] });
      if (extra) parts.push({ t: extra });
      if (sites[i]) parts.push({ t: siteLabel(sites[i]), url: siteHref(sites[i]) });
      if (!parts.length) return;
      r.ensureSpace(22);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      let x = r.MARGIN;
      const sep = '  |  ';
      parts.forEach(function(p, k) {
        if (k) { doc.setTextColor.apply(doc, C.GRAY); doc.text(sep, x, r.y + 9); x += doc.getTextWidth(sep); }
        const txt = r.sanitizeText(p.t);
        if (p.url) { doc.setTextColor.apply(doc, C.ACCENT); doc.textWithLink(txt, x, r.y + 9, { url: p.url }); }
        else { doc.setTextColor.apply(doc, C.DARK); doc.text(txt, x, r.y + 9); }
        x += doc.getTextWidth(txt);
      });
      r.y += 20;
    }

    r.coverPage({
      title: 'Website Competitor Analysis',
      subLine: [marketVal, dateVal].filter(Boolean).join('   |   '),
      objective: objective || ('Identify the strongest website practices in the local competitive set and translate them into a focused, ownable strategy for ' + companyName + '.'),
      direction: insightText,
      preparedFrom: 'Website competitor research for ' + companyName + ' against ' + names.filter(Boolean).join(', ') + '.',
      note: 'Note: this is a qualitative website audit synthesized from manual review, not an automated analytics report.',
    });

    // ================= EXECUTIVE OVERVIEW =================
    r.newPage();
    r.sectionHeader('Executive Overview');
    r.paragraph('What the competitive set reveals about ' + companyName + "'s website opportunity", { size: 10.5, italic: true, color: C.GRAY, spaceAfter: 12 });
    if (insightText) r.calloutBox('Core Finding', insightText);

    r.paragraph('Competitive lessons', { size: 13, bold: true, spaceAfter: 8 });
    const lessonsRows = names.map(function(name, i) {
      return [name, rowText('value-prop', i) || rowText('tech-stack', i), rowText('takeaway', i)];
    });
    r.tableBlock(['Brand', 'What it does especially well', 'Lesson for ' + companyName], lessonsRows, [r.CONTENT_W * 0.2, r.CONTENT_W * 0.42, r.CONTENT_W * 0.38]);

    if (sites.some(Boolean) || handles.some(Boolean)) {
      r.y += 10;
      r.paragraph('Who we reviewed', { size: 12, bold: true, spaceAfter: 8 });
      const hasHandles = handles.some(Boolean);
      if (hasHandles) {
        r.tableBlock(['Tier', 'Brand', 'Handle', 'Website'],
          names.map(function(n, i) { return [tiers[i], n, handles[i] || '-', sites[i] ? siteLabel(sites[i]) : '-']; }),
          [r.CONTENT_W * 0.18, r.CONTENT_W * 0.28, r.CONTENT_W * 0.24, r.CONTENT_W * 0.30]);
      } else {
        r.tableBlock(['Tier', 'Brand', 'Website'],
          names.map(function(n, i) { return [tiers[i], n, sites[i] ? siteLabel(sites[i]) : '-']; }),
          [r.CONTENT_W * 0.22, r.CONTENT_W * 0.34, r.CONTENT_W * 0.44]);
      }
    }

    if (priorities.length) {
      r.y += 8;
      r.ensureSpace(110);
      r.paragraph('Immediate priorities', { size: 12, bold: true, spaceAfter: 8 });
      r.bulletList(priorities);
    }

    // ================= COMPETITOR FINDINGS (one section per competitor) =================
    r.newPage();
    r.sectionHeader('Competitor Findings');
    r.paragraph(names.length + ' competitors, ' + names.length + ' different lessons', { size: 10.5, italic: true, color: C.GRAY, spaceAfter: 10 });

    names.forEach(function(name, i) {
      r.ensureSpace(190);
      const barH = 22;
      doc.setFillColor.apply(doc, C.DARK);
      doc.rect(r.MARGIN, r.y, r.CONTENT_W, barH, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); doc.setTextColor.apply(doc, C.WHITE);
      doc.text(name, r.MARGIN + 10, r.y + 15);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor.apply(doc, C.ACCENT);
      doc.text((tiers[i] || '').toUpperCase(), r.MARGIN + r.CONTENT_W - 10, r.y + 15, { align: 'right' });
      r.y = r.y + barH + 12;
      drawContactLine(i, '');
      if (rowText('positioning-tag', i)) {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor.apply(doc, C.ACCENT);
        r.ensureSpace(16);
        doc.text(r.sanitizeText(rowText('positioning-tag', i)).toUpperCase(), r.MARGIN, r.y + 8);
        r.y += 24;
      }

      const dimRows = ['value-prop', 'cta-funnel', 'social-proof', 'tech-stack', 'load-speed'].map(function(key) {
        const row = TABLE_ROWS.find(function(rr) { return rr.key === key; });
        const text = rowText(key, i);
        return text ? [row ? row.label : key, text] : null;
      }).filter(Boolean);
      if (dimRows.length) { r.y += 2; r.tableBlock(['Dimension', 'Observed evidence'], dimRows, [r.CONTENT_W * 0.26, r.CONTENT_W * 0.74]); r.y += 8; }

      const lines = function(key) { return rowText(key, i).split('\n').map(function(x) { return x.trim().replace(/^[-•*]\s*/, ''); }).filter(Boolean); };
      if (lines('strengths').length) { r.ensureSpace(70); r.y += 4; r.paragraph('Strengths', { bold: true, size: 10.5, spaceAfter: 4 }); r.bulletList(lines('strengths')); }
      if (lines('gaps').length) { r.ensureSpace(70); r.y += 4; r.paragraph('Gaps / opportunities', { bold: true, size: 10.5, spaceAfter: 4 }); r.bulletList(lines('gaps')); }
      if (rowText('visible-evidence', i)) {
        r.ensureSpace(60); r.y += 4;
        r.paragraph('Visible evidence', { bold: true, size: 10.5, spaceAfter: 4 });
        r.paragraph(rowText('visible-evidence', i), { size: 9, color: C.GRAY, spaceAfter: 8 });
      }

      const takeaway = rowText('takeaway', i);
      if (takeaway) r.calloutBox((companyName + ' takeaway').toUpperCase(), takeaway);
      if (rowText('source', i)) r.paragraph('Source: ' + rowText('source', i), { size: 8.5, italic: true, color: C.GRAY, spaceAfter: 6 });
      r.y = r.y + 16;
    });

    // ================= SWOT / POSITIONING =================
    const rf = function(key) { return (webComp && webComp[key]) ? String(webComp[key]).trim() : ((document.getElementById(key + 'Field') || {}).value || '').trim(); };
    const posText = rf('positioning'), qaLines = rf('qa').split('\n').map(function(x) { return x.trim(); }).filter(Boolean),
      targetLines = rf('targets').split('\n').map(function(x) { return x.trim().replace(/^[-•*]\s*/, ''); }).filter(Boolean),
      directionText = rf('direction'), messageText = rf('message');
    if (posText || qaLines.length || targetLines.length || directionText || messageText) {
      r.newPage();
      r.sectionHeader('Positioning & Target Audience');
      if (posText) r.paragraph(posText, { size: 10.5, italic: true, color: C.GRAY, spaceAfter: 12 });
      if (qaLines.length) {
        r.paragraph('What the customer should understand', { bold: true, size: 12, spaceAfter: 8 });
        r.tableBlock(['Question', 'Recommended answer'], qaLines.map(function(l) { const bits = l.split('|'); return [(bits[0] || '').trim(), bits.slice(1).join('|').trim()]; }), [r.CONTENT_W * 0.38, r.CONTENT_W * 0.62]);
      }
      if (targetLines.length) { r.paragraph('Target first', { bold: true, size: 12, spaceAfter: 6 }); r.bulletList(targetLines); }
      if (directionText) { r.paragraph('Making it practical', { bold: true, size: 12, spaceAfter: 6 }); r.paragraph(directionText, { spaceAfter: 10 }); }
      if (messageText) r.calloutBox('Working message to test', messageText);
    }

    r.newPage();
    r.sectionHeader('SWOT — Gaps & Opportunities');
    r.paragraph('A strategic synthesis of the competitor findings. Internal observations are a baseline, not a fresh performance assessment.', { spaceAfter: 12 });
    const swotBullets = function(t) { return String(t || '').split('\n').map(function(x) { return x.trim().replace(/^[-•*]\s*/, ''); }).filter(Boolean); };
    [['Strengths (you vs. them)', swot.s], ['Weaknesses (to address)', swot.w], ['Opportunities (market gaps)', swot.o], ['Threats (to watch)', swot.t]].forEach(function(g) {
      const items = swotBullets(g[1]);
      r.ensureSpace(70); r.y += 4;
      r.paragraph(g[0], { bold: true, size: 11.5, spaceAfter: 4 });
      r.bulletList(items.length ? items : ['Not yet filled in.']);
    });
    const implication = rf('swotImplication');
    if (implication) { r.ensureSpace(70); r.y += 6; r.paragraph('Strategic implication', { bold: true, size: 11.5, spaceAfter: 4 }); r.paragraph(implication, { spaceAfter: 8 }); }

    const planRows = rf('plan').split('\n').map(function(l) { return l.split('|').map(function(x) { return x.trim(); }); }).filter(function(b) { return b.length > 1 && b[0]; }).map(function(b) { return [b[0], b[1] || '', b.slice(2).join(' | ')]; });
    const evidenceText = rf('evidence');

    // ================= APPENDIX: FULL CATEGORY COMPARISON =================
    r.newPage();
    r.sectionHeader('Appendix: Full Category Comparison');
    r.paragraph('Supporting detail behind the findings above', { size: 10.5, italic: true, color: C.GRAY, spaceAfter: 10 });
    const appendixRows = TABLE_ROWS.filter(function(rr) { return ['takeaway', 'positioning-tag', 'strengths', 'gaps', 'visible-evidence', 'source'].indexOf(rr.key) === -1; }).map(function(rr) {
      return [rr.label, rowText(rr.key, 0), rowText(rr.key, 1), rowText(rr.key, 2)];
    });
    r.tableBlock(['Category', names[0], names[1], names[2]], appendixRows, [r.CONTENT_W * 0.16, r.CONTENT_W * 0.28, r.CONTENT_W * 0.28, r.CONTENT_W * 0.28]);

    // ================= CONCLUSION =================
    r.newPage();
    r.sectionHeader('Conclusion');
    r.paragraph('The strategic opportunity is synthesis, not imitation', { size: 10.5, italic: true, color: C.GRAY, spaceAfter: 10 });
    const borrowRows = names.map(function(name, i) { return [name, rowText('takeaway', i) || '—']; });
    r.tableBlock(['From', 'Borrow / avoid'], borrowRows, [r.CONTENT_W * 0.2, r.CONTENT_W * 0.8]);
    if (conclusion) r.calloutBox('Bottom Line', conclusion);
    r.paragraph('Prepared for internal strategy discussion.', { size: 8.5, italic: true, color: C.GRAY, spaceAfter: 0 });
    if (planRows.length || evidenceText) {
      r.newPage();
      r.sectionHeader('30-Day Action Plan & Evidence Notes');
      if (planRows.length) r.tableBlock(['Week', 'Focus', 'Concrete output'], planRows, [r.CONTENT_W * 0.12, r.CONTENT_W * 0.28, r.CONTENT_W * 0.6]);
      if (evidenceText) { r.paragraph('Evidence and limitations', { bold: true, size: 12, spaceAfter: 6 }); r.paragraph(evidenceText, { size: 9.5, spaceAfter: 8 }); }
    }

    r.save((companyName.replace(/[^a-z0-9]+/gi, '_') || 'Website') + '_Competitor_Analysis.pdf');
  } catch (err) {
    console.error('PDF generation failed:', err);
    alert('PDF generation failed: ' + (err && err.message ? err.message : err));
  } finally {
    if (pdfBtn) { pdfBtn.disabled = false; pdfBtn.innerHTML = origText; }
  }
}


/* ── Reset all fields ── */
function clearAll() {
  if (!confirm('Reset all fields? This cannot be undone.')) return;

  document.querySelectorAll('input[type="text"]').forEach(function(el) {
    if (el.id !== 'date') el.value = '';
  });

  document.querySelectorAll('textarea').forEach(function(el) {
    el.value = '';
  });

  document.querySelectorAll('.star').forEach(function(el) {
    el.classList.remove('on');
  });

  document.querySelectorAll('.score-fill').forEach(function(el) {
    el.style.width = '0%';
  });

  document.querySelectorAll('input[type="checkbox"]').forEach(function(el) {
    el.checked = false;
    const item = el.closest('.prompt-item');
    if (item) item.classList.remove('checked');
  });

  const insight = document.querySelector('.insight-text');
  if (insight) {
    insight.textContent = 'Write your main conclusion — where to position your website, how to improve conversion, and key features to implement.';
  }

  // Clear parent state if connected
  if (isEmbedded && webComp) {
    const today = new Date().toLocaleDateString('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
    webComp.market = "";
    webComp.date = today;
    webComp.names = ["Competitor A", "Competitor B", "Competitor C"];
    webComp.sites = ["", "", ""];
    webComp.handles = ["", "", ""];
    webComp.insight = "";
    webComp.objective = ""; webComp.priorities = ""; webComp.conclusion = "";
    webComp.positioning = ""; webComp.qa = ""; webComp.targets = ""; webComp.direction = ""; webComp.message = ""; webComp.plan = ""; webComp.evidence = ""; webComp.swotImplication = "";
    webComp.swot = { s: "", w: "", o: "", t: "" };
    webComp.stars = [0, 0, 0];
    
    TABLE_ROWS.forEach(row => {
      webComp.rows[row.key] = ["", "", ""];
    });

    window.parent.saveDatabase();
    window.parent.renderDashboard();
    if (window.updateFillTags) window.updateFillTags();
    
    // Refresh date input to today
    const dateEl = document.getElementById('date');
    if (dateEl) dateEl.value = today;
    const companyEl = document.getElementById('company');
    if (companyEl) companyEl.value = parentClient.name;
  }
}


/* ── Analysis / Report details tabs + fill markers ── */
(function initTabs() {
  const btns = document.querySelectorAll('.tab-btn');
  btns.forEach(function(b) {
    b.addEventListener('click', function() {
      btns.forEach(function(x) { x.classList.toggle('on', x === b); });
      document.querySelectorAll('.tab-panel').forEach(function(p) { p.hidden = (p.id !== b.getAttribute('data-panel')); });
    });
  });
  window.updateFillTags = function() {
    let groups = 0, done = 0;
    document.querySelectorAll('.fill-tag[data-for]').forEach(function(tag) {
      const ids = tag.getAttribute('data-for').split(',');
      const n = ids.filter(function(id) { const el = document.getElementById(id); return el && el.value.trim(); }).length;
      groups++;
      tag.className = 'fill-tag' + (n === ids.length ? ' full' : (n ? ' part' : ''));
      tag.textContent = n === ids.length ? 'Filled' : (n ? n + ' of ' + ids.length + ' filled' : 'Empty');
      if (n === ids.length) done++;
    });
    const badge = document.getElementById('detailsBadge');
    if (badge) { badge.className = 'fill-tag' + (done === groups ? ' full' : (done ? ' part' : '')); badge.textContent = done + ' of ' + groups; }
  };
  document.addEventListener('input', function() { window.updateFillTags(); });
  window.addEventListener('load', function() { window.updateFillTags(); setTimeout(window.updateFillTags, 400); });
})();

/* ── Research assistant (copy prompt / paste reply) ── */
(function() { if (window.RevitalResearchAssist) RevitalResearchAssist.init({ kind: 'website', mount: document.getElementById('researchAssistMount') }); })();
