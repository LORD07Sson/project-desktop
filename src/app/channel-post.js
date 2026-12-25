
import { API_BASE, apiGet, apiPost, openSheet, dismissSheet, toast, dialogSkeletonHtml, mediaUrl, ensureMediaToken, askConfirm, clientHeaders } from "./api.js";
import { esc } from "./utils.js";
import { enhanceSelects } from "./fancy-select.js";
import { posterSrc } from "./reports.js";
import { titleArt } from "./title-page.js";
import { seriesParts } from "./reports.js";

document.addEventListener("error", e => {
  if (e.target.tagName === "IMG" && e.target.closest(".cp-pv-video")) e.target.remove();
}, true);

const SAVE_DELAY_MS = 700;
const BLANK_POST = "📌  — Серия .\n\n🎙 Роли озвучивали: .\n\n🎧 Тайминг и работа со звуком: .\n\n✏️ Роспись субтитров: .\n\nВсем приятного просмотра!\n#\n#DreamyVoice";
const EMPTY_LINE = /^(?:📌\s*—|.*Серия\s*\.|[^:\n]+:\s*\.\s*$|#\s*$)/mu;
const ALLOWED = new Set(["B", "STRONG", "I", "EM", "U", "INS", "S", "STRIKE", "DEL", "CODE", "PRE", "BLOCKQUOTE", "SPAN", "TG-SPOILER", "TG-EMOJI", "A", "BR"]);
const I = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>',
};

const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const weigh = t => Array.from(t).reduce((n, c) => n + (/\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0);
function labelCap(view, perRow) {
  const total = view === "phone" ? 340 : 400, per = (total - 4 * (perRow - 1)) / perRow;
  return Math.max(2, Math.floor((per - (view === "phone" ? 22 : 18)) / (view === "phone" ? 7.4 : 6.4)));
}
function clipLabel(text, cap) {
  let n = 0, out = "";
  for (const c of Array.from(text)) { n += /\p{Extended_Pictographic}/u.test(c) ? 2 : 1; if (n > cap) break; out += c; }
  return out;
}

function linkRows(d, links) {
  const manual = links.some(l => l.newrow), n = d.per_row || 2, rows = [];
  links.forEach((l, i) => {
    if (!rows.length || (manual ? l.newrow : rows[rows.length - 1].length >= n)) rows.push([]);
    rows[rows.length - 1].push(l);
  });
  return rows;
}

export function sanitize(html) {
  const doc = new window.DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const walk = node => {
    [...node.childNodes].forEach(ch => {
      if (ch.nodeType === 3) {
        ch.nodeValue = ch.nodeValue.replace(/(?![©®™])\p{Extended_Pictographic}(?![\uFE0E\uFE0F\u200D\u{1F3FB}-\u{1F3FF}])/gu, "$&\uFE0F");
        if (node.closest("a, code, pre")) return;
        const parts = ch.nodeValue.split(/((?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+)/u);
        if (parts.length > 1) ch.replaceWith(...parts.map((x, i) => {
          if (i % 2 === 0) return x;
          const tag = document.createElement("span");
          tag.className = "cp-tag";
          tag.textContent = x;
          return tag;
        }));
        return;
      }
      if (ch.nodeType !== 1 || !ALLOWED.has(ch.tagName)) {
        ch.replaceWith(document.createTextNode(ch.textContent || ""));
        return;
      }
      const href = ch.tagName === "A" ? ch.getAttribute("href") || "" : "";
      [...ch.attributes].forEach(a => ch.removeAttribute(a.name));
      if (ch.tagName === "A") {
        if (/^(https?:|tg:)/i.test(href)) { ch.setAttribute("href", href); ch.setAttribute("target", "_blank"); ch.setAttribute("rel", "noopener"); }
      }
      if (ch.tagName === "TG-SPOILER") ch.setAttribute("class", "cp-spoiler");
      walk(ch);
    });
  };
  const root = doc.body.firstChild;
  walk(root);
  return root.innerHTML.replace(/\n/g, "<br>");
}

const namesOf = line => line.slice(line.indexOf(":") + 1).replace(/\.\s*$/, "").split(",").map(x => x.trim()).filter(Boolean);
export function postChanges(list) {
  return (list || []).map(({ was, now }) => {
    const num = s => (s.match(/сери[яю]\s*[#№]?\s*(\d+)/i) || [])[1];
    if (was && now && num(was) && num(now) && was.replace(num(was), "") === now.replace(num(now), "")) return `Серия ${num(was)} → ${num(now)}`;
    const head = now.slice(0, now.indexOf(":"));
    if (head && was.startsWith(`${head}:`)) {
      const a = namesOf(was), b = namesOf(now);
      const diff = [...b.filter(x => !a.includes(x)).map(x => `+ ${x}`), ...a.filter(x => !b.includes(x)).map(x => `− ${x}`)];
      return diff.length ? `${head}: ${diff.join(", ")}` : "";
    }
    return now ? `Новая строка: ${now}` : `Убрана строка: ${was}`;
  }).filter(Boolean);
}
export function postChecksHtml(check) {
  if (!check) return "";
  const diff = postChanges(check.changes);
  return `
    ${check.checks.map(c => `<div class="cp-ck is-${c.level === "bad" ? "bad" : "warn"}"><i></i><span>${esc(c.text)}${c.link ? ` <a href="${esc(c.link)}" target="_blank" rel="noopener">открыть</a>` : ""}</span></div>`).join("")
      || `<div class="cp-ck is-ok"><i></i><span>Замечаний нет</span></div>`}
    ${check.prev ? `<div class="cp-diff"><b>${diff.length ? `Что поменялось после серии ${esc(check.prev.episode)}` : `Текст как в серии ${esc(check.prev.episode)}`}</b>${diff.map(t => `<span>${esc(t)}</span>`).join("")}</div>`
      : `<div class="cp-diff"><b>Прошлых серий в канале не нашёл</b><span>Текст собран по обычной форме постов, проверьте название и хештег.</span></div>`}
    ${check.basis?.length ? `<div class="cp-diff"><b>Откуда взяты имена</b>${check.basis.map(t => `<span>${esc(t)}</span>`).join("")}</div>` : ""}`;
}

export async function openChannelPostSheet(openId = null, { publicId = "", reviewing = false, onClose = null } = {}) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Пост в канал</h2>${dialogSkeletonHtml(6)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "cp-sheet");
  if (publicId) sheet.classList.add("cp-report");
  if (onClose) overlay.addEventListener("sheet-dismissed", onClose, { once: true });
  const close = () => dismissSheet(overlay);

  let check = null;
  let strip = {};
  let moreOpen = null;
  let meta;
  let people = [];
  let post = null;
  let view = (() => { try { return localStorage.getItem("cp-view") === "pc" ? "pc" : "phone"; } catch (_) { return "phone"; } })();
  let saveTimer = null;
  let saving = Promise.resolve();

  try {
    if (publicId) {
      check = await apiPost(`/report/${publicId}/post-draft`, {});
      openId = check.post_id;
    }
    [meta, { people }] = await Promise.all([apiGet("/posts"), apiGet("/posts/people"), ensureMediaToken()]);
  } catch (e) {
    failed(e);
    return;
  }

  function failed(e) {
    sheet.classList.remove("cp-sheet", "ta-sheet", "cp-report");
    sheet.innerHTML = `<h2>Пост в канал</h2><div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", close);
  }

  let head = null;
  if (publicId) {
    const d = await apiGet(`/report/${publicId}`).catch(() => null);
    if (d) {
      const t = seriesParts(d);
      head = { name: t.name, ep: t.ep, poster: posterSrc(d.poster_url), banner: titleArt(d.title_id, "banner", 1080) };
    }
  }

  const data = () => post.data;

  function scheduleSave() {
    setSaveState("Сохраняю…");
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, SAVE_DELAY_MS);
  }
  function flush() {
    window.clearTimeout(saveTimer);
    if (!post) return saving;
    const id = post.id;
    const body = { data: data() };
    saving = saving.then(async () => {
      try {
        const r = await apiPost(`/posts/${id}`, body);
        if (post && post.id === id) {
          post = { ...r, data: mergeClean(post.data, r.data) };
          await recheck();
          renderPreview();
        }
        setSaveState("Сохранено");
      } catch (e) {
        setSaveState("Не сохранено");
        toast(`Черновик не сохранился: ${e.message}`, "error");
      }
    });
    return saving;
  }
  const ofReport = () => !!check && !!post && post.id === check.post_id;
  async function recheck() {
    if (!ofReport()) return;
    try { check = await apiGet(`/report/${publicId}/post-draft`); } catch (_) { }
  }
  function mergeClean(local, server) {
    local.media = server.media;
    return local;
  }
  function setSaveState(t) {
    const el = sheet.querySelector("#cp-save");
    if (el) el.textContent = t;
  }

  function draftOptions() {
    return meta.posts.map(p => `<option value="${p.id}"${post && post.id === p.id ? " selected" : ""}>${esc((p.preview || "без заголовка").split("\n")[0].slice(0, 48))}${p.published_at ? " · опубликован" : ""}</option>`).join("");
  }

  function shell() {
    sheet.innerHTML = `
      ${head ? `<div class="rd-hero cp-hero${head.banner ? "" : " no-ban"}">
        <div class="rd-hero-bg"${head.poster ? ` style="background-image:url('${esc(head.poster)}')"` : ""}></div>
        ${head.banner ? `<img class="rd-ban" src="${esc(head.banner)}" alt="">` : ""}
        <div class="rd-hero-in">
          <span class="rd-poster"${head.poster ? ` style="background-image:url('${esc(head.poster)}')"` : ""}></span>
          <div class="rd-titles">
            <h2><span class="rd-tn" title="${esc(head.name)}">${esc(head.name)}</span></h2>
            <div class="cp-hero-sub"><b>Пост в канал</b>${head.ep ? `<span>${esc(head.ep)}</span>` : ""}<span class="cp-channel" id="cp-channel"></span><span class="cp-save" id="cp-save"></span></div>
          </div>
          <div class="detail-head-actions"><button type="button" class="icon-btn" data-close title="Закрыть" aria-label="Закрыть">${I.x}</button></div>
        </div>
      </div>` : `<div class="ta-head cp-head">
        <span class="ta-head-ic cp-head-ic">${I.send}</span>
        <h2>Пост в канал</h2>
        <select id="cp-drafts" class="field-input" aria-label="Черновик"${meta.posts.length ? "" : " disabled"}>${meta.posts.length ? draftOptions() : `<option>черновиков нет</option>`}</select>
        <button type="button" class="btn sm" id="cp-new">${I.plus}<span>Новый</span></button>
        <span class="cp-channel" id="cp-channel"></span>
        <span class="cp-save" id="cp-save"></span>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${I.x}</button>
      </div>`}
      <div class="cp-layout">
        <div class="cp-editor" id="cp-editor"></div>
        <div class="cp-side">
          <div class="cp-checks" id="cp-checks"></div>
          <div class="cp-side-title">Так увидят в канале</div>
          <div class="cp-views" role="tablist" aria-label="Устройство"><button type="button" data-cp-view="pc">Компьютер</button><button type="button" data-cp-view="phone">Телефон</button></div>
          <div class="cp-preview" id="cp-preview"></div>
          <div class="cp-pv-note" id="cp-pv-note"></div>
          <div class="cp-stats" id="cp-stats"></div>
          <div class="cp-publish" id="cp-publish"></div>
        </div>
      </div>`;
    sheet.querySelector(".rd-ban")?.addEventListener("error", e => e.currentTarget.closest(".rd-hero").classList.add("no-ban"));
    if (publicId) sheet.querySelectorAll("#cp-drafts, #cp-new").forEach(el => el.remove());
    else enhanceSelects(sheet, "#cp-drafts");
    sheet.querySelector("[data-close]").addEventListener("click", async () => { await flush(); close(); });
    sheet.querySelector("#cp-new")?.addEventListener("click", async () => {
      await flush();
      try {
        const made = await apiPost("/posts", {});
        post = await apiPost(`/posts/${made.id}`, { data: { ...made.data, title: BLANK_POST, title_style: "plain", bold: false } });
        moreOpen = null;
        meta = await apiGet("/posts");
        shell();
        renderAll();
      } catch (e) { toast(`Не удалось создать: ${e.message}`, "error"); }
    });
    sheet.querySelector("#cp-drafts")?.addEventListener("change", async e => {
      await flush();
      await openPost(Number(e.target.value));
    });
    sheet.querySelectorAll("[data-cp-view]").forEach(b => b.addEventListener("click", () => {
      view = b.dataset.cpView;
      try { localStorage.setItem("cp-view", view); } catch (_) { }
      renderPreview();
    }));
    renderChannel();
  }

  function renderChannel() {
    const el = sheet.querySelector("#cp-channel");
    el.innerHTML = `Канал: <b>${meta.channel ? esc(meta.channel) : "не задан"}</b>${meta.is_owner ? ` <button type="button" class="cp-link" id="cp-chan-edit">изменить</button>` : ""}`;
    const btn = el.querySelector("#cp-chan-edit");
    if (btn) btn.addEventListener("click", () => {
      el.innerHTML = `<input id="cp-chan-in" value="${esc(meta.channel || "")}" placeholder="@канал или -100…" aria-label="Канал"><button type="button" class="btn" id="cp-chan-ok">OK</button>${meta.channel ? `<button type="button" class="btn" id="cp-chan-clear" title="Убрать канал из настроек">Убрать</button>` : ""}`;
      const inp = el.querySelector("#cp-chan-in");
      inp.focus();
      const ok = async () => {
        try {
          const r = await apiPost("/posts/channel", { channel: inp.value.trim() });
          meta.channel = r.channel;
          toast(r.channel ? `Канал: ${r.channel}` : "Канал отвязан.");
          renderChannel();
          renderPublish();
        } catch (e) { toast(e.message, "error"); }
      };
      el.querySelector("#cp-chan-ok").addEventListener("click", ok);
      el.querySelector("#cp-chan-clear")?.addEventListener("click", () => { inp.value = ""; ok(); });
      inp.addEventListener("keydown", e => { if (e.key === "Enter") ok(); if (e.key === "Escape") renderChannel(); });
    });
  }

  function peopleSelectHtml(bi) {
    const groups = {};
    people.forEach((p, i) => { (groups[p.role] = groups[p.role] || []).push([p, i]); });
    return `<select class="cp-person-pick" data-cp-pick="${bi}" aria-label="Добавить человека">
      <option value="">+ человек из базы…</option>
      ${Object.entries(groups).map(([role, list]) => `<optgroup label="${esc(role)}">${list.map(([p, i]) => `<option value="${i}">${esc(p.name)}</option>`).join("")}</optgroup>`).join("")}
    </select>`;
  }

  const styleSelect = (key, label, options, value) => `<label class="cp-style"><span>${label}</span><select data-cp-style="${key}">${options.map(([v, t]) => `<option value="${v}"${String(value) === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;

  function editorHtml() {
    const d = data();
    const report = ofReport();
    const tagHint = `<div class="cp-hint">В тексте поста можно &lt;i&gt;, &lt;u&gt;, &lt;tg-spoiler&gt;, &lt;a href="…"&gt;.</div>`;
    const presetsLeft = meta.presets.blocks.filter(h => !d.blocks.some(b => b.head === h));
    const linkPresets = meta.presets.links.filter(t => !d.links.some(l => l.text === t));
    const mediaSec = `<section class="cp-sec">
        <div class="cp-label">Фото и видео <span>${d.media.length} / ${meta.limits.media}</span></div>
        <div class="cp-media">
          ${d.media.map((m, i) => {
            const src = mediaUrl(`/posts/${post.id}/media/${i}`, { v: m.cover_n ?? "" });
            const video = m.kind === "video";
            return `<div class="cp-thumb">${src ? `<img src="${src}" alt="" ${video ? `data-cp-poster="1"` : ""}>` : ""}${video ? `<span class="cp-thumb-video${src ? " over" : ""}">${I.play}<span>${esc(m.name || "видео")}</span></span>` : ""}
              ${video && !(report && i === check.video) ? `<button type="button" class="cp-thumb-cover" data-cp-cover="${i}" title="Выбрать обложку из кадров видео">🖼 Обложка${m.cover ? " ✓" : ""}</button>` : ""}
              <button type="button" class="cp-thumb-del" data-cp-mdel="${i}" aria-label="Убрать">${I.x}</button></div>`;
          }).join("")}
          ${d.media.length < meta.limits.media ? `<label class="cp-thumb cp-thumb-add">${I.plus}<span>Добавить</span><input type="file" id="cp-file" accept="image/*,video/*" multiple hidden></label>` : ""}
        </div>
      </section>`;
    return `
      <section class="cp-sec">
        <div class="cp-label"><label for="cp-title">Текст поста</label>${report && !post.published_at ? `<button type="button" class="cp-link" id="cp-fresh">Собрать заново</button>` : ""}</div>
        <textarea id="cp-title" rows="2" placeholder="📌 Название / Romaji — Серия 1.">${esc(d.title)}</textarea>
      </section>

      ${report ? (check.video == null || post.published_at ? "" : `<section class="cp-sec">
        <div class="cp-label">Превью видео <button type="button" class="cp-link" id="cp-cover-off" hidden>Пусть выберет Telegram</button></div>
        <div id="cp-strip"></div>
      </section>`) : mediaSec}
      <details class="cp-more"${moreOpen ?? (d.blocks.length || d.links.length || (report && d.media.length > 1)) ? " open" : ""}>
        <summary>Дополнительно <span>${report ? "фото, " : ""}блоки, кнопки, оформление, тихая публикация</span></summary>
      ${report ? mediaSec : ""}
      <section class="cp-sec">
        <div class="cp-label">Блоки</div>
        ${d.blocks.map((b, bi) => `
          <div class="cp-block">
            <div class="cp-block-head">
              <input class="cp-in" data-cp-head="${bi}" value="${esc(b.head)}" placeholder="Заголовок блока" list="cp-block-presets" aria-label="Заголовок блока">
              <button type="button" class="icon-btn" data-cp-bmove="${bi}:-1" title="Выше"${bi === 0 ? " disabled" : ""}>${I.up}</button>
              <button type="button" class="icon-btn" data-cp-bmove="${bi}:1" title="Ниже"${bi === d.blocks.length - 1 ? " disabled" : ""}>${I.down}</button>
              <button type="button" class="icon-btn cp-danger" data-cp-bdel="${bi}" title="Удалить блок">${I.x}</button>
            </div>
            ${b.lines.map((ln, li) => `
              <div class="cp-line">
                <input class="cp-in" data-cp-line="${bi}:${li}:name" value="${esc(ln.name)}" placeholder="Имя" aria-label="Имя">
                <input class="cp-in" data-cp-line="${bi}:${li}:note" value="${esc(ln.note)}" placeholder="Персонаж / роль" aria-label="Персонаж">
                <input class="cp-in cp-in-link" data-cp-line="${bi}:${li}:link" value="${esc(ln.link)}" placeholder="Ссылка (t.me/…)" aria-label="Ссылка">
                <button type="button" class="icon-btn cp-danger" data-cp-ldel="${bi}:${li}" title="Убрать">${I.x}</button>
              </div>`).join("")}
            <div class="cp-block-add">
              ${peopleSelectHtml(bi)}
              <button type="button" class="qchip" data-cp-manual="${bi}">+ вручную</button>
            </div>
          </div>`).join("")}
        <datalist id="cp-block-presets">${meta.presets.blocks.map(h => `<option value="${esc(h)}">`).join("")}</datalist>
        <div class="chip-row cp-presets">
          ${presetsLeft.map(h => `<button type="button" class="qchip" data-cp-addblock="${esc(h)}">+ ${esc(h)}</button>`).join("")}
          <button type="button" class="qchip" data-cp-addblock="">+ свой блок</button>
        </div>
      </section>

      <section class="cp-sec">
        <div class="cp-label">Вид и подпись</div>
        <label class="cp-check"><input type="checkbox" id="cp-inline"${d.inline ? " checked" : ""}><span>Люди в строку, как в постах канала: «🎙 Роли озвучивали: Имя, Имя»</span></label>
        <label class="cp-label cp-sub" for="cp-footer">Подпись под блоками</label>
        <textarea id="cp-footer" rows="2" placeholder="Например: Всем приятного просмотра!">${esc(d.footer || "")}</textarea>
        <label class="cp-label cp-sub" for="cp-tags">Хештеги</label>
        <input class="cp-in" id="cp-tags" value="${esc(d.tags || "")}" placeholder="#Название_тайтла #DreamyVoice">
      </section>

      <section class="cp-sec">
        <div class="cp-label">Оформление текста</div>
        ${tagHint}
        <div class="cp-style-grid">
          ${styleSelect("title_style", "Текст поста", [["plain", "Обычный"], ["bold", "Жирный"], ["italic", "Курсив"], ["underline", "Подчёркнутый"], ["quote", "Цитата"], ["equote", "Цитата, сворачиваемая"]], d.title_style || (d.bold ? "bold" : "plain"))}
          ${styleSelect("head_style", "Названия блоков (🎙 Роли озвучивали:)", [["plain", "Обычные"], ["bold", "Жирные"], ["italic", "Курсив"], ["underline", "Подчёркнутые"]], d.head_style || "plain")}
          ${styleSelect("block_style", "Каждый блок", [["plain", "Без оформления"], ["quote", "В цитате"], ["equote", "В сворачиваемой цитате"]], d.block_style || "plain")}
          ${styleSelect("footer_style", "Подпись под блоками", [["plain", "Обычная"], ["italic", "Курсив"], ["quote", "Цитата"], ["equote", "Цитата, сворачиваемая"]], d.footer_style || "plain")}
          ${styleSelect("gap", "Расстояние между частями", [["2", "Пустая строка"], ["1", "Плотно"]], String(d.gap || 2))}
        </div>
      </section>

      <section class="cp-sec">
        <div class="cp-label">Публикация</div>
        ${[["silent", "Без звука (подписчики не получат уведомление)"], ["protect", "Запретить пересылку и сохранение"], ["spoiler", "Скрыть фото и видео спойлером"], ["caption_above", "Текст над фото и видео"], ["pin", "Закрепить пост после публикации"]]
          .map(([k, t]) => `<label class="cp-check"><input type="checkbox" data-cp-flag="${k}"${d[k] ? " checked" : ""}> ${t}</label>`).join("")}
      </section>

      <section class="cp-sec">
        <div class="cp-label">Кнопки под постом <span>${d.links.length} / ${meta.limits.links}</span></div>
        <label class="cp-check cp-perrow">Кнопок в ряд: <select id="cp-perrow" aria-label="Кнопок в ряд">${[1, 2, 3, 4].map(n => `<option value="${n}"${(d.per_row || 2) === n ? " selected" : ""}>${n}</option>`).join("")}</select><span class="cp-hint">меньше места на кнопку, но больше кнопок на экране; высоту Telegram не меняет</span></label>
        <div class="cp-cutwarn" id="cp-cutwarn"></div>
        ${d.links.map((l, i) => `
          <div class="cp-line cp-line-link">
            <input class="cp-in" data-cp-link="${i}:text" value="${esc(l.text)}" placeholder="Текст кнопки" aria-label="Текст кнопки">
            <input class="cp-in cp-in-link" data-cp-link="${i}:url" value="${esc(l.url)}" placeholder="Ссылка" aria-label="Ссылка кнопки">
            <button type="button" class="icon-btn${l.newrow ? " cp-on" : ""}" data-cp-knr="${i}" title="Начать с новой строки (свои ряды вместо «кнопок в ряд»)"${i === 0 ? " disabled" : ""}>↵</button>
            <button type="button" class="icon-btn" data-cp-kmove="${i}:-1" title="Левее / выше"${i === 0 ? " disabled" : ""}>${I.up}</button>
            <button type="button" class="icon-btn" data-cp-kmove="${i}:1" title="Правее / ниже"${i === d.links.length - 1 ? " disabled" : ""}>${I.down}</button>
            <button type="button" class="icon-btn cp-danger" data-cp-kdel="${i}" title="Убрать">${I.x}</button>
          </div>`).join("")}
        ${d.links.length < meta.limits.links ? `<div class="chip-row cp-presets">
          ${linkPresets.map(t => `<button type="button" class="qchip" data-cp-addlink="${esc(t)}">+ ${esc(t)}</button>`).join("")}
          <button type="button" class="qchip" data-cp-addlink="">+ своя кнопка</button>
        </div>` : ""}
      </section></details>`;
  }

  function renderEditor() {
    const ed = sheet.querySelector("#cp-editor");
    const scroll = ed.scrollTop;
    ed.innerHTML = editorHtml();
    enhanceSelects(ed, "[data-cp-style], #cp-perrow");
    ed.scrollTop = scroll;
    wireEditor(ed);
    renderStrip();
  }

  function structural(fn) {
    fn(data());
    renderEditor();
    renderPreview();
    scheduleSave();
  }

  function wireEditor(ed) {
    const d = data();
    ed.querySelector("#cp-fresh")?.addEventListener("click", async () => {
      if (!await askConfirm("Собрать текст заново? Ваши правки в тексте пропадут, видео и превью останутся.")) return;
      await flush();
      try {
        check = await apiPost(`/report/${publicId}/post-draft`, { fresh: true });
        await openPost(check.post_id);
      } catch (e) { toast(e.message, "error"); }
    });
    ed.querySelector(".cp-more")?.addEventListener("toggle", e => { moreOpen = e.target.open; });
    ed.querySelector("#cp-cover-off")?.addEventListener("click", () => setCover(-1));
    ed.querySelector("#cp-title").addEventListener("input", e => { d.title = e.target.value; scheduleSave(); });
    ed.querySelectorAll("[data-cp-head]").forEach(inp => inp.addEventListener("input", () => { d.blocks[+inp.dataset.cpHead].head = inp.value; scheduleSave(); }));
    ed.querySelectorAll("[data-cp-line]").forEach(inp => inp.addEventListener("input", () => {
      const [bi, li, field] = inp.dataset.cpLine.split(":");
      d.blocks[+bi].lines[+li][field] = inp.value;
      scheduleSave();
    }));
    ed.querySelectorAll("[data-cp-link]").forEach(inp => inp.addEventListener("input", () => {
      const [i, field] = inp.dataset.cpLink.split(":");
      d.links[+i][field] = inp.value;
      scheduleSave();
    }));
    ed.querySelectorAll("[data-cp-bdel]").forEach(b => b.addEventListener("click", async () => {
      const blk = d.blocks[+b.dataset.cpBdel];
      if (blk.lines.length && !await askConfirm(`Удалить блок «${blk.head || "без заголовка"}» вместе с людьми?`)) return;
      structural(x => x.blocks.splice(+b.dataset.cpBdel, 1));
    }));
    ed.querySelectorAll("[data-cp-bmove]").forEach(b => b.addEventListener("click", () => {
      const [i, dir] = b.dataset.cpBmove.split(":").map(Number);
      structural(x => { const [blk] = x.blocks.splice(i, 1); x.blocks.splice(i + dir, 0, blk); });
    }));
    ed.querySelectorAll("[data-cp-ldel]").forEach(b => b.addEventListener("click", () => {
      const [bi, li] = b.dataset.cpLdel.split(":").map(Number);
      structural(x => x.blocks[bi].lines.splice(li, 1));
    }));
    ed.querySelectorAll("[data-cp-pick]").forEach(sel => sel.addEventListener("change", () => {
      if (sel.value === "") return;
      const p = people[+sel.value];
      structural(x => x.blocks[+sel.dataset.cpPick].lines.push({ name: p.name, link: p.link || "", note: "" }));
    }));
    ed.querySelectorAll("[data-cp-manual]").forEach(b => b.addEventListener("click", () => {
      structural(x => x.blocks[+b.dataset.cpManual].lines.push({ name: "", link: "", note: "" }));
      const inputs = sheet.querySelectorAll(`[data-cp-line^="${b.dataset.cpManual}:"][data-cp-line$=":name"]`);
      inputs[inputs.length - 1]?.focus();
    }));
    ed.querySelectorAll("[data-cp-addblock]").forEach(b => b.addEventListener("click", () => {
      structural(x => x.blocks.push({ head: b.dataset.cpAddblock, lines: [] }));
      if (!b.dataset.cpAddblock) { const heads = sheet.querySelectorAll("[data-cp-head]"); heads[heads.length - 1]?.focus(); }
    }));
    ed.querySelectorAll("[data-cp-addlink]").forEach(b => b.addEventListener("click", () => {
      structural(x => x.links.push({ text: b.dataset.cpAddlink, url: "" }));
      const urls = sheet.querySelectorAll('[data-cp-link$=":url"]');
      const texts = sheet.querySelectorAll('[data-cp-link$=":text"]');
      (b.dataset.cpAddlink ? urls[urls.length - 1] : texts[texts.length - 1])?.focus();
    }));
    ed.querySelectorAll("[data-cp-kdel]").forEach(b => b.addEventListener("click", () => structural(x => x.links.splice(+b.dataset.cpKdel, 1))));
    ed.querySelector("#cp-inline")?.addEventListener("change", e => { d.inline = e.target.checked; scheduleSave(); });
    ed.querySelectorAll("[data-cp-style]").forEach(sel => sel.addEventListener("change", () => { const k = sel.dataset.cpStyle; d[k] = k === "gap" ? Number(sel.value) : sel.value; if (k === "title_style") d.bold = sel.value === "bold"; scheduleSave(); }));
    ed.querySelectorAll("[data-cp-flag]").forEach(cb => cb.addEventListener("change", () => { d[cb.dataset.cpFlag] = cb.checked; scheduleSave(); }));
    ed.querySelectorAll("[data-cp-knr]").forEach(b => b.addEventListener("click", () => structural(x => { const l = x.links[+b.dataset.cpKnr]; l.newrow = !l.newrow; })));
    ed.querySelectorAll("[data-cp-kmove]").forEach(b => b.addEventListener("click", () => {
      const [i, dir] = b.dataset.cpKmove.split(":").map(Number);
      structural(x => { const [l] = x.links.splice(i, 1); x.links.splice(i + dir, 0, l); });
    }));
    ed.querySelector("#cp-perrow")?.addEventListener("change", e => { d.per_row = Number(e.target.value) || 2; scheduleSave(); renderPreview(); });
    ed.querySelector("#cp-footer")?.addEventListener("input", e => { d.footer = e.target.value; scheduleSave(); });
    ed.querySelector("#cp-tags")?.addEventListener("input", e => { d.tags = e.target.value; scheduleSave(); });
    ed.querySelectorAll("[data-cp-cover]").forEach(b => b.addEventListener("click", () => openCoverPicker(+b.dataset.cpCover)));
    ed.querySelectorAll("[data-cp-mdel]").forEach(b => b.addEventListener("click", () => structural(x => x.media.splice(+b.dataset.cpMdel, 1))));
    const file = ed.querySelector("#cp-file");
    if (file) file.addEventListener("change", () => uploadFiles([...file.files]));
  }

  async function uploadFiles(files) {
    await flush();
    for (const f of files) {
      if (data().media.length >= meta.limits.media) { toast(`Больше ${meta.limits.media} файлов Telegram в альбом не возьмёт.`, "error"); break; }
      setSaveState(`Загружаю ${f.name}…`);
      const fd = new window.FormData();
      fd.append("file", f, f.name);
      try {
        const r = await fetch(`${API_BASE}/posts/${post.id}/media`, { method: "POST", headers: clientHeaders(), body: fd });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.detail || `HTTP ${r.status}`);
        post = { ...body, data: { ...data(), media: body.data.media } };
      } catch (e) {
        toast(`${f.name}: ${e.message}`, "error");
      }
    }
    setSaveState("Сохранено");
    renderEditor();
    renderPreview();
  }

  const stripOf = () => ofReport() && !post.published_at && check.video != null ? data().media[check.video] : null;

  function renderStrip() {
    const box = sheet.querySelector("#cp-strip"), item = stripOf();
    if (!box || !item) return;
    const off = sheet.querySelector("#cp-cover-off");
    if (off) off.hidden = !item.cover || strip.file !== item.file_id || !strip.frames;
    if (strip.file !== item.file_id || !strip.frames) {
      box.innerHTML = strip.error && strip.file === item.file_id
        ? `<div class="cp-hint">Кадры не получены: ${esc(strip.error)}. <button type="button" class="cp-link" id="cp-strip-retry">Повторить</button></div>`
        : `<div class="cp-strip is-wait">${"<i></i>".repeat(12)}</div><div class="cp-hint">Сервер достаёт кадры из серии, это может занять полминуты. Текст уже можно править.</div>`;
      box.querySelector("#cp-strip-retry")?.addEventListener("click", loadStrip);
      return;
    }
    box.innerHTML = `<div class="cp-strip${strip.busy ? " is-busy" : ""}">${strip.frames.map(f => `
      <button type="button" class="cp-frame${item.cover && f.n === strip.chosen ? " on" : ""}" data-cp-strip="${f.n}" aria-label="Кадр ${clock(f.t)}" aria-pressed="${!!item.cover && f.n === strip.chosen}">
        <img src="${mediaUrl(`/posts/${post.id}/media/${check.video}/frame/${f.n}`)}" alt="">
        <span>${clock(f.t)}</span>
      </button>`).join("")}</div>`;
    box.querySelectorAll("[data-cp-strip]").forEach(b => b.addEventListener("click", () => setCover(Number(b.dataset.cpStrip))));
  }

  async function setCover(n) {
    const pid = post.id, item = stripOf();
    if (!item || strip.busy) return;
    const before = strip.chosen;
    Object.assign(strip, { chosen: n < 0 ? null : n, busy: true });
    try {
      const r = await apiPost(`/posts/${pid}/media/${check.video}/cover`, { n });
      if (post?.id === pid) {
        post = { ...r, data: mergeClean(post.data, r.data) };
        await recheck();
      }
    } catch (e) {
      strip.chosen = before;
      toast(`Не удалось сменить превью: ${e.message}`, "error");
    }
    strip.busy = false;
    if (overlay.isConnected && post?.id === pid) {
      renderStrip();
      renderPreview();
      const thumb = sheet.querySelectorAll(".cp-thumb img")[check.video];
      if (thumb) thumb.src = mediaUrl(`/posts/${pid}/media/${check.video}`, { v: stripOf()?.cover_n ?? "" });
    }
  }

  async function loadStrip() {
    const item = stripOf(), pid = post.id;
    if (!item) return;
    strip = { file: item.file_id };
    renderStrip();
    try {
      const info = await apiGet(`/posts/${pid}/media/${check.video}/frames`);
      if (strip.file !== item.file_id) return;
      Object.assign(strip, { frames: info.frames, chosen: info.chosen });
    } catch (e) {
      strip.error = e.message;
    }
    if (!overlay.isConnected || post?.id !== pid) return;
    renderStrip();
    const key = `cp-cover-auto:${item.file_id}`;
    if (!strip.frames || stripOf()?.cover) return;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch (_) { return; }
    const middle = strip.frames.filter(f => f.n >= 2 && f.n <= 9);
    const sizes = await Promise.all(middle.map(f => fetch(mediaUrl(`/posts/${pid}/media/${check.video}/frame/${f.n}`)).then(r => r.blob()).then(b => b.size, () => 0)));
    const best = middle[sizes.indexOf(Math.max(...sizes))];
    if (best && overlay.isConnected && post?.id === pid && !stripOf()?.cover) await setCover(best.n);
  }

  async function openCoverPicker(index) {
    await flush();
    const pid = post.id;
    const picker = openSheet(`<h2>Обложка видео</h2><p class="cp-hint">Сервер вырезает кадры из видео. Выберите, какой станет превью в канале.</p>${dialogSkeletonHtml(4)}`, "wide");
    let info;
    try {
      info = await apiGet(`/posts/${pid}/media/${index}/frames`);
    } catch (e) {
      picker.remove();
      toast(`Не удалось получить кадры: ${e.message}`, "error");
      return;
    }
    const box = picker.querySelector(".sheet");
    const paint = chosen => {
      box.innerHTML = `
        <h2>Обложка видео</h2>
        <p class="cp-hint">Кадры из видео (${clock(info.duration)}). Нажмите на нужный, и он станет превью в канале.${chosen == null ? " Сейчас обложка выбирается Telegram автоматически." : ""}</p>
        <div class="cp-frames">${info.frames.map(f => `
          <button type="button" class="cp-frame${f.n === chosen ? " on" : ""}" data-cp-frame="${f.n}">
            <img src="${mediaUrl(`/posts/${pid}/media/${index}/frame/${f.n}`)}" alt="">
            <span>${clock(f.t)}</span>
          </button>`).join("")}</div>
        <div class="sheet-actions">
          <button type="button" class="btn" data-cp-frame="-1">Сбросить (автоматически)</button>
          <button type="button" class="btn primary" data-close>Готово</button>
        </div>`;
      box.querySelector("[data-close]").addEventListener("click", () => picker.remove());
      box.querySelectorAll("[data-cp-frame]").forEach(b => b.addEventListener("click", async () => {
        box.querySelectorAll("button").forEach(x => { x.disabled = true; });
        try {
          const r = await apiPost(`/posts/${pid}/media/${index}/cover`, { n: Number(b.dataset.cpFrame) });
          if (post && post.id === pid) {
            post = { ...r, data: mergeClean(post.data, r.data) };
            await recheck();
            renderEditor();
            renderPreview();
          }
          info.chosen = Number(b.dataset.cpFrame) >= 0 ? Number(b.dataset.cpFrame) : null;
          paint(info.chosen);
        } catch (err) {
          toast(`Не удалось выбрать обложку: ${err.message}`, "error");
          paint(info.chosen);
        }
      }));
    };
    paint(info.chosen);
  }

  function renderPreview() {
    const d = data();
    const pv = sheet.querySelector("#cp-preview");
    const media = d.media.map((m, i) => m.kind === "photo"
      ? `<img src="${mediaUrl(`/posts/${post.id}/media/${i}`, { v: m.cover_n ?? "" })}" alt="">`
      : `<span class="cp-pv-video"><img src="${mediaUrl(`/posts/${post.id}/media/${i}`, { v: m.cover_n ?? "" })}" alt="">${I.play}</span>`).join("");
    const text = post.html ? sanitize(post.html) : `<span class="cp-pv-empty">Пустой пост. Напишите текст</span>`;
    const links = d.links.filter(l => l.text);
    pv.innerHTML = `
      <div class="cp-pv-post">
        ${d.media.length ? `<div class="cp-pv-media n${Math.min(d.media.length, 4)}">${media}</div>` : ""}
        <div class="cp-pv-text" data-keep-emoji>${text}</div>
        <div class="cp-pv-meta">${post.published_at ? "опубликовано" : "черновик"}</div>
      </div>
      ${links.length ? `<div class="cp-pv-buttons">${linkRows(d, links).map(r => `<div class="cp-pv-row">${r.map(l => { const cap = labelCap(view, r.length), cut = weigh(l.text) > cap; return `<span${cut ? ' class="cut"' : ""}>${esc(cut ? clipLabel(l.text, cap) : l.text)}</span>`; }).join("")}</div>`).join("")}</div>` : ""}`;
    pv.dataset.view = view;
    sheet.querySelectorAll("[data-cp-view]").forEach(b => b.classList.toggle("on", b.dataset.cpView === view));
    const warn = sheet.querySelector("#cp-cutwarn");
    if (warn) {
      const bad = [];
      linkRows(d, links).forEach(r => r.forEach(l => { const cap = labelCap("phone", r.length); if (weigh(l.text) > cap) bad.push(`«${l.text}» (в ряду ${r.length}: влезает ≈${cap} знаков)`); }));
      warn.innerHTML = bad.length ? `На телефоне обрежутся: ${bad.map(esc).join("; ")}. Сократите название или уменьшите «кнопок в ряд».` : "";
    }
    const note = sheet.querySelector("#cp-pv-note");
    if (note) note.textContent = view === "phone" ? "Как в Telegram на телефоне: текст переносится чаще, длинные названия кнопок обрезаются." : "Как в Telegram на компьютере: кнопки шире, читаются полностью.";
    const st = sheet.querySelector("#cp-stats");
    st.innerHTML = `
      <span>${post.plain_length} симв.</span>
      ${EMPTY_LINE.test(d.title) ? `<span class="warn">В шаблоне остались пустые места</span>` : ""}
      ${d.media.length && !post.caption_fits ? `<span class="warn">Длиннее ${meta.limits.caption}, текст уйдёт отдельным сообщением под медиа</span>` : ""}
      ${post.too_long ? `<span class="danger">Длиннее ${meta.limits.message}, Telegram не примет</span>` : ""}`;
    sheet.querySelector("#cp-checks").innerHTML = ofReport() ? postChecksHtml(check) : "";
    renderPublish();
  }

  function renderReportPublish(el) {
    const blocked = check.blocked.length > 0, direct = meta.is_owner && !reviewing;
    if (post.published_at) { el.innerHTML = `<div class="cp-hint">Пост уже вышел в канал.</div>`; return; }
    if (reviewing) {
      el.innerHTML = `<button type="button" class="btn primary cp-publish-btn" id="cp-done">Готово, вернуться к проверке</button>`;
      el.querySelector("#cp-done").addEventListener("click", async () => { await flush(); close(); });
      return;
    }
    el.innerHTML = `
      <button type="button" class="btn primary cp-publish-btn" id="cp-send"${blocked ? " disabled" : ""}>${I.send}Отправить на проверку</button>
      ${direct ? `<button type="button" class="btn" id="cp-go"${meta.channel && !blocked ? "" : " disabled"}>Опубликовать сразу${meta.channel ? ` в ${esc(meta.channel)}` : ""}</button>` : ""}
      <div class="cp-hint">${blocked ? "Сначала исправьте красные замечания." : "Пост выйдет в канал, когда его одобрят."}</div>`;
    el.querySelector("#cp-send").addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      await flush();
      try {
        await apiPost(`/report/${publicId}/publish-request`, { post: true });
        toast("Пост отправлен на проверку.", "success");
        document.dispatchEvent(new CustomEvent("publish-requests:changed"));
        close();
      } catch (err) {
        toast(err.message, "error");
        await recheck();
        renderPreview();
      }
    });
    el.querySelector("#cp-go")?.addEventListener("click", publishReport);
  }

  async function publishReport(e) {
    const btn = e.currentTarget, again = !!check.dup;
    if (!await askConfirm(`${again ? "Эта серия уже есть в канале, выйдет второй пост. " : ""}Опубликовать пост в ${meta.channel}? Его сразу увидят подписчики.`)) return;
    btn.disabled = true;
    await flush();
    try {
      await apiPost(`/report/${publicId}/post-publish`, { post_rev: check.rev, post_again: again });
      toast("Пост отправляется в канал, итог пришлёт бот.", "success");
      document.dispatchEvent(new CustomEvent("publish-requests:changed"));
      close();
    } catch (err) {
      toast(err.message, "error");
      await recheck();
      renderPreview();
    }
  }

  async function publishNow(e) {
    const btn = e.currentTarget;
    if (!await askConfirm(`Опубликовать пост в ${meta.channel}? Его сразу увидят подписчики.`)) return;
    btn.disabled = true;
    await flush();
    try {
      const r = await apiPost(`/posts/${post.id}/publish`, {});
      post = { ...r, data: mergeClean(post.data, r.data) };
      toast(`Опубликовано в ${meta.channel}${r.emoji_fallback ? " (premium-эмодзи заменены обычными)" : ""}.`);
      meta = await apiGet("/posts");
      const drafts = sheet.querySelector("#cp-drafts");
      if (drafts) drafts.innerHTML = draftOptions();
      renderPreview();
    } catch (err) {
      toast(err.message, "error");
      renderPublish();
    }
  }

  function renderPublish() {
    const el = sheet.querySelector("#cp-publish");
    if (!el || !post) return;
    if (ofReport()) { renderReportPublish(el); return; }
    if (!meta.is_owner) {
      el.innerHTML = `<div class="cp-hint">Публикует владелец. Черновик готов, позовите его. Черновик виден и в боте.</div>`;
      return;
    }
    el.innerHTML = `
      <button type="button" class="btn primary cp-publish-btn" id="cp-go"${meta.channel && post.html ? "" : " disabled"}>${I.send}${post.published_at ? "Опубликовать ещё раз" : "Опубликовать"}${meta.channel ? ` в ${esc(meta.channel)}` : ""}</button>
      <button type="button" class="btn ghost" id="cp-del">Удалить черновик</button>`;
    el.querySelector("#cp-go").addEventListener("click", publishNow);
    el.querySelector("#cp-del").addEventListener("click", async () => {
      if (!await askConfirm("Удалить черновик? В канале уже опубликованное не тронется.")) return;
      window.clearTimeout(saveTimer);
      try {
        await apiPost(`/posts/${post.id}/delete`, {});
        meta = await apiGet("/posts");
        post = null;
        if (meta.posts.length) await openPost(meta.posts[0].id);
        else { shell(); renderEmpty(); }
      } catch (err) { toast(err.message, "error"); }
    });
  }

  function renderEmpty() {
    sheet.querySelector("#cp-editor").innerHTML = `<div class="tk-empty">Черновиков нет. Нажмите «Новый».</div>`;
    sheet.querySelector("#cp-preview").innerHTML = "";
    sheet.querySelector("#cp-stats").innerHTML = "";
    sheet.querySelector("#cp-publish").innerHTML = "";
    sheet.querySelector("#cp-checks").innerHTML = "";
  }

  function renderAll() {
    renderEditor();
    renderPreview();
    setSaveState(post.published_at ? "опубликован" : "");
  }

  async function openPost(id) {
    try {
      post = await apiGet(`/posts/${id}`);
      moreOpen = null;
      shell();
      renderAll();
    } catch (e) {
      if (post) toast(`Не удалось открыть: ${e.message}`, "error");
      else failed(e);
    }
  }

  if (openId) {
    await openPost(openId);
    if (post) loadStrip();
  }
  else if (meta.posts.length) await openPost(meta.posts[0].id);
  else { shell(); renderEmpty(); }
}
