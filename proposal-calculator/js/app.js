
let isEmbedded = false;
let parentClient = null;
try {
  if (window.parent && typeof window.parent.getActiveClient === 'function') {
    isEmbedded = true;
    parentClient = window.parent.getActiveClient();
  }
} catch (e) {
  console.log("Embedded check bypassed due to CORS");
}

document.addEventListener('DOMContentLoaded', async () => {
  // Inputs
  const baseFee = document.getElementById('baseFee');
  const serviceCheckboxes = document.querySelectorAll('.service-cb');
  const resetBtn = document.getElementById('resetBtn');

  // Legacy dynamic inputs
  const spendTier = document.getElementById('spendTier');
  const blogCount = document.getElementById('blogCount');
  const socialCount = document.getElementById('socialCount');

  // Upgrades
  const contractTerm = document.getElementById('contractTerm');
  const rushFee = document.getElementById('rushFee');
  const miscSoftware = document.getElementById('miscSoftware');
  
  const customName = document.getElementById('customName');
  const customPrice = document.getElementById('customPrice');
  const customType = document.getElementById('customType');
  const addCustomBtn = document.getElementById('addCustomBtn');
  const customItemsList = document.getElementById('customItemsList');

  // NEW: Proposal Details Inputs
  const propClientName = document.getElementById('propClientName');
  const propContactName = document.getElementById('propContactName');
  const propNote = document.getElementById('propNote');
  const propWorking = document.getElementById('propWorking');
  const propOpps = document.getElementById('propOpps');
  const propStripeUrl = document.getElementById('propStripeUrl');
  const genPaymentLinkBtn = document.getElementById('genPaymentLinkBtn');
  const genPaymentLinkStatus = document.getElementById('genPaymentLinkStatus');
  const genPaymentLinkType = document.getElementById('genPaymentLinkType');
  const genPaymentLinkLabel = document.getElementById('genPaymentLinkLabel');
  const genDepositRow = document.getElementById('genDepositRow');
  const genDepositPercent = document.getElementById('genDepositPercent');
  const genBalanceDueDays = document.getElementById('genBalanceDueDays');
  const genPlanDueRow = document.getElementById('genPlanDueRow');
  const genTestMode = document.getElementById('genTestMode');
  const genClientEmail = document.getElementById('genClientEmail');
  // Deposit %, balance-due-days and test-mode only matter for the two
  // deposit+balance link types; the due-days box only for the one-invoice
  // plan (the separate-link version makes its balance link on delivery).
  const syncDepositRow = () => {
    const t = genPaymentLinkType ? genPaymentLinkType.value : '';
    if (genDepositRow) genDepositRow.style.display = (t === 'deposit' || t === 'plan') ? 'block' : 'none';
    if (genPlanDueRow) genPlanDueRow.style.display = t === 'plan' ? 'block' : 'none';
    prefillClientEmail();
    updateGenBtnLabel();
  };
  // The one-invoice plan is a Stripe "send invoice", which needs the
  // client's email. Prefill it from the client's Contact Email in Client
  // Portal Manager when we can find it (never overwrites what was typed).
  let pipelineLeads = [];
  const prefillClientEmail = () => {
    if (!genClientEmail || genClientEmail.value.trim()) return;
    try {
      const nameEl = document.getElementById('propClientName');
      const name = ((nameEl && nameEl.value) || '').trim().toLowerCase();
      if (!name) return;
      // A Sales Pipeline lead with this name wins (prospects have no
      // workspace yet); otherwise fall back to a client's Contact Email.
      const lead = pipelineLeads.find(l => (l.name || '').trim().toLowerCase() === name && l.contactEmail);
      if (lead) { genClientEmail.value = String(lead.contactEmail).trim(); return; }
      if (!window.parent || typeof window.parent.getAllClients !== 'function') return;
      const all = window.parent.getAllClients() || {};
      const key = Object.keys(all).find(k => k.trim().toLowerCase() === name);
      const email = key && all[key].portalConfig && all[key].portalConfig.clientContactEmail;
      if (email) genClientEmail.value = email;
    } catch (e) {}
  };
  // Button text says what the click will do: Test when the Test mode box is
  // ticked on a deposit/plan link, Live otherwise.
  const updateGenBtnLabel = () => {
    if (!genPaymentLinkBtn || genPaymentLinkBtn.disabled) return;
    const t = genPaymentLinkType ? genPaymentLinkType.value : '';
    const isTest = (t === 'deposit' || t === 'plan') && genTestMode && genTestMode.checked;
    genPaymentLinkBtn.textContent = isTest ? 'Generate TEST Payment Link' : 'Generate Live Payment Link';
  };
  if (genPaymentLinkType) genPaymentLinkType.addEventListener('change', syncDepositRow);
  if (genTestMode) genTestMode.addEventListener('change', updateGenBtnLabel);
  syncDepositRow();
  const propAov = document.getElementById('propAov');
  const propConvRate = document.getElementById('propConvRate');
  const propStartDate = document.getElementById('propStartDate');
  const propMeetingRecap = document.getElementById('propMeetingRecap');
  const propTestimonial = document.getElementById('propTestimonial');

  // NEW: Admin Controls
  const toggleMargin = document.getElementById('toggleMargin');
  const adminControlsPanel = document.getElementById('adminControlsPanel');
  const marginBox = document.getElementById('marginBox');
  const totalHardCosts = document.getElementById('totalHardCosts');
  const profitMarginPercent = document.getElementById('profitMarginPercent');
  const marginDataQuality = document.getElementById('marginDataQuality');

  let customItemsArray = [];

  // Outputs
  const totalMonthlyEl = document.getElementById('totalMonthly');
  const totalSetupEl = document.getElementById('totalSetup');
  const sowListEl = document.getElementById('sowList');
  const currentDateEl = document.getElementById('currentDate');
  const copyBtn = document.getElementById('copyBtn');
  const pdfBtn = document.getElementById('pdfBtn');

  // Set Date
  const today = new Date();
  currentDateEl.textContent = today.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  // ── Admin Identity Check ──
  // The ?dev=admin shortcut below exists so the Admin Controls panel
  // (profit margin, Edit Default Prices) can be tested without a real
  // Cloudflare Access session while developing locally. It must never
  // work on a deployed hostname - anyone with the internal Hub link
  // could otherwise unlock margin/cost data just by adding a query
  // param, with no server-side identity check at all. Gate it to
  // localhost/127.0.0.1/file: only; every real deployment (including
  // staging) falls through to the real /cdn-cgi/access/get-identity
  // check below.
  function isLocalDevHost(win) {
    try {
      const host = win.location.hostname;
      return win.location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '';
    } catch (e) {
      return false;
    }
  }
  async function checkAdminIdentity() {
    const urlParams = new URLSearchParams(window.location.search);
    const devFlagRequested = urlParams.get('dev') === 'admin' || (window.parent && window.parent.location.search.includes('dev=admin'));
    if (devFlagRequested && (isLocalDevHost(window) || (window.parent && isLocalDevHost(window.parent)))) {
      if(adminControlsPanel) adminControlsPanel.style.display = 'block';
      return;
    }
    try {
      const response = await fetch('/cdn-cgi/access/get-identity');
      if (response.ok) {
        const data = await response.json();
        if (data && data.email && adminControlsPanel) {
          adminControlsPanel.style.display = 'block';
        }
      }
    } catch (e) {
      console.log("Not running in Cloudflare Access environment.");
    }
  }
  checkAdminIdentity();

  // ── Admin Price Overrides ──
  // Pulls any admin-set default prices from agency/servicePricing (set via
  // the Service Pricing Admin tool) and layers them on top of this page's
  // built-in data-price/data-fee attributes before anything else reads
  // them, so calculate() and the visible labels both reflect the current
  // defaults without needing the ~85 checkboxes themselves rewritten.
  async function applyPricingOverrides() {
    if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb || !window.parent.firebaseGetDoc) return;
    try {
      const ref = window.parent.firebaseDoc(window.parent.firebaseDb, "agency", "servicePricing");
      const snap = await window.parent.firebaseGetDoc(ref);
      const data = snap && snap.exists ? snap.data() : null;
      const overrides = (data && data.prices) || {};
      document.querySelectorAll('.service-cb').forEach(cb => {
        const override = overrides[cb.value];
        if (!override) return;
        cb.dataset.price = String(override.price);
        cb.dataset.fee = override.feeType;
        // Real per-service cost from Service Pricing Admin, when an admin
        // has actually set one - calculate() below prefers this over its
        // built-in flat-percentage cost assumption whenever it's > 0.
        if (override.cost) cb.dataset.cost = String(override.cost);
        const label = cb.parentElement;
        if (label && label.classList.contains('cb-label')) {
          const suffix = override.price > 0
            ? ` (+$${override.price.toLocaleString()}${override.feeType === 'monthly' ? '/mo' : ''})`
            : '';
          // appendChild on a node already in the DOM moves it rather than
          // cloning it, so the checkbox keeps its checked state and event
          // listeners (bound later below) intact even though we're
          // rebuilding the label's text around it.
          label.innerHTML = '';
          label.appendChild(cb);
          label.appendChild(document.createTextNode(cb.value + suffix));
        }
      });
    } catch (e) {
      console.warn("Couldn't load service pricing overrides, using calculator defaults:", e);
    }
  }
  await applyPricingOverrides();

  // Load from localStorage
  loadState();

  // ── Package Presets ──
  // Historically these were hardcoded here (3 service-bundle presets + 3
  // flat website/branding presets). Now they're admin-editable from Service
  // Pricing Admin and live at agency/packagePresets - this list is only the
  // fallback used if that doc doesn't exist yet (e.g. nobody's opened the
  // new admin panel), so behavior for existing users doesn't change until
  // someone actually customizes the presets.
  const DEFAULT_PRESETS = [
    {
      id: 'presetBasic', name: 'Basic Social', type: 'services',
      services: [
        "Feed Posts (static images, carousels)",
        "Reels & Short-Form Video",
        "Stories",
        "Community Management (responding to comments, DMs, engaging followers)",
        "Content Calendar Management"
      ]
    },
    {
      id: 'presetGrowth', name: 'Growth Ads', type: 'services',
      services: [
        "Meta Ads (Facebook + Instagram)",
        "Google Ads — Search",
        "Audience Research & Targeting",
        "Ad Creative Production",
        "Campaign Setup & Management",
        "Budget Management & Reporting"
      ]
    },
    {
      id: 'presetFull', name: 'Full-Stack', type: 'services',
      services: [
        "Feed Posts (static images, carousels)",
        "Reels & Short-Form Video",
        "Community Management (responding to comments, DMs, engaging followers)",
        "Content Calendar Management",
        "Meta Ads (Facebook + Instagram)",
        "Google Ads — Search",
        "Audience Research & Targeting",
        "Campaign Setup & Management",
        "On-Page SEO (meta titles, descriptions, headers, content optimization)",
        "Technical SEO (site speed, crawlability, schema markup)",
        "Keyword Research & Strategy",
        "Newsletter Campaigns",
        "Analytics Setup (GA4, Meta Pixel, GTM)"
      ]
    },
    {
      id: 'presetSEO', name: 'SEO Foundations', type: 'services',
      services: [
        "On-Page SEO (meta titles, descriptions, headers, content optimization)",
        "Technical SEO (site speed, crawlability, schema markup)",
        "Keyword Research & Strategy",
        "SEO Audits",
        "Google Search Console Management",
        "Rank Tracking & Reporting"
      ]
    },
    {
      id: 'presetEmail', name: 'Email Growth', type: 'services',
      services: [
        "Newsletter Campaigns",
        "Promotional Emails",
        "Drip / Nurture Sequences",
        "Welcome Sequences",
        "List Segmentation & Hygiene",
        "Performance Reporting"
      ]
    },
    {
      id: 'presetInbound', name: 'Content & Inbound', type: 'services',
      services: [
        "Content Strategy Development",
        "Blog Writing & Management",
        "Lead Magnet Creation (guides, checklists, templates, free audits)",
        "Landing Page Copywriting",
        "CTA Strategy",
        "Content Distribution"
      ]
    },
    {
      id: 'presetStrategyRetainer', name: 'Strategy Retainer', type: 'services',
      services: [
        "Competitor Analysis",
        "Brand Positioning",
        "Quarterly Marketing Planning",
        "Analytics & Data Interpretation",
        "Consulting & Advisory"
      ]
    },
    {
      id: 'presetDtcEssentials', name: 'DTC Essentials', type: 'services',
      services: [
        "Meta Ads (Facebook + Instagram)",
        "TikTok Ads",
        "Retargeting Campaigns",
        "Drip / Nurture Sequences",
        "Conversion Rate Optimization (CRO)",
        "Analytics Setup (GA4, Meta Pixel, GTM)"
      ]
    },
    {
      id: 'presetWebBasic', name: 'Basic Website ($700)', type: 'flat',
      itemName: 'Basic Website Package (up to 5 pages, responsive design, contact form, basic SEO, 2 revision rounds)',
      price: 700, feeType: 'setup'
    },
    {
      id: 'presetWebBranding', name: 'Branding + Website ($1,400)', type: 'flat',
      itemName: 'Branding + Website Package (logo, brand style guide, up to 5-page website, 2 revision rounds)',
      price: 1400, feeType: 'setup'
    },
    {
      id: 'presetWebComplete', name: 'Complete Brand ($2,100+)', type: 'flat',
      itemName: 'Complete Brand Package (full brand guidelines, up to 7-page custom website, social templates, 3 revision rounds)',
      price: 2100, feeType: 'setup'
    }
  ];

  let PRESETS = DEFAULT_PRESETS;

  async function loadPresets() {
    if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb || !window.parent.firebaseGetDoc) return;
    try {
      const ref = window.parent.firebaseDoc(window.parent.firebaseDb, "agency", "packagePresets");
      const snap = await window.parent.firebaseGetDoc(ref);
      const data = snap && snap.exists ? snap.data() : null;
      if (data && Array.isArray(data.presets) && data.presets.length > 0) {
        PRESETS = data.presets;
      }
    } catch (e) {
      console.warn("Couldn't load package presets, using built-in defaults:", e);
    }
  }
  await loadPresets();

  // "services" presets clear every checkbox then check just the listed
  // services - same behavior as the original hardcoded Basic/Growth/Full
  // buttons. "flat" presets add a single tagged custom line item and swap
  // out (rather than stack alongside) any other flat preset previously
  // added, so re-clicking a tier or picking a different one never
  // duplicates line items.
  function renderPresetButtons() {
    const serviceContainer = document.getElementById('servicePresetButtons');
    const flatContainer = document.getElementById('flatPresetButtons');
    if (!serviceContainer || !flatContainer) return;
    serviceContainer.innerHTML = '';
    flatContainer.innerHTML = '';

    PRESETS.forEach(preset => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-copy';
      btn.style.cssText = 'flex: 1; padding: 8px; font-size: 0.8rem;';
      btn.textContent = preset.name;

      if (preset.type === 'services') {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.service-cb').forEach(cb => cb.checked = false);
          document.querySelectorAll('.service-cb').forEach(cb => {
            if ((preset.services || []).includes(cb.value)) cb.checked = true;
          });
          calculate();
        });
        serviceContainer.appendChild(btn);
      } else if (preset.type === 'flat') {
        btn.addEventListener('click', () => {
          const allFlatIds = PRESETS.filter(p => p.type === 'flat').map(p => p.id);
          customItemsArray = customItemsArray.filter(item => !allFlatIds.includes(item.presetTag));
          customItemsArray.push({
            id: Date.now(),
            name: preset.itemName || preset.name,
            price: preset.price,
            type: preset.feeType || 'setup',
            presetTag: preset.id
          });
          renderCustomItems();
          calculate();
        });
        flatContainer.appendChild(btn);
      }
    });

    if (!PRESETS.some(p => p.type === 'services')) {
      serviceContainer.innerHTML = '<p class="section-desc" style="margin:0;">No service-bundle presets configured yet.</p>';
    }
    if (!PRESETS.some(p => p.type === 'flat')) {
      flatContainer.innerHTML = '<p class="section-desc" style="margin:0;">No flat-package presets configured yet.</p>';
    }
  }
  renderPresetButtons();

  // Bind events
  if (typeof attachCommaFormatting === 'function') {
    attachCommaFormatting(baseFee);
    if (customPrice) attachCommaFormatting(customPrice);
    if (propAov) attachCommaFormatting(propAov);
  }
  if (typeof attachSpinnerButtons === 'function') {
    attachSpinnerButtons(baseFee, { step: 500 });
    if (customPrice) attachSpinnerButtons(customPrice, { step: 1 });
    if (propAov) attachSpinnerButtons(propAov, { step: 1 });
    // Not a money field (no attachCommaFormatting above - commas don't
    // make sense under 100%) but was switched from type="number" to
    // type="text" too so it can carry the same styled buttons as its
    // row-mate "Current AOV" instead of the browser's native arrows.
    if (propConvRate) attachSpinnerButtons(propConvRate, { step: 0.1, max: 100 });
  }
  baseFee.addEventListener('input', calculate);
  if (spendTier) spendTier.addEventListener('change', calculate);
  if (blogCount) blogCount.addEventListener('input', calculate);
  if (socialCount) socialCount.addEventListener('input', calculate);
  if (contractTerm) contractTerm.addEventListener('change', calculate);
  if (rushFee) rushFee.addEventListener('change', calculate);
  if (miscSoftware) miscSoftware.addEventListener('input', calculate);
  if (toggleMargin) toggleMargin.addEventListener('change', calculate);
  const editDefaultPricesBtn = document.getElementById('editDefaultPricesBtn');
  if (editDefaultPricesBtn) {
    editDefaultPricesBtn.addEventListener('click', () => {
      if (window.parent && window.parent.navigateToTab) {
        window.parent.navigateToTab('tab-servicepricing');
      }
    });
  }

  // New text inputs also trigger saveState
  const textInputs = [propClientName, propContactName, propNote, propWorking, propOpps, propStripeUrl, propAov, propConvRate, propStartDate, propMeetingRecap, propTestimonial];
  textInputs.forEach(inp => {
    if (inp) {
      inp.addEventListener('input', saveState);
    }
  });
  if (genClientEmail) genClientEmail.addEventListener('input', saveState);

  // Pipeline lead picker: prospects don't have a client workspace yet, so
  // fill the proposal's name and billing email from Sales Pipeline Board
  // (agency/salesPipeline, read-only here - this tool never writes leads).
  const propLeadPicker = document.getElementById('propLeadPicker');
  const propLeadHint = document.getElementById('propLeadHint');
  const loadPipelineLeads = async () => {
    if (!propLeadPicker) return;
    if (!isEmbedded || !window.parent.firebaseDoc || !window.parent.firebaseDb || !window.parent.firebaseGetDoc) {
      propLeadPicker.disabled = true;
      return;
    }
    try {
      const ref = window.parent.firebaseDoc(window.parent.firebaseDb, 'agency', 'salesPipeline');
      const snap = await window.parent.firebaseGetDoc(ref);
      const data = snap && snap.exists ? snap.data() : null;
      pipelineLeads = ((data && data.list) || []).filter(l => l && l.name);
    } catch (e) {
      console.error("Couldn't load pipeline leads:", e);
      if (propLeadHint) propLeadHint.textContent = "Couldn't load pipeline leads - type the name and email by hand.";
      return;
    }
    propLeadPicker.length = 1; // keep the placeholder only, so a re-run never duplicates options
    const open = pipelineLeads
      .filter(l => !/closed\s*lost/i.test(l.stage || ''))
      .sort((a, b) => a.name.localeCompare(b.name));
    open.forEach(l => {
      const opt = document.createElement('option');
      opt.value = l.id;
      opt.textContent = l.name + (l.stage ? '  -  ' + l.stage.replace(/^[^\w]+/, '') : '');
      propLeadPicker.appendChild(opt);
    });
    if (!open.length && propLeadHint) propLeadHint.textContent = 'No open leads in Sales Pipeline Board yet - add one there, or type the name below.';
    prefillClientEmail();
  };
  if (propLeadPicker) {
    propLeadPicker.addEventListener('change', () => {
      const lead = pipelineLeads.find(l => String(l.id) === propLeadPicker.value);
      if (!lead) return;
      if (propClientName) propClientName.value = lead.name;
      if (genClientEmail) genClientEmail.value = lead.contactEmail ? String(lead.contactEmail).trim() : '';
      if (propClientName) propClientName.dispatchEvent(new Event('input', { bubbles: true }));
      if (propLeadHint) propLeadHint.textContent = lead.contactEmail
        ? 'Filled from the pipeline lead. Add a contact name below if you have one.'
        : 'This lead has no email yet - add one in Sales Pipeline Board, or type the billing email under Stripe Payment Link.';
    });
  }
  loadPipelineLeads();

  if (addCustomBtn) {
    addCustomBtn.addEventListener('click', () => {
      const name = customName.value.trim();
      const price = parseFormattedNumber(customPrice.value);
      const type = customType.value;
      if (name && price > 0) {
        customItemsArray.push({ id: Date.now(), name, price, type });
        customName.value = '';
        customPrice.value = '';
        renderCustomItems();
        calculate();
      }
    });
  }

  function renderCustomItems() {
    if (!customItemsList) return;
    customItemsList.innerHTML = '';
    customItemsArray.forEach(item => {
      const li = document.createElement('li');
      li.style.cssText = 'display: flex; justify-content: space-between; background: rgba(0,0,0,0.2); padding: 8px 12px; border-radius: 6px; font-size: 0.85rem; color: var(--color-text-secondary);';
      const textSpan = document.createElement('span');
      textSpan.textContent = `${item.name} (+$${item.price.toLocaleString()} ${item.type === 'monthly' ? '/mo' : 'one-time'})`;
      const removeBtn = document.createElement('button');
      removeBtn.textContent = '✕';
      removeBtn.style.cssText = 'background: none; border: none; color: #f68d5f; cursor: pointer;';
      removeBtn.onclick = () => {
        customItemsArray = customItemsArray.filter(i => i.id !== item.id);
        renderCustomItems();
        calculate();
      };
      li.appendChild(textSpan);
      li.appendChild(removeBtn);
      customItemsList.appendChild(li);
    });
  }

  serviceCheckboxes.forEach(cb => {
    cb.addEventListener('change', calculate);
  });

  resetBtn.addEventListener('click', () => {
    // Inside the Hub the proposal lives on the active client's record
    // (parentClient.proposal), not in localStorage - clearing only
    // localStorage left the saved proposal in place, so the reload below just
    // restored it and "Reset" looked like it did nothing. Clear both.
    if (isEmbedded && parentClient) {
      if (!confirm('Reset the calculator? This clears the saved proposal for the active client (name, services, fees, billing email and link).')) return;
      parentClient.proposal = {};
      try {
        window.parent.saveDatabase();
        if (window.parent.renderDashboard) window.parent.renderDashboard();
      } catch (e) { console.error("Reset couldn't save to the Hub:", e); }
    }
    localStorage.removeItem('proposal-calc-state-v2');
    location.reload();
  });

  copyBtn.addEventListener('click', async () => {
    const text = generateTextOutput();
    try {
      await navigator.clipboard.writeText(text);
      const orig = copyBtn.innerHTML;
      copyBtn.innerHTML = "Copied to Clipboard!";
      setTimeout(() => copyBtn.innerHTML = orig, 2000);
    } catch(err) {
      console.error('Failed to copy', err);
    }
  });

  pdfBtn.addEventListener('click', generatePDFProposal);

  // Auto-generates a real Stripe Checkout link from this proposal's own
  // computed totals (Aug 2026), replacing the old manual
  // copy-paste-from-Stripe-Dashboard step. Reuses the same
  // /api/billing/create-subscription-checkout route Contract & Invoice
  // Tracker's "Send Billing Link" button calls (see
  // generateProposalPaymentLink in the root app.js) - that shared helper
  // also finds-or-creates a matching Contract & Invoice Tracker record so
  // the resulting billing is tracked and reconciled by the Stripe webhook
  // the normal way, not just embedded in this one PDF. Defaults to LIVE
  // mode since a proposal's Stripe link is meant to actually charge the
  // client once they sign - there's no reason to send someone a test link
  // when closing a deal.
  //
  // Three link types, matching what a proposal can actually contain:
  //   - Monthly Retainer Only: the existing/original behavior - one
  //     recurring line item off the Monthly Retainer total.
  //   - One-Time Fee Only: a single charge (no subscription) off the
  //     One-Time Setup Fee total - for project-only proposals with no
  //     ongoing retainer.
  //   - Setup Fee + Monthly Retainer: both totals in ONE checkout - the
  //     setup fee bills once on the first invoice, then just the
  //     recurring amount every month after (Stripe's own supported way
  //     to combine a one-time and recurring line item in one session).
  if (genPaymentLinkBtn) {
    genPaymentLinkBtn.addEventListener('click', async () => {
      const setStatus = (msg, isError) => {
        if (!genPaymentLinkStatus) return;
        genPaymentLinkStatus.textContent = msg;
        genPaymentLinkStatus.style.color = isError ? '#c0392b' : '#2e7d32';
      };
      setStatus('', false);

      const clientName = (propClientName && propClientName.value.trim()) || '';
      const billingType = genPaymentLinkType ? genPaymentLinkType.value : 'recurring';
      const serviceLabel = (genPaymentLinkLabel && genPaymentLinkLabel.value.trim()) || '';
      const monthlyNum = parseInt((totalMonthlyEl.textContent || '').replace(/[^0-9]/g, '')) || 0;
      const setupNum = parseInt((totalSetupEl.textContent || '').replace(/[^0-9]/g, '')) || 0;
      const needsMonthly = billingType === 'recurring' || billingType === 'combined';
      const needsSetup = billingType === 'one_time' || billingType === 'combined' || billingType === 'deposit' || billingType === 'plan';
      const depositPct = Math.min(95, Math.max(5, parseInt(genDepositPercent && genDepositPercent.value, 10) || 50));
      const balanceDays = Math.min(365, Math.max(1, parseInt(genBalanceDueDays && genBalanceDueDays.value, 10) || 30));
      // Test mode only applies to the deposit types; every other link type
      // stays live-only, exactly as before.
      const isDepositType = billingType === 'deposit' || billingType === 'plan';
      const linkMode = isDepositType && genTestMode && genTestMode.checked ? 'test' : 'live';

      if (!clientName) { setStatus('Enter a client name first.', true); return; }
      if (needsMonthly && !monthlyNum) { setStatus('No monthly total yet - select services above first.', true); return; }
      if (needsSetup && !setupNum) { setStatus('No one-time setup fee yet - add a setup fee above first.', true); return; }
      if (!isEmbedded || !window.parent.generateProposalPaymentLink) {
        setStatus("Can't generate a link outside the Hub.", true);
        return;
      }
      const clientEmailVal = (genClientEmail && genClientEmail.value.trim()) || '';
      if (billingType === 'plan' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmailVal)) {
        setStatus("Enter the client's billing email first - Stripe emails the invoice and the balance reminder there.", true);
        if (genClientEmail) genClientEmail.focus();
        return;
      }

      const amountDesc = billingType === 'combined'
        ? `a $${setupNum.toLocaleString()} setup fee plus $${monthlyNum.toLocaleString()}/mo`
        : billingType === 'plan'
          ? `one invoice for $${setupNum.toLocaleString()}: a ${depositPct}% deposit of $${(Math.round(setupNum * depositPct) / 100).toLocaleString()} due now and the $${(Math.round(setupNum * (100 - depositPct)) / 100).toLocaleString()} balance due in ${balanceDays} days`
          : billingType === 'deposit'
            ? `a ${depositPct}% deposit of $${(Math.round(setupNum * depositPct) / 100).toLocaleString()} now (project total $${setupNum.toLocaleString()}; the balance link is created later in Contract & Invoice Tracker)`
            : billingType === 'one_time'
              ? `a one-time $${setupNum.toLocaleString()} charge`
              : `$${monthlyNum.toLocaleString()}/mo`;
      const emailWarn = billingType === 'plan'
        ? ` Stripe will EMAIL the invoice to ${clientEmailVal} right now.` : '';
      const confirmed = confirm((linkMode === 'test'
        ? `This creates a TEST Stripe link for ${clientName} - ${amountDesc}. No real charge.`
        : `This creates a LIVE Stripe payment link for ${clientName} - ${amountDesc}. Once they check out, they'll actually be charged.`) + emailWarn + ' Continue?');
      if (!confirmed) return;

      genPaymentLinkBtn.disabled = true;
      const origLabel = genPaymentLinkBtn.textContent;
      genPaymentLinkBtn.textContent = 'Generating...';

      try {
        const result = await window.parent.generateProposalPaymentLink({
          clientName,
          billingType,
          monthlyAmount: needsMonthly ? monthlyNum : undefined,
          setupAmount: needsSetup ? setupNum : undefined,
          serviceLabel,
          depositPercent: isDepositType ? depositPct : undefined,
          balanceDueDays: billingType === 'plan' ? balanceDays : undefined,
          clientEmail: billingType === 'plan' ? clientEmailVal : undefined,
          sendEmail: billingType === 'plan',
          mode: linkMode
        });
        if (propStripeUrl) propStripeUrl.value = result.checkoutUrl;
        saveState();
        const modeWord = linkMode === 'test' ? 'Test' : 'Live';
        const emailNote = result.emailSent
          ? ` Invoice emailed to ${clientEmailVal}.`
          : (result.emailError ? ` The email did NOT send (${result.emailError}) - copy the link and send it yourself.` : '');
        setStatus((result.isNewRecord
          ? `${modeWord} link created and added to Contract & Invoice Tracker as a new client.`
          : `${modeWord} link created and saved to ${clientName}'s existing Tracker record.`) + emailNote, !!result.emailError);
        if (window.parent.showBanner) window.parent.showBanner('success', `${modeWord} payment link created for ${clientName}.`);
      } catch (e) {
        setStatus(e.message || "Couldn't generate a payment link.", true);
      } finally {
        genPaymentLinkBtn.disabled = false;
        genPaymentLinkBtn.textContent = origLabel;
      }
    });
  }

  // Init - persist:false, see calculate()'s own param comment below: this
  // first call is just rendering the totals from whatever loadState()
  // just hydrated, not a real edit, so it must not immediately write
  // back to the parent's clientsDb.
  calculate(false);

  // ── Core Calculation ──
  // persist (default true): whether to also write the recomputed state
  // back to the parent Hub's clientsDb via saveState() at the end of this
  // function. Every *user-driven* call site (checkbox/input change
  // handlers below) wants that - a real edit should sync. The one-time
  // init call above does not: this iframe gets a full reload every time
  // ANY client data changes anywhere in the Hub (see refreshIframeTab in
  // the root app.js), and until this flag existed, that reload's init
  // call to calculate() unconditionally re-saved via window.parent.
  // saveDatabase() even though nothing had actually changed - which
  // produced a fresh Firestore write, which triggered another reload
  // (here or in any other open tab), which saved again, forever. With
  // two tabs open cross-triggering each other's reloads this looped fast
  // enough to hit Firestore's "Write stream exhausted maximum allowed
  // queued writes" error - the "sync bugging out" symptom. A single tab
  // has the same loop, just slower/quieter, so this was silently
  // burning writes even outside that report.
  function calculate(persist = true) {
    let monthly = parseFormattedNumber(baseFee.value);
    let setup = 0;
    let hardCosts = 0; // Cost of goods sold (freelancers, software)
    let pricedServiceCount = 0; // how many selected services have a real per-service cost set
    let sowItems = [];

    // We assume 10% hard cost on base retainer
    hardCosts += monthly * 0.10;

    if (monthly > 0) {
      sowItems.push(`Account Management & Strategic Direction`);
    }

    let hasWebDesign = false;
    let hasSEO = false;

    // Dynamic Services
    serviceCheckboxes.forEach(cb => {
      if (cb.checked) {
        const feeType = cb.getAttribute('data-fee');
        const price = parseInt(cb.getAttribute('data-price')) || 0;
        const val = cb.value.toLowerCase();
        
        if (val.includes('website') || val.includes('landing page')) hasWebDesign = true;
        if (val.includes('seo')) hasSEO = true;

        // A real per-service cost set in Service Pricing Admin always wins
        // over the flat-percentage guesses below - those guesses only
        // exist as a fallback for services nobody's entered a real cost
        // for yet.
        const realCost = parseInt(cb.dataset.cost) || 0;
        const hasRealCost = realCost > 0;
        if (hasRealCost) pricedServiceCount++;

        if (feeType === 'setup') {
          setup += price;
          sowItems.push(`[ONE-TIME] ${cb.value}`);
          hardCosts += hasRealCost ? realCost : price * 0.40; // Assume 40% hard cost for setup projects if no real cost set
        } else {
          monthly += price;
          sowItems.push(cb.value);
          if (hasRealCost) {
            hardCosts += realCost;
          } else if (val.includes('hubspot') || val.includes('sprout') || val.includes('klaviyo')) {
            hardCosts += price; // 100% hard cost for software pass-through
          } else {
            hardCosts += price * 0.30; // 30% hard cost for labor
          }
        }
      }
    });

    // Dynamic Upsell Logic: Recommend SEO if Web Design is checked but SEO is not
    if (hasWebDesign && !hasSEO) {
      document.querySelectorAll('.service-cb').forEach(cb => {
        if (cb.value.toLowerCase().includes('seo')) {
          cb.parentElement.style.border = '1px solid var(--warning)';
          cb.parentElement.style.backgroundColor = 'rgba(245, 158, 11, 0.1)';
          cb.parentElement.title = "Upsell Opportunity: Clients building a website usually need SEO.";
        }
      });
    } else {
      document.querySelectorAll('.service-cb').forEach(cb => {
        cb.parentElement.style.border = '';
        cb.parentElement.style.backgroundColor = '';
        cb.parentElement.title = "";
      });
    }

    // Legacy inputs
    if (spendTier && parseInt(spendTier.value) > 0) {
      monthly += parseInt(spendTier.value);
      hardCosts += parseInt(spendTier.value) * 0.20;
      sowItems.push(`Premium Media Buying Tier`);
    }
    if (blogCount && parseInt(blogCount.value) > 0) {
      monthly += (parseInt(blogCount.value) * 300);
      hardCosts += (parseInt(blogCount.value) * 150);
      sowItems.push(`SEO-Optimized Blog Content`);
    }
    if (socialCount && parseInt(socialCount.value) > 0) {
      monthly += (parseInt(socialCount.value) * 100);
      hardCosts += (parseInt(socialCount.value) * 40);
      sowItems.push(`Organic Social Media Creation`);
    }

    customItemsArray.forEach(item => {
      if (item.type === 'setup') {
        setup += item.price;
        hardCosts += item.price * 0.40;
        sowItems.push(`[ONE-TIME] ${item.name}`);
      } else {
        monthly += item.price;
        hardCosts += item.price * 0.30;
        sowItems.push(item.name);
      }
    });

    if (miscSoftware && parseInt(miscSoftware.value) > 0) {
      monthly += parseInt(miscSoftware.value);
      hardCosts += parseInt(miscSoftware.value); // 100% cost
      sowItems.push(`Misc. Software Pass-through`);
    }

    let discountAmount = 0;
    if (contractTerm && parseInt(contractTerm.value) > 0) {
      const discountPct = parseInt(contractTerm.value);
      discountAmount = Math.round(monthly * (discountPct / 100));
      monthly -= discountAmount;
      sowItems.push(`- ${discountPct}% Commitment Term Discount`);
    }

    if (rushFee && rushFee.checked && setup > 0) {
      const rushAmount = Math.round(setup * 0.25);
      setup += rushAmount;
      hardCosts += rushAmount * 0.50; // Rush costs us more labor
      sowItems.push(`[ONE-TIME] Priority Rush Delivery Turnaround`);
    }

    // Margin Calculation
    const totalRevenue = monthly + setup;
    const profit = totalRevenue - hardCosts;
    const marginPct = totalRevenue > 0 ? Math.round((profit / totalRevenue) * 100) : 0;

    if (toggleMargin && toggleMargin.checked) {
      if(marginBox) {
        marginBox.style.display = 'flex';
        marginBox.style.flexDirection = 'column';
        if(totalHardCosts) totalHardCosts.textContent = "$" + Math.round(hardCosts).toLocaleString();
        if(profitMarginPercent) {
          profitMarginPercent.textContent = marginPct + "%";
          if (marginPct < 40) {
            profitMarginPercent.style.color = '#f68d5f'; // Red if low margin
          } else {
            profitMarginPercent.style.color = 'var(--success)';
          }
        }
        if (marginDataQuality) {
          const checkedCount = Array.from(serviceCheckboxes).filter(cb => cb.checked).length;
          marginDataQuality.textContent = checkedCount > 0
            ? `Based on real cost data for ${pricedServiceCount} of ${checkedCount} selected service${checkedCount === 1 ? '' : 's'} — the rest use estimated cost percentages. Set real costs in Service Pricing Admin.`
            : '';
        }
      }
    } else {
      if(marginBox) marginBox.style.display = 'none';
    }

    // Render Math
    totalMonthlyEl.textContent = "$" + monthly.toLocaleString();
    totalSetupEl.textContent = "$" + setup.toLocaleString();

    sowListEl.innerHTML = '';
    sowItems.forEach(item => {
      const li = document.createElement('li');
      li.textContent = item;
      sowListEl.appendChild(li);
    });

    if (persist) saveState();
  }

  function generateTextOutput() {
    let text = `PROPOSAL: SCOPE OF WORK\nDate: ${currentDateEl.textContent}\n\n`;
    text += `MONTHLY RETAINER: ${totalMonthlyEl.textContent}\n`;
    text += `ONE-TIME SETUP: ${totalSetupEl.textContent}\n\n`;
    text += `INCLUDED SERVICES:\n`;
    const items = sowListEl.querySelectorAll('li');
    items.forEach(item => { text += `- ${item.textContent}\n`; });
    return text;
  }

  function saveState() {
    const checkedValues = [];
    serviceCheckboxes.forEach(cb => { if (cb.checked) checkedValues.push(cb.value); });

    // computedMonthly/computedSetup: the actual dollar totals calculate()
    // just wrote into the DOM, read back the same way generatePDFProposal
    // already does (parse the $ text back to a number) rather than
    // re-deriving them here - saveState() doesn't have access to
    // calculate()'s local monthly/setup variables, and re-running the
    // whole pricing formula (base fee + tier + per-item add-ons + custom
    // items + rush fee + term discount) a second time here would be a
    // second copy of that logic to keep in sync. Nothing previously
    // persisted these - every other field in `state` is a raw input, not
    // a derived total - so there was no way to see proposal $ value
    // without opening this tool and reading the on-screen total. Used by
    // the root Hub's Sales Pipeline Value rollup on Overview Dashboard.
    const monthlyNum = parseInt((totalMonthlyEl.textContent || '').replace(/[^0-9]/g, '')) || 0;
    const setupNum = parseInt((totalSetupEl.textContent || '').replace(/[^0-9]/g, '')) || 0;

    const state = {
      baseFee: baseFee.value,
      computedMonthly: monthlyNum,
      computedSetup: setupNum,
      services: checkedValues,
      spendTier: spendTier ? spendTier.value : "0",
      blogCount: blogCount ? blogCount.value : "0",
      socialCount: socialCount ? socialCount.value : "0",
      contractTerm: contractTerm ? contractTerm.value : "0",
      rushFee: rushFee ? rushFee.checked : false,
      miscSoftware: miscSoftware ? miscSoftware.value : "0",
      customItems: customItemsArray,
      // Text inputs
      clientName: propClientName ? propClientName.value : "",
      contactName: propContactName ? propContactName.value : "",
      note: propNote ? propNote.value : "",
      working: propWorking ? propWorking.value : "",
      opps: propOpps ? propOpps.value : "",
      stripe: propStripeUrl ? propStripeUrl.value : "",
      billingLinkType: genPaymentLinkType ? genPaymentLinkType.value : "recurring",
      billingServiceLabel: genPaymentLinkLabel ? genPaymentLinkLabel.value : "",
      billingEmail: genClientEmail ? genClientEmail.value : "",
      aov: propAov ? propAov.value : "",
      convRate: propConvRate ? propConvRate.value : "",
      startDate: propStartDate ? propStartDate.value : "",
      meetingRecap: propMeetingRecap ? propMeetingRecap.value : "",
      testimonial: propTestimonial ? propTestimonial.value : ""
    };
    if (isEmbedded && parentClient) { parentClient.proposal = state; window.parent.saveDatabase(); window.parent.renderDashboard(); } else { localStorage.setItem('proposal-calc-state-v2', JSON.stringify(state)); }
  }

  function loadState() {
    let saved = null; if (isEmbedded && parentClient && parentClient.proposal && Object.keys(parentClient.proposal).length > 0) { saved = JSON.stringify(parentClient.proposal); } else { saved = localStorage.getItem('proposal-calc-state-v2'); }
    if (saved) {
      try {
        const state = JSON.parse(saved);
        setFormattedValue(baseFee, state.baseFee !== undefined ? state.baseFee : 2500);
        if (spendTier && state.spendTier) spendTier.value = state.spendTier;
        if (blogCount && state.blogCount) blogCount.value = state.blogCount;
        if (socialCount && state.socialCount) socialCount.value = state.socialCount;
        if (contractTerm && state.contractTerm) contractTerm.value = state.contractTerm;
        if (rushFee && state.rushFee !== undefined) rushFee.checked = state.rushFee;
        if (miscSoftware && state.miscSoftware) miscSoftware.value = state.miscSoftware;
        
        if (propClientName && state.clientName) propClientName.value = state.clientName;
        if (propContactName && state.contactName) propContactName.value = state.contactName;
        if (propNote && state.note) propNote.value = state.note;
        if (propWorking && state.working) propWorking.value = state.working;
        if (propOpps && state.opps) propOpps.value = state.opps;
        if (propStripeUrl && state.stripe) propStripeUrl.value = state.stripe;
        if (genPaymentLinkType && state.billingLinkType) { genPaymentLinkType.value = (state.billingLinkType === 'deposit' ? 'plan' : state.billingLinkType); syncDepositRow(); } // 'deposit' (separate balance link) option was retired Dec 2026
        if (genPaymentLinkLabel && state.billingServiceLabel) genPaymentLinkLabel.value = state.billingServiceLabel;
        if (genClientEmail && state.billingEmail) genClientEmail.value = state.billingEmail;
        if (propAov && state.aov) setFormattedValue(propAov, state.aov);
        if (propConvRate && state.convRate) propConvRate.value = state.convRate;
        if (propStartDate && state.startDate) propStartDate.value = state.startDate;
        if (propMeetingRecap && state.meetingRecap) propMeetingRecap.value = state.meetingRecap;
        if (propTestimonial && state.testimonial) propTestimonial.value = state.testimonial;

        if (state.customItems) {
          customItemsArray = state.customItems;
          renderCustomItems();
        }

        const checkedValues = state.services || [];
        serviceCheckboxes.forEach(cb => {
          if (checkedValues.includes(cb.value)) cb.checked = true;
        });
      } catch(e) {}
    }
  }

  // ── 10-PAGE PDF GENERATOR ENGINE ──
  async function generatePDFProposal() {
    pdfBtn.disabled = true;
    const origText = pdfBtn.innerHTML;
    pdfBtn.innerHTML = "⏳ Generating...";

    // Grab values
    const clientName = (propClientName && propClientName.value) ? propClientName.value : "Client";
    const contactName = (propContactName && propContactName.value) ? propContactName.value : "Valued Partner";
    const note = (propNote && propNote.value) ? propNote.value : "Thank you for taking the time to connect with us. We are genuinely excited about what we can build together.";
    const working = (propWorking && propWorking.value) ? propWorking.value : "- Strong foundational brand presence.";
    const opps = (propOpps && propOpps.value) ? propOpps.value : "- Inconsistent posting schedule\n- Lack of conversion-focused funnels";
    const monthlyStr = totalMonthlyEl.textContent;
    const setupStr = totalSetupEl.textContent;
    const stripeUrl = (propStripeUrl && propStripeUrl.value) ? propStripeUrl.value : "#";
    const startDate = (propStartDate && propStartDate.value.trim()) ? propStartDate.value.trim() : "";
    const meetingRecap = (propMeetingRecap && propMeetingRecap.value.trim()) ? propMeetingRecap.value.trim() : "";
    const testimonial = (propTestimonial && propTestimonial.value.trim()) ? propTestimonial.value.trim() : "";
    const monthlyNum = parseInt(monthlyStr.replace(/[^0-9]/g, '')) || 0;

    // Human-readable contract term (e.g. "6-Month Contract"), stripping the
    // "(X% off)" detail that's only meaningful in the config UI dropdown.
    let contractTermLabel = "Month-to-Month";
    if (contractTerm && contractTerm.selectedIndex >= 0) {
      const rawLabel = contractTerm.options[contractTerm.selectedIndex].text;
      contractTermLabel = rawLabel.replace(/\s*\(\d+%\s*off\)\s*$/i, '').trim();
    }

    // ROI projection math
    let roiLines = null;
    if (propAov && propAov.value && propConvRate && propConvRate.value && monthlyNum > 0) {
      const aov = parseFormattedNumber(propAov.value);
      const cr = parseFloat(propConvRate.value) / 100;
      const salesNeeded = Math.ceil(monthlyNum / aov);
      const trafficNeeded = Math.ceil(salesNeeded / cr);
      roiLines = {
        intro: `Based on your current Average Order Value ($${aov}) and Conversion Rate (${(cr * 100).toFixed(1)}%):`,
        bullets: [
          `We only need to generate ${salesNeeded} new sales per month for this entire marketing campaign to break even.`,
          `That requires driving just ${trafficNeeded} qualified visitors to your site.`,
          `Everything beyond that is pure profit growth for ${clientName}.`,
        ],
      };
    }

    // Proposal expiry date - 14 days from the proposal date, used on both
    // the cover page and the urgency line on the Next Steps page.
    const expiryDate = new Date(today.getTime() + 14 * 24 * 60 * 60 * 1000);
    const expiryDateStr = expiryDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    // Tier calculations
    const starterPrice = Math.round(monthlyNum * 0.7);
    const elitePrice = Math.round(monthlyNum * 1.4);

    // Oct 2026 rebuild: switched from a ~200-line hand-built HTML document
    // screenshotted by html2canvas/html2pdf to the shared RevitalPDF module
    // (../shared/pdf-report.js) - see that file for the full rationale
    // (white-on-white text, content sliced mid-sentence at page breaks).
    // This is the longest, most content-heavy document in the Hub's PDF
    // rollout (up to 9 pages), so it leans on RevitalPDF's primitives
    // directly (paragraph/bulletList/tableBlock/calloutBox) rather than
    // trying to preserve the exact 7-page layout of the old HTML version.
    try {
      if (typeof window.RevitalPDF === 'undefined') {
        alert('PDF generator library failed to load. Please check your internet connection or disable ad-blockers.');
        pdfBtn.disabled = false;
        pdfBtn.innerHTML = origText;
        return;
      }

      const r = RevitalPDF.create({ numbered: true,  reportTitle: 'MARKETING PROPOSAL', companyName: clientName });
      const C = r.colors;

      r.coverPage({
        title: 'Marketing Proposal',
        subLine: `Prepared for ${contactName}   |   ${currentDateEl.textContent}`,
        preparedFrom: 'Revital Productions',
        note: `This proposal is valid for 14 days from the date above. Proposal expires: ${expiryDateStr}.`,
      });

      r.newPage();
      r.sectionHeader('A Note From Us');
      r.paragraph(`Hi ${contactName},`, { spaceAfter: 10 });
      r.paragraph(note, { spaceAfter: 20 });

      r.sectionHeader('Who We Are');
      r.paragraph('Revital Productions is a full-service marketing and digital production company. We specialize in helping businesses build a powerful digital presence - from content creation and social media management to paid advertising, SEO, and web design.', { spaceAfter: 10 });
      r.paragraph("We don't just run campaigns. We become an extension of your team - learning your brand, understanding your goals, and building a strategy that actually moves the needle.", { spaceAfter: 14 });
      r.paragraph('What makes us different:', { bold: true, size: 10.5, spaceAfter: 6 });
      r.bulletList([
        'Strategy-first approach - every campaign starts with a clear plan tied to your goals',
        'Full in-house production - content, creative, copy, and ads all under one roof',
        'Transparent reporting - you always know exactly what we are doing and why',
        'Dedicated account management - one point of contact, always available',
      ]);

      if (testimonial) {
        r.newPage();
        r.sectionHeader('What Our Clients Say');
        r.paragraph('"' + testimonial + '"', { italic: true, size: 14, spaceAfter: 10 });
      }

      r.newPage();
      r.sectionHeader('Your Current Situation');
      if (meetingRecap) {
        r.paragraph('Based on Our Conversation', { bold: true, size: 11, spaceAfter: 6 });
        r.paragraph(meetingRecap, { spaceAfter: 14 });
      }
      r.paragraph("What's Working", { bold: true, size: 11, spaceAfter: 6 });
      r.paragraph(working, { spaceAfter: 14 });
      r.paragraph("Opportunities We've Identified", { bold: true, size: 11, spaceAfter: 6 });
      r.paragraph(opps, { spaceAfter: 14 });

      r.sectionHeader('Our Recommended Solution');
      r.paragraph(`Based on our assessment, the fastest path to growth for ${clientName} is to implement a comprehensive strategy focusing on the exact services outlined below.`, { spaceAfter: 10 });
      if (roiLines) {
        r.calloutBox('Value Projection & ROI', roiLines.intro);
        r.bulletList(roiLines.bullets);
      }

      r.newPage();
      r.sectionHeader('Scope of Services');
      r.paragraph('The following scope of work outlines exactly what is included in our proposed engagement.', { spaceAfter: 10 });
      const sowItems = Array.from(sowListEl.querySelectorAll('li')).map(li => li.textContent.trim()).filter(Boolean);
      r.bulletList(sowItems.length ? sowItems : ['No services selected yet.']);

      r.paragraph('What Is Not Included', { bold: true, size: 13, spaceAfter: 8 });
      r.bulletList([
        'Ad spend and advertising platform fees (billed directly to client by the platform)',
        'Software and platform subscription fees (e.g. email marketing tools, scheduling software)',
        'Photography, videography, or on-location production shoots unless listed above',
        'Any services not explicitly listed in the scope above',
      ]);

      r.newPage();
      r.sectionHeader('Investment Tiers');
      r.paragraph('We offer three flexible tiers of partnership. We highly recommend the Professional Package based on our discovery call.', { spaceAfter: 12 });
      r.tableBlock(
        ['Package', 'Investment', 'Details'],
        [
          ['Starter Package', `$${starterPrice.toLocaleString()} / mo`, 'A stripped-down approach focusing only on the absolute essentials to keep momentum going.'],
          ['Professional Package (Recommended - Best Value)', `${monthlyStr} / mo`, `Contract Term: ${contractTermLabel}. The exact Scope of Services outlined on the previous page.`],
          ['Elite Package', `$${elitePrice.toLocaleString()} / mo`, 'Includes everything in Professional, plus doubled ad spend management and aggressive SEO/Content scaling.'],
        ],
        [r.CONTENT_W * 0.3, r.CONTENT_W * 0.2, r.CONTENT_W * 0.5]
      );
      r.paragraph('One-Time Fees', { bold: true, size: 11, spaceAfter: 6 });
      r.tableBlock(['Item', 'Investment'], [['Setup & Onboarding Strategy', setupStr]], [r.CONTENT_W * 0.6, r.CONTENT_W * 0.4]);

      r.newPage();
      r.sectionHeader('Terms & Conditions');
      r.bulletList([
        "Payment is processed via Stripe on the 1st of each month, in advance for that month's services",
        'The first payment is due upon signing and confirms intent to begin services. Work does not begin until the first payment is received.',
        'Written cancellation notice must be received by Revital Productions no later than the 20th of the month to avoid being charged for the following month\'s retainer',
        'Ad spend and advertising platform fees are billed directly to the client by the platform and are entirely separate from Revital Productions management fees',
        'Any services not explicitly listed in the Scope of Services above require a written Change Order before work begins',
        "Revision requests must be submitted through the Submit a Revision Quick Action in the client's Hub portal - not via email or text",
        'Content approvals must be submitted through the Hub portal Approvals tab',
        'Full legal terms are covered in the Statement of Work and Master Service Agreement included with this proposal',
      ]);

      r.newPage();
      r.sectionHeader('Next Steps');
      r.paragraph("Ready to move forward with the Recommended Package? Here's exactly what happens next:", { spaceAfter: 10 });
      r.bulletList([
        'Step 1 - Review this proposal and the included Statement of Work and Master Service Agreement',
        'Step 2 - Sign the Statement of Work and Master Service Agreement',
        'Step 3 - Submit your first payment via the link below to lock in your start date',
        'Step 4 - We send your welcome email and set up your Hub portal (Day 1-2)',
        'Step 5 - Kick-off call to align on strategy (Within 5 days)',
        'Step 6 - We build your campaigns and content (Week 1-2)',
        'Step 7 - We go live (Week 2-3)',
      ]);
      if (startDate) r.paragraph(`Proposed Start Date: ${startDate}`, { bold: true, spaceAfter: 10 });
      if (stripeUrl && stripeUrl !== '#') {
        r.ensureSpace(30);
        r.doc.setFont('helvetica', 'bold'); r.doc.setFontSize(10.5); r.doc.setTextColor.apply(r.doc, C.BLUE);
        r.doc.textWithLink('Submit Payment & Lock In Your Start Date ->', r.MARGIN, r.y + 10, { url: stripeUrl });
        r.y += 26;
      }
      r.paragraph(`This proposal expires on ${expiryDateStr}. Prices and availability are not guaranteed after this date.`, { italic: true, size: 8.5, color: C.GRAY });

      r.save(`${clientName.replace(/\s+/g, '_')}_Proposal_${new Date().toISOString().split('T')[0]}.pdf`);
    } catch (e) {
      console.error("PDF Error:", e);
      alert('An error occurred generating the PDF: ' + (e && e.message ? e.message : e));
    }

    pdfBtn.disabled = false;
    pdfBtn.innerHTML = origText;
  }
});