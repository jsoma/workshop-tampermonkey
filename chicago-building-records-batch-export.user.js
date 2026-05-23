// ==UserScript==
// @name         Chicago Building Records - Batch Download All Tables
// @namespace    https://jsoma.github.io/
// @version      0.4.0
// @description  Paste Chicago addresses, navigate search results, and batch-export building records tables to XLSX.
// @author       Jonathan Soma
// @match        https://webapps1.chicago.gov/buildingrecords/*
// @match        https://webapps1.cityofchicago.org/buildingrecords/*
// @run-at       document-idle
// @require      https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// ==/UserScript==

(function () {
  "use strict";

  if (window.top !== window.self) return;

  const STORE_KEY = "cbrBatchExport:state:v1";
  const LOG_KEY = "cbrBatchExport:logs:v1";
  const MAX_LOGS = 300;
  const MAX_ATTEMPTS = 2;
  const BATCH_ADVANCE_DELAY_MS = 900;
  const DATATABLE_WAIT_MS = 4500;
  const SEARCHING_PAGE_KICK_MS = 3500;

  const TABLE_NAME_BY_ID = {
    resultstable_permits: "Permits",
    resultstable_caseactivity: "Case Activity",
    resultstable_inspections: "Inspections",
    resultstable_violations: "Code Violations",
    resultstable_codeviolations: "Code Violations",
    resultstable_attributes: "Building Attributes",
    resultstable_buildingattributes: "Building Attributes",
    resultstable_rangeaddress: "Range Address",
    resultstable_address: "Address",
  };

  const DEFAULT_STATE = {
    version: 1,
    addresses: [],
    textarea: "",
    currentIndex: 0,
    running: false,
    stopRequested: false,
    pendingSearch: null,
    panelOpen: true,
    lastRunStartedAt: null,
    lastRunFinishedAt: null,
  };

  let state = readState();
  let logs = readLogs();
  let renderTimer = null;
  let automationStarted = false;
  let textareaSaveTimer = null;

  init();

  function init() {
    addStyles();
    installPanel();
    renderAll();
    window.setTimeout(runAutomation, 100);
  }

  function readState() {
    try {
      const raw = GM_getValue(STORE_KEY, {});
      const next = Object.assign({}, DEFAULT_STATE, raw && typeof raw === "object" ? raw : {});
      next.addresses = Array.isArray(next.addresses) ? next.addresses.map(normalizeItem) : [];
      next.currentIndex = clampIndex(next.currentIndex, next.addresses.length);
      next.textarea = typeof next.textarea === "string" ? next.textarea : next.addresses.map(item => item.address).join("\n");
      next.pendingSearch = next.pendingSearch && typeof next.pendingSearch === "object" ? next.pendingSearch : null;
      return next;
    } catch (error) {
      console.warn("[CBR Batch Export] Could not read saved state", error);
      return Object.assign({}, DEFAULT_STATE);
    }
  }

  function readLogs() {
    try {
      const raw = GM_getValue(LOG_KEY, []);
      return Array.isArray(raw) ? raw.slice(-MAX_LOGS) : [];
    } catch (error) {
      return [];
    }
  }

  function saveState() {
    state.currentIndex = clampIndex(state.currentIndex, state.addresses.length);
    GM_setValue(STORE_KEY, state);
    renderSoon();
  }

  function saveLogs() {
    GM_setValue(LOG_KEY, logs.slice(-MAX_LOGS));
  }

  function normalizeItem(item) {
    const address = cleanText(item && (item.address || item.input || ""));
    const status = ["pending", "processing", "visited", "done", "error"].includes(item && item.status)
      ? item.status
      : "pending";

    return {
      address,
      key: canonicalAddress(address),
      status,
      attempts: Number.isFinite(item && item.attempts) ? item.attempts : 0,
      message: cleanText(item && item.message),
      filename: cleanText(item && item.filename),
      lastUrl: cleanText(item && item.lastUrl),
      updatedAt: cleanText(item && item.updatedAt),
      startedAt: cleanText(item && item.startedAt),
      finishedAt: cleanText(item && item.finishedAt),
    };
  }

  function clampIndex(index, length) {
    if (!length) return 0;
    const number = Number.isFinite(Number(index)) ? Number(index) : 0;
    return Math.max(0, Math.min(length - 1, Math.floor(number)));
  }

  function addStyles() {
    GM_addStyle(`
      #cbr-launcher,
      #cbr-panel {
        font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      #cbr-launcher {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483000;
        border: 0;
        border-radius: 6px;
        background: #172033;
        color: #ffffff;
        cursor: pointer;
        font-weight: 800;
        padding: 10px 12px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
      }

      #cbr-panel {
        position: fixed;
        right: 18px;
        bottom: 64px;
        z-index: 2147483000;
        width: min(680px, calc(100vw - 28px));
        max-height: min(820px, calc(100vh - 88px));
        background: #ffffff;
        color: #111827;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        box-shadow: 0 18px 54px rgba(0, 0, 0, 0.32);
        display: none;
        overflow: hidden;
      }

      #cbr-panel[data-open="true"] {
        display: flex;
        flex-direction: column;
      }

      .cbr-panel-header {
        align-items: center;
        background: #172033;
        color: #ffffff;
        display: flex;
        justify-content: space-between;
        gap: 10px;
        padding: 11px 13px;
      }

      .cbr-panel-title {
        font-size: 15px;
        font-weight: 800;
        margin: 0;
      }

      .cbr-panel-subtitle {
        color: #cbd5e1;
        font-size: 12px;
        margin-top: 2px;
      }

      .cbr-panel-body {
        overflow: auto;
        padding: 12px;
      }

      .cbr-grid {
        display: grid;
        grid-template-columns: minmax(230px, 1fr) minmax(260px, 1fr);
        gap: 12px;
      }

      @media (max-width: 760px) {
        .cbr-grid {
          grid-template-columns: 1fr;
        }
      }

      .cbr-label {
        display: block;
        font-weight: 800;
        margin-bottom: 5px;
      }

      #cbr-address-input {
        width: 100%;
        min-height: 144px;
        resize: vertical;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        color: #111827;
        font: 12px/1.42 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        padding: 8px;
      }

      .cbr-button-row {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-top: 8px;
      }

      #cbr-panel button {
        appearance: none;
        border: 0;
        border-radius: 5px;
        cursor: pointer;
        font: 700 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        padding: 7px 9px;
      }

      #cbr-panel button:disabled {
        cursor: not-allowed;
        opacity: 0.45;
      }

      .cbr-primary {
        background: #2563eb;
        color: #ffffff;
      }

      .cbr-danger {
        background: #b91c1c;
        color: #ffffff;
      }

      .cbr-secondary {
        background: #334155;
        color: #ffffff;
      }

      .cbr-muted {
        background: #e2e8f0;
        color: #111827;
      }

      .cbr-status {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 8px;
        white-space: pre-wrap;
      }

      .cbr-note {
        color: #475569;
        font-size: 12px;
        margin: 6px 0 0;
      }

      .cbr-queue {
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        margin-top: 10px;
        max-height: 190px;
        overflow: auto;
      }

      .cbr-queue-row {
        align-items: start;
        border-top: 1px solid #e2e8f0;
        display: grid;
        grid-template-columns: 42px minmax(0, 1fr) 86px;
        gap: 8px;
        padding: 6px 8px;
      }

      .cbr-queue-row:first-child {
        border-top: 0;
      }

      .cbr-queue-row[data-current="true"] {
        background: #eff6ff;
      }

      .cbr-queue-index {
        color: #475569;
        font-variant-numeric: tabular-nums;
      }

      .cbr-queue-address {
        overflow-wrap: anywhere;
      }

      .cbr-badge {
        border-radius: 999px;
        display: inline-block;
        font-size: 11px;
        font-weight: 800;
        padding: 2px 7px;
        text-align: center;
      }

      .cbr-badge[data-status="pending"] {
        background: #e2e8f0;
        color: #334155;
      }

      .cbr-badge[data-status="processing"] {
        background: #dbeafe;
        color: #1d4ed8;
      }

      .cbr-badge[data-status="visited"] {
        background: #fef3c7;
        color: #92400e;
      }

      .cbr-badge[data-status="done"] {
        background: #dcfce7;
        color: #166534;
      }

      .cbr-badge[data-status="error"] {
        background: #fee2e2;
        color: #991b1b;
      }

      #cbr-log {
        background: #0f172a;
        border-radius: 6px;
        color: #e2e8f0;
        font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        height: 210px;
        margin-top: 10px;
        overflow: auto;
        padding: 8px;
        white-space: pre-wrap;
      }

      .cbr-log-line[data-level="error"] {
        color: #fecaca;
      }

      .cbr-log-line[data-level="warn"] {
        color: #fde68a;
      }

      .cbr-log-line[data-level="success"] {
        color: #bbf7d0;
      }
    `);
  }

  function installPanel() {
    if (document.querySelector("#cbr-panel")) return;

    const launcher = document.createElement("button");
    launcher.id = "cbr-launcher";
    launcher.type = "button";
    launcher.textContent = "CBR batch";
    launcher.addEventListener("click", () => {
      state.panelOpen = !state.panelOpen;
      saveState();
    });
    document.body.appendChild(launcher);

    const panel = document.createElement("div");
    panel.id = "cbr-panel";
    panel.innerHTML = `
      <div class="cbr-panel-header">
        <div>
          <div class="cbr-panel-title">Chicago Building Records Batch Export</div>
          <div class="cbr-panel-subtitle">Paste addresses, navigate results, or export every result page.</div>
        </div>
        <button class="cbr-secondary" type="button" data-cbr-action="toggle-panel">Close</button>
      </div>
      <div class="cbr-panel-body">
        <div class="cbr-grid">
          <div>
            <label class="cbr-label" for="cbr-address-input">Addresses</label>
            <textarea id="cbr-address-input" spellcheck="false" placeholder="121 N LaSalle St&#10;1600 W Division St"></textarea>
            <p class="cbr-note">Parsed by line or semicolon. Tabs are OK when pasting from a spreadsheet; commas are preserved inside addresses.</p>
            <div class="cbr-button-row">
              <button class="cbr-muted" type="button" data-cbr-action="parse">Parse / save list</button>
              <button class="cbr-primary" type="button" data-cbr-action="process-all">Process all</button>
              <button class="cbr-danger" type="button" data-cbr-action="stop">Stop</button>
              <button class="cbr-muted" type="button" data-cbr-action="reset-statuses">Reset statuses</button>
            </div>
          </div>
          <div>
            <div class="cbr-label">Status</div>
            <div id="cbr-status" class="cbr-status"></div>
            <div class="cbr-button-row">
              <button class="cbr-secondary" type="button" data-cbr-action="previous">Previous</button>
              <button class="cbr-secondary" type="button" data-cbr-action="next">Next</button>
              <button class="cbr-primary" type="button" data-cbr-action="download-current">Download current</button>
              <button class="cbr-muted" type="button" data-cbr-action="refresh">Refresh scan</button>
              <button class="cbr-muted" type="button" data-cbr-action="clear-log">Clear log</button>
            </div>
          </div>
        </div>
        <div id="cbr-queue" class="cbr-queue"></div>
        <div id="cbr-log"></div>
      </div>
    `;

    panel.addEventListener("click", handlePanelClick);
    const textarea = panel.querySelector("#cbr-address-input");
    textarea.addEventListener("input", () => {
      state.textarea = textarea.value;
      clearTimeout(textareaSaveTimer);
      textareaSaveTimer = window.setTimeout(saveState, 300);
    });

    document.body.appendChild(panel);
  }

  function handlePanelClick(event) {
    const button = event.target.closest("[data-cbr-action]");
    if (!button) return;

    const action = button.getAttribute("data-cbr-action");
    if (action === "toggle-panel") {
      state.panelOpen = !state.panelOpen;
      saveState();
      return;
    }

    if (action === "parse") {
      parseAndSaveAddressList();
      return;
    }

    if (action === "process-all") {
      processAll();
      return;
    }

    if (action === "stop") {
      stopBatch();
      return;
    }

    if (action === "reset-statuses") {
      resetStatuses();
      return;
    }

    if (action === "previous") {
      goRelative(-1);
      return;
    }

    if (action === "next") {
      goRelative(1);
      return;
    }

    if (action === "download-current") {
      downloadCurrentFromButton();
      return;
    }

    if (action === "refresh") {
      logTableScan();
      return;
    }

    if (action === "clear-log") {
      logs = [];
      saveLogs();
      renderAll();
    }
  }

  function renderSoon() {
    clearTimeout(renderTimer);
    renderTimer = window.setTimeout(renderAll, 50);
  }

  function renderAll() {
    const panel = document.querySelector("#cbr-panel");
    const launcher = document.querySelector("#cbr-launcher");
    if (!panel || !launcher) return;

    panel.dataset.open = state.panelOpen ? "true" : "false";
    launcher.textContent = state.running ? "CBR running" : "CBR batch";

    const textarea = document.querySelector("#cbr-address-input");
    if (textarea && document.activeElement !== textarea && textarea.value !== state.textarea) {
      textarea.value = state.textarea || state.addresses.map(item => item.address).join("\n");
    }

    renderStatus();
    renderQueue();
    renderLogs();
    renderButtons();
  }

  function renderButtons() {
    const hasAddresses = state.addresses.length > 0;
    const textarea = document.querySelector("#cbr-address-input");
    const hasPastedInput = parseAddressText(textarea ? textarea.value : state.textarea).length > 0;
    const tables = getTables();
    setButtonDisabled("process-all", (!hasAddresses && !hasPastedInput) || state.running);
    setButtonDisabled("stop", !state.running);
    setButtonDisabled("previous", !hasAddresses || state.currentIndex <= 0);
    setButtonDisabled("next", !hasAddresses || state.currentIndex >= state.addresses.length - 1);
    setButtonDisabled("download-current", !tables.length);
    setButtonDisabled("reset-statuses", !hasAddresses || state.running);
  }

  function setButtonDisabled(action, disabled) {
    const button = document.querySelector(`[data-cbr-action="${action}"]`);
    if (button) button.disabled = Boolean(disabled);
  }

  function renderStatus() {
    const statusBox = document.querySelector("#cbr-status");
    if (!statusBox) return;

    const counts = countStatuses();
    const page = describePage();
    const current = state.addresses[state.currentIndex];
    const currentLine = current
      ? `${state.currentIndex + 1}/${state.addresses.length}: ${current.address}`
      : "(no address list saved)";

    statusBox.textContent = [
      `Page: ${page}`,
      `Batch: ${state.running ? "running" : "idle"}`,
      `Current: ${currentLine}`,
      `Counts: ${counts.pending} pending, ${counts.processing} processing, ${counts.visited} visited, ${counts.done} done, ${counts.error} error`,
      `Tables on page: ${getTables().length}`,
    ].join("\n");
  }

  function renderQueue() {
    const queue = document.querySelector("#cbr-queue");
    if (!queue) return;

    if (!state.addresses.length) {
      queue.innerHTML = `<div class="cbr-queue-row"><div></div><div class="cbr-queue-address">No saved addresses yet.</div><div></div></div>`;
      return;
    }

    queue.innerHTML = state.addresses.map((item, index) => `
      <div class="cbr-queue-row" data-current="${index === state.currentIndex ? "true" : "false"}">
        <div class="cbr-queue-index">${index + 1}</div>
        <div class="cbr-queue-address">${escapeHtml(item.address)}${item.message ? `<div class="cbr-note">${escapeHtml(item.message)}</div>` : ""}</div>
        <div><span class="cbr-badge" data-status="${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></div>
      </div>
    `).join("");
  }

  function renderLogs() {
    const logBox = document.querySelector("#cbr-log");
    if (!logBox) return;

    logBox.innerHTML = logs.slice(-MAX_LOGS).map(entry => {
      const time = entry.ts ? new Date(entry.ts).toLocaleTimeString() : "";
      return `<div class="cbr-log-line" data-level="${escapeHtml(entry.level || "info")}">[${escapeHtml(time)}] ${escapeHtml(entry.message || "")}</div>`;
    }).join("");
    logBox.scrollTop = logBox.scrollHeight;
  }

  function parseAndSaveAddressList() {
    const textarea = document.querySelector("#cbr-address-input");
    const text = textarea ? textarea.value : state.textarea;
    const addresses = parseAddressText(text);

    state.textarea = text;
    state.addresses = addresses.map(address => normalizeItem({ address }));
    state.currentIndex = 0;
    state.running = false;
    state.stopRequested = false;
    state.pendingSearch = null;
    saveState();

    log(`Saved ${state.addresses.length} address(es) from pasted list.`, state.addresses.length ? "success" : "warn");
  }

  function parseAddressText(text) {
    const seen = new Set();
    const out = [];

    String(text || "")
      .replace(/\r/g, "\n")
      .split(/\n|;+/)
      .map(line => normalizeAddressLine(line))
      .filter(Boolean)
      .forEach(address => {
        const key = canonicalAddress(address);
        if (key === "ADDRESS" || key === "FULL ADDRESS" || key === "BUILDING ADDRESS") return;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(address);
      });

    return out;
  }

  function normalizeAddressLine(line) {
    let value = cleanText(line)
      .replace(/^[-*]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/^["']|["']$/g, "");

    if (value.includes("\t")) {
      const cells = value.split("\t").map(cleanText).filter(Boolean);
      value = cells.find(cell => /\d/.test(cell)) || cells[0] || "";
    }

    return cleanText(value);
  }

  function processAll() {
    const textarea = document.querySelector("#cbr-address-input");
    const text = textarea ? textarea.value : state.textarea;
    const parsed = parseAddressText(text);

    if (parsed.length && (state.addresses.length === 0 || text !== state.textarea)) {
      state.textarea = text;
      state.addresses = parsed.map(address => normalizeItem({ address }));
      state.currentIndex = 0;
    }

    if (!state.addresses.length) {
      log("No addresses to process. Paste addresses and click Parse / save list first.", "error");
      return;
    }

    state.running = true;
    state.stopRequested = false;
    state.lastRunStartedAt = new Date().toISOString();
    state.lastRunFinishedAt = null;

    let nextIndex = findNextProcessableIndex(state.currentIndex);
    if (nextIndex < 0) {
      state.addresses = state.addresses.map(item => Object.assign({}, item, {
        status: "pending",
        attempts: 0,
        message: "",
        filename: "",
        startedAt: "",
        finishedAt: "",
      }));
      nextIndex = 0;
      log("All addresses were already complete. Resetting statuses and starting again.", "warn");
    }

    saveState();
    navigateToAddress(nextIndex, "batch");
  }

  function stopBatch() {
    state.running = false;
    state.stopRequested = true;
    state.pendingSearch = null;

    const current = state.addresses[state.currentIndex];
    if (current && current.status === "processing") {
      current.status = "pending";
      current.message = "Stopped before completion";
      current.updatedAt = new Date().toISOString();
    }

    saveState();
    log("Batch stopped by user.", "warn");
  }

  function resetStatuses() {
    state.addresses = state.addresses.map(item => Object.assign({}, item, {
      status: "pending",
      attempts: 0,
      message: "",
      filename: "",
      lastUrl: "",
      startedAt: "",
      finishedAt: "",
      updatedAt: "",
    }));
    state.pendingSearch = null;
    state.running = false;
    state.stopRequested = false;
    saveState();
    log("Reset all address statuses to pending.", "success");
  }

  function goRelative(delta) {
    if (!state.addresses.length) return;
    const nextIndex = clampIndex(state.currentIndex + delta, state.addresses.length);
    navigateToAddress(nextIndex, "manual");
  }

  async function downloadCurrentFromButton() {
    try {
      const result = await downloadAllTables({
        source: "manual",
        index: state.addresses.length ? state.currentIndex : null,
        queuedAddress: state.addresses[state.currentIndex]?.address || "",
      });
      log(`Downloaded ${result.filename}.`, "success");
    } catch (error) {
      log(`Download failed: ${error.message}`, "error");
      alert(`Download failed: ${error.message}`);
    }
  }

  function navigateToAddress(index, mode) {
    const item = state.addresses[index];
    if (!item) return;

    automationStarted = false;
    state.currentIndex = index;
    state.pendingSearch = {
      index,
      address: item.address,
      mode,
      createdAt: new Date().toISOString(),
    };

    if (mode === "batch") {
      item.status = "processing";
      item.attempts = (item.attempts || 0) + 1;
      item.message = "Searching";
      item.startedAt = new Date().toISOString();
      item.updatedAt = item.startedAt;
    } else {
      state.running = false;
      state.stopRequested = false;
      item.status = item.status === "done" ? "done" : "visited";
      item.message = "Manual navigation";
      item.updatedAt = new Date().toISOString();
    }

    saveState();
    log(`${mode === "batch" ? "Processing" : "Opening"} ${index + 1}/${state.addresses.length}: ${item.address}`);

    if (isAgreementPage() || isSearchFormPage()) {
      window.setTimeout(runAutomation, 80);
      return;
    }

    location.assign(buildSearchUrl());
  }

  async function runAutomation() {
    if (automationStarted) return;

    if (state.pendingSearch && isAgreementPage()) {
      automationStarted = true;
      submitAgreement();
      return;
    }

    if (state.pendingSearch && isSearchValidationErrorPage()) {
      automationStarted = true;
      const message = getSearchValidationErrorText() || "Address validation failed";
      markCurrentError(message, true);
      clearPendingSearch();
      advanceAfterCurrent();
      return;
    }

    if (state.pendingSearch && isSearchFormPage()) {
      automationStarted = true;
      submitSearchAddress(state.pendingSearch.address);
      return;
    }

    if (state.pendingSearch && isSearchingDatabasePage()) {
      automationStarted = true;
      log("Search validation succeeded. Waiting for the database result page.");
      kickSearchingPageIfNeeded();
      return;
    }

    if (state.pendingSearch && isResultPage()) {
      automationStarted = true;
      if (state.pendingSearch.mode === "batch" && state.running) {
        await processCurrentResultPage();
      } else {
        markCurrentVisited();
        clearPendingSearch();
        log("Result page loaded for manual navigation.", "success");
      }
    }
  }

  function submitAgreement() {
    const form = document.querySelector("form#agreement");
    if (!form) return;

    const yes = form.querySelector("input[name='agreement'][value='Y']");
    if (yes) {
      yes.checked = true;
      yes.dispatchEvent(new Event("change", { bubbles: true }));
    }

    log("Agreement page detected. Accepting terms to continue queued search.");
    requestSubmit(form);
  }

  function submitSearchAddress(address) {
    const form = document.querySelector("form#search");
    const input = form && form.querySelector("#fullAddress");
    const submit = form && form.querySelector("button[type='submit'], input[type='submit']");

    if (!form || !input) {
      markCurrentError("Search form was not found");
      clearPendingSearch();
      advanceAfterCurrent();
      return;
    }

    input.value = address;
    ["input", "change", "keyup"].forEach(type => {
      input.dispatchEvent(new Event(type, { bubbles: true }));
    });

    if (submit) {
      submit.disabled = false;
      submit.removeAttribute("disabled");
    }

    log(`Submitting address search: ${address}`);
    window.setTimeout(() => requestSubmit(form, submit), 80);
  }

  function kickSearchingPageIfNeeded() {
    window.setTimeout(() => {
      if (!isSearchingDatabasePage()) return;

      const form = document.querySelector("form#addressSeachForm, form[name='addressSeachForm']");
      if (!form) return;

      log("Still on the searching page; submitting the normalized-address form again.", "warn");
      form.method = "POST";
      form.action = "doSearch";
      requestSubmit(form);
    }, SEARCHING_PAGE_KICK_MS);
  }

  async function processCurrentResultPage() {
    const item = state.addresses[state.currentIndex];
    if (!item) return;

    try {
      await waitForDataTables();

      if (!state.running || state.stopRequested) {
        log("Batch stopped before export.", "warn");
        return;
      }

      const result = await downloadAllTables({
        source: "batch",
        index: state.currentIndex,
        queuedAddress: item.address,
      });

      item.status = "done";
      item.message = `${result.tableCount} table(s), ${result.rowCount} row(s)`;
      item.filename = result.filename;
      item.lastUrl = location.href;
      item.finishedAt = new Date().toISOString();
      item.updatedAt = item.finishedAt;
      clearPendingSearch(false);
      saveState();
      log(`Finished ${state.currentIndex + 1}/${state.addresses.length}: ${item.address}`, "success");
      advanceAfterCurrent();
    } catch (error) {
      markCurrentError(error.message);
      clearPendingSearch(false);
      saveState();
      advanceAfterCurrent();
    }
  }

  function advanceAfterCurrent() {
    if (!state.running || state.stopRequested) {
      state.running = false;
      state.lastRunFinishedAt = new Date().toISOString();
      saveState();
      return;
    }

    const nextIndex = findNextProcessableIndex(state.currentIndex + 1);
    if (nextIndex < 0) {
      state.running = false;
      state.pendingSearch = null;
      state.lastRunFinishedAt = new Date().toISOString();
      saveState();
      log("Batch complete.", "success");
      return;
    }

    saveState();
    window.setTimeout(() => navigateToAddress(nextIndex, "batch"), BATCH_ADVANCE_DELAY_MS);
  }

  function findNextProcessableIndex(startIndex) {
    const start = clampIndex(startIndex, state.addresses.length || 1);

    for (let i = start; i < state.addresses.length; i += 1) {
      if (["pending", "visited"].includes(state.addresses[i].status)) return i;
    }

    for (let i = 0; i < start; i += 1) {
      if (["pending", "visited"].includes(state.addresses[i].status)) return i;
    }

    for (let i = start; i < state.addresses.length; i += 1) {
      const item = state.addresses[i];
      if (item.status === "error" && (item.attempts || 0) < MAX_ATTEMPTS) return i;
    }

    for (let i = 0; i < start; i += 1) {
      const item = state.addresses[i];
      if (item.status === "error" && (item.attempts || 0) < MAX_ATTEMPTS) return i;
    }

    return -1;
  }

  function markCurrentVisited() {
    const item = state.addresses[state.currentIndex];
    if (!item) return;

    if (item.status !== "done") item.status = "visited";
    item.message = "Result page loaded";
    item.lastUrl = location.href;
    item.updatedAt = new Date().toISOString();
    saveState();
  }

  function markCurrentError(message, terminal = false) {
    const item = state.addresses[state.currentIndex];
    const cleaned = cleanText(message || "Unknown error");

    if (item) {
      item.status = "error";
      item.message = cleaned;
      if (terminal) item.attempts = Math.max(item.attempts || 0, MAX_ATTEMPTS);
      item.lastUrl = location.href;
      item.finishedAt = new Date().toISOString();
      item.updatedAt = item.finishedAt;
    }

    saveState();
    log(`Error on ${state.currentIndex + 1}/${state.addresses.length}: ${cleaned}`, "error");
  }

  function clearPendingSearch(save = true) {
    state.pendingSearch = null;
    if (save) saveState();
  }

  function countStatuses() {
    return state.addresses.reduce((counts, item) => {
      counts[item.status] = (counts[item.status] || 0) + 1;
      return counts;
    }, { pending: 0, processing: 0, visited: 0, done: 0, error: 0 });
  }

  function describePage() {
    if (isAgreementPage()) return "agreement";
    if (isSearchValidationErrorPage()) return "search form with validation error";
    if (isSearchFormPage()) return "search form";
    if (isSearchingDatabasePage()) return "searching database";
    if (isResultPage()) return "result page";
    return location.pathname;
  }

  function isAgreementPage() {
    return Boolean(document.querySelector("form#agreement"));
  }

  function isSearchFormPage() {
    const form = document.querySelector("form#search");
    const input = form && form.querySelector("#fullAddress");
    return Boolean(form && input && !input.readOnly);
  }

  function isSearchValidationErrorPage() {
    return isSearchFormPage() && /address match was not found|valid city of chicago address/i.test(document.body.textContent || "");
  }

  function getSearchValidationErrorText() {
    const rows = [...document.querySelectorAll("form#search p, form#search .error, form#search .alert")];
    const hit = rows.map(row => cleanText(row.textContent)).find(text => /not found|valid city/i.test(text));
    if (hit) return hit;
    return "The address match was not found.";
  }

  function isSearchingDatabasePage() {
    return Boolean(
      document.querySelector("form#addressSeachForm, form[name='addressSeachForm']") &&
      /searching database/i.test(document.body.textContent || "")
    );
  }

  function isResultPage() {
    if (getTables().length) return true;
    return /Input Address/i.test(document.body.textContent || "") && Boolean(document.querySelector("a[href='javascript:window.print();']"));
  }

  function buildSearchUrl() {
    return new URL("/buildingrecords/search", location.origin).href;
  }

  function requestSubmit(form, submitter) {
    if (form.requestSubmit) {
      form.requestSubmit(submitter || undefined);
    } else if (submitter && typeof submitter.click === "function") {
      submitter.click();
    } else {
      form.submit();
    }
  }

  async function waitForDataTables() {
    const started = Date.now();

    while (Date.now() - started < DATATABLE_WAIT_MS) {
      const tables = getTables();
      if (!tables.length) return;

      const dataTablesReady = !window.jQuery ||
        !window.jQuery.fn ||
        !window.jQuery.fn.dataTable ||
        tables.every(table => window.jQuery.fn.dataTable.isDataTable(table));

      if (dataTablesReady) return;
      await sleep(150);
    }
  }

  function logTableScan() {
    const tables = getTables();
    const lines = tables.map(table => {
      const dt = getDataTablesInstance(table);
      const dtCount = dt ? dt.rows().data().length : "n/a";
      const domCount = table.querySelectorAll("tbody tr").length;
      return `${table.id || "(no id)"}: ${findSectionTitleForTable(table)}; DOM rows ${domCount}; DataTables rows ${dtCount}`;
    });

    log(`Table scan: ${tables.length} table(s).${lines.length ? " " + lines.join(" | ") : ""}`);
  }

  async function downloadAllTables(options = {}) {
    log("Starting export.");
    await waitForDataTables();

    const tables = getTables();
    if (!tables.length) {
      throw new Error("No result tables found on this page");
    }

    log(`Found ${tables.length} table(s).`);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, makeMetadataSheet(tables, options), "Export Metadata");

    let rowCount = 0;
    for (const table of tables) {
      await sleep(35);
      const result = makeSheetForTable(table);
      rowCount += result.rowCount;
      XLSX.utils.book_append_sheet(wb, result.sheet, uniqueSheetName(wb, result.title));
    }

    const filename = makeFilename(options);
    log(`Writing ${filename}.`);
    XLSX.writeFile(wb, filename);
    await sleep(250);

    return {
      filename,
      tableCount: tables.length,
      rowCount,
    };
  }

  function makeMetadataSheet(tables, options = {}) {
    const queueItem = Number.isInteger(options.index) ? state.addresses[options.index] : null;
    const rangeAddresses = getRangeAddresses();

    const rows = [
      ["Exported at", new Date().toISOString()],
      ["Page URL", location.href],
      ["Queued address", options.queuedAddress || queueItem?.address || ""],
      ["Detected input address", getInputAddress()],
      ["Batch position", Number.isInteger(options.index) ? `${options.index + 1} of ${state.addresses.length}` : ""],
      ["Source", options.source || "manual"],
      ["Tables detected", tables.length],
      [],
      ["Range addresses"],
      ...rangeAddresses.map(address => [address]),
      [],
      ["Table ID", "Detected name", "DOM rows", "DataTables rows"],
      ...tables.map(table => {
        const dt = getDataTablesInstance(table);
        return [
          table.id || "",
          findSectionTitleForTable(table),
          table.querySelectorAll("tbody tr").length,
          dt ? dt.rows().data().length : "",
        ];
      }),
    ];

    return XLSX.utils.aoa_to_sheet(rows);
  }

  function makeSheetForTable(table) {
    const title = findSectionTitleForTable(table);
    let extracted = null;

    try {
      extracted = extractWithDataTables(table);
    } catch (error) {
      log(`${title}: DataTables extraction failed, falling back to DOM. ${error.message}`, "warn");
    }

    if (!extracted) {
      extracted = extractFromDom(table);
    }

    const normalized = normalizeRows(extracted.headers, extracted.rows);
    log(`${title}: ${normalized.rows.length} rows, ${normalized.headers.length} columns via ${extracted.method}`);

    const headers = [
      "_row_background_color",
      ...normalized.headers.flatMap(header => [
        header,
        `${header}__urls`,
      ]),
    ];

    const aoa = [
      ["Section", title],
      ["Table ID", table.id || ""],
      ["Extraction method", extracted.method],
      ["Rows", normalized.rows.length],
      ["Columns", normalized.headers.length],
      [],
      headers,
      ...normalized.rows.map(row => {
        const out = [row.backgroundColor || ""];
        for (const cell of row.cells) {
          out.push(cell.text || "");
          out.push((cell.urls || []).join("\n"));
        }
        return out;
      }),
    ];

    const sheet = XLSX.utils.aoa_to_sheet(aoa);

    normalized.rows.forEach((row, rowIndex) => {
      const excelRowNumber = rowIndex + 8;

      row.cells.forEach((cell, cellIndex) => {
        if (cell.urls && cell.urls.length === 1) {
          const textColIndex = 1 + cellIndex * 2;
          const address = XLSX.utils.encode_cell({
            r: excelRowNumber - 1,
            c: textColIndex,
          });

          if (sheet[address]) {
            sheet[address].l = {
              Target: cell.urls[0],
              Tooltip: cell.urls[0],
            };
          }
        }
      });
    });

    sheet["!cols"] = headers.map((header, index) => {
      if (header === "_row_background_color") return { wch: 24 };
      if (header.endsWith("__urls")) return { wch: 50 };

      const sampleValues = normalized.rows.slice(0, 100).map(row => {
        const cellIndex = Math.floor((index - 1) / 2);
        return row.cells[cellIndex]?.text || "";
      });

      const maxLen = Math.max(
        header.length,
        ...sampleValues.map(value => cleanText(value).length)
      );

      return { wch: Math.min(Math.max(maxLen + 2, 12), 70) };
    });

    return {
      title,
      sheet,
      rowCount: normalized.rows.length,
    };
  }

  function getTables() {
    return [...document.querySelectorAll("table[id^='resultstable_']")]
      .filter(table => table.querySelector("tr"));
  }

  function getDataTablesInstance(table) {
    if (!window.jQuery) return null;
    if (!window.jQuery.fn) return null;
    if (!window.jQuery.fn.dataTable) return null;
    if (!window.jQuery.fn.dataTable.isDataTable(table)) return null;
    return window.jQuery(table).DataTable();
  }

  function extractWithDataTables(table) {
    const dt = getDataTablesInstance(table);
    if (!dt) return null;

    const headers = dt
      .columns()
      .header()
      .toArray()
      .map(th => cleanText(th.textContent));

    const rows = [];
    const nodes = dt.rows({ search: "applied", order: "applied" }).nodes().toArray();
    const data = dt.rows({ search: "applied", order: "applied" }).data();

    for (let i = 0; i < data.length; i += 1) {
      const tr = nodes[i];

      if (tr) {
        rows.push(rowFromTr(tr));
        continue;
      }

      const raw = data[i];
      const rawCells = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object"
          ? Object.values(raw)
          : [raw];

      rows.push({
        backgroundColor: "",
        cells: rawCells.map(value => {
          const html = String(value ?? "");
          const tmp = document.createElement("div");
          tmp.innerHTML = html;
          const links = extractLinksFromElement(tmp);
          const text = cleanText(tmp.textContent || html);

          return {
            text,
            links,
            urls: links.map(link => link.url),
            linkTexts: links.map(link => link.text).filter(Boolean),
            backgroundColor: "",
          };
        }),
      });
    }

    return {
      headers,
      rows,
      method: "DataTables API + DOM nodes",
    };
  }

  function extractFromDom(table) {
    const headers = extractHeadersFromDom(table);
    let trs = [...table.querySelectorAll("tbody tr")];

    if (!trs.length) {
      trs = [...table.querySelectorAll("tr")].slice(1);
    }

    const rows = trs
      .filter(tr => !tr.classList.contains("child"))
      .map(rowFromTr)
      .filter(row => row.cells.some(cell => cell.text || cell.urls.length));

    return {
      headers,
      rows,
      method: "DOM",
    };
  }

  function extractHeadersFromDom(table) {
    let headers = [...table.querySelectorAll("thead th, thead td")]
      .map(cell => cleanText(cell.textContent));

    if (!headers.length) {
      const firstRow = table.querySelector("tr");
      if (firstRow) {
        headers = [...firstRow.querySelectorAll("th, td")]
          .map(cell => cleanText(cell.textContent));
      }
    }

    return headers;
  }

  function rowFromTr(tr) {
    const rowBackgroundColor = getElementBackgroundColor(tr);

    const cells = [...tr.querySelectorAll("th, td")].map(cell => {
      const value = cellValueFromElement(cell);
      value.backgroundColor = getElementBackgroundColor(cell) || rowBackgroundColor;
      return value;
    });

    return {
      backgroundColor: rowBackgroundColor,
      cells,
    };
  }

  function normalizeRows(headers, rowObjects) {
    const maxCells = Math.max(
      headers.length,
      1,
      ...rowObjects.map(row => row.cells.length)
    );

    const outHeaders = [...headers];
    while (outHeaders.length < maxCells) {
      outHeaders.push(`Column ${outHeaders.length + 1}`);
    }

    const seen = {};
    const uniqueHeaders = outHeaders.slice(0, maxCells).map((header, index) => {
      const base = cleanText(header) || `Column ${index + 1}`;
      if (!seen[base]) {
        seen[base] = 1;
        return base;
      }

      seen[base] += 1;
      return `${base} ${seen[base]}`;
    });

    const rows = rowObjects.map(row => {
      const cells = row.cells.slice(0, maxCells);

      while (cells.length < maxCells) {
        cells.push({
          text: "",
          links: [],
          urls: [],
          linkTexts: [],
          backgroundColor: row.backgroundColor || "",
        });
      }

      return {
        backgroundColor: row.backgroundColor || "",
        cells,
      };
    });

    return {
      headers: uniqueHeaders,
      rows,
    };
  }

  function cellValueFromElement(cell) {
    const text = cleanText(cell.textContent);
    const links = extractLinksFromElement(cell);

    return {
      text,
      links,
      urls: links.map(link => link.url),
      linkTexts: links.map(link => link.text).filter(Boolean),
    };
  }

  function extractLinksFromElement(el) {
    return [...el.querySelectorAll("a[href]")]
      .map(a => ({
        text: cleanText(a.textContent),
        url: absoluteUrl(a.getAttribute("href")),
      }))
      .filter(link => link.url);
  }

  function getElementBackgroundColor(el) {
    let node = el;

    while (node && node !== document.documentElement) {
      const color = window.getComputedStyle(node).backgroundColor;

      if (
        color &&
        color !== "transparent" &&
        color !== "rgba(0, 0, 0, 0)" &&
        color !== "inherit"
      ) {
        return color;
      }

      node = node.parentElement;
    }

    return "";
  }

  function getInputAddress() {
    const heading = findHeading(/^\s*Input Address\s*$/i);
    const container = heading && heading.closest(".city-row, .city-row-title, div");
    const paragraph = container && container.querySelector("p");
    if (paragraph) return cleanText(paragraph.textContent);

    const input = document.querySelector("#fullAddress");
    if (input && input.value) return cleanText(input.value);

    return "";
  }

  function getRangeAddresses() {
    const heading = findHeading(/^\s*Range address\s*$/i);
    const container = heading && heading.closest(".city-row, .city-row-title, div");
    if (!container) return [];

    return [...container.querySelectorAll("p")]
      .map(p => cleanText(p.textContent))
      .filter(Boolean);
  }

  function findHeading(pattern) {
    return [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .find(node => pattern.test(cleanText(node.textContent)));
  }

  function findSectionTitleForTable(table) {
    if (TABLE_NAME_BY_ID[table.id]) return TABLE_NAME_BY_ID[table.id];

    let node = table.closest(".city-row");

    while (node && node.previousElementSibling) {
      node = node.previousElementSibling;

      if (node.matches(".city-row-title")) {
        const title = cleanText(node.textContent);
        if (title) return title;
      }
    }

    return table.id || "Table";
  }

  function makeFilename(options = {}) {
    const queuePrefix = Number.isInteger(options.index)
      ? `${String(options.index + 1).padStart(3, "0")}_`
      : "";

    const address = options.queuedAddress || getInputAddress() || "chicago_building_records";
    const slug = cleanText(address)
      .replace(/[^a-z0-9]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 80) || "chicago_building_records";

    const date = new Date().toISOString().slice(0, 10);
    return `${queuePrefix}${slug}_${date}.xlsx`;
  }

  function safeSheetName(name) {
    const cleaned = cleanText(name || "Sheet")
      .replace(/[\\/?*\[\]:]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    return (cleaned || "Sheet").slice(0, 31);
  }

  function uniqueSheetName(workbook, desiredName) {
    const existing = new Set(workbook.SheetNames);
    const base = safeSheetName(desiredName);
    let name = base;
    let i = 2;

    while (existing.has(name)) {
      const suffix = ` ${i}`;
      name = base.slice(0, 31 - suffix.length) + suffix;
      i += 1;
    }

    return name;
  }

  function cleanText(value) {
    if (value == null) return "";

    value = String(value);

    if (/<[a-z][\s\S]*>/i.test(value)) {
      const tmp = document.createElement("div");
      tmp.innerHTML = value;
      value = tmp.textContent || tmp.innerText || "";
    }

    return value
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s+/g, "\n")
      .trim();
  }

  function canonicalAddress(address) {
    return cleanText(address)
      .toUpperCase()
      .replace(/[.,#]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function absoluteUrl(href) {
    if (!href) return "";

    try {
      return new URL(href, location.href).href;
    } catch (error) {
      return href;
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function sleep(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
  }

  function log(message, level = "info") {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message: cleanText(message),
    };

    logs.push(entry);
    logs = logs.slice(-MAX_LOGS);
    saveLogs();
    renderSoon();

    const consoleMethod = level === "error" ? "error" : level === "warn" ? "warn" : "log";
    console[consoleMethod](`[CBR Batch Export] ${entry.message}`);
  }
})();
