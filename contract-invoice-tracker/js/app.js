/* ============================================================
   CONTRACT & INVOICE STATUS TRACKER — APP LOGIC
   (standalone: clients tracked here are NOT clientsDb entries - a
   contract often goes out before someone is a fully onboarded client,
   so this keeps its own records rather than forcing you to create a
   full Client Workspace just to track a contract/invoice. Existing
   client names still show up as autocomplete suggestions.)

   Storage (Aug 2026): one Firestore document per record, in a top-level
   contractInvoiceRecords collection - NOT the old agency/contractInvoices
   {list: [...]} single document. Same storage-scaling migration already
   applied to Hours & Time Log and Resource Bookings this same round -
   applied here last, since this collection's growth is bounded by
   client/contract count rather than activity volume (lower urgency, but
   the same underlying risk that once forced clientsDb into an emergency
   shard migration - see data-loss-prevention-plan.md). The Stripe
   webhook handler (_worker.js's applyStripeEventToContractInvoices)
   reads/writes this same collection now instead of rewriting the whole
   list on every billing event.
   ============================================================ */

let isEmbedded = false;
try {
  if (window.parent && typeof window.parent.firebaseDb === 'object') {
    isEmbedded = true;
  }
} catch (e) {
  console.warn("CORS prevented parent access:", e);
}

const SANDBOX_NAME = "Quick Sandbox (One-Offs)";

let records = [];

// Same partial gate as Team Roster/SOP Wiki/Email Template Library:
// everyone can still view the library and send contracts, but only
// unrestricted users (no entry in agency/teamAccess) see the
// Add/Replace/Delete/Review controls - previously this whole window had
// no permission check at all, so anyone who could open this tab could
// replace or delete any of the 6 shared contract templates.
let isRestrictedUser = false;
function applyContractLibraryEditPermission() {
  if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb || !window.parent.firebaseOnSnapshot) return;
  const ref = window.parent.firebaseDoc(window.parent.firebaseDb, "agency", "teamAccess");
  window.parent.firebaseOnSnapshot(ref, (docSnap) => {
    const data = docSnap && docSnap.exists ? docSnap.data() : null;
    const users = (data && data.users) ? data.users : {};
    const currentEmail = (window.parent.currentAdminEmail || "").toLowerCase();
    isRestrictedUser = !!(currentEmail && Object.prototype.hasOwnProperty.call(users, currentEmail));

    const addForm = el('contractLibraryAddForm');
    if (addForm) addForm.style.display = isRestrictedUser ? 'none' : '';
    renderContractLibrary();
  }, (err) => {
    console.error("Edit-permission listener error:", err);
  });
}

const CONTRACT_STATUSES = ['Not Sent', 'Sent', 'Signed'];
const INVOICE_STATUSES = ['Not Sent', 'Sent', 'Paid', 'Overdue'];

function el(id) { return document.getElementById(id); }

/* ── Data load/save (per-document collection - see header comment) ──
   No docVersion / optimistic-concurrency guard anymore: each record is
   its own document, so two people editing DIFFERENT clients' records at
   once can never conflict the way whole-list saves used to. Editing the
   exact same record at once is still last-write-wins, same as any
   single Firestore document - matches the tradeoff already made for
   Resource Bookings and Hours & Time Log's own migrations. */

function getRecordDocRef(id) {
  if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb) return null;
  return window.parent.firebaseDoc(window.parent.firebaseDb, "contractInvoiceRecords", id);
}

function getRecordsCollectionRef() {
  if (!isEmbedded || !window.parent.firebaseCollection || !window.parent.firebaseDb) return null;
  return window.parent.firebaseCollection(window.parent.firebaseDb, "contractInvoiceRecords");
}

async function loadRecords() {
  // getContractInvoiceRecords() (parent app.js) runs the one-time
  // migration off agency/contractInvoices the first time it's called,
  // then reads contractInvoiceRecords - reuse it here instead of
  // duplicating that logic (Budget Pacing Tracker also calls it).
  if (isEmbedded && typeof window.parent.getContractInvoiceRecords === 'function') {
    try {
      records = await window.parent.getContractInvoiceRecords();
      return;
    } catch (e) {
      console.error("Couldn't load contract/invoice records from the cloud:", e);
      if (window.parent.showBanner) {
        window.parent.showBanner('error', "Couldn't load from the cloud: " + e.message);
      }
      records = [];
      return;
    }
  }
  try {
    const saved = localStorage.getItem('contract-invoice-tracker-list');
    records = saved ? JSON.parse(saved) : [];
  } catch (e) { records = []; }
}

// Saves exactly one record. Also kicks off the parent's saveDatabase()
// afterward - contractInvoiceRecords lives outside clientsDb, so saving
// here never goes through the parent's own saveDatabase() on its own,
// which is what actually pushes fresh billingSummary data out to each
// client's public portal doc (see syncPublicPortalDocs and
// fetchBillingSummaries in the parent Hub's app.js). Without this call,
// a client's Billing tab and renewal banner would only pick up a
// status/date change here the next time the admin happened to save
// something unrelated elsewhere in the Hub - could be hours or days later.
async function saveOneRecord(record) {
  if (!isEmbedded || !window.parent.firebaseSetDocFromJSON) {
    try { localStorage.setItem('contract-invoice-tracker-list', JSON.stringify(records)); } catch (e) {}
    return true;
  }
  try {
    const { id, ...rest } = record;
    await window.parent.firebaseSetDocFromJSON(getRecordDocRef(id), JSON.stringify(rest));
    if (window.parent.saveDatabase) window.parent.saveDatabase();
    return true;
  } catch (e) {
    console.error("Couldn't save contract/invoice record:", e);
    if (window.parent.showBanner) {
      window.parent.showBanner('error', "Couldn't save — your change may be lost on reload: " + e.message);
    }
    return false;
  }
}

async function deleteOneRecord(id) {
  if (!isEmbedded || !window.parent.firebaseDeleteDoc) {
    try { localStorage.setItem('contract-invoice-tracker-list', JSON.stringify(records)); } catch (e) {}
    return true;
  }
  try {
    await window.parent.firebaseDeleteDoc(getRecordDocRef(id));
    if (window.parent.saveDatabase) window.parent.saveDatabase();
    return true;
  } catch (e) {
    console.error("Couldn't delete contract/invoice record:", e);
    if (window.parent.showBanner) {
      window.parent.showBanner('error', "Couldn't delete: " + e.message);
    }
    return false;
  }
}

function uid() {
  return 'ci-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

function toDateOnly(d) {
  const dt = new Date(d);
  dt.setHours(0, 0, 0, 0);
  return dt;
}

function todayStr() {
  return toDateOnly(new Date()).toISOString().slice(0, 10);
}

function daysBetween(fromStr, toStrVal) {
  const from = toDateOnly(fromStr);
  const to = toDateOnly(toStrVal);
  return Math.round((to - from) / 86400000);
}

function syncInvoiceFieldsFromBilling(r, todayIso) {
  // Dec 2026: project billing paid through Stripe (payment plan, deposit +
  // balance, one-time) never touched the Tracker's own invoice columns, so a
  // row could read "Paid in full" under Recurring Billing while Invoice still
  // said "Not Sent / $0.00". Keeps those columns in step with the Stripe
  // status. Monthly subscriptions are left alone (their invoiceAmount is the
  // monthly figure people enter). A hand-typed amount is never overwritten:
  // only an empty one, or one this function wrote itself, is updated.
  // Returns true when anything changed.
  const rb = r && r.recurringBilling;
  if (!rb) return false;
  const type = rb.billingType;
  if (type !== 'plan' && type !== 'deposit' && type !== 'one_time') return false;
  const today = todayIso || new Date().toISOString().slice(0, 10);
  let changed = false;
  const set = (k, v) => { if (r[k] !== v) { r[k] = v; changed = true; } };

  const total = Number(rb.projectTotal) ||
    ((Number(rb.depositAmount) || 0) + (Number(rb.balanceAmount) || 0)) ||
    Number(rb.setupAmount) || 0;
  if (total > 0 && (!r.invoiceAmount || r.invoiceAmountSynced === true)) {
    set('invoiceAmount', total.toFixed(2));
    set('invoiceAmountSynced', true);
  }

  const st = rb.status;
  if (st === 'paid') {
    if (r.invoiceStatus !== 'Paid') set('invoiceStatus', 'Paid');
    if (!r.invoiceSentDate) set('invoiceSentDate', rb.depositPaidDate || today);
    if (!r.invoicePaidDate) set('invoicePaidDate', rb.balancePaidDate || today);
    if (!r.invoiceDueDate && rb.balanceDueDate) set('invoiceDueDate', rb.balanceDueDate);
  } else if (st === 'deposit_paid' || st === 'pending_checkout') {
    if (r.invoiceStatus === 'Not Sent') set('invoiceStatus', 'Sent');
    if (!r.invoiceSentDate && r.invoiceStatus !== 'Not Sent') set('invoiceSentDate', today);
    if (!r.invoiceDueDate && rb.balanceDueDate && type === 'plan') set('invoiceDueDate', rb.balanceDueDate);
    if (!r.invoiceDueDate && rb.balanceDueDate && type === 'deposit' && st === 'deposit_paid') set('invoiceDueDate', rb.balanceDueDate);
  }
  return changed;
}

// Sweep every record and flip a stale "Sent" invoice to "Overdue" once
// its due date has passed, so the status reflects reality without
// anyone having to notice and update it by hand. Returns the list of
// records that changed, so the caller can save just those (per-document
// storage - see header comment - means there's no single whole-list
// save to fall back on anymore).
function reconcileOverdueInvoices() {
  const changed = [];
  records.forEach(r => {
    if (r.invoiceStatus !== 'Sent' || !r.invoiceDueDate) return;
    if (daysBetween(r.invoiceDueDate, todayStr()) >= 1) {
      r.invoiceStatus = 'Overdue';
      changed.push(r);
    }
  });
  return changed;
}

function getUrgency(r) {
  // Renewal urgency takes priority over the "settled/closed" shortcut
  // below - a signed, fully-paid contract that's about to expire still
  // needs to surface, not get hidden with the fully-settled rows.
  const renewalDays = (r.contractStatus === 'Signed' && r.contractRenewalDate) ? daysBetween(todayStr(), r.contractRenewalDate) : null;
  const renewalOverdue = renewalDays !== null && renewalDays <= 0;
  const renewalSoon = renewalDays !== null && renewalDays > 0 && renewalDays <= 30;

  if (renewalOverdue || r.invoiceStatus === 'Overdue') return 'red';
  if (renewalSoon) return 'yellow';
  if (r.invoiceStatus === 'Sent' && r.invoiceDueDate && daysBetween(todayStr(), r.invoiceDueDate) <= 7) return 'yellow';
  if (r.contractStatus === 'Sent') return 'yellow';

  const settled = r.contractStatus === 'Signed' && (r.invoiceStatus === 'Paid' || r.invoiceStatus === 'Not Sent');
  if (settled) return 'closed';
  return 'green';
}

// ── Client name near-match warning ──
// QBR Generator, Agency Health Dashboard, and Client Portal Manager's
// billing visibility all match this tool's clientName field against a
// real Client Workspace name by exact (case-insensitive) string - there's
// no shared ID. A typo here doesn't error anywhere downstream, it just
// silently shows zero/blank data in those other tools. This is a
// lightweight "did you mean" check, not a hard block - typing a name
// that legitimately doesn't have a Workspace yet (a prospect) is the
// normal, expected case for this standalone tracker.
function levenshteinDistance(a, b) {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const row = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = row;
  }
  return prev[n];
}

function findNearMatchClientName(typedName, realNames) {
  const typed = (typedName || '').trim().toLowerCase();
  if (!typed) return null;
  if (realNames.some(n => n.toLowerCase() === typed)) return null; // exact match - already correct
  let best = null, bestDist = Infinity;
  realNames.forEach(n => {
    const dist = levenshteinDistance(typed, n.toLowerCase());
    if (dist < bestDist) { bestDist = dist; best = n; }
  });
  if (!best) return null;
  // Allow more edit distance for longer names - "Acme Wellness Co" with
  // one typo shouldn't need a near-perfect match to trigger, but a short
  // name like "Nova" needs to be very close to avoid false positives
  // against every unrelated short prospect name.
  const threshold = Math.max(1, Math.floor(best.length * 0.25));
  return (bestDist > 0 && bestDist <= threshold) ? best : null;
}

function updateClientNameHint() {
  const hintEl = el('clientNameMatchHint');
  const nameInput = el('newClientName');
  if (!hintEl || !nameInput) return;
  if (!isEmbedded || typeof window.parent.getAllClients !== 'function') { hintEl.style.display = 'none'; return; }
  let clients = {};
  try { clients = window.parent.getAllClients() || {}; } catch (e) { clients = {}; }
  const realNames = Object.keys(clients).filter(n => n !== SANDBOX_NAME);
  const match = findNearMatchClientName(nameInput.value, realNames);
  if (match) {
    hintEl.textContent = `Did you mean "${match}"? Matching their Client Workspace name exactly keeps QBR Generator, Agency Health Dashboard, and their portal Billing tab linked to this client.`;
    hintEl.style.display = 'block';
  } else {
    hintEl.style.display = 'none';
  }
}

function populateClientDatalist() {
  const list = el('trackerClientOptions');
  if (!list) return;
  list.innerHTML = '';
  if (!isEmbedded || typeof window.parent.getAllClients !== 'function') return;
  let clients = {};
  try { clients = window.parent.getAllClients() || {}; } catch (e) { clients = {}; }
  Object.keys(clients).sort().forEach(name => {
    if (name === SANDBOX_NAME) return;
    const opt = document.createElement('option');
    opt.value = name;
    list.appendChild(opt);
  });
}

// invoiceAmount is a free-text field (placeholder "$0.00") - people type
// "$3,500", "3500", "3500.00", whatever - so this strips everything but
// digits/decimal/minus before parsing rather than trusting a clean number.
function parseAmountToNumber(v) {
  if (!v) return 0;
  const n = parseFloat(String(v).replace(/[^0-9.-]/g, ''));
  return isNaN(n) ? 0 : n;
}
function formatCurrency(n) {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function renderSummary() {
  const awaitingSignature = records.filter(r => r.contractStatus === 'Sent');
  const renewalsDue = records.filter(r => {
    if (r.contractStatus !== 'Signed' || !r.contractRenewalDate) return false;
    const d = daysBetween(todayStr(), r.contractRenewalDate);
    return d <= 30;
  });
  const dueSoon = records.filter(r => r.invoiceStatus === 'Sent' && r.invoiceDueDate && daysBetween(todayStr(), r.invoiceDueDate) <= 7 && daysBetween(todayStr(), r.invoiceDueDate) >= 0);
  const overdue = records.filter(r => r.invoiceStatus === 'Overdue');

  el('summaryAwaitingSignature').textContent = awaitingSignature.length;
  el('summaryRenewalsDue').textContent = renewalsDue.length;
  el('summaryDueSoon').textContent = dueSoon.length;
  el('summaryOverdue').textContent = overdue.length;

  // Dollar rollups, added alongside the existing counts above - there was
  // no aggregate revenue figure anywhere in the Hub before this (per-client
  // billing existed, nothing summed it up). "Active Billing" is a proxy
  // for MRR: every signed client's invoiceAmount, added together - not a
  // true MRR figure since nothing here enforces the invoice cycle is
  // monthly, but it's the best available signal from data that already
  // exists, not a new field to maintain.
  const activeBillingEl = el('summaryActiveBillingTotal');
  const overdueTotalEl = el('summaryOverdueTotal');
  const renewalsValueEl = el('summaryRenewalsDueTotal');
  if (activeBillingEl) {
    const activeBillingTotal = records
      // One-time project billing (plan / deposit+balance / one-time) now fills
      // invoiceAmount with the project total; that's not monthly billing.
      .filter(r => r.contractStatus === 'Signed' && !(r.recurringBilling && ['plan', 'deposit', 'one_time'].indexOf(r.recurringBilling.billingType) !== -1))
      .reduce((sum, r) => sum + parseAmountToNumber(r.invoiceAmount), 0);
    activeBillingEl.textContent = formatCurrency(activeBillingTotal);
  }
  if (overdueTotalEl) {
    const overdueTotal = overdue.reduce((sum, r) => sum + parseAmountToNumber(r.invoiceAmount), 0);
    overdueTotalEl.textContent = formatCurrency(overdueTotal);
  }
  if (renewalsValueEl) {
    const renewalsValue = renewalsDue.reduce((sum, r) => sum + parseAmountToNumber(r.invoiceAmount), 0);
    renewalsValueEl.textContent = formatCurrency(renewalsValue);
  }
}

function optionsHtml(list, selected) {
  return list.map(s => `<option value="${s}" ${s === selected ? 'selected' : ''}>${s}</option>`).join('');
}

function findRecord(id) {
  return records.find(r => r.id === id);
}

// ── Recurring Billing cell ──
// Real Stripe Billing (see /api/billing/create-subscription-checkout
// and /api/stripe/webhook in _worker.js), separate from the existing
// one-time invoiceAmount/invoiceStatus fields above - a client can be on
// a monthly subscription independent of whatever one-off invoice is
// also being tracked. Not set up yet -> small inline amount input +
// button. Once a checkout link exists but hasn't been paid -> "Link
// Sent" badge + copyable link. Once Stripe confirms a payment via
// webhook -> Active/Past Due/Canceled badge, no more admin action
// needed unless it lapses.
const BILLING_STATUS_LABELS = {
  active: 'Active',
  past_due: 'Payment Failed',
  canceled: 'Canceled',
  pending_checkout: 'Link Sent',
  paid: 'Paid',
  // Deposit + balance projects (Dec 2026): deposit paid, balance still owed
  // -> a balance link is created on delivery -> paid in full.
  deposit_paid: 'Deposit Paid',
  pending_balance: 'Balance Link Sent'
};

function billingCellHtml(r) {
  const rb = r.recurringBilling;
  if (!rb || !rb.status || rb.status === 'not_started') {
    return `
      <div class="billing-setup-form">
        <input type="text" inputmode="decimal" class="billing-amount-input" data-id="${r.id}" placeholder="Monthly $" value="${(r.recurringPendingAmount || '').toString().replace(/"/g, '&quot;')}">
        <label class="billing-mode-toggle"><input type="checkbox" class="billing-live-toggle" data-id="${r.id}"> Live</label>
        <button class="billing-setup-btn" data-id="${r.id}">Send Billing Link</button>
        <div class="billing-error hidden" data-id="${r.id}"></div>
      </div>
    `;
  }

  const label = BILLING_STATUS_LABELS[rb.status] || rb.status;
  // Links created from the Tracker's own "Send Billing Link" form are
  // always billingType-less (recurring), so this still falls back to the
  // original monthlyAmount-only display - the setup/combined cases only
  // come from Proposal Calculator's "Generate Payment Link" (Aug 2026).
  const billingType = rb.billingType || 'recurring';
  let amountText = '';
  if (billingType === 'combined') {
    const parts = [];
    if (rb.setupAmount) parts.push(formatCurrency(Number(rb.setupAmount)) + ' setup');
    if (rb.monthlyAmount) parts.push(formatCurrency(Number(rb.monthlyAmount)) + '/mo');
    amountText = parts.join(' + ');
  } else if (billingType === 'one_time') {
    amountText = rb.setupAmount ? formatCurrency(Number(rb.setupAmount)) + ' one-time' : '';
  } else if (billingType === 'deposit' || billingType === 'plan') {
    const total = Number(rb.projectTotal) || 0;
    const dep = Number(rb.depositAmount) || 0;
    const bal = Number(rb.balanceAmount) || 0;
    if (rb.status === 'pending_checkout') amountText = formatCurrency(dep) + ' deposit of ' + formatCurrency(total);
    else if (rb.status === 'paid') amountText = formatCurrency(total) + ' paid in full';
    else amountText = formatCurrency(bal) + ' balance due of ' + formatCurrency(total);
  } else {
    amountText = rb.monthlyAmount ? formatCurrency(Number(rb.monthlyAmount)) + '/mo' : '';
  }
  const modeText = rb.mode === 'live' ? '' : ' (Test)';
  const badge = `<span class="billing-badge status-${rb.status}">${label}${amountText ? ' &middot; ' + amountText : ''}${modeText}</span>`;

  if (rb.status === 'pending_checkout' && rb.checkoutUrl) {
    return `
      <div>
        ${badge}
        <div class="billing-link-row">
          <button class="billing-copy-link-btn" data-url="${rb.checkoutUrl}">Copy billing link</button>
        </div>
      </div>
    `;
  }
  // One-invoice payment plan (billingType "plan"): the same hosted invoice
  // link takes both payments and never expires, so there is no balance
  // link to create - just show when the balance is due and keep the link
  // copyable in case the client needs it again.
  if (billingType === 'plan' && rb.status === 'deposit_paid') {
    const dueTxt = rb.balanceDueDate ? ` Balance due ${rb.balanceDueDate}.` : '';
    return `
      <div>
        ${badge}
        <div class="billing-link-row">
          <span style="font-size: 11px; color: var(--color-text-muted);">Same invoice link;${dueTxt} Stripe sends reminders.</span>
          ${rb.checkoutUrl ? `<button class="billing-copy-link-btn" data-url="${rb.checkoutUrl}">Copy invoice link</button>` : ''}
        </div>
      </div>
    `;
  }
  // Deposit received - balance is still owed. The balance link is made on
  // delivery (not up front) because Stripe Checkout links expire after 24h.
  if (rb.status === 'deposit_paid') {
    return `
      <div>
        ${badge}
        <div class="billing-link-row">
          <button class="billing-balance-btn" data-id="${r.id}">Create balance link</button>
          <div class="billing-error hidden" data-id="${r.id}"></div>
        </div>
      </div>
    `;
  }
  if (rb.status === 'pending_balance' && rb.balanceCheckoutUrl) {
    return `
      <div>
        ${badge}
        <div class="billing-link-row">
          <button class="billing-copy-link-btn" data-url="${rb.balanceCheckoutUrl}">Copy balance link</button>
          <button class="billing-balance-btn" data-id="${r.id}">Link expired? Make a new one</button>
          <div class="billing-error hidden" data-id="${r.id}"></div>
        </div>
      </div>
    `;
  }
  return badge;
}

function renderTable() {
  records.forEach(r => { if (syncInvoiceFieldsFromBilling(r)) saveOneRecord(r); });
  const changed = reconcileOverdueInvoices();
  changed.forEach(r => {
    saveOneRecord(r);
    // Finance notification trigger (settled Hub trigger list, Aug 2026):
    // fires exactly once, right at the moment reconcileOverdueInvoices()
    // itself flips a record to Overdue - not on every render after that,
    // since `changed` only ever contains records that transitioned THIS
    // pass (reconcileOverdueInvoices only matches invoiceStatus === 'Sent'
    // rows, which this one no longer is after the flip above).
    if (isEmbedded && typeof window.parent.pushAdminNotification === 'function') {
      const amount = formatCurrency(parseAmountToNumber(r.invoiceAmount));
      window.parent.pushAdminNotification('invoice_overdue', `${r.clientName}'s invoice for ${amount} is overdue (was due ${r.invoiceDueDate}).`, r.clientName, null);
    }
  });

  renderSummary();

  const showClosed = el('showClosedToggle').checked;

  const rows = [...records]
    .filter(r => showClosed || getUrgency(r) !== 'closed')
    .sort((a, b) => a.clientName.localeCompare(b.clientName));

  const tbody = el('trackerTableBody');
  tbody.innerHTML = '';
  el('emptyState').style.display = rows.length === 0 ? 'block' : 'none';

  rows.forEach(r => {
    const urgency = getUrgency(r);
    const tr = document.createElement('tr');
    tr.className = 'urgency-' + urgency;

    tr.innerHTML = `
      <td class="client-cell">${r.clientName}</td>
      <td><select class="contract-select" data-id="${r.id}">${optionsHtml(CONTRACT_STATUSES, r.contractStatus)}</select></td>
      <td class="date-cell">${r.contractSentDate || '--'}</td>
      <td class="date-cell">${r.contractSignedDate || '--'}</td>
      <td><input type="date" class="renewal-date-input" data-id="${r.id}" value="${r.contractRenewalDate || ''}"></td>
      <td><select class="invoice-select" data-id="${r.id}">${optionsHtml(INVOICE_STATUSES, r.invoiceStatus)}</select></td>
      <td><input type="text" inputmode="decimal" class="amount-input" data-id="${r.id}" value="${(r.invoiceAmount || '').replace(/"/g, '&quot;')}" placeholder="0.00"></td>
      <td><input type="date" class="due-date-input" data-id="${r.id}" value="${r.invoiceDueDate || ''}"></td>
      <td class="date-cell">${r.invoicePaidDate || '--'}</td>
      <td class="billing-cell">${billingCellHtml(r)}</td>
      <td><input type="text" class="notes-input" data-id="${r.id}" value="${(r.notes || '').replace(/"/g, '&quot;')}" placeholder="Notes..."></td>
      <td>
        <div class="row-actions">
          <button class="send-contract-btn" data-id="${r.id}">Send Contract</button>
          <button class="reset-btn" data-id="${r.id}">Reset for New Cycle</button>
          <button class="delete-btn" data-id="${r.id}">Delete</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  wireRowListeners();
}

function wireRowListeners() {
  document.querySelectorAll('.contract-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const r = findRecord(sel.getAttribute('data-id'));
      if (!r) return;
      r.contractStatus = sel.value;
      if (sel.value === 'Sent' && !r.contractSentDate) r.contractSentDate = todayStr();
      if (sel.value === 'Signed' && !r.contractSignedDate) r.contractSignedDate = todayStr();
      if (sel.value === 'Not Sent') { r.contractSentDate = ''; r.contractSignedDate = ''; }
      await saveOneRecord(r);
      renderTable();
    });
  });

  document.querySelectorAll('.invoice-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const r = findRecord(sel.getAttribute('data-id'));
      if (!r) return;
      r.invoiceStatus = sel.value;
      if (sel.value === 'Sent' && !r.invoiceSentDate) r.invoiceSentDate = todayStr();
      if (sel.value === 'Paid') r.invoicePaidDate = todayStr();
      if (sel.value === 'Not Sent') { r.invoiceSentDate = ''; r.invoiceDueDate = ''; r.invoicePaidDate = ''; }
      await saveOneRecord(r);
      renderTable();

      if (isEmbedded && window.parent.showBanner && sel.value === 'Paid') {
        window.parent.showBanner('success', `Invoice marked paid for ${r.clientName}.`);
      }
    });
  });

  document.querySelectorAll('.renewal-date-input').forEach(inp => {
    inp.addEventListener('change', async () => {
      const r = findRecord(inp.getAttribute('data-id'));
      if (!r) return;
      r.contractRenewalDate = inp.value;
      await saveOneRecord(r);
      renderTable();
      // Keep Renewal Tracker in sync if this client is already tracked
      // there - never creates a new Renewal Tracker entry on its own.
      if (isEmbedded && window.parent.syncContractRenewalDateToRenewalTracker) {
        window.parent.syncContractRenewalDateToRenewalTracker(r.clientName, r.contractRenewalDate).catch(() => {});
      }
    });
  });

  document.querySelectorAll('.due-date-input').forEach(inp => {
    inp.addEventListener('change', async () => {
      const r = findRecord(inp.getAttribute('data-id'));
      if (!r) return;
      r.invoiceDueDate = inp.value;
      if (inp.value && r.invoiceStatus === 'Not Sent') {
        r.invoiceStatus = 'Sent';
        r.invoiceSentDate = r.invoiceSentDate || todayStr();
      }
      await saveOneRecord(r);
      renderTable();
    });
  });

  document.querySelectorAll('.amount-input').forEach(inp => {
    if (typeof attachCommaFormatting === 'function') attachCommaFormatting(inp);
    if (typeof attachSpinnerButtons === 'function') attachSpinnerButtons(inp, { step: 1 });
    inp.addEventListener('change', async () => {
      const r = findRecord(inp.getAttribute('data-id'));
      if (!r) return;
      r.invoiceAmount = inp.value.trim();
      await saveOneRecord(r);
    });
  });

  document.querySelectorAll('.notes-input').forEach(inp => {
    inp.addEventListener('input', async () => {
      const r = findRecord(inp.getAttribute('data-id'));
      if (!r) return;
      r.notes = inp.value;
      await saveOneRecord(r);
    });
  });

  document.querySelectorAll('.reset-btn').forEach(btn => {
    btn.addEventListener('click', () => resetCycle(btn.getAttribute('data-id')));
  });
  document.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', () => deleteRecord(btn.getAttribute('data-id')));
  });
  document.querySelectorAll('.send-contract-btn').forEach(btn => {
    btn.addEventListener('click', () => openSendContractPanel(btn.getAttribute('data-id')));
  });

  document.querySelectorAll('.billing-amount-input').forEach(inp => {
    if (typeof attachCommaFormatting === 'function') attachCommaFormatting(inp);
    inp.addEventListener('input', () => {
      const r = findRecord(inp.getAttribute('data-id'));
      if (r) r.recurringPendingAmount = inp.value; // not persisted on its own - just remembered for the button click below, cleared once billing actually starts
    });
  });

  document.querySelectorAll('.billing-setup-btn').forEach(btn => {
    btn.addEventListener('click', () => sendBillingLink(btn.getAttribute('data-id')));
  });

  document.querySelectorAll('.billing-balance-btn').forEach(btn => {
    btn.addEventListener('click', () => createBalanceLink(btn.getAttribute('data-id'), btn));
  });

  document.querySelectorAll('.billing-copy-link-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const url = btn.getAttribute('data-url');
      try {
        await navigator.clipboard.writeText(url);
        const original = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = original; }, 1500);
      } catch (e) {
        if (isEmbedded && window.parent.showBanner) window.parent.showBanner('error', "Couldn't copy - here's the link: " + url);
      }
    });
  });
}

// Creates a Stripe Checkout Session (subscription mode) for this record
// via the Worker and stores the resulting link/status - see
// /api/billing/create-subscription-checkout in _worker.js. The actual
// "did they pay" status update comes later, asynchronously, from Stripe's
// webhook - this only gets as far as "a link exists to send them."
async function sendBillingLink(id) {
  const r = findRecord(id);
  if (!r) return;

  const row = document.querySelector(`.billing-setup-btn[data-id="${id}"]`);
  const errorEl = document.querySelector(`.billing-error[data-id="${id}"]`);
  const liveToggle = document.querySelector(`.billing-live-toggle[data-id="${id}"]`);
  const mode = liveToggle && liveToggle.checked ? 'live' : 'test';
  const amountRaw = (r.recurringPendingAmount || '').toString().replace(/,/g, '').trim();
  const amount = parseFloat(amountRaw);

  if (errorEl) { errorEl.textContent = ''; errorEl.classList.add('hidden'); }

  if (!amount || amount <= 0) {
    if (errorEl) { errorEl.textContent = 'Enter a monthly amount first.'; errorEl.classList.remove('hidden'); }
    return;
  }

  if (mode === 'live') {
    const confirmed = confirm(`This creates a LIVE billing link for ${r.clientName} at ${formatCurrency(amount)}/mo - once they check out, their card is actually charged every month. Continue?`);
    if (!confirmed) return;
  }

  if (row) { row.disabled = true; row.textContent = 'Sending...'; }

  // Pre-fill the client's email on the Checkout Session so they don't have
  // to type it in fresh - same Client Workspace lookup (by clientName,
  // matched via findClientRecordByName) that openSendContractPanel above
  // already uses for the contract-sending flow. Falls back to Stripe just
  // asking for it on the checkout page if there's no Contact Email on file.
  const client = findClientRecordByName(r.clientName);
  const clientEmail = (client && client.portalConfig && client.portalConfig.clientContactEmail) || '';

  try {
    const res = await fetch('/api/billing/create-subscription-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recordId: r.id, clientName: r.clientName, monthlyAmount: amount, mode, clientEmail })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');

    r.recurringBilling = {
      status: 'pending_checkout',
      monthlyAmount: amount,
      checkoutUrl: data.checkoutUrl,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      mode
    };
    delete r.recurringPendingAmount;
    await saveOneRecord(r);
    renderTable();
    if (isEmbedded && window.parent.showBanner) {
      window.parent.showBanner('success', `Billing link created for ${r.clientName} - copy it from the Recurring Billing column to send.`);
    }
  } catch (e) {
    if (row) { row.disabled = false; row.textContent = 'Send Billing Link'; }
    if (errorEl) { errorEl.textContent = e.message; errorEl.classList.remove('hidden'); }
  }
}

// Deposit + balance projects: once the deposit is paid and the work is
// delivered, makes the second (final) Stripe Checkout link for the balance.
// Uses the same Worker route as every other billing link, with
// billingType "balance" - see handleCreateSubscriptionCheckout in
// _worker.js. The mode (test/live) is whatever the deposit link used, so a
// live deposit can never be followed by a test balance link or vice versa.
async function createBalanceLink(id, btn) {
  const r = findRecord(id);
  if (!r || !r.recurringBilling) return;
  const rb = r.recurringBilling;
  const errorEl = document.querySelector(`.billing-error[data-id="${id}"]`);
  if (errorEl) { errorEl.textContent = ''; errorEl.classList.add('hidden'); }

  const balance = Number(rb.balanceAmount) || 0;
  if (balance <= 0) {
    if (errorEl) { errorEl.textContent = 'No balance amount on file for this project.'; errorEl.classList.remove('hidden'); }
    return;
  }
  const mode = rb.mode === 'live' ? 'live' : 'test';
  if (mode === 'live') {
    const confirmed = confirm(`This creates a LIVE link for the ${formatCurrency(balance)} balance owed by ${r.clientName}. The link expires after 24 hours - send it right away. Continue?`);
    if (!confirmed) return;
  }

  const client = findClientRecordByName(r.clientName);
  const clientEmail = (client && client.portalConfig && client.portalConfig.clientContactEmail) || '';
  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Creating...'; }

  try {
    const res = await fetch('/api/billing/create-subscription-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recordId: r.id,
        clientName: r.clientName,
        mode,
        clientEmail,
        billingType: 'balance',
        setupAmount: balance,
        projectTotal: rb.projectTotal,
        depositAmount: rb.depositAmount,
        balanceAmount: balance,
        serviceLabel: rb.serviceLabel || ''
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');

    r.recurringBilling = { ...rb, status: 'pending_balance', balanceCheckoutUrl: data.checkoutUrl, balanceLinkCreatedAt: new Date().toISOString() };
    await saveOneRecord(r);
    renderTable();
    if (isEmbedded && window.parent.showBanner) {
      window.parent.showBanner('success', `Balance link created for ${r.clientName} - copy it from the Recurring Billing column and send it now (expires in 24 hours).`);
    }
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = original; }
    if (errorEl) { errorEl.textContent = e.message; errorEl.classList.remove('hidden'); }
  }
}

async function resetCycle(id) {
  const r = findRecord(id);
  if (!r) return;
  r.contractStatus = 'Not Sent';
  r.contractSentDate = '';
  r.contractSignedDate = '';
  r.contractRenewalDate = '';
  r.invoiceStatus = 'Not Sent';
  r.invoiceSentDate = '';
  r.invoiceDueDate = '';
  r.invoicePaidDate = '';
  const ok = await saveOneRecord(r);
  renderTable();

  if (ok && isEmbedded && window.parent.showBanner) {
    window.parent.showBanner('success', `Reset contract/invoice cycle for ${r.clientName}.`);
  }
}

async function deleteRecord(id) {
  const r = findRecord(id);
  if (!confirm(`Stop tracking ${r ? r.clientName : 'this client'}? This can't be undone.`)) return;
  const previous = records;
  records = records.filter(rec => rec.id !== id);
  const ok = await deleteOneRecord(id);
  if (!ok) {
    records = previous;
  }
  renderTable();
}

/* ── Send Contract (real auto-send via Resend, original PDF attached) ──
   Deliberately different from the html2pdf-based Email-to-Client flows
   elsewhere in the Hub (Renewal Tracker, QBR Generator, Change Order
   Generator): these contract PDFs are pre-built legal documents with
   their own letterhead/signature-block design, stored as-is in
   /contracts, and must be sent byte-for-byte unchanged rather than
   regenerated from an HTML template - so this fetches the real file and
   base64-encodes it directly instead of rendering a pdfContainer through
   html2pdf. */

// docusignTemplateId/docusignRoleName are optional - only set on templates
// that have an actual Docusign Template built for them (see the Docusign
// send button below, which only appears when these are present). Every
// entry still works as a plain flat-PDF-attachment send either way.
// All 6 of the originally-hardcoded contract templates now live in the
// same self-service Contract Template Library as everything else
// (uploaded/replaceable without a redeploy - see contractLibrary below) -
// this array is intentionally empty and kept only so any code that still
// references CONTRACT_TEMPLATES (e.g. a default selection) degrades
// gracefully instead of throwing. docusignAnchorTags/docusignTemplateId/
// docusignRoleName now live as metadata on the library entry itself (see
// agency/contractTemplates in Firestore) and are read in
// resolveSelectedContractTemplate's 'uploaded:' branch below.
const CONTRACT_TEMPLATES = [];

function escapeHtmlLocal(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

/* ── Contract Template Library ──
   Every contract template (including the original 6) lives here now -
   added/replaced/removed straight from this screen, no code change or
   redeploy required. Uploads go through /api/contracts (see _worker.js),
   which stores the actual PDF in an R2 bucket and returns a key; only
   that key + a label (+ optional Docusign metadata - docusignAnchorTags/
   docusignTemplateId/docusignRoleName, see resolveSelectedContractTemplate
   below) is saved to Firestore (agency/contractTemplates), same
   optimistic-concurrency read-check-write pattern as
   agency/contractInvoices above. */

let contractLibrary = [];
let contractLibraryDocVersion = 0;

// Contractor documents (Independent Contractor Agreement, its NDA, and
// anything else added the same way from Team Roster & Capacity) live in
// this same shared list/collection, but are sent from Team Roster instead
// of here - a contractor isn't a client, and shouldn't show up as one.
// Filtered out of both this tool's management list and its Send Contract
// checklist below. Matches by docCategory (set on anything created via
// Team Roster's contractor doc manager) or, for the 2 originally-migrated
// entries that may predate that tag, by label/filename keyword.
function isContractorDoc(entry) {
  if (!entry) return false;
  if (entry.docCategory === 'contractor') return true;
  const hay = ((entry.label || '') + ' ' + (entry.filename || '')).toLowerCase();
  return hay.includes('independent contractor agreement') || hay.includes('nda - independent contract');
}

function getContractLibraryDocRef() {
  if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb) return null;
  return window.parent.firebaseDoc(window.parent.firebaseDb, "agency", "contractTemplates");
}

async function loadContractLibrary() {
  if (isEmbedded && window.parent.firebaseGetDoc) {
    try {
      const ref = getContractLibraryDocRef();
      const snap = await window.parent.firebaseGetDoc(ref);
      const data = snap && snap.exists ? snap.data() : null;
      contractLibrary = (data && data.list) || [];
      contractLibraryDocVersion = (data && data.version) || 0;
    } catch (e) {
      console.error("Couldn't load the contract template library:", e);
      contractLibrary = [];
    }
  }
  renderContractLibrary();
  populateContractTemplateSelect();
}

async function persistContractLibrary() {
  if (!isEmbedded || !window.parent.saveVersionedAgencyDoc) {
    if (isEmbedded && window.parent.showBanner) window.parent.showBanner('error', "Can't save the contract library outside the Hub.");
    return false;
  }
  const result = await window.parent.saveVersionedAgencyDoc({
    docRef: getContractLibraryDocRef(),
    currentVersion: contractLibraryDocVersion,
    buildPayload: (v) => ({ list: contractLibrary, version: v }),
  });
  if (!result.ok) {
    if (result.reason === 'error') console.error("Couldn't save the contract template library:", result.error);
    if (window.parent.showBanner) {
      window.parent.showBanner('error', result.reason === 'conflict'
        ? "Someone else updated the contract library while you had it open. Reload to see their changes."
        : "Couldn't save: " + result.error.message);
    }
    return false;
  }
  contractLibraryDocVersion = result.version;
  return true;
}

let contractLibraryStatusTimer = null;

function setContractLibraryStatus(msg, isError) {
  const elx = el('contractLibraryStatus');
  if (!elx) return;
  elx.textContent = msg;
  elx.style.color = isError ? 'var(--color-error, #f68d5f)' : 'var(--color-success, #10b981)';

  if (contractLibraryStatusTimer) clearTimeout(contractLibraryStatusTimer);
  if (msg) {
    contractLibraryStatusTimer = setTimeout(() => {
      if (elx.textContent === msg) elx.textContent = '';
    }, 60000);
  }
}

// Row layout intentionally matches Team Roster & Capacity's contractor
// document cards (renderContractorDocManager, team-roster/js/app.js) -
// name + a small status/meta line + a single file-input-in-a-button-label
// control, instead of this tool's older separate-buttons layout.
function renderContractLibrary() {
  const list = el('contractLibraryList');
  if (!list) return;
  const visible = contractLibrary.filter(t => !isContractorDoc(t));
  if (visible.length === 0) {
    list.innerHTML = `<p style="font-size:13px;color:var(--color-text-muted);">No uploaded contracts yet — the 6 built-in templates are still available below in Send Contract.</p>`;
    return;
  }
  list.innerHTML = visible.map(t => `
    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 0; border-bottom:1px solid var(--border-color);" data-id="${t.id}">
      <div style="min-width:220px; flex:1;">
        <div style="font-size:0.85rem; font-weight:600;">${escapeHtmlLocal(t.label)}${t.needsAnchorReview ? '<span class="contract-needs-review-badge">Needs Review</span>' : ''}</div>
        <div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtmlLocal(t.filename || '')} &middot; uploaded ${t.uploadedAt || '--'}</div>
      </div>
      ${isRestrictedUser ? '' : `
      ${t.needsAnchorReview ? `<button type="button" class="review-anchor-btn btn btn-secondary" data-id="${t.id}" style="padding:6px 12px; font-size:0.8rem;">Review</button>` : ''}
      ${wordingTemplateKeyForEntry(t) ? `<button type="button" class="edit-wording-btn btn btn-secondary" data-id="${t.id}" style="padding:6px 12px; font-size:0.8rem;">Edit wording</button>` : ''}
      <label class="btn btn-secondary" style="cursor:pointer; padding:6px 12px; font-size:0.8rem;">
        Replace File
        <input type="file" accept="application/pdf" data-id="${t.id}" class="replace-contract-input" style="display:none;">
      </label>
      <button type="button" class="delete-contract-btn btn btn-secondary" data-id="${t.id}" style="padding:6px 12px; font-size:0.8rem;">Delete</button>
      `}
    </div>
  `).join('');
}

// uploadPdfToR2, uploadBytesToR2, deleteR2Object, ensurePdfjsWorker,
// detectClientAnchors, normalizeAnchorDetections, and bakeAnchorsAtDetection
// all moved to ../shared-contract-pdf-tools.js (loaded in index.html) -
// this file and Team Roster's Contractor Documents both upload into the
// same agency/contractTemplates library and had byte-for-byte identical
// copies of all of it.

// Contract Template Library panel is hidden by default (see
// contractLibraryTrigger/contractLibraryCard in index.html) - opened
// on demand via "Manage Contract Templates" instead of always showing
// the full list of templates on the page.
const openContractLibraryBtn = el('openContractLibraryBtn');
const contractLibraryCloseBtn = el('contractLibraryCloseBtn');
const contractLibraryCard = el('contractLibraryCard');

if (openContractLibraryBtn) {
  openContractLibraryBtn.addEventListener('click', () => {
    if (contractLibraryCard) {
      contractLibraryCard.style.display = 'block';
      contractLibraryCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
}
if (contractLibraryCloseBtn) {
  contractLibraryCloseBtn.addEventListener('click', () => {
    if (contractLibraryCard) contractLibraryCard.style.display = 'none';
  });
}

/* ── Recently Deleted (restore from the copy-on-delete R2 backup) ──
   Reads/writes /api/contracts-backup(/restore) in _worker.js. Restoring
   adds a brand-new entry to contractLibrary pointing at a freshly copied
   R2 object (see handleContractsBackupRestore) - it doesn't try to
   resurrect the exact original Firestore entry, since that metadata
   (docCategory, DocuSign anchor state, etc.) is already gone by the time
   a delete happens. If the restored label matches a known contractor doc
   name, isContractorDoc's label/filename fallback picks it back up into
   Team Roster's Contractor Documents automatically - same as any
   originally-migrated entry. */

const openDeletedFilesBtn = el('openDeletedFilesBtn');
const deletedFilesCloseBtn = el('deletedFilesCloseBtn');
const deletedFilesCard = el('deletedFilesCard');
const deletedFilesList = el('deletedFilesList');
const deletedFilesStatus = el('deletedFilesStatus');

function formatDeletedDate(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '--';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

async function loadDeletedFiles() {
  if (deletedFilesStatus) deletedFilesStatus.textContent = '';
  if (deletedFilesList) deletedFilesList.innerHTML = '<p style="font-size:13px;color:var(--color-text-muted);">Loading...</p>';
  try {
    const res = await fetch('/api/contracts-backup');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Couldn't load (${res.status})`);
    renderDeletedFiles(data.items || []);
  } catch (e) {
    console.error('Could not load deleted files:', e);
    if (deletedFilesList) deletedFilesList.innerHTML = '';
    if (deletedFilesStatus) {
      deletedFilesStatus.textContent = "Couldn't load: " + e.message + " - the backup bucket may not be created yet (see the Data Backup & Disaster Recovery SOP).";
      deletedFilesStatus.style.color = 'var(--color-error, #f68d5f)';
    }
  }
}

function renderDeletedFiles(items) {
  if (!deletedFilesList) return;
  if (!items.length) {
    deletedFilesList.innerHTML = `<p style="font-size:13px;color:var(--color-text-muted);">Nothing's been deleted yet.</p>`;
    return;
  }
  // Same restricted-user gating as the main library's Replace/Delete
  // buttons - viewing what's been deleted is fine for everyone, but
  // restoring is an "add back" action, so it follows the same
  // unrestricted-users-only rule.
  deletedFilesList.innerHTML = items.map(item => `
    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 0; border-bottom:1px solid var(--border-color);" data-key="${escapeHtmlLocal(item.key)}">
      <div style="min-width:220px; flex:1;">
        <div style="font-size:0.85rem; font-weight:600;">${escapeHtmlLocal(item.originalLabel || item.key)}</div>
        <div style="font-size:0.75rem; color:var(--text-muted);">Deleted ${formatDeletedDate(item.deletedAt)}</div>
      </div>
      ${isRestrictedUser ? '' : `<button type="button" class="restore-deleted-file-btn btn btn-secondary" data-key="${escapeHtmlLocal(item.key)}" data-label="${escapeHtmlLocal(item.originalLabel || '')}" style="padding:6px 12px; font-size:0.8rem;">Restore</button>`}
    </div>
  `).join('');
}

if (openDeletedFilesBtn) {
  openDeletedFilesBtn.addEventListener('click', () => {
    if (deletedFilesCard) {
      deletedFilesCard.style.display = 'block';
      deletedFilesCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    loadDeletedFiles();
  });
}
if (deletedFilesCloseBtn) {
  deletedFilesCloseBtn.addEventListener('click', () => {
    if (deletedFilesCard) deletedFilesCard.style.display = 'none';
  });
}

document.addEventListener('click', async (e) => {
  if (!e.target.matches('.restore-deleted-file-btn')) return;
  if (isRestrictedUser) return; // defense in depth - this button is hidden for restricted users
  const btn = e.target;
  const backupKey = btn.getAttribute('data-key');
  const label = btn.getAttribute('data-label') || 'Restored document';
  btn.disabled = true;
  btn.textContent = 'Restoring...';
  try {
    const res = await fetch('/api/contracts-backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: backupKey })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.error || `Restore failed (${res.status})`);

    contractLibrary.push({
      id: uid(),
      label: data.label || label,
      r2Key: data.key,
      filename: (data.label || label) + '.pdf',
      uploadedAt: todayStr(),
      docusignAnchorTags: false,
      needsAnchorReview: false,
      anchorDetection: null
    });
    const ok = await persistContractLibrary();
    if (!ok) throw new Error('Restored the file, but could not save it into the library - try again.');

    renderContractLibrary();
    populateContractTemplateSelect();
    btn.textContent = 'Restored ✓';
    if (deletedFilesStatus) {
      deletedFilesStatus.textContent = `"${data.label || label}" restored - it's back in the Contract Template Library above.`;
      deletedFilesStatus.style.color = 'var(--color-success, #10b981)';
    }
  } catch (e) {
    console.error('Restore failed:', e);
    btn.disabled = false;
    btn.textContent = 'Restore';
    if (deletedFilesStatus) {
      deletedFilesStatus.textContent = "Couldn't restore: " + e.message;
      deletedFilesStatus.style.color = 'var(--color-error, #f68d5f)';
    }
  }
});

const newContractLabel = el('newContractLabel');
const newContractFile = el('newContractFile');
const newContractFileName = el('newContractFileName');
const uploadContractBtn = el('uploadContractBtn');

function refreshNewContractFileName() {
  if (!newContractFileName) return;
  const file = newContractFile.files[0];
  newContractFileName.textContent = file ? file.name : 'No file chosen';
}
if (newContractFile) {
  newContractFile.addEventListener('change', refreshNewContractFileName);
}

if (uploadContractBtn) {
  uploadContractBtn.addEventListener('click', async () => {
    if (isRestrictedUser) return; // defense in depth - the button is hidden for restricted users, but don't trust the DOM alone
    const label = newContractLabel.value.trim();
    const file = newContractFile.files[0];
    if (!label) { setContractLibraryStatus('Enter a name for this contract first.', true); return; }
    if (!file) { setContractLibraryStatus('Choose a PDF file first.', true); return; }
    if (file.type && file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setContractLibraryStatus('Please choose a PDF file.', true);
      return;
    }

    uploadContractBtn.disabled = true;
    uploadContractBtn.textContent = 'Analyzing...';
    try {
      const origBytes = new Uint8Array(await file.arrayBuffer());
      let detection = null;
      let uploadBytes = origBytes;
      try {
        detection = await detectClientAnchors(origBytes);
        if (detection) uploadBytes = await bakeAnchorsAtDetection(origBytes, detection);
      } catch (detErr) {
        console.warn('DocuSign anchor auto-detection failed (non-fatal - uploading as a flat PDF):', detErr);
        detection = null;
        uploadBytes = origBytes;
      }

      uploadContractBtn.textContent = 'Uploading...';
      const key = await uploadBytesToR2(uploadBytes, file.name);
      contractLibrary.push({
        id: uid(),
        label,
        r2Key: key,
        filename: file.name,
        uploadedAt: todayStr(),
        docusignAnchorTags: false,
        needsAnchorReview: !!detection,
        anchorDetection: detection || null
      });
      const ok = await persistContractLibrary();
      if (!ok) { contractLibrary.pop(); throw new Error('Could not save — try again'); }
      newContractLabel.value = '';
      newContractFile.value = '';
      refreshNewContractFileName();
      renderContractLibrary();
      populateContractTemplateSelect();
      setContractLibraryStatus(
        detection
          ? `Added "${label}" — DocuSign signature/date lines auto-detected. Click Review to confirm placement before it's sendable via DocuSign.`
          : `Added "${label}". Couldn't auto-detect signature lines for DocuSign, so it's a flat PDF only for now — let me know if you want it DocuSign-enabled and I'll wire it up by hand.`,
        false
      );
    } catch (e) {
      console.error('Contract upload failed:', e);
      setContractLibraryStatus("Couldn't upload: " + e.message, true);
    } finally {
      uploadContractBtn.disabled = false;
      uploadContractBtn.textContent = '+ Add Contract';
    }
  });
}


/* ── Edit wording (in-Hub contract text editor) ───────────────────────────
   A library contract that has an editable text version (see
   shared-contract-renderer.js) gets an "Edit wording" button. Saving redraws
   the whole PDF with every DocuSign marker built in, uploads it, and swaps it
   in for the library file - no re-adding fields by hand. */
function wordingTemplateKeyForEntry(entry) {
  if (!entry || !window.ContractRenderer) return null;
  const hay = ((entry.label || '') + ' ' + (entry.filename || '')).toLowerCase();
  let best = null, bestN = 0;
  (window.ContractRenderer.TEMPLATE_MATCHERS || []).forEach(m => {
    const terms = m.all || [];
    if (terms.length && terms.every(x => (' ' + hay.replace(/[^a-z0-9]+/g, ' ') + ' ').includes(' ' + x.replace(/[^a-z0-9]+/g, ' ') + ' ') || (' ' + hay.replace(/[^a-z0-9]+/g, ' ') + ' ').includes(' ' + x.replace(/[^a-z0-9]+/g, ' '))) && terms.length > bestN) { best = m.key; bestN = terms.length; }
  });
  return best;
}

let wordingEditorEntryId = null;
let wordingEditorDraft = null;

function setWordingStatus(msg, isError) {
  const x = el('wordingEditorStatus');
  if (!x) return;
  x.textContent = msg || '';
  x.style.color = isError ? 'var(--color-error, #f68d5f)' : 'var(--color-success, #10b981)';
}

function wordingDraftFor(entry) {
  const key = wordingTemplateKeyForEntry(entry);
  const def = window.ContractRenderer.DEFAULT_TEMPLATES[key];
  const out = JSON.parse(JSON.stringify(entry.textTemplate || def));
  // A template saved earlier keeps your wording but picks up structural
  // updates (header date markers, field list, checkbox shape).
  if (entry.textTemplate && def) { out.hdr = def.hdr; out.fields = def.fields; out.checkShape = def.checkShape; }
  return out;
}

function renderWordingEditorForm() {
  const body = el('wordingEditorBody');
  if (!body || !wordingEditorDraft) return;
  const d = wordingEditorDraft;
  const inp = 'width:100%; padding:8px; font-size:0.85rem; border:1px solid var(--border-color); border-radius:6px; background: var(--bg-input, transparent); color: inherit;';
  let html = `<div class="form-group"><label>Contract title (header)</label><input type="text" id="wed_title" value="${escapeHtmlLocal(d.title)}" style="${inp}"></div>`;
  html += `<p style="font-size:0.76rem; color:var(--text-muted); margin:6px 0;">Tip: keep <b>{Field Name}</b> pieces exactly as they are (they become the boxes you fill in under "Fill Contract Details"). A run of underscores (______) becomes a blank the signer types into. **text** makes bold.</p>`;
  d.pages.forEach((pg, pi) => {
    html += `<div style="margin-top:14px; padding-top:10px; border-top:1px solid var(--border-color);"><div style="font-size:0.75rem; font-weight:700; letter-spacing:0.06em; color:var(--text-muted); margin-bottom:6px;">PAGE ${pi + 1}</div>`;
    pg.blocks.forEach((b, bi) => {
      const id = `${pi}_${bi}`;
      const ctl = (b.t === 'para' || b.t === 'heading')
        ? `<span style="float:right; font-size:0.75rem;"><a href="#" class="wed-add" data-p="${pi}" data-b="${bi}">+ paragraph below</a> &nbsp; <a href="#" class="wed-del" data-p="${pi}" data-b="${bi}">remove</a></span>` : '';
      if (b.t === 'heading') {
        html += `<div class="form-group">${ctl}<label>Section heading</label><input type="text" data-wed="${id}" data-f="text" value="${escapeHtmlLocal(b.text)}" style="${inp}"></div>`;
      } else if (b.t === 'para') {
        const rows = Math.max(2, Math.ceil((b.text || '').length / 95));
        html += `<div class="form-group">${ctl}<label>Paragraph</label><textarea data-wed="${id}" data-f="text" rows="${rows}" style="${inp}">${escapeHtmlLocal(b.text)}</textarea></div>`;
      } else if (b.t === 'checks') {
        html += `<div class="form-group"><label>Checkbox choices (one per line)</label><textarea data-wed="${id}" data-f="items" rows="${Math.max(3, b.items.length)}" style="${inp}">${escapeHtmlLocal(b.items.join('\n'))}</textarea></div>`;
      } else if (b.t === 'list') {
        const txt = b.items.map(it => '    '.repeat(0) + '  '.repeat(it.lvl || 0) + (it.m ? it.m + ' ' : '') + it.text).join('\n');
        html += `<div class="form-group"><label>Numbered / bulleted list (one item per line; start a line with 2 spaces to indent it)</label><textarea data-wed="${id}" data-f="list" rows="${Math.min(18, Math.max(3, b.items.length + 1))}" style="${inp}">${escapeHtmlLocal(txt)}</textarea></div>`;
      } else if (b.t === 'table') {
        let g = `<div class="form-group"><label>Table text (the empty boxes stay fill-in boxes for the signer)</label><div style="overflow-x:auto;"><table style="border-collapse:collapse; width:100%;">`;
        b.rows.forEach((r, ri) => {
          g += '<tr>';
          r.cells.forEach((c, ci) => {
            const cell = typeof c === 'string' ? { text: c } : (c || {});
            const editable = !(cell.signer || cell.field);
            g += `<td style="padding:2px;">${editable ? `<input type="text" data-wed="${id}" data-f="cell" data-r="${ri}" data-c="${ci}" value="${escapeHtmlLocal(cell.text || '')}" style="${inp}">` : `<span style="font-size:0.72rem; color:var(--text-muted);">${cell.field ? escapeHtmlLocal(cell.field) : '(signer fills in)'}</span>`}</td>`;
          });
          g += '</tr>';
        });
        html += g + '</table></div></div>';
      } else if (b.t === 'signatures') {
        html += `<div class="form-group"><label>Signature block titles</label><div style="display:flex; gap:8px;"><input type="text" data-wed="${id}" data-f="left" value="${escapeHtmlLocal(b.left.title)}" style="${inp}"><input type="text" data-wed="${id}" data-f="right" value="${escapeHtmlLocal(b.right.title)}" style="${inp}"></div></div>`;
      } else if (b.t === 'fields') {
        html += `<p style="font-size:0.78rem; color:var(--text-muted); margin:4px 0;">Fixed lines: ${b.rows.map(r => escapeHtmlLocal(r.label)).join(' · ')} (filled in from "Fill Contract Details")</p>`;
      }
    });
    html += `</div>`;
  });
  body.innerHTML = html;
}

function collectWordingDraft() {
  const d = wordingEditorDraft;
  const t = el('wed_title');
  if (t) d.title = t.value.trim() || d.title;
  document.querySelectorAll('#wordingEditorBody [data-wed]').forEach(node => {
    const [pi, bi] = node.getAttribute('data-wed').split('_').map(Number);
    const b = d.pages[pi].blocks[bi];
    const f = node.getAttribute('data-f');
    if (f === 'text') b.text = node.value;
    else if (f === 'items') b.items = node.value.split('\n').map(x => x.trim()).filter(Boolean);
    else if (f === 'list') {
      b.items = node.value.split('\n').filter(l => l.trim()).map(l => {
        const lead = (l.match(/^ */) || [''])[0].length;
        const t = l.trim();
        const m = /^(\d+\.|[a-zA-Z]\.|[ivxIVX]+\.|\([a-zA-Z0-9]+\)|[a-zA-Z]\)|•)\s+(.*)$/.exec(t);
        return { m: m ? m[1] : '', text: m ? m[2] : t, lvl: Math.min(2, Math.floor(lead / 2)) };
      });
    } else if (f === 'cell') {
      const r = Number(node.getAttribute('data-r')), c = Number(node.getAttribute('data-c'));
      const old = b.rows[r].cells[c];
      b.rows[r].cells[c] = (old && typeof old === 'object') ? Object.assign({}, old, { text: node.value }) : node.value;
    }
    else if (f === 'left') b.left.title = node.value;
    else if (f === 'right') b.right.title = node.value;
  });
  return d;
}

async function renderWordingPdf() {
  collectWordingDraft();
  const logoRes = await fetch('../contracts/revital-logo.png');
  const logoBytes = logoRes.ok ? new Uint8Array(await logoRes.arrayBuffer()) : null;
  return window.ContractRenderer.renderContractPdf(wordingEditorDraft, logoBytes);
}

function openWordingEditor(entry) {
  const panel = el('wordingEditorPanel');
  if (!panel) return;
  wordingEditorEntryId = entry.id;
  wordingEditorDraft = wordingDraftFor(entry);
  const lbl = el('wordingEditorLabel'); if (lbl) lbl.textContent = entry.label;
  setWordingStatus('', false);
  renderWordingEditorForm();
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.matches && t.matches('.edit-wording-btn')) {
    if (isRestrictedUser) return;
    const entry = contractLibrary.find(x => x.id === t.getAttribute('data-id'));
    if (entry) openWordingEditor(entry);
    return;
  }
  if (!wordingEditorDraft) return;
  if (t.matches && t.matches('.wed-add, .wed-del')) {
    e.preventDefault();
    collectWordingDraft();
    const pi = Number(t.getAttribute('data-p')), bi = Number(t.getAttribute('data-b'));
    const blocks = wordingEditorDraft.pages[pi].blocks;
    if (t.classList.contains('wed-add')) blocks.splice(bi + 1, 0, { t: 'para', text: '' });
    else blocks.splice(bi, 1);
    renderWordingEditorForm();
  }
});

if (el('wordingEditorCloseBtn')) el('wordingEditorCloseBtn').addEventListener('click', () => {
  el('wordingEditorPanel').style.display = 'none'; wordingEditorEntryId = null; wordingEditorDraft = null;
});

if (el('wordingEditorPreviewBtn')) el('wordingEditorPreviewBtn').addEventListener('click', async () => {
  try {
    setWordingStatus('Drawing preview...', false);
    const out = await renderWordingPdf();
    const url = URL.createObjectURL(new Blob([out.bytes], { type: 'application/pdf' }));
    window.open(url, '_blank');
    setWordingStatus(out.warnings.length ? out.warnings.join(' ') : 'Preview opened in a new tab.', !!out.warnings.length);
  } catch (err) { console.error(err); setWordingStatus("Couldn't draw the preview: " + err.message, true); }
});

if (el('wordingEditorResetBtn')) el('wordingEditorResetBtn').addEventListener('click', () => {
  const entry = contractLibrary.find(x => x.id === wordingEditorEntryId);
  if (!entry) return;
  if (!confirm('Put the original wording back into the editor? (Nothing is saved until you click Save.)')) return;
  const key = wordingTemplateKeyForEntry(entry);
  wordingEditorDraft = JSON.parse(JSON.stringify(window.ContractRenderer.DEFAULT_TEMPLATES[key]));
  renderWordingEditorForm();
});

if (el('wordingEditorSaveBtn')) el('wordingEditorSaveBtn').addEventListener('click', async () => {
  if (isRestrictedUser) return;
  const entry = contractLibrary.find(x => x.id === wordingEditorEntryId);
  if (!entry) return;
  const btn = el('wordingEditorSaveBtn');
  btn.disabled = true;
  try {
    setWordingStatus('Drawing the contract...', false);
    const out = await renderWordingPdf();
    if (out.warnings.length) throw new Error(out.warnings.join(' ') + ' Shorten the wording and try again.');
    setWordingStatus('Saving...', false);
    const oldKey = entry.r2Key;
    const key = await uploadBytesToR2(out.bytes, entry.filename || (entry.label + '.pdf'));
    entry.r2Key = key;
    entry.uploadedAt = todayStr();
    entry.textTemplate = JSON.parse(JSON.stringify(wordingEditorDraft));
    entry.anchorCode = out.anchorCode || null;
    entry.anchorCounts = out.anchorCounts || null;
    entry.anchorWidths = out.anchorWidths || null;
    // The renderer places every marker itself, so no detection/review step.
    entry.docusignAnchorTags = true;
    entry.revitalAnchors = true;
    entry.needsAnchorReview = false;
    entry.anchorDetection = null;
    const ok = await persistContractLibrary();
    if (!ok) throw new Error('Could not save — try again');
    deleteR2Object(oldKey, entry.label);
    renderContractLibrary();
    populateContractTemplateSelect();
    setWordingStatus(`Saved. "${entry.label}" now uses the new wording, with all DocuSign fields in place.`, false);
  } catch (err) {
    console.error('Wording save failed:', err);
    setWordingStatus("Couldn't save: " + err.message, true);
  } finally {
    btn.disabled = false;
  }
});

// Delegated listeners (not re-bound per render) for the Replace/Delete
// controls, since renderContractLibrary() replaces the whole list's
// innerHTML on every change.
document.addEventListener('change', async (e) => {
  if (!e.target.matches('.replace-contract-input')) return;
  if (isRestrictedUser) return; // defense in depth - this input is hidden for restricted users
  const id = e.target.getAttribute('data-id');
  const file = e.target.files[0];
  if (!file) return;
  const entry = contractLibrary.find(t => t.id === id);
  if (!entry) return;

  setContractLibraryStatus(`Replacing "${entry.label}"...`, false);
  const oldKey = entry.r2Key;
  try {
    const origBytes = new Uint8Array(await file.arrayBuffer());
    let detection = null;
    let uploadBytes = origBytes;
    try {
      detection = await detectClientAnchors(origBytes);
      if (detection) uploadBytes = await bakeAnchorsAtDetection(origBytes, detection);
    } catch (detErr) {
      console.warn('DocuSign anchor auto-detection failed on replace (non-fatal):', detErr);
      detection = null;
      uploadBytes = origBytes;
    }

    // A PDF with hand-baked anchors that auto-detection can't read (image-only
    // text, e.g. the Social Media Growth Agreement) is trusted as-is.
    let preAnchored = null;
    if (!detection) {
      try {
        const found = await scanExistingAnchors(origBytes);
        if (found.client) preAnchored = found;
      } catch (scanErr) { console.warn('Existing-anchor scan failed (non-fatal):', scanErr); }
    }

    const key = await uploadBytesToR2(uploadBytes, file.name);
    entry.r2Key = key;
    entry.filename = file.name;
    entry.uploadedAt = todayStr();
    // The old file's DocuSign approval doesn't carry over to a
    // different file - re-detect and require review again.
    entry.docusignAnchorTags = !!preAnchored;
    entry.revitalAnchors = !!(preAnchored && preAnchored.revital);
    entry.needsAnchorReview = !!detection;
    entry.anchorDetection = detection || null;
    const ok = await persistContractLibrary();
    if (!ok) throw new Error('Could not save — try again');
    deleteR2Object(oldKey, entry.label);
    renderContractLibrary();
    populateContractTemplateSelect();
    setContractLibraryStatus(
      detection
        ? `Replaced "${entry.label}" — DocuSign signature/date lines auto-detected. Click Review to confirm placement before it's sendable via DocuSign.`
        : preAnchored
        ? `Replaced "${entry.label}" — its DocuSign signature anchors were already in the file, so it's enabled for DocuSign${preAnchored.revital ? ' with Revital countersigning' : ''}.`
        : `Replaced "${entry.label}". Couldn't auto-detect signature lines for DocuSign this time — it's a flat PDF only for now.`,
      false
    );
  } catch (err) {
    console.error('Contract replace failed:', err);
    setContractLibraryStatus("Couldn't replace: " + err.message, true);
  } finally {
    e.target.value = '';
  }
});

document.addEventListener('click', async (e) => {
  if (!e.target.matches('.delete-contract-btn')) return;
  if (isRestrictedUser) return; // defense in depth - this button is hidden for restricted users
  const id = e.target.getAttribute('data-id');
  const entry = contractLibrary.find(t => t.id === id);
  if (!entry) return;
  if (!confirm(`Delete "${entry.label}"? This can't be undone.`)) return;

  const previous = contractLibrary;
  contractLibrary = contractLibrary.filter(t => t.id !== id);
  const ok = await persistContractLibrary();
  if (!ok) { contractLibrary = previous; return; }
  deleteR2Object(entry.r2Key, entry.label);
  renderContractLibrary();
  populateContractTemplateSelect();
});

/* ── Anchor review panel ──
   Renders the detected page (via pdf.js, straight from the actual
   uploaded/tagged file in R2) with a marker circle at exactly the
   coordinates the invisible [[SIG_CLIENT]]/[[DATE_CLIENT]] tags were
   placed - a human can then confirm or reject the auto-detection before
   it becomes usable in Send Contract's DocuSign flow. */

const anchorReviewPanel = el('anchorReviewPanel');
const anchorReviewLabel = el('anchorReviewLabel');
const anchorReviewCanvasWrap = el('anchorReviewCanvasWrap');
const anchorReviewCloseBtn = el('anchorReviewCloseBtn');
const anchorReviewApproveBtn = el('anchorReviewApproveBtn');
const anchorReviewRejectBtn = el('anchorReviewRejectBtn');
const anchorReviewStatus = el('anchorReviewStatus');
let currentAnchorReviewId = null;

if (anchorReviewCloseBtn) {
  anchorReviewCloseBtn.addEventListener('click', () => {
    if (anchorReviewPanel) anchorReviewPanel.style.display = 'none';
    currentAnchorReviewId = null;
  });
}

// Renders ONE mini-preview per detected Client signature location, since
// a document (e.g. one with a separate Appendix acknowledgment page) can
// need the Client to sign in more than one spot - approving here approves
// the whole set together, since DocuSign will place a tab at every one
// of them from the same anchor string.
async function openAnchorReview(entry) {
  currentAnchorReviewId = entry.id;
  if (anchorReviewLabel) anchorReviewLabel.textContent = entry.label;
  if (anchorReviewStatus) anchorReviewStatus.textContent = '';
  if (anchorReviewPanel) {
    anchorReviewPanel.style.display = 'block';
    anchorReviewPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  if (anchorReviewApproveBtn) { anchorReviewApproveBtn.disabled = true; anchorReviewApproveBtn.textContent = 'Loading preview...'; }
  if (anchorReviewRejectBtn) anchorReviewRejectBtn.disabled = true;
  if (anchorReviewCanvasWrap) anchorReviewCanvasWrap.innerHTML = '';

  try {
    const detections = normalizeAnchorDetections(entry.anchorDetection);
    if (!detections.length) throw new Error('No detection data saved for this document.');

    const res = await fetch('/api/contracts/' + encodeURIComponent(entry.r2Key));
    if (!res.ok) throw new Error(`Couldn't load the file (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());

    ensurePdfjsWorker();
    const lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
    const doc = await lib.getDocument({ data: bytes }).promise;

    for (let i = 0; i < detections.length; i++) {
      const detection = detections[i];
      const page = await doc.getPage(detection.page + 1);
      const scale = 1.4;
      const viewport = page.getViewport({ scale });

      const block = document.createElement('div');
      if (detections.length > 1) {
        const heading = document.createElement('p');
        heading.style.cssText = 'font-size:0.78rem; font-weight:600; margin: 10px 0 4px;';
        heading.textContent = `Signature location ${i + 1} of ${detections.length} (page ${detection.page + 1})`;
        block.appendChild(heading);
      }
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      block.appendChild(canvas);
      anchorReviewCanvasWrap.appendChild(block);

      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;

      // detection.sigX/sigY/dateX/dateY are unscaled PDF points
      // (bottom-left origin) - convert to this canvas's pixel space
      // (top-left origin, scaled) to draw the markers in the right spot.
      const toCanvas = (x, y) => ({ cx: x * scale, cy: viewport.height - (y * scale) });
      const sigPt = toCanvas(detection.sigX, detection.sigY);
      const datePt = toCanvas(detection.dateX, detection.dateY);

      const drawMarker = (pt, color) => {
        ctx.lineWidth = 3;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 10, 0, Math.PI * 2);
        ctx.stroke();
      };
      drawMarker(sigPt, '#f68d5f');
      drawMarker(datePt, '#6366f1');
      // Green = Revital's countersign signature/date (when detected).
      if (detection.revSigX != null) {
        drawMarker(toCanvas(detection.revSigX, detection.revSigY), '#22c55e');
        drawMarker(toCanvas(detection.revDateX, detection.revDateY), '#22c55e');
      }
    }

    if (anchorReviewApproveBtn) { anchorReviewApproveBtn.disabled = false; anchorReviewApproveBtn.textContent = 'Looks correct — enable for DocuSign'; }
    if (anchorReviewRejectBtn) anchorReviewRejectBtn.disabled = false;
  } catch (e) {
    console.error('Could not render the anchor review preview:', e);
    if (anchorReviewStatus) {
      anchorReviewStatus.textContent = "Couldn't load the preview: " + e.message;
      anchorReviewStatus.style.color = 'var(--color-error, #f68d5f)';
    }
    if (anchorReviewRejectBtn) anchorReviewRejectBtn.disabled = false;
  }
}

document.addEventListener('click', (e) => {
  if (!e.target.matches('.review-anchor-btn')) return;
  if (isRestrictedUser) return; // defense in depth - this button is hidden for restricted users
  const id = e.target.getAttribute('data-id');
  const entry = contractLibrary.find(t => t.id === id);
  if (!entry) return;
  openAnchorReview(entry);
});

if (anchorReviewApproveBtn) {
  anchorReviewApproveBtn.addEventListener('click', async () => {
    if (!currentAnchorReviewId) return;
    const entry = contractLibrary.find(t => t.id === currentAnchorReviewId);
    if (!entry) return;
    anchorReviewApproveBtn.disabled = true;
    if (anchorReviewRejectBtn) anchorReviewRejectBtn.disabled = true;
    try {
      entry.docusignAnchorTags = true;
      entry.needsAnchorReview = false;
      entry.revitalAnchors = normalizeAnchorDetections(entry.anchorDetection).some(d => d && d.revSigX != null);
      const ok = await persistContractLibrary();
      if (!ok) throw new Error('Could not save — try again');
      renderContractLibrary();
      populateContractTemplateSelect();
      if (anchorReviewPanel) anchorReviewPanel.style.display = 'none';
      currentAnchorReviewId = null;
      setContractLibraryStatus(`"${entry.label}" is now enabled for DocuSign.`, false);
    } catch (err) {
      entry.docusignAnchorTags = false;
      entry.needsAnchorReview = true;
      if (anchorReviewStatus) {
        anchorReviewStatus.textContent = "Couldn't save: " + err.message;
        anchorReviewStatus.style.color = 'var(--color-error, #f68d5f)';
      }
    } finally {
      anchorReviewApproveBtn.disabled = false;
      if (anchorReviewRejectBtn) anchorReviewRejectBtn.disabled = false;
    }
  });
}

if (anchorReviewRejectBtn) {
  anchorReviewRejectBtn.addEventListener('click', async () => {
    if (!currentAnchorReviewId) return;
    const entry = contractLibrary.find(t => t.id === currentAnchorReviewId);
    if (!entry) return;
    if (anchorReviewApproveBtn) anchorReviewApproveBtn.disabled = true;
    anchorReviewRejectBtn.disabled = true;
    try {
      // The invisible tags stay baked into the file either way (they're
      // harmless), but with needsAnchorReview/docusignAnchorTags both
      // false the document just behaves as a normal flat-PDF-only
      // attachment going forward - the Review button won't show again.
      entry.needsAnchorReview = false;
      entry.docusignAnchorTags = false;
      entry.revitalAnchors = false;
      const ok = await persistContractLibrary();
      if (!ok) throw new Error('Could not save — try again');
      renderContractLibrary();
      populateContractTemplateSelect();
      if (anchorReviewPanel) anchorReviewPanel.style.display = 'none';
      currentAnchorReviewId = null;
      setContractLibraryStatus(`"${entry.label}" kept as a flat PDF only (not DocuSign-enabled).`, false);
    } catch (err) {
      entry.needsAnchorReview = true;
      if (anchorReviewStatus) {
        anchorReviewStatus.textContent = "Couldn't save: " + err.message;
        anchorReviewStatus.style.color = 'var(--color-error, #f68d5f)';
      }
    } finally {
      if (anchorReviewApproveBtn) anchorReviewApproveBtn.disabled = false;
      anchorReviewRejectBtn.disabled = false;
    }
  });
}

function resolveSelectedContractTemplate(value) {
  if (!value) return null;
  if (value.startsWith('builtin:')) {
    const t = CONTRACT_TEMPLATES.find(x => x.id === value.slice('builtin:'.length));
    if (!t) return null;
    return {
      label: t.label,
      filename: t.file,
      fetchUrl: '../contracts/' + encodeURIComponent(t.file),
      docusignTemplateId: t.docusignTemplateId || null,
      docusignRoleName: t.docusignRoleName || null,
      docusignAnchorTags: !!t.docusignAnchorTags,
      revitalAnchors: false
    };
  }
  if (value.startsWith('uploaded:')) {
    const t = contractLibrary.find(x => x.id === value.slice('uploaded:'.length));
    if (!t) return null;
    return {
      label: t.label,
      filename: t.filename || (t.label + '.pdf'),
      fetchUrl: '/api/contracts/' + encodeURIComponent(t.r2Key),
      // Most uploaded documents are arbitrary PDFs with no guaranteed
      // anchor text, so this defaults to false/null - but a handful
      // (the 6 migrated from the old hardcoded list, see the
      // Firestore agency/contractTemplates doc) carry this metadata
      // from when they were uploaded, preserving both the Docusign
      // combined-envelope eligibility and MSA's solo Template send.
      docusignAnchorTags: !!t.docusignAnchorTags,
      revitalAnchors: !!t.revitalAnchors,
      anchorCode: t.anchorCode || null,
      anchorCounts: t.anchorCounts || null,
      anchorWidths: t.anchorWidths || null,
      docusignTemplateId: t.docusignTemplateId || null,
      docusignRoleName: t.docusignRoleName || null
    };
  }
  return null;
}

/* ── Contract fill-in-the-blank fields (Client Name, Effective Date, fees,
   etc) ──
   Each of the 5 anchor-eligible built-in contracts (everything except the
   MSA's solo-Template send) has an invisible "[[TOKEN_NAME]]" anchor baked
   in next to its blank lines - same technique as [[SIG_CLIENT]]/
   [[DATE_CLIENT]]. This schema drives the "Fill Contract Details" panel
   shown before a Docusign send, and the resulting values are passed as
   fieldValues to /api/docusign/send-envelope, which turns them into
   textTabs (see handleDocusignSendEnvelope in _worker.js). Anchors that
   aren't present in whichever document(s) are actually being sent are
   silently ignored by Docusign, so one merged field list safely covers a
   combined send of several contract types at once. */
// Auto SOW reference: SOW-<client initials>-YYYYMMDD, e.g. SOW-HT-20261230.
function sowRefFor(record) {
  const name = (record && record.clientName) || '';
  const initials = name.split(/[^A-Za-z0-9]+/).filter(w => w && !/^(the|and|of|llc|inc)$/i.test(w)).map(w => w[0]).join('').toUpperCase().slice(0, 4) || 'CL';
  return 'SOW-' + initials + '-' + todayStr().replace(/-/g, '');
}

const CONTRACT_FIELD_SCHEMA = {
  'Creative Services Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'CLIENT_ADDRESS', label: 'Client Address', default: () => '' },
    { token: 'REVISION_WINDOW_HOURS', label: 'Revision Window (hours)', default: () => '' },
    { token: 'PROJECT_FEE', label: 'Project Fee ($)', default: () => '' },
    { token: 'DEPOSIT', label: 'Deposit ($)', default: () => '' },
    { token: 'BALANCE', label: 'Balance ($)', default: () => '' },
    { token: 'RUSH_FEE', label: 'Rush Fee ($)', default: () => '' },
    { token: 'KILL_FEE', label: 'Kill Fee ($)', default: () => '' },
    { token: 'REVISION_ROUNDS_INCLUDED', label: 'Revision Rounds Included', default: () => '' },
    { token: 'ADDITIONAL_REVISION_RATE', label: 'Additional Revision Rate ($/hour)', default: () => '' },
    { token: 'USAGE_RIGHTS', label: 'Usage Rights Description', default: () => '' }
  ],
  'Independent Contractor Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CONTRACTOR_NAME', label: 'Contractor Name', default: (r) => r && r.clientName },
    { token: 'CONTRACTOR_ADDRESS', label: 'Contractor Address', default: () => '' },
    { token: 'RATE', label: 'Rate ($)', default: () => '' },
    { token: 'INVOICE_DUE_DAY', label: 'Invoice Due Day of Month', default: () => '' },
    { token: 'NONCOMPETE_MONTHS', label: 'Non-Compete Period (months)', default: () => '' },
    { token: 'TERMINATION_NOTICE_DAYS', label: 'Termination Notice (days)', default: () => '' }
  ],
  'Master Service Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'CLIENT_ADDRESS', label: 'Client Address', default: () => '' }
  ],
  'NDA - Independent Contract - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'PARTY_B_NAME', label: 'Other Party Name', default: (r) => r && r.clientName },
    { token: 'PARTY_B_ADDRESS', label: 'Other Party Address', default: () => '' },
    { token: 'JURISDICTION_COUNTY', label: 'Jurisdiction (Parish/County)', default: () => '' }
  ],
  'NDA - Tied To MSA - Revital Productions.pdf': [
    { token: 'MSA_DATE', label: 'MSA Date', default: () => '' },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'PARTY_B_NAME', label: 'Other Party Name', default: (r) => r && r.clientName },
    { token: 'PARTY_B_ADDRESS', label: 'Other Party Address', default: () => '' },
    { token: 'JURISDICTION_COUNTY', label: 'Jurisdiction (Parish/County)', default: () => '' }
  ],
  // Added Dec 2026: logo + fill-in markers baked into these library PDFs.
  'Early Termination Agreement - Revital Productions.pdf': [
    { token: 'AGREEMENT_DATE', label: 'Agreement Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Company', default: (r) => r && r.clientName },
    { token: 'ORIGINAL_SOW_DATE', label: 'Original SOW Date', default: () => '' },
    { token: 'SOW_REFERENCE', label: 'SOW Reference #', default: () => '' },
    { token: 'ORIGINAL_END_DATE', label: 'Original End Date', default: () => '' },
    { token: 'TERMINATION_DATE', label: 'Early Termination Date', default: () => '' },
    { token: 'MONTHS_EARLY', label: 'Months Before Original End Date', default: () => '' },
    { token: 'PAYMENT_DAYS', label: 'Pay Total Within (days)', default: () => '' },
    { token: 'HANDOFF_DATE', label: 'Platform Access Handoff Complete By', default: () => '' },
    { token: 'ASSET_DELIVERY_DATE', label: 'Asset Delivery Complete By', default: () => '' },
    { token: 'ET_DELIV_1', label: 'Will be completed, row 1: Deliverable', default: () => '' },
    { token: 'ET_STATUS_1', label: 'Will be completed, row 1: Status', default: () => '' },
    { token: 'ET_DELDATE_1', label: 'Will be completed, row 1: Delivery Date', default: () => '' },
    { token: 'ET_DELIV_2', label: 'Will be completed, row 2: Deliverable', default: () => '' },
    { token: 'ET_STATUS_2', label: 'Will be completed, row 2: Status', default: () => '' },
    { token: 'ET_DELDATE_2', label: 'Will be completed, row 2: Delivery Date', default: () => '' },
    { token: 'ET_NOT_DELIV_1', label: 'Will NOT be completed, row 1: Deliverable', default: () => '' },
    { token: 'ET_REASON_1', label: 'Will NOT be completed, row 1: Reason', default: () => '' },
    { token: 'ET_NOT_DELIV_2', label: 'Will NOT be completed, row 2: Deliverable', default: () => '' },
    { token: 'ET_REASON_2', label: 'Will NOT be completed, row 2: Reason', default: () => '' },
    { token: 'ET_FEES_OWED', label: 'Fees Owed Through Termination Date ($)', default: () => '' },
    { token: 'ET_TERM_FEE', label: 'Early Termination Fee ($)', default: () => '' },
    { token: 'ET_CREDITS', label: 'Credits or Adjustments ($)', default: () => '' },
    { token: 'ET_TOTAL_DUE', label: 'Total Amount Due from Client ($)', default: () => '' }
  ],
  'White-Label & Agency Partner Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'PARTNER_NAME', label: 'Partner Name', default: (r) => r && r.clientName },
    { token: 'PARTNER_ADDRESS', label: 'Partner Address', default: () => '' },
    { token: 'WHITE_LABEL_PERCENT', label: 'White-Label Rate (% below retail)', default: () => '' },
    { token: 'REFERRAL_PERCENT', label: 'Referral Fee (%)', default: () => '' },
    { token: 'REFERRAL_MONTHS', label: 'Referral Fee Applies To (first __ months)', default: () => '' },
    { token: 'NET_DAYS', label: 'Payment Terms: Net (days)', default: () => '' },
    { token: 'PAYOUT_DAYS', label: 'Referral Payout Within (days)', default: () => '' },
    { token: 'TERM_MONTHS', label: 'Initial Term (months)', default: () => '' },
    { token: 'NOTICE_DAYS', label: 'Termination Notice (days)', default: () => '' }
  ],
  'Advertising Account Authorization - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'CLIENT_ADDRESS', label: 'Client Address', default: () => '' },
    { token: 'MONTHLY_AD_SPEND', label: 'Total Approved Monthly Ad Spend ($)', default: () => '' },
    { token: 'SPEND_THRESHOLD', label: 'Spend Increase Threshold ($)', default: () => '' },
    { token: 'CEASE_DAYS', label: 'Revocation: Cease Activity Within (days)', default: () => '' }
  ],
  'Contract Renewal Agreement - Revital Productions.pdf': [
    { token: 'AGREEMENT_DATE', label: 'Agreement Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Company', default: (r) => r && r.clientName },
    { token: 'ORIGINAL_SOW_DATE', label: 'Original SOW Date', default: () => '' },
    { token: 'SOW_REFERENCE', label: 'SOW Reference #', default: () => '' },
    { token: 'RENEWAL_START', label: 'Renewal Start Date', default: () => '' },
    { token: 'RENEWAL_END', label: 'Renewal End Date', default: () => '' },
    { token: 'RENEWAL_TERM', label: 'Renewal Term', default: () => '' },
    { token: 'MONTHLY_FEE', label: 'Monthly Fee Unchanged ($)', default: () => '' },
    { token: 'NEW_PRICING_DATE', label: 'Effective Date of New Pricing', default: () => '' },
    { token: 'RENEW_CHANGE', label: 'Changes table: Change', default: () => '' },
    { token: 'RENEW_ORIGINAL', label: 'Changes table: Original', default: () => '' },
    { token: 'RENEW_RENEWED', label: 'Changes table: Renewed', default: () => '' },
    { token: 'RENEW_SERVICE', label: 'Fees table: Service', default: () => '' },
    { token: 'RENEW_FEE_ORIG', label: 'Fees table: Original Fee ($)', default: () => '' },
    { token: 'RENEW_FEE_NEW', label: 'Fees table: Renewed Fee ($)', default: () => '' },
    { token: 'RENEW_TOTAL_ORIG', label: 'Fees table: Total Original ($)', default: () => '' },
    { token: 'RENEW_TOTAL_NEW', label: 'Fees table: Total Renewed ($)', default: () => '' }
  ],
  'Statement of Work (Long Term) - Revital Productions.pdf': [
    { token: 'SOW_DATE', label: 'SOW Date', default: () => todayStr() },
    { token: 'SOW_REFERENCE', label: 'SOW Reference # (auto - edit if needed)', default: (r) => sowRefFor(r) },
    { token: 'PROPOSAL_REFERENCE', label: 'Proposal Reference', default: () => '' },
    { token: 'PROPOSAL_DATE', label: 'Proposal Date', default: () => '' },
    { token: 'START_DATE', label: 'Contract Start Date', default: () => '' },
    { token: 'END_DATE', label: 'Contract End Date', default: () => '' },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'MONTHLY_RETAINER', label: 'Monthly Retainer ($)', default: () => '' },
    { token: 'SETUP_FEE', label: 'One-Time Setup Fee ($)', default: () => '' },
    { token: 'PARISH', label: 'Governing Parish (Louisiana)', default: () => '' }
  ],
  'Statement of Work (Short Term) - Revital Productions.pdf': [
    { token: 'SOW_DATE', label: 'SOW Date', default: () => todayStr() },
    { token: 'SOW_REFERENCE', label: 'SOW # (auto - edit if needed)', default: (r) => sowRefFor(r) },
    { token: 'PROPOSAL_DATE', label: 'Proposal Date', default: () => '' },
    { token: 'START_DATE', label: 'Start Date', default: () => '' },
    { token: 'MONTHLY_RETAINER', label: 'Monthly Retainer ($)', default: () => '' },
    { token: 'SETUP_FEE', label: 'One-Time Setup Fee ($)', default: () => '' },
    { token: 'PARISH', label: 'Dispute Parish', default: () => '' }
  ],
  'Non-Solicitation Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'INDIVIDUAL_NAME', label: 'Individual Name', default: (r) => r && r.clientName },
    { token: 'INDIVIDUAL_ADDRESS', label: 'Individual Address', default: () => '' },
    { token: 'NONSOLICIT_MONTHS', label: 'Non-Solicit Period After Termination (months)', default: () => '' }
  ],
  'Social Media Growth Agreement - Trial (1 Month) - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'CLIENT_ADDRESS', label: 'Client Address', default: () => '' },
    { token: 'FIRST_PAYMENT_DATE', label: 'Payment Due Date', default: () => '' },
    { token: 'LATE_FEE', label: 'Late Fee ($)', default: () => '' },
    { token: 'START_DATE', label: 'Trial Start Date', default: () => todayStr() },
    { token: 'END_DATE', label: 'Trial End Date', default: () => '' }
  ],
  // Header date fields at the top right of the Model & Property Release.
  // Both are pre-filled (today / one year out) and editable in the panel.
  'Model & Property Release - Revital Productions.pdf': [
    { token: 'RELEASE_DATE', label: 'Release Date (top of form)', default: () => todayStr() },
    { token: 'PROJECT_NAME', label: 'Project Name', default: () => '' },
    { token: 'RELEASE_CLIENT', label: 'Client (top of form)', default: (r) => r && r.clientName },
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'EXPIRATION_DATE', label: 'Expiration Date', default: () => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return toDateOnly(d).toISOString().slice(0, 10); } }
  ],
  // Note: this PDF's body text is flattened images (no real text layer),
  // unlike the other 5 - its anchors were positioned via OCR estimation
  // rather than exact text coordinates, so double-check placement with a
  // test send before relying on it for a real client.
  'Social Media Growth Agreement - Revital Productions.pdf': [
    { token: 'EFFECTIVE_DATE', label: 'Effective Date', default: () => todayStr() },
    { token: 'CLIENT_NAME', label: 'Client Name', default: (r) => r && r.clientName },
    { token: 'CLIENT_ADDRESS', label: 'Client Address', default: () => '' },
    { token: 'FIRST_PAYMENT_DATE', label: 'First Payment Due Date', default: () => '' },
    { token: 'LATE_FEE', label: 'Late Fee ($)', default: () => '' },
    { token: 'TERM_END_DATE', label: 'Term End Date (3 months from start)', default: () => '' }
  ]
};

function getContractFieldTokensForFilename(filename) {
  if (!filename) return [];
  if (CONTRACT_FIELD_SCHEMA[filename]) return CONTRACT_FIELD_SCHEMA[filename];
  // Fallback keyword match, in case a library entry was re-labeled/renamed
  // on upload and no longer matches the original filename exactly. Ordered
  // most-specific-first since "NDA - Tied To MSA" would otherwise also
  // match the plain NDA and Master Service checks below.
  const f = filename.toLowerCase();
  if (f.includes('early termination')) return CONTRACT_FIELD_SCHEMA['Early Termination Agreement - Revital Productions.pdf'];
  if (f.includes('white-label')) return CONTRACT_FIELD_SCHEMA['White-Label & Agency Partner Agreement - Revital Productions.pdf'];
  if (f.includes('advertising account')) return CONTRACT_FIELD_SCHEMA['Advertising Account Authorization - Revital Productions.pdf'];
  if (f.includes('contract renewal')) return CONTRACT_FIELD_SCHEMA['Contract Renewal Agreement - Revital Productions.pdf'];
  if (f.includes('statement of work') && f.includes('long')) return CONTRACT_FIELD_SCHEMA['Statement of Work (Long Term) - Revital Productions.pdf'];
  if (f.includes('statement of work') && f.includes('short')) return CONTRACT_FIELD_SCHEMA['Statement of Work (Short Term) - Revital Productions.pdf'];
  if (f.includes('non-solicitation') || f.includes('non solicitation')) return CONTRACT_FIELD_SCHEMA['Non-Solicitation Agreement - Revital Productions.pdf'];
  if (f.includes('model') && f.includes('property release')) return CONTRACT_FIELD_SCHEMA['Model & Property Release - Revital Productions.pdf'];
  if (f.includes('social media growth') && f.includes('trial')) return CONTRACT_FIELD_SCHEMA['Social Media Growth Agreement - Trial (1 Month) - Revital Productions.pdf'];
  if (f.includes('social media growth')) return CONTRACT_FIELD_SCHEMA['Social Media Growth Agreement - Revital Productions.pdf'];
  if (f.includes('tied to msa') || (f.includes('nda') && f.includes('msa'))) return CONTRACT_FIELD_SCHEMA['NDA - Tied To MSA - Revital Productions.pdf'];
  if (f.includes('nda') || f.includes('non-disclosure') || f.includes('non disclosure')) return CONTRACT_FIELD_SCHEMA['NDA - Independent Contract - Revital Productions.pdf'];
  if (f.includes('independent contractor')) return CONTRACT_FIELD_SCHEMA['Independent Contractor Agreement - Revital Productions.pdf'];
  if (f.includes('master service')) return CONTRACT_FIELD_SCHEMA['Master Service Agreement - Revital Productions.pdf'];
  if (f.includes('creative services')) return CONTRACT_FIELD_SCHEMA['Creative Services Agreement - Revital Productions.pdf'];
  return [];
}

function getMergedContractFields(templates) {
  const seen = new Map();
  templates.forEach(t => {
    getContractFieldTokensForFilename(t.filename).forEach(f => {
      if (!seen.has(f.token)) seen.set(f.token, f);
    });
  });
  return Array.from(seen.values());
}

// Records here are tracked by free-text client name (see header comment -
// a contract often goes out before someone is a full Client Workspace),
// so look up the matching Client Workspace case-insensitively/trimmed
// rather than a direct bracket lookup, same as Change Order Generator.
function findClientRecordByName(name) {
  if (!isEmbedded || typeof window.parent.getAllClients !== 'function') return null;
  let clients = {};
  try { clients = window.parent.getAllClients() || {}; } catch (e) { return null; }
  const target = (name || '').trim().toLowerCase();
  const key = Object.keys(clients).find(k => k.trim().toLowerCase() === target);
  return key ? clients[key] : null;
}

async function fetchPdfAsBase64(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load ${url} (${res.status})`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('Failed to read PDF'));
    reader.readAsDataURL(blob);
  });
}

const sendContractPanel = el('sendContractPanel');
const sendContractTemplateList = el('sendContractTemplateList');
const sendContractRecipientNameGroup = el('sendContractRecipientNameGroup');
const sendContractRecipientName = el('sendContractRecipientName');
const sendContractTo = el('sendContractTo');
const sendContractSubject = el('sendContractSubject');
const sendContractBody = el('sendContractBody');
const sendContractOpenBtn = el('sendContractOpenBtn');
const sendContractGmailBtn = el('sendContractGmailBtn');
const sendContractCopyBtn = el('sendContractCopyBtn');
const sendContractSendBtn = el('sendContractSendBtn');
const sendContractDocusignBtn = el('sendContractDocusignBtn');
const sendContractDocusignLiveToggleWrap = el('sendContractDocusignLiveToggleWrap');
const sendContractDocusignLiveToggle = el('sendContractDocusignLiveToggle');
const sendContractDocusignModeNote = el('sendContractDocusignModeNote');
if (sendContractDocusignLiveToggle && sendContractDocusignModeNote) {
  const syncDocusignModeNote = () => {
    sendContractDocusignModeNote.textContent = sendContractDocusignLiveToggle.checked
      ? 'LIVE - legally binding'
      : 'TEST MODE (sandbox) - tick Live for real contracts';
    sendContractDocusignModeNote.style.color = sendContractDocusignLiveToggle.checked ? '#1e7e34' : '#c0392b';
  };
  sendContractDocusignLiveToggle.addEventListener('change', syncDocusignModeNote);
  syncDocusignModeNote();
}
const sendContractStatus = el('sendContractStatus');
const sendContractCloseBtn = el('sendContractCloseBtn');

// Reads whichever checkboxes are currently ticked in the contract
// checklist and resolves each into a full template object (built-in or
// uploaded) - this is what lets more than one document be attached to a
// single send, instead of only ever picking one from a dropdown.
function getSelectedContractTemplates() {
  if (!sendContractTemplateList) return [];
  return Array.from(sendContractTemplateList.querySelectorAll('.contract-attach-checkbox:checked'))
    .map(cb => resolveSelectedContractTemplate(cb.value))
    .filter(Boolean);
}

// Two ways the Docusign button can become available:
//  1) MSA checked alone - uses its real Docusign Template (proven, unchanged
//     since it first shipped).
//  2) Any checked document(s) that all have anchor tags baked in - combined
//     into one envelope via the anchor-tag path (see _worker.js). Uploaded
//     library documents never have guaranteed anchor tags, so mixing one in
//     disqualifies the whole selection and hides the button (flat-PDF email
//     attachment is still available for those either way).
// The MSA used to go out only through its DocuSign Template (fixed fields,
// no signer fill-ins or Revital countersign). Once a library copy carries
// anchor tags (i.e. it was replaced with the new PDF and approved), it is
// sent like every other document instead, so it gets the fill-in panel,
// signer fields and Revital countersign. The Template path stays as the
// fallback for a copy that isn't anchor-enabled yet.
function isSoloTemplateSend(templates) {
  return templates.length === 1
    && !!(templates[0].docusignTemplateId && templates[0].docusignRoleName)
    && !templates[0].docusignAnchorTags;
}

function updateDocusignButtonVisibility() {
  if (!sendContractDocusignBtn) return;
  const templates = getSelectedContractTemplates();
  const soloMsa = isSoloTemplateSend(templates);
  const allAnchorEligible = templates.length > 0 && templates.every(t => t.docusignAnchorTags);
  const hasDocusign = soloMsa || allAnchorEligible;
  sendContractDocusignBtn.style.display = hasDocusign ? 'flex' : 'none';
  sendContractDocusignBtn.disabled = false;
  sendContractDocusignBtn.textContent = 'Send for E-Signature (DocuSign)';
  if (sendContractDocusignLiveToggleWrap) {
    sendContractDocusignLiveToggleWrap.style.display = hasDocusign ? 'inline-flex' : 'none';
  }
}

let currentContractContext = null; // { record, from }

function contractChecklistRowHtml(value, label, selectedValues) {
  const checked = selectedValues.has(value) ? ' checked' : '';
  return `<label class="contract-attach-row"><input type="checkbox" class="contract-attach-checkbox" value="${value}"${checked}><span>${escapeHtmlLocal(label)}</span></label>`;
}

function populateContractTemplateChecklist(defaultSelectedValues) {
  if (!sendContractTemplateList) return;
  const selectedValues = new Set(defaultSelectedValues || []);
  // CONTRACT_TEMPLATES is intentionally empty now (see its declaration
  // above) - every template, including the original 6, lives in
  // contractLibrary. Kept as a no-op map so nothing breaks if it's ever
  // reintroduced for a one-off case.
  const clientLibrary = contractLibrary.filter(t => !isContractorDoc(t));
  const builtIn = CONTRACT_TEMPLATES.map(t => contractChecklistRowHtml(`builtin:${t.id}`, t.label, selectedValues)).join('');
  const uploaded = clientLibrary.map(t => contractChecklistRowHtml(`uploaded:${t.id}`, t.label, selectedValues)).join('');
  if (!clientLibrary.length && !CONTRACT_TEMPLATES.length) {
    sendContractTemplateList.innerHTML = '<div class="contract-attach-group-label">No contract templates yet - add one in the Contract Template Library above.</div>';
    return;
  }
  sendContractTemplateList.innerHTML =
    (CONTRACT_TEMPLATES.length ? `<div class="contract-attach-group-label">Built-in Templates</div>${builtIn}` : '') +
    (clientLibrary.length ? `<div class="contract-attach-group-label">Contract Templates</div>${uploaded}` : '');
}

// Re-renders the checklist (e.g. after an upload/replace/delete in the
// Contract Template Library changes what's available) without losing
// whatever the user already had checked in an open Send Contract panel.
function populateContractTemplateSelect() {
  const stillCheckedValues = sendContractTemplateList
    ? Array.from(sendContractTemplateList.querySelectorAll('.contract-attach-checkbox:checked')).map(cb => cb.value)
    : [];
  populateContractTemplateChecklist(stillCheckedValues);
}

function refreshSendContractMailto() {
  if (!sendContractTo) return;
  if (sendContractOpenBtn) {
    sendContractOpenBtn.href = `mailto:${encodeURIComponent(sendContractTo.value)}?subject=${encodeURIComponent(sendContractSubject.value)}&body=${encodeURIComponent(sendContractBody.value)}`;
  }
  if (sendContractGmailBtn) {
    // Gmail's web compose URL - opens the Gmail web app (or the Gmail
    // app, if it's set as the OS/browser handler for these links) with
    // the To/Subject/Body pre-filled, instead of whatever the OS default
    // mail app happens to be. Like mailto, this can't pre-attach the PDF -
    // that still has to be attached manually, or sent via the "Send with
    // PDF attached" button instead.
    const params = new URLSearchParams({
      view: 'cm',
      fs: '1',
      to: sendContractTo.value,
      su: sendContractSubject.value,
      body: sendContractBody.value,
    });
    sendContractGmailBtn.href = `https://mail.google.com/mail/?${params.toString()}`;
  }
}

if (sendContractCloseBtn) {
  sendContractCloseBtn.addEventListener('click', () => {
    if (sendContractPanel) sendContractPanel.style.display = 'none';
  });
}

[sendContractTo, sendContractSubject, sendContractBody].forEach(elx => {
  if (elx) elx.addEventListener('input', refreshSendContractMailto);
});

if (sendContractCopyBtn) {
  sendContractCopyBtn.addEventListener('click', async () => {
    const text = `To: ${sendContractTo.value}\nSubject: ${sendContractSubject.value}\n\n${sendContractBody.value}`;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        sendContractBody.select();
        document.execCommand('copy');
      }
      const original = sendContractCopyBtn.textContent;
      sendContractCopyBtn.textContent = 'Copied!';
      setTimeout(() => { sendContractCopyBtn.textContent = original; }, 2000);
    } catch (err) {
      console.error('Failed to copy contract email', err);
      alert('Failed to copy. Please manually select and copy the text.');
    }
  });
}

// contractLabels may be a single string (back-compat) or an array - an
// array of more than one produces "X, Y and Z" phrasing plus "is"/"are"
// agreement, since Send Contract can now attach multiple documents at once.
async function buildContractEmailText(clientName, contactName, contractLabels, amName) {
  const labels = Array.isArray(contractLabels) ? contractLabels : [contractLabels];
  const isPlural = labels.length > 1;
  const docPhrase = labels.length <= 1
    ? (labels[0] || '')
    : labels.slice(0, -1).join(', ') + ' and ' + labels[labels.length - 1];

  let subject = `Your Contract${isPlural ? 's' : ''} with Revital Productions — ${clientName}`;
  let body = `Hi ${(contactName || clientName).split(' ')[0]},\n\nAttached ${isPlural ? 'are' : 'is'} your ${docPhrase} for ${clientName} — please review, sign, and return at your earliest convenience.\n\nIf anything in the agreement needs clarifying, just reply here and I'm happy to walk through it.\n\nThanks,\n${amName || 'The Revital Productions team'}`;

  if (isEmbedded && window.parent.fetchEmailTemplateById && window.parent.fillTemplateVars && window.parent.templateHtmlToPlainText) {
    try {
      const tpl = await window.parent.fetchEmailTemplateById('tpl-contract-send-21');
      if (tpl) {
        const vars = { contactName: contactName || clientName, clientName, contractName: docPhrase, accountManagerName: amName || 'The Revital Productions team' };
        subject = window.parent.fillTemplateVars(tpl.subjectLine || subject, vars);
        body = window.parent.templateHtmlToPlainText(window.parent.fillTemplateVars(tpl.content, vars));
      }
    } catch (e) {
      console.warn('Could not load contract email template, using fallback text:', e);
    }
  }
  return { subject, body };
}

async function openSendContractPanel(id) {
  const r = findRecord(id);
  if (!r) return;

  const client = findClientRecordByName(r.clientName);
  const config = (client && client.portalConfig) || {};
  const amName = (config.accountManagerName || '').trim();
  const amEmail = (config.accountManagerEmail || '').trim();
  const contactName = config.clientContactName || r.clientName;

  // Default to the first available template (built-in list first, then
  // the Contract Template Library) rather than assuming index 0 of either
  // array exists - CONTRACT_TEMPLATES is normally empty now.
  const defaultValue = CONTRACT_TEMPLATES.length
    ? `builtin:${CONTRACT_TEMPLATES[0].id}`
    : (contractLibrary.length ? `uploaded:${contractLibrary[0].id}` : null);
  populateContractTemplateChecklist(defaultValue ? [defaultValue] : []);
  const selectedLabels = getSelectedContractTemplates().map(t => t.label);
  const fallbackLabel = CONTRACT_TEMPLATES[0] ? CONTRACT_TEMPLATES[0].label : (contractLibrary[0] ? contractLibrary[0].label : 'contract');
  const { subject, body } = await buildContractEmailText(r.clientName, contactName, selectedLabels.length ? selectedLabels : [fallbackLabel], amName);

  sendContractTo.value = config.clientContactEmail || '';
  sendContractSubject.value = subject;
  sendContractBody.value = body;
  refreshSendContractMailto();

  currentContractContext = {
    record: r,
    contactName,
    amName,
    from: (amEmail && amName) ? `${amName} <${amEmail}>` : null
  };

  if (sendContractStatus) {
    sendContractStatus.textContent = currentContractContext.from
      ? (config.clientContactEmail ? '' : `No Contact Email on file for ${r.clientName} yet — enter one above before sending.`)
      : `Add ${r.clientName}'s Account Manager Name + Email in Client Portal Manager to enable sending.`;
    sendContractStatus.style.color = 'var(--text-muted)';
  }
  if (sendContractSendBtn) {
    sendContractSendBtn.disabled = !currentContractContext.from;
    sendContractSendBtn.textContent = 'Send with PDF attached';
  }
  updateDocusignButtonVisibility();

  if (sendContractRecipientNameGroup) sendContractRecipientNameGroup.style.display = 'none';

  if (sendContractPanel) {
    sendContractPanel.style.display = 'block';
    sendContractPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

// For documents that don't have a tracked client to send against - a
// Model & Property Release going to talent/a location owner, a White-Label
// & Agency Partner Agreement going to another agency, etc. Same panel as
// openSendContractPanel above, but record stays null throughout (every
// downstream handler below checks for that instead of assuming a client
// record exists), and the recipient's name is typed in fresh each time
// instead of being pulled from a Client Portal Manager config that
// wouldn't apply to a non-client recipient anyway. "from" is left unset,
// which the /api/send-email worker already defaults sensibly (see
// handleSendEmail in _worker.js) - no Account Manager config needed.
async function openSendContractPanelStandalone() {
  const defaultValue = CONTRACT_TEMPLATES.length
    ? `builtin:${CONTRACT_TEMPLATES[0].id}`
    : (contractLibrary.length ? `uploaded:${contractLibrary[0].id}` : null);
  populateContractTemplateChecklist(defaultValue ? [defaultValue] : []);

  if (sendContractRecipientName) sendContractRecipientName.value = '';
  sendContractTo.value = '';
  sendContractSubject.value = '';
  sendContractBody.value = '';
  refreshSendContractMailto();

  currentContractContext = {
    record: null,
    contactName: '',
    amName: '',
    from: null
  };

  if (sendContractRecipientNameGroup) sendContractRecipientNameGroup.style.display = '';
  if (sendContractStatus) {
    sendContractStatus.textContent = 'Enter a recipient name and email, choose a document, then send.';
    sendContractStatus.style.color = 'var(--text-muted)';
  }
  if (sendContractSendBtn) {
    sendContractSendBtn.disabled = false;
    sendContractSendBtn.textContent = 'Send with PDF attached';
  }
  updateDocusignButtonVisibility();

  if (sendContractPanel) {
    sendContractPanel.style.display = 'block';
    sendContractPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

const openOneOffSendBtn = el('openOneOffSendBtn');
if (openOneOffSendBtn) {
  openOneOffSendBtn.addEventListener('click', openSendContractPanelStandalone);
}

if (sendContractRecipientName) {
  sendContractRecipientName.addEventListener('input', async () => {
    if (!currentContractContext || currentContractContext.record) return;
    const templates = getSelectedContractTemplates();
    const fallbackLabel = CONTRACT_TEMPLATES[0] ? CONTRACT_TEMPLATES[0].label : (contractLibrary[0] ? contractLibrary[0].label : 'document');
    const labels = templates.length ? templates.map(t => t.label) : [fallbackLabel];
    const name = sendContractRecipientName.value.trim() || 'there';
    const { subject, body } = await buildContractEmailText(name, name, labels, '');
    sendContractSubject.value = subject;
    sendContractBody.value = body;
    refreshSendContractMailto();
  });
}

if (sendContractTemplateList) {
  sendContractTemplateList.addEventListener('change', async (e) => {
    if (!e.target.classList || !e.target.classList.contains('contract-attach-checkbox')) return;
    if (!currentContractContext) return;
    const templates = getSelectedContractTemplates();
    const { record, contactName, amName } = currentContractContext;
    const fallbackLabel = CONTRACT_TEMPLATES[0] ? CONTRACT_TEMPLATES[0].label : (contractLibrary[0] ? contractLibrary[0].label : 'contract');
    const labels = templates.length ? templates.map(t => t.label) : [fallbackLabel];
    const nameForEmail = record ? record.clientName : ((sendContractRecipientName && sendContractRecipientName.value.trim()) || 'there');
    const { subject, body } = await buildContractEmailText(nameForEmail, record ? contactName : nameForEmail, labels, amName);
    sendContractSubject.value = subject;
    sendContractBody.value = body;
    refreshSendContractMailto();
    updateDocusignButtonVisibility();
  });
}

if (sendContractSendBtn) {
  sendContractSendBtn.addEventListener('click', async () => {
    if (!currentContractContext) return;
    // Per-client sends still require an Account Manager (from) configured
    // in Client Portal Manager, same as before - but a one-off send (no
    // tracked client, currentContractContext.record === null) never has
    // one to pull from, so it's exempt: the /api/send-email worker already
    // supplies a sensible default "from" when none is given.
    if (currentContractContext.record && !currentContractContext.from) return;
    if (!sendContractTo.value.trim()) {
      if (sendContractStatus) {
        sendContractStatus.textContent = 'Enter a recipient email address first.';
        sendContractStatus.style.color = 'var(--color-error, #f68d5f)';
      }
      return;
    }

    const templates = getSelectedContractTemplates();
    if (!templates.length) {
      if (sendContractStatus) {
        sendContractStatus.textContent = 'Choose at least one contract to attach.';
        sendContractStatus.style.color = 'var(--color-error, #f68d5f)';
      }
      return;
    }
    const { record } = currentContractContext;
    const recipientLabel = record ? record.clientName : ((sendContractRecipientName && sendContractRecipientName.value.trim()) || sendContractTo.value.trim());
    const labelList = templates.map(t => t.label).join(', ');

    sendContractSendBtn.disabled = true;
    sendContractSendBtn.textContent = templates.length > 1 ? 'Loading contracts...' : 'Loading contract...';
    if (sendContractStatus) sendContractStatus.textContent = '';

    try {
      const attachments = await Promise.all(templates.map(async (t) => {
        const base64 = await fetchPdfAsBase64(t.fetchUrl);
        if (!base64) throw new Error(`${t.label} produced no data`);
        return { filename: t.filename, content: base64 };
      }));

      sendContractSendBtn.textContent = 'Sending...';

      const res = await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: sendContractTo.value,
          subject: sendContractSubject.value,
          body: sendContractBody.value,
          from: currentContractContext.from,
          attachments
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Send failed (${res.status})`);
      }

      sendContractSendBtn.textContent = 'Sent ✓';
      if (sendContractStatus) {
        sendContractStatus.textContent = `Sent successfully with ${labelList} attached.`;
        sendContractStatus.style.color = 'var(--color-success, #10b981)';
      }

      // Reflect the send in the tracker itself, same as flipping the
      // Contract status dropdown by hand - only applies to a real tracked
      // client, obviously, since a one-off recipient has no such record.
      if (record && record.contractStatus === 'Not Sent') {
        record.contractStatus = 'Sent';
        record.contractSentDate = record.contractSentDate || todayStr();
        await saveOneRecord(record);
        renderTable();
      }

      if (isEmbedded && window.parent.logAdminActivity) {
        window.parent.logAdminActivity('Contract sent for signature', recipientLabel);
      }
      if (isEmbedded && window.parent.showBanner) {
        window.parent.showBanner('success', `${labelList} emailed to ${recipientLabel}.`);
      }
    } catch (e) {
      console.error('Send contract email failed:', e);
      sendContractSendBtn.disabled = false;
      sendContractSendBtn.textContent = 'Send with PDF attached';
      if (sendContractStatus) {
        sendContractStatus.textContent = "Couldn't send automatically (" + e.message + ") - use Copy or \"Open in Email App\" instead.";
        sendContractStatus.style.color = 'var(--color-error, #f68d5f)';
      }
    }
  });
}

// Sends a real Docusign envelope for e-signature instead of a flat PDF
// attachment. Two paths (see updateDocusignButtonVisibility above):
//  - MSA checked alone: the existing Docusign-Template-based send.
//  - Any other selection where every checked document has anchor tags:
//    fetch each PDF, send them all as one combined envelope so the client
//    signs everything in one session (see handleDocusignSendEnvelope in
//    _worker.js for how the anchor tags get turned into tabs).
if (sendContractDocusignBtn) {
  sendContractDocusignBtn.addEventListener('click', async () => {
    if (!currentContractContext) return;
    if (!sendContractTo.value.trim()) {
      if (sendContractStatus) {
        sendContractStatus.textContent = 'Enter a recipient email address first.';
        sendContractStatus.style.color = 'var(--color-error, #f68d5f)';
      }
      return;
    }

    const templates = getSelectedContractTemplates();
    if (!templates.length) return;
    const soloMsa = isSoloTemplateSend(templates);
    const allAnchorEligible = templates.every(t => t.docusignAnchorTags);
    if (!soloMsa && !allAnchorEligible) return;

    // Same test/live pattern as the billing-live-toggle: off by default
    // (sandbox), and flipping it to Live gets a confirm() before anything
    // real goes out, same as the Stripe live-billing-link toggle does.
    const docusignMode = sendContractDocusignLiveToggle && sendContractDocusignLiveToggle.checked ? 'live' : 'test';
    if (docusignMode === 'live') {
      const recipientLabel = currentContractContext && currentContractContext.record
        ? (currentContractContext.contactName || currentContractContext.record.clientName)
        : (sendContractTo.value.trim() || 'this recipient');
      const confirmed = confirm(`This sends a LIVE, legally-binding Docusign envelope to ${recipientLabel}. Continue?`);
      if (!confirmed) return;
    }
    else {
      // Test mode is the default, and a sandbox envelope is NOT a real signed
      // contract - make it hard to send one to a client by accident.
      const recipientLabelT = currentContractContext && currentContractContext.record
        ? (currentContractContext.contactName || currentContractContext.record.clientName)
        : (sendContractTo.value.trim() || 'this recipient');
      const okTest = confirm(`TEST MODE: "Live" is NOT ticked, so this is a sandbox Docusign envelope to ${recipientLabelT}. It is NOT a legally binding signature, and the contract will not be marked Signed. Tick "Live" for a real contract.\n\nSend the TEST envelope anyway?`);
      if (!okTest) return;
    }

    // The combined-documents path (everything except the MSA's solo
    // Docusign-Template send) has fill-in-the-blank fields baked in as
    // invisible anchors (Client Name, Effective Date, fees, etc - see
    // CONTRACT_FIELD_SCHEMA above). Collect those from the sender before
    // building the envelope so the client isn't signing a contract with
    // blank lines. If none apply (e.g. an arbitrary uploaded PDF with no
    // matching schema), skip straight to sending.
    if (!soloMsa) {
      const fields = getMergedContractFields(templates);
      if (fields.length) {
        openContractFieldFillPanel(fields, templates, soloMsa, docusignMode);
        return;
      }
    }
    await performDocusignSend(templates, soloMsa, {}, docusignMode);
  });
}

// Header "Effective Date" / "Expiration Date" lines (top right of every page).
// Each contract carries its own HDR_E_<code>/HDR_X_<code> anchors, filled from
// that contract's own body dates so the header always matches the body.
// Open-ended contracts print "Until terminated" as the expiration.
function buildHeaderDateValues(templates, fieldValues) {
  const out = {};
  templates.forEach(t => {
    const f = (t.filename || '').toLowerCase();
    let code = null, eff = null, exp = null;
    if (f.includes('social media growth') && f.includes('trial')) { code = 'TRIAL'; eff = 'EFFECTIVE_DATE'; exp = 'END_DATE'; }
    else if (f.includes('social media growth')) { code = 'SMGA'; eff = 'EFFECTIVE_DATE'; exp = 'TERM_END_DATE'; }
    else if (f.includes('statement of work') && f.includes('long')) { code = 'SOWL'; eff = 'SOW_DATE'; exp = 'END_DATE'; }
    else if (f.includes('statement of work') && f.includes('short')) { code = 'SOWS'; eff = 'SOW_DATE'; }
    else if (f.includes('contract renewal')) { code = 'RENEW'; eff = 'RENEWAL_START'; exp = 'RENEWAL_END'; }
    else if (f.includes('early termination')) { code = 'ET'; eff = 'AGREEMENT_DATE'; exp = 'TERMINATION_DATE'; }
    else if (f.includes('model') && f.includes('property release')) { code = 'MODEL'; eff = 'EFFECTIVE_DATE'; exp = 'EXPIRATION_DATE'; }
    else if (f.includes('master service')) { code = 'MSA'; eff = 'EFFECTIVE_DATE'; }
    else if (f.includes('creative services')) { code = 'CSA'; eff = 'EFFECTIVE_DATE'; }
    else if (f.includes('tied to msa') || (f.includes('nda') && f.includes('msa'))) { code = 'NDAT'; eff = 'EFFECTIVE_DATE'; }
    else if (f.includes('non-solicitation') || f.includes('non solicitation')) { code = 'NONSOL'; eff = 'EFFECTIVE_DATE'; }
    else if (f.includes('white-label')) { code = 'WL'; eff = 'EFFECTIVE_DATE'; }
    else if (f.includes('advertising account')) { code = 'ADS'; eff = 'EFFECTIVE_DATE'; }
    if (!code) return;
    const effVal = (fieldValues[eff] || '').trim();
    if (!effVal) return;
    out['HDR_E_' + code] = effVal;
    out['HDR_X_' + code] = (exp && (fieldValues[exp] || '').trim()) || 'Until terminated';
  });
  return out;
}

function openContractFieldFillPanel(fields, templates, soloMsa, docusignMode) {
  const panel = el('contractFieldFillPanel');
  const container = el('contractFieldFillFields');
  const continueBtn = el('contractFieldFillContinueBtn');
  const closeBtn = el('contractFieldFillCloseBtn');
  if (!panel || !container || !continueBtn || !closeBtn) {
    // Panel markup missing for some reason - fall back to sending with no
    // field values rather than silently blocking the send entirely.
    performDocusignSend(templates, soloMsa, {}, docusignMode);
    return;
  }
  const { record } = currentContractContext || {};
  container.innerHTML = fields.map(f => {
    const def = typeof f.default === 'function' ? (f.default(record) || '') : '';
    return `
      <div class="form-group">
        <label for="cff_${f.token}">${escapeHtmlLocal(f.label)}</label>
        <input type="text" id="cff_${f.token}" value="${escapeHtmlLocal(def)}">
      </div>`;
  }).join('');

  // Model & Property Release only: optional parent/guardian signer, for a
  // model under 18. Signs after the model, before Revital's countersign.
  const hasModelRelease = templates.some(t => /model/i.test(t.filename || '') && /property release/i.test(t.filename || ''));
  if (hasModelRelease) {
    container.insertAdjacentHTML('beforeend', `
      <div class="form-group" style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border, #333);">
        <label style="display:flex; gap:8px; align-items:center; cursor:pointer;">
          <input type="checkbox" id="cff_guardianOn"> <span>Model is under 18 - add a parent/guardian signer</span>
        </label>
        <div id="cff_guardianFields" style="display:none; margin-top:8px;">
          <label for="cff_guardianName">Parent/Guardian name</label>
          <input type="text" id="cff_guardianName">
          <label for="cff_guardianEmail" style="margin-top:6px; display:block;">Parent/Guardian email</label>
          <input type="email" id="cff_guardianEmail">
        </div>
      </div>`);
    const gOn = el('cff_guardianOn');
    const gFields = el('cff_guardianFields');
    if (gOn && gFields) gOn.addEventListener('change', () => { gFields.style.display = gOn.checked ? 'block' : 'none'; });
  }

  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  function cleanup() {
    continueBtn.removeEventListener('click', onContinue);
    closeBtn.removeEventListener('click', onClose);
  }
  async function onContinue() {
    const fieldValues = {};
    fields.forEach(f => {
      const input = el(`cff_${f.token}`);
      if (input && input.value.trim()) fieldValues[f.token] = input.value.trim();
    });
    let guardian = null;
    const gOnEl = el('cff_guardianOn');
    if (gOnEl && gOnEl.checked) {
      const gName = (el('cff_guardianName').value || '').trim();
      const gEmail = (el('cff_guardianEmail').value || '').trim();
      if (!gName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gEmail)) {
        alert('Enter the parent/guardian\'s name and a valid email, or untick "Model is under 18".');
        return; // keep the panel open
      }
      guardian = { name: gName, email: gEmail };
    }
    Object.assign(fieldValues, buildHeaderDateValues(templates, fieldValues));
    panel.style.display = 'none';
    cleanup();
    await performDocusignSend(templates, soloMsa, fieldValues, docusignMode, guardian);
  }
  function onClose() {
    panel.style.display = 'none';
    cleanup();
  }
  continueBtn.addEventListener('click', onContinue);
  closeBtn.addEventListener('click', onClose);
}

async function performDocusignSend(templates, soloMsa, fieldValues, docusignMode, guardian) {
  const { record, contactName } = currentContractContext;
  const recipientLabel = record ? (contactName || record.clientName) : ((sendContractRecipientName && sendContractRecipientName.value.trim()) || sendContractTo.value.trim());
  const labelList = templates.map(t => t.label).join(', ');
  const mode = docusignMode === 'live' ? 'live' : 'test';
  const modeTag = mode === 'live' ? '' : '[TEST] ';

  // Library files saved before the unique-marker update make every checkbox
  // tick together. Warn before sending one of those.
  const stale = (soloMsa ? [] : templates).filter(t => t.fetchUrl && t.fetchUrl.startsWith('/api/contracts/') && wordingTemplateKeyForEntry(t) && !t.anchorCounts);
  if (stale.length && !confirm('These contracts have not been re-saved with Edit wording yet, so checkboxes may tick together:\n\n' + stale.map(t => '- ' + t.label).join('\n') + '\n\nSend anyway?')) return;

  sendContractDocusignBtn.disabled = true;
  sendContractDocusignBtn.textContent = templates.length > 1 ? 'Preparing documents...' : 'Sending for signature...';
  if (sendContractStatus) sendContractStatus.textContent = '';

  try {
    let res;
    if (soloMsa) {
      res = await fetch('/api/docusign/send-envelope', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateId: templates[0].docusignTemplateId,
          templateRoleName: templates[0].docusignRoleName,
          signerName: recipientLabel,
          signerEmail: sendContractTo.value,
          emailSubject: sendContractSubject.value,
          docusignMode: mode,
          recordId: record ? record.id : undefined,
          clientName: record ? record.clientName : undefined
        })
      });
    } else {
      const documents = await Promise.all(templates.map(async (t) => {
        const base64 = await fetchPdfAsBase64(t.fetchUrl);
        if (!base64) throw new Error(`${t.label} produced no data`);
        return { name: t.filename, base64 };
      }));

      sendContractDocusignBtn.textContent = 'Sending for signature...';
      res = await fetch('/api/docusign/send-envelope', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documents,
          signerName: recipientLabel,
          signerEmail: sendContractTo.value,
          emailSubject: sendContractSubject.value,
          // Revital countersigns after the client, but only when every
          // selected document carries Revital signature anchors.
          countersign: templates.every(t => t.revitalAnchors),
          anchorManifest: templates.filter(t => t.anchorCode && t.anchorCounts).map(t => ({ code: t.anchorCode, counts: t.anchorCounts, widths: t.anchorWidths || undefined })),
          ...(guardian ? { guardian } : {}),
          fieldValues,
          docusignMode: mode,
          recordId: record ? record.id : undefined,
          clientName: record ? record.clientName : undefined
        })
      });
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      throw new Error(data.error || `Send failed (${res.status})`);
    }

    sendContractDocusignBtn.textContent = 'Sent ✓';
    if (sendContractStatus) {
      sendContractStatus.textContent = `${modeTag}Sent for e-signature via Docusign (envelope ${data.envelopeId}) - ${labelList}.`;
      sendContractStatus.style.color = 'var(--color-success, #10b981)';
    }

    // Same tracker-status reflection as the flat-PDF send path - only
    // applies to a real tracked client.
    if (record && record.contractStatus === 'Not Sent') {
      record.contractStatus = 'Sent';
      record.contractSentDate = record.contractSentDate || todayStr();
      await saveOneRecord(record);
      renderTable();
    }

    if (isEmbedded && window.parent.logAdminActivity) {
      window.parent.logAdminActivity(`${modeTag}Contract sent for e-signature (Docusign)`, recipientLabel);
    }
    if (isEmbedded && window.parent.showBanner) {
      window.parent.showBanner('success', `${modeTag}${labelList} sent to ${recipientLabel} for e-signature via Docusign.`);
    }
  } catch (e) {
    console.error('Docusign envelope send failed:', e);
    sendContractDocusignBtn.disabled = false;
    sendContractDocusignBtn.textContent = 'Send for E-Signature (DocuSign)';
    if (sendContractStatus) {
      sendContractStatus.textContent = "Couldn't send via Docusign (" + e.message + ") - try \"Send with PDF attached\" instead.";
      sendContractStatus.style.color = 'var(--color-error, #f68d5f)';
    }
  }
}

async function addTrackedClient() {
  const nameInput = el('newClientName');
  const clientName = nameInput.value.trim();
  if (!clientName) {
    if (isEmbedded && window.parent.showBanner) window.parent.showBanner('error', 'Enter a client or company name first.');
    return;
  }
  if (records.some(r => r.clientName.toLowerCase() === clientName.toLowerCase())) {
    if (isEmbedded && window.parent.showBanner) window.parent.showBanner('error', `${clientName} is already being tracked.`);
    return;
  }

  // Renewal Tracker link (full audit finding #11): Renewal Tracker is
  // the richer, purpose-built home for a client's renewal date (churn
  // workflow, auto-advance on renewal, renewal-notice emails), so if
  // this client is already tracked there, prefill from it instead of
  // starting this record's renewal date blank and letting the two drift.
  let prefillRenewalDate = '';
  if (isEmbedded && typeof window.parent.getAllClients === 'function') {
    try {
      const clients = window.parent.getAllClients() || {};
      const match = clients[clientName];
      if (match && match.renewal && match.renewal.renewalDate) prefillRenewalDate = match.renewal.renewalDate;
    } catch (e) { /* ignore */ }
  }

  const newRecord = {
    id: uid(),
    clientName,
    contractStatus: 'Not Sent',
    contractSentDate: '',
    contractSignedDate: '',
    contractRenewalDate: prefillRenewalDate,
    invoiceStatus: 'Not Sent',
    invoiceSentDate: '',
    invoiceDueDate: '',
    invoicePaidDate: '',
    invoiceAmount: '',
    notes: ''
  };
  records.push(newRecord);

  const ok = await saveOneRecord(newRecord);
  if (!ok) {
    records.pop();
    renderTable();
    return;
  }

  nameInput.value = '';
  updateClientNameHint();
  renderTable();

  if (isEmbedded && window.parent.showBanner) {
    window.parent.showBanner('success', `Now tracking contract & invoice status for ${clientName}.`);
  }
}

// ── Live updates (Dec 2026) ──
// The table used to read contractInvoiceRecords once, when the tab opened, so
// a Stripe payment (deposit/balance/subscription webhook) or a teammate's
// edit only showed after a reload. This listens to the collection and
// refreshes the table when something actually changed.
//   - Our own unconfirmed writes (hasPendingWrites) are ignored: the local
//     `records` already hold that edit.
//   - Nothing is re-rendered while a field in this tab has focus, so a note
//     or date being typed is never wiped; the update is applied on blur.
//   - The very first snapshot is skipped if empty, same "never replace real
//     data with nothing" rule the parent Hub uses for client workspaces.
let liveSnapshotSeen = false;
let pendingLiveRecords = null;

function stableRecordJson(o) {
  return JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v))
    ? Object.keys(v).sort().reduce((a, key) => { a[key] = v[key]; return a; }, {})
    : v);
}

function isEditingField() {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
}

function applyLiveRecords(incoming) {
  const incomingById = new Map(incoming.map(r => [r.id, r]));
  const same = records.length === incoming.length
    && records.every(r => incomingById.has(r.id) && stableRecordJson(incomingById.get(r.id)) === stableRecordJson(r));
  if (same) return;
  // Keep the current row order; changed rows are swapped in, new rows appended, removed rows dropped.
  const kept = records.filter(r => incomingById.has(r.id)).map(r => incomingById.get(r.id));
  const keptIds = new Set(kept.map(r => r.id));
  incoming.forEach(r => { if (!keptIds.has(r.id)) kept.push(r); });
  records = kept;
  renderTable();
}

function startLiveRecordsSync() {
  const ref = getRecordsCollectionRef();
  if (!ref || typeof window.parent.firebaseOnSnapshot !== 'function') return;
  window.parent.firebaseOnSnapshot(ref, (snap) => {
    // Dec 2026: this used to skip any snapshot with pending local writes, on the
    // theory that they were this tab's own saves. But the Proposal Calculator
    // (and other tools) write contract/invoice records through the same
    // Firestore connection, so a record they created never reached this table
    // until a reload - the ack of a pending write doesn't fire a second
    // snapshot. Our own saves already match local state, so applyLiveRecords'
    // equality check makes them a no-op; no skip is needed.
    if (!liveSnapshotSeen) {
      liveSnapshotSeen = true;
      if (snap.empty && records.length > 0) return;
    }
    pendingLiveRecords = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    if (isEditingField()) return; // applied on focusout below
    const toApply = pendingLiveRecords; pendingLiveRecords = null;
    applyLiveRecords(toApply);
  }, (err) => {
    console.error("Live contract/invoice sync error:", err);
  });
  document.addEventListener('focusout', () => {
    if (!pendingLiveRecords) return;
    // Let the blur's own change handler (which saves the edit) run first.
    setTimeout(() => {
      if (!pendingLiveRecords || isEditingField()) return;
      const toApply = pendingLiveRecords; pendingLiveRecords = null;
      applyLiveRecords(toApply);
    }, 600);
  });
}

function initListeners() {
  el('addTrackedClientBtn').addEventListener('click', addTrackedClient);
  el('showClosedToggle').addEventListener('change', renderTable);
  const nameInput = el('newClientName');
  if (nameInput) nameInput.addEventListener('input', updateClientNameHint);
}

document.addEventListener('DOMContentLoaded', async () => {
  if (window.initDismissibleCards) initDismissibleCards();
  applyContractLibraryEditPermission();
  populateClientDatalist();
  await loadRecords();
  renderTable();
  initListeners();
  startLiveRecordsSync();
  await loadContractLibrary();

  // Same as the other trackers: the client-name autocomplete list is a
  // nice-to-have, not a blocker - but still worth backfilling once the
  // parent's client data actually syncs in, in case this iframe loaded
  // first.
  let pollAttempts = 0;
  const pollTimer = setInterval(() => {
    pollAttempts++;
    let clientCount = 0;
    try { clientCount = isEmbedded ? Object.keys(window.parent.getAllClients() || {}).length : 0; } catch (e) {}
    if (clientCount > 0) {
      populateClientDatalist();
      clearInterval(pollTimer);
    } else if (pollAttempts >= 30) {
      clearInterval(pollTimer);
    }
  }, 250);
});
