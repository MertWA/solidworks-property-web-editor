function createEmptyTabState() {
  return {
    folder: "",
    folderInputVal: "",
    files: [],
    columns: [],
    originalColumns: [],
    deletedColumns: [],
    selected: { row: null, colIndex: null },
    isDirty: false,
    importedMode: false
  };
}

const TABS = {
  sldprt: createEmptyTabState(),
  sldasm: createEmptyTabState()
};
let ACTIVE_TAB = "sldprt";
let STATE = TABS.sldprt;

const GLOBAL_UI = {
  swInstalled: null, // null = checking, true = ready, false = missing
  dragRowIdx: null,
  dragColIdx: null,
  copyMode: null // { sourceRow, colIndex, colName }
};

function getActiveExt() {
  return ACTIVE_TAB === "sldasm" ? ".SLDASM" : ".SLDPRT";
}

function updateTabDirtyIndicators() {
  document.querySelectorAll(".doc-tab").forEach((btn) => {
    const tabKey = btn.dataset.tab;
    const isActive = tabKey === ACTIVE_TAB;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");

    let dot = btn.querySelector(".doc-tab-dot");
    const dirty = Boolean(TABS[tabKey] && TABS[tabKey].isDirty);
    if (dirty && !dot) {
      dot = document.createElement("span");
      dot.className = "doc-tab-dot";
      btn.appendChild(dot);
    } else if (!dirty && dot) {
      dot.remove();
    }
  });
}

function switchDocTab(tabKey) {
  if (!TABS[tabKey] || tabKey === ACTIVE_TAB) return;
  if (GLOBAL_UI.copyMode) {
    cancelCopyMode();
  }

  const folderInput = document.getElementById("folderInput");
  if (folderInput) {
    STATE.folderInputVal = folderInput.value;
  }

  ACTIVE_TAB = tabKey;
  STATE = TABS[tabKey];

  if (folderInput) {
    folderInput.value = STATE.folderInputVal || "";
  }
  const folderGroup = document.getElementById("folderGroup");
  if (folderGroup) {
    folderGroup.classList.toggle("hidden-control", Boolean(STATE.importedMode));
  }

  updateTabDirtyIndicators();
  updateActiveInfo();
  renderTable();
  updateStatusSummary();
  updateActionButtons();
}

let _confirmResolver = null;
let _lastServerLangVersion = 0;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isFileModified(file) {
  if (!file._originalProps) return false;
  for (const col of STATE.columns) {
    const cur = file.props[col] ?? "";
    const orig = file._originalProps[col] ?? "";
    if (cur !== orig) return true;
  }
  for (const col of Object.keys(file._originalProps)) {
    if (!STATE.columns.includes(col)) return true;
  }
  return false;
}

function getModifiedFiles() {
  return STATE.files.filter(isFileModified);
}

function areColumnsReordered() {
  if (STATE.columns.length !== STATE.originalColumns.length) return true;
  for (let i = 0; i < STATE.columns.length; i++) {
    if (STATE.columns[i] !== STATE.originalColumns[i]) return true;
  }
  return false;
}

function recalculateDirty() {
  const hasModFiles = getModifiedFiles().length > 0;
  const hasDelCols = STATE.deletedColumns.length > 0;
  const hasColReorder = areColumnsReordered();
  STATE.isDirty = hasModFiles || hasDelCols || hasColReorder;
  updateStatusSummary();
  updateTabDirtyIndicators();
}

function markDirty(dirty = true) {
  STATE.isDirty = dirty;
  updateStatusSummary();
  updateTabDirtyIndicators();
}

window.addEventListener("beforeunload", (e) => {
  if (!TABS.sldprt.isDirty && !TABS.sldasm.isDirty) return;
  e.preventDefault();
  e.returnValue = t("beforeUnload");
  return e.returnValue;
});

/* ---------------- Language Switcher ---------------- */

function renderLangMenu() {
  const menu = document.getElementById("langMenu");
  if (!menu) return;
  menu.innerHTML = LANGUAGES.map((l) => {
    const activeClass = l.code === currentLang ? "active" : "";
    return `<button type="button" class="lang-option ${activeClass}" onclick="setLanguage('${l.code}')">
      <span>${escapeHtml(l.name)}</span>
      <span class="lang-code-tag">${escapeHtml(l.short)}</span>
    </button>`;
  }).join("");
}

function toggleLangMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById("langMenu");
  menu.classList.toggle("open");
}

document.addEventListener("click", (e) => {
  const switcher = document.getElementById("langSwitcher");
  const menu = document.getElementById("langMenu");
  if (switcher && menu && !switcher.contains(e.target)) {
    menu.classList.remove("open");
  }
});

function setLanguage(langCode, syncToServer = true) {
  if (!TRANSLATIONS[langCode]) return;
  currentLang = langCode;
  localStorage.setItem("sw_editor_lang", langCode);

  const menu = document.getElementById("langMenu");
  if (menu) menu.classList.remove("open");

  applyStaticTranslations();
  renderLangMenu();
  updateSwPill();
  updateStatusSummary();
  updateActiveInfo();

  if (STATE.files.length > 0) {
    renderTable();
  }

  const jsonModal = document.getElementById("jsonModal");
  if (jsonModal && jsonModal.classList.contains("open")) {
    updateJsonPreview();
  }

  // Requirement: If SolidWorks is NOT installed, popup must immediately appear in the newly selected language
  if (GLOBAL_UI.swInstalled === false) {
    showSwMissingModal();
  }

  if (syncToServer) {
    fetch("/api/language", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lang: langCode })
    }).catch(() => {});
  }
}

async function syncLanguageFromServer(isBoot = false) {
  try {
    const res = await fetch("/api/language");
    if (!res.ok) return;
    const data = await res.json();
    if (isBoot) {
      if (data.version > 0 && data.lang && data.lang !== currentLang) {
        _lastServerLangVersion = data.version;
        setLanguage(data.lang, false);
      } else {
        _lastServerLangVersion = data.version || 0;
        if (data.lang !== currentLang) {
          fetch("/api/language", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lang: currentLang })
          }).catch(() => {});
        }
      }
      return;
    }

    if (typeof data.version === "number" && data.version > _lastServerLangVersion) {
      _lastServerLangVersion = data.version;
      if (data.lang && data.lang !== currentLang) {
        setLanguage(data.lang, false);
      }
    }
  } catch {
    // Ignore transient polling errors when server is shutting down
  }
}

/* ---------------- SolidWorks Check & Popup ---------------- */

function updateSwPill() {
  const pill = document.getElementById("swStatusPill");
  const text = document.getElementById("swStatusText");
  if (!pill || !text) return;

  pill.classList.remove("checking", "ready", "missing");
  if (GLOBAL_UI.swInstalled === true) {
    pill.classList.add("ready");
    text.textContent = t("swReady");
  } else if (GLOBAL_UI.swInstalled === false) {
    pill.classList.add("missing");
    text.textContent = t("swMissingPill");
  } else {
    pill.classList.add("checking");
    text.textContent = t("swChecking");
  }
}

function showSwMissingModal() {
  document.getElementById("swModalTitle").textContent = t("swModalTitle");
  document.getElementById("swModalDesc").textContent = t("swModalDesc");
  document.getElementById("swModalReqList").textContent = t("swModalReqs");
  document.getElementById("swModalRecheckBtn").textContent = t("swModalRecheck");
  document.getElementById("swModalCloseBtn").textContent = t("swModalClose");
  openModal("swModal");
}

function handleSwPillClick() {
  if (GLOBAL_UI.swInstalled === false) {
    showSwMissingModal();
  } else {
    checkSolidWorks(false);
  }
}

async function checkSolidWorks(showPopupIfMissing = true) {
  GLOBAL_UI.swInstalled = null;
  updateSwPill();
  try {
    const res = await fetch("/api/check-solidworks");
    const data = await res.json();
    GLOBAL_UI.swInstalled = Boolean(data.installed);
    updateSwPill();
    if (!GLOBAL_UI.swInstalled && showPopupIfMissing) {
      showSwMissingModal();
    } else if (GLOBAL_UI.swInstalled) {
      closeModal("swModal");
    }
  } catch {
    GLOBAL_UI.swInstalled = false;
    updateSwPill();
    if (showPopupIfMissing) {
      showSwMissingModal();
    }
  }
}

async function recheckSolidWorks() {
  await checkSolidWorks(true);
}

/* ---------------- Modals, Loading & Toast ---------------- */

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add("open");
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
}

function showConfirm(title, desc) {
  return new Promise((resolve) => {
    _confirmResolver = resolve;
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalDesc").textContent = desc;
    document.getElementById("confirmCancelBtn").textContent = t("btnCancel");
    document.getElementById("confirmOkBtn").textContent = t("btnConfirm");
    openModal("confirmModal");
  });
}

function resolveConfirm(result) {
  closeModal("confirmModal");
  if (_confirmResolver) {
    const fn = _confirmResolver;
    _confirmResolver = null;
    fn(result);
  }
}

function showLoading(show, text = "") {
  const el = document.getElementById("loadingOverlay");
  document.getElementById("loadingText").textContent = text || t("loadingDefault");
  el.classList.toggle("show", show);
}

function showToast(msg, type = "success") {
  const toastEl = document.getElementById("toast");
  toastEl.textContent = msg;
  toastEl.className = `toast ${type} show`;
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toastEl.classList.remove("show"), 4200);
}

/* ---------------- Status & Active Cell ---------------- */

function updateStatusSummary() {
  const info = document.getElementById("fileCountInfo");
  if (!info) return;

  const base = STATE.folder
    ? t("statusSummary", {
        folder: STATE.folder,
        files: STATE.files.length,
        cols: STATE.columns.length,
        ext: getActiveExt()
      })
    : t("statusSummaryNoFolder", {
        files: STATE.files.length,
        cols: STATE.columns.length,
        ext: getActiveExt()
      });

  const parts = [escapeHtml(base)];
  const modCount = getModifiedFiles().length;
  if (modCount > 0) {
    parts.push(`<span class="unsaved-badge">● ${escapeHtml(t("modifiedCountBadge", { count: modCount }))}</span>`);
  } else if (STATE.isDirty) {
    parts.push(`<span class="unsaved-badge">● ${escapeHtml(t("unsavedChanges"))}</span>`);
  }

  if (STATE.deletedColumns.length > 0) {
    parts.push(
      `<span class="del-queue">${escapeHtml(
        t("delQueueLabel", { cols: STATE.deletedColumns.join(", ") })
      )}</span>`
    );
  }
  info.innerHTML = parts.join(" &nbsp;|&nbsp; ");
}

function updateActiveInfo() {
  const info = document.getElementById("activeCellInfo");
  if (!info) return;
  const { row, colIndex } = STATE.selected;
  if (row === null || colIndex === null || !STATE.columns[colIndex]) {
    info.innerHTML = t("activeCellNone");
  } else {
    const file = escapeHtml(STATE.files[row]?.filename || "");
    const colName = escapeHtml(STATE.columns[colIndex]);
    info.innerHTML = t("activeCellFormat", {
      row: row + 1,
      file,
      col: colName
    });
  }
  info.title = info.textContent || "";
}

/* ---------------- Folder Scan & Columns ---------------- */

async function scanFolder(isAutoStartup = false) {
  const folderInput = document.getElementById("folderInput");
  let folder = folderInput.value.trim();

  if (!isAutoStartup && !folder) {
    try {
      const browseRes = await fetch("/api/browse-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: t("btnScan") })
      });
      const browseData = await browseRes.json();
      if (!browseRes.ok || browseData.cancelled || !browseData.folder) {
        return;
      }
      folder = browseData.folder;
      folderInput.value = folder;
    } catch (err) {
      showToast(t("toastConnErr", { msg: err.message }), "error");
      return;
    }
  }

  if (!isAutoStartup && STATE.isDirty) {
    const ok = await showConfirm(t("confirmRescanTitle"), t("confirmRescanDesc"));
    if (!ok) return;
  }

  showLoading(true, t("loadingScanning"));
  try {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder, doc_type: ACTIVE_TAB })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || t("toastScanErr"), "error");
      if (data.sw_missing) {
        GLOBAL_UI.swInstalled = false;
        updateSwPill();
        showSwMissingModal();
      }
      return;
    }

    STATE.folder = data.folder || "";
    STATE.folderInputVal = folderInput.value;
    STATE.columns = data.columns || [];
    STATE.originalColumns = [...STATE.columns];
    STATE.files = (data.files || []).map((f) => ({
      ...f,
      _originalProps: { ...(f.props || {}) }
    }));
    STATE.deletedColumns = [];
    STATE.selected = { row: null, colIndex: null };
    STATE.isDirty = false;

    updateTabDirtyIndicators();

    updateActiveInfo();
    renderTable();
    updateStatusSummary();

    updateActionButtons();

    if (data.read_errors && data.read_errors.length > 0) {
      showToast(
        `${t("toastLoadWarn", {
          count: STATE.files.length,
          errCount: data.read_errors.length
        })}\n${data.read_errors.slice(0, 3).join("\n")}`,
        "error"
      );
    } else if (STATE.files.length > 0) {
      showToast(t("toastLoaded", { count: STATE.files.length }), "success");
    }
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
  } finally {
    showLoading(false);
  }
}

async function importParts() {
  let filepaths = [];
  try {
    const browseRes = await fetch("/api/browse-files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: t("btnImport"), doc_type: ACTIVE_TAB })
    });
    const browseData = await browseRes.json();
    if (!browseRes.ok || browseData.cancelled || !browseData.filepaths?.length) {
      return;
    }
    filepaths = browseData.filepaths;
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
    return;
  }

  showLoading(true, t("loadingImporting"));
  try {
    const res = await fetch("/api/import-files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filepaths, doc_type: ACTIVE_TAB })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || t("toastScanErr"), "error");
      if (data.sw_missing) {
        GLOBAL_UI.swInstalled = false;
        updateSwPill();
        showSwMissingModal();
      }
      return;
    }

    // Hide folder input and Scan Folder button once individual import is used
    STATE.importedMode = true;
    const folderGroup = document.getElementById("folderGroup");
    if (folderGroup) {
      folderGroup.classList.add("hidden-control");
    }

    const existingPaths = new Set(
      STATE.files.map((f) => String(f.filepath || "").toLowerCase())
    );
    const existingColsLower = new Set(STATE.columns.map((c) => c.toLowerCase()));

    (data.columns || []).forEach((col) => {
      if (!existingColsLower.has(col.toLowerCase())) {
        existingColsLower.add(col.toLowerCase());
        STATE.columns.push(col);
        STATE.originalColumns.push(col);
        STATE.files.forEach((f) => {
          if (!(col in f.props)) f.props[col] = "";
          if (f._originalProps && !(col in f._originalProps)) {
            f._originalProps[col] = "";
          }
        });
      }
    });

    let addedCount = 0;
    let skippedCount = 0;

    (data.files || []).forEach((f) => {
      const key = String(f.filepath || "").toLowerCase();
      if (existingPaths.has(key)) {
        skippedCount++;
        return;
      }
      existingPaths.add(key);

      const normalizedProps = {};
      STATE.columns.forEach((col) => {
        normalizedProps[col] = (f.props && f.props[col]) ?? "";
      });

      STATE.files.push({
        ...f,
        props: normalizedProps,
        _originalProps: { ...normalizedProps }
      });
      addedCount++;
    });

    updateActionButtons();
    recalculateDirty();
    updateActiveInfo();
    renderTable();

    if (data.read_errors && data.read_errors.length > 0) {
      showToast(
        `${t("toastLoadWarn", {
          count: addedCount,
          errCount: data.read_errors.length
        })}\n${data.read_errors.slice(0, 3).join("\n")}`,
        "error"
      );
    } else if (skippedCount > 0) {
      showToast(
        t("toastImportedDupes", { count: addedCount, skipped: skippedCount }),
        "success"
      );
    } else {
      showToast(t("toastImported", { count: addedCount }), "success");
    }
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
  } finally {
    showLoading(false);
  }
}

function addColumn() {
  const input = document.getElementById("newColInput");
  const colName = input.value.trim();
  if (!colName) return;

  if (STATE.columns.some((c) => c.toLowerCase() === colName.toLowerCase())) {
    showToast(t("toastColExists"), "error");
    return;
  }

  STATE.deletedColumns = STATE.deletedColumns.filter(
    (d) => d.toLowerCase() !== colName.toLowerCase()
  );

  STATE.columns.push(colName);
  STATE.files.forEach((f) => {
    if (!(colName in f.props)) {
      f.props[colName] = "";
    }
  });

  input.value = "";
  recalculateDirty();
  renderTable();
  showToast(t("toastColAdded", { col: colName }), "success");
}

async function removeColumn(colIndex, e) {
  if (e) e.stopPropagation();
  const colName = STATE.columns[colIndex];
  if (!colName) return;

  const ok = await showConfirm(
    t("confirmDelColTitle"),
    t("confirmDelColDesc", { col: colName })
  );
  if (!ok) return;

  if (!STATE.deletedColumns.some((d) => d.toLowerCase() === colName.toLowerCase())) {
    STATE.deletedColumns.push(colName);
  }

  STATE.files.forEach((f) => {
    delete f.props[colName];
  });

  STATE.columns.splice(colIndex, 1);
  if (STATE.selected.colIndex === colIndex) {
    STATE.selected = { row: null, colIndex: null };
    updateActiveInfo();
  } else if (STATE.selected.colIndex !== null && STATE.selected.colIndex > colIndex) {
    STATE.selected.colIndex -= 1;
  }

  recalculateDirty();
  renderTable();
  showToast(t("toastColQueued", { col: colName }), "error");
}

function selectCell(rowIdx, colIdx) {
  STATE.selected = { row: rowIdx, colIndex: colIdx };
  document
    .querySelectorAll("td.selected-cell")
    .forEach((td) => td.classList.remove("selected-cell"));
  const td = document.querySelector(`td[data-r="${rowIdx}"][data-c="${colIdx}"]`);
  if (td) td.classList.add("selected-cell");
  updateActiveInfo();
}

function fillDownColumn(colIndex) {
  const colName = STATE.columns[colIndex];
  if (!colName) return;

  if (STATE.selected.row === null || STATE.selected.colIndex !== colIndex) {
    showToast(t("toastSelectCellFirst", { col: colName }), "error");
    return;
  }

  if (STATE.files.length <= 1) {
    showToast(t("toastAlreadyBottom"), "error");
    return;
  }

  const sourceRow = STATE.selected.row;
  const sourceVal = STATE.files[sourceRow]?.props?.[colName] ?? "";

  GLOBAL_UI.copyMode = { sourceRow, colIndex, colName };
  document.body.classList.add("copy-mode-active");

  const bar = document.getElementById("copyModeBar");
  const badge = document.getElementById("copyModeColBadge");
  const hint = document.getElementById("copyModeHintText");
  const cancelTxt = document.getElementById("copyModeCancelText");
  if (badge) badge.textContent = colName;
  if (hint) {
    hint.textContent = t("copyModeHint", {
      row: sourceRow + 1,
      val: sourceVal || '""'
    });
  }
  if (cancelTxt) cancelTxt.textContent = t("btnCancel");
  if (bar) bar.style.display = "flex";

  const table = document.querySelector("#tableContainer table");
  if (table) {
    table.querySelectorAll("thead tr.header-row th, thead tr.action-row th").forEach((th) => {
      const cAttr = th.dataset.c;
      if (cAttr !== undefined && Number(cAttr) === colIndex) {
        th.classList.add("copy-active-col");
      } else {
        th.classList.add("copy-dimmed");
      }
    });

    table.querySelectorAll("tbody tr").forEach((tr) => {
      const rIdx = Number(tr.dataset.r);
      tr.querySelectorAll("td").forEach((td) => {
        const cAttr = td.dataset.c;
        if (cAttr !== undefined && Number(cAttr) === colIndex) {
          td.classList.add("copy-active-col");
          if (rIdx === sourceRow) {
            td.classList.add("copy-source-cell");
          }
        } else {
          td.classList.add("copy-dimmed");
        }
      });
    });
  }
}

function previewCopyRange(hoverRow) {
  if (!GLOBAL_UI.copyMode) return;
  const { sourceRow, colIndex } = GLOBAL_UI.copyMode;
  const minR = Math.min(sourceRow, hoverRow);
  const maxR = Math.max(sourceRow, hoverRow);

  document
    .querySelectorAll(`#tableContainer td[data-c="${colIndex}"]`)
    .forEach((td) => {
      const r = Number(td.dataset.r);
      td.classList.toggle("copy-range-preview", r >= minR && r <= maxR);
    });
}

function applyCopyModeToRow(targetRow) {
  if (!GLOBAL_UI.copyMode) return;
  const { sourceRow, colIndex, colName } = GLOBAL_UI.copyMode;
  const sourceVal = STATE.files[sourceRow]?.props?.[colName] ?? "";
  const minR = Math.min(sourceRow, targetRow);
  const maxR = Math.max(sourceRow, targetRow);

  let count = 0;
  for (let r = minR; r <= maxR; r++) {
    if (r === sourceRow) continue;
    if ((STATE.files[r].props[colName] ?? "") !== sourceVal) {
      STATE.files[r].props[colName] = sourceVal;
      const inp = document.querySelector(`input[data-r="${r}"][data-c="${colIndex}"]`);
      if (inp) inp.value = sourceVal;
      updateRowModifiedVisual(r);
      count++;
    }
  }

  cancelCopyMode();

  if (count > 0) {
    recalculateDirty();
    showToast(t("toastCopiedRange", { val: sourceVal, count }), "success");
  } else {
    showToast(t("toastNoChangesToSave"), "success");
  }
}

function cancelCopyMode() {
  if (!GLOBAL_UI.copyMode) return;
  GLOBAL_UI.copyMode = null;
  document.body.classList.remove("copy-mode-active");

  const bar = document.getElementById("copyModeBar");
  if (bar) bar.style.display = "none";

  document
    .querySelectorAll(
      "#tableContainer .copy-dimmed, #tableContainer .copy-active-col, #tableContainer .copy-source-cell, #tableContainer .copy-range-preview"
    )
    .forEach((el) => {
      el.classList.remove(
        "copy-dimmed",
        "copy-active-col",
        "copy-source-cell",
        "copy-range-preview"
      );
    });
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && GLOBAL_UI.copyMode) {
    cancelCopyMode();
  }
});

function updateRowModifiedVisual(rowIdx) {
  const tr = document.querySelector(`tbody tr[data-r="${rowIdx}"]`);
  const file = STATE.files[rowIdx];
  if (!tr || !file) return;
  const mod = isFileModified(file);
  tr.classList.toggle("row-modified", mod);
  const dot = tr.querySelector(".row-mod-dot");
  if (dot) dot.style.visibility = mod ? "visible" : "hidden";
}

function copyPartPath(rowIdx, event) {
  if (event) event.stopPropagation();
  const file = STATE.files[rowIdx];
  if (!file || !file.filepath) return;
  const pathText = file.filepath;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(pathText).catch(() => {});
  } else {
    const tmp = document.createElement("textarea");
    tmp.value = pathText;
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    try {
      document.execCommand("copy");
    } catch (_) {}
    document.body.removeChild(tmp);
  }
  showToast(t("toastPathCopied", { path: pathText }), "success");
}

async function revealPartInExplorer(rowIdx, event) {
  if (event) event.stopPropagation();
  const file = STATE.files[rowIdx];
  if (!file || !file.filepath) return;
  try {
    const res = await fetch("/api/reveal-in-explorer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filepath: file.filepath })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(t("toastRevealErr", { msg: data.error || "Error" }), "error");
    }
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
  }
}

async function openPartInSolidWorks(rowIdx, event) {
  if (event) event.stopPropagation();
  const file = STATE.files[rowIdx];
  if (!file || !file.filepath) return;
  try {
    const res = await fetch("/api/open-in-solidworks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filepath: file.filepath })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(t("toastOpenSwErr", { msg: data.error || "Error" }), "error");
      if (data.sw_missing) {
        GLOBAL_UI.swInstalled = false;
        updateSwPill();
        showSwMissingModal();
      }
      return;
    }
    showToast(t("toastOpenedInSw", { name: file.filename }), "success");
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
  }
}

/* ---------------- Table Rendering & Drag-and-Drop ---------------- */

function renderTable() {
  const container = document.getElementById("tableContainer");
  const ext = getActiveExt();
  if (STATE.files.length === 0) {
    container.innerHTML = `<div class="empty-state"><h3>${escapeHtml(
      t("emptyNoFiles", { ext })
    )}</h3></div>`;
    return;
  }

  let html = `<table><thead>`;

  html += `<tr class="header-row">
    <th class="col-index">#</th>
    <th class="col-file">${escapeHtml(t("colFileHeader", { ext }))}</th>`;

  STATE.columns.forEach((col, cIdx) => {
    html += `<th class="draggable-col" draggable="true" data-c="${cIdx}">
      <div class="th-inner">
        <div class="th-title-wrap">
          <span class="drag-grip">⋮⋮</span>
          <span class="th-title-text" title="${escapeHtml(col)}">${escapeHtml(col)}</span>
        </div>
        <button type="button" class="btn-del-col" title="${escapeHtml(
          t("delColTitle")
        )}" onclick="removeColumn(${cIdx}, event)">✕</button>
      </div>
    </th>`;
  });
  html += `</tr>`;

  html += `<tr class="action-row">
    <th class="col-index">↕</th>
    <th class="col-file" style="text-align:left; font-weight:400; font-size:11px; color:#94a3b8; padding-left:10px;">
      ${escapeHtml(t("actionHint"))}
    </th>`;

  STATE.columns.forEach((col, cIdx) => {
    html += `<th data-c="${cIdx}">
      <button type="button" class="btn-fill-down" title="${escapeHtml(
        t("fillDownTitle")
      )}" onclick="fillDownColumn(${cIdx})">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <path d="M12 3v18"></path>
          <polyline points="7 8 12 3 17 8"></polyline>
          <polyline points="7 16 12 21 17 16"></polyline>
        </svg>
        ${escapeHtml(t("btnFillDown"))}
      </button>
    </th>`;
  });
  html += `</tr></thead><tbody>`;

  STATE.files.forEach((file, rIdx) => {
    const mod = isFileModified(file);
    const modClass = mod ? "row-modified" : "";
    const errBadge = file.error
      ? `<span class="file-err-badge" title="${escapeHtml(file.error)}">!</span>`
      : "";

    html += `<tr class="${modClass}" data-r="${rIdx}">
      <td class="col-index">
        <div class="row-drag-cell" draggable="true" data-r="${rIdx}">
          <span class="drag-grip">⋮⋮</span>
          <span>${rIdx + 1}</span>
          <span class="row-mod-dot" style="visibility:${mod ? "visible" : "hidden"}"></span>
        </div>
      </td>
      <td class="col-file">
        <div class="file-cell-wrap">
          <span class="file-cell-text" title="${escapeHtml(
            file.filepath
          )}">${escapeHtml(file.filename)}${errBadge}</span>
          <div class="file-row-actions">
            <button type="button" class="btn-row-action" title="${escapeHtml(
              t("btnCopyPathTitle") + ": " + file.filepath
            )}" onclick="copyPartPath(${rIdx}, event)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
            </button>
            <button type="button" class="btn-row-action" title="${escapeHtml(
              t("btnRevealFolderTitle")
            )}" onclick="revealPartInExplorer(${rIdx}, event)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
              </svg>
            </button>
            <button type="button" class="btn-row-action btn-open-sw" title="${escapeHtml(
              t("btnOpenInSwTitle")
            )}" onclick="openPartInSolidWorks(${rIdx}, event)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
                <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
                <line x1="12" y1="22.08" x2="12" y2="12"></line>
              </svg>
            </button>
          </div>
        </div>
      </td>`;

    STATE.columns.forEach((col, cIdx) => {
      const val = file.props[col] ?? "";
      const isSel =
        STATE.selected.row === rIdx && STATE.selected.colIndex === cIdx
          ? "selected-cell"
          : "";
      html += `<td class="${isSel}" data-r="${rIdx}" data-c="${cIdx}">
        <input
          type="text"
          class="cell-input"
          data-r="${rIdx}"
          data-c="${cIdx}"
          value="${escapeHtml(val)}"
        />
      </td>`;
    });
    html += `</tr>`;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;

  attachTableEvents(container);
}

function attachTableEvents(container) {
  const tbody = container.querySelector("tbody");
  const headerRow = container.querySelector("thead tr.header-row");

  // Range Copy Mode hover & click inside active column
  tbody.addEventListener("mouseover", (e) => {
    if (!GLOBAL_UI.copyMode) return;
    const td = e.target.closest("td.copy-active-col");
    if (!td) return;
    previewCopyRange(Number(td.dataset.r));
  });

  tbody.addEventListener("click", (e) => {
    if (!GLOBAL_UI.copyMode) return;
    const td = e.target.closest("td.copy-active-col");
    if (!td) return;
    e.preventDefault();
    e.stopPropagation();
    applyCopyModeToRow(Number(td.dataset.r));
  });

  // Cell Focus & Input
  tbody.addEventListener("focusin", (e) => {
    const inp = e.target.closest("input.cell-input");
    if (!inp) return;
    selectCell(Number(inp.dataset.r), Number(inp.dataset.c));
  });

  tbody.addEventListener("input", (e) => {
    const inp = e.target.closest("input.cell-input");
    if (!inp) return;
    const r = Number(inp.dataset.r);
    const c = Number(inp.dataset.c);
    const colName = STATE.columns[c];
    if (STATE.files[r] && colName) {
      STATE.files[r].props[colName] = inp.value;
      updateRowModifiedVisual(r);
      recalculateDirty();
    }
  });

  tbody.addEventListener("keydown", (e) => {
    const inp = e.target.closest("input.cell-input");
    if (!inp) return;
    const r = Number(inp.dataset.r);
    const c = Number(inp.dataset.c);
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = tbody.querySelector(
        `input.cell-input[data-r="${r + 1}"][data-c="${c}"]`
      );
      if (next) next.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = tbody.querySelector(
        `input.cell-input[data-r="${r - 1}"][data-c="${c}"]`
      );
      if (prev) prev.focus();
    }
  });

  // Row Drag & Drop
  tbody.querySelectorAll(".row-drag-cell").forEach((handle) => {
    handle.addEventListener("dragstart", (e) => {
      const rIdx = Number(handle.dataset.r);
      GLOBAL_UI.dragRowIdx = rIdx;
      GLOBAL_UI.dragColIdx = null;
      const tr = handle.closest("tr");
      if (tr) {
        tr.classList.add("dragging-row");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `row:${rIdx}`);
        e.dataTransfer.setDragImage(tr, 24, 16);
      }
    });

    handle.addEventListener("dragend", () => {
      GLOBAL_UI.dragRowIdx = null;
      tbody.querySelectorAll("tr").forEach((tr) => {
        tr.classList.remove("dragging-row", "drag-over-top", "drag-over-bottom");
      });
    });
  });

  tbody.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("dragover", (e) => {
      if (GLOBAL_UI.dragRowIdx === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = tr.getBoundingClientRect();
      const isTop = e.clientY < rect.top + rect.height / 2;
      tr.classList.toggle("drag-over-top", isTop);
      tr.classList.toggle("drag-over-bottom", !isTop);
    });

    tr.addEventListener("dragleave", () => {
      tr.classList.remove("drag-over-top", "drag-over-bottom");
    });

    tr.addEventListener("drop", (e) => {
      if (GLOBAL_UI.dragRowIdx === null) return;
      e.preventDefault();
      const fromIdx = GLOBAL_UI.dragRowIdx;
      const targetIdx = Number(tr.dataset.r);
      const rect = tr.getBoundingClientRect();
      const insertAfter = e.clientY >= rect.top + rect.height / 2;

      GLOBAL_UI.dragRowIdx = null;
      tr.classList.remove("drag-over-top", "drag-over-bottom");

      if (fromIdx === targetIdx) return;

      const [moved] = STATE.files.splice(fromIdx, 1);
      let destIdx = targetIdx;
      if (fromIdx < targetIdx) destIdx -= 1;
      if (insertAfter) destIdx += 1;
      STATE.files.splice(destIdx, 0, moved);

      if (STATE.selected.row === fromIdx) {
        STATE.selected.row = destIdx;
      } else if (STATE.selected.row !== null) {
        if (fromIdx < STATE.selected.row && destIdx >= STATE.selected.row) {
          STATE.selected.row -= 1;
        } else if (fromIdx > STATE.selected.row && destIdx <= STATE.selected.row) {
          STATE.selected.row += 1;
        }
      }

      updateActiveInfo();
      renderTable();
      showToast(t("toastReorderedRows"), "success");
    });
  });

  // Column Drag & Drop
  headerRow.querySelectorAll("th.draggable-col").forEach((th) => {
    th.addEventListener("dragstart", (e) => {
      if (e.target.closest(".btn-del-col")) {
        e.preventDefault();
        return;
      }
      const cIdx = Number(th.dataset.c);
      GLOBAL_UI.dragColIdx = cIdx;
      GLOBAL_UI.dragRowIdx = null;
      th.classList.add("dragging-col");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", `col:${cIdx}`);
    });

    th.addEventListener("dragend", () => {
      GLOBAL_UI.dragColIdx = null;
      headerRow.querySelectorAll("th.draggable-col").forEach((el) => {
        el.classList.remove("dragging-col", "drag-over-left", "drag-over-right");
      });
    });

    th.addEventListener("dragover", (e) => {
      if (GLOBAL_UI.dragColIdx === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = th.getBoundingClientRect();
      const isLeft = e.clientX < rect.left + rect.width / 2;
      th.classList.toggle("drag-over-left", isLeft);
      th.classList.toggle("drag-over-right", !isLeft);
    });

    th.addEventListener("dragleave", () => {
      th.classList.remove("drag-over-left", "drag-over-right");
    });

    th.addEventListener("drop", (e) => {
      if (GLOBAL_UI.dragColIdx === null) return;
      e.preventDefault();
      const fromIdx = GLOBAL_UI.dragColIdx;
      const targetIdx = Number(th.dataset.c);
      const rect = th.getBoundingClientRect();
      const insertRight = e.clientX >= rect.left + rect.width / 2;

      GLOBAL_UI.dragColIdx = null;
      th.classList.remove("drag-over-left", "drag-over-right");

      if (fromIdx === targetIdx) return;

      const [movedCol] = STATE.columns.splice(fromIdx, 1);
      let destIdx = targetIdx;
      if (fromIdx < targetIdx) destIdx -= 1;
      if (insertRight) destIdx += 1;
      STATE.columns.splice(destIdx, 0, movedCol);

      if (STATE.selected.colIndex === fromIdx) {
        STATE.selected.colIndex = destIdx;
      } else if (STATE.selected.colIndex !== null) {
        if (fromIdx < STATE.selected.colIndex && destIdx >= STATE.selected.colIndex) {
          STATE.selected.colIndex -= 1;
        } else if (
          fromIdx > STATE.selected.colIndex &&
          destIdx <= STATE.selected.colIndex
        ) {
          STATE.selected.colIndex += 1;
        }
      }

      recalculateDirty();
      updateActiveInfo();
      renderTable();
      showToast(t("toastReorderedCols"), "success");
    });
  });
}

/* ---------------- Smart Save Modal & Execution ---------------- */

function initiateSave() {
  if (STATE.files.length === 0) {
    showToast(t("toastNoFilesSave"), "error");
    return;
  }

  const modifiedFiles = getModifiedFiles();
  const totalCount = STATE.files.length;
  const modCount = modifiedFiles.length;
  const hasColChanges = STATE.deletedColumns.length > 0 || areColumnsReordered();

  if (modCount === 0 && !hasColChanges) {
    showToast(t("toastNoChangesToSave"), "success");
    return;
  }

  const titleEl = document.getElementById("saveModalTitle");
  const descEl = document.getElementById("saveModalDesc");
  const metaEl = document.getElementById("saveModalMeta");
  const actionsEl = document.getElementById("saveModalActions");

  titleEl.textContent = t("saveModalTitle");

  const metaNotes = [];
  if (STATE.deletedColumns.length > 0) {
    metaNotes.push(t("saveModalDelNote", { cols: STATE.deletedColumns.join(", ") }));
  }
  if (areColumnsReordered()) {
    metaNotes.push(t("saveModalOrderNote"));
  }
  metaEl.innerHTML = metaNotes.map((m) => `<div>• ${escapeHtml(m)}</div>`).join("");

  actionsEl.innerHTML = "";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = t("btnCancel");
  cancelBtn.onclick = () => closeModal("saveModal");

  if (modCount > 0 && modCount < totalCount) {
    descEl.textContent = t("saveModalPartialDesc", { mod: modCount, total: totalCount });

    const saveModBtn = document.createElement("button");
    saveModBtn.type = "button";
    saveModBtn.className = "btn-primary";
    saveModBtn.textContent = t("btnSaveModifiedOnly", { count: modCount });
    saveModBtn.onclick = () => {
      closeModal("saveModal");
      executeSave(modifiedFiles, false);
    };

    const saveAllBtn = document.createElement("button");
    saveAllBtn.type = "button";
    saveAllBtn.className = "btn-success";
    saveAllBtn.textContent = t("btnSaveAll", { count: totalCount });
    saveAllBtn.onclick = () => {
      closeModal("saveModal");
      executeSave(STATE.files, true);
    };

    actionsEl.append(cancelBtn, saveModBtn, saveAllBtn);
  } else {
    descEl.textContent = t("saveModalAllDesc", { total: totalCount });

    const saveAllBtn = document.createElement("button");
    saveAllBtn.type = "button";
    saveAllBtn.className = "btn-success";
    saveAllBtn.textContent = t("btnSaveAll", { count: totalCount });
    saveAllBtn.onclick = () => {
      closeModal("saveModal");
      executeSave(STATE.files, true);
    };

    actionsEl.append(cancelBtn, saveAllBtn);
  }

  openModal("saveModal");
}

async function executeSave(targetFiles, isFullSave) {
  showLoading(true, t("loadingSaving"));
  try {
    const payloadFiles = targetFiles.map((f) => ({
      filename: f.filename,
      filepath: f.filepath,
      props: f.props
    }));

    const res = await fetch("/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files: payloadFiles,
        columns: STATE.columns,
        deleted_columns: STATE.deletedColumns
      })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || t("toastSaveErr"), "error");
      if (data.sw_missing) {
        GLOBAL_UI.swInstalled = false;
        updateSwPill();
        showSwMissingModal();
      }
      return;
    }

    const failedSet = new Set((data.failed || []).map((x) => x.filepath || x.filename));
    targetFiles.forEach((f) => {
      if (!failedSet.has(f.filepath) && !failedSet.has(f.filename)) {
        f._originalProps = { ...f.props };
      }
    });

    if (data.failed && data.failed.length > 0) {
      showToast(
        t("toastSavePartial", {
          ok: data.success_count,
          fail: data.failed.length
        }),
        "error"
      );
    } else {
      if (isFullSave) {
        STATE.deletedColumns = [];
        STATE.originalColumns = [...STATE.columns];
      }
      showToast(t("toastSaveAllOk", { count: data.success_count }), "success");
    }

    recalculateDirty();
    renderTable();
  } catch (err) {
    showToast(t("toastConnErr", { msg: err.message }), "error");
  } finally {
    showLoading(false);
  }
}

/* ---------------- JSON Fill ---------------- */

function updateActionButtons() {
  const noFiles = STATE.files.length === 0;
  const saveBtn = document.getElementById("saveBtn");
  const jsonBtn = document.getElementById("jsonFillBtn");
  if (saveBtn) saveBtn.disabled = noFiles;
  if (jsonBtn) jsonBtn.disabled = noFiles;
}

function openJsonModal() {
  if (STATE.files.length === 0) return;
  updateJsonPreview();
  openModal("jsonModal");
}

function triggerJsonFileUpload() {
  const fileInput = document.getElementById("jsonFileInput");
  if (!fileInput) return;
  fileInput.value = "";
  fileInput.click();
}

function handleJsonFileSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const textarea = document.getElementById("jsonPasteInput");
    if (textarea) {
      textarea.value = String(e.target.result || "");
      updateJsonPreview();
    }
  };
  reader.readAsText(file, "utf-8");
}

function stripSldprtExt(name) {
  return String(name || "").trim().replace(/\.sldprt$/i, "");
}

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function normalizeJsonEntries(parsed) {
  const entries = [];
  const ID_KEYS = [
    "filename",
    "file",
    "part",
    "partname",
    "name",
    "product",
    "urun",
    "parca",
    "parça"
  ];

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!isPlainObject(item)) {
        return { entries: null, error: t("jsonPreviewUnsupported") };
      }
      const keys = Object.keys(item);
      let idKey = null;
      for (const candidate of ID_KEYS) {
        const found = keys.find((k) => k.trim().toLowerCase() === candidate);
        if (found !== undefined) {
          idKey = found;
          break;
        }
      }
      if (!idKey) {
        return { entries: null, error: t("jsonPreviewUnsupported") };
      }
      const rawName = String(item[idKey] ?? "").trim();
      if (!rawName) continue;
      const props = {};
      for (const k of keys) {
        if (k === idKey) continue;
        props[k] = item[k];
      }
      entries.push({ rawName, props });
    }
    return { entries, error: null };
  }

  if (isPlainObject(parsed)) {
    for (const [rawName, val] of Object.entries(parsed)) {
      if (!isPlainObject(val)) {
        return { entries: null, error: t("jsonPreviewUnsupported") };
      }
      const trimmed = rawName.trim();
      if (!trimmed) continue;
      entries.push({ rawName: trimmed, props: val });
    }
    return { entries, error: null };
  }

  return { entries: null, error: t("jsonPreviewUnsupported") };
}

function analyzeJsonFill(rawText, createMissingCols) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) {
    return { empty: true };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { error: t("jsonPreviewInvalid", { msg: err.message }) };
  }

  const { entries, error } = normalizeJsonEntries(parsed);
  if (error) {
    return { error };
  }

  const fileLookup = new Map();
  STATE.files.forEach((f, idx) => {
    const fullLower = String(f.filename || "").trim().toLowerCase();
    const stemLower = stripSldprtExt(f.filename).toLowerCase();
    if (fullLower && !fileLookup.has(fullLower)) fileLookup.set(fullLower, idx);
    if (stemLower && !fileLookup.has(stemLower)) fileLookup.set(stemLower, idx);
  });

  const colLookup = new Map();
  STATE.columns.forEach((col) => {
    colLookup.set(col.trim().toLowerCase(), col);
  });

  const newColsMap = new Map();
  const matchedFileRows = new Set();
  const unmatchedFiles = [];
  const unmatchedColsSet = new Set();
  const updates = [];

  for (const entry of entries) {
    const keyFull = entry.rawName.toLowerCase();
    const keyStem = stripSldprtExt(entry.rawName).toLowerCase();
    let rowIdx = fileLookup.get(keyFull);
    if (rowIdx === undefined) {
      rowIdx = fileLookup.get(keyStem);
    }

    if (rowIdx === undefined) {
      unmatchedFiles.push(entry.rawName);
      continue;
    }

    let fileHadColMatch = false;
    for (const [rawCol, rawVal] of Object.entries(entry.props)) {
      const colTrimmed = rawCol.trim();
      if (!colTrimmed) continue;
      const colLower = colTrimmed.toLowerCase();

      let targetCol = colLookup.get(colLower);
      if (!targetCol && createMissingCols) {
        if (!newColsMap.has(colLower)) {
          newColsMap.set(colLower, colTrimmed);
        }
        targetCol = newColsMap.get(colLower);
      }

      if (!targetCol) {
        unmatchedColsSet.add(colTrimmed);
        continue;
      }

      const strVal = rawVal === null || rawVal === undefined ? "" : String(rawVal);
      const curVal = STATE.files[rowIdx]?.props?.[targetCol] ?? "";
      if (curVal === strVal) {
        continue;
      }
      updates.push({ rowIdx, colName: targetCol, value: strVal });
      fileHadColMatch = true;
    }

    if (fileHadColMatch) {
      matchedFileRows.add(rowIdx);
    }
  }

  return {
    empty: false,
    error: null,
    updates,
    matchedFilesCount: matchedFileRows.size,
    newColumns: Array.from(newColsMap.values()),
    unmatchedFiles,
    unmatchedCols: Array.from(unmatchedColsSet)
  };
}

function updateJsonPreview() {
  const textarea = document.getElementById("jsonPasteInput");
  const createColsCheck = document.getElementById("jsonCreateColsCheck");
  const previewBox = document.getElementById("jsonPreviewBox");
  const applyBtn = document.getElementById("jsonApplyBtn");
  if (!textarea || !previewBox || !applyBtn) return;

  const result = analyzeJsonFill(
    textarea.value,
    Boolean(createColsCheck && createColsCheck.checked)
  );

  previewBox.classList.remove("valid", "error");

  if (result.empty) {
    previewBox.textContent = t("jsonPreviewHint");
    applyBtn.disabled = true;
    return;
  }

  if (result.error) {
    previewBox.classList.add("error");
    previewBox.textContent = result.error;
    applyBtn.disabled = true;
    return;
  }

  const lines = [];
  if (result.updates.length > 0) {
    previewBox.classList.add("valid");
    lines.push(
      `<div>${escapeHtml(
        t("jsonPreviewSummary", {
          matchedFiles: result.matchedFilesCount,
          cellUpdates: result.updates.length
        })
      )}</div>`
    );
    applyBtn.disabled = false;
  } else {
    previewBox.classList.add("error");
    lines.push(`<div>${escapeHtml(t("toastJsonNoMatch"))}</div>`);
    applyBtn.disabled = true;
  }

  if (result.newColumns.length > 0) {
    lines.push(
      `<div class="json-preview-warn">${escapeHtml(
        t("jsonPreviewNewCols", { cols: result.newColumns.join(", ") })
      )}</div>`
    );
  }
  if (result.unmatchedFiles.length > 0) {
    const sample = result.unmatchedFiles.slice(0, 5).join(", ");
    const suffix = result.unmatchedFiles.length > 5 ? " ..." : "";
    lines.push(
      `<div class="json-preview-warn">${escapeHtml(
        t("jsonPreviewUnmatchedFiles", {
          count: result.unmatchedFiles.length,
          names: sample + suffix
        })
      )}</div>`
    );
  }
  if (result.unmatchedCols.length > 0) {
    const sample = result.unmatchedCols.slice(0, 5).join(", ");
    const suffix = result.unmatchedCols.length > 5 ? " ..." : "";
    lines.push(
      `<div class="json-preview-warn">${escapeHtml(
        t("jsonPreviewUnmatchedCols", {
          count: result.unmatchedCols.length,
          cols: sample + suffix
        })
      )}</div>`
    );
  }

  previewBox.innerHTML = lines.join("");
}

function applyJsonFill() {
  const textarea = document.getElementById("jsonPasteInput");
  const createColsCheck = document.getElementById("jsonCreateColsCheck");
  if (!textarea) return;

  const result = analyzeJsonFill(
    textarea.value,
    Boolean(createColsCheck && createColsCheck.checked)
  );

  if (result.empty || result.error || result.updates.length === 0) {
    showToast(result.error || t("toastJsonNoMatch"), "error");
    return;
  }

  for (const newCol of result.newColumns) {
    if (!STATE.columns.some((c) => c.toLowerCase() === newCol.toLowerCase())) {
      STATE.deletedColumns = STATE.deletedColumns.filter(
        (d) => d.toLowerCase() !== newCol.toLowerCase()
      );
      STATE.columns.push(newCol);
      STATE.files.forEach((f) => {
        if (!(newCol in f.props)) {
          f.props[newCol] = "";
        }
      });
    }
  }

  for (const upd of result.updates) {
    const file = STATE.files[upd.rowIdx];
    if (file) {
      file.props[upd.colName] = upd.value;
    }
  }

  recalculateDirty();
  renderTable();
  closeModal("jsonModal");
  showToast(
    t("toastJsonApplied", {
      cells: result.updates.length,
      files: result.matchedFilesCount
    }),
    "success"
  );
}

function downloadJsonTemplate() {
  const templateObj = {};
  STATE.files.forEach((f) => {
    const partKey = stripSldprtExt(f.filename) || f.filename;
    const propsObj = {};
    STATE.columns.forEach((col) => {
      propsObj[col] = f.props[col] ?? "";
    });
    templateObj[partKey] = propsObj;
  });

  const blob = new Blob([JSON.stringify(templateObj, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "sw_properties_template.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(t("toastJsonTemplateDownloaded"), "success");
}

/* ---------------- Boot ---------------- */

window.addEventListener("DOMContentLoaded", async () => {
  applyStaticTranslations();
  renderLangMenu();
  updateStatusSummary();
  updateActiveInfo();

  await syncLanguageFromServer(true);
  await checkSolidWorks(true);
  await scanFolder(true);

  setInterval(() => {
    syncLanguageFromServer(false);
  }, 1000);
});

window.addEventListener("focus", () => {
  syncLanguageFromServer(false);
});
