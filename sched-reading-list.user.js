// ==UserScript==
// @name         Dataharvest 2026 Reading List Researcher
// @namespace    https://dataharvest26.sched.com/
// @version      0.2.0
// @description  Generate SOTA reading lists for Dataharvest session detail pages with an LLM provider.
// @author       Jonathan Soma
// @match        https://dataharvest26.sched.com/event/*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @connect      api.openai.com
// @connect      openrouter.ai
// @connect      api.anthropic.com
// @connect      generativelanguage.googleapis.com
// @connect      *
// @require      https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
// ==/UserScript==

(function () {
  "use strict";

  const SETTINGS_KEY = "dh26ReadingList:settings:v1";
  const RESULT_PREFIX = "dh26ReadingList:result:v1:";
  const API_KEY_PREFIX = "dh26ReadingList:apiKey:v1:";
  const LEGACY_OPENAI_KEY = "dh26ReadingList:openaiKey";
  const MASKED_KEY = "********";
  const PROVIDERS = {
    openai: {
      label: "OpenAI",
      endpoint: "https://api.openai.com/v1/responses",
      defaultModel: "gpt-5.4-mini",
      keyPlaceholder: "sk-...",
      models: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.2", "gpt-4.1-mini"],
    },
    openrouter: {
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      defaultModel: "openai/gpt-5.4-mini",
      keyPlaceholder: "sk-or-...",
      models: [
        "openai/gpt-5.4-mini",
        "openai/gpt-5.2",
        "anthropic/claude-sonnet-4.6",
        "google/gemini-3.1-pro-preview",
        "google/gemini-2.5-pro",
        "deepseek/deepseek-v3.2",
      ],
    },
    claude: {
      label: "Claude",
      endpoint: "https://api.anthropic.com/v1/messages",
      defaultModel: "claude-sonnet-4-6",
      keyPlaceholder: "sk-ant-...",
      models: ["claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6", "claude-sonnet-4-5", "claude-haiku-4-5"],
    },
    gemini: {
      label: "Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta",
      defaultModel: "gemini-2.5-pro",
      keyPlaceholder: "AIza...",
      models: ["gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"],
    },
  };
  const DEFAULT_SETTINGS = {
    provider: "openai",
    endpointByProvider: {},
    modelByProvider: {},
    useWebSearch: true,
    maxOutputTokens: 7000,
    extraInstructions: "",
  };

  let session = null;
  let settings = readSettings();
  let state = {
    markdown: "",
    status: "idle",
    error: "",
  };

  init();

  function init() {
    if (!document.body.classList.contains("schedorg-body-event")) return;

    session = readSession();
    if (!session || !session.id) return;

    state.markdown = GM_getValue(resultKey(session.id), "");

    addStyles();
    installPanel();
    render();
  }

  function readSettings() {
    const stored = GM_getValue(SETTINGS_KEY, {});
    const raw = stored && typeof stored === "object" ? stored : {};
    const provider = raw.provider === "openai-responses" ? "openai" : raw.provider;
    const settings = Object.assign({}, DEFAULT_SETTINGS, raw, {
      provider: PROVIDERS[provider] ? provider : DEFAULT_SETTINGS.provider,
      endpointByProvider: Object.assign({}, raw.endpointByProvider || {}),
      modelByProvider: Object.assign({}, raw.modelByProvider || {}),
    });

    if (raw.model && !settings.modelByProvider[settings.provider]) {
      settings.modelByProvider[settings.provider] = raw.model;
    }
    if (raw.endpoint && !settings.endpointByProvider[settings.provider]) {
      settings.endpointByProvider[settings.provider] = raw.endpoint;
    }

    return settings;
  }

  function saveSettings(nextSettings) {
    settings = Object.assign({}, settings, nextSettings, {
      endpointByProvider: Object.assign({}, settings.endpointByProvider || {}, nextSettings.endpointByProvider || {}),
      modelByProvider: Object.assign({}, settings.modelByProvider || {}, nextSettings.modelByProvider || {}),
    });
    GM_setValue(SETTINGS_KEY, settings);
  }

  function resultKey(id) {
    return RESULT_PREFIX + id;
  }

  function currentProviderId() {
    return PROVIDERS[settings.provider] ? settings.provider : DEFAULT_SETTINGS.provider;
  }

  function getProviderModel(providerId) {
    return (settings.modelByProvider && settings.modelByProvider[providerId]) || PROVIDERS[providerId].defaultModel;
  }

  function getProviderEndpoint(providerId) {
    return (settings.endpointByProvider && settings.endpointByProvider[providerId]) || PROVIDERS[providerId].endpoint;
  }

  function providerKeyStorageKey(providerId) {
    return API_KEY_PREFIX + providerId;
  }

  function getProviderApiKey(providerId) {
    const key = GM_getValue(providerKeyStorageKey(providerId), "");
    if (key) return key;
    if (providerId === "openai") return GM_getValue(LEGACY_OPENAI_KEY, "");
    return "";
  }

  function setProviderApiKey(providerId, apiKey) {
    GM_setValue(providerKeyStorageKey(providerId), apiKey);
    if (providerId === "openai") GM_setValue(LEGACY_OPENAI_KEY, apiKey);
  }

  function forgetProviderApiKey(providerId) {
    GM_deleteValue(providerKeyStorageKey(providerId));
    if (providerId === "openai") GM_deleteValue(LEGACY_OPENAI_KEY);
  }

  function addStyles() {
    GM_addStyle(`
      .schedorg-body-event .list-single {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(330px, 420px);
        gap: 22px;
        align-items: start;
      }

      .schedorg-body-event .list-single__header,
      .schedorg-body-event .list-single__event,
      .schedorg-body-event .list-single__details,
      .schedorg-body-event .sched-container {
        grid-column: 1;
      }

      #dh26-reading-panel {
        grid-column: 2;
        grid-row: 1 / span 4;
        position: sticky;
        top: 18px;
        align-self: start;
        border: 1px solid #cbd8d7;
        border-radius: 8px;
        background: #ffffff;
        color: #202529;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.12);
        overflow: hidden;
        font: 13px/1.45 Inter, Arial, sans-serif;
      }

      .dh26-reading-header {
        background: #202529;
        color: #ffffff;
        padding: 13px 14px;
      }

      .dh26-reading-title {
        font-size: 15px;
        font-weight: 800;
        margin: 0;
      }

      .dh26-reading-subtitle {
        color: #c7d2d0;
        font-size: 12px;
        margin-top: 2px;
      }

      .dh26-reading-body {
        padding: 12px 14px 14px;
      }

      .dh26-reading-actions,
      .dh26-reading-downloads,
      .dh26-reading-settings-row {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
      }

      .dh26-reading-actions {
        margin-bottom: 10px;
      }

      .dh26-reading-downloads {
        margin: 10px 0;
      }

      .dh26-reading-button {
        appearance: none;
        border: 1px solid #2f6f6a;
        border-radius: 4px;
        background: #ffffff;
        color: #17413d;
        cursor: pointer;
        font: 800 12px/1 Inter, Arial, sans-serif;
        padding: 8px 10px;
      }

      .dh26-reading-button:hover,
      .dh26-reading-button:focus {
        outline: 2px solid rgba(47, 111, 106, 0.22);
        outline-offset: 1px;
      }

      .dh26-reading-button-primary {
        background: #2f6f6a;
        color: #ffffff;
      }

      .dh26-reading-button-danger {
        border-color: #a93b32;
        color: #8d251d;
      }

      .dh26-reading-button[disabled] {
        cursor: not-allowed;
        opacity: 0.58;
      }

      .dh26-reading-status {
        border-radius: 6px;
        background: #f3f7f6;
        color: #43504e;
        margin: 8px 0 10px;
        padding: 8px 9px;
      }

      .dh26-reading-status[data-kind="error"] {
        background: #fff0ed;
        color: #8d251d;
      }

      .dh26-reading-settings {
        border-top: 1px solid #e3e9e8;
        margin-top: 11px;
        padding-top: 11px;
      }

      .dh26-reading-settings summary {
        cursor: pointer;
        font-weight: 800;
      }

      .dh26-reading-field {
        margin-top: 9px;
      }

      .dh26-reading-field label {
        display: block;
        font-weight: 800;
        margin-bottom: 4px;
      }

      .dh26-reading-field input,
      .dh26-reading-field select,
      .dh26-reading-field textarea {
        border: 1px solid #cbd8d7;
        border-radius: 4px;
        box-sizing: border-box;
        font: 13px/1.35 Inter, Arial, sans-serif;
        padding: 7px 8px;
        width: 100%;
      }

      .dh26-reading-field textarea {
        min-height: 72px;
        resize: vertical;
      }

      .dh26-reading-checkbox {
        align-items: center;
        display: flex;
        gap: 7px;
        margin-top: 9px;
      }

      .dh26-reading-output {
        border-top: 1px solid #e3e9e8;
        margin-top: 11px;
        max-height: min(58vh, 680px);
        overflow: auto;
        padding-top: 11px;
      }

      .dh26-reading-empty {
        color: #5e6866;
        padding: 12px 0;
      }

      .dh26-reading-markdown h1,
      .dh26-reading-markdown h2,
      .dh26-reading-markdown h3,
      .dh26-reading-markdown h4 {
        line-height: 1.2;
        margin: 14px 0 6px;
      }

      .dh26-reading-markdown h1 {
        font-size: 18px;
      }

      .dh26-reading-markdown h2 {
        font-size: 17px;
      }

      .dh26-reading-markdown h3 {
        font-size: 15px;
      }

      .dh26-reading-markdown h4 {
        font-size: 13px;
      }

      .dh26-reading-markdown p {
        margin: 7px 0;
      }

      .dh26-reading-markdown ul,
      .dh26-reading-markdown ol {
        margin: 6px 0 10px 20px;
        padding: 0;
      }

      .dh26-reading-markdown li {
        margin: 5px 0;
      }

      .dh26-reading-markdown code {
        background: #eef3f2;
        border-radius: 3px;
        font-family: Menlo, Consolas, monospace;
        padding: 1px 3px;
      }

      .dh26-reading-markdown a {
        color: #0b5f58;
        font-weight: 700;
      }

      @media (max-width: 980px) {
        .schedorg-body-event .list-single {
          display: block;
        }

        #dh26-reading-panel {
          margin: 18px 0;
          position: static;
        }
      }
    `);
  }

  function installPanel() {
    if (document.getElementById("dh26-reading-panel")) return;

    const listSingle = document.querySelector(".list-single");
    if (!listSingle) return;

    const panel = document.createElement("aside");
    panel.id = "dh26-reading-panel";
    panel.innerHTML = `
      <div class="dh26-reading-header">
        <div class="dh26-reading-title">Session Reading List</div>
        <div class="dh26-reading-subtitle">LLM-assisted research, saved per session.</div>
      </div>
      <div class="dh26-reading-body">
        <div class="dh26-reading-actions">
          <button type="button" class="dh26-reading-button dh26-reading-button-primary" data-action="generate">Generate reading list</button>
          <button type="button" class="dh26-reading-button" data-action="copy">Copy</button>
        </div>
        <div class="dh26-reading-downloads">
          <button type="button" class="dh26-reading-button" data-action="download-md">Download MD</button>
          <button type="button" class="dh26-reading-button" data-action="download-pdf">Download PDF</button>
          <button type="button" class="dh26-reading-button" data-action="download-docx">Download DOCX</button>
          <button type="button" class="dh26-reading-button dh26-reading-button-danger" data-action="clear">Clear</button>
        </div>
        <div class="dh26-reading-status" id="dh26-reading-status"></div>
        <div class="dh26-reading-output" id="dh26-reading-output"></div>
        <details class="dh26-reading-settings">
          <summary>Provider settings</summary>
          <div class="dh26-reading-field">
            <label for="dh26-provider">Provider</label>
            <select id="dh26-provider"></select>
          </div>
          <div class="dh26-reading-field">
            <label for="dh26-model">Model</label>
            <input id="dh26-model" type="text" list="dh26-model-list" autocomplete="off" />
            <datalist id="dh26-model-list"></datalist>
          </div>
          <div class="dh26-reading-field">
            <label for="dh26-api-key" id="dh26-api-key-label">API key</label>
            <input id="dh26-api-key" type="password" autocomplete="off" />
          </div>
          <div class="dh26-reading-field">
            <label for="dh26-endpoint">Endpoint or base URL</label>
            <input id="dh26-endpoint" type="url" />
          </div>
          <label class="dh26-reading-checkbox">
            <input id="dh26-web-search" type="checkbox" />
            <span>Use provider web search tool</span>
          </label>
          <div class="dh26-reading-field">
            <label for="dh26-extra">Extra instructions</label>
            <textarea id="dh26-extra" placeholder="Optional: focus on Python, mapping, FOI, newsroom examples, etc."></textarea>
          </div>
          <div class="dh26-reading-settings-row" style="margin-top: 10px;">
            <button type="button" class="dh26-reading-button" data-action="save-settings">Save settings</button>
            <button type="button" class="dh26-reading-button" data-action="forget-key">Forget key</button>
          </div>
        </details>
      </div>
    `;

    listSingle.appendChild(panel);
    panel.addEventListener("click", handleClick);
    panel.addEventListener("change", handleChange);
  }

  function readSession() {
    const eventLink = document.querySelector(".list-single__event a.name[id]");
    const detailContainer = document.querySelector(".sched-event-details-container");
    const jsonLd = readJsonLd();

    const speakers = Array.from(document.querySelectorAll(".sched-person-session")).map(function (node) {
      return {
        name: text(node.querySelector("h2 a")),
        affiliation: text(node.querySelector(".sched-event-details-role-company")),
        bio: text(node.querySelector(".sched-person-session-role")),
      };
    }).filter(function (speaker) {
      return speaker.name;
    });

    return {
      id: eventLink && eventLink.id,
      title: text(document.querySelector(".list-single__event .session-title")) || jsonLd.name || document.title,
      url: location.href.split("#")[0],
      shortUrl: document.querySelector("#shorturl") ? document.querySelector("#shorturl").value : "",
      dateTime: text(document.querySelector(".list-single__date")) || text(document.querySelector(".sched-event-details-timeandplace")),
      location: text(document.querySelector(".list-single__location")) || text(document.querySelector(".sched-event-details-timeandplace a[href^='venue/']")),
      type: text(document.querySelector(".sched-event-type")),
      description: text(document.querySelector(".tip-description")) || jsonLd.description || "",
      speakers,
      links: readLinks(detailContainer || document),
      jsonLd,
    };
  }

  function readJsonLd() {
    const scripts = Array.from(document.querySelectorAll("script[type='application/ld+json']"));
    for (const script of scripts) {
      try {
        const parsed = JSON.parse(script.textContent || "{}");
        if (parsed && parsed["@type"] === "Event") return parsed;
      } catch (error) {
        console.warn("[DH26 reading] Could not parse JSON-LD", error);
      }
    }
    return {};
  }

  function readLinks(root) {
    return Array.from(root.querySelectorAll("a[href]")).map(function (link) {
      const href = link.href;
      if (!href || href.startsWith("javascript:") || href === location.href) return null;
      return {
        text: text(link),
        href,
      };
    }).filter(Boolean);
  }

  function handleClick(event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;

    const action = button.getAttribute("data-action");
    if (action === "generate") generateReadingList();
    if (action === "copy") copyMarkdown();
    if (action === "download-md") downloadMarkdown();
    if (action === "download-pdf") downloadPdf();
    if (action === "download-docx") downloadDocx();
    if (action === "clear") clearResult();
    if (action === "save-settings") saveSettingsFromForm();
    if (action === "forget-key") forgetKey();
  }

  function handleChange(event) {
    if (!event.target || event.target.id !== "dh26-provider") return;

    const previousProviderId = currentProviderId();
    const nextProviderId = event.target.value;
    if (!PROVIDERS[nextProviderId]) return;

    const modelInput = document.getElementById("dh26-model");
    const keyInput = document.getElementById("dh26-api-key");
    const endpointInput = document.getElementById("dh26-endpoint");
    const modelByProvider = Object.assign({}, settings.modelByProvider || {});
    const endpointByProvider = Object.assign({}, settings.endpointByProvider || {});

    if (keyInput && keyInput.value && keyInput.value !== MASKED_KEY) {
      setProviderApiKey(previousProviderId, keyInput.value.trim());
    }
    if (modelInput) {
      modelByProvider[previousProviderId] = modelInput.value.trim() || PROVIDERS[previousProviderId].defaultModel;
    }
    if (endpointInput) {
      endpointByProvider[previousProviderId] = endpointInput.value.trim() || PROVIDERS[previousProviderId].endpoint;
    }

    saveSettings({
      provider: nextProviderId,
      modelByProvider,
      endpointByProvider,
    });

    state.error = "";
    render();
  }

  function render() {
    renderSettings();
    renderStatus();
    renderOutput();
    renderButtons();
  }

  function renderSettings() {
    const providerSelect = document.getElementById("dh26-provider");
    const modelInput = document.getElementById("dh26-model");
    const modelList = document.getElementById("dh26-model-list");
    const keyInput = document.getElementById("dh26-api-key");
    const keyLabel = document.getElementById("dh26-api-key-label");
    const endpointInput = document.getElementById("dh26-endpoint");
    const webSearchInput = document.getElementById("dh26-web-search");
    const extraInput = document.getElementById("dh26-extra");
    const providerId = currentProviderId();
    const provider = PROVIDERS[providerId];

    if (providerSelect) {
      providerSelect.innerHTML = Object.keys(PROVIDERS).map(function (id) {
        return `<option value="${escapeHtml(id)}">${escapeHtml(PROVIDERS[id].label)}</option>`;
      }).join("");
      providerSelect.value = providerId;
    }

    if (modelList) {
      modelList.innerHTML = provider.models.map(function (model) {
        return `<option value="${escapeHtml(model)}"></option>`;
      }).join("");
    }

    if (keyLabel) keyLabel.textContent = provider.label + " API key";
    if (keyInput) {
      keyInput.value = getProviderApiKey(providerId) ? MASKED_KEY : "";
      keyInput.placeholder = provider.keyPlaceholder;
    }
    if (modelInput) modelInput.value = getProviderModel(providerId);
    if (endpointInput) endpointInput.value = getProviderEndpoint(providerId);
    if (webSearchInput) webSearchInput.checked = Boolean(settings.useWebSearch);
    if (extraInput) extraInput.value = settings.extraInstructions || "";
  }

  function renderStatus() {
    const status = document.getElementById("dh26-reading-status");
    if (!status) return;

    status.dataset.kind = state.error ? "error" : "normal";

    if (state.status === "working") {
      status.textContent = "Researching the topic and building the reading list. This can take a minute when web search is enabled.";
    } else if (state.error) {
      status.textContent = state.error;
    } else if (state.markdown) {
      status.textContent = "Reading list generated and saved for this session.";
    } else if (!getProviderApiKey(currentProviderId())) {
      status.textContent = "Add a " + PROVIDERS[currentProviderId()].label + " API key in Provider settings, then generate a reading list.";
    } else {
      status.textContent = "Ready with " + PROVIDERS[currentProviderId()].label + ". The generated list will appear here and be saved for this session.";
    }
  }

  function renderOutput() {
    const output = document.getElementById("dh26-reading-output");
    if (!output) return;

    if (!state.markdown) {
      output.innerHTML = `<div class="dh26-reading-empty">No reading list yet.</div>`;
      return;
    }

    output.innerHTML = `<div class="dh26-reading-markdown">${markdownToHtml(state.markdown)}</div>`;
  }

  function renderButtons() {
    const busy = state.status === "working";
    document.querySelectorAll("#dh26-reading-panel [data-action]").forEach(function (button) {
      const action = button.getAttribute("data-action");
      const needsMarkdown = ["copy", "download-md", "download-pdf", "download-docx", "clear"].includes(action);
      button.disabled = busy || (needsMarkdown && !state.markdown);
    });
  }

  function saveSettingsFromForm() {
    const providerSelect = document.getElementById("dh26-provider");
    const providerId = providerSelect && PROVIDERS[providerSelect.value] ? providerSelect.value : currentProviderId();
    const modelInput = document.getElementById("dh26-model");
    const keyInput = document.getElementById("dh26-api-key");
    const endpointInput = document.getElementById("dh26-endpoint");
    const webSearchInput = document.getElementById("dh26-web-search");
    const extraInput = document.getElementById("dh26-extra");
    const modelByProvider = Object.assign({}, settings.modelByProvider || {});
    const endpointByProvider = Object.assign({}, settings.endpointByProvider || {});

    if (keyInput && keyInput.value && keyInput.value !== MASKED_KEY) {
      setProviderApiKey(providerId, keyInput.value.trim());
    }

    modelByProvider[providerId] = modelInput ? modelInput.value.trim() || PROVIDERS[providerId].defaultModel : getProviderModel(providerId);
    endpointByProvider[providerId] = endpointInput ? endpointInput.value.trim() || PROVIDERS[providerId].endpoint : getProviderEndpoint(providerId);

    saveSettings({
      provider: providerId,
      modelByProvider,
      endpointByProvider,
      useWebSearch: webSearchInput ? webSearchInput.checked : settings.useWebSearch,
      extraInstructions: extraInput ? extraInput.value.trim() : settings.extraInstructions,
    });

    state.error = "";
    render();
  }

  function forgetKey() {
    forgetProviderApiKey(currentProviderId());
    render();
  }

  async function generateReadingList() {
    saveSettingsFromForm();

    const providerId = currentProviderId();
    const apiKey = getProviderApiKey(providerId);
    if (!apiKey) {
      state.error = "Missing " + PROVIDERS[providerId].label + " API key. Add it in Provider settings.";
      render();
      return;
    }

    state.status = "working";
    state.error = "";
    render();

    try {
      const prompt = buildPrompt(session, settings);
      const response = await callProvider(providerId, apiKey, settings, prompt);
      state.markdown = normalizeMarkdown(response);
      GM_setValue(resultKey(session.id), state.markdown);
      state.status = "idle";
      render();
    } catch (error) {
      state.status = "idle";
      state.error = "Reading list generation failed: " + error.message;
      render();
    }
  }

  function buildPrompt(sessionData, config) {
    const githubLinks = sessionData.links.filter(function (link) {
      return /github\.com/i.test(link.href);
    });

    return [
      "Today is 2026-05-23. You are researching a conference session and building a state-of-the-art reading list for an investigative journalist.",
      "",
      "Session title: " + sessionData.title,
      "Session URL: " + sessionData.url,
      sessionData.shortUrl ? "Short URL: " + sessionData.shortUrl : "",
      "Time: " + sessionData.dateTime,
      "Room: " + sessionData.location,
      "Type: " + sessionData.type,
      "",
      "Description:",
      sessionData.description,
      "",
      "Speakers:",
      sessionData.speakers.map(function (speaker) {
        return "- " + speaker.name + (speaker.affiliation ? ", " + speaker.affiliation : "") + (speaker.bio ? ": " + speaker.bio : "");
      }).join("\n") || "- Not listed",
      "",
      "Links visible on the session page:",
      sessionData.links.map(function (link) {
        return "- " + (link.text || link.href) + ": " + link.href;
      }).join("\n") || "- None",
      "",
      "GitHub links visible on the page:",
      githubLinks.map(function (link) {
        return "- " + (link.text || link.href) + ": " + link.href;
      }).join("\n") || "- None",
      "",
      "Task:",
      "Create a practical, current SOTA reading list for someone attending this session. Use web research when available.",
      "Prioritize official documentation, active GitHub repositories, high-quality tutorials, academic/technical references when relevant, and journalism stories or case studies that show the topic in practice.",
      "If a GitHub repository, package, tool, or project is mentioned in the session or discovered during research, try to inspect its README, docs, releases, examples, and issue/activity signals if accessible. Summarize what it is good for, installation or quickstart path, and whether it looks maintained.",
      "Do not invent sources or URLs. Prefer direct links. If a source is promising but uncertain, label it as uncertain.",
      "",
      "Return only Markdown with this structure:",
      "# Reading list: <session title>",
      "## Why this matters now",
      "## Core concepts to know first",
      "## Technical references and official docs",
      "## Tutorials and hands-on practice",
      "## GitHub repositories, tools, and packages",
      "## Journalism stories and case studies",
      "## Suggested learning path before the session",
      "## Search queries to keep digging",
      "",
      "Each recommended item should include a markdown link, a one-sentence reason it is useful, and a rough difficulty tag like beginner, intermediate, advanced, or reference.",
      config.extraInstructions ? "\nExtra instructions from the user:\n" + config.extraInstructions : "",
    ].filter(Boolean).join("\n");
  }

  function callProvider(providerId, apiKey, config, prompt) {
    if (providerId === "openai") return callOpenAIResponses(apiKey, config, prompt);
    if (providerId === "openrouter") return callOpenRouter(apiKey, config, prompt);
    if (providerId === "claude") return callClaude(apiKey, config, prompt);
    if (providerId === "gemini") return callGemini(apiKey, config, prompt);
    throw new Error("Unsupported provider: " + providerId);
  }

  function providerRuntimeConfig(providerId, config) {
    return {
      endpoint: getProviderEndpoint(providerId),
      model: getProviderModel(providerId),
      useWebSearch: Boolean(config.useWebSearch),
      maxOutputTokens: Number(config.maxOutputTokens) || DEFAULT_SETTINGS.maxOutputTokens,
    };
  }

  function researchSystemInstructions() {
    return [
      "You are a careful research assistant for investigative journalists.",
      "You produce current, source-linked reading lists with no fabricated citations.",
      "When web search is available, use it to verify current tools, tutorials, GitHub repositories, and journalism examples.",
      "Return Markdown only.",
    ].join(" ");
  }

  function callOpenAIResponses(apiKey, config, prompt) {
    const runtime = providerRuntimeConfig("openai", config);
    return callOpenAIResponsesOnce(apiKey, runtime, prompt, "web_search").catch(function (error) {
      if (runtime.useWebSearch && /web_search/i.test(error.message)) {
        return callOpenAIResponsesOnce(apiKey, runtime, prompt, "web_search_preview");
      }
      throw error;
    });
  }

  function callOpenAIResponsesOnce(apiKey, runtime, prompt, webSearchTool) {
    const payload = {
      model: runtime.model,
      instructions: researchSystemInstructions(),
      input: prompt,
      max_output_tokens: runtime.maxOutputTokens,
    };

    if (runtime.useWebSearch) {
      payload.tools = [{ type: webSearchTool }];
    }

    return requestJson(runtime.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
      },
      data: JSON.stringify(payload),
    }).then(function (json) {
      const textOutput = extractOpenAIResponseText(json);
      if (!textOutput) {
        throw new Error("Provider returned no text output.");
      }
      return textOutput.trim();
    });
  }

  function callOpenRouter(apiKey, config, prompt) {
    const runtime = providerRuntimeConfig("openrouter", config);
    const payload = {
      model: runtime.model,
      messages: [
        { role: "system", content: researchSystemInstructions() },
        { role: "user", content: prompt },
      ],
      max_tokens: runtime.maxOutputTokens,
      temperature: 0.2,
    };

    if (runtime.useWebSearch) {
      payload.tools = [{ type: "openrouter:web_search" }];
      payload.tool_choice = "auto";
    }

    return requestJson(runtime.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey,
        "HTTP-Referer": location.origin,
        "X-Title": "Dataharvest 2026 Reading List Researcher",
      },
      data: JSON.stringify(payload),
    }).then(function (json) {
      const textOutput = extractChatCompletionText(json);
      if (!textOutput) throw new Error("Provider returned no text output.");
      return textOutput.trim();
    });
  }

  function callClaude(apiKey, config, prompt) {
    const runtime = providerRuntimeConfig("claude", config);
    const payload = {
      model: runtime.model,
      max_tokens: runtime.maxOutputTokens,
      system: researchSystemInstructions(),
      messages: [{ role: "user", content: prompt }],
    };

    if (runtime.useWebSearch) {
      payload.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }];
    }

    return requestJson(runtime.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      data: JSON.stringify(payload),
    }).then(function (json) {
      const textOutput = extractClaudeText(json);
      if (!textOutput) throw new Error("Provider returned no text output.");
      return textOutput.trim();
    });
  }

  function callGemini(apiKey, config, prompt) {
    const runtime = providerRuntimeConfig("gemini", config);
    const payload = {
      systemInstruction: {
        parts: [{ text: researchSystemInstructions() }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        maxOutputTokens: runtime.maxOutputTokens,
        temperature: 0.2,
      },
    };

    if (runtime.useWebSearch) {
      payload.tools = [{ google_search: {} }];
    }

    return requestJson(geminiGenerateContentUrl(runtime.endpoint, runtime.model), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      data: JSON.stringify(payload),
    }).then(function (json) {
      const textOutput = extractGeminiText(json);
      if (!textOutput) throw new Error("Provider returned no text output.");
      return textOutput.trim();
    });
  }

  function geminiGenerateContentUrl(endpoint, model) {
    const base = (endpoint || PROVIDERS.gemini.endpoint).replace(/\/+$/, "");
    const modelName = String(model || PROVIDERS.gemini.defaultModel).replace(/^models\//, "");
    return base + "/models/" + encodeURIComponent(modelName) + ":generateContent";
  }

  function requestJson(url, options) {
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: options.method || "GET",
        url,
        headers: options.headers || {},
        data: options.data,
        timeout: 180000,
        onload: function (response) {
          let json = null;
          try {
            json = JSON.parse(response.responseText || "{}");
          } catch (error) {
            reject(new Error("Could not parse provider response as JSON."));
            return;
          }

          if (response.status < 200 || response.status >= 300) {
            reject(new Error(providerErrorMessage(json, response.status)));
            return;
          }

          resolve(json);
        },
        ontimeout: function () {
          reject(new Error("Provider request timed out."));
        },
        onerror: function () {
          reject(new Error("Provider request failed."));
        },
      });
    });
  }

  function providerErrorMessage(json, status) {
    if (json && json.error && json.error.message) {
      return "HTTP " + status + ": " + json.error.message;
    }
    if (json && json.error && typeof json.error === "string") {
      return "HTTP " + status + ": " + json.error;
    }
    if (json && json.message) {
      return "HTTP " + status + ": " + json.message;
    }
    return "HTTP " + status + " from provider.";
  }

  function extractOpenAIResponseText(json) {
    if (json.output_text) return json.output_text;

    const chunks = [];
    (json.output || []).forEach(function (item) {
      (item.content || []).forEach(function (content) {
        if (content.text) chunks.push(content.text);
        if (content.output_text) chunks.push(content.output_text);
      });
    });
    return chunks.join("\n");
  }

  function extractChatCompletionText(json) {
    const choice = json && json.choices && json.choices[0];
    const message = choice && choice.message;
    if (!message) return "";
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      return message.content.map(function (part) {
        if (typeof part === "string") return part;
        return part.text || part.content || "";
      }).filter(Boolean).join("\n");
    }
    return "";
  }

  function extractClaudeText(json) {
    return (json.content || []).map(function (block) {
      return block && block.type === "text" ? block.text : "";
    }).filter(Boolean).join("\n");
  }

  function extractGeminiText(json) {
    const candidate = json && json.candidates && json.candidates[0];
    const parts = candidate && candidate.content && candidate.content.parts;
    return (parts || []).map(function (part) {
      return part.text || "";
    }).filter(Boolean).join("\n");
  }

  function normalizeMarkdown(value) {
    const markdown = String(value || "").trim();
    const fenced = markdown.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
    return fenced ? fenced[1].trim() : markdown;
  }

  function copyMarkdown() {
    if (!state.markdown) return;
    navigator.clipboard.writeText(state.markdown).catch(function () {
      const textarea = document.createElement("textarea");
      textarea.value = state.markdown;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    });
  }

  function downloadMarkdown() {
    downloadBlob(filenameBase() + ".md", "text/markdown;charset=utf-8", state.markdown);
  }

  function downloadPdf() {
    if (!state.markdown) return;

    const jsPDFCtor = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDFCtor) {
      state.error = "PDF library did not load. Try MD or DOCX download.";
      render();
      return;
    }

    const doc = new jsPDFCtor({ unit: "pt", format: "letter" });
    const margin = 54;
    const maxWidth = 612 - margin * 2;
    const pageHeight = 792;
    let y = margin;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);

    markdownToPlainText(state.markdown).split("\n").forEach(function (line) {
      const size = line.startsWith("# ") ? 16 : line.startsWith("## ") ? 13 : 10;
      const font = line.startsWith("#") ? "bold" : "normal";
      const cleanLine = line.replace(/^#{1,6}\s*/, "");

      doc.setFont("helvetica", font);
      doc.setFontSize(size);

      const wrapped = doc.splitTextToSize(cleanLine || " ", maxWidth);
      wrapped.forEach(function (wrappedLine) {
        if (y > pageHeight - margin) {
          doc.addPage();
          y = margin;
        }
        doc.text(wrappedLine, margin, y);
        y += size + 4;
      });
      y += line ? 4 : 6;
    });

    doc.save(filenameBase() + ".pdf");
  }

  async function downloadDocx() {
    if (!state.markdown) return;
    if (!window.JSZip) {
      state.error = "DOCX library did not load. Try MD or PDF download.";
      render();
      return;
    }

    const zip = new window.JSZip();
    zip.file("[Content_Types].xml", contentTypesXml());
    zip.folder("_rels").file(".rels", relsXml());
    zip.folder("word").file("document.xml", documentXml(state.markdown));
    zip.folder("word").folder("_rels").file("document.xml.rels", docRelsXml());

    const blob = await zip.generateAsync({
      type: "blob",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    downloadBlob(filenameBase() + ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", blob);
  }

  function contentTypesXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  }

  function relsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  }

  function docRelsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  }

  function documentXml(markdown) {
    const paragraphs = markdownToPlainText(markdown).split("\n").map(function (line) {
      const isHeading = /^#{1,3}\s/.test(line);
      const clean = line.replace(/^#{1,6}\s*/, "");
      const style = isHeading ? "<w:pStyle w:val=\"Heading2\"/>" : "";
      return `<w:p><w:pPr>${style}</w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(clean)}</w:t></w:r></w:p>`;
    }).join("");

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;
  }

  function clearResult() {
    if (!window.confirm("Clear the generated reading list for this session?")) return;
    state.markdown = "";
    state.error = "";
    GM_deleteValue(resultKey(session.id));
    render();
  }

  function downloadBlob(filename, type, content) {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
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

  function filenameBase() {
    return "dataharvest26-reading-list-" + slugify(session.title || session.id || "session");
  }

  function slugify(value) {
    return String(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 90) || "session";
  }

  function markdownToHtml(markdown) {
    const lines = markdown.split(/\r?\n/);
    let html = "";
    let listType = "";

    function closeList() {
      if (listType) {
        html += "</" + listType + ">";
        listType = "";
      }
    }

    lines.forEach(function (line) {
      if (!line.trim()) {
        closeList();
        return;
      }

      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(heading[1].length, 4);
        html += "<h" + level + ">" + inlineMarkdown(heading[2]) + "</h" + level + ">";
        return;
      }

      const bullet = line.match(/^\s*[-*]\s+(.*)$/);
      if (bullet) {
        if (listType !== "ul") {
          closeList();
          listType = "ul";
          html += "<ul>";
        }
        html += "<li>" + inlineMarkdown(bullet[1]) + "</li>";
        return;
      }

      const ordered = line.match(/^\s*\d+[.]\s+(.*)$/);
      if (ordered) {
        if (listType !== "ol") {
          closeList();
          listType = "ol";
          html += "<ol>";
        }
        html += "<li>" + inlineMarkdown(ordered[1]) + "</li>";
        return;
      }

      closeList();
      html += "<p>" + inlineMarkdown(line) + "</p>";
    });

    closeList();
    return html;
  }

  function inlineMarkdown(value) {
    return escapeHtml(value)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function markdownToPlainText(markdown) {
    return markdown
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 - $2")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1");
  }

  function text(node) {
    return node ? String(node.textContent || "").replace(/\s+/g, " ").trim() : "";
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

  function xmlEscape(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      }[character];
    });
  }
})();
