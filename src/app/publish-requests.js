import { apiGet, apiPost, openSheet, dismissSheet, toast, dialogSkeletonHtml, mediaUrl, forceMediaToken } from "./api.js";
import { esc, relTime, plural } from "./utils.js";
import { can } from "./state.js";
import { fmtBytes } from "./nyaa-core.js";
import { personName } from "./people-names.js";
import { avatarHtml, loadAvatars } from "./profile.js";
import { checkFacts } from "./a365-core.js";
import { downloadAttachment } from "./attachments.js";
import { openReportDetail } from "./report-detail.js";
import { openChannelPostSheet, postChecksHtml, sanitize } from "./channel-post.js";

const IC = {
  upload: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  film: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m10.5 9.5 4 2.5-4 2.5z"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  dl: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 19h16"/></svg>`,
  ext: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5M10 14 19 5M19 14v5H5V5h5"/></svg>`,
};

export const KODIK_MAIN = [
  ["title", "Название *"],
  ["year", "Год *"],
  ["season", "Сезон"],
  ["episode", "Серия *"],
  ["translation", "Озвучка *"],
  ["quality", "Качество (пусто — по файлу)"],
];
export const KODIK_MORE = [
  ["shikimori_id", "Shikimori ID"],
  ["worldart_link", "Ссылка на World Art"],
  ["kinopoisk_id", "КиноПоиск ID"],
  ["imdb_id", "IMDb ID"],
  ["torrent_link", "Ссылка на торрент"],
  ["note", "Комментарий для Kodik"],
];
export const KODIK_RULES = {
  title: [v => !!v, "название"],
  year: [v => /^\d{4}$/.test(v), "год из 4 цифр"],
  episode: [v => /^\d+([.,]\d+)?$/.test(v), "номер серии"],
  translation: [v => !!v, "озвучку"],
  worldart_link: [v => !v || /world-art\.ru\/[^/]+\/[^/]+\.php\?id=\d+/.test(v), "ссылку на World Art"],
};
const PLAYABLE = /\.(mp4|m4v|webm|mov)$/i;

export const isPublishReviewer = () => can("publish.review");
export const canRequestPublish = () => can("publish.request") || can("publish.review");

const notifyChanged = () => document.dispatchEvent(new CustomEvent("publish-requests:changed"));

function platformPills(req) {
  const out = [];
  if (req.want_post) {
    const tone = { done: "is-ok", queued: "is-ok", sending: "is-ok", rejected: "is-bad", failed: "is-bad", skipped: "is-dim" }[req.post_status] || "is-warn";
    out.push(`<span class="pub-plat ${tone}">Telegram</span>`);
  }
  if (req.want_kodik) {
    const tone = req.kodik_status === "started" ? "is-ok" : req.kodik_status === "rejected" ? "is-bad" : req.kodik_status === "skipped" ? "is-dim" : "is-warn";
    out.push(`<span class="pub-plat ${tone}">Kodik</span>`);
  }
  if (req.want_a365) {
    const tone = req.a365_status === "started" ? "is-ok" : req.a365_status === "rejected" ? "is-bad" : req.a365_status === "skipped" ? "is-dim" : "is-warn";
    out.push(`<span class="pub-plat ${tone}">Anime 365</span>`);
  }
  return out.join("");
}

function statusPill(req) {
  if (req.status === "pending") return `<span class="pub-st is-warn">Ждёт проверки</span>`;
  if (req.status === "approved") return `<span class="pub-st is-ok">Одобрено</span>`;
  return `<span class="pub-st is-bad">Отклонено</span>`;
}

function liveLine(req) {
  const parts = [];
  if (req.want_post) {
    if (req.post_status === "done") parts.push("Telegram: опубликован");
    else if (req.post_status === "failed") parts.push(`Telegram: ошибка (${req.post_error || "сбой"})`);
    else if (req.post_status === "queued" || req.post_status === "sending") parts.push("Telegram: отправляется");
  }
  if (req.kodik_live?.stage) {
    const st = req.kodik_live;
    if (st.stage === "done") parts.push("Kodik: отправлено");
    else if (st.stage === "failed") parts.push(`Kodik: ошибка (${st.error || "сбой"})`);
    else parts.push(`Kodik: ${st.text || "отправляется…"}`);
  }
  if (req.a365_live?.stage) {
    const st = req.a365_live;
    if (st.stage === "done") parts.push("365: залито");
    else if (st.stage === "uploading") parts.push(`365: заливается ${st.progress || 0}%`);
    else if (st.stage === "queued") parts.push("365: в очереди");
    else if (st.stage === "failed") parts.push(`365: ошибка (${st.error || "сбой"})`);
  }
  return parts.join(" · ");
}

export async function fetchPendingPublishCount() {
  if (!isPublishReviewer()) return 0;
  try {
    const d = await apiGet("/publish-requests", { status: "pending" });
    return Number(d?.pending_count || 0);
  } catch (_) {
    return 0;
  }
}

export async function mountPublishBanner(host) {
  if (!host || !isPublishReviewer()) return;
  const n = await fetchPendingPublishCount();
  if (!host.isConnected) return;
  const old = host.querySelector(".pub-banner");
  if (!n) { old?.remove(); return; }
  const html = `<div class="pub-banner">
    <span class="pub-banner-ic">${IC.upload}</span>
    <div class="pub-banner-txt">
      <b>Заявки на заливку от звукарей: ${n}</b>
      <span>${n === 1 ? "Одна серия ждёт вашей проверки перед отправкой на площадки." : `${n} ${plural(n, "серия ждёт", "серии ждут", "серий ждут")} вашей проверки перед отправкой на площадки.`}</span>
    </div>
    <button type="button" class="btn primary sm" data-pub-open>Проверить</button>
  </div>`;
  if (old) old.outerHTML = html;
  else host.insertAdjacentHTML("afterbegin", html);
  host.querySelector("[data-pub-open]")?.addEventListener("click", () => openPublishRequestsSheet());
}

function askRejectReason(title) {
  return new Promise(resolve => {
    const overlay = openSheet(`
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${IC.upload}</span>
          <div class="ta-head-txt">
            <h2>Отклонить заявку</h2>
            <p>${esc(title || "")}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
      </div>
      <div class="ta-body">
        <label class="field-label" for="pub-rej-in">Причина (необязательно, уйдёт автору заявки в Telegram)</label>
        <input class="ta-input" id="pub-rej-in" maxlength="300" placeholder="Например: рассинхрон на 12:10 или не те субтитры" autocomplete="off">
      </div>
      <div class="ta-foot">
        <button type="button" class="btn ghost" data-close>Отмена</button>
        <button type="button" class="btn danger" id="pub-rej-ok">Отклонить</button>
      </div>
    `);
    overlay.classList.add("ta-overlay");
    overlay.querySelector(".sheet").classList.add("ta-sheet", "adm-sub-sheet");
    const input = overlay.querySelector("#pub-rej-in");
    let settled = false;
    const done = val => { if (settled) return; settled = true; dismissSheet(overlay); resolve(val); };
    overlay.addEventListener("sheet-dismissed", () => done(null));
    overlay.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => done(null)));
    overlay.querySelector("#pub-rej-ok").addEventListener("click", () => done(input.value.trim()));
    input.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); done(input.value.trim()); } });
    setTimeout(() => input.focus(), 20);
  });
}

export async function openPublishRequestsSheet(focusId = null) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Заявки на заливку</h2>${dialogSkeletonHtml(5)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "pub-sheet");

  let tab = "pending";
  let items = [];
  let pendingCount = 0;

  async function loadList() {
    let d;
    try {
      d = await apiGet("/publish-requests", { status: "all" });
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head">
          <div class="ta-head-main"><span class="ta-head-ic">${IC.upload}</span><div class="ta-head-txt"><h2>Заявки на заливку</h2></div></div>
          <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
        </div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
      return;
    }
    items = d.items || [];
    pendingCount = Number(d.pending_count || 0);
    if (focusId) {
      const target = items.find(x => x.id === Number(focusId));
      focusId = null;
      if (target && target.status === "pending") {
        await openReview(target.id);
        return;
      }
      if (target && target.status !== "pending") tab = "history";
    }
    paintList();
  }

  function cardHtml(r) {
    const poster = r.title_id
      ? `<img src="${esc(mediaUrl(`/titles/${r.title_id}/art/poster`, { w: 160 }))}" alt="" loading="lazy">`
      : `<span>${esc(String(r.title || "?").slice(0, 1).toUpperCase())}</span>`;
    const live = liveLine(r);
    return `
      <article class="pub-card${r.status === "pending" ? " is-pending" : ""}" data-pub-id="${r.id}">
        <div class="pub-poster">${poster}</div>
        <div class="pub-main">
          <div class="pub-top">
            <b class="pub-title">${esc(r.title || r.public_id)}</b>
            ${statusPill(r)}
          </div>
          <div class="pub-meta">
            <span>${esc(r.public_id)}</span>
            ${r.filename ? `<span>${esc(r.filename)}</span>` : ""}
            <span>${esc(relTime(r.created_at))}</span>
          </div>
          <div class="pub-who">
            ${avatarHtml(r.requested_by, r.requested_by_name, "xs")}
            <span>${esc(r.requested_by_name)}</span>
            <div class="pub-plats">${platformPills(r)}</div>
          </div>
          ${r.note ? `<div class="pub-note">💬 ${esc(r.note)}</div>` : ""}
          ${r.status !== "pending" ? `<div class="pub-res">
            ${r.reviewed_by_name ? `<span>Решение: ${esc(r.reviewed_by_name)}${r.reviewed_at ? ` · ${esc(relTime(r.reviewed_at))}` : ""}</span>` : ""}
            ${r.review_note ? `<span>«${esc(r.review_note)}»</span>` : ""}
            ${live ? `<span class="pub-live">${esc(live)}</span>` : ""}
          </div>` : ""}
        </div>
        <div class="pub-acts">
          <button type="button" class="btn ghost sm" data-pub-report="${esc(r.public_id)}" title="Открыть карточку отчёта">Отчёт</button>
          ${r.status === "pending" ? `
            <button type="button" class="btn ghost sm" data-pub-reject="${r.id}">Отклонить</button>
            <button type="button" class="btn primary sm" data-pub-review="${r.id}">Проверить</button>
          ` : ""}
        </div>
      </article>`;
  }

  function paintList() {
    const pending = items.filter(x => x.status === "pending");
    const history = items.filter(x => x.status !== "pending");
    const shown = tab === "pending" ? pending : history;
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${IC.upload}</span>
          <div class="ta-head-txt">
            <h2>Заявки на заливку</h2>
            <p>Пост в Telegram, Kodik и Anime 365</p>
          </div>
        </div>
        <div class="pub-tabs" role="tablist">
          <button type="button" role="tab" class="${tab === "pending" ? "on" : ""}" data-pub-tab="pending">Ждут проверки${pendingCount ? ` <i>${pendingCount}</i>` : ""}</button>
          <button type="button" role="tab" class="${tab === "history" ? "on" : ""}" data-pub-tab="history">История${history.length ? ` <i>${history.length}</i>` : ""}</button>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
      </div>
      <div class="ta-body">
        <div class="pub-list">
          ${shown.length ? shown.map(cardHtml).join("") : `
            <div class="ta-empty">
              <span class="ta-empty-ic">${IC.check}</span>
              <b>${tab === "pending" ? "Очередь пуста" : "История пока пуста"}</b>
              <p>${tab === "pending" ? "Новых заявок от звукарей на заливку сейчас нет." : "Одобренные и отклонённые заявки появятся здесь."}</p>
            </div>`}
        </div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">Ничего не публикуется, пока админ или владелец не одобрит заявку</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;
    loadAvatars(sheet);
    sheet.querySelectorAll(".pub-poster img").forEach(img => {
      img.addEventListener("error", () => {
        const s = document.createElement("span");
        s.textContent = "?";
        img.replaceWith(s);
      }, { once: true });
    });
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
    sheet.querySelectorAll("[data-pub-tab]").forEach(b => b.addEventListener("click", () => { tab = b.dataset.pubTab; paintList(); }));
    sheet.querySelectorAll("[data-pub-report]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.pubReport)));
    sheet.querySelectorAll("[data-pub-review]").forEach(b => b.addEventListener("click", () => openReview(Number(b.dataset.pubReview))));
    sheet.querySelectorAll("[data-pub-reject]").forEach(b => b.addEventListener("click", async () => {
      const id = Number(b.dataset.pubReject);
      const req = items.find(x => x.id === id);
      const reason = await askRejectReason(`${req?.public_id || ""} · ${req?.title || ""}`);
      if (reason === null) return;
      b.disabled = true;
      try {
        await apiPost(`/publish-requests/${id}/reject`, { reason });
        toast("Заявка отклонена.", "info");
        notifyChanged();
        await loadList();
      } catch (err) {
        toast(err.message, "error");
        b.disabled = false;
      }
    }));
  }

  async function openReview(id) {
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <button type="button" class="ta-close" data-pub-back aria-label="Назад">${IC.back}</button>
          <div class="ta-head-txt">
            <h2>Проверка заявки #${id}</h2>
            <p>Собираю данные Anime 365 и карточку Kodik…</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
      </div>
      <div class="ta-body" data-pub-loading="${id}">${dialogSkeletonHtml(6)}</div>`;
    sheet.querySelector("[data-pub-back]")?.addEventListener("click", paintList);
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));

    let data;
    try {
      data = await apiGet(`/publish-requests/${id}/preview`);
    } catch (e) {
      toast(e.message, "error");
      paintList();
      return;
    }
    const r = data.request;
    const titleName = r.title_id ? await apiGet(`/titles/${r.title_id}`).then(t => t?.name || "", () => "") : "";
    if (!sheet.isConnected || !sheet.querySelector(`[data-pub-loading="${id}"]`)) return;
    const a3 = data.a365;
    const kk = data.kodik;
    const a3Can = !!(r.want_a365 && a3 && a3.ok);
    const kkCan = !!(r.want_kodik && kk && kk.configured && !kk.error && kk.fields);
    const kkFields = kk?.fields || {};
    const kkInput = ([k, label]) => `<label class="pub-f-${k}"><span>${esc(label)}</span><input class="field-input" name="${k}" value="${esc(String(kkFields[k] ?? ""))}" autocomplete="off"></label>`;
    const videoPath = data.file_db_id && PLAYABLE.test(r.filename || "") ? `/report/${r.public_id}/files/${data.file_db_id}/download` : "";

    let post = data.post;
    const postReady = () => !!(r.want_post && post && !post.published && !post.blocked.length && post.channel);
    const postInner = () => `
        <div class="pub-sec-h">
          <label class="pub-toggle">
            <input type="checkbox" id="pub-do-post"${postReady() && !post.dup ? " checked" : ""}${postReady() ? "" : " disabled"}>
            <b>Пост в Telegram</b>
          </label>
          <span class="pub-st ${postReady() ? (post.checks.length ? "is-warn" : "is-ok") : "is-bad"}">${!post ? "Черновик не найден" : post.published ? "Уже опубликован" : !post.channel ? "Канал не задан" : post.blocked.length ? "Нужно исправить" : post.checks.length ? "Есть замечания" : "Проверка пройдена"}</span>
        </div>
        ${post ? `<div class="pub-post">
          <div class="cp-pv-post">
            ${post.video == null ? "" : `<div class="cp-pv-media n1"><img src="${esc(mediaUrl(`/posts/${post.post_id}/media/${post.video}`, { v: post.rev }))}" alt=""></div>`}
            <div class="cp-pv-text" data-keep-emoji>${sanitize(post.html)}</div>
          </div>
          <div class="pub-post-side">
            <div class="cp-checks">${postChecksHtml(post)}</div>
            ${post.dup && postReady() ? `<label class="pub-again"><input type="checkbox" id="pub-post-again"> Опубликовать повторно (замена)</label>` : ""}
            ${can("posts.manage") && !post.published ? `<button type="button" class="btn ghost sm" id="pub-post-edit">Изменить пост</button>` : ""}
          </div>
        </div>` : ""}`;
    const postBlock = r.want_post ? `<section class="pub-sec" id="pub-post-sec">${postInner()}</section>` : "";

    const a3Block = r.want_a365 ? `
      <section class="pub-sec">
        <div class="pub-sec-h">
          <label class="pub-toggle">
            <input type="checkbox" id="pub-do-a365"${a3Can ? " checked" : ""}${a3Can ? "" : " disabled"}>
            <b>Anime 365</b>
          </label>
          <span class="pub-st ${a3Can ? "is-ok" : "is-bad"}">${a3Can ? "Проверка пройдена" : "Проверка не пройдена"}</span>
        </div>
        ${a3Can ? `
          <div class="pub-a3-series">Аниме на 365: <b>${esc(a3.series || "")}</b>${a3.series_id ? ` · #${a3.series_id}` : ""}</div>
          <div class="a3-checks">${checkFacts(a3.lines || []).map(f => `<span class="a3-ck ${f.tone}">${esc(f.text)}</span>`).join("")}</div>
          <p class="pub-hint">После одобрения серия встанет в очередь Anime 365${data.grace ? ` (старт через ${data.grace} с)` : ""}.</p>
        ` : `<div class="bc-warn">${esc(a3?.error || "Не удалось проверить серию на Anime 365.")}</div>`}
      </section>` : "";

    const kkBlock = r.want_kodik ? `
      <section class="pub-sec">
        <div class="pub-sec-h">
          <label class="pub-toggle">
            <input type="checkbox" id="pub-do-kodik"${kkCan ? " checked" : ""}${kkCan ? "" : " disabled"}>
            <b>Kodik</b>
          </label>
          <span class="pub-st ${kkCan ? "is-ok" : "is-bad"}">${kkCan ? (kk.found ? "Найдено в базе Kodik" : "Новый тайтл в Kodik") : "Недоступно"}</span>
        </div>
        ${kkCan ? `
          ${kk.dup ? `<div class="bc-warn">${esc(kk.dup)}. Одобряйте, только если это замена.</div>` : ""}
          ${(kk.notes || []).map(n => `<div class="bc-warn">${esc(n)}</div>`).join("")}
          ${!kk.found ? `<div class="bc-warn">Тайтла ещё нет в базе Kodik: проверьте русское название и год перед отправкой.</div>` : ""}
          ${kk.dup ? `<label class="pub-again"><input type="checkbox" id="pub-kk-again"> Повторно отправить в Kodik (замена ранее загруженной серии)</label>` : ""}
          <form class="kk-bgrid kk-upgrid" id="pub-kk-form">
            ${KODIK_MAIN.map(kkInput).join("")}
            <label><span>Приоритет</span><select class="field-input" name="priority">
              <option value="1"${String(kkFields.priority) === "1" ? " selected" : ""}>Высокий — новинка</option>
              <option value="0"${String(kkFields.priority) === "0" ? " selected" : ""}>Обычный</option>
              <option value="-1"${String(kkFields.priority) === "-1" ? " selected" : ""}>Низкий</option>
            </select></label>
            <details class="pub-more">
              <summary>Ещё поля <span>${KODIK_MORE.filter(([k]) => String(kkFields[k] ?? "").trim()).length} из ${KODIK_MORE.length} заполнено</span></summary>
              <div class="kk-bgrid kk-upgrid">${KODIK_MORE.map(kkInput).join("")}</div>
            </details>
          </form>
        ` : `<div class="bc-warn">${esc(kk?.error || "Kodik Converter не настроен.")}</div>`}
      </section>` : "";

    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <button type="button" class="ta-close" data-pub-back aria-label="Назад">${IC.back}</button>
          ${r.title_id ? `<div class="pub-poster pub-poster-sm"><img src="${esc(mediaUrl(`/titles/${r.title_id}/art/poster`, { w: 160 }))}" alt=""></div>` : ""}
          <div class="ta-head-txt">
            <h2>${esc(titleName || r.title || r.public_id)}</h2>
            <p>${esc([titleName ? r.title : "", r.public_id, "проверка перед заливкой"].filter(Boolean).join(" · "))}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
      </div>
      <div class="ta-body pub-review">
        <div class="pub-watch${videoPath ? "" : " no-video"}">
          ${videoPath ? `<div class="pub-video"><video controls playsinline preload="metadata"></video>
            <div class="pub-video-err" hidden><span>Видео не открылось: сервер ещё достаёт файл или его формат здесь не играет.</span><button type="button" class="btn sm" data-pub-video-retry>Повторить</button></div></div>` : ""}
          <div class="pub-watch-side">
            <div class="pub-who">${avatarHtml(r.requested_by, r.requested_by_name, "xs")}<span>${esc(r.requested_by_name)} · ${esc(relTime(r.created_at))}</span></div>
            ${r.filename ? `<div class="pub-file" title="${esc(r.filename)}">${esc(r.filename)}</div>` : ""}
            ${r.note ? `<div class="pub-note">💬 Комментарий звукаря: ${esc(r.note)}</div>` : ""}
            <div class="pub-rev-tools">
              <button type="button" class="btn ghost sm" id="pub-rev-report">${IC.ext}<span>Открыть отчёт</span></button>
              ${data.file_db_id ? `<button type="button" class="btn ghost sm" id="pub-rev-dl">${IC.dl}<span>Скачать финал</span></button>` : ""}
            </div>
          </div>
        </div>
        ${!data.has_final ? `<div class="bc-warn">Готовый файл финала не найден в отчёте. Попросите звукаря пересобрать серию.</div>` : ""}
        ${postBlock}
        ${a3Block}
        ${kkBlock}
        <div class="pub-comment">
          <label class="field-label" for="pub-rev-comment">Комментарий от проверяющего (необязательно)</label>
          <input class="ta-input" id="pub-rev-comment" maxlength="300" placeholder="Уйдёт автору заявки вместе с уведомлением об одобрении" autocomplete="off">
        </div>
      </div>
      <div class="ta-foot">
        <button type="button" class="btn ghost" data-pub-back>← К списку</button>
        <div class="pub-foot-acts">
          <span class="pub-foot-need" role="status"></span>
          <button type="button" class="btn danger" id="pub-rev-reject">Отклонить</button>
          <button type="button" class="btn primary" id="pub-rev-approve"${!data.has_final || (!a3Can && !kkCan && !postReady()) ? " disabled" : ""}>Одобрить и отправить</button>
        </div>
      </div>`;

    sheet.querySelectorAll("[data-pub-back]").forEach(b => b.addEventListener("click", paintList));
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
    sheet.querySelector("#pub-rev-report")?.addEventListener("click", () => openReportDetail(r.public_id));
    sheet.querySelector("#pub-rev-dl")?.addEventListener("click", ev => {
      downloadAttachment(`report/${r.public_id}/files/${data.file_db_id}/download`, r.filename || `${r.public_id}.mp4`, ev.currentTarget);
    });

    const approveBtn = sheet.querySelector("#pub-rev-approve");
    const kkForm = sheet.querySelector("#pub-kk-form");
    const need = sheet.querySelector(".pub-foot-need");
    const syncApprove = () => {
      const wantA3 = !!sheet.querySelector("#pub-do-a365")?.checked;
      const wantKk = !!sheet.querySelector("#pub-do-kodik")?.checked;
      const wantPost = !!sheet.querySelector("#pub-do-post")?.checked;
      const needAgain = wantPost && post?.dup && !sheet.querySelector("#pub-post-again")?.checked;
      const needKkAgain = wantKk && kk?.dup && !sheet.querySelector("#pub-kk-again")?.checked;
      const bad = [];
      if (kkForm) for (const [k, [ok, text]] of Object.entries(KODIK_RULES)) {
        const input = kkForm.elements[k];
        const fail = wantKk && !ok(input.value.trim());
        input.classList.toggle("is-bad", fail);
        input.setAttribute("aria-invalid", String(fail));
        if (fail) bad.push(text);
        if (fail && input.closest("details")) input.closest("details").open = true;
      }
      need.textContent = bad.length ? `Проверьте для Kodik: ${bad.join(", ")}` : needAgain ? "Серия уже есть в канале: отметьте повторную публикацию"
        : needKkAgain ? "Серия уже была в Kodik: отметьте повторную отправку" : "";
      approveBtn.disabled = !data.has_final || (!wantA3 && !wantKk && !wantPost) || bad.length > 0 || needAgain || needKkAgain;
    };
    const wirePost = () => {
      sheet.querySelectorAll("#pub-do-post, #pub-post-again").forEach(x => x.addEventListener("change", syncApprove));
      sheet.querySelector("#pub-post-edit")?.addEventListener("click", () => openChannelPostSheet(null, {
        publicId: r.public_id, reviewing: true, onClose: async () => {
          const box = sheet.querySelector("#pub-post-sec");
          if (!box) return;
          try { post = await apiGet(`/report/${r.public_id}/post-draft`); } catch (err) { toast(err.message, "error"); return; }
          box.innerHTML = postInner();
          wirePost();
          syncApprove();
        },
      }));
    };
    wirePost();
    kkForm?.addEventListener("input", syncApprove);
    kkForm?.addEventListener("submit", ev => ev.preventDefault());
    syncApprove();
    loadAvatars(sheet);
    sheet.querySelector(".pub-poster-sm img")?.addEventListener("error", ev => ev.target.parentElement.remove(), { once: true });
    const video = sheet.querySelector(".pub-video video");
    if (video) {
      const err = sheet.querySelector(".pub-video-err");
      const open = () => { err.hidden = true; video.src = mediaUrl(videoPath, { view: 1 }); };
      video.addEventListener("error", () => { err.hidden = false; });
      sheet.querySelector("[data-pub-video-retry]").addEventListener("click", async () => {
        await forceMediaToken()?.catch?.(() => { });
        open();
      });
      open();
    }
    sheet.querySelector("#pub-do-a365")?.addEventListener("change", syncApprove);
    sheet.querySelector("#pub-do-kodik")?.addEventListener("change", syncApprove);
    sheet.querySelector("#pub-kk-again")?.addEventListener("change", syncApprove);

    sheet.querySelector("#pub-rev-reject").addEventListener("click", async ev => {
      const btn = ev.currentTarget;
      const reason = await askRejectReason(`${r.public_id} · ${r.title || ""}`);
      if (reason === null) return;
      btn.disabled = true;
      try {
        await apiPost(`/publish-requests/${r.id}/reject`, { reason });
        toast("Заявка отклонена.", "info");
        notifyChanged();
        await loadList();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    });

    approveBtn.addEventListener("click", async () => {
      const doA3 = !!sheet.querySelector("#pub-do-a365")?.checked;
      const doKk = !!sheet.querySelector("#pub-do-kodik")?.checked;
      const doPost = !!sheet.querySelector("#pub-do-post")?.checked;
      if (!doA3 && !doKk && !doPost) return;
      let fields = null;
      if (doKk) {
        const form = sheet.querySelector("#pub-kk-form");
        fields = Object.fromEntries([...form.elements].filter(x => x.name).map(x => [x.name, x.value.trim()]));
      }
      approveBtn.disabled = true;
      approveBtn.textContent = "Отправляю…";
      try {
        await apiPost(`/publish-requests/${r.id}/approve`, {
          a365: doA3,
          kodik: doKk,
          fields,
          post: doPost,
          post_rev: post?.rev || "",
          post_again: !!sheet.querySelector("#pub-post-again")?.checked,
          again: !!sheet.querySelector("#pub-kk-again")?.checked,
          comment: sheet.querySelector("#pub-rev-comment")?.value.trim() || "",
        });
        toast(`Заявка одобрена: ${[doPost ? "Telegram" : "", doKk ? "Kodik" : "", doA3 ? "Anime 365" : ""].filter(Boolean).join(", ")}.`, "success");
        notifyChanged();
        await loadList();
      } catch (err) {
        toast(err.message, "error");
        approveBtn.textContent = "Одобрить и отправить";
        syncApprove();
      }
    });
  }

  await loadList();
}

export async function openSubmitPublishSheet(publicId, label = "") {
  return new Promise(resolve => {
    const overlay = openSheet(`
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${IC.upload}</span>
          <div class="ta-head-txt">
            <h2>Заявка на заливку</h2>
            <p>${esc(label || publicId)}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>
      </div>
      <div class="ta-body">
        <p class="pub-hint">Выберите площадки, куда нужно выложить собранный финал. Заявка уйдёт админам и владельцу на проверку, без их одобрения видео не опубликуется. Пока заявка ждёт, финал можно пересобрать или залить заново: на проверку пойдёт тот файл, что лежит в финале.</p>
        <div class="pub-pick-file" data-pub-final><span class="pub-pick-file-ic">${IC.film}</span><div><b>Ищу финал серии…</b><small>&nbsp;</small></div></div>
        <div class="pub-pick-grid">
          ${can("posts.manage") ? `<label class="pub-pick-card"><input type="checkbox" id="ps-post" disabled><span><b>Пост в Telegram</b><small id="ps-post-note">Собираю по прошлой серии…</small></span></label>` : ""}
          <label class="pub-pick-card"><input type="checkbox" id="ps-kodik" checked><span><b>Kodik</b><small>Отправка через конвертер</small></span></label>
          <label class="pub-pick-card"><input type="checkbox" id="ps-a365" checked><span><b>Anime 365</b><small>Заливка нашей озвучки</small></span></label>
        </div>
        <label class="field-label" for="ps-note" style="margin-top:12px;">Комментарий для проверки (необязательно)</label>
        <input class="ta-input" id="ps-note" maxlength="300" placeholder="Например: поправил тайминг на 14:20" autocomplete="off">
      </div>
      <div class="ta-foot">
        <button type="button" class="btn ghost" data-close>Отмена</button>
        <button type="button" class="btn primary" id="ps-send">Отправить на проверку</button>
      </div>
    `);
    overlay.classList.add("ta-overlay");
    overlay.querySelector(".sheet").classList.add("ta-sheet", "adm-sub-sheet");
    let settled = false;
    const done = ok => { if (settled) return; settled = true; dismissSheet(overlay); resolve(ok); };
    overlay.addEventListener("sheet-dismissed", () => done(false));
    overlay.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => done(false)));

    const kk = overlay.querySelector("#ps-kodik");
    const a3 = overlay.querySelector("#ps-a365");
    const send = overlay.querySelector("#ps-send");
    const tg = overlay.querySelector("#ps-post");
    const sync = () => { send.disabled = !kk.checked && !a3.checked && !tg?.checked; };
    const fileBox = overlay.querySelector("[data-pub-final]");
    const loadFinal = async () => {
      const [name, facts] = fileBox.querySelectorAll("b, small");
      let d;
      try {
        d = await apiGet(`/report/${publicId}/publish-request`);
      } catch (err) {
        name.textContent = "Не удалось узнать, какой файл уйдёт";
        facts.textContent = err.message;
        return;
      }
      const f = d.final;
      name.textContent = f?.name || d.filename || "Финала пока нет";
      name.title = name.textContent;
      if (!f) { facts.textContent = d.has_final ? "Последний собранный финал" : "Сначала соберите серию"; return; }
      facts.textContent = [f.version > 1 && `версия ${f.version}`, f.size && fmtBytes(f.size), [f.by_id ? personName(f.by_id, f.by) : f.by, f.at && relTime(f.at)].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
      if (f.count > 1) facts.after(Object.assign(document.createElement("small"), { textContent: `Сборок финала ${f.count}, уйдёт последняя` }));
      if (!PLAYABLE.test(f.name)) return;
      const show = Object.assign(document.createElement("button"), { type: "button", className: "btn ghost sm", textContent: "Посмотреть" });
      fileBox.append(show);
      show.addEventListener("click", () => {
        const open = fileBox.nextElementSibling.matches(".pub-video");
        if (open) fileBox.nextElementSibling.remove();
        else {
          const box = Object.assign(document.createElement("div"), { className: "pub-video" });
          const video = Object.assign(document.createElement("video"), { controls: true, playsInline: true, preload: "metadata", src: mediaUrl(`/report/${publicId}/files/${f.db_id}/download`, { view: 1 }) });
          video.addEventListener("error", () => { if (video.isConnected) { box.remove(); show.textContent = "Посмотреть"; toast("Видео не открылось: сервер ещё достаёт файл или его формат здесь не играет.", "error"); } });
          box.append(video);
          fileBox.after(box);
        }
        show.textContent = open ? "Посмотреть" : "Скрыть";
      });
    };
    loadFinal();
    const loadPost = async () => {
      const note = overlay.querySelector("#ps-post-note");
      try {
        const p = await apiPost(`/report/${publicId}/post-draft`, {});
        tg.disabled = p.published || p.blocked.length > 0;
        tg.checked = !tg.disabled && !p.dup;
        note.innerHTML = `${p.published ? "Уже вышел в канал" : p.checks.length ? `${p.checks.length} ${plural(p.checks.length, "замечание", "замечания", "замечаний")}` : "Готов, замечаний нет"} · <button type="button" class="cp-link">посмотреть</button>`;
        note.querySelector("button").addEventListener("click", ev => {
          ev.preventDefault();
          openChannelPostSheet(null, { publicId, reviewing: true, onClose: loadPost });
        });
      } catch (err) {
        note.textContent = err.message;
      }
      sync();
    };
    if (tg) { tg.addEventListener("change", sync); loadPost(); }
    kk.addEventListener("change", sync);
    a3.addEventListener("change", sync);

    send.addEventListener("click", async () => {
      send.disabled = true;
      send.textContent = "Отправляю…";
      try {
        await apiPost(`/report/${publicId}/publish-request`, {
          kodik: kk.checked,
          a365: a3.checked,
          post: !!tg?.checked,
          note: overlay.querySelector("#ps-note").value.trim(),
        });
        toast("Заявка отправлена админам и владельцу на проверку.", "success");
        notifyChanged();
        done(true);
      } catch (err) {
        toast(err.message, "error");
        send.disabled = false;
        send.textContent = "Отправить на проверку";
      }
    });
  });
}

export async function renderReportPublishStrip(slot, publicId, label = "", { data: ready = null, now = null, onChange = null } = {}) {
  if (!slot || !canRequestPublish()) return;
  const refresh = () => (onChange ? onChange() : renderReportPublishStrip(slot, publicId, label));
  let data = ready;
  if (!data) {
    try {
      data = await apiGet(`/report/${publicId}/publish-request`);
    } catch (_) {
      return;
    }
  }
  if (!slot.isConnected) return;
  const r = data.request;
  if (!r && !data.has_final) {
    slot.innerHTML = "";
    return;
  }
  if (!r) {
    slot.innerHTML = `
      <div class="rd-pub-strip">
        <div class="rd-pub-left">
          <span class="rd-pub-ic">${IC.upload}</span>
          <div><b>Пост, Kodik и Anime 365</b><small>Финал готов. Кнопка ничего не публикует: заявка уйдёт админу, до его проверки финал можно заменить</small></div>
        </div>
        <button type="button" class="btn ghost sm" data-rd-pub-new>Отправить на проверку</button>
      </div>`;
    slot.querySelector("[data-rd-pub-new]").addEventListener("click", async () => {
      if (await openSubmitPublishSheet(publicId, label)) refresh();
    });
    return;
  }

  const live = liveLine(r);
  const sub = r.status === "pending"
    ? `От ${esc(r.requested_by_name)} · ${esc(relTime(r.created_at))}${r.note ? ` · «${esc(r.note)}»` : ""}`
    : r.status === "approved"
      ? `${r.reviewed_by_name ? `Одобрил(а) ${esc(r.reviewed_by_name)}` : "Одобрено"}${live ? ` · ${esc(live)}` : ""}${r.review_note ? ` · «${esc(r.review_note)}»` : ""}`
      : `${r.reviewed_by_name ? `Отклонил(а) ${esc(r.reviewed_by_name)}` : "Отклонено"}${r.review_note ? ` · ${esc(r.review_note)}` : ""}`;

  slot.innerHTML = `
    <div class="rd-pub-strip is-${esc(r.status)}${now?.rejected ? " slim" : ""}">
      <div class="rd-pub-left">
        <span class="rd-pub-ic">${IC.upload}</span>
        <div>
          <div class="rd-pub-row"><b>Заявка на заливку</b>${platformPills(r)}${statusPill(r)}</div>
          ${now?.rejected ? "" : `<small>${sub}</small>`}
        </div>
      </div>
      <div class="rd-pub-acts${now?.act?.click === "[data-rd-pub-new]" ? " rd-dup" : ""}">
        ${r.status === "pending" && isPublishReviewer() ? `<button type="button" class="btn primary sm" data-rd-pub-review>Проверить заявку</button>` : ""}
        ${r.status !== "pending" && data.has_final && canRequestPublish() ? `<button type="button" class="btn ghost sm" data-rd-pub-new>Повторить заявку</button>` : ""}
      </div>
    </div>`;

  slot.querySelector("[data-rd-pub-review]")?.addEventListener("click", async () => {
    await openPublishRequestsSheet(r.id);
    if (slot.isConnected) refresh();
  });
  slot.querySelector("[data-rd-pub-new]")?.addEventListener("click", async () => {
    if (await openSubmitPublishSheet(publicId, label)) refresh();
  });
}
