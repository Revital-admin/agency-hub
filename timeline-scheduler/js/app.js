/* ============================================================
   TIMELINE SCHEDULER — APP LOGIC
   Client-scoped project timelines: phases, target/actual dates,
   status, notes, sub-items. A client can hold MULTIPLE timelines
   (client.timelines: [...]) - concurrent workstreams (e.g. a Website
   Build and a Paid Ads launch running at once) or a history of
   finished ones (e.g. successive monthly Blog Content Batch cycles).
   Backed by the hub's clientsDb (per client) plus an agency-level
   shared Template Library (Firestore doc "agency/timelineTemplates",
   same optimistic-concurrency pattern as Contract & Invoice Tracker's
   "agency/contractTemplates").
   ============================================================ */

const isEmbedded = window.parent && window.parent !== window;

let templateLibrary = [];       // agency-level custom templates (in addition to DEFAULT_TEMPLATES)
let templateLibraryDocVersion = 0;
let editingTemplateId = null;   // set when the template editor is open for an existing template
let selectedTimelineId = null;  // which of the client's timelines is currently shown (in-memory only)

/* ---------- helpers ---------- */

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

function todayISO() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

function addDaysISO(baseISO, days) {
  const d = new Date(baseISO + 'T00:00:00');
  d.setDate(d.getDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

function formatDateShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function genId() {
  return 'tl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function allTemplates() {
  return [...DEFAULT_TEMPLATES, ...templateLibrary];
}

function findTemplate(templateId) {
  return allTemplates().find(t => t.id === templateId) || null;
}

function getClient() {
  if (isEmbedded && window.parent.getActiveClient) {
    return window.parent.getActiveClient();
  }
  return null;
}

function persistClient() {
  if (isEmbedded && window.parent.saveDatabase) {
    window.parent.saveDatabase();
  }
}

// ── Budget vs. actuals ──
// Same cost calculation as Budget Pacing Tracker's getLaborCost (see
// that file's header comment) - deliberately duplicated rather than
// shared between these two separate iframes. Keep both in sync if the
// rate-lookup or cost-summing logic ever changes.
let tlTeamRosterMembers = [];
let tlHoursLogEntries = [];

async function loadTlAuxData() {
  if (!isEmbedded) return;
  try {
    const [members, hours] = await Promise.all([
      typeof window.parent.getTeamRosterMembers === 'function' ? window.parent.getTeamRosterMembers() : [],
      typeof window.parent.getHoursLogEntries === 'function' ? window.parent.getHoursLogEntries() : []
    ]);
    tlTeamRosterMembers = members || [];
    tlHoursLogEntries = hours || [];
  } catch (e) {
    console.warn("Couldn't load rate/hours data for budget-vs-actuals:", e);
  }
}

function tlGetMemberRate(memberName) {
  const key = (memberName || '').trim().toLowerCase();
  if (!key) return null;
  const m = tlTeamRosterMembers.find(m => (m.memberName || '').trim().toLowerCase() === key);
  const rate = m ? parseFloat(m.hourlyRate) : NaN;
  return (m && !isNaN(rate) && rate > 0) ? rate : null;
}

// endDate defaults to today if the timeline isn't completed yet, or its
// completedAt date if it is - "actual cost so far" for an active
// project, "final actual cost" for a finished one.
function getProjectActualCost(clientName, timeline) {
  const startDate = timeline.projectStartDate || (timeline.createdAt || null);
  const endDate = timeline.completedAt || todayISO();
  const start = startDate ? new Date(startDate + 'T00:00:00') : null;
  const end = new Date(endDate + 'T23:59:59');

  let cost = 0;
  let missingRateHours = 0;
  tlHoursLogEntries.forEach(e => {
    if ((e.clientName || '') !== clientName) return;
    const d = new Date((e.date || '') + 'T00:00:00');
    if (isNaN(d.getTime())) return;
    if (start && d < start) return;
    if (d > end) return;
    const hrs = parseFloat(e.hours) || 0;
    const rate = tlGetMemberRate(e.memberName);
    if (rate === null) { missingRateHours += hrs; return; }
    cost += hrs * rate;
  });
  return { cost, missingRateHours };
}

function showBanner(type, message) {
  if (isEmbedded && window.parent.showBanner) {
    window.parent.showBanner(type, message);
  }
}

/* ---------- agency-level Template Library (Firestore) ---------- */

function getTemplateLibraryDocRef() {
  if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb) return null;
  return window.parent.firebaseDoc(window.parent.firebaseDb, "agency", "timelineTemplates");
}

async function loadTemplateLibrary() {
  if (isEmbedded && window.parent.firebaseGetDoc) {
    try {
      const ref = getTemplateLibraryDocRef();
      const snap = await window.parent.firebaseGetDoc(ref);
      const data = snap && snap.exists ? snap.data() : null;
      templateLibrary = (data && data.list) || [];
      templateLibraryDocVersion = (data && data.version) || 0;
    } catch (e) {
      console.error("Couldn't load the timeline template library:", e);
      templateLibrary = [];
    }
  }
  renderTemplateLibrary();
}

async function persistTemplateLibrary() {
  if (!isEmbedded || !window.parent.saveVersionedAgencyDoc) {
    showBanner('error', "Can't save the template library outside the Hub.");
    return false;
  }
  const result = await window.parent.saveVersionedAgencyDoc({
    docRef: getTemplateLibraryDocRef(),
    currentVersion: templateLibraryDocVersion,
    buildPayload: (v) => ({ list: templateLibrary, version: v }),
  });
  if (!result.ok) {
    if (result.reason === 'error') console.error("Couldn't save the timeline template library:", result.error);
    showBanner('error', result.reason === 'conflict'
      ? "Someone else updated the timeline template library while you had it open. Reload to see their changes."
      : "Couldn't save: " + result.error.message);
    return false;
  }
  templateLibraryDocVersion = result.version;
  return true;
}

/* ---------- template parsing (bulk textarea -> phases) ---------- */

function parseTemplatePhasesText(text) {
  const lines = (text || '').split('\n').map(l => l.trim()).filter(Boolean);
  return lines.map((line, i) => {
    const parts = line.split('|');
    const name = (parts[0] || '').trim();
    const offsetRaw = parts.length > 1 ? parseInt(parts[1].replace(/[^\d-]/g, ''), 10) : NaN;
    return {
      order: i + 1,
      name: name || `Phase ${i + 1}`,
      offsetDays: isNaN(offsetRaw) ? 0 : offsetRaw,
    };
  });
}

function templatePhasesToText(phases) {
  return (phases || []).map(p => `${p.name} | ${p.offsetDays}`).join('\n');
}

/* ---------- Template Library UI (manage the templates themselves) ---------- */

function renderTemplateLibrary() {
  const list = document.getElementById('templateLibraryList');
  if (!list) return;
  const templates = allTemplates();
  if (!templates.length) {
    list.innerHTML = `<p style="font-size:13px; color: var(--color-text-muted);">No templates yet.</p>`;
    return;
  }
  list.innerHTML = templates.map(t => `
    <div class="contract-library-row">
      <div>
        <div class="contract-library-name">${escapeHtml(t.name)}${t.builtIn ? ' <span style="font-weight:400; color: var(--color-text-muted); font-size:11px;">(built-in)</span>' : ''}</div>
        <div class="contract-library-meta">${escapeHtml(t.description || '')} · ${t.phases.length} phase${t.phases.length === 1 ? '' : 's'}</div>
      </div>
      <div class="contract-library-actions">
        <button type="button" class="edit-template-btn" data-id="${t.id}">${t.builtIn ? 'View' : 'Edit'}</button>
        ${t.builtIn ? '' : `<button type="button" class="delete-template-btn" data-id="${t.id}">Delete</button>`}
      </div>
    </div>
  `).join('');

  list.querySelectorAll('.edit-template-btn').forEach(btn => {
    btn.addEventListener('click', () => openTemplateEditor(btn.dataset.id));
  });
  list.querySelectorAll('.delete-template-btn').forEach(btn => {
    btn.addEventListener('click', () => deleteTemplate(btn.dataset.id));
  });
}

function openTemplateEditor(templateId) {
  const editor = document.getElementById('templateEditor');
  const nameInput = document.getElementById('templateNameInput');
  const descInput = document.getElementById('templateDescInput');
  const phasesInput = document.getElementById('templatePhasesInput');
  const saveBtn = document.getElementById('saveTemplateBtn');

  if (templateId) {
    const t = findTemplate(templateId);
    if (!t) return;
    editingTemplateId = t.builtIn ? null : templateId; // built-ins are view-only, "Save" creates a copy instead
    nameInput.value = t.builtIn ? `${t.name} (copy)` : t.name;
    descInput.value = t.description || '';
    phasesInput.value = templatePhasesToText(t.phases);
    saveBtn.textContent = t.builtIn ? 'Save as New Template' : 'Save Template';
  } else {
    editingTemplateId = null;
    nameInput.value = '';
    descInput.value = '';
    phasesInput.value = '';
    saveBtn.textContent = 'Save Template';
  }
  editor.style.display = 'block';
}

function closeTemplateEditor() {
  document.getElementById('templateEditor').style.display = 'none';
  editingTemplateId = null;
}

async function saveTemplateFromEditor() {
  const name = document.getElementById('templateNameInput').value.trim();
  const description = document.getElementById('templateDescInput').value.trim();
  const phasesText = document.getElementById('templatePhasesInput').value;
  const phases = parseTemplatePhasesText(phasesText);

  if (!name) {
    showBanner('error', 'Give the template a name first.');
    return;
  }
  if (!phases.length) {
    showBanner('error', 'Add at least one phase.');
    return;
  }

  if (editingTemplateId) {
    const idx = templateLibrary.findIndex(t => t.id === editingTemplateId);
    if (idx > -1) {
      templateLibrary[idx] = { ...templateLibrary[idx], name, description, phases };
    }
  } else {
    templateLibrary.push({
      id: 'custom-' + Date.now(),
      name,
      description,
      builtIn: false,
      phases,
    });
  }

  const ok = await persistTemplateLibrary();
  if (ok) {
    showBanner('success', 'Template saved.');
    closeTemplateEditor();
    renderTemplateLibrary();
  }
}

async function deleteTemplate(templateId) {
  const t = templateLibrary.find(t => t.id === templateId);
  if (!t) return;
  if (!confirm(`Delete the "${t.name}" template? This won't affect clients already using it.`)) return;
  templateLibrary = templateLibrary.filter(t => t.id !== templateId);
  const ok = await persistTemplateLibrary();
  if (ok) {
    showBanner('success', 'Template deleted.');
    renderTemplateLibrary();
  }
}

/* ---------- client timelines: model, migration, lifecycle ---------- */

function buildTimelineFromTemplate(template, opts) {
  opts = opts || {};
  const doneThroughOrder = opts.doneThroughOrder || 0;
  return {
    id: genId(),
    templateId: template.id,
    templateName: template.name,
    projectStartDate: null,
    projectBudget: null,
    phases: template.phases.map(p => ({
      order: p.order,
      name: p.name,
      offsetDays: p.offsetDays,
      status: p.order <= doneThroughOrder ? 'done' : 'not-started',
      targetDate: null,
      actualDate: null,
      overridden: false,
      notes: '',
      subItems: (p.subItems || []).map(label => ({ label, checked: p.order <= doneThroughOrder })),
    })),
    status: 'active',
    createdAt: todayISO(),
    completedAt: null,
  };
}

// Phases that used to open every template (contract/proposal/SOW review,
// and the various "assign X and project team" steps) before they were
// removed as duplicate work already tracked in Client Onboarding. Templates
// only affect timelines going forward - anything already applied has these
// baked in as a snapshot - so this strips them out of existing client data
// wherever they're found. Safe to run on every load: once a client's
// timelines are clean it's a no-op.
const LEGACY_ADMIN_PHASE_NAMES = new Set([
  "Review contract, proposal, and SOW",
  "Assign account manager and project team",
  "Assign production team and project lead",
  "Assign account manager and media buyer",
  "Assign strategist and project team",
  "Assign creative lead and project team",
  "Assign social strategist and project team",
  "Assign writer and project lead",
]);

function stripLegacyAdminPhases(client) {
  let changed = false;
  (client.timelines || []).forEach(tl => {
    const before = tl.phases.length;
    tl.phases = tl.phases.filter(p => !LEGACY_ADMIN_PHASE_NAMES.has(p.name));
    if (tl.phases.length !== before) changed = true;
  });
  return changed;
}

function maybeSeedMigratedClient(client) {
  const seed = window.__timelineActiveClientName ? MIGRATION_SEEDS[window.__timelineActiveClientName] : null;
  if (!seed) return;
  const template = findTemplate(seed.templateId);
  if (!template) return;
  client.timelines.push(buildTimelineFromTemplate(template, { doneThroughOrder: seed.doneThroughOrder }));
}

// Ensures client.timelines exists, migrating the old single-timeline shape
// (client.timeline = {...}) into the new array shape the first time a
// client is opened post-upgrade, and seeding brand-new named clients once.
function ensureTimelinesArray(client) {
  if (Array.isArray(client.timelines)) return client.timelines;

  client.timelines = [];

  if (client.timeline && client.timeline.phases && client.timeline.phases.length) {
    const old = client.timeline;
    const allDone = old.phases.every(p => p.status === 'done');
    const oldTemplate = findTemplate(old.templateId);
    client.timelines.push({
      id: genId(),
      templateId: old.templateId || null,
      templateName: oldTemplate ? oldTemplate.name : 'Migrated Timeline',
      projectStartDate: old.projectStartDate || null,
      phases: old.phases,
      status: allDone ? 'completed' : 'active',
      createdAt: todayISO(),
      completedAt: allDone ? todayISO() : null,
    });
    delete client.timeline;
  } else if (!client.timelinesInitialized) {
    maybeSeedMigratedClient(client);
  }

  client.timelinesInitialized = true;
  return client.timelines;
}

function sortedTimelinesForTabs(timelines) {
  const active = timelines.filter(t => t.status === 'active')
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const completed = timelines.filter(t => t.status !== 'active')
    .sort((a, b) => (b.completedAt || b.createdAt || '').localeCompare(a.completedAt || a.createdAt || ''));
  return [...active, ...completed];
}

function getSelectedTimeline(client) {
  const timelines = ensureTimelinesArray(client);
  if (!timelines.length) return null;
  let tl = timelines.find(t => t.id === selectedTimelineId);
  if (!tl) {
    const ordered = sortedTimelinesForTabs(timelines);
    tl = ordered[0];
    selectedTimelineId = tl.id;
  }
  return tl;
}

function startNewTimeline(client, templateId) {
  const template = findTemplate(templateId);
  if (!template) return null;
  const timelines = ensureTimelinesArray(client);
  const tl = buildTimelineFromTemplate(template);
  timelines.push(tl);
  selectedTimelineId = tl.id;
  return tl;
}

function recalculateDates(timeline, startDateISO) {
  if (!startDateISO) return;
  timeline.phases.forEach(phase => {
    if (!phase.overridden) {
      phase.targetDate = addDaysISO(startDateISO, phase.offsetDays);
    }
  });
}

/* ---------- rendering ---------- */

function computeStatus(phase) {
  if (phase.status === 'done') return 'done';
  if (phase.status === 'in-progress') return 'in-progress';
  if (phase.targetDate && phase.targetDate < todayISO()) return 'overdue';
  return 'not-started';
}

function renderTimelineTabs(client) {
  const card = document.getElementById('timelineTabsCard');
  const row = document.getElementById('timelineTabsRow');
  const timelines = client.timelines;

  if (!timelines.length) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'block';

  const ordered = sortedTimelinesForTabs(timelines);
  const selected = getSelectedTimeline(client);

  row.innerHTML = ordered.map(t => `
    <button type="button" class="timeline-tab status-${t.status} ${selected && t.id === selected.id ? 'active' : ''}" data-id="${t.id}">
      <span class="tab-status-dot"></span>
      <span>${escapeHtml(t.templateName || 'Custom')} · ${formatDateShort(t.createdAt)}</span>
    </button>
  `).join('') + `
    <button type="button" class="timeline-tab-add" id="tabsAddTimelineBtn">+ New Timeline</button>
  `;

  row.querySelectorAll('.timeline-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedTimelineId = btn.dataset.id;
      renderAll();
    });
  });
  document.getElementById('tabsAddTimelineBtn').addEventListener('click', openNewTimelineModal);
}

function renderSummary(timeline) {
  const phases = timeline.phases || [];
  const total = phases.length;
  const done = phases.filter(p => p.status === 'done').length;
  const nextUp = phases
    .filter(p => p.status !== 'done')
    .sort((a, b) => a.order - b.order)[0];
  const overdueCount = phases.filter(p => p.status !== 'done' && p.targetDate && p.targetDate < todayISO()).length;
  const launchPhase = [...phases].reverse().find(p => /launch|publish|deliver|relaunch/i.test(p.name)) || phases[phases.length - 1];

  document.getElementById('statPhasesDone').textContent = `${done}/${total}`;
  document.getElementById('statNextUp').textContent = nextUp ? nextUp.name : '—';
  document.getElementById('statOverdue').textContent = String(overdueCount);
  document.getElementById('statLaunchDate').textContent = launchPhase ? formatDateShort(launchPhase.targetDate) : '—';

  const pct = total ? Math.round((done / total) * 100) : 0;
  document.getElementById('timelineProgressFill').style.width = pct + '%';

  const clientName = window.__timelineActiveClientName;
  const actualCostEl = document.getElementById('statActualCost');
  const remainingEl = document.getElementById('statBudgetRemaining');
  const noteEl = document.getElementById('budgetMissingRateNote');
  if (actualCostEl && remainingEl && clientName) {
    const { cost, missingRateHours } = getProjectActualCost(clientName, timeline);
    actualCostEl.textContent = '$' + cost.toLocaleString(undefined, { maximumFractionDigits: 0 });
    const budget = parseFloat(timeline.projectBudget);
    if (!isNaN(budget) && budget > 0) {
      const remaining = budget - cost;
      remainingEl.textContent = (remaining >= 0 ? '$' : '-$') + Math.abs(remaining).toLocaleString(undefined, { maximumFractionDigits: 0 });
      remainingEl.style.color = remaining >= 0 ? '#4ade80' : '#ef4444';
    } else {
      remainingEl.textContent = 'No budget set';
      remainingEl.style.color = '';
    }
    if (noteEl) {
      if (missingRateHours > 0) {
        noteEl.style.display = 'block';
        noteEl.textContent = `${missingRateHours.toLocaleString(undefined, { maximumFractionDigits: 1 })} hrs excluded from actual cost - no billable rate set for that team member yet.`;
      } else {
        noteEl.style.display = 'none';
      }
    }
  }
}

function renderPhases(timeline) {
  const container = document.getElementById('phasesList');
  const phases = [...(timeline.phases || [])].sort((a, b) => a.order - b.order);

  const emptyStateHtml = phases.length ? '' : `
    <p style="font-size:13px; color: var(--color-text-muted); margin-bottom: 12px;">No phases on this timeline yet.</p>
  `;

  container.innerHTML = emptyStateHtml + phases.map((phase, idx) => {
    const status = computeStatus(phase);
    const subItemsHtml = phase.subItems ? `
      <div class="phase-subitems">
        ${phase.subItems.map((si, siIdx) => `
          <div class="phase-subitem ${si.checked ? 'checked' : ''}">
            <input type="checkbox" data-order="${phase.order}" data-subidx="${siIdx}" class="subitem-checkbox" ${si.checked ? 'checked' : ''}>
            <input type="text" class="subitem-label-input" data-order="${phase.order}" data-subidx="${siIdx}" value="${escapeHtml(si.label)}" placeholder="Page name">
            <button type="button" class="subitem-remove-btn" data-order="${phase.order}" data-subidx="${siIdx}" aria-label="Remove page">&times;</button>
          </div>
        `).join('')}
        <button type="button" class="subitem-add-btn" data-order="${phase.order}">+ Add page</button>
      </div>
    ` : `
      <button type="button" class="subitem-init-btn" data-order="${phase.order}">+ Add a sub-checklist</button>
    `;

    return `
    <div class="phase-card status-${status}" data-order="${phase.order}">
      <div class="phase-badge">${idx + 1}</div>
      <div class="phase-body">
        <div class="phase-top-row">
          <div class="phase-name">${escapeHtml(phase.name)}</div>
          ${status === 'overdue' ? '<span class="phase-overdue-tag">Overdue</span>' : ''}
        </div>
        <div class="phase-controls-row">
          <select class="phase-status-select" data-order="${phase.order}">
            <option value="not-started" ${phase.status === 'not-started' ? 'selected' : ''}>Not Started</option>
            <option value="in-progress" ${phase.status === 'in-progress' ? 'selected' : ''}>In Progress</option>
            <option value="done" ${phase.status === 'done' ? 'selected' : ''}>Done</option>
          </select>
          <span class="phase-date-label">Target</span>
          <input type="date" class="phase-date-input" data-order="${phase.order}" value="${phase.targetDate || ''}">
          ${phase.overridden ? '<span class="phase-overridden-tag">manually set</span>' : ''}
          ${phase.status === 'done' && phase.actualDate ? `<span class="phase-date-label" style="margin-left:8px;">Completed ${formatDateShort(phase.actualDate)}</span>` : ''}
          <button type="button" class="phase-remove-btn" data-order="${phase.order}">Remove</button>
        </div>
        <textarea class="phase-notes-input" data-order="${phase.order}" placeholder="Notes…" rows="1">${escapeHtml(phase.notes || '')}</textarea>
        ${subItemsHtml}
      </div>
    </div>
  `;
  }).join('') + `
    <div class="add-phase-row">
      <button type="button" id="addPhaseBtn" class="btn-secondary">+ Add Phase</button>
    </div>
  `;

  wirePhaseEvents(timeline);
}

function wirePhaseEvents(timeline) {
  const container = document.getElementById('phasesList');

  container.querySelectorAll('.phase-status-select').forEach(sel => {
    sel.addEventListener('change', () => {
      const phase = timeline.phases.find(p => p.order == sel.dataset.order);
      if (!phase) return;
      phase.status = sel.value;
      if (sel.value === 'done' && !phase.actualDate) {
        phase.actualDate = todayISO();
      } else if (sel.value !== 'done') {
        phase.actualDate = null;
      }
      persistClient();
      renderAll();
    });
  });

  container.querySelectorAll('.phase-date-input').forEach(input => {
    input.addEventListener('change', () => {
      const phase = timeline.phases.find(p => p.order == input.dataset.order);
      if (!phase) return;
      phase.targetDate = input.value || null;
      phase.overridden = true;
      persistClient();
      renderAll();
    });
  });

  container.querySelectorAll('.phase-notes-input').forEach(input => {
    input.addEventListener('change', () => {
      const phase = timeline.phases.find(p => p.order == input.dataset.order);
      if (!phase) return;
      phase.notes = input.value;
      persistClient();
    });
  });

  container.querySelectorAll('.subitem-checkbox').forEach(cb => {
    cb.addEventListener('change', () => {
      const phase = timeline.phases.find(p => p.order == cb.dataset.order);
      if (!phase || !phase.subItems) return;
      const si = phase.subItems[Number(cb.dataset.subidx)];
      if (!si) return;
      si.checked = cb.checked;
      persistClient();
      renderPhases(timeline);
      renderSummary(timeline);
    });
  });

  container.querySelectorAll('.subitem-label-input').forEach(input => {
    input.addEventListener('change', () => {
      const phase = timeline.phases.find(p => p.order == input.dataset.order);
      if (!phase || !phase.subItems) return;
      const si = phase.subItems[Number(input.dataset.subidx)];
      if (!si) return;
      si.label = input.value.trim() || si.label;
      persistClient();
    });
  });

  container.querySelectorAll('.subitem-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const phase = timeline.phases.find(p => p.order == btn.dataset.order);
      if (!phase || !phase.subItems) return;
      phase.subItems.splice(Number(btn.dataset.subidx), 1);
      persistClient();
      renderPhases(timeline);
      renderSummary(timeline);
    });
  });

  container.querySelectorAll('.subitem-add-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const phase = timeline.phases.find(p => p.order == btn.dataset.order);
      if (!phase) return;
      if (!phase.subItems) phase.subItems = [];
      phase.subItems.push({ label: 'New Page', checked: false });
      persistClient();
      renderPhases(timeline);
      renderSummary(timeline);
    });
  });

  container.querySelectorAll('.subitem-init-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const phase = timeline.phases.find(p => p.order == btn.dataset.order);
      if (!phase) return;
      phase.subItems = [{ label: 'New Page', checked: false }];
      persistClient();
      renderPhases(timeline);
      renderSummary(timeline);
    });
  });

  container.querySelectorAll('.phase-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!confirm('Remove this phase from the timeline?')) return;
      timeline.phases = timeline.phases.filter(p => p.order != btn.dataset.order);
      persistClient();
      renderAll();
    });
  });

  const addBtn = document.getElementById('addPhaseBtn');
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      const name = prompt('New phase name:');
      if (!name) return;
      const maxOrder = timeline.phases.reduce((max, p) => Math.max(max, p.order), 0);
      timeline.phases.push({
        order: maxOrder + 1,
        name,
        offsetDays: 0,
        status: 'not-started',
        targetDate: null,
        actualDate: null,
        overridden: false,
        notes: '',
        subItems: [],
      });
      persistClient();
      renderAll();
    });
  }
}

function renderTemplatePickerInto(listElId, onPick) {
  const list = document.getElementById(listElId);
  const templates = allTemplates();
  list.innerHTML = templates.map(t => `
    <div class="template-picker-row">
      <div class="template-picker-info">
        <div class="template-picker-name">${escapeHtml(t.name)}</div>
        <div class="template-picker-desc">${escapeHtml(t.description || '')}</div>
      </div>
      <div class="template-picker-actions">
        <span class="template-picker-count">${t.phases.length} phases</span>
        <button type="button" class="btn-primary pick-template-btn" data-id="${t.id}">Use This Template</button>
      </div>
    </div>
  `).join('');

  list.querySelectorAll('.pick-template-btn').forEach(btn => {
    btn.addEventListener('click', () => onPick(btn.dataset.id));
  });
}

function openNewTimelineModal() {
  renderTemplatePickerInto('newTimelineList', (templateId) => {
    const client = getClient();
    if (!client) return;
    startNewTimeline(client, templateId);
    persistClient();
    document.getElementById('newTimelineCard').style.display = 'none';
    renderAll();
  });
  document.getElementById('newTimelineCard').style.display = 'block';
}

/* ---------- timeline lifecycle actions ---------- */

function markTimelineComplete(timeline) {
  timeline.status = 'completed';
  timeline.completedAt = todayISO();
}

function reopenTimeline(timeline) {
  timeline.status = 'active';
  timeline.completedAt = null;
}

function deleteTimelineById(client, timelineId) {
  client.timelines = client.timelines.filter(t => t.id !== timelineId);
  if (selectedTimelineId === timelineId) selectedTimelineId = null;
}

/* ---------- project lifecycle checklist ---------- */
// client.lifecycle = { done: { <stageId>: 'YYYY-MM-DD' } }. Stage ids are
// stable; labels/owners can be edited here. Also read by Agency Health
// Dashboard (LIFECYCLE_STAGE_IDS there must stay in sync with this list).
const LIFECYCLE_GROUPS = ['1. Win the client', '2. Find the direction', '3. Make and present the work', '4. Hand off and grow'];
const LIFECYCLE_STAGES = [
  { id: 'lead', group: 0, name: 'Lead and discovery', owner: 'Sales lead' },
  { id: 'contract', group: 0, name: 'Proposal, contract signed, first payment', owner: 'Sales lead' },
  { id: 'handoff', group: 1, name: 'Closed Won handoff and account manager chosen', owner: 'Ronald' },
  { id: 'onboarding', group: 1, name: 'Onboarding: timeline, intake, access, portal, kickoff', owner: 'Account manager' },
  { id: 'production', group: 2, name: 'Production, QC and client approval', owner: 'Team and account manager' },
  { id: 'launch', group: 2, name: 'Launch and final payment', owner: 'Account manager and finance' },
  { id: 'ongoing', group: 3, name: 'Ongoing: weekly check-ins and monthly reports', owner: 'Account manager' },
  { id: 'renewal', group: 3, name: 'Renewal conversation or offboarding', owner: 'Account manager and Ronald' }
];

function renderLifecycle() {
  const client = getClient();
  const list = document.getElementById('lifecycleList');
  if (!client || !list) return;
  const done = (client.lifecycle && client.lifecycle.done) || {};
  const count = LIFECYCLE_STAGES.filter(st => done[st.id]).length;
  const fill = document.getElementById('lifecycleProgressFill');
  if (fill) fill.style.width = Math.round((count / LIFECYCLE_STAGES.length) * 100) + '%';
  const txt = document.getElementById('lifecycleProgressText');
  if (txt) txt.textContent = `${count} of ${LIFECYCLE_STAGES.length} stages done`;
  list.innerHTML = LIFECYCLE_GROUPS.map((gname, gi) => {
    const items = LIFECYCLE_STAGES.filter(st => st.group === gi);
    const gDone = items.filter(st => done[st.id]).length;
    return `<div class="lifecycle-group-title">${escapeHtml(gname)} <span class="lifecycle-owner">${gDone}/${items.length}</span></div>` + items.map(st => `
    <label class="lifecycle-item${done[st.id] ? ' done' : ''}">
      <input type="checkbox" data-stage="${st.id}" ${done[st.id] ? 'checked' : ''}>
      <span><span class="lifecycle-name">${escapeHtml(st.name)}</span><br>
      <span class="lifecycle-owner">${escapeHtml(st.owner)}${done[st.id] ? ' &middot; done ' + escapeHtml(done[st.id]) : ''}</span></span>
    </label>`).join('');
  }).join('');
  list.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.addEventListener('change', () => {
      const c = getClient();
      if (!c) return;
      if (!c.lifecycle || typeof c.lifecycle !== 'object') c.lifecycle = { done: {} };
      if (!c.lifecycle.done) c.lifecycle.done = {};
      if (cb.checked) c.lifecycle.done[cb.dataset.stage] = todayISO();
      else delete c.lifecycle.done[cb.dataset.stage];
      persistClient();
      renderLifecycle();
    });
  });
}

function renderAll() {
  const client = getClient();
  if (!client) return;
  ensureTimelinesArray(client);
  if (stripLegacyAdminPhases(client)) {
    persistClient();
  }

  const nameEl = document.getElementById('timelineClientName');
  if (nameEl) {
    nameEl.textContent = window.__timelineActiveClientName ? `Client: ${window.__timelineActiveClientName}` : '';
  }

  renderTimelineTabs(client);
  renderLifecycle();

  const noTimelineCard = document.getElementById('noTimelineCard');
  const detailWrap = document.getElementById('timelineDetailWrap');
  const hasTimelines = client.timelines.length > 0;

  noTimelineCard.style.display = hasTimelines ? 'none' : 'block';
  detailWrap.style.display = hasTimelines ? 'block' : 'none';

  if (!hasTimelines) {
    renderTemplatePickerInto('templatePickerList', (templateId) => {
      startNewTimeline(client, templateId);
      persistClient();
      renderAll();
    });
    return;
  }

  const timeline = getSelectedTimeline(client);

  const startInput = document.getElementById('projectStartDate');
  if (startInput) startInput.value = timeline.projectStartDate || '';

  const budgetInput = document.getElementById('projectBudget');
  if (budgetInput) budgetInput.value = timeline.projectBudget != null ? timeline.projectBudget : '';

  const markCompleteBtn = document.getElementById('markCompleteBtn');
  const reopenBtn = document.getElementById('reopenTimelineBtn');
  if (timeline.status === 'completed') {
    markCompleteBtn.style.display = 'none';
    reopenBtn.style.display = 'inline-flex';
  } else {
    markCompleteBtn.style.display = 'inline-flex';
    reopenBtn.style.display = 'none';
  }

  const allDone = timeline.phases.length > 0 && timeline.phases.every(p => p.status === 'done');
  const banner = document.getElementById('cycleCompleteBanner');
  banner.style.display = (allDone && timeline.status === 'active') ? 'block' : 'none';

  renderSummary(timeline);
  renderPhases(timeline);
}

/* ---------- top-level event wiring ---------- */

function wireStaticEvents() {
  document.getElementById('recalculateBtn').addEventListener('click', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    const startDate = document.getElementById('projectStartDate').value;
    if (!startDate) {
      showBanner('error', 'Pick a Project Start Date first.');
      return;
    }
    timeline.projectStartDate = startDate;
    recalculateDates(timeline, startDate);
    persistClient();
    renderAll();
    const status = document.getElementById('startDateStatus');
    status.textContent = 'Dates recalculated from ' + formatDateShort(startDate) + '.';
    status.classList.add('success');
  });

  document.getElementById('projectStartDate').addEventListener('change', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    timeline.projectStartDate = document.getElementById('projectStartDate').value || null;
    persistClient();
  });

  document.getElementById('projectBudget').addEventListener('change', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    const val = document.getElementById('projectBudget').value;
    timeline.projectBudget = val === '' ? null : parseFloat(val);
    persistClient();
    renderSummary(timeline);
  });

  document.getElementById('markCompleteBtn').addEventListener('click', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    markTimelineComplete(timeline);
    persistClient();
    renderAll();
    showBanner('success', 'Timeline marked complete.');
  });

  document.getElementById('reopenTimelineBtn').addEventListener('click', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    reopenTimeline(timeline);
    persistClient();
    renderAll();
    showBanner('success', 'Timeline reopened.');
  });

  document.getElementById('deleteTimelineBtn').addEventListener('click', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    if (!confirm(`Delete the "${timeline.templateName || 'this'}" timeline? This can't be undone.`)) return;
    deleteTimelineById(client, timeline.id);
    persistClient();
    renderAll();
    showBanner('success', 'Timeline deleted.');
  });

  document.getElementById('startNextCycleBtn').addEventListener('click', () => {
    const client = getClient();
    if (!client) return;
    const timeline = getSelectedTimeline(client);
    if (!timeline) return;
    markTimelineComplete(timeline);
    const nextTemplateId = timeline.templateId;
    const canRestart = nextTemplateId && findTemplate(nextTemplateId);
    if (canRestart) {
      startNewTimeline(client, nextTemplateId);
    }
    persistClient();
    renderAll();
    if (canRestart) {
      showBanner('success', 'Started the next cycle.');
    } else {
      showBanner('error', 'This timeline is marked complete, but its template no longer exists, so a new cycle couldn\'t be started automatically. Use "+ New Timeline" to pick one manually.');
    }
  });

  document.getElementById('newTimelineCloseBtn').addEventListener('click', () => {
    document.getElementById('newTimelineCard').style.display = 'none';
  });

  document.getElementById('openTemplateLibraryBtn').addEventListener('click', () => {
    document.getElementById('templateLibraryCard').style.display = 'block';
    closeTemplateEditor();
  });
  document.getElementById('templateLibraryCloseBtn').addEventListener('click', () => {
    document.getElementById('templateLibraryCard').style.display = 'none';
    closeTemplateEditor();
  });
  document.getElementById('newTemplateBtn').addEventListener('click', () => openTemplateEditor(null));
  document.getElementById('saveTemplateBtn').addEventListener('click', saveTemplateFromEditor);
  document.getElementById('cancelTemplateBtn').addEventListener('click', closeTemplateEditor);
}

/* ---------- init ---------- */

async function init() {
  if (window.initDismissibleCards) initDismissibleCards();
  if (isEmbedded && window.parent.getAllClients) {
    const all = window.parent.getAllClients() || {};
    const active = getClient();
    window.__timelineActiveClientName = Object.keys(all).find(name => all[name] === active) || null;
  }

  wireStaticEvents();
  await loadTemplateLibrary();
  renderAll();
  loadTlAuxData().then(() => renderAll());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
