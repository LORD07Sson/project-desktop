import { $, esc, plural } from "./utils.js";
import { apiGet, apiPost, openSheet, dismissSheet, toast, mediaUrl } from "./api.js";
import { openExternal } from "./tauri.js";
import { getLocalVideo, pickLocalVideo } from "./local-video.js";
import { attachLocalRenderCard, runLocalRender } from "./local-render.js";
import { posterSrc } from "./reports.js";

const LAST_PROFILE_KEY = "project-assemble-profile";
const SEEN_KEY = "project-post-check-seen";
const SIGNS = /надпис|sign/i;
const GROUPS = [
  ["fix", "Можно собрать заново", "Голос стоит на своих местах, менять нужно только картинку."],
  ["need", "Нужен оригинал", "Частота неверная, но в отчёте нет видео для сверки. Выберите оригинал у себя, и бот сверит звук."],
  ["fast", "Голос изменён", "Здесь ускорили или замедлили сам звук. Новая картинка этого не исправит, поэтому сборки нет."],
  ["unsure", "Собирать не стоит", "Частота неверная, но звук или реплики не сошлись с оригиналом."],
  ["done", "Собрано заново", "Посмотрите готовое видео, и бот поставит его в тот же пост."],
  ["replaced", "Заменено", "Новое видео уже в посте."],
];
const IC = {
  file: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h4l2 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/></svg>`,
  film: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7.5 5v14M16.5 5v14M3 12h18"/></svg>`,
  voice: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`,
};

let data = null;
let showOk = false;
let showHidden = false;
let opened = new Set();
let timer = null;

const num = n => String(Math.round(n * 1000) / 1000).replace(".", ",");
const groupOf = it => (it.state === "slow" ? "fast" : it.state);
const isProblem = it => !it.hidden && GROUPS.some(([key]) => key === groupOf(it));
const textOf = it => (it.state === "done" ? `Серия собрана в ${num(it.want || 23.976)} кадра. Посмотрите видео перед заменой.` : it.state === "replaced" ? "Бот поменял видео в посте, подпись осталась прежней." : it.text);
const nameOf = it => `${it.title}${it.episode != null ? `, серия ${it.episode}` : ""}`;

function reelHtml(it) {
  if (!it.fps || !it.want || it.fps - it.want < 0.5 || groupOf(it) === "fast") return "";
  const extra = Math.max(1, Math.round(it.fps - it.want));
  const every = Math.max(2, Math.round(it.fps / extra));
  const cells = Array.from({ length: 15 }, (_, i) => `<i${(i + 1) % every === 0 ? " class=\"dup\"" : ""}></i>`).join("");
  return `<div class="pch-reel" title="Лишний кадр повторяет соседний, из-за этого движение дёргается">${cells}<span>каждый ${every}-й кадр повторён</span></div>`;
}

function checksHtml(it) {
  const row = c => {
    const tone = c.ok === true ? "ok" : c.ok === false ? "bad" : "skip";
    return `<li class="${tone}"><i aria-hidden="true"></i><span>${esc(c.name)}</span><em>${esc(c.text)}</em></li>`;
  };
  return `<details class="pch-checks" data-pc-checks="${it.id}"${opened.has(it.id) ? " open" : ""}>
    <summary>${it.checks.length} ${plural(it.checks.length, "проверка", "проверки", "проверок")}</summary>
    <ul>${it.checks.map(row).join("")}</ul>
  </details>`;
}

function actionsHtml(it) {
  const main = it.state === "fix" || it.state === "need"
    ? it.public_id ? `<button type="button" class="btn primary sm" data-pc-render="${it.id}">Перерендерить</button>` : ""
    : it.state === "done" ? `<button type="button" class="btn primary sm" data-pc-preview="${it.id}">Посмотреть и заменить</button><button type="button" class="btn ghost sm" data-pc-render="${it.id}">Собрать ещё раз</button>` : "";
  return `${main}
    ${it.link ? `<button type="button" class="btn ghost sm" data-pc-open="${esc(it.link)}">Открыть пост</button>` : ""}
    <button type="button" class="btn ghost sm" data-pc-again="${it.id}" title="Бот скачает пост и пройдёт все проверки ещё раз">Проверить снова</button>
    <button type="button" class="btn ghost sm" data-pc-hide="${it.id}" data-on="${it.hidden ? "" : "1"}">${it.hidden ? "Вернуть" : "Скрыть"}</button>`;
}

function cardHtml(it) {
  const poster = posterSrc(it.poster);
  const rates = it.fps ? `<span class="pch-rate"><b>${num(it.fps)}</b><svg viewBox="0 0 24 12" aria-hidden="true"><path d="M2 6h18m-4-4 4 4-4 4"/></svg><b>${num(it.want || 23.976)}</b> к/с</span>` : "";
  return `<article class="pch-card is-${groupOf(it)}" data-pc="${it.id}">
    <div class="pch-poster">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy">` : `<span>${esc(String(it.title || "?").slice(0, 1))}</span>`}</div>
    <div class="pch-main">
      <div class="pch-top"><div class="pch-name">${esc(nameOf(it))}</div>${rates}</div>
      <p>${esc(textOf(it))}</p>
      ${reelHtml(it)}
      <div class="pch-acts">${actionsHtml(it)}</div>
      ${it.state === "need" && !it.public_id ? `<p class="pch-hint">У поста нет отчёта в «Работе». Заведите отчёт этой серии и нажмите «Проверить снова».</p>` : ""}
      ${checksHtml(it)}
      <div class="rd-main pch-run"></div>
    </div>
  </article>`;
}

const rowHtml = it => `<li><span>${esc(nameOf(it))}</span><em>${it.fps ? `${num(it.fps)} к/с` : esc(it.text || "")}</em>
  ${it.hidden ? `<button type="button" class="pf-link" data-pc-hide="${it.id}" data-on="">вернуть</button>` : ""}</li>`;

function bodyHtml() {
  const items = data.items || [];
  const problems = items.filter(isProblem);
  const fine = items.filter(it => it.state === "ok");
  const failed = items.filter(it => it.state === "error" && !it.hidden);
  const hidden = items.filter(it => it.hidden && it.state !== "ok");
  const total = items.length + (data.waiting || 0);
  const can = problems.filter(it => it.state === "fix").length;
  const open = problems.filter(it => it.state !== "done" && it.state !== "replaced");
  const lead = open.length
    ? `${open.length} ${plural(open.length, "серия вышла", "серии вышли", "серий вышли")} не с той частотой кадров${can === open.length ? ". Собрать заново на этом компьютере можно " + (can === 1 ? "её" : "все") : can ? `. Собрать заново на этом компьютере можно ${can}` : ""}.`
    : items.length ? "Все проверенные серии идут с частотой оригинала." : "Бот ещё не дошёл до первой серии.";
  return `
    <div class="pch-head">
      <div><div class="pch-title" role="heading" aria-level="2">Проверка постов</div><p>${lead}</p></div>
      <dl><div><dt>Проверено</dt><dd>${items.length} из ${total}</dd></div><div><dt>В порядке</dt><dd>${fine.length}</dd></div></dl>
    </div>
    ${data.waiting ? `<div class="pch-wait"><i style="width:${Math.round((items.length / Math.max(1, total)) * 100)}%"></i><span>Ждут проверки: ${data.waiting}. Новый пост бот проверяет через 10–15 минут после публикации</span></div>` : ""}
    ${GROUPS.map(([key, title, hint]) => {
      const list = problems.filter(it => groupOf(it) === key);
      return list.length ? `<section class="pch-group"><div class="pch-gname">${title} <i>${list.length}</i></div><p>${hint}</p>${list.map(cardHtml).join("")}</section>` : "";
    }).join("")}
    ${fine.length ? `<details class="pch-fine" data-pc-fold="ok"${showOk ? " open" : ""}><summary>В порядке <i>${fine.length}</i></summary><ul>${fine.map(rowHtml).join("")}</ul></details>` : ""}
    ${failed.length ? `<details class="pch-fine"><summary>Не удалось прочитать <i>${failed.length}</i></summary><ul>${failed.map(rowHtml).join("")}</ul></details>` : ""}
    ${hidden.length ? `<details class="pch-fine" data-pc-fold="hidden"${showHidden ? " open" : ""}><summary>Скрытые <i>${hidden.length}</i></summary><ul>${hidden.map(rowHtml).join("")}</ul></details>` : ""}`;
}

function paint() {
  const host = $("#post-check-body");
  if (!host || !data) return;
  host.innerHTML = bodyHtml();
  wire(host);
  for (const it of data.items) {
    const box = it.public_id && host.querySelector(`[data-pc="${it.id}"]`);
    if (box) attachLocalRenderCard(it.public_id, box);
  }
  paintBadge();
}

function paintBadge() {
  const badge = $("#post-check-count");
  if (!badge) return;
  const n = data ? data.items.filter(it => isProblem(it) && it.state !== "replaced").length : 0;
  badge.textContent = n || "";
}

function wire(host) {
  const itemOf = id => data.items.find(it => String(it.id) === String(id));
  host.querySelectorAll("[data-pc-open]").forEach(b => b.addEventListener("click", () => openExternal(b.dataset.pcOpen)));
  host.querySelectorAll("[data-pc-checks]").forEach(d => d.addEventListener("toggle", () => { opened[d.open ? "add" : "delete"](Number(d.dataset.pcChecks)); }));
  host.querySelector("[data-pc-fold=ok]")?.addEventListener("toggle", e => { showOk = e.target.open; });
  host.querySelector("[data-pc-fold=hidden]")?.addEventListener("toggle", e => { showHidden = e.target.open; });
  host.querySelectorAll("[data-pc-render]").forEach(b => b.addEventListener("click", () => openRender(itemOf(b.dataset.pcRender))));
  host.querySelectorAll("[data-pc-preview]").forEach(b => b.addEventListener("click", () => openPreview(itemOf(b.dataset.pcPreview))));
  host.querySelectorAll("[data-pc-hide], [data-pc-again]").forEach(b => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      if (b.dataset.pcAgain) {
        await apiPost(`/post-rates/${b.dataset.pcAgain}/recheck`, {});
        toast("Пост встал в начало очереди, проверка займёт пару минут.", "success");
      } else await apiPost(`/post-rates/${b.dataset.pcHide}/hide`, { hidden: !!b.dataset.on });
      await loadPostCheck();
    } catch (e) {
      toast(e.message, "error");
      b.disabled = false;
    }
  }));
}

function defaultProfile(profiles) {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST_PROFILE_KEY) || "null"); } catch (_) { }
  return (profiles.find(p => last && p.name === last.name) || profiles.find(p => /^свой/i.test(p.name)) || profiles[0] || {}).index;
}

async function openRender(it) {
  if (!it) return;
  let opts;
  try { opts = await apiGet(`/post-rates/${it.id}/options`); } catch (e) { toast(e.message, "error"); return; }
  const signs = opts.subs.find(s => SIGNS.test(s.name));
  const chosen = defaultProfile(opts.profiles);
  const overlay = openSheet(`
    <button type="button" class="ta-close pch-x" data-close aria-label="Закрыть">${IC.close}</button>
    <div class="pch-title" role="heading" aria-level="2">Перерендерить серию</div>
    <p class="pch-sub">${esc(nameOf(it))}</p>
    <div class="pch-mix">
      <div class="pch-src"><span>${IC.voice}</span><div><b>Звук</b><em>из поста, скорость и громкость не меняются</em></div></div>
      <div class="pch-src" data-pc-video></div>
    </div>
    <label class="pch-field"><span>Надписи</span><select data-pc-sub><option value="0">Без надписей</option>${opts.subs.map(s => `<option value="${s.id}"${signs && s.id === signs.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    <label class="pch-field"><span>Качество</span><select data-pc-profile>${opts.profiles.map(p => `<option value="${p.index}"${p.index === chosen ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
    ${opts.logo ? `<label class="pch-tick"><input type="checkbox" data-pc-logo checked> Поставить логотип</label>` : ""}
    <p class="pch-hint">Сначала бот сверит звук поста с этим видео. Если они не совпадут, рендер не начнётся. Готовое видео попадёт в отчёт. Вы его посмотрите и решите, менять ли видео в посте.</p>
    <div class="sheet-actions"><button type="button" class="btn primary" data-pc-go>Начать</button></div>`);
  overlay.querySelector(".sheet")?.classList.add("pch-sheet");
  const videoBox = overlay.querySelector("[data-pc-video]");
  const go = overlay.querySelector("[data-pc-go]");
  let source = (opts.videos[0] || {}).id || 0;
  const paintVideo = () => {
    const v = getLocalVideo(opts.public_id);
    const ready = v && v.state === "ready" && v.path;
    const loading = v && v.state === "downloading";
    const small = ready && /(^|\D)(240|360|480|540|576|720)p/i.test(v.name);
    if (!opts.videos.length) source = 0;
    const kept = opts.videos.find(x => x.id === source);
    const size = n => (n ? `, ${(n / 1073741824).toFixed(1).replace(".", ",")} ГБ` : "");
    const pick = opts.videos.length > 1 || (opts.videos.length && ready)
      ? `<select data-pc-source aria-label="Видео">${opts.videos.map(x => `<option value="${x.id}"${x.id === source ? " selected" : ""}>${esc(x.name)}</option>`).join("")}${ready ? `<option value="0"${source ? "" : " selected"}>С этого ПК: ${esc(v.name)}</option>` : ""}</select>` : "";
    const text = kept ? `равка из отчёта${size(kept.size)}` : small ? "нужна равка 1080p, выберите другой файл" : ready ? "файл с этого ПК" : loading ? `качается, ${Math.round((v.progress || 0) * 100)} %`
      : opts.torrent ? "в отчёте пока только торрент" : "в отчёте нет равки 1080p";
    const name = kept ? kept.name : ready || loading ? v.name : "Картинка";
    videoBox.innerHTML = `<span>${IC.film}</span><div>${pick || `<b title="${esc(name)}">${esc(name)}</b>`}<em>${text}</em></div>
      <div class="pch-src-acts">${kept || (ready && !small) ? "" : `<button type="button" class="btn sm" data-pc-nyaa>${IC.search}<span>Скачать в отчёт</span></button>`}
      <button type="button" class="btn ghost sm" data-pc-pick title="Взять оригинал с этого компьютера">${IC.file}<span>Свой файл</span></button></div>`;
    go.disabled = !(kept || (ready && !small) || loading);
    videoBox.querySelector("[data-pc-source]")?.addEventListener("change", e => { source = Number(e.target.value); paintVideo(); });
    videoBox.querySelector("[data-pc-pick]").addEventListener("click", async () => { if (await pickLocalVideo(opts.public_id)) { source = 0; paintVideo(); } });
    videoBox.querySelector("[data-pc-nyaa]")?.addEventListener("click", async () => {
      let query = opts.torrent.replace(/(\.mkv)?( ?\(\d+\))?\.torrent$/i, "").replace(/_/g, " ");
      if (!query) {
        try { query = (await apiGet(`/titles/${it.title_id}/work-plan`)).nyaa_query_default || it.title; } catch (_) { query = it.title; }
        if (it.episode != null) query += ` ${String(it.episode).padStart(2, "0")}`;
        if (!/1080p/i.test(query)) query += " 1080p";
      }
      dismissSheet(overlay);
      const { openNyaaForReport } = await import("./nyaa.js");
      openNyaaForReport(opts.public_id, query);
    });
  };
  const changed = e => { if (!overlay.isConnected) document.removeEventListener("local-video-changed", changed); else if (e.detail.publicId === opts.public_id) paintVideo(); };
  document.addEventListener("local-video-changed", changed);
  paintVideo();
  overlay.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  go.addEventListener("click", () => {
    const profile = Number(overlay.querySelector("[data-pc-profile]").value);
    const picked = opts.profiles.find(p => p.index === profile);
    try { if (picked) localStorage.setItem(LAST_PROFILE_KEY, JSON.stringify({ name: picked.name })); } catch (_) { }
    const selection = {
      video: source ? "report" : "local", source, post_fix: it.id, sub: Number(overlay.querySelector("[data-pc-sub]").value) || null, profile,
      logo: overlay.querySelector("[data-pc-logo]")?.checked !== false,
    };
    dismissSheet(overlay);
    const box = $("#post-check-body")?.querySelector(`[data-pc="${it.id}"]`);
    if (box) runLocalRender(opts.public_id, selection, box, () => { loadPostCheck(); openPreview(it); }).then(ok => { if (!ok) loadPostCheck(); });
  });
}

const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

async function openPreview(it) {
  if (!it) return;
  const overlay = openSheet(`<button type="button" class="ta-close pch-x" data-close aria-label="Закрыть">${IC.close}</button>
    <div class="pch-title" role="heading" aria-level="2">Готовое видео</div>
    <p class="pch-sub">${esc(nameOf(it))}</p>
    <div data-pc-view><div class="no-assignee">Достаю видео и превью поста…</div></div>`, "wide");
  overlay.querySelector(".sheet")?.classList.add("pch-sheet", "pch-wide");
  overlay.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  const view = overlay.querySelector("[data-pc-view]");
  let p;
  const ask = async () => {
    try { p = await apiGet(`/post-rates/${it.id}/preview`); } catch (e) { view.innerHTML = `<div class="bc-warn">${esc(e.message)}</div>`; return; }
    if (!overlay.isConnected) return;
    if (p.ready) paintView();
    else {
      view.innerHTML = `<div class="${p.failed ? "bc-warn" : "no-assignee"}">${esc(p.text)}</div>`;
      if (!p.failed) setTimeout(() => { if (overlay.isConnected) ask(); }, 6000);
    }
  };
  const paintView = () => {
    const kept = { cover: "как сейчас в посте", frame: "тот же кадр, но в полном качестве", thumb: "как сейчас в посте", none: "Telegram выберет кадр сам" }[p.cover.kind];
    view.innerHTML = `<div class="pch-view">
      <div class="pch-video"><video controls playsinline preload="metadata"></video></div>
      <div class="pch-side">
        <div class="pch-cover"><b>Превью в посте</b>
          <div class="pch-shot" data-pc-shot>${p.cover.image ? `<img src="${p.cover.image}" alt="Превью поста">` : ""}</div>
          <em data-pc-covertext>${kept}</em>
          <div class="pch-acts"><button type="button" class="btn sm" data-pc-frame>Взять кадр из плеера</button><button type="button" class="btn ghost sm" data-pc-keep hidden>Вернуть прежнее</button></div>
        </div>
        <dl class="pch-facts"><div><dt>Было</dt><dd>${num(p.was_fps)} к/с</dd></div><div><dt>Станет</dt><dd>${num(p.fps)} к/с</dd></div><div><dt>Длина</dt><dd>${clock(p.seconds)}</dd></div></dl>
      </div>
    </div>
    <div class="pch-caption"><b>Подпись останется такой</b><pre>${esc(p.caption)}</pre></div>
    ${p.emoji ? `<div class="bc-warn">В подписи есть премиум-эмодзи. Бот сохранит вместо них обычные.</div>` : ""}
    ${p.problems.map(x => `<div class="bc-warn">${esc(x)}</div>`).join("")}
    <div class="sheet-actions"><button type="button" class="btn ghost" data-pc-later>Не сейчас</button><button type="button" class="btn primary" data-pc-replace${p.problems.length ? " disabled" : ""}>Заменить видео в посте</button></div>`;
    const video = view.querySelector("video");
    video.src = mediaUrl(`/report/${p.public_id}/files/${p.file.id}/download`, { view: 1 });
    if (p.cover.image) video.poster = p.cover.image;
    const shot = view.querySelector("[data-pc-shot]"), text = view.querySelector("[data-pc-covertext]"), keep = view.querySelector("[data-pc-keep]");
    const first = shot.innerHTML;
    let coverAt = null;
    view.querySelector("[data-pc-frame]").addEventListener("click", () => {
      if (video.readyState < 2) { toast("Сначала запустите видео и остановите на нужном кадре.", "info"); return; }
      const canvas = document.createElement("canvas");
      canvas.width = 640; canvas.height = Math.round(640 * video.videoHeight / video.videoWidth);
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      shot.replaceChildren(canvas);
      coverAt = video.currentTime;
      text.textContent = `кадр на ${clock(coverAt)}`;
      keep.hidden = false;
    });
    keep.addEventListener("click", () => { coverAt = null; shot.innerHTML = first; text.textContent = kept; keep.hidden = true; });
    view.querySelector("[data-pc-later]").addEventListener("click", () => dismissSheet(overlay));
    const go = view.querySelector("[data-pc-replace]");
    go.addEventListener("click", async () => {
      go.disabled = true;
      go.textContent = "Меняю видео…";
      try {
        const done = await apiPost(`/post-rates/${it.id}/replace`, { file: p.file.id, cover_at: coverAt });
        toast(done.caption_same ? "Видео в посте заменено, подпись и номер поста прежние." : "Видео заменено, но подпись изменилась. Проверьте пост.", done.caption_same ? "success" : "error");
        dismissSheet(overlay);
        loadPostCheck();
      } catch (e) {
        toast(`Видео не заменено: ${e.message}`, "error");
        go.disabled = false;
        go.textContent = "Заменить видео в посте";
      }
    });
  };
  ask();
}

export async function loadPostCheck() {
  const host = $("#post-check-body");
  if (!host) return false;
  if (!data) host.innerHTML = `<div class="no-assignee">Читаю результаты проверки…</div>`;
  try {
    data = await apiGet("/post-rates");
  } catch (e) {
    host.innerHTML = `<div class="bc-warn">Проверка сейчас недоступна: ${esc(e.message)}</div>`;
    return false;
  }
  paint();
  remember();
  clearTimeout(timer);
  if (data.waiting) timer = setTimeout(() => { if (host.isConnected && !host.hidden && host.offsetParent && !document.querySelector(".overlay")) loadPostCheck(); }, 60000);
  return true;
}

function remember() {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(data.items.filter(isProblem).map(it => it.id))); } catch (_) { }
}

export async function countPostCheck() {
  try { data = await apiGet("/post-rates"); } catch (_) { return []; }
  paintBadge();
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"); } catch (_) { }
  return data.items.filter(it => it.state === "fix" && isProblem(it) && !seen.includes(it.id));
}

export async function offerPostCheck(open) {
  const fresh = await countPostCheck();
  if (!fresh.length) return;
  const text = fresh.length === 1
    ? `«${nameOf(fresh[0])}» вышла в ${num(fresh[0].fps)} кадрах вместо ${num(fresh[0].want)}. Перерендерить?`
    : `${fresh.length} ${plural(fresh.length, "серия вышла", "серии вышли", "серий вышли")} не с той частотой кадров. Перерендерить?`;
  remember();
  toast(text, "info", { label: "Посмотреть", onClick: open });
}
