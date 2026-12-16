export const errMsg = e => (e && typeof e === "object" && e.message) ? e.message : String(e ?? "Ошибка");
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export function md(src) {
  if (!src) return "";
  let html = esc(src)
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/^# (.+)$/gm, "<h3>$1</h3>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/^- (.+)$/gm, "<li>$1</li>")
    .replace(/(<li>.+<\/li>\n?)+/g, m => "<ul>" + m.replace(/\n/g, "") + "</ul>")
    .replace(/\n\n+/g, "</p><p>")
    .replace(/(<\/h[34]>|<\/ul>)\n/g, "$1")
    .replace(/\n/g, "<br>");
  return "<p>" + html + "</p>";
}
export const fmtSize = b => b > 1073741824 ? (b / 1073741824).toFixed(1) + " GB" : b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : (b / 1024).toFixed(1) + " KB";
export const fmtDate = ts => ts ? new Date(ts * 1000).toLocaleDateString() : "—";

export async function withBusy(btn, fn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try { return await fn(); } finally { if (btn.isConnected) btn.disabled = false; }
}

export function shortHash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}

export async function confirmAction(msg) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "lt-confirm-overlay";
    overlay.innerHTML = `<div class="lt-confirm-box"><p>${esc(msg)}</p><div class="lt-confirm-actions"><button class="lt-btn lt-btn-primary lt-confirm-yes">Да</button><button class="lt-btn lt-confirm-no">Отмена</button></div></div>`;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    document.body.appendChild(overlay);
    const prevFocus = document.activeElement;
    const done = v => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      try { prevFocus?.focus?.(); } catch { }
      resolve(v);
    };
    const onKey = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        done(!document.activeElement?.classList.contains("lt-confirm-no"));
      }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("click", e => { if (e.target === overlay) done(false); });
    overlay.querySelector(".lt-confirm-yes").addEventListener("click", () => done(true));
    overlay.querySelector(".lt-confirm-no").addEventListener("click", () => done(false));
    overlay.querySelector(".lt-confirm-no").focus();
  });
}

export function promptName(title, value = "") {
  return new Promise(resolve => {
    const ov = document.createElement("div");
    ov.className = "lt-confirm-overlay";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.innerHTML = `<div class="lt-confirm-box"><p>${esc(title)}</p><input type="text" class="lt-input u-w100p" value="${esc(value)}"><div class="lt-confirm-actions"><button class="lt-btn lt-btn-primary">OK</button><button class="lt-btn">Отмена</button></div></div>`;
    document.body.appendChild(ov);
    const prevFocus = document.activeElement;
    const inp = ov.querySelector("input");
    inp.focus();
    inp.select();
    const done = v => {
      document.removeEventListener("keydown", onKey, true);
      ov.remove();
      try { prevFocus?.focus?.(); } catch { }
      resolve(v);
    };
    const onKey = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    document.addEventListener("keydown", onKey, true);
    ov.addEventListener("click", e => { if (e.target === ov) done(null); });
    const [ok, cancel] = ov.querySelectorAll("button");
    ok.addEventListener("click", () => done(inp.value.trim() || null));
    cancel.addEventListener("click", () => done(null));
    inp.addEventListener("keydown", e => { if (e.key === "Enter") done(inp.value.trim() || null); });
  });
}

export const HOME_ICONS = {
  steam: '<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="6"/><path d="M6 12h4M8 10v4"/><circle cx="15.5" cy="11" r=".6"/><circle cx="17.5" cy="13" r=".6"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M5 20c1.5-3.5 4-5 7-5s5.5 1.5 7 5"/></svg>',
  mode: '<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/></svg>',
  drop: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>',
};

export const UI_ICONS = {
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 11-2.34-5.66M20 4v4h-4"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  manage: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="10" rx="5"/><path d="M8 12h3M9.5 10.5v3"/><circle cx="16" cy="12" r=".8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  rename: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16M9 4v16"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/></svg>',
  wrench: '<svg viewBox="0 0 24 24"><path d="M14 6a4 4 0 005 5l-8 8a2 2 0 01-3-3z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18a4 4 0 010-8 6 6 0 0111 2 3 3 0 010 6z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 4l2.4 5 5.6.6-4.2 3.8 1.2 5.6L12 16.3 7 19l1.2-5.6L4 9.6l5.6-.6z"/></svg>',
  puzzle: '<svg viewBox="0 0 24 24"><path d="M9 4h3v3a2 2 0 104 0V4h4v6h-3a2 2 0 100 4h3v6h-6v-3a2 2 0 10-4 0v3H4v-6h3a2 2 0 100-4H4V4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8" cy="8" r="1"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
  no: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/></svg>',
  chevL: '<svg viewBox="0 0 24 24"><path d="M14 6l-6 6 6 6"/></svg>',
  chevR: '<svg viewBox="0 0 24 24"><path d="M10 6l6 6-6 6"/></svg>',
};

export const DRAWER_ICONS = {
  copy: '<svg class="lt-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  depots: '<svg class="lt-icon" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-12 7"/></svg>',
  download: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  play: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  drm: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M7 3v6a5 5 0 0 0 10 0V3M7 21v-4M17 21v-4"/></svg>',
  globe: '<svg class="lt-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  ext: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  folder: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  trash: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  close: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};
