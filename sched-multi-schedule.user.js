// ==UserScript==
// @name         Dataharvest 2026 Multi Schedule
// @namespace    https://dataharvest26.sched.com/
// @version      0.1.0
// @description  Local Dataharvest planner that allows multiple sessions in the same Sched time block.
// @author       Jonathan Soma
// @match        https://dataharvest26.sched.com/*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_setClipboard
// ==/UserScript==

(function () {
  "use strict";

  const STORE_KEY = "dh26MultiSchedule:v1";
  const SETTINGS_KEY = "dh26MultiSchedule:settings:v1";
  const EVENT_HOST = "https://dataharvest26.sched.com";
  const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "Europe/Brussels",
  });
  const TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Europe/Brussels",
    timeZoneName: "short",
  });

  const defaultSettings = {
    panelOpen: false,
    onlyPicked: false,
    showNativeWarning: true,
    autoHydrate: true,
  };

  let store = loadStore();
  let settings = loadSettings();
  let saveTimer = null;
  let renderTimer = null;
  let observer = null;

  init();

  function init() {
    addStyles();
    installShell();
    enhanceCurrentPage();
    patchMySchedulePage();
    renderAll();

    observer = new MutationObserver(scheduleEnhance);
    observer.observe(document.body, { childList: true, subtree: true });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && settings.panelOpen) {
        settings.panelOpen = false;
        saveSettings();
        renderAll();
      }
    });
  }

  function scheduleEnhance() {
    clearTimeout(renderTimer);
    renderTimer = window.setTimeout(function () {
      enhanceCurrentPage();
      patchMySchedulePage();
      renderAll();
    }, 150);
  }

  function loadStore() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      return {
        version: 1,
        updatedAt: parsed.updatedAt || null,
        sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
      };
    } catch (error) {
      console.warn("[DH26] Could not read local schedule", error);
      return { version: 1, updatedAt: null, sessions: {} };
    }
  }

  function loadSettings() {
    try {
      return Object.assign(
        {},
        defaultSettings,
        JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")
      );
    } catch (error) {
      return Object.assign({}, defaultSettings);
    }
  }

  function saveStore() {
    store.updatedAt = new Date().toISOString();
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  }

  function saveStoreSoon() {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveStore, 50);
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function addStyles() {
    const css = `
      .dh26-pick-button {
        appearance: none;
        border: 1px solid #2f6f6a;
        background: #ffffff;
        color: #17413d;
        border-radius: 4px;
        cursor: pointer;
        font: 700 11px/1.1 Inter, Arial, sans-serif;
        margin: 2px 6px 2px 0;
        padding: 4px 7px;
        vertical-align: middle;
        white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
      }

      .dh26-pick-button:hover,
      .dh26-pick-button:focus {
        border-color: #173d39;
        outline: 2px solid rgba(47, 111, 106, 0.24);
        outline-offset: 1px;
      }

      .dh26-pick-button[data-picked="true"] {
        background: #2f6f6a;
        color: #ffffff;
      }

      .event.dh26-enhanced-host,
      .sched-page-grid-event.dh26-enhanced-host,
      .list-single__event.dh26-enhanced-host {
        position: relative;
      }

      .event.dh26-enhanced-host > a.name {
        display: block;
        padding-right: 72px;
      }

      .event.dh26-enhanced-host > .dh26-pick-button,
      .list-single__event.dh26-enhanced-host > .dh26-pick-button {
        position: absolute;
        right: 8px;
        top: 8px;
        z-index: 8;
        margin: 0;
        min-width: 52px;
        text-align: center;
      }

      .list-single__event.dh26-enhanced-host {
        padding-right: 78px;
      }

      .sched-page-grid-event .dh26-pick-button {
        position: absolute;
        right: 4px;
        top: 4px;
        z-index: 8;
        margin: 0;
      }

      .sched-page-grid-event {
        position: relative;
      }

      .event.dh26-picked,
      .sched-page-grid-event.dh26-picked,
      .list-single__event.dh26-picked {
        box-shadow: inset 0 0 0 3px #2f6f6a, 0 1px 3px rgba(0, 0, 0, 0.18) !important;
      }

      .dh26-only-picked .event:not(.dh26-picked),
      .dh26-only-picked .sched-page-grid-event:not(.dh26-picked) {
        display: none !important;
      }

      #dh26-launcher {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483000;
        border: 0;
        border-radius: 6px;
        background: #202529;
        color: #ffffff;
        cursor: pointer;
        font: 700 13px/1.2 Inter, Arial, sans-serif;
        padding: 10px 12px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
      }

      #dh26-panel {
        position: fixed;
        right: 18px;
        bottom: 66px;
        z-index: 2147483000;
        width: min(520px, calc(100vw - 28px));
        max-height: min(760px, calc(100vh - 92px));
        background: #ffffff;
        color: #1e2428;
        border: 1px solid #cfd8d6;
        border-radius: 8px;
        box-shadow: 0 18px 54px rgba(0, 0, 0, 0.32);
        display: none;
        overflow: hidden;
        font: 13px/1.45 Inter, Arial, sans-serif;
      }

      #dh26-panel[data-open="true"] {
        display: flex;
        flex-direction: column;
      }

      .dh26-panel-header {
        align-items: center;
        background: #202529;
        color: #ffffff;
        display: flex;
        gap: 10px;
        justify-content: space-between;
        padding: 12px 14px;
      }

      .dh26-panel-title {
        font-size: 15px;
        font-weight: 800;
        margin: 0;
      }

      .dh26-panel-subtitle {
        color: #c6d0ce;
        font-size: 12px;
        margin-top: 2px;
      }

      .dh26-panel-close,
      .dh26-action,
      .dh26-row-remove {
        appearance: none;
        border: 1px solid #cfd8d6;
        border-radius: 4px;
        background: #ffffff;
        color: #1e2428;
        cursor: pointer;
        font: 700 12px/1 Inter, Arial, sans-serif;
        padding: 7px 9px;
      }

      .dh26-panel-close {
        border-color: #5e696c;
        background: #30373b;
        color: #ffffff;
      }

      .dh26-panel-body {
        overflow: auto;
        padding: 12px 14px 14px;
      }

      .dh26-warning {
        background: #fff7de;
        border: 1px solid #edd18a;
        border-radius: 6px;
        margin-bottom: 12px;
        padding: 9px 10px;
      }

      .dh26-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-bottom: 12px;
      }

      .dh26-action[data-active="true"] {
        background: #2f6f6a;
        border-color: #2f6f6a;
        color: #ffffff;
      }

      .dh26-empty {
        color: #5b6366;
        padding: 18px 4px;
      }

      .dh26-slot {
        border-top: 1px solid #e4e9e8;
        padding: 10px 0 8px;
      }

      .dh26-slot:first-child {
        border-top: 0;
      }

      .dh26-slot-heading {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 7px;
      }

      .dh26-slot-time {
        font-size: 13px;
        font-weight: 800;
      }

      .dh26-slot-count {
        color: #61716e;
        font-size: 12px;
        white-space: nowrap;
      }

      .dh26-row {
        border-left: 3px solid #2f6f6a;
        margin: 8px 0;
        padding: 2px 0 2px 9px;
      }

      .dh26-row-title {
        color: #0b4f49;
        font-weight: 800;
        text-decoration: none;
      }

      .dh26-row-title:hover {
        text-decoration: underline;
      }

      .dh26-row-meta {
        color: #5b6366;
        font-size: 12px;
        margin-top: 2px;
      }

      .dh26-row-actions {
        margin-top: 6px;
      }

      .dh26-row-remove {
        color: #8d251d;
        padding: 5px 7px;
      }

      .dh26-output {
        border: 1px solid #cfd8d6;
        border-radius: 6px;
        box-sizing: border-box;
        display: none;
        font: 12px/1.4 Menlo, Consolas, monospace;
        height: 150px;
        margin-top: 10px;
        padding: 8px;
        resize: vertical;
        width: 100%;
      }

      .dh26-output[data-visible="true"] {
        display: block;
      }

      .dh26-my-schedule {
        background: #f7faf9;
        border: 1px solid #cfd8d6;
        border-radius: 8px;
        margin: 0 0 20px;
        padding: 16px;
      }

      .dh26-my-schedule h2 {
        margin-top: 0;
      }
    `;

    if (typeof GM_addStyle === "function") {
      GM_addStyle(css);
    } else {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
    }
  }

  function installShell() {
    if (document.getElementById("dh26-launcher")) return;

    const launcher = document.createElement("button");
    launcher.id = "dh26-launcher";
    launcher.type = "button";
    launcher.addEventListener("click", function () {
      settings.panelOpen = !settings.panelOpen;
      saveSettings();
      renderAll();
    });

    const panel = document.createElement("section");
    panel.id = "dh26-panel";
    panel.setAttribute("aria-live", "polite");
    panel.innerHTML = `
      <div class="dh26-panel-header">
        <div>
          <div class="dh26-panel-title">Dataharvest Multi Schedule</div>
          <div class="dh26-panel-subtitle">Local planner. Sched account data is untouched.</div>
        </div>
        <button type="button" class="dh26-panel-close">Close</button>
      </div>
      <div class="dh26-panel-body">
        <div class="dh26-warning">
          Native Sched may still enforce one session per time block. Use the local Add buttons for overlapping picks.
        </div>
        <div class="dh26-actions">
          <button type="button" class="dh26-action" data-action="toggle-picked">Only picked</button>
          <button type="button" class="dh26-action" data-action="copy-summary">Copy summary</button>
          <button type="button" class="dh26-action" data-action="export-csv">CSV</button>
          <button type="button" class="dh26-action" data-action="export-json">JSON</button>
          <button type="button" class="dh26-action" data-action="export-ics">ICS</button>
          <button type="button" class="dh26-action" data-action="import-json">Import JSON</button>
          <button type="button" class="dh26-action" data-action="clear">Clear</button>
        </div>
        <div id="dh26-list"></div>
        <textarea class="dh26-output" id="dh26-output" spellcheck="false"></textarea>
      </div>
    `;

    document.body.appendChild(panel);
    document.body.appendChild(launcher);

    panel.querySelector(".dh26-panel-close").addEventListener("click", function () {
      settings.panelOpen = false;
      saveSettings();
      renderAll();
    });

    panel.addEventListener("click", function (event) {
      const button = event.target.closest("[data-action], .dh26-row-remove");
      if (!button) return;

      if (button.classList.contains("dh26-row-remove")) {
        const id = button.getAttribute("data-id");
        removeSession(id);
        return;
      }

      handlePanelAction(button.getAttribute("data-action"));
    });
  }

  function enhanceCurrentPage() {
    const links = findSessionLinks();
    links.forEach(function (link) {
      if (link.dataset.dh26Enhanced === "true") return;

      const session = sessionFromLink(link);
      if (!session || !session.id) return;

      const host = getButtonHost(link);
      if (!host) return;

      link.dataset.dh26Enhanced = "true";
      host.classList.add("dh26-enhanced-host");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dh26-pick-button";
      button.dataset.id = session.id;
      button.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        toggleSession(session.id, session);
      });

      host.appendChild(button);
    });
  }

  function findSessionLinks() {
    const selectors = [
      ".event a.name[id]",
      ".sched-page-grid-event a.grid-name[id]",
      ".list-single__event a.name[id]",
    ];
    return Array.from(document.querySelectorAll(selectors.join(","))).filter(function (link) {
      const href = link.getAttribute("href") || "";
      return href === "#" || href.indexOf("/event/") >= 0 || href.indexOf("event/") === 0;
    });
  }

  function getButtonHost(link) {
    return (
      link.closest(".sched-page-grid-event") ||
      link.closest(".list-single__event") ||
      link.closest(".event")
    );
  }

  function sessionFromLink(link) {
    const id = link.id;
    if (!id) return null;

    const href = link.getAttribute("href") || location.pathname;
    const url = normalizeEventUrl(href);
    const context = getScheduleContext(link);
    const title =
      text(link.querySelector(".session-title")) ||
      text(link.querySelector(".sched-page-grid-event-name")) ||
      text(link).replace(/\s+\S+\s*$/, "");

    return cleanSession({
      id,
      code: codeFromUrl(url),
      title,
      url,
      location: text(link.querySelector(".vs")) || context.location || "",
      timeText: context.timeText || "",
      dateText: context.dateText || "",
      dateKey: context.dateKey || "",
      startIso: context.startIso || "",
      endIso: context.endIso || "",
      type: context.type || "",
      sourcePath: location.pathname,
      lastSeenAt: new Date().toISOString(),
    });
  }

  function getScheduleContext(link) {
    const singleDetails = link.closest(".list-single__event")
      ? document.querySelector(".list-single__details")
      : null;
    if (singleDetails) {
      return {
        timeText: normalizeText(text(singleDetails.querySelector(".list-single__date"))),
        location: text(singleDetails.querySelector(".list-single__location")),
      };
    }

    const details = link.closest(".sched-event-details-container");
    if (details) {
      return {
        timeText: normalizeText(text(details.querySelector(".sched-event-details-timeandplace"))),
        type: text(details.querySelector(".sched-event-type")),
      };
    }

    const gridEvent = link.closest(".sched-page-grid-event");
    if (gridEvent) {
      return {
        timeText: normalizeText(text(gridEvent.querySelector(".sched-page-grid-event-time"))),
      };
    }

    const container = link.closest(".sched-container");
    if (!container) return {};

    let timeText = "";
    let dateText = "";
    let dateKey = "";
    let cursor = container.previousElementSibling;

    while (cursor) {
      if (!timeText && cursor.matches("h3")) {
        timeText = normalizeText(text(cursor));
      }
      if (cursor.matches(".sched-container-header")) {
        dateText = normalizeText(text(cursor.querySelector(".sched-current-date")));
      }
      if (cursor.matches(".sched-container-anchor")) {
        dateKey = cursor.id || dateKey;
      }
      if (dateText && timeText) break;
      cursor = cursor.previousElementSibling;
    }

    return { timeText, dateText, dateKey };
  }

  function normalizeEventUrl(href) {
    const url = new URL(href || location.href, EVENT_HOST);
    url.search = "";
    url.hash = "";
    return url.href;
  }

  function codeFromUrl(url) {
    const match = String(url).match(/\/event\/([^/?#]+)/);
    return match ? match[1] : "";
  }

  function cleanSession(session) {
    const out = {};
    Object.keys(session).forEach(function (key) {
      if (session[key] !== undefined && session[key] !== null) out[key] = session[key];
    });
    return out;
  }

  function toggleSession(id, session) {
    if (store.sessions[id]) {
      removeSession(id);
      return;
    }

    store.sessions[id] = Object.assign({}, session, {
      pickedAt: new Date().toISOString(),
    });
    saveStoreSoon();
    renderAll();

    if (settings.autoHydrate && session.url) {
      hydrateSession(id).catch(function (error) {
        console.warn("[DH26] Could not hydrate session", id, error);
      });
    }
  }

  function removeSession(id) {
    delete store.sessions[id];
    saveStoreSoon();
    renderAll();
  }

  async function hydrateSession(id) {
    const session = store.sessions[id];
    if (!session || !session.url) return;

    const response = await fetch(session.url, { credentials: "include" });
    if (!response.ok) throw new Error("HTTP " + response.status);

    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const eventData = readEventJsonLd(doc);
    const details = doc.querySelector(".sched-event-details-container");
    const singleDetails = doc.querySelector(".list-single__details");
    const title =
      eventData.name ||
      text(doc.querySelector(".list-single__event .session-title")) ||
      session.title;

    const hydrated = Object.assign({}, session, {
      title,
      startIso: eventData.startDate || session.startIso || "",
      endIso: eventData.endDate || session.endIso || "",
      description: eventData.description || session.description || "",
      location:
        text(doc.querySelector(".sched-event-details-timeandplace a[href^='venue/']")) ||
        text(doc.querySelector(".list-single__location")) ||
        readJsonLocation(eventData.location) ||
        session.location ||
        "",
      timeText:
        normalizeText(text(doc.querySelector(".sched-event-details-timeandplace"))) ||
        normalizeText(text(singleDetails && singleDetails.querySelector(".list-single__date"))) ||
        session.timeText ||
        "",
      type: text(details && details.querySelector(".sched-event-type")) || session.type || "",
      speakers: Array.from(doc.querySelectorAll(".sched-person-session h2 a"))
        .map(text)
        .filter(Boolean)
        .join("; "),
      hydratedAt: new Date().toISOString(),
    });

    store.sessions[id] = cleanSession(hydrated);
    saveStoreSoon();
    renderAll();
  }

  function readEventJsonLd(doc) {
    const scripts = Array.from(doc.querySelectorAll("script[type='application/ld+json']"));
    for (const script of scripts) {
      try {
        const parsed = JSON.parse(script.textContent || "{}");
        const candidates = Array.isArray(parsed) ? parsed : [parsed];
        const event = candidates.find(function (item) {
          return item && item["@type"] === "Event" && item.startDate;
        });
        if (event) return event;
      } catch (error) {
        console.warn("[DH26] Bad JSON-LD", error);
      }
    }
    return {};
  }

  function readJsonLocation(location) {
    if (!location) return "";
    if (typeof location === "string") return location;
    if (location.name) return location.name;
    if (location.address && typeof location.address === "string") return location.address;
    if (location.address && location.address.streetAddress) return location.address.streetAddress;
    return "";
  }

  function renderAll() {
    renderButtons();
    renderLauncher();
    renderPanel();
    renderMySchedulePage();
    document.body.classList.toggle("dh26-only-picked", Boolean(settings.onlyPicked));
  }

  function renderButtons() {
    document.querySelectorAll(".dh26-pick-button").forEach(function (button) {
      const picked = Boolean(store.sessions[button.dataset.id]);
      button.dataset.picked = picked ? "true" : "false";
      button.textContent = picked ? "Saved" : "Add";
      button.setAttribute("aria-pressed", picked ? "true" : "false");
      button.title = picked ? "Remove from local Dataharvest schedule" : "Add to local Dataharvest schedule";
    });

    document.querySelectorAll(".event, .sched-page-grid-event, .list-single__event").forEach(function (host) {
      const link = host.querySelector("a.name[id], a.grid-name[id]");
      host.classList.toggle("dh26-picked", Boolean(link && store.sessions[link.id]));
    });
  }

  function renderLauncher() {
    const launcher = document.getElementById("dh26-launcher");
    if (!launcher) return;

    const count = pickedSessions().length;
    launcher.textContent = "DH schedule (" + count + ")";
  }

  function renderPanel() {
    const panel = document.getElementById("dh26-panel");
    const list = document.getElementById("dh26-list");
    if (!panel || !list) return;

    panel.dataset.open = settings.panelOpen ? "true" : "false";
    const onlyPicked = panel.querySelector("[data-action='toggle-picked']");
    if (onlyPicked) onlyPicked.dataset.active = settings.onlyPicked ? "true" : "false";

    const sessions = pickedSessions();
    if (!sessions.length) {
      list.innerHTML = `<div class="dh26-empty">No local sessions yet. Use the Add buttons on the schedule.</div>`;
      return;
    }

    list.innerHTML = groupedSessionsHtml(sessions);
  }

  function groupedSessionsHtml(sessions) {
    const groups = groupBySlot(sessions);
    return groups
      .map(function (group) {
        const countText =
          group.sessions.length > 1
            ? group.sessions.length + " picked in this slot"
            : "1 picked";
        return `
          <section class="dh26-slot">
            <div class="dh26-slot-heading">
              <div class="dh26-slot-time">${escapeHtml(group.label)}</div>
              <div class="dh26-slot-count">${escapeHtml(countText)}</div>
            </div>
            ${group.sessions.map(sessionRowHtml).join("")}
          </section>
        `;
      })
      .join("");
  }

  function sessionRowHtml(session) {
    const meta = [formatTimeRange(session), session.location, session.type]
      .filter(Boolean)
      .join(" | ");
    return `
      <div class="dh26-row" data-id="${escapeAttr(session.id)}">
        <a class="dh26-row-title" href="${escapeAttr(session.url || "#")}">${escapeHtml(session.title || session.id)}</a>
        <div class="dh26-row-meta">${escapeHtml(meta)}</div>
        <div class="dh26-row-actions">
          <button type="button" class="dh26-row-remove" data-id="${escapeAttr(session.id)}">Remove</button>
        </div>
      </div>
    `;
  }

  function pickedSessions() {
    return Object.values(store.sessions).sort(compareSessions);
  }

  function compareSessions(a, b) {
    const aTime = timestamp(a);
    const bTime = timestamp(b);
    if (aTime !== bTime) return aTime - bTime;
    return String(a.title || "").localeCompare(String(b.title || ""));
  }

  function timestamp(session) {
    const parsed = Date.parse(session.startIso || "");
    if (Number.isFinite(parsed)) return parsed;
    if (session.dateKey && session.timeText) {
      const fallback = Date.parse(session.dateKey + " " + session.timeText.replace(/\s+CEST.*$/, ""));
      if (Number.isFinite(fallback)) return fallback;
    }
    return Number.MAX_SAFE_INTEGER;
  }

  function groupBySlot(sessions) {
    const groupsByKey = new Map();

    sessions.forEach(function (session) {
      const key = slotKey(session);
      if (!groupsByKey.has(key)) {
        groupsByKey.set(key, {
          key,
          label: slotLabel(session),
          sessions: [],
          sort: timestamp(session),
        });
      }
      groupsByKey.get(key).sessions.push(session);
    });

    return Array.from(groupsByKey.values()).sort(function (a, b) {
      return a.sort - b.sort;
    });
  }

  function slotKey(session) {
    if (session.startIso) {
      const start = new Date(session.startIso);
      if (!Number.isNaN(start.getTime())) return start.toISOString();
    }
    return [session.dateKey || session.dateText || "unknown", session.timeText || "unknown"].join(" ");
  }

  function slotLabel(session) {
    if (session.startIso) {
      const start = new Date(session.startIso);
      if (!Number.isNaN(start.getTime())) {
        return DAY_FORMAT.format(start) + " " + formatTimeRange(session);
      }
    }
    return normalizeText([session.dateText || session.dateKey, session.timeText].filter(Boolean).join(" "));
  }

  function formatTimeRange(session) {
    if (session.startIso) {
      const start = new Date(session.startIso);
      const end = session.endIso ? new Date(session.endIso) : null;
      if (!Number.isNaN(start.getTime())) {
        const startText = TIME_FORMAT.format(start);
        if (end && !Number.isNaN(end.getTime())) {
          return startText + " - " + TIME_FORMAT.format(end);
        }
        return startText;
      }
    }
    return session.timeText || "";
  }

  function handlePanelAction(action) {
    if (action === "toggle-picked") {
      settings.onlyPicked = !settings.onlyPicked;
      saveSettings();
      renderAll();
      return;
    }

    if (action === "copy-summary") {
      writeOutput(summaryMarkdown(), true);
      return;
    }

    if (action === "export-csv") {
      const csv = exportCsv();
      writeOutput(csv, false);
      downloadFile("dataharvest26-local-schedule.csv", "text/csv", csv);
      return;
    }

    if (action === "export-json") {
      const json = JSON.stringify(store, null, 2);
      writeOutput(json, false);
      downloadFile("dataharvest26-local-schedule.json", "application/json", json);
      return;
    }

    if (action === "export-ics") {
      const ics = exportIcs();
      writeOutput(ics, false);
      downloadFile("dataharvest26-local-schedule.ics", "text/calendar", ics);
      return;
    }

    if (action === "import-json") {
      importFromOutput();
      return;
    }

    if (action === "clear") {
      if (window.confirm("Clear the local Dataharvest schedule?")) {
        store.sessions = {};
        saveStore();
        renderAll();
      }
    }
  }

  function writeOutput(value, copy) {
    const output = document.getElementById("dh26-output");
    if (!output) return;
    output.value = value;
    output.dataset.visible = "true";
    output.focus();
    output.select();

    if (copy) copyText(value);
  }

  function copyText(value) {
    if (typeof GM_setClipboard === "function") {
      GM_setClipboard(value, "text");
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).catch(function () {});
    }
  }

  function importFromOutput() {
    const output = document.getElementById("dh26-output");
    if (!output) return;

    output.dataset.visible = "true";
    if (!output.value.trim()) {
      output.placeholder = "Paste exported JSON here, then press Import JSON again.";
      output.focus();
      return;
    }

    try {
      const parsed = JSON.parse(output.value);
      const sessions = parsed.sessions || parsed;
      if (!sessions || typeof sessions !== "object") throw new Error("No sessions object");
      store.sessions = sessions;
      saveStore();
      renderAll();
    } catch (error) {
      window.alert("Could not import JSON: " + error.message);
    }
  }

  function exportCsv() {
    const rows = [
      ["title", "start", "end", "location", "type", "speakers", "url", "id"],
    ];

    pickedSessions().forEach(function (session) {
      rows.push([
        session.title || "",
        session.startIso || session.timeText || "",
        session.endIso || "",
        session.location || "",
        session.type || "",
        session.speakers || "",
        session.url || "",
        session.id || "",
      ]);
    });

    return rows
      .map(function (row) {
        return row.map(csvCell).join(",");
      })
      .join("\n");
  }

  function csvCell(value) {
    return '"' + String(value).replace(/"/g, '""') + '"';
  }

  function summaryMarkdown() {
    const groups = groupBySlot(pickedSessions());
    if (!groups.length) return "No Dataharvest sessions selected.";

    return groups
      .map(function (group) {
        const lines = ["## " + group.label];
        group.sessions.forEach(function (session) {
          lines.push(
            "- " +
              (session.title || session.id) +
              (session.location ? " (" + session.location + ")" : "") +
              (session.url ? " - " + session.url : "")
          );
        });
        return lines.join("\n");
      })
      .join("\n\n");
  }

  function exportIcs() {
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//DH26 Multi Schedule//Tampermonkey//EN",
      "CALSCALE:GREGORIAN",
    ];

    pickedSessions().forEach(function (session) {
      if (!session.startIso) return;
      lines.push("BEGIN:VEVENT");
      lines.push("UID:" + icsEscape(session.id + "@dataharvest26.sched.com"));
      lines.push("DTSTAMP:" + icsDate(new Date()));
      lines.push("DTSTART:" + icsDate(new Date(session.startIso)));
      if (session.endIso) lines.push("DTEND:" + icsDate(new Date(session.endIso)));
      lines.push("SUMMARY:" + icsEscape(session.title || session.id));
      if (session.location) lines.push("LOCATION:" + icsEscape(session.location));
      if (session.description || session.url) {
        lines.push("DESCRIPTION:" + icsEscape([session.description || "", session.url || ""].filter(Boolean).join("\n\n")));
      }
      if (session.url) lines.push("URL:" + icsEscape(session.url));
      lines.push("END:VEVENT");
    });

    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  function icsDate(date) {
    return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  }

  function icsEscape(value) {
    return String(value)
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/,/g, "\\,")
      .replace(/;/g, "\\;");
  }

  function downloadFile(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType + ";charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function patchMySchedulePage() {
    if (!location.pathname.startsWith("/my-schedule")) return;
    if (document.getElementById("dh26-my-schedule")) return;

    const target =
      document.querySelector("#sched-page-my-schedule-inner") ||
      document.querySelector("#sched-content-inner") ||
      document.querySelector("#sched-content");
    if (!target) return;

    const container = document.createElement("section");
    container.id = "dh26-my-schedule";
    container.className = "dh26-my-schedule";
    target.insertBefore(container, target.firstChild);
  }

  function renderMySchedulePage() {
    const container = document.getElementById("dh26-my-schedule");
    if (!container) return;

    const sessions = pickedSessions();
    container.innerHTML = `
      <h2>Local multi-session schedule</h2>
      <p>This is the schedule saved by the Tampermonkey script. It can include multiple sessions in one Sched time block.</p>
      ${sessions.length ? groupedSessionsHtml(sessions) : '<div class="dh26-empty">No local sessions yet.</div>'}
    `;
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[character];
    });
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#96;");
  }

  function text(node) {
    if (!node) return "";
    return normalizeText(node.textContent || "");
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }
})();
