import { state } from "./state.js";
import { apiPost, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { personName } from "./people-names.js";

const ROLES = [["dub", "даббер"], ["sound", "звукарь"], ["subs", "саббер"], ["other", ""]];
const ROLE_NAME = Object.fromEntries(ROLES);
const LIMIT = 300;
const HINTS = {
  1: ["Хочу озвучивать", "Нравится сюжет", "Красивая рисовка", "Знаю первоисточник"],
  "-1": ["Не мой жанр", "Слабый сюжет", "Не нравится рисовка", "Не успеем по срокам"],
};
export const LIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H19a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/></svg>';
export const DISLIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 13V4h3v9zM17 13l-4 7c-1.5 0-2.5-1-2.2-2.6l.6-3.4H5a2 2 0 0 1-2-2.3l1.2-6A2 2 0 0 1 6.2 4H17"/></svg>';
const SAID_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/></svg>';

function userByName(name) {
  const key = String(name || "").trim().toLowerCase().replace(/^@/, "");
  if (!key) return null;
  return (state.users || []).find(u => [u.name, u.first_name, u.username].some(x => String(x || "").trim().toLowerCase().replace(/^@/, "") === key)) || null;
}

export function votersOf(t) {
  if (Array.isArray(t?.voters)) return t.voters.map(v => ({ ...v, name: personName(v.telegram_id, v.name) }));
  const vr = t?.votes_by_role || {};
  return ROLES.flatMap(([role]) => (vr[`${role}_names`] || []).map(name => ({ name, role, vote: 1, comment: "", telegram_id: userByName(name)?.telegram_id || null })));
}

const plainTip = s => String(s || "").replace(/[|~]/g, " ");
const tipLine = v => `${plainTip(v.name)}|${plainTip([ROLE_NAME[v.role], v.vote < 0 && "против", v.comment && `«${v.comment}»`].filter(Boolean).join(" · "))}`;

export function faceHtml(v, tip = true) {
  return `<span class="avatar-bubble${v.vote < 0 ? " no" : ""}"${v.telegram_id ? ` data-avatar-for="${esc(v.telegram_id)}"` : ""}${tip ? ` data-avatar-tip="${esc(tipLine(v))}"` : ""}>${esc(String(v.name || "?").trim().charAt(0).toUpperCase() || "?")}</span>`;
}

export function votersHtml(t, max = 5) {
  const all = votersOf(t), voted = all.filter(v => v.vote).sort((a, b) => b.vote - a.vote || !!b.comment - !!a.comment), said = all.filter(v => v.comment);
  if (!voted.length) return `<div class="tv-who none">Пока никто не голосовал</div>`;
  const shown = voted.length > max ? voted.slice(0, max - 1) : voted, rest = voted.slice(shown.length);
  return `<div class="tv-who"><span class="tv-faces">${shown.map(v => faceHtml(v)).join("")}${rest.length ? `<span class="avatar-bubble more" data-avatar-tip="${esc(rest.map(tipLine).join("~~"))}">+${rest.length}</span>` : ""}</span>${said.length ? `<span class="tv-said" data-avatar-tip="${esc(said.map(v => `${plainTip(v.name)}${v.vote < 0 ? ", против" : ""}|${plainTip(`«${v.comment}»`)}`).join("~~"))}">${SAID_ICON}${said.length}</span>` : ""}</div>`;
}

export function lastSaidHtml(t) {
  const v = votersOf(t).filter(x => x.comment).pop();
  return v ? `<p class="tv-quote">«${esc(v.comment)}»<span>${esc(v.name)}</span></p>` : "";
}

const isMe = v => String(v.telegram_id || "") === String(state.telegramId || "");
export const myComment = t => votersOf(t).find(isMe)?.comment || "";

export function opinionsHtml(d) {
  const all = votersOf(d), said = all.filter(v => v.comment).reverse(), quiet = all.filter(v => !v.comment && v.vote).sort((a, b) => b.vote - a.vote), mine = myComment(d);
  const write = d.my_vote ? `<button type="button" class="tv-write" data-tv-write>${mine ? "Изменить моё мнение" : "Написать, почему"}</button>` : "";
  return `
    <section class="tpg-section" data-tv-opinions>
      <div class="tpg-section-head"><h3>Что думает команда</h3>${write}</div>
      ${said.length ? `<div class="tv-list">${said.map(v => `
        <article class="tv-item${v.vote < 0 ? " no" : ""}">
          ${faceHtml(v, false)}
          <div><b>${esc(v.name)}</b><small>${[ROLE_NAME[v.role], v.vote < 0 ? "против" : "за"].filter(Boolean).join(", ")}</small><p>${esc(v.comment)}</p></div>
        </article>`).join("")}</div>` : ""}
      ${quiet.length ? `<div class="tv-quiet"><span class="tv-faces">${quiet.map(v => faceHtml(v)).join("")}</span><span>${[[1, said.length ? "Ещё за" : "Проголосовали за"], [-1, "Против"]].map(([side, label]) => { const who = quiet.filter(v => v.vote === side); return who.length ? `${label}: ${who.slice(0, 3).map(v => esc(v.name)).join(", ")}${who.length > 3 ? ` и ещё ${who.length - 3}` : ""}` : ""; }).filter(Boolean).join(" · ")}</span></div>` : ""}
      ${!said.length && !quiet.length ? `<div class="tpg-empty">${d.my_vote ? "Вы первый, кто проголосовал. Можно объяснить, почему." : "Голосов пока нет. Проголосуйте и напишите, почему."}</div>` : ""}
    </section>`;
}

let shut = null;
export const closeVoteNote = () => shut?.();

export function openVoteNote(anchor, { titleId, vote, comment = "", fresh = false, onVote }) {
  shut?.();
  const like = vote === 1, pop = document.createElement("div");
  pop.className = `tv-pop${like ? "" : " no"}`;
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", like ? "Почему нравится" : "Почему не нравится");
  pop.innerHTML = `
    <b>${like ? (fresh ? "Голос «за» принят" : "Ваш голос: нравится") : (fresh ? "Голос «против» принят" : "Ваш голос: не нравится")}</b>
    <small>${like ? "Напишите команде, почему стоит взять" : "Напишите команде, что не так"}. Комментарий увидят все, писать не обязательно.</small>
    <div class="tv-hints">${HINTS[vote].map(h => `<button type="button" data-hint>${h}</button>`).join("")}</div>
    <textarea rows="2" maxlength="${LIMIT}" placeholder="${like ? "Например: хочу озвучивать главную героиню" : "Например: похоже на прошлый сезон, скучно"}">${esc(comment)}</textarea>
    <div class="tv-acts"><button type="button" class="tv-drop" data-drop>Снять голос</button><span></span><button type="button" class="btn primary sm" data-send>${comment ? "Сохранить" : "Отправить"}</button></div>`;
  document.body.append(pop);
  const place = () => {
    const at = anchor.isConnected ? anchor.getBoundingClientRect() : null;
    if (!at || !at.width) return close();
    const w = pop.offsetWidth, h = pop.offsetHeight, up = at.top - h - 12 > 56;
    const x = Math.max(12, Math.min(window.innerWidth - w - 12, at.left + at.width / 2 - w / 2));
    pop.style.left = `${x}px`;
    pop.style.top = `${up ? at.top - h - 12 : Math.min(window.innerHeight - h - 12, at.bottom + 12)}px`;
    pop.style.setProperty("--from", `${at.left + at.width / 2 - x}px ${up ? "100%" : "0%"}`);
  };
  const ctl = new AbortController(), on = (el, ev, fn, opt = {}) => el.addEventListener(ev, fn, { ...opt, signal: ctl.signal });
  const text = pop.querySelector("textarea"), send = pop.querySelector("[data-send]");
  const sync = () => {
    send.disabled = text.value.trim() === comment.trim();
    const has = text.value.toLowerCase();
    pop.querySelectorAll("[data-hint]").forEach(b => b.classList.toggle("on", has.includes(b.textContent.toLowerCase())));
  };
  const close = () => {
    if (shut !== close) return;
    shut = null;
    ctl.abort();
    pop.remove();
  };
  shut = close;
  const push = async body => {
    pop.classList.add("busy");
    try {
      const r = await apiPost(`/public/titles/${titleId}/vote`, body);
      close();
      onVote(r);
    } catch (e) {
      pop.classList.remove("busy");
      toast(e.message, "error");
    }
  };
  on(send, "click", () => push({ vote, comment: text.value.trim() }));
  on(pop.querySelector("[data-drop]"), "click", () => push({ vote: 0 }));
  on(pop, "click", e => {
    const hint = e.target.closest("[data-hint]")?.textContent;
    if (!hint) return;
    const said = text.value.split(",").map(x => x.trim()).filter(Boolean), at = said.findIndex(x => x.toLowerCase() === hint.toLowerCase());
    if (at >= 0) said.splice(at, 1);
    else said.push(hint);
    text.value = said.map((x, i) => (i ? x.charAt(0).toLowerCase() : x.charAt(0).toUpperCase()) + x.slice(1)).join(", ").slice(0, LIMIT);
    sync();
    text.focus();
  });
  on(text, "input", sync);
  on(document, "keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    else if (e.key === "Enter" && !e.shiftKey && e.target === text) { e.preventDefault(); if (!send.disabled) send.click(); }
    else if (pop.contains(e.target)) e.stopPropagation();
  }, { capture: true });
  on(document, "pointerdown", e => { if (!pop.contains(e.target)) close(); }, { capture: true });
  on(window, "resize", place);
  on(document, "scroll", e => { if (!pop.contains(e.target)) place(); }, { capture: true, passive: true });
  sync();
  place();
  requestAnimationFrame(() => pop.classList.add("on"));
  if (!fresh) text.focus();
}

export const votesText = (likes, dislikes) => (likes + dislikes ? `${likes} ${plural(likes, "голос", "голоса", "голосов")} за${dislikes ? `, ${dislikes} против` : ""}` : "голосов пока нет");
