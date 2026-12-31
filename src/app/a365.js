
import { apiGet, apiPost, askConfirm, openSheet, dismissSheet, toast } from "./api.js";
import { $, esc, relTime } from "./utils.js";
import { can } from "./state.js";
import { openExternal } from "./tauri.js";
import { kindOf, isOn365, summarize, checkFacts, sameTitle, groupItems, guessByFile, rankSeries } from "./a365-core.js";
import { mountPublishBanner } from "./publish-requests.js";

let view = "finals";
let finalsFilter = "todo";
let archFilter = "missing";
let openEp = null;
let freshEp = null;
let startAt = 0;
let tickTimer = null;
let query = "";
let pollTimer = null;
let last = null;
const manual = { series: null, episodes: null, check: null, busy: false };
const canUpload = () => can("a365.upload");


const fmtSize = n => (n ? `${(n / 1048576).toFixed(0)} МБ` : "");
const normTitle = t => String(t || "").trim().toLowerCase().replace(/\s+/g, " ");
const normLoose = t => String(t || "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const epNum = v => { const n = Number(v); return Number.isFinite(n) ? String(n) : String(v ?? ""); };
let posterByTitle = new Map();
const posterOf = it => it.poster || posterByTitle.get(normTitle(it.title)) || posterByTitle.get(normLoose(it.title)) || posterByTitle.get(normTitle(it.series_title)) || posterByTitle.get(normLoose(it.series_title)) || "";
const stamp = v => (typeof v === "number" ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v) || 0);
const matches = (...texts) => !query || texts.some(t => String(t || "").toLowerCase().includes(query));
const A3_IC = {
  refresh: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  link: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
  film: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3V9Z"/></svg>`,
  sub: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 13h4m2 0h4M7 16h10"/></svg>`,
};

function pillHtml(it) {
  const k = kindOf(it);
  if (k === "newer") return `<span class="a3-pill warn">Есть новая версия</span>`;
  if (it.stage === "done") return `<span class="a3-pill ok">Залито${it.mbit ? ` · ${Math.round(it.mbit)} Мбит/с` : ""}</span>`;
  if (k === "elsewhere") return `<span class="a3-pill ok">Уже на 365</span>`;
  if (it.stage === "uploading") return `<span class="a3-pill run">${it.replaces ? "Перезаливается" : "Заливается"} ${Math.max(0, Math.min(100, it.progress || 0))}%</span>`;
  if (it.stage === "queued" && it.start_in && !it.attempt) return `<span class="a3-pill run">Старт через <b data-a3-left>${it.start_in}</b> с</span>`;
  if (it.stage === "queued" && it.attempt) return `<span class="a3-pill warn">Повтор ${it.attempt + 1}</span>`;
  if (it.stage === "queued") return `<span class="a3-pill run">${it.replaces ? "Перезаливка" : "В очереди"}${it.queue_pos ? ` №${it.queue_pos}` : ""}</span>`;
  if (k === "unbound") return `<span class="a3-pill">Не привязано</span>`;
  if (it.stage === "failed") return `<span class="a3-pill bad">Не залилось</span>`;
  if (k === "ready") return `<span class="a3-pill ready">Нет на 365 · готово</span>`;
  if (k === "bad") return `<span class="a3-pill bad">Проверка не пройдена</span>`;
  return `<span class="a3-pill">Не проверено</span>`;
}

function detailHtml(it) {
  const k = kindOf(it);
  const link = url => `<button type="button" class="a3-link" data-a3-open="${esc(url)}" title="${esc(url)}">Открыть на 365 ↗</button>`;
  if (it.stage === "done") {
    return `<div class="a3-doneline">${link(it.url)}${it.done_at ? `<span>залито ${esc(relTime(it.done_at))}</span>` : ""}</div>`
      + (it.newer ? `<div class="a3-note warn">На 365 лежит прежняя версия: видео изменилось (${esc(it.newer.file || "новый файл")}${it.newer.size ? ` · ${fmtSize(it.newer.size)}` : ""}). Перезалейте новую.</div>` : "")
      + (it.replaced_url ? `<div class="a3-note">Это перезаливка, прежнюю версию сайт заменил этой.</div>` : "")
      + (it.reupload_error ? `<div class="a3-note bad">Перезалить не вышло: ${esc(it.reupload_error)}</div>` : "");
  }
  const replacing = it.replaces ? `<div class="a3-note">Перезаливка, новая версия заменит прежнюю: ${link(it.replaces)}</div>` : "";
  if (it.stage === "uploading") {
    const pct = Math.max(0, Math.min(100, it.progress || 0));
    return `<div class="a3-bar"><i style="width:${pct}%"></i></div><div class="a3-note">${esc(it.text || "")}</div>${replacing}`;
  }
  if (it.stage === "queued") return `<div class="a3-note">${esc(it.text || "Ждёт своей очереди, перед заливкой проверки пройдут ещё раз")}</div>${replacing}`;
  const c = it.check;
  if (k === "elsewhere" && it.twin) return `<div class="a3-note">Эта серия уже залита из «Архива», второй раз не зальётся.</div>${it.twin.url ? link(it.twin.url) : ""}`;
  if (k === "elsewhere") return `<div class="a3-note">Наша озвучка этой серии уже есть на 365, второй раз не зальётся.</div>${c && c.dup ? link(c.dup) : ""}`;
  if (it.stage === "failed") return `<div class="a3-note bad">${esc(it.error || "")}</div>${it.hint ? `<div class="a3-note">${esc(it.hint)}</div>` : ""}`;
  if (!c) return `<div class="a3-note">${it.unbound ? "Привяжите тайтл к аниме на 365, тогда можно проверить." : "Сезон и дубли ещё не проверялись."}</div>`;
  if (!c.ok) return `<div class="a3-note bad">${esc(String(c.error || "").replace("выберите его в десктопе («Архив» → «Привязать»)", "нажмите «Привязать»"))}</div><div class="a3-note">проверено ${esc(relTime(c.at))}</div>`;
  const facts = checkFacts(c.lines).map(f => `<span class="a3-ck ${f.tone}">${esc(f.text)}</span>`).join("");
  return `<div class="a3-checks">${facts}</div>`;
}

function actionsHtml(it) {
  const key = esc(it.key);
  const label = esc(it.label || it.public_id || "");
  if (it.stage === "done") {
    if (!canUpload()) return "";
    return it.newer
      ? `<button type="button" class="btn primary sm" data-a3-reupload="${esc(it.newer.key)}" data-a3-replaces="${key}" data-a3-label="${label}">Перезалить новую версию</button>`
        + (it.newer.mark ? `<button type="button" class="btn ghost sm" data-a3-dismiss="${key}" data-a3-mark="${esc(it.newer.mark)}" title="Оставить на 365 залитое и убрать метку">Закрыть</button>` : "")
      : `<button type="button" class="btn ghost sm" data-a3-reupload="${key}" data-a3-replaces="${key}" data-a3-label="${label}" title="Залито не то видео или перевод удалили на 365">Перезалить</button>`;
  }
  if (it.stage === "uploading") return canUpload() ? `<button type="button" class="btn ghost sm danger" data-a3-cancel="${key}" data-a3-stop="1">Остановить</button>` : "";
  if (it.stage === "queued") return canUpload() ? `<button type="button" class="btn ghost sm" data-a3-cancel="${key}">Отменить</button>` : "";
  const k = kindOf(it);
  if (k === "unbound") return "";
  const check = `<button type="button" class="btn ${it.check || it.stage === "failed" ? "ghost" : "primary"} sm" data-a3-check="${key}">${it.check ? "Проверить снова" : "Проверить"}</button>`;
  if (it.stage === "failed" && canUpload() && !(it.check && it.check.dup)) {
    return `${check}<button type="button" class="btn primary sm" data-a3-upload="${key}" data-a3-label="${label}">Повторить</button>`;
  }
  return k === "ready" && canUpload() ? `${check}<button type="button" class="btn primary sm" data-a3-upload="${key}" data-a3-label="${label}">Залить</button>` : check;
}

function rowHtml(it, title, meta, poster) {
  const k = kindOf(it);
  const c = k === "ready" ? it.check : null;
  const line = [meta, c && c.series && !sameTitle(c.series, it.title) ? `на 365: ${esc(c.series)}` : "", c ? `проверено ${esc(relTime(c.at))}` : ""].filter(Boolean).join(" · ");
  return `
    <div class="a3-row is-${k}">
      ${poster === undefined ? "" : `<div class="a3-rposter">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy">` : `<span>${esc(String(it.title || "?").slice(0, 1).toUpperCase())}</span>`}</div>`}
      <div class="a3-main">
        <div class="a3-title">${title}</div>
        ${detailHtml(it)}
        ${line ? `<div class="a3-meta">${line}</div>` : ""}
      </div>
      <div class="a3-side">${pillHtml(it)}<div class="a3-actions">${actionsHtml(it)}</div></div>
    </div>`;
}

const filtersHtml = (list, current, attr) =>
  `<div class="a3-filters">${list.map(([k, label, n]) => `<button type="button" class="a3-filter${current === k ? " on" : ""}" data-${attr}="${k}">${label}${n != null ? ` <i>${n}</i>` : ""}</button>`).join("")}</div>`;


function searchHtml() {
  return `<label class="a3-search"><span aria-hidden="true">⌕</span><input type="search" id="a3-query" placeholder="Название или номер серии" value="${esc(query)}" autocomplete="off"></label>`;
}

function finalRowHtml(it) {
  const other = !it.check && it.series_title && !sameTitle(it.series_title, it.title) ? ` · на 365: ${esc(it.series_title)}` : "";
  return rowHtml({ ...it, label: it.public_id },
    `<span class="a3-name">${esc(it.title)}</span><span class="a3-epn">серия ${esc(String(it.episode ?? "?"))}</span>`,
    `${esc(it.public_id)} · ${esc(it.file || "")}${it.size ? ` · ${fmtSize(it.size)}` : ""}${other}`,
    posterOf(it));
}

function finalsHtml(d) {
  const all = d.items || [];
  if (finalsFilter === "newer" && !all.some(it => kindOf(it) === "newer")) finalsFilter = "todo";
  const items = all.filter(it => matches(it.title, it.public_id, it.series_title, it.file));
  const count = k => items.filter(it => kindOf(it) === k).length;
  const todo = it => !isOn365(it) && kindOf(it) !== "queue";
  const shown = items.filter(it => finalsFilter === "all" ? true
    : finalsFilter === "done" ? isOn365(it)
      : finalsFilter === "queue" ? kindOf(it) === "queue"
        : finalsFilter === "newer" ? kindOf(it) === "newer"
          : todo(it));
  const asCards = finalsFilter === "done" || finalsFilter === "all";
  const groups = asCards ? [] : groupItems(shown);
  const empty = query ? "Ничего не нашлось" : { todo: "Всё собранное уже на 365 🎉", queue: "Очередь пуста", done: "На 365 пока ничего нет",
    newer: "Все залитые серии в последней версии", all: "Собранных финалов пока нет" }[finalsFilter];
  return `
    <div class="a3-tools">
      <span class="a3-scope" title="Вкладки считают только финалы из программы; общий счётчик сверху учитывает ещё и архив">Финалы</span>${filtersHtml([["todo", "Не залито", items.filter(todo).length], ["queue", "Очередь", count("queue")],
        ...(count("newer") || finalsFilter === "newer" ? [["newer", "Новая версия", count("newer")]] : []),
        ["done", "На 365", items.filter(isOn365).length], ["all", "Все", items.length]], finalsFilter, "a3-ff")}
      <span class="u-flex1"></span>
      <button type="button" class="btn ghost sm" data-a3-checkall>Проверить всё</button>
    </div>
    ${asCards && shown.length ? `<div class="a3-cards">${byTitle(shown).map(cardHtml).join("")}</div>` : ""}
    <div class="a3-list">${asCards && shown.length ? "" : groups.map(g => `
      <section class="a3-group">
        ${groups.length > 1 ? `<div class="a3-ghead"><b>${esc(g.title)}</b><span>${g.items.length}</span></div>` : ""}
        ${g.items.map(finalRowHtml).join("")}
      </section>`).join("") || `<div class="a3-empty">${empty}</div>`}</div>`;
}


function byTitle(items) {
  const map = new Map();
  for (const it of items) {
    const k = normLoose(it.title);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  }
  return [...map.values()];
}

function archiveHtml(d) {
  const a = d.archive || { items: [] };
  const items = a.items || [];
  if (archFilter === "newer" && !items.some(it => kindOf(it) === "newer")) archFilter = "missing";
  const missing = it => !isOn365(it) && kindOf(it) !== "queue" && kindOf(it) !== "unbound";
  const pick = { missing, on: isOn365, queue: it => kindOf(it) === "queue", newer: it => kindOf(it) === "newer",
    unbound: it => kindOf(it) === "unbound", all: () => true }[archFilter] || missing;
  const groups = new Map();
  for (const it of items) {
    const g = `${(it.tag || "").toLowerCase()}|${it.season}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(it);
  }
  const weight = list => (list.some(it => kindOf(it) === "queue") ? 0 : list.some(it => kindOf(it) === "newer") ? 1
    : list.some(it => kindOf(it) === "bad") ? 2 : list.some(it => kindOf(it) === "ready") ? 3 : 4);
  const shown = [...groups.values()]
    .filter(list => list.some(pick) && matches(list[0].title, list[0].tag, list[0].series_title))
    .sort((x, y) => weight(x) - weight(y));
  return toolsHtml(a, items, missing) + legendHtml()
    + `<div class="a3-cards">${shown.map(cardHtml).join("") || `<div class="a3-empty">${query ? "Ничего не нашлось" : emptyText(items)}</div>`}</div>`;
}

const CHIP = { done: ["ok", "✓"], newer: ["warn", "↻"], elsewhere: ["ok", "✓"], ready: ["ready", "↑"], queue: ["run", "…"], bad: ["bad", "!"], unchecked: ["", ""], unbound: ["", ""] };

function legendHtml() {
  return `<div class="a3-legend">${[["ok", "✓", "на 365"], ["warn", "↻", "новая версия"], ["ready", "↑", "можно залить"],
    ["run", "…", "в очереди"], ["bad", "!", "проблема"], ["", "", "не проверено"]]
    .map(([tone, mark, text]) => `<span><i class="a3-chip ${tone}">${mark || "1"}</i>${text}</span>`).join("")}</div>`;
}

function chipTitle(it) {
  const k = kindOf(it);
  const c = it.check || {};
  if (k === "done") return "Залито отсюда";
  if (k === "newer") return "На 365 прежняя версия, есть новое видео";
  if (k === "elsewhere") return "Наша озвучка уже на 365";
  if (k === "ready") return "Нет на 365, можно залить";
  if (it.stage === "uploading") return `Заливается ${it.progress || 0}%`;
  if (it.stage === "queued") return `В очереди${it.queue_pos ? ` №${it.queue_pos}` : ""}`;
  if (k === "bad") return it.error || c.error || "Проверка не пройдена";
  if (k === "unbound") return "Тайтл не привязан к аниме на 365";
  return "Ещё не проверялось";
}

function cardHtml(list) {
  const first = list[0];
  const fromFinals = first.season == null;
  const poster = (list.find(it => it.poster) || {}).poster || posterOf(first);
  const seasonOn = (list.find(it => it.series_season) || {}).series_season;
  const name = first.title || first.tag || "?";
  const count = k => list.filter(it => kindOf(it) === k).length;
  const on = list.filter(isOn365).length;
  const ready = list.filter(it => kindOf(it) === "ready");
  const bad = count("bad");
  const newer = count("newer");
  const unbound = !fromFinals && !first.studio && !first.bound;
  const where = first.studio ? "тайтл студии"
    : first.bound ? (first.auto ? "подобрано авто" : "привязан вручную")
      : "не привязан к 365";
  const bindAttrs = `data-a3-bind="${esc(first.tag || "")}" data-a3-season="${esc(String(first.season))}" data-a3-name="${esc(name)}"`;
  const bindBtn = first.studio || !canUpload() ? ""
    : first.bound ? `<button type="button" class="a3-tlink" ${bindAttrs}>сменить</button>`
      : `<button type="button" class="btn primary sm" ${bindAttrs}>Привязать</button>`;
  const upAll = !ready.length ? ""
    : canUpload() ? `<button type="button" class="a3-tag ready a3-upall" data-a3-upall="${esc(ready.map(it => it.key).join(","))}" data-a3-name="${esc(name)}" title="Залить все серии, которых нет на 365">↑ Залить ${ready.length}</button>`
      : `<span class="a3-tag ready">${ready.length} можно залить</span>`;
  const meta = fromFinals ? [seasonOn ? `на 365: ${esc(seasonOn)}` : ""].filter(Boolean) : [`${esc(String(first.season))}-й сезон`,
    `<span class="${unbound ? "a3-warn" : first.auto ? "a3-auto" : ""}"${first.auto ? ` title="Аниме на 365 подобрано автоматически, проверьте, что это нужное"` : ""}>${esc(where)}</span>${first.bound ? bindBtn : ""}`,
    seasonOn ? `на 365: ${esc(seasonOn)}` : ""].filter(Boolean);
  const progress = list.length ? Math.round(on * 100 / list.length) : 0;
  const open = list.find(it => it.key === openEp);
  const sorted = list.slice().sort((x, y) => Number(x.episode) - Number(y.episode));
  const cardCls = `a3-tcard${unbound ? " unbound" : ""}${ready.length ? " has-ready" : ""}${progress === 100 && !newer && !bad ? " complete" : ""}${newer ? " has-newer" : ""}${bad ? " has-bad" : ""}`;
  return `
    <div class="${cardCls}">
      <div class="a3-tcard-top">
        <div class="a3-tposter">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy">` : `<span>${esc(name.slice(0, 1).toUpperCase())}</span>`}</div>
        <div class="a3-tbody">
          <div class="a3-thead">
            <div class="a3-tname" title="${esc(name)}">${esc(name)}</div>
            ${fromFinals || first.bound ? "" : bindBtn}
          </div>
          ${meta.length ? `<div class="a3-tmeta">${meta.map(m => `<span class="a3-mi">${m}</span>`).join("")}</div>` : ""}
          <div class="a3-tstat">
            <div class="a3-tprog" title="${progress}% на 365"><i style="width:${progress}%"></i></div>
            <b>${on}</b><span>из ${list.length} на 365</span>
            ${upAll}
            ${count("queue") ? `<span class="a3-tag run">${count("queue")} в очереди</span>` : ""}
            ${newer ? `<span class="a3-tag warn">${newer} новая версия</span>` : ""}
            ${bad ? `<span class="a3-tag bad">${bad} с проблемой</span>` : ""}
          </div>
        </div>
      </div>
      <div class="a3-chips">${sorted.map(it => {
        const [tone, mark] = CHIP[kindOf(it)] || ["", ""];
        return `<button type="button" class="a3-chip ${tone}${it.key === openEp ? " on" : ""}" data-a3-chip="${esc(it.key)}" title="Серия ${esc(String(it.episode))}: ${esc(chipTitle(it))}"><b>${esc(String(it.episode))}</b>${mark ? `<i>${mark}</i>` : ""}</button>`;
      }).join("")}</div>
      ${open ? `<div class="a3-tdetail${open.key === freshEp ? " fresh" : ""}">${rowHtml({ ...open, label: open.public_id || `«${name}», серия ${open.episode}` }, `Серия ${esc(String(open.episode))}`,
        `${open.public_id ? `${esc(open.public_id)} · ` : ""}${esc(open.file || "")}${open.size ? ` · ${fmtSize(open.size)}` : ""}`)}</div>` : ""}
    </div>`;
}

function toolsHtml(a, items, missing) {
  const scanLine = a.checking ? "Сверяю архив с 365… это пара минут, страница обновится сама"
    : a.scanning ? `Бот читает посты архива… осталось ${a.unindexed}`
    : a.unindexed ? `В индексе нет ${a.unindexed} постов архива. Нажмите «Обновить архив»`
      : `Индекс архива полный · ${items.length} серий · нажмите на номер серии для подробностей`;
  return `
    <div class="a3-tools">
      ${filtersHtml([["missing", "Нет на 365", items.filter(missing).length], ["on", "На 365", items.filter(isOn365).length],
        ["queue", "Очередь", items.filter(it => kindOf(it) === "queue").length],
        ...(items.some(it => kindOf(it) === "newer") || archFilter === "newer" ? [["newer", "Новая версия", items.filter(it => kindOf(it) === "newer").length]] : []),
        ["unbound", "Не привязано", items.filter(it => kindOf(it) === "unbound").length],
        ["all", "Все", items.length]], archFilter, "a3-af")}
      <span class="u-flex1"></span>
      ${canUpload() ? `<button type="button" class="btn ghost sm" data-a3-scan ${a.scanning ? "disabled" : ""}>Обновить архив</button>` : ""}
      <button type="button" class="btn ghost sm" data-a3-checkarch ${a.checking ? "disabled" : ""}>${a.checking ? "Сверяю…" : "Проверить весь архив"}</button>
    </div>
    <div class="a3-note a3-scanline">${esc(scanLine)}</div>`;
}

function emptyText(items) {
  return {
    missing: items.length ? `Всё проверенное из архива уже на 365 🎉${items.some(it => kindOf(it) === "unbound") ? " Осталось привязать тайтлы во вкладке «Не привязано»." : ""}` : "Индекс архива пуст. Нажмите «Обновить архив»",
    on: "Ничего из архива на 365 не найдено", queue: "Очередь пуста", newer: "Новых версий нет", unbound: "Все тайтлы архива привязаны", all: "Индекс архива пуст",
  }[archFilter];
}


function seriesCardHtml(s, extra = "") {
  return `<div class="a3-series">
    ${s.poster ? `<img src="${esc(s.poster)}" alt="" loading="lazy">` : `<div class="a3-noposter"></div>`}
    <div class="a3-main"><div class="a3-title"><b>${esc(s.title)}</b></div>
      <div class="a3-meta">${esc(s.romaji || "")}</div>
      <div class="a3-meta">${esc(s.type || "")} · ${esc(s.season || "сезон не указан")} · ${s.season_number}-й сезон по названию${s.episodes ? ` · ${s.episodes} серий` : ""} · #${esc(String(s.id))}</div></div>
    ${extra}</div>`;
}

function manualHtml() {
  const s = manual.series;
  const eps = manual.episodes || [];
  const epsHtml = eps.length ? `<div class="a3-eps">${eps.map(e => {
    const tone = e.voice.length ? "ok" : "";
    return `<button type="button" class="a3-ep ${tone}" data-a3-ep="${esc(String(e.number))}" data-a3-eptype="${esc(e.type)}" title="${esc(e.label || "")}: переводов на 365 — ${e.total}${e.voice.length ? ", наша озвучка есть" : ""}${e.sub.length ? ", наши субтитры есть" : ""}">${esc(String(e.number))}${e.type !== "tv" ? ` ${esc(e.type)}` : ""}${e.voice.length ? " ✓" : ""}</button>`;
  }).join("")}</div><div class="a3-note">✓ — наша озвучка этой серии уже есть на 365. Нажмите на серию, чтобы подставить номер.</div>` : "";
  const c = manual.check;
  return `
    <div class="a3-manual">
      <div class="a3-mcol">
        <div class="a3-mhead"><span class="a3-mstep">1</span><div><b>Аниме и серия</b><span>Найдите тайтл на 365 и выберите параметры перевода</span></div></div>
        <label class="field-label">Аниме на 365</label>
        ${s ? seriesCardHtml(s, `<button type="button" class="btn ghost sm" data-a3-mclear>Другое</button>`) + epsHtml
          : `<input class="field-input" id="a3-msearch" placeholder="Поиск по названию (рус., ромадзи или англ.)" autocomplete="off"><div id="a3-mresults" class="a3-results"></div>`}
        <div class="a3-grid">
          <div><label class="field-label">Номер серии</label><input class="field-input" id="a3-mnum" type="number" min="0" step="0.5" placeholder="Если фильм — 1"></div>
          <div><label class="field-label">Тип серии</label><select class="field-input" id="a3-meptype">${["tv", "ova", "ona", "movie", "special"].map(t => `<option value="${t}">${{ tv: "TV", ova: "OVA", ona: "ONA", movie: "Фильм", special: "Спешл" }[t]}</option>`).join("")}</select></div>
          <div><label class="field-label">Тип перевода</label><select class="field-input" id="a3-mtype"><option value="voiceRu">Озвучка</option><option value="subRu">Русские субтитры</option></select></div>
          <div><label class="field-label">Авторы</label><input class="field-input" id="a3-mauthors" value="${esc((last && last.account && last.account.authors) || "")}"></div>
        </div>
        <div class="a3-note">Формат «Авторы» как на сайте: Команда (Участник &amp; Участник), например AniPlus (GreenWay &amp; YellowCup).</div>
        <label class="a3-check"><input type="checkbox" id="a3-mauthor" checked> Я участник команды авторов этого перевода</label>
      </div>
      <div class="a3-mcol a3-mcol-side">
        <div class="a3-mhead"><span class="a3-mstep">2</span><div><b>Файлы и отправка</b><span>Загрузка идёт напрямую на сервер Anime 365</span></div></div>
        <label class="a3-drop" for="a3-mvideo">
          <span class="a3-drop-ic">${A3_IC.film}</span>
          <span class="a3-drop-body"><b>Видеофайл *</b><span class="a3-drop-name" id="a3-mvideo-name">Бросьте сюда или выберите: серию и аниме возьму из имени</span></span>
          <input class="a3-drop-in" id="a3-mvideo" type="file" accept="video/*,.mkv,.mp4,.webm,.avi,.mov,.ts">
        </label>
        <label class="a3-drop" for="a3-msub">
          <span class="a3-drop-ic">${A3_IC.sub}</span>
          <span class="a3-drop-body"><b>Надписи / субтитры</b><span class="a3-drop-name" id="a3-msub-name">Необязательно · .ass, .ssa, .srt, .vtt</span></span>
          <input class="a3-drop-in" id="a3-msub" type="file" accept=".ass,.ssa,.srt,.vtt">
        </label>
        <div class="a3-note">Советуем H264 и mp4, субтитры в ass. По возможности загружайте видео и субтитры отдельно, без хардсаба.</div>
        ${c && c.ok && c.endpoints ? `<div class="a3-mchan-wrap"><label class="field-label">Сервер загрузки</label><select class="field-input" id="a3-mchan">${c.endpoints.map((p, i) => `<option value="${i}">${esc(p.label || p.id)}${p.recommended ? " (рекомендуется)" : ""}</option>`).join("")}</select></div>` : ""}
        <div class="a3-macts">
          <button type="button" class="btn ghost" data-a3-mcheck ${manual.busy ? "disabled" : ""}>Проверить</button>
          <button type="button" class="btn primary" data-a3-msend ${manual.busy || !(c && c.ok) ? "disabled" : ""}>Загрузить и добавить</button>
        </div>
        <div id="a3-mstatus" class="a3-mstatus">${c ? (c.ok ? `<div class="a3-note ok">Проверки пройдены: нашей озвучки этой серии на 365 нет. Сезон аниме: ${esc(c.series.season || "?")}, ${c.series.season_number}-й по названию, проверьте, что это нужный.</div>` : `<div class="a3-note bad">${esc(c.error)}</div>`) : ""}</div>
      </div>
    </div>`;
}

const TUS_CHUNK = 32 * 1024 * 1024;
async function tusUpload(file, point, onProgress) {
  const meta = "filename " + btoa(String.fromCharCode(...new TextEncoder().encode(file.name)));
  let created = null;
  let lastError = "";
  for (const url of point.tusUrls) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Tus-Resumable": "1.0.0", "Upload-Length": String(file.size), "Upload-Metadata": meta } });
      if (r.status === 201 && r.headers.get("Location")) { created = { url, r }; break; }
      lastError = `ответ ${r.status}`;
    } catch (e) { lastError = e.message; }
  }
  if (!created) throw new Error(`Сервер загрузки 365 не принял файл (${lastError}).`);
  const location = new URL(created.r.headers.get("Location"), created.url).toString();
  const uuid = created.r.headers.get("X-Upload-Uuid") || (location.match(/id=([0-9a-fA-F-]{8,})/) || [])[1];
  const serverId = Number(created.r.headers.get("X-Upload-Server-Id") || point.serverId);
  let offset = 0;
  let fails = 0;
  while (offset < file.size) {
    try {
      const r = await fetch(location, { method: "PATCH", headers: { "Tus-Resumable": "1.0.0", "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
        body: file.slice(offset, offset + TUS_CHUNK) });
      if (r.status !== 204) throw new Error(`PATCH ${r.status}`);
      offset = Number(r.headers.get("Upload-Offset") || offset + TUS_CHUNK);
      fails = 0;
    } catch (e) {
      if (++fails >= 6) throw new Error(`Загрузка на 365 обрывается (${e.message}). Попробуйте позже.`);
      await new Promise(res => setTimeout(res, 3000 * fails)); // DevSkim: ignore DS172411
      try {
        const h = await fetch(location, { method: "HEAD", headers: { "Tus-Resumable": "1.0.0" } });
        offset = Number(h.headers.get("Upload-Offset") || offset);
      } catch (_) { }
    }
    onProgress(Math.min(offset, file.size), file.size);
  }
  return { serverId, uuid };
}

function manualForm(root) {
  const v = id => root.querySelector(id);
  return {
    number: v("#a3-mnum")?.value.trim(), epType: v("#a3-meptype")?.value, type: v("#a3-mtype")?.value,
    authors: v("#a3-mauthors")?.value.trim(), author: v("#a3-mauthor")?.checked,
    video: v("#a3-mvideo")?.files?.[0], sub: v("#a3-msub")?.files?.[0], chan: Number(v("#a3-mchan")?.value || 0),
  };
}

function syncDropLabel(root, inputId, labelId, placeholder) {
  const el = root.querySelector(inputId);
  const lbl = root.querySelector(labelId);
  const f = el?.files?.[0];
  if (!lbl) return;
  lbl.textContent = f ? `${f.name}${f.size ? ` · ${fmtSize(f.size)}` : ""}` : placeholder;
  lbl.closest(".a3-drop")?.classList.toggle("has-file", !!f);
}

function syncEpHighlight(root) {
  const num = root.querySelector("#a3-mnum")?.value.trim();
  const type = root.querySelector("#a3-meptype")?.value;
  root.querySelectorAll("[data-a3-ep]").forEach(b => {
    b.classList.toggle("on", !!num && b.dataset.a3Ep === num && (!type || b.dataset.a3Eptype === type));
  });
}

function keepForm(root, fn) {
  const ids = ["#a3-mnum", "#a3-meptype", "#a3-mtype", "#a3-mauthors"];
  const saved = ids.map(id => root.querySelector(id)?.value);
  const author = root.querySelector("#a3-mauthor")?.checked;
  const files = ["#a3-mvideo", "#a3-msub"].map(id => root.querySelector(id)?.files);
  fn();
  ids.forEach((id, i) => { const el = root.querySelector(id); if (el && saved[i] != null) el.value = saved[i]; });
  const cb = root.querySelector("#a3-mauthor"); if (cb && author != null) cb.checked = author;
  ["#a3-mvideo", "#a3-msub"].forEach((id, i) => { const el = root.querySelector(id); if (el && files[i]?.length) el.files = files[i]; });
  syncDropLabel(root, "#a3-mvideo", "#a3-mvideo-name", "Бросьте сюда или выберите: серию и аниме возьму из имени");
  syncDropLabel(root, "#a3-msub", "#a3-msub-name", "Необязательно · .ass, .ssa, .srt, .vtt");
  syncEpHighlight(root);
}

async function pickSeries(root, s) {
  manual.series = s; manual.episodes = null; manual.check = null;
  keepForm(root, () => paint(root));
  await loadSeriesEpisodes(root);
}

async function fromFileName(root, file) {
  const every = [...((last || {}).items || []), ...(((last || {}).archive || {}).items || [])];
  const guess = guessByFile(file.name, every);
  const num = root.querySelector("#a3-mnum");
  if (num && !num.value && guess.number != null) num.value = guess.number;
  const hint = [];
  if (num && guess.number != null && Number(num.value) !== guess.number) hint.push(`В имени файла серия ${guess.number}, а выбрана ${num.value}.`);
  if (!manual.series) {
    const id = guess.item && guess.item.series_id;
    const title = guess.item ? guess.item.series_title || guess.item.title : guess.title;
    if (id) {
      try { await pickSeries(root, (await apiGet(`/a365/series/${id}`)).series); } catch (_) { }
    }
    const input = root.querySelector("#a3-msearch");
    if (!manual.series && input && title && !input.value) { input.value = title; input.dispatchEvent(new window.Event("input")); }
  }
  syncEpHighlight(root);
  const st = root.querySelector("#a3-mstatus");
  if (st && hint.length) st.innerHTML = `<div class="a3-note warn">${esc(hint.join(" "))}</div>`;
  else if (manual.series && root.querySelector("#a3-mnum")?.value && !manual.check) root.querySelector("[data-a3-mcheck]")?.click();
}

async function manualSend(root) {
  const f = manualForm(root);
  const c = manual.check;
  if (!manual.series || !c || !c.ok) return;
  if (!f.video) { toast("Выберите видеофайл.", "error"); return; }
  const ok = await askConfirm(`Загрузить «${f.video.name}» на Anime 365 как ${f.type === "voiceRu" ? "озвучку" : "субтитры"} к серии ${f.number} аниме «${manual.series.title}»?\n\n`
    + `Подпись: ${f.authors}. Перевод появится на публичном сайте после модерации 365.`, { yes: "Загрузить" });
  if (!ok) return;
  const status = root.querySelector("#a3-mstatus");
  const show = html => { if (status) status.innerHTML = html; };
  manual.busy = true;
  root.querySelectorAll("[data-a3-mcheck],[data-a3-msend]").forEach(b => { b.disabled = true; });
  try {
    const point = c.endpoints[f.chan] || c.endpoints[0];
    const bar = (what, done, total) => {
      const pct = total > 0 ? Math.min(100, Math.floor(done * 100 / total)) : 0;
      show(`<div class="a3-note">${what}: ${pct}% (${fmtSize(done) || "0 МБ"} из ${fmtSize(total) || "0 МБ"})</div>
      <div class="a3-bar"><i style="width:${pct}%"></i></div>`);
    };
    const vid = await tusUpload(f.video, point, (d, t) => bar("Видео", d, t));
    let sub = null;
    if (f.sub) sub = await tusUpload(f.sub, point, (d, t) => bar("Субтитры", d, t));
    show(`<div class="a3-note">Файл загружен, проверяю ещё раз и добавляю перевод…</div>`);
    const res = await apiPost("/a365/manual/create", {
      seriesId: manual.series.id, episodeNumber: Number(f.number), episodeType: f.epType, type: f.type, authors: f.authors,
      addedByAuthor: f.author, serverId: vid.serverId, videoUuid: vid.uuid, videoFilename: f.video.name, videoSize: f.video.size,
      ...(sub ? { subUuid: sub.uuid, subFilename: f.sub.name, subSize: f.sub.size } : {}),
    });
    manual.check = null;
    show(`<div class="a3-note ok">✅ Перевод добавлен, появится на сайте после модерации 365.</div><button type="button" class="a3-link" data-a3-open="${esc(res.url)}" title="${esc(res.url)}">Открыть на 365 ↗</button>`);
    toast("Перевод добавлен на Anime 365.", "ok");
    loadSeriesEpisodes(root);
  } catch (e) {
    show(`<div class="a3-note bad">${esc(e.message)}</div>`);
  } finally {
    manual.busy = false;
    root.querySelectorAll("[data-a3-mcheck]").forEach(b => { b.disabled = false; });
  }
}

async function loadSeriesEpisodes(root) {
  if (!manual.series) return;
  try {
    const info = await apiGet(`/a365/series/${manual.series.id}`);
    manual.series = info.series;
    manual.episodes = info.episodes;
  } catch (e) { toast(e.message, "error"); }
  if (view === "manual") keepForm(root, () => paint(root));
}

function searchSeries(input, results, onPick, season) {
  let timer = null;
  let seq = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { results.innerHTML = ""; return; }
    timer = setTimeout(async () => { // DevSkim: ignore DS172411
      const my = ++seq;
      results.innerHTML = `<div class="a3-note">Ищу на 365…</div>`;
      try {
        const r = await apiGet("/a365/search", { q });
        if (my !== seq) return;
        const found = rankSeries(r.items || [], q, season);
        const mark = s => !season ? "" : s.season_number === Number(season) ? `<span class="a3-pill ok">сезон совпадает</span>` : `<span class="a3-pill">другой сезон</span>`;
        results.innerHTML = found.map((s, i) => `<button type="button" class="a3-pick" data-i="${i}">${seriesCardHtml(s, mark(s))}</button>`).join("")
          || `<div class="a3-note">Ничего не нашлось.</div>`;
        results.querySelectorAll("[data-i]").forEach(b => b.addEventListener("click", () => onPick(found[Number(b.dataset.i)])));
      } catch (e) { results.innerHTML = `<div class="a3-note bad">${esc(e.message)}</div>`; }
    }, 350);
  });
}

function openBind(root, tag, season, name) {
  const overlay = openSheet(`
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${A3_IC.link}</span>
        <div class="ta-head-txt"><h2>Привязать тайтл к Anime 365</h2><p>«${esc(name)}» · ${esc(season)}-й сезон</p></div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${A3_IC.close}</button>
    </div>
    <div class="ta-body">
      <div class="a3-note u-mb10">Выберите аниме на 365 именно этого сезона: по нему проверки сверят сезон, и туда лягут серии.</div>
      <input class="field-input" id="a3-bsearch" placeholder="Название на 365" value="${esc(name)}" autocomplete="off">
      <div id="a3-bresults" class="a3-results a3-bresults"></div>
    </div>
    <div class="ta-foot"><span></span><button type="button" class="btn ghost" data-close>Отмена</button></div>`, "wide");
  overlay.classList.add("ta-overlay");
  overlay.querySelector(".sheet")?.classList.add("ta-sheet", "a3-sheet");
  overlay.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
  const input = overlay.querySelector("#a3-bsearch");
  searchSeries(input, overlay.querySelector("#a3-bresults"), async s => {
    if (s.season_number !== Number(season)) {
      const sure = await askConfirm(`У «${s.title}» по названию ${s.season_number}-й сезон, а в архиве ${season}-й. Проверки такую привязку не пропустят. Всё равно привязать?`, { yes: "Привязать" });
      if (!sure) return;
    }
    try {
      await apiPost("/a365/archive/bind", { tag, season: Number(season), series_id: s.id });
      dismissSheet(overlay);
      toast(`Привязано к «${s.title}». Проверяю серии…`, "ok");
      await apiPost("/a365/check", { archive: true });
    } catch (e) { toast(e.message, "error"); }
    refresh(root);
  }, season);
  input.dispatchEvent(new window.Event("input"));
  input.focus();
}


const segHtml = (list, current) =>
  `<div class="a3-seg" role="tablist">${list.map(([k, label, n]) => `<button type="button" role="tab" aria-selected="${current === k}" class="${current === k ? "on" : ""}" data-a3-view="${k}">${label}${n ? ` <i>${n}</i>` : ""}</button>`).join("")}</div>`;

function heroHtml(every) {
  const s = summarize(every);
  const pct = s.total ? Math.round(s.onSite * 100 / s.total) : 0;
  const readyKeys = every.filter(it => kindOf(it) === "ready").map(it => it.key);
  const bar = s.segments.map(g => `<i class="${g.key}" style="flex-grow:${g.count}" title="${esc(g.label)}: ${g.count}"></i>`).join("");
  const legend = s.segments.map(g => `<button type="button" class="a3-leg" data-a3-jump="${g.key}" title="Показать: ${esc(g.label).toLowerCase()}"><i class="${g.key}"></i>${esc(g.label)} <b>${g.count}</b></button>`).join("");
  return `
    <section class="a3-hero">
      <div class="a3-big"><b>${s.onSite}</b><span>из ${s.total} серий на 365 · ${pct}%</span></div>
      <div class="a3-meterwrap">
        <div class="a3-meter" role="img" aria-label="${s.segments.map(g => `${esc(g.label)}: ${g.count}`).join(", ")}">${bar}</div>
        <div class="a3-mlegend">${legend}</div>
      </div>
      ${readyKeys.length && canUpload() ? `<button type="button" class="btn primary a3-cta" data-a3-upall="${esc(readyKeys.join(","))}">↑ Залить готовые · ${readyKeys.length}</button>` : ""}
    </section>`;
}

function liveHtml(every) {
  const queue = every.filter(it => kindOf(it) === "queue");
  const it = queue.find(x => x.stage === "uploading") || queue.find(x => x.start_in && !x.attempt);
  if (!it) return "";
  const running = it.stage === "uploading";
  const pct = running ? Math.max(0, Math.min(100, it.progress || 0)) : 0;
  const name = it.label || it.public_id || `«${it.title}», серия ${it.episode}`;
  const rest = queue.length - 1;
  const grace = Math.max(1, (last && last.grace) || it.start_in || 1);
  const ring = running
    ? `<span class="a3-ring" style="--p:${pct}"><b>${pct}%</b></span>`
    : `<span class="a3-ring wait" data-a3-ring="${grace}" style="--p:${Math.min(100, it.start_in * 100 / grace)}"><b data-a3-left>${it.start_in}</b></span>`;
  return `
    <section class="a3-live${running ? " running" : ""}">
      ${ring}
      <div class="a3-rposter">${posterOf(it) ? `<img src="${esc(posterOf(it))}" alt="">` : `<span>${esc(String(it.title || "?").slice(0, 1).toUpperCase())}</span>`}</div>
      <div class="a3-main">
        <div class="a3-livekick">${running ? (it.replaces ? "Перезаливается" : "Заливается") : "Скоро старт, можно передумать"}${rest > 0 ? ` · ещё ${rest} в очереди` : ""}</div>
        <div class="a3-title"><span class="a3-name">${esc(it.title || "")}</span><span class="a3-epn">серия ${esc(String(it.episode ?? "?"))}</span></div>
        ${it.text ? `<div class="a3-note">${esc(it.text)}</div>` : ""}
      </div>
      <div class="a3-actions">${actionsHtml({ ...it, label: name })}</div>
    </section>`;
}

function recentHtml(every) {
  const done = every.filter(it => it.stage === "done" && it.done_at && it.url)
    .sort((a, b) => stamp(b.done_at) - stamp(a.done_at)).slice(0, 6);
  if (!done.length) return "";
  return `
    <section class="a3-recent">
      <span class="a3-recent-h">Недавно залито</span>
      <div class="a3-recent-list">${done.map(it => {
        const poster = posterOf(it);
        return `<button type="button" class="a3-rc" data-a3-open="${esc(it.url)}" title="Открыть на 365: ${esc(it.url)}">
          <span class="a3-rc-p"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}></span>
          <span class="a3-rc-t"><b>${esc(it.title || "")}</b><small>серия ${esc(String(it.episode ?? "?"))} · ${esc(relTime(it.done_at))}</small></span>
        </button>`;
      }).join("")}</div>
    </section>`;
}

const JUMP = { on: ["on", "done"], newer: ["newer", "newer"], ready: ["missing", "todo"], queue: ["queue", "queue"],
  bad: ["missing", "todo"], unbound: ["unbound", null], unchecked: ["missing", "todo"] };
function jumpTo(key) {
  const d = last || {};
  const hit = it => { const k = kindOf(it); return key === "on" ? k === "done" || k === "elsewhere" : k === key; };
  const inFinals = (d.items || []).filter(hit).length;
  const inArchive = ((d.archive || {}).items || []).filter(hit).length;
  const [af, ff] = JUMP[key] || ["all", "all"];
  if (ff && inFinals >= inArchive) { view = "finals"; finalsFilter = ff; }
  else { view = "archive"; archFilter = af; }
  query = "";
}

function paint(root) {
  const d = last || {};
  const acc = d.account || {};
  const every = [...(d.items || []).filter(it => !it.inArchive), ...((d.archive || {}).items || [])];
  const tabs = [["finals", "Финалы", (d.items || []).filter(it => !isOn365(it)).length],
    ["archive", "Архив", ((d.archive || {}).items || []).filter(it => !isOn365(it) && kindOf(it) !== "unbound").length], ...(canUpload() ? [["manual", "Вручную", null]] : [])];
  if (view === "manual" && !canUpload()) view = "finals";
  const focused = document.activeElement && document.activeElement.id === "a3-query" ? document.activeElement.selectionStart : null;
  const speed = d.speed && d.speed.best ? `до ${Math.round(d.speed.best)} Мбит/с` : "замер при первой заливке";
  const posters = new Map();
  for (const img of root.querySelectorAll("img[src]")) {
    if (!img.complete || !img.naturalWidth) continue;
    const src = img.getAttribute("src");
    posters.set(src, [...(posters.get(src) || []), img]);
  }
  root.innerHTML = `
    <div class="a3-page">
      <div class="a3-top">
        <div class="page-header"><div><span class="kd-label">Публикация · smotret-anime.org</span><h1>Anime 365</h1></div></div>
        <div class="a3-status">
          <div class="a3-acc ${acc.ok ? "ok" : "bad"}"><i></i><div>
            <b>${acc.ok ? esc(acc.name || "") : "Нет входа на 365"}</b>
            <span>${acc.ok ? `подпись «${esc(acc.authors || "")}»${canUpload() ? ` <button type="button" class="link-btn" data-a3-authors="${esc(acc.authors || "")}" title="Сменить подпись озвучки на 365">изменить</button>` : ""} · заливает бот` : `<span class="a3-bad">${esc(acc.error || "аккаунт не принят")}</span>`}</span>
          </div></div>
          <div class="a3-fact" title="Самый быстрый адрес загрузки 365 по последнему замеру"><b>${esc(speed)}</b><span>скорость</span></div>
          <div class="a3-fact" title="После «Залить» серия ждёт, можно передумать"><b>${d.grace ? `${d.grace} с` : "сразу"}</b><span>${d.grace ? "на отмену" : "старт заливки"}</span></div>
        </div>
      </div>
      ${heroHtml(every)}
      ${liveHtml(every)}
      ${recentHtml(every)}
      <div class="a3-nav">
        ${segHtml(tabs, view)}
        <div class="a3-nav-right">
          ${view === "manual" ? "" : searchHtml()}
          <button type="button" class="btn ghost sm a3-ref" data-a3-refresh title="Обновить данные с сервера">${A3_IC.refresh}<span>Обновить</span></button>
        </div>
      </div>
      <div class="a3-body">${view === "finals" ? finalsHtml(d) : view === "archive" ? archiveHtml(d) : manualHtml()}</div>
    </div>`;
  const page = root.querySelector(".a3-page");
  if (page) mountPublishBanner(page);
  for (const img of root.querySelectorAll("img[src]")) {
    const old = (posters.get(img.getAttribute("src")) || []).shift();
    if (old) { old.className = img.className; img.replaceWith(old); }
  }
  if (focused != null) {
    const input = root.querySelector("#a3-query");
    if (input) { input.focus(); input.setSelectionRange(focused, focused); }
  }
  if (view === "manual" && !manual.series) {
    const input = root.querySelector("#a3-msearch");
    searchSeries(input, root.querySelector("#a3-mresults"), s => pickSeries(root, s));
  }
}

const STATE_FIELDS = ["key", "stage", "text", "progress", "start_in", "attempt", "queue_pos", "replaces", "url", "done_at", "error", "check", "newer"];
function shareState(final, copy) {
  const busy = kindOf(final) === "queue";
  if (!busy && (final.stage !== "done" || isOn365(copy))) return true;
  if (kindOf(copy) === "queue") return true;
  if (final.series_id != null && copy.series_id != null && final.series_id !== copy.series_id) return !busy;
  for (const k of STATE_FIELDS) copy[k] = final[k];
  return true;
}

function linkTwins(d) {
  posterByTitle = new Map();
  for (const it of [...((d.archive || {}).items || []), ...(d.items || [])]) {
    if (!it.poster) continue;
    for (const t of [it.title, it.series_title]) {
      if (!t) continue;
      for (const k of [normTitle(t), normLoose(t)]) if (k && !posterByTitle.has(k)) posterByTitle.set(k, it.poster);
    }
  }
  const archBySeries = new Map();
  const archByTitle = new Map();
  const put = (map, key, item) => {
    if (!key) return;
    const prev = map.get(key);
    if (!prev || (!isOn365(prev) && isOn365(item))) map.set(key, item);
  };
  for (const it of (d.archive || {}).items || []) {
    const ep = epNum(it.episode);
    if (it.series_id != null) put(archBySeries, `${it.series_id}|${ep}`, it);
    for (const t of [it.title, it.series_title]) {
      const k = normLoose(t);
      if (k) put(archByTitle, `${k}|${ep}`, it);
    }
  }
  for (const it of d.items || []) {
    it.twin = null;
    const ep = epNum(it.episode);
    const twin = (it.series_id != null ? archBySeries.get(`${it.series_id}|${ep}`) : null)
      || archByTitle.get(`${normLoose(it.title)}|${ep}`)
      || (it.series_title ? archByTitle.get(`${normLoose(it.series_title)}|${ep}`) : null)
      || null;
    it.inArchive = !!twin && shareState(it, twin);
    it.twin = twin && !isOn365(it) && isOn365(twin) ? twin : null;
  }
}

function tick(root) {
  clearInterval(tickTimer);
  const waiting = [...(last?.items || []), ...((last?.archive || {}).items || [])].find(it => it.stage === "queued" && it.start_in && !it.attempt);
  if (!waiting) return;
  startAt = Date.now() + waiting.start_in * 1000;
  tickTimer = setInterval(() => { // DevSkim: ignore DS172411
    const left = Math.max(0, Math.ceil((startAt - Date.now()) / 1000));
    root.querySelectorAll("[data-a3-left]").forEach(el => { el.textContent = left; });
    const ring = root.querySelector("[data-a3-ring]");
    if (ring) ring.style.setProperty("--p", left * 100 / Number(ring.dataset.a3Ring));
    if (!left || !root.isConnected) clearInterval(tickTimer);
  }, 1000);
}

async function refresh(root) {
  let d;
  try { d = await apiGet("/a365"); } catch (e) {
    if (!last) root.innerHTML = `<div class="bento-empty">Не удалось загрузить Anime 365: ${esc(e.message)}</div>`;
    return false;
  }
  if (!root.isConnected) return true;
  linkTwins(d);
  last = d;
  if (view === "manual") keepForm(root, () => paint(root)); else paint(root);
  tick(root);
  clearTimeout(pollTimer);
  const every = [...(d.items || []), ...((d.archive || {}).items || [])];
  if (every.some(it => it.stage === "queued" || it.stage === "uploading") || (d.archive && (d.archive.scanning || d.archive.checking))) {
    pollTimer = setTimeout(() => { if (root.isConnected && view !== "manual") refresh(root); }, 3000); // DevSkim: ignore DS172411
  }
  return true;
}

function editAuthors(root, current) {
  const sheet = openSheet(`
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${A3_IC.edit}</span>
        <div class="ta-head-txt"><h2>Подпись на Anime 365</h2><p>Используется при заливке серий и поиске дублей</p></div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${A3_IC.close}</button>
    </div>
    <div class="ta-body">
      <label class="field-label" for="a3-authors-in">Название озвучки / команды</label>
      <input class="field-input" id="a3-authors-in" maxlength="120" value="${esc(current || "")}" autocomplete="off">
      <div class="a3-note u-mt8">Формат как на сайте: Команда (Участник &amp; Участник) или просто название команды.</div>
    </div>
    <div class="ta-foot">
      <button type="button" class="btn ghost" data-close>Отмена</button>
      <button type="button" class="btn primary" data-a3-authors-save>Сохранить</button>
    </div>`);
  sheet.classList.add("ta-overlay");
  sheet.querySelector(".sheet")?.classList.add("ta-sheet", "a3-authors-sheet");
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(sheet)));
  const input = sheet.querySelector("#a3-authors-in");
  const saveBtn = sheet.querySelector("[data-a3-authors-save]");
  input?.focus();
  input?.select();
  const submit = async () => {
    const val = input?.value.trim();
    if (!val) { toast("Подпись не может быть пустой.", "error"); input?.focus(); return; }
    if (saveBtn) saveBtn.disabled = true;
    try {
      await apiPost("/a365/authors", { authors: val });
      dismissSheet(sheet); toast("Подпись сохранена.", "ok"); refresh(root);
    } catch (err) {
      if (saveBtn) saveBtn.disabled = false;
      toast(err.message, "error");
    }
  };
  saveBtn?.addEventListener("click", submit);
  input?.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); submit(); } });
}

let bound = false;

function bind(root) {
  if (bound) return;
  bound = true;
  root.addEventListener("click", async e => {
    const b = e.target.closest("button");
    if (!b || !root.contains(b)) return;
    if (b.dataset.a3View) {
      view = b.dataset.a3View;
      if (last) {
        if (view === "manual") keepForm(root, () => paint(root));
        else paint(root);
      }
      if (view !== "manual") refresh(root);
      return;
    }
    if (b.hasAttribute("data-a3-refresh")) {
      b.disabled = true;
      b.classList.add("spinning");
      await refresh(root);
      return;
    }
    if (b.dataset.a3Ff) { finalsFilter = b.dataset.a3Ff; paint(root); return; }
    if (b.dataset.a3Jump) { jumpTo(b.dataset.a3Jump); paint(root); root.querySelector(".a3-nav")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); return; }
    if (b.dataset.a3Af) { archFilter = b.dataset.a3Af; paint(root); return; }
    if (b.dataset.a3Open) { openExternal(b.dataset.a3Open); return; }
    if (b.hasAttribute("data-a3-authors")) { editAuthors(root, b.dataset.a3Authors); return; }
    if (b.dataset.a3Chip) { openEp = openEp === b.dataset.a3Chip ? null : b.dataset.a3Chip; freshEp = openEp; paint(root); freshEp = null; return; }
    if (b.dataset.a3Bind != null && b.dataset.a3Season) { openBind(root, b.dataset.a3Bind, b.dataset.a3Season, b.dataset.a3Name); return; }
    if (b.hasAttribute("data-a3-mclear")) { manual.series = null; manual.episodes = null; manual.check = null; keepForm(root, () => paint(root)); return; }
    if (b.dataset.a3Ep) {
      const num = root.querySelector("#a3-mnum"); if (num) num.value = b.dataset.a3Ep;
      const t = root.querySelector("#a3-meptype"); if (t && b.dataset.a3Eptype) t.value = b.dataset.a3Eptype;
      syncEpHighlight(root);
      if (manual.check) {
        manual.check = null;
        const send = root.querySelector("[data-a3-msend]"); if (send) send.disabled = true;
        const st = root.querySelector("#a3-mstatus"); if (st) st.innerHTML = `<div class="a3-note">Данные изменились, нажмите «Проверить» ещё раз.</div>`;
      }
      return;
    }
    if (b.hasAttribute("data-a3-msend")) { manualSend(root); return; }
    const busy = text => { b.disabled = true; b.textContent = text; };
    try {
      if (b.hasAttribute("data-a3-mcheck")) {
        const f = manualForm(root);
        if (!manual.series || !f.number) { toast("Выберите аниме и номер серии.", "error"); return; }
        busy("Проверяю…");
        try {
          manual.check = { ok: true, ...(await apiPost("/a365/manual/check", { seriesId: manual.series.id, episodeNumber: Number(f.number), type: f.type, authors: f.authors })) };
        } catch (err) { manual.check = { ok: false, error: err.message }; }
        keepForm(root, () => paint(root));
        return;
      }
      if (b.hasAttribute("data-a3-checkall")) { busy("Проверяю…"); await apiPost("/a365/check", { all: true }); }
      else if (b.hasAttribute("data-a3-checkarch")) {
        busy("Сверяю…");
        await apiPost("/a365/check", { archive: true });
        toast("Сверяю архив с 365, это займёт пару минут, страница обновится сама.", "ok");
      }
      else if (b.hasAttribute("data-a3-scan")) {
        busy("Читаю…");
        const r = await apiPost("/a365/archive/scan");
        toast(r.unindexed ? `Бот прочитает ${r.unindexed} постов архива, это займёт пару минут.` : "Индекс архива уже полный.", "ok");
      } else if (b.dataset.a3Check) {
        busy("Проверяю…");
        const r = await apiPost("/a365/check", { key: b.dataset.a3Check });
        toast(r.ok ? "Проверки пройдены, можно заливать." : (r.dup ? "Наша озвучка этой серии уже есть на 365." : `Проверка не пройдена: ${r.error}`), r.ok || r.dup ? "ok" : "error");
      } else if (b.dataset.a3Upload) {
        const grace = (last && last.grace) || 0;
        const ok = await askConfirm(`Залить ${b.dataset.a3Label || "серию"} на Anime 365?\n\nПеревод появится на публичном сайте после модерации 365. `
          + "Перед заливкой сервер ещё раз проверит сезон и дубли нашей озвучки: если что-то не так, не зальёт."
          + (grace ? `\n\nСтарт через ${grace} с: до этого можно отменить, а идущую заливку остановить.` : ""), { yes: "Залить" });
        if (!ok) return;
        busy("Проверяю…");
        await apiPost("/a365/upload", { key: b.dataset.a3Upload });
        toast(grace ? `Поставлено в очередь, старт через ${grace} с, можно отменить.` : "Поставлено в очередь, бот заливает по одной.", "ok");
      } else if (b.dataset.a3Reupload) {
        const sameFile = b.dataset.a3Reupload === b.dataset.a3Replaces;
        const ok = await askConfirm(`Перезалить ${b.dataset.a3Label || "серию"} на Anime 365?\n\n`
          + (sameFile ? "Уйдёт текущий файл серии. " : "Уйдёт новая версия видео. ")
          + "Новая версия сама встанет на сайте вместо прежней.\n\nПроверки сезона пройдут снова; до старта можно отменить.", { yes: "Перезалить" });
        if (!ok) return;
        busy("Проверяю…");
        await apiPost("/a365/reupload", { key: b.dataset.a3Reupload, replaces: b.dataset.a3Replaces });
        toast("Перезаливка в очереди, до старта можно отменить.", "ok");
      } else if (b.dataset.a3Dismiss) {
        busy("Закрываю…");
        await apiPost("/a365/newer/dismiss", { key: b.dataset.a3Dismiss, mark: b.dataset.a3Mark });
        toast("Метка закрыта, на 365 остаётся залитое.", "ok");
      } else if (b.dataset.a3Upall) {
        const keys = b.dataset.a3Upall.split(",").filter(Boolean);
        const ok = await askConfirm((b.dataset.a3Name ? `Залить на Anime 365 недостающие серии «${b.dataset.a3Name}» — ${keys.length} шт.?\n\n` : `Залить на Anime 365 все проверенные серии — ${keys.length} шт.?\n\n`)
          + "Встанут в очередь, бот зальёт по одной; перед каждой снова пройдёт проверка сезона и дублей.", { yes: "Залить" });
        if (!ok) return;
        busy("Ставлю в очередь…");
        let put = 0;
        const fails = [];
        for (const key of keys) {
          try { await apiPost("/a365/upload", { key }); put++; } catch (err) { fails.push(err.message); }
        }
        toast(`В очереди: ${put} из ${keys.length}.${fails.length ? ` Не поставлено: ${fails[0]}` : ""}`, fails.length ? "error" : "ok");
      } else if (b.dataset.a3Cancel) {
        if (b.dataset.a3Stop && !await askConfirm("Остановить заливку на Anime 365?\n\nНедогруженный файл сотрётся с сервера 365, перевод не создастся.", { yes: "Остановить" })) return;
        busy(b.dataset.a3Stop ? "Останавливаю…" : "Отменяю…");
        const r = await apiPost("/a365/cancel", { key: b.dataset.a3Cancel });
        toast(r.how === "stopping" ? "Останавливаю, на 365 ничего не создастся." : "Отменено, на 365 ничего не залито.", "ok");
      } else {
        return;
      }
    } catch (err) {
      toast(err.message, "error");
    }
    refresh(root);
  });
  let searchTimer = null;
  root.addEventListener("input", e => {
    if (e.target.id !== "a3-query") return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { query = e.target.value.trim().toLowerCase(); paint(root); }, 150); // DevSkim: ignore DS172411
  });
  const invalidateManual = e => {
    if (e.target.id === "a3-mvideo") {
      if (e.type !== "change") return;
      syncDropLabel(root, "#a3-mvideo", "#a3-mvideo-name", "Бросьте сюда или выберите: серию и аниме возьму из имени");
      if (e.target.files[0]) fromFileName(root, e.target.files[0]);
      return;
    }
    if (e.target.id === "a3-msub") { syncDropLabel(root, "#a3-msub", "#a3-msub-name", "Необязательно · .ass, .ssa, .srt, .vtt"); return; }
    if (e.target.closest("#a3-mnum, #a3-meptype")) syncEpHighlight(root);
    if (e.target.closest("#a3-mnum, #a3-meptype, #a3-mtype, #a3-mauthors") && manual.check) {
      manual.check = null;
      const send = root.querySelector("[data-a3-msend]"); if (send) send.disabled = true;
      const st = root.querySelector("#a3-mstatus"); if (st) st.innerHTML = `<div class="a3-note">Данные изменились, нажмите «Проверить» ещё раз.</div>`;
    }
  };
  root.addEventListener("input", invalidateManual);
  root.addEventListener("change", invalidateManual);
}

export async function loadA365() {
  const root = $("#a365-body");
  if (!root) return false;
  bind(root);
  if (!last) root.innerHTML = `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`;
  if (view === "manual" && last) { keepForm(root, () => paint(root)); return true; }
  return refresh(root);
}
