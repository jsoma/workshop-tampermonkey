// ==UserScript==
// @name         Chicago Building Records - Download All Tables to Excel
// @namespace    https://jsoma.github.io/
// @version      0.3
// @description  Adds a lightweight Download All button to Chicago building records pages and exports result tables to XLSX, preserving URLs and row background colors.
// @match        https://webapps1.chicago.gov/buildingrecords/*
// @require      https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  const TABLE_NAME_BY_ID = {
    resultstable_permits: "Permits",
    resultstable_caseactivity: "Case Activity",
    resultstable_inspections: "Inspections",
    resultstable_codeviolations: "Code Violations",
    resultstable_buildingattributes: "Building Attributes",
    resultstable_rangeaddress: "Range Address",
    resultstable_address: "Address",
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

  function absoluteUrl(href) {
    if (!href) return "";
    try {
      return new URL(href, location.href).href;
    } catch {
      return href;
    }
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

  function extractLinksFromElement(el) {
    return [...el.querySelectorAll("a[href]")]
      .map(a => ({
        text: cleanText(a.textContent),
        url: absoluteUrl(a.getAttribute("href")),
      }))
      .filter(link => link.url);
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

  function log(message, level = "info") {
    const line = document.createElement("div");
    line.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
    line.style.color =
      level === "error" ? "#fecaca" :
      level === "warn" ? "#fde68a" :
      "#e2e8f0";

    const box = document.querySelector("#tmbr-log");
    if (box) {
      box.appendChild(line);
      box.scrollTop = box.scrollHeight;
    }

    console.log(`[Chicago Building Records Export] ${message}`);
  }

  function getTables() {
    return [...document.querySelectorAll("table[id^='resultstable_']")]
      .filter(table => table.offsetParent !== null || table.querySelector("tr"));
  }

  function getInputAddress() {
    const candidates = [...document.querySelectorAll(".city-row-title p")]
      .map(p => cleanText(p.textContent))
      .filter(Boolean);

    return candidates[0] || "";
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

  function getDataTablesInstance(table) {
    if (!window.jQuery) return null;
    if (!window.jQuery.fn) return null;
    if (!window.jQuery.fn.dataTable) return null;
    if (!window.jQuery.fn.dataTable.isDataTable(table)) return null;

    return window.jQuery(table).DataTable();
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

  function extractFromDom(table) {
    const headers = extractHeadersFromDom(table);

    let trs = [...table.querySelectorAll("tbody tr")];

    if (!trs.length) {
      trs = [...table.querySelectorAll("tr")].slice(1);
    }

    const rows = trs
      .map(tr => {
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
      })
      .filter(row => row.cells.some(cell => cell.text || cell.urls.length));

    return {
      headers,
      rows,
      method: "DOM",
    };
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

    for (let i = 0; i < data.length; i++) {
      const tr = nodes[i];

      if (tr) {
        const rowBackgroundColor = getElementBackgroundColor(tr);

        const cells = [...tr.querySelectorAll("th, td")].map(cell => {
          const value = cellValueFromElement(cell);
          value.backgroundColor = getElementBackgroundColor(cell) || rowBackgroundColor;
          return value;
        });

        rows.push({
          backgroundColor: rowBackgroundColor,
          cells,
        });

        continue;
      }

      // Fallback for rows that DataTables has in data but not in DOM.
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

  function normalize(headers, rowObjects) {
    const maxCells = Math.max(
      headers.length,
      ...rowObjects.map(row => row.cells.length),
      1
    );

    const outHeaders = [...headers];

    while (outHeaders.length < maxCells) {
      outHeaders.push(`Column ${outHeaders.length + 1}`);
    }

    const seen = {};

    const uniqueHeaders = outHeaders.slice(0, maxCells).map((header, i) => {
      let base = cleanText(header) || `Column ${i + 1}`;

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

function makeSheetForTable(table) {
  const title = findSectionTitleForTable(table);

  let extracted = null;

  try {
    extracted = extractWithDataTables(table);
  } catch (err) {
    log(`${title}: DataTables extraction failed, falling back to DOM. ${err.message}`, "warn");
  }

  if (!extracted) {
    extracted = extractFromDom(table);
  }

  const normalized = normalize(extracted.headers, extracted.rows);

  log(`${title}: ${normalized.rows.length} rows, ${normalized.headers.length} columns via ${extracted.method}`);

  // Figure out which original columns actually have at least one URL.
  const columnsWithUrls = normalized.headers.map((header, colIndex) => {
    return normalized.rows.some(row => {
      const cell = row.cells[colIndex];
      return cell && cell.urls && cell.urls.length > 0;
    });
  });

  const headers = ["_row_background_color"];

  for (let i = 0; i < normalized.headers.length; i++) {
    headers.push(normalized.headers[i]);

    if (columnsWithUrls[i]) {
      headers.push(`${normalized.headers[i]}__urls`);
    }
  }

  const aoa = [
    ["Section", title],
    ["Table ID", table.id || ""],
    ["Extraction method", extracted.method],
    ["Rows", normalized.rows.length],
    ["Columns", normalized.headers.length],
    ["Columns with URLs", columnsWithUrls.filter(Boolean).length],
    [],
    headers,
    ...normalized.rows.map(row => {
      const out = [row.backgroundColor || ""];

      for (let i = 0; i < row.cells.length; i++) {
        const cell = row.cells[i];

        out.push(cell.text || "");

        if (columnsWithUrls[i]) {
          out.push((cell.urls || []).join("\n"));
        }
      }

      return out;
    }),
  ];

  const sheet = XLSX.utils.aoa_to_sheet(aoa);

  // Map original cell indexes to their actual Excel column indexes,
  // because URL columns now only exist sometimes.
  const textColumnIndexes = [];
  const urlColumnIndexes = [];

  let excelColIndex = 1; // 0 is _row_background_color

  for (let i = 0; i < normalized.headers.length; i++) {
    textColumnIndexes[i] = excelColIndex;
    excelColIndex += 1;

    if (columnsWithUrls[i]) {
      urlColumnIndexes[i] = excelColIndex;
      excelColIndex += 1;
    } else {
      urlColumnIndexes[i] = null;
    }
  }

  // Add Excel hyperlinks where there is exactly one URL for the original cell.
  normalized.rows.forEach((row, rowIndex) => {
    const excelRowNumber = rowIndex + 9; // one-based; data starts after 8 rows now

    row.cells.forEach((cell, cellIndex) => {
      if (cell.urls && cell.urls.length === 1) {
        const textColIndex = textColumnIndexes[cellIndex];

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

  sheet["!cols"] = headers.map((header, i) => {
    if (header === "_row_background_color") return { wch: 24 };
    if (header.endsWith("__urls")) return { wch: 50 };

    return { wch: 24 };
  });

  return {
    title,
    sheet,
  };
}

  function makeMetadataSheet(tables) {
    const rows = [
      ["Exported at", new Date().toISOString()],
      ["Page URL", location.href],
      ["Input address", getInputAddress()],
      ["Tables detected", tables.length],
      [],
      ["Table ID", "Detected name", "DOM rows"],
      ...tables.map(table => [
        table.id || "",
        findSectionTitleForTable(table),
        table.querySelectorAll("tbody tr").length,
      ]),
    ];

    return XLSX.utils.aoa_to_sheet(rows);
  }

  async function downloadAllTables() {
    const button = document.querySelector("#tmbr-download");
    button.disabled = true;
    button.textContent = "Exporting...";

    try {
      log("Starting export.");

      const tables = getTables();

      if (!tables.length) {
        log("No result tables found.", "error");
        alert("No result tables found. Open the debug panel for details.");
        return;
      }

      log(`Found ${tables.length} table(s).`);

      const wb = XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(wb, makeMetadataSheet(tables), "Export Metadata");

      for (const table of tables) {
        await sleep(50);

        const { title, sheet } = makeSheetForTable(table);
        const sheetName = uniqueSheetName(wb, title);

        XLSX.utils.book_append_sheet(wb, sheet, sheetName);
      }

      const address = getInputAddress();
      const slug = cleanText(address || "chicago_building_records")
        .replace(/[^a-z0-9]+/gi, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 80);

      const date = new Date().toISOString().slice(0, 10);
      const filename = `${slug}_${date}.xlsx`;

      log(`Writing ${filename}.`);
      XLSX.writeFile(wb, filename);
      log("Done.");
    } catch (err) {
      log(`Export failed: ${err.message}`, "error");
      console.error(err);
      alert(`Export failed: ${err.message}`);
    } finally {
      button.disabled = false;
      button.textContent = "Download all tables (.xlsx)";
    }
  }

  function refreshSummary() {
    const tables = getTables();

    const lines = [
      `URL: ${location.href}`,
      `Input address: ${getInputAddress() || "(not detected)"}`,
      `Tables detected: ${tables.length}`,
      "",
      ...tables.map(table => {
        const dt = getDataTablesInstance(table);
        const dtCount = dt ? dt.rows().data().length : "n/a";
        const domCount = table.querySelectorAll("tbody tr").length;

        return [
          `Table: ${table.id || "(no id)"}`,
          `  Name: ${findSectionTitleForTable(table)}`,
          `  DOM rows: ${domCount}`,
          `  DataTables rows: ${dtCount}`,
        ].join("\n");
      }),
    ];

    document.querySelector("#tmbr-summary").textContent = lines.join("\n");
    log("Refreshed table summary.");
  }

  function injectUI() {
    if (document.querySelector("#tmbr-toolbar")) return;

    const style = document.createElement("style");
    style.textContent = `
      #tmbr-toolbar {
        position: sticky;
        top: 0;
        z-index: 999999;
        background: #172033;
        color: white;
        padding: 8px 10px;
        display: flex;
        gap: 8px;
        align-items: center;
        font-family: system-ui, sans-serif;
        box-shadow: 0 2px 8px rgba(0,0,0,.25);
      }

      #tmbr-toolbar button,
      #tmbr-panel button {
        border: 0;
        border-radius: 5px;
        padding: 6px 9px;
        cursor: pointer;
        font-size: 13px;
      }

      #tmbr-download {
        background: #e9f2ff;
        color: #111827;
        font-weight: 700;
      }

      #tmbr-toggle,
      #tmbr-refresh,
      #tmbr-close {
        background: #334155;
        color: white;
      }

      #tmbr-panel {
        display: none;
        position: fixed;
        right: 16px;
        bottom: 16px;
        width: 560px;
        max-width: calc(100vw - 32px);
        max-height: 75vh;
        z-index: 999999;
        background: white;
        color: #111827;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        box-shadow: 0 8px 30px rgba(0,0,0,.25);
        font-family: system-ui, sans-serif;
        overflow: hidden;
      }

      #tmbr-panel-header {
        background: #172033;
        color: white;
        padding: 10px 12px;
        font-weight: 700;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      #tmbr-panel-body {
        padding: 12px;
        overflow: auto;
        max-height: calc(75vh - 48px);
      }

      #tmbr-summary {
        white-space: pre-wrap;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        padding: 8px;
        border-radius: 6px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        margin-bottom: 10px;
      }

      #tmbr-log {
        height: 220px;
        overflow: auto;
        background: #0f172a;
        color: #e2e8f0;
        padding: 8px;
        border-radius: 6px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
      }
    `;
    document.head.appendChild(style);

    const toolbar = document.createElement("div");
    toolbar.id = "tmbr-toolbar";
    toolbar.innerHTML = `
      <button id="tmbr-download">Download all tables (.xlsx)</button>
      <button id="tmbr-toggle">Debug / status</button>
      <span style="font-size:13px; opacity:.85;">Chicago Building Records exporter</span>
    `;

    document.body.prepend(toolbar);

    const panel = document.createElement("div");
    panel.id = "tmbr-panel";
    panel.innerHTML = `
      <div id="tmbr-panel-header">
        <span>Export debug / status</span>
        <button id="tmbr-close">Close</button>
      </div>
      <div id="tmbr-panel-body">
        <p style="font-size:13px; line-height:1.4;">
          This export includes each original text column plus a matching <code>__urls</code> column.
          It also adds <code>_row_background_color</code> so gray section/header rows can be reconstructed later.
          Cells with exactly one URL are also given an Excel hyperlink.
        </p>
        <button id="tmbr-refresh">Refresh table scan</button>
        <div style="height:8px;"></div>
        <div id="tmbr-summary">(not scanned yet)</div>
        <div id="tmbr-log"></div>
      </div>
    `;

    document.body.appendChild(panel);

    document.querySelector("#tmbr-download").addEventListener("click", downloadAllTables);
    document.querySelector("#tmbr-toggle").addEventListener("click", () => {
      const panel = document.querySelector("#tmbr-panel");
      panel.style.display = panel.style.display === "block" ? "none" : "block";
    });
    document.querySelector("#tmbr-close").addEventListener("click", () => {
      document.querySelector("#tmbr-panel").style.display = "none";
    });
    document.querySelector("#tmbr-refresh").addEventListener("click", refreshSummary);

    log("Exporter loaded. No automatic scanning is running.");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectUI);
  } else {
    injectUI();
  }
})();