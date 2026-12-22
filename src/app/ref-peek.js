import { state } from "./state.js";
import { apiGet } from "./api.js";
import { esc, isOverdue } from "./utils.js";
import { hdPosterAttrs } from "./title-page.js";
import { avatarHtml, loadAvatars } from "./profile.js";
import { loadAssignable } from "./titles-admin.js";
import { fmtDay } from "./people.js";

const OPEN_MS = 180;
const CLOSE_MS = 140;
const TTL = 5 * 60_000;
const cache = new Map();
let pop = null, openTimer = 0, closeTimer = 0, anchor = null;

async function fetchRef(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  const at = key.indexOf(":");
  const kind = key.slice(0, at), id = key.slice(at + 1);
  let data = null;
  if (kind === "report") data = await apiGet(`/report/${id}`);
  else if (kind === "nick") {
    const same = u => String(u.username || "").toLowerCase() === id.toLowerCase();
    const who = (state.users || []).find(same) || (await loadAssignable()).find(same);
    data = who ? await apiGet(`/user/${who.telegram_id}`) : null;
  }
  cache.set(key, { at: Date.now(), data });
  return data;
}

function reportHtml(d) {
  const people = d.assignees || [];
  const late = isOverdue(d);
  return `
    ${d.title_id ? `<img class="rp-art" ${hdPosterAttrs(d.title_id, d.poster_url, 92)} alt="">` : ""}
    <div class="rp-main">
      <span class="rp-src">${esc(d.public_id)} · ${esc(d.status_label || "")}</span>
      <b>${esc(d.title_name || d.title || "")}</b>
      ${d.title_name && d.title ? `<p>${esc(d.title)}</p>` : ""}
      ${d.deadline ? `<p class="${late ? "late" : ""}">${late ? "Срок прошёл" : "Срок"} ${esc(fmtDay(d.deadline))}</p>` : ""}
      ${people.length ? `<div class="rp-faces">${people.slice(0, 6).map(p => avatarHtml(p.telegram_id, p.first_name || p.username, "sm")).join("")}${people.length > 6 ? `<i>+${people.length - 6}</i>` : ""}</div>` : `<p>Никто не назначен</p>`}
    </div>`;
}

function userHtml(d) {
  return `
    <div class="rp-ava">${avatarHtml(d.telegram_id, d.display_name || d.name, "sm")}</div>
    <div class="rp-main">
      <span class="rp-src">${esc(d.role || "без роли")}</span>
      <b>${esc(d.display_name || d.name || "")}</b>
      <p>${d.assigned ?? 0} на руках · ${d.completed_total ?? 0} закрыто${d.overdue ? ` · ${d.overdue} просрочено` : ""}</p>
    </div>`;
}

function place(el) {
  const a = (el.getClientRects()[0] || el.getBoundingClientRect());
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const above = a.top - h - 10 > 44;
  const x = a.left + a.width / 2 - w / 2;
  const y = above ? a.top - h - 10 : a.bottom + 10;
  pop.dataset.side = above ? "top" : "bottom";
  pop.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
  pop.style.top = `${Math.max(44, Math.min(y, window.innerHeight - h - 8))}px`;
}

async function open(el) {
  const key = el.dataset.peek;
  let d = null;
  try { d = await fetchRef(key); } catch (_) { }
  if (!d || anchor !== el || !el.isConnected) return;
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "ref-peek";
    pop.addEventListener("mouseenter", () => clearTimeout(closeTimer));
    pop.addEventListener("mouseleave", leave);
    document.body.append(pop);
  }
  pop.classList.remove("on");
  pop.innerHTML = key.startsWith("report:") ? reportHtml(d) : userHtml(d);
  loadAvatars(pop);
  place(el);
  void pop.offsetWidth;
  pop.classList.add("on");
}

function close() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  anchor = null;
  pop?.classList.remove("on");
}
function leave() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  closeTimer = setTimeout(close, CLOSE_MS);
}

document.addEventListener("mouseover", e => {
  const el = e.target.closest?.("[data-peek]");
  if (!el || el === anchor) { if (el) clearTimeout(closeTimer); return; }
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  anchor = el;
  openTimer = setTimeout(() => open(el), OPEN_MS);
});
document.addEventListener("mouseout", e => {
  const el = e.target.closest?.("[data-peek]");
  if (el && !el.contains(e.relatedTarget)) leave();
});
document.addEventListener("pointerdown", close, true);
document.addEventListener("keydown", close, true);
document.addEventListener("scroll", () => { if (pop?.classList.contains("on")) close(); }, true);
