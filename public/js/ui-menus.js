/**
 * SoSoDesk — Custom Dropdowns, Tooltips, Modal Transitions & Input Controls
 *
 * Pure native browser ES module with zero external dependencies.
 * Pure layout/navigation helpers are exported directly so Node unit tests can
 * verify edge-collision flipping, clamping, and keyboard traversal without a DOM.
 */

const MENU_CLOSE_MS = 115;
const MODAL_CLOSE_MS = 140;
const TOOLTIP_OPEN_DELAY_MS = 180;
const TOOLTIP_WARM_DELAY_MS = 25;
const TOOLTIP_WARM_WINDOW_MS = 380;
const TOOLTIP_HIDE_GRACE_MS = 75;
const TYPEAHEAD_RESET_MS = 650;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(", ");

const openSelectRegistry = new Set();
let activeTooltipController = null;

function prefersReducedMotion() {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ==================== PURE POSITIONING & NAVIGATION HELPERS ==================== */

/**
 * Computes fixed viewport coordinates for a floating dropdown menu with automatic
 * bottom/top flip and horizontal edge clamping.
 */
export function computeMenuPosition(triggerRect, menuSize, viewport, opts = {}) {
  const gap = opts.gap ?? 5;
  const margin = opts.margin ?? 8;
  const minWidth = opts.minWidth ?? 196;

  const vw = Math.max(0, Number(viewport?.width) || 0);
  const vh = Math.max(0, Number(viewport?.height) || 0);
  const maxAllowedW = Math.max(0, vw - margin * 2);
  const width = Math.min(
    maxAllowedW || Math.max(triggerRect.width, menuSize.width || 0, minWidth),
    Math.max(triggerRect.width || 0, menuSize.width || 0, minWidth)
  );

  const naturalH = Math.max(40, Number(menuSize?.height) || 0);
  const spaceBelow = Math.max(0, vh - triggerRect.bottom - margin);
  const spaceAbove = Math.max(0, triggerRect.top - margin);

  const flipUp = spaceBelow < naturalH + gap && spaceAbove > spaceBelow;
  const placement = flipUp ? "top" : "bottom";
  const availableSpace = Math.max(0, (flipUp ? spaceAbove : spaceBelow) - gap);
  const maxHeight = Math.max(120, Math.floor(availableSpace || naturalH));
  const renderedH = Math.min(naturalH, maxHeight);

  let top = flipUp
    ? triggerRect.top - gap - renderedH
    : triggerRect.bottom + gap;
  top = Math.max(margin, Math.min(top, Math.max(margin, vh - margin - renderedH)));

  let left = triggerRect.left;
  let align = "start";
  if (left + width > vw - margin) {
    left = triggerRect.right - width;
    align = "end";
  }
  left = Math.max(margin, Math.min(left, Math.max(margin, vw - margin - width)));

  const origin = `${placement === "top" ? "bottom" : "top"} ${align === "end" ? "right" : "left"}`;
  return {
    top: Math.round(top),
    left: Math.round(left),
    width: Math.round(width),
    maxHeight,
    placement,
    align,
    origin
  };
}

/**
 * Computes fixed viewport coordinates and arrow alignment for a floating tooltip.
 */
export function computeTooltipPosition(anchorRect, tipSize, viewport, opts = {}) {
  const gap = opts.gap ?? 8;
  const margin = opts.margin ?? 8;
  const preferred = opts.preferred ?? "auto";

  const vw = Math.max(0, Number(viewport?.width) || 0);
  const vh = Math.max(0, Number(viewport?.height) || 0);
  const tipW = Math.max(24, Number(tipSize?.width) || 0);
  const tipH = Math.max(20, Number(tipSize?.height) || 0);

  const spaceAbove = anchorRect.top - margin;
  const spaceBelow = vh - anchorRect.bottom - margin;

  let placement;
  if (preferred === "bottom") {
    placement = spaceBelow >= tipH + gap || spaceBelow >= spaceAbove ? "bottom" : "top";
  } else if (preferred === "top") {
    placement = spaceAbove >= tipH + gap || spaceAbove >= spaceBelow ? "top" : "bottom";
  } else {
    if (spaceAbove >= tipH + gap) placement = "top";
    else if (spaceBelow >= tipH + gap) placement = "bottom";
    else placement = spaceBelow > spaceAbove ? "bottom" : "top";
  }

  const anchorCenterX = anchorRect.left + anchorRect.width / 2;
  let left = anchorCenterX - tipW / 2;
  left = Math.max(margin, Math.min(left, Math.max(margin, vw - margin - tipW)));

  const arrowLeft = Math.max(12, Math.min(tipW - 12, anchorCenterX - left));

  let top = placement === "top"
    ? anchorRect.top - gap - tipH
    : anchorRect.bottom + gap;
  top = Math.max(margin, Math.min(top, Math.max(margin, vh - margin - tipH)));

  return {
    top: Math.round(top),
    left: Math.round(left),
    placement,
    arrowLeft: Math.round(arrowLeft)
  };
}

/**
 * Returns the next option index for listbox keyboard traversal.
 */
export function computeNextOptionIndex(currentIndex, key, count) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const cur = Number.isInteger(currentIndex) ? currentIndex : -1;
  switch (key) {
    case "ArrowDown":
      return cur < 0 ? 0 : (cur + 1) % count;
    case "ArrowUp":
      return cur <= 0 ? count - 1 : cur - 1;
    case "Home":
    case "PageUp":
      return 0;
    case "End":
    case "PageDown":
      return count - 1;
    default:
      return cur;
  }
}

/**
 * Case-insensitive prefix type-ahead lookup across option labels (and optional
 * stripped "SSI " prefix so typing "ai" jumps straight to "SSI AI").
 */
export function findTypeaheadIndex(options, query, startIndex = 0) {
  if (!Array.isArray(options) || !options.length) return -1;
  const q = String(query || "").trim().toLowerCase();
  if (!q) return -1;

  const total = options.length;
  const origin = ((startIndex % total) + total) % total;
  for (let offset = 0; offset < total; offset += 1) {
    const idx = (origin + offset) % total;
    const item = options[idx];
    if (!item || item.disabled) continue;
    const label = String(item.label || "").trim().toLowerCase();
    const shortLabel = label.replace(/^ssi\s+/i, "");
    if (label.startsWith(q) || shortLabel.startsWith(q)) return idx;
  }
  return -1;
}

/**
 * Normalizes plain option definitions into a clean uniform shape.
 */
export function normalizeSelectOptions(items = []) {
  return Array.from(items).map((item) => ({
    value: String(item?.value ?? ""),
    label: String(item?.label ?? item?.textContent ?? item?.value ?? ""),
    meta: item?.meta != null && item.meta !== "" ? String(item.meta) : null,
    metaTone: item?.metaTone || "",
    disabled: Boolean(item?.disabled)
  }));
}

/* ==================== SVG HELPERS ==================== */

function makeSvg(tag, attrs = {}, children = []) {
  const ns = "http://www.w3.org/2000/svg";
  const node = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  for (const child of children) node.appendChild(child);
  return node;
}

function createChevronIcon() {
  return makeSvg("svg", {
    class: "soso-select-chevron",
    width: "12",
    height: "12",
    viewBox: "0 0 12 12",
    fill: "none",
    "aria-hidden": "true"
  }, [
    makeSvg("path", {
      d: "M2.75 4.5L6 7.75L9.25 4.5",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    })
  ]);
}

function createCheckIcon() {
  return makeSvg("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 12 12",
    fill: "none",
    "aria-hidden": "true"
  }, [
    makeSvg("path", {
      d: "M2.25 6.35L4.75 8.85L9.75 3.4",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    })
  ]);
}

/* ==================== CUSTOM SELECT / COMBOBOX ==================== */

export function closeAllCustomMenus(except = null) {
  for (const instance of openSelectRegistry) {
    if (instance !== except && instance.isOpen()) {
      instance.close(true);
    }
  }
}

/**
 * Replaces an OS-native <select> popup with a SoSoValue-themed combobox + portal
 * listbox while keeping the underlying <select> synchronized in the DOM.
 */
export function createCustomSelect(selectEl, config = {}) {
  if (!selectEl || typeof document === "undefined") return null;

  const baseId = selectEl.id || `soso-select-${Math.random().toString(36).slice(2, 8)}`;
  const triggerId = config.triggerId || `${baseId}-trigger`;
  const menuId = config.menuId || `${baseId}-menu`;
  const ariaLabel = config.ariaLabel || selectEl.getAttribute("aria-label") || "Select option";
  const minMenuWidth = config.minMenuWidth ?? 206;

  // Wrap native select cleanly without losing its parent slot or DOM identity
  const wrap = document.createElement("span");
  wrap.className = "soso-select-wrap";
  if (selectEl.parentNode) {
    selectEl.parentNode.insertBefore(wrap, selectEl);
  }
  wrap.appendChild(selectEl);
  selectEl.classList.add("soso-select-native");
  selectEl.setAttribute("tabindex", "-1");
  selectEl.setAttribute("aria-hidden", "true");

  const valueSpan = document.createElement("span");
  valueSpan.className = "soso-select-value";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "soso-select-trigger";
  trigger.id = triggerId;
  trigger.dataset.selectFor = baseId;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menuId);
  trigger.setAttribute("aria-label", ariaLabel);
  if (config.tooltip) trigger.setAttribute("data-tooltip", config.tooltip);
  trigger.append(valueSpan, createChevronIcon());
  wrap.appendChild(trigger);

  const menu = document.createElement("div");
  menu.className = "soso-menu hidden";
  menu.id = menuId;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", ariaLabel);
  menu.tabIndex = -1;

  const list = document.createElement("div");
  list.className = "soso-menu-list";
  menu.appendChild(list);
  document.body.appendChild(menu);

  let options = [];
  let isMenuOpen = false;
  let highlightedIndex = -1;
  let closeTimer = null;
  let typeaheadBuf = "";
  let typeaheadTimer = null;

  function selectedIndex() {
    const cur = selectEl.value;
    const idx = options.findIndex((o) => o.value === cur);
    return idx >= 0 ? idx : (options.length ? 0 : -1);
  }

  function updateTriggerDisplay() {
    const idx = selectedIndex();
    const active = idx >= 0 ? options[idx] : null;
    valueSpan.textContent = active ? active.label : (config.placeholder || "--");
    trigger.disabled = selectEl.disabled || options.length === 0;
  }

  function applyHighlight(idx, scrollIntoView = false) {
    highlightedIndex = idx;
    const rows = list.children;
    for (let i = 0; i < rows.length; i += 1) {
      rows[i].classList.toggle("is-highlighted", i === idx);
    }
    const activeRow = idx >= 0 ? rows[idx] : null;
    if (activeRow) {
      trigger.setAttribute("aria-activedescendant", activeRow.id);
      if (scrollIntoView && typeof activeRow.scrollIntoView === "function") {
        activeRow.scrollIntoView({ block: "nearest" });
      }
    } else {
      trigger.removeAttribute("aria-activedescendant");
    }
  }

  function updateSelectedRows() {
    const curVal = selectEl.value;
    const rows = list.children;
    for (let i = 0; i < rows.length; i += 1) {
      const isSel = rows[i].dataset.value === curVal;
      rows[i].classList.toggle("is-selected", isSel);
      rows[i].setAttribute("aria-selected", String(isSel));
    }
  }

  function renderOptionRows() {
    const curVal = selectEl.value;
    list.replaceChildren();
    options.forEach((opt, i) => {
      const isSel = opt.value === curVal;
      const row = document.createElement("div");
      row.className = `soso-option${isSel ? " is-selected" : ""}${i === highlightedIndex ? " is-highlighted" : ""}`;
      row.id = `${menuId}-opt-${i}`;
      row.dataset.value = opt.value;
      row.dataset.index = String(i);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(isSel));
      if (opt.disabled) row.setAttribute("aria-disabled", "true");

      const checkWrap = document.createElement("span");
      checkWrap.className = "soso-option-check";
      checkWrap.setAttribute("aria-hidden", "true");
      checkWrap.appendChild(createCheckIcon());

      const labelEl = document.createElement("span");
      labelEl.className = "soso-option-label";
      labelEl.textContent = opt.label;

      row.append(checkWrap, labelEl);

      if (opt.meta) {
        const metaEl = document.createElement("span");
        const toneCls = opt.metaTone === "pos" ? " is-pos"
          : opt.metaTone === "neg" ? " is-neg"
          : opt.metaTone === "warn" ? " is-warn"
          : "";
        metaEl.className = `soso-option-meta num${toneCls}`;
        metaEl.textContent = opt.meta;
        row.appendChild(metaEl);
      }

      row.addEventListener("pointerenter", () => applyHighlight(i, false));
      row.addEventListener("mousedown", (e) => {
        // Keep focus anchored on the combobox trigger while committing selection
        e.preventDefault();
      });
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        if (opt.disabled) return;
        commitIndex(i);
      });

      list.appendChild(row);
    });
  }

  function positionMenu() {
    if (!isMenuOpen) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      close(true);
      return;
    }

    // Measure natural dimensions offscreen-safe while visible in layout
    menu.style.maxHeight = "";
    menu.style.width = "";
    const naturalW = menu.scrollWidth || minMenuWidth;
    const naturalH = menu.scrollHeight || (options.length * 32 + 12);

    const pos = computeMenuPosition(
      rect,
      { width: naturalW, height: naturalH },
      { width: window.innerWidth, height: window.innerHeight },
      { gap: 5, margin: 8, minWidth: minMenuWidth }
    );

    menu.dataset.placement = pos.placement;
    menu.dataset.align = pos.align;
    menu.style.transformOrigin = pos.origin;
    menu.style.top = `${pos.top}px`;
    menu.style.left = `${pos.left}px`;
    menu.style.width = `${pos.width}px`;
    menu.style.maxHeight = `${pos.maxHeight}px`;
  }

  function commitIndex(idx) {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    const changed = selectEl.value !== opt.value;
    selectEl.value = opt.value;
    updateTriggerDisplay();
    updateSelectedRows();
    close(false);
    trigger.focus();
    if (changed) {
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function open(initialKey = null) {
    if (isMenuOpen || trigger.disabled || !options.length) return;
    closeAllCustomMenus(api);
    activeTooltipController?.hide(true);

    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }

    isMenuOpen = true;
    menu.classList.remove("hidden", "is-closing");
    trigger.setAttribute("aria-expanded", "true");

    let startIdx = selectedIndex();
    if (initialKey === "ArrowDown" || initialKey === "ArrowUp") {
      startIdx = startIdx >= 0 ? startIdx : 0;
    }
    applyHighlight(startIdx, false);
    positionMenu();

    requestAnimationFrame(() => {
      if (!isMenuOpen) return;
      menu.classList.add("is-open");
      applyHighlight(highlightedIndex, true);
    });
  }

  function close(immediate = false) {
    if (!isMenuOpen && menu.classList.contains("hidden")) return;
    isMenuOpen = false;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    menu.classList.remove("is-open");

    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }

    if (immediate || prefersReducedMotion()) {
      menu.classList.remove("is-closing");
      menu.classList.add("hidden");
      return;
    }

    menu.classList.add("is-closing");
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (!isMenuOpen) {
        menu.classList.remove("is-closing");
        menu.classList.add("hidden");
      }
    }, MENU_CLOSE_MS);
  }

  function handleTriggerClick(e) {
    e.stopPropagation();
    if (isMenuOpen) close(false);
    else open();
  }

  function handleTriggerKeydown(e) {
    const key = e.key;
    if (!isMenuOpen) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        e.preventDefault();
        e.stopPropagation();
        open(key);
      }
      return;
    }

    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(false);
      return;
    }
    if (key === "Tab") {
      close(true);
      return;
    }
    if (key === "Enter" || key === " ") {
      e.preventDefault();
      e.stopPropagation();
      if (highlightedIndex >= 0) commitIndex(highlightedIndex);
      else close(false);
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End" || key === "PageDown" || key === "PageUp") {
      e.preventDefault();
      e.stopPropagation();
      const next = computeNextOptionIndex(highlightedIndex, key, options.length);
      if (next >= 0) applyHighlight(next, true);
      return;
    }
    if (key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typeaheadBuf += key.toLowerCase();
      clearTimeout(typeaheadTimer);
      typeaheadTimer = setTimeout(() => { typeaheadBuf = ""; }, TYPEAHEAD_RESET_MS);
      const start = Math.max(0, highlightedIndex);
      let match = findTypeaheadIndex(options, typeaheadBuf, start);
      if (match < 0 && typeaheadBuf.length > 1) {
        typeaheadBuf = key.toLowerCase();
        match = findTypeaheadIndex(options, typeaheadBuf, (start + 1) % Math.max(1, options.length));
      }
      if (match >= 0) {
        e.preventDefault();
        applyHighlight(match, true);
      }
    }
  }

  function handleDocumentPointerDown(e) {
    if (!isMenuOpen) return;
    if (wrap.contains(e.target) || menu.contains(e.target)) return;
    close(false);
  }

  function handleViewportChange(e) {
    if (!isMenuOpen) return;
    if (e && e.target === menu) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      close(true);
      return;
    }
    positionMenu();
  }

  function handleNativeChange() {
    updateTriggerDisplay();
    updateSelectedRows();
  }

  trigger.addEventListener("click", handleTriggerClick);
  trigger.addEventListener("keydown", handleTriggerKeydown);
  selectEl.addEventListener("change", handleNativeChange);
  document.addEventListener("pointerdown", handleDocumentPointerDown, true);
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("scroll", handleViewportChange, true);

  function setOptions(richItems, selectedVal = null) {
    options = normalizeSelectOptions(richItems);
    const targetVal = selectedVal != null ? String(selectedVal) : selectEl.value;

    // Synchronize the underlying native <select> options without firing spurious changes
    selectEl.replaceChildren();
    options.forEach((opt) => {
      const elOpt = document.createElement("option");
      elOpt.value = opt.value;
      elOpt.textContent = opt.label;
      if (opt.disabled) elOpt.disabled = true;
      if (opt.value === targetVal) elOpt.selected = true;
      selectEl.appendChild(elOpt);
    });
    if (targetVal && options.some((o) => o.value === targetVal)) {
      selectEl.value = targetVal;
    } else if (options[0]) {
      selectEl.value = options[0].value;
    }

    if (highlightedIndex >= options.length) {
      highlightedIndex = selectedIndex();
    }
    renderOptionRows();
    updateTriggerDisplay();
    if (isMenuOpen) positionMenu();
  }

  function syncFromSelect() {
    const raw = Array.from(selectEl.options).map((o) => ({
      value: o.value,
      label: o.textContent || o.value,
      meta: o.dataset.meta || null,
      metaTone: o.dataset.metaTone || "",
      disabled: o.disabled
    }));
    options = normalizeSelectOptions(raw);
    renderOptionRows();
    updateTriggerDisplay();
  }

  function syncValue(val = null) {
    if (val != null) selectEl.value = String(val);
    updateTriggerDisplay();
    updateSelectedRows();
  }

  function destroy() {
    close(true);
    openSelectRegistry.delete(api);
    trigger.removeEventListener("click", handleTriggerClick);
    trigger.removeEventListener("keydown", handleTriggerKeydown);
    selectEl.removeEventListener("change", handleNativeChange);
    document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    window.removeEventListener("resize", handleViewportChange);
    window.removeEventListener("scroll", handleViewportChange, true);
    menu.remove();
  }

  const api = {
    trigger,
    menu,
    select: selectEl,
    setOptions,
    syncFromSelect,
    syncValue,
    open,
    close,
    isOpen: () => isMenuOpen,
    destroy
  };

  openSelectRegistry.add(api);
  syncFromSelect();
  return api;
}

/* ==================== CUSTOM TOOLTIP POPOVER ==================== */

/**
 * Installs a single delegated SoSoValue-themed tooltip portal on document.body.
 * Automatically suppresses OS-native white/grey `title` popups by migrating
 * non-empty HTML `title` attributes onto `data-tooltip` on first interaction.
 */
export function initCustomTooltips() {
  if (typeof document === "undefined") return null;
  if (activeTooltipController) return activeTooltipController;

  const tip = document.createElement("div");
  tip.className = "soso-tooltip hidden";
  tip.id = "soso-global-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");

  const textNode = document.createElement("span");
  textNode.className = "soso-tooltip-text";

  const arrowNode = document.createElement("span");
  arrowNode.className = "soso-tooltip-arrow";
  arrowNode.setAttribute("aria-hidden", "true");

  tip.append(textNode, arrowNode);
  document.body.appendChild(tip);

  let currentAnchor = null;
  let openTimer = null;
  let hideTimer = null;
  let lastHiddenAt = 0;
  let lastInteractionKeyboard = false;

  function resolveTooltipTarget(node) {
    if (!(node instanceof Element)) return null;
    const candidate = node.closest("[data-tooltip], [title]");
    if (!candidate) return null;
    // Never hijack SVG <title> elements; only operate on HTML/SVG attributes
    if (candidate.hasAttribute("title")) {
      const nativeTitle = candidate.getAttribute("title");
      if (nativeTitle && !candidate.getAttribute("data-tooltip")) {
        candidate.setAttribute("data-tooltip", nativeTitle);
      }
      candidate.removeAttribute("title");
    }
    const text = (candidate.getAttribute("data-tooltip") || "").trim();
    return text ? { el: candidate, text } : null;
  }

  function positionTip(anchor) {
    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hide(true);
      return;
    }
    const preferred = anchor.getAttribute("data-tooltip-pos") || "auto";
    const tipRect = tip.getBoundingClientRect();
    const pos = computeTooltipPosition(
      rect,
      { width: tipRect.width || 160, height: tipRect.height || 28 },
      { width: window.innerWidth, height: window.innerHeight },
      { preferred, gap: 8, margin: 8 }
    );
    tip.dataset.placement = pos.placement;
    tip.style.top = `${pos.top}px`;
    tip.style.left = `${pos.left}px`;
    tip.style.setProperty("--tip-arrow-left", `${pos.arrowLeft}px`);
  }

  function showNow(anchor, text) {
    if (!anchor || !anchor.isConnected || !text) return;
    clearTimeout(hideTimer);
    hideTimer = null;

    if (currentAnchor && currentAnchor !== anchor) {
      if (currentAnchor.getAttribute("aria-describedby") === tip.id) {
        currentAnchor.removeAttribute("aria-describedby");
      }
    }
    currentAnchor = anchor;
    textNode.textContent = text;

    tip.classList.remove("hidden");
    tip.setAttribute("aria-hidden", "false");
    positionTip(anchor);
    if (!anchor.hasAttribute("aria-describedby")) {
      anchor.setAttribute("aria-describedby", tip.id);
    }
    requestAnimationFrame(() => {
      if (currentAnchor !== anchor) return;
      positionTip(anchor);
      tip.classList.add("is-visible");
    });
  }

  function scheduleShow(anchor, text, immediate = false) {
    clearTimeout(openTimer);
    clearTimeout(hideTimer);
    hideTimer = null;
    if (immediate) {
      showNow(anchor, text);
      return;
    }
    const warm = (Date.now() - lastHiddenAt) <= TOOLTIP_WARM_WINDOW_MS || tip.classList.contains("is-visible");
    const delay = warm ? TOOLTIP_WARM_DELAY_MS : TOOLTIP_OPEN_DELAY_MS;
    openTimer = setTimeout(() => {
      openTimer = null;
      showNow(anchor, text);
    }, delay);
  }

  function hide(immediate = false) {
    clearTimeout(openTimer);
    openTimer = null;
    clearTimeout(hideTimer);
    hideTimer = null;

    const finalize = () => {
      if (currentAnchor && currentAnchor.getAttribute("aria-describedby") === tip.id) {
        currentAnchor.removeAttribute("aria-describedby");
      }
      if (tip.classList.contains("is-visible")) {
        lastHiddenAt = Date.now();
      }
      currentAnchor = null;
      tip.classList.remove("is-visible");
      tip.classList.add("hidden");
      tip.setAttribute("aria-hidden", "true");
    };

    if (immediate || prefersReducedMotion()) {
      finalize();
    } else {
      hideTimer = setTimeout(finalize, TOOLTIP_HIDE_GRACE_MS);
    }
  }

  function refresh(anchor) {
    if (!anchor || currentAnchor !== anchor || tip.classList.contains("hidden")) return;
    const text = (anchor.getAttribute("data-tooltip") || "").trim();
    if (!text) {
      hide(true);
      return;
    }
    textNode.textContent = text;
    positionTip(anchor);
  }

  document.addEventListener("keydown", (e) => {
    lastInteractionKeyboard = true;
    if (e.key === "Escape") hide(true);
  }, true);

  document.addEventListener("pointerdown", () => {
    lastInteractionKeyboard = false;
    hide(true);
  }, true);

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const resolved = resolveTooltipTarget(e.target);
    if (!resolved) {
      if (currentAnchor) hide(false);
      return;
    }
    if (resolved.el === currentAnchor && tip.classList.contains("is-visible")) return;
    scheduleShow(resolved.el, resolved.text, false);
  });

  document.addEventListener("pointerout", (e) => {
    if (!currentAnchor) return;
    const related = e.relatedTarget;
    if (related instanceof Node && currentAnchor.contains(related)) return;
    hide(false);
  });

  document.addEventListener("focusin", (e) => {
    if (!lastInteractionKeyboard) return;
    const resolved = resolveTooltipTarget(e.target);
    if (resolved) scheduleShow(resolved.el, resolved.text, true);
  });

  document.addEventListener("focusout", () => {
    if (currentAnchor) hide(true);
  });

  window.addEventListener("scroll", () => hide(true), true);
  window.addEventListener("resize", () => hide(true));

  activeTooltipController = {
    element: tip,
    show: showNow,
    hide,
    refresh
  };
  return activeTooltipController;
}

/* ==================== MODAL TRANSITION & FOCUS TRAP CONTROLLER ==================== */

export function createModalController() {
  if (typeof document === "undefined") {
    return { open() {}, close() {}, closeAll() {}, isAnyOpen: () => false };
  }

  const closeTimers = new Map();
  const returnFocusMap = new Map();
  const stack = [];

  function getFocusableElements(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
      if (el.closest(".hidden")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0;
    });
  }

  function open(id, focusEl = null) {
    const backdrop = document.getElementById(id);
    if (!backdrop) return;

    closeAllCustomMenus();
    activeTooltipController?.hide(true);

    if (closeTimers.has(id)) {
      clearTimeout(closeTimers.get(id));
      closeTimers.delete(id);
    }

    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest(".modal-backdrop")) {
      returnFocusMap.set(id, active);
    }

    const idx = stack.indexOf(id);
    if (idx >= 0) stack.splice(idx, 1);
    stack.push(id);

    backdrop.classList.remove("hidden", "is-closing");
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      const target = focusEl && !focusEl.disabled && !focusEl.closest(".hidden")
        ? focusEl
        : (backdrop.querySelector("input:not([disabled]):not([type='hidden']), button[data-close-modal]") || getFocusableElements(backdrop)[0]);
      if (target && typeof target.focus === "function") {
        target.focus();
      }
    });
  }

  function close(id, { restoreFocus = true, onClosed = null } = {}) {
    const backdrop = document.getElementById(id);
    if (!backdrop) return;

    const idx = stack.indexOf(id);
    if (idx >= 0) stack.splice(idx, 1);

    if (closeTimers.has(id)) {
      clearTimeout(closeTimers.get(id));
      closeTimers.delete(id);
    }

    backdrop.classList.remove("is-open");

    const finish = () => {
      backdrop.classList.remove("is-closing");
      backdrop.classList.add("hidden");
      if (typeof onClosed === "function") onClosed();
      if (restoreFocus) {
        const prev = returnFocusMap.get(id);
        returnFocusMap.delete(id);
        if (prev && prev.isConnected && typeof prev.focus === "function") {
          prev.focus();
        }
      }
    };

    if (backdrop.classList.contains("hidden") || prefersReducedMotion()) {
      finish();
      return;
    }

    backdrop.classList.add("is-closing");
    const timer = setTimeout(() => {
      closeTimers.delete(id);
      finish();
    }, MODAL_CLOSE_MS);
    closeTimers.set(id, timer);
  }

  function closeAll(opts = {}) {
    document.querySelectorAll(".modal-backdrop").forEach((m) => {
      if (!m.classList.contains("hidden")) {
        close(m.id, opts);
      }
    });
  }

  function isAnyOpen() {
    return stack.length > 0;
  }

  // Keep Tab navigation trapped within the topmost open modal
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !stack.length) return;
    const topId = stack[stack.length - 1];
    const backdrop = document.getElementById(topId);
    if (!backdrop || backdrop.classList.contains("hidden")) return;
    const focusables = getFocusableElements(backdrop);
    if (!focusables.length) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !backdrop.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !backdrop.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  });

  return { open, close, closeAll, isAnyOpen };
}

/* ==================== INPUT AFFORDANCE HELPERS ==================== */

/**
 * Wires custom clear button + optional keyboard hint pill (`/` shortcut) for
 * search or text inputs so OS-native search clear icons stay hidden.
 */
export function enhanceClearableInput({ input, clearBtn, kbdHint = null, onClear = null }) {
  if (!input) return { sync() {} };

  function sync() {
    const hasVal = String(input.value || "").length > 0;
    if (clearBtn) clearBtn.classList.toggle("hidden", !hasVal);
    if (kbdHint) kbdHint.classList.toggle("hidden", hasVal);
  }

  function clearAndNotify(refocus = true) {
    if (!input.value) return;
    input.value = "";
    sync();
    if (typeof onClear === "function") onClear();
    else input.dispatchEvent(new Event("input", { bubbles: true }));
    if (refocus) input.focus();
  }

  input.addEventListener("input", sync);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (input.value) {
      e.preventDefault();
      e.stopPropagation();
      clearAndNotify(true);
    } else {
      input.blur();
    }
  });

  clearBtn?.addEventListener("click", (e) => {
    e.preventDefault();
    clearAndNotify(true);
  });

  sync();
  return { sync };
}

/**
 * Wires a crisp show/hide visibility toggle for password inputs (e.g., BYOK key).
 */
export function enhancePasswordToggle({ input, toggleBtn }) {
  if (!input || !toggleBtn) return { reset() {} };

  function setVisible(visible) {
    input.type = visible ? "text" : "password";
    toggleBtn.setAttribute("aria-pressed", String(visible));
    toggleBtn.setAttribute("aria-label", visible ? "Hide API key" : "Show API key");
    toggleBtn.setAttribute("data-tooltip", visible ? "Hide API key" : "Show API key");
    activeTooltipController?.refresh(toggleBtn);
  }

  toggleBtn.addEventListener("click", () => {
    setVisible(input.type === "password");
    input.focus();
  });

  setVisible(false);
  return { reset: () => setVisible(false) };
}
