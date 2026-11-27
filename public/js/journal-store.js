/**
 * SoSoDesk — Browser LocalStorage Paper Journal & Audit Trail (`journal-store.js`)
 *
 * Persistence Contract:
 * - Stores paper tickets locally under `STORAGE_KEY` (`sosodesk.journal.v1`) so
 *   sessions survive reloads without a backend database or wallet signing.
 * - Every storage call is wrapped in `try/catch` to degrade gracefully under
 *   private browsing or full storage quota.
 * - Entry lifecycle: `appendTicket()` (status: `"open"`) -> `closeTicket()`
 *   (locks realized P&L/R, status: `"closed"`) -> `deleteTicket()` / `clearJournal()`.
 */

const STORAGE_KEY = "sosodesk.journal.v1";

/** Reads persisted journal entries (newest first); returns `[]` on missing/corrupt JSON. */
export function loadJournal() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveJournal(entries) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function appendTicket(ticket) {
  const current = loadJournal();
  const entry = {
    id: `tk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    loggedAt: new Date().toISOString(),
    status: "open",
    closedAt: null,
    exitPrice: null,
    realizedPnlUsd: null,
    realizedR: null,
    ...ticket
  };
  const next = [entry, ...current];
  saveJournal(next);
  return { entry, entries: next };
}

export function closeTicket(id, exitPrice, realizedPnlUsd, realizedR) {
  const current = loadJournal();
  const next = current.map((item) => {
    if (item.id !== id) return item;
    return {
      ...item,
      status: "closed",
      closedAt: new Date().toISOString(),
      exitPrice,
      realizedPnlUsd,
      realizedR
    };
  });
  saveJournal(next);
  return next;
}

export function deleteTicket(id) {
  const next = loadJournal().filter((item) => item.id !== id);
  saveJournal(next);
  return next;
}

export function clearJournal() {
  saveJournal([]);
  return [];
}

export function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
