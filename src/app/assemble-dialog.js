
import { apiGet, apiPost, apiUpload, openSheet, dismissSheet, toast, mediaUrl } from "./api.js";
import { esc, plural } from "./utils.js";
import { can } from "./state.js";
import { getLocalVideo } from "./local-video.js";
import { localRenderSupport, prepareLocalRender, describeTools } from "./local-render.js";
import { isFinalFile } from "./report-overview-core.js";
import { enhanceSelects } from "./fancy-select.js";
import { loadWatermark } from "./watermark-editor.js";
import { still } from "./motion.js";

const LAST_PROFILE_KEY = "project-assemble-profile";
const LAST_WHERE_KEY = "project-assemble-where";
const TITLE_MEMORY_KEY = "project-assemble-title:";
const AD_IC = {
  film: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 5v14M17 5v14M3 10h4M3 14h4M17 10h4M17 14h4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  video: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>`,
  sub: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 11h4M13 11h4M7 15h6M15 15h2"/></svg>`,
  audio: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>`,
  img: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>`,
  cpu: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>`,
  sliders: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>`,
  send: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>`,
  play: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5.5 11 6.5-11 6.5z"/></svg>`,
  drop: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5s6 6.4 6 10.8a6 6 0 0 1-12 0C6 9.9 12 3.5 12 3.5Z"/><path d="M9.2 15a3 3 0 0 0 2.5 2.6"/></svg>`,
  clip: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m20 11.5-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.800 17a1.6 1.6 0 0 1-2.3-2.3l7.5-7.5"/></svg>`,
  load: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M8 11l4 4 4-4M4 19h16"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>`,
};
const fmtSize = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} ГБ` : n >= 1048576 ? `${Math.round(n / 1048576)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const namePattern = name => String(name || "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
const shortName = (s, n = 36) => { s = String(s || ""); return s.length > n ? `${s.slice(0, n - 13)}…${s.slice(-12)}` : s; };
function readTitleMemory(titleId) {
  if (!titleId) return null;
  try { return JSON.parse(localStorage.getItem(TITLE_MEMORY_KEY + titleId) || "null"); } catch (_) { return null; }
}
function writeTitleMemory(titleId, memo) {
  if (!titleId) return;
  try { localStorage.setItem(TITLE_MEMORY_KEY + titleId, JSON.stringify(memo)); } catch (_) { }
}
function stemTemplate(stem, episode) {
  if (!stem || !episode) return null;
  const runs = [...stem.matchAll(/\d+/g)].filter(m => Number(m[0]) === episode);
  const hit = runs[runs.length - 1];
  return hit ? { pre: stem.slice(0, hit.index), post: stem.slice(hit.index + hit[0].length), pad: hit[0].length } : null;
}
function defaultProfile(profiles) {
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST_PROFILE_KEY) || "null"); } catch (_) { }
  const byName = last && profiles.find(p => p.name === last.name);
  if (byName) return byName.index;
  const own = profiles.find(p => /^свой профиль/i.test(String(p.name || "")));
  return (own || profiles[0] || {}).index;
}
function rememberProfile(p) {
  try { if (p) localStorage.setItem(LAST_PROFILE_KEY, JSON.stringify({ name: p.name })); } catch (_) { }
}

const SOUND_ROLE_RE = /звук|тайм|свед/i;
const SIGNS_RE = /надпис|sign/i;
const LAYERS = [["logo", "Логотип"], ["intro", "Интро"], ["audio", "Звук"], ["sub", "Субтитры"], ["video", "Видео"]];
function stackHtml(art) {
  const face = {
    video: art ? `<span style="background-image:url('${esc(art)}')"></span>` : "",
    sub: "<u></u><u></u>",
    audio: [40, 75, 55, 95, 60, 85, 45, 70, 35].map(h => `<u style="height:${h}%"></u>`).join(""),
    intro: AD_IC.film,
    logo: AD_IC.drop,
  };
  return `<section class="ad-card ad-side-card ad-stack">
      <div class="ad-iso" aria-hidden="true">${LAYERS.map(([k], i) => `<i class="ad-lay ${k}" data-lay="${k}" style="--z:${LAYERS.length - 1 - i}">${face[k]}</i>`).join("")}</div>
      <div class="ad-layers">${LAYERS.map(([k, t]) => `<button type="button" data-lay="${k}"><small>${t}</small><b></b></button>`).join("")}</div>
    </section>`;
}
function paintStack(box, layers) {
  for (const [k] of LAYERS) {
    const { text, state } = layers[k];
    const row = box.querySelector(`button[data-lay="${k}"]`);
    row.querySelector("b").textContent = text;
    row.title = text;
    for (const el of box.querySelectorAll(`[data-lay="${k}"]`)) for (const c of ["on", "bad"]) el.classList.toggle(c, state === c);
  }
}
function wireStack(box, titleId, hasLogo) {
  const hot = e => {
    const k = e.type === "pointerover" ? e.target.closest("[data-lay]")?.dataset.lay : "";
    box.querySelectorAll("[data-lay]").forEach(x => x.classList.toggle("hot", !!k && x.dataset.lay === k));
  };
  box.addEventListener("pointerover", hot);
  box.addEventListener("pointerleave", hot);
  if (!hasLogo) return;
  loadWatermark(titleId || 0).then(async wm => (wm.has || !titleId ? { wm, id: titleId || 0 } : { wm: await loadWatermark(0), id: 0 })).then(({ wm, id }) => {
    const lay = box.querySelector(".ad-lay.logo");
    if (!wm.has || !lay) return;
    const img = new Image();
    img.alt = "";
    img.onload = () => {
      const right = wm.x == null ? /r$/.test(wm.corner) : wm.x > .5, low = wm.y == null ? /^b/.test(wm.corner) : wm.y > .5;
      img.style.cssText = `${right ? "right" : "left"}:6%;${low ? "bottom" : "top"}:8%`;
      lay.replaceChildren(img);
    };
    img.src = mediaUrl(`/titles/${id}/watermark/image`, { v: Date.now() });
  }).catch(() => {});
}

export async function openAssembleDialog(publicId, ctx = {}) {
  const overlay = openSheet(`
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${AD_IC.film}</span>
        <div class="ta-head-txt">
          <h2>Собрать финал</h2>
          <p>${esc(ctx.label || publicId)}</p>
        </div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${AD_IC.close}</button>
    </div>
    <div class="ta-body"><div class="no-assignee">Загружаю файлы отчёта…</div></div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ad-sheet");
  sheet.querySelector("[data-close]")?.addEventListener("click", () => dismissSheet(overlay));
  let opts, reportFiles;
  try {
    [opts, reportFiles] = await Promise.all([
      apiGet(`/report/${publicId}/assemble-options`),
      apiGet(`/report/${publicId}/files`).then(r => r.files || []).catch(() => []),
    ]);
  } catch (e) {
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main"><span class="ta-head-ic">${AD_IC.film}</span><div class="ta-head-txt"><h2>Собрать финал</h2><p>${esc(ctx.label || publicId)}</p></div></div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${AD_IC.close}</button>
      </div>
      <div class="ta-body"><div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div></div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
    return false;
  }

  const localVideo = getLocalVideo(publicId);
  const hasLocalVideo = !!localVideo && localVideo.state !== "lost";
  if (hasLocalVideo && opts.missing) opts.missing = opts.missing.filter(m => !/видео/i.test(m));

  const fileById = new Map(reportFiles.map(f => [f.id, f]));
  const rolesByTg = new Map();
  for (const s of ctx.pipeline || []) {
    if (!s.telegram_id || !s.role) continue;
    const list = rolesByTg.get(String(s.telegram_id)) || [];
    if (!list.includes(s.role)) list.push(s.role);
    rolesByTg.set(String(s.telegram_id), list);
  }
  const byOf = id => (fileById.get(id) || {}).uploaded_by || null;
  const fileMeta = (id, lead = []) => {
    const f = fileById.get(id) || {};
    const by = f.uploaded_by;
    const roles = by ? rolesByTg.get(String(by.telegram_id)) || [] : [];
    return [...lead, f.version > 1 ? `v${f.version}` : "", by && by.name, roles.join(", "), f.file_size ? fmtSize(f.file_size) : ""].filter(Boolean).join(" · ");
  };
  const sizeOf = id => (fileById.get(id) || {}).file_size || 0;
  const videos = opts.videos.map(v => ({ ...v, final: isFinalFile(fileById.get(v.id) || { file_name: v.name }) }));
  const longest = Math.max(0, ...videos.filter(v => !v.final).map(v => sizeOf(v.id)));
  videos.forEach(v => { v.clip = !v.final && (/(^|[^a-zа-яё])(intro|интро|trailer|трейлер)([^a-zа-яё]|$)/i.test(v.name) || (sizeOf(v.id) > 0 && sizeOf(v.id) < longest * .15)); });
  const rank = v => (v.final ? 2 : v.clip ? 1 : 0);
  const videoList = [...videos].sort((a, b) => rank(a) - rank(b));
  const videoPick = hasLocalVideo ? "local" : String((videoList[0] || {}).id || "");

  const episode = Number(ctx.episode) || null;
  const memo = readTitleMemory(ctx.titleId);
  const restored = [];
  let subPick = opts.subs.length ? String(opts.subs[0].id) : "0";
  if (memo && memo.sub && opts.subs.length) {
    const hit = memo.sub === "none" ? "0" : (opts.subs.find(s => namePattern(s.name) === memo.sub) || {}).id;
    if (hit != null) { subPick = String(hit); restored.push("субтитры"); }
  }
  const audioPick = new Set();
  for (const t of (memo && Array.isArray(memo.tracks) ? memo.tracks : [])) {
    let hits = opts.audios.filter(a => namePattern(a.name) === t.pattern).slice(-1);
    if (!hits.length && t.by) hits = opts.audios.filter(a => String((byOf(a.id) || {}).telegram_id || "") === String(t.by)).slice(-1);
    hits.forEach(a => audioPick.add(a.id));
  }
  if (audioPick.size) restored.push("дорожки");
  const personOf = id => String((byOf(id) || {}).telegram_id || "");
  const isSound = id => (rolesByTg.get(personOf(id)) || []).some(r => SOUND_ROLE_RE.test(r));
  const rawBy = videoList.length && !videoList[0].final ? personOf(videoList[0].id) : "";
  const tracks = opts.audios.filter(a => !a.archive);
  const mix = tracks.filter(a => isSound(a.id) && /\.wav$/i.test(a.name)).at(-1) || tracks.filter(a => rawBy && personOf(a.id) === rawBy && /\.wav$/i.test(a.name)).at(-1) || tracks.filter(a => isSound(a.id)).at(-1) || null;
  const afterMix = mix ? tracks.filter(a => a.id > mix.id && personOf(a.id) !== personOf(mix.id)) : [];
  if (mix && !audioPick.size) audioPick.add(mix.id);
  const signs = opts.subs.find(f => SIGNS_RE.test(f.name));
  if (mix && !restored.includes("субтитры")) subPick = signs ? String(signs.id) : "0";
  const lastFinal = reportFiles.filter(isFinalFile).sort((a, b) => b.id - a.id)[0];
  let stemPick = "";
  if (lastFinal) stemPick = String(lastFinal.file_name || "").replace(/\.[^.]+$/, "");
  else if (memo && memo.stem && episode) {
    stemPick = `${memo.stem.pre}${String(episode).padStart(memo.stem.pad, "0")}${memo.stem.post}`;
    restored.push("имя файла");
  }
  const people = opts.people || [];
  const toPick = new Set((memo && Array.isArray(memo.send_to) ? memo.send_to : []).map(String).filter(id => people.some(p => String(p.telegram_id) === id)));
  if (toPick.size) restored.push("кому прислать");

  return new Promise(resolve => {
    let mode = memo && memo.mode === "mix" && audioPick.size ? "mix" : "replace";
    let where = "server";
    let coverImage = null;
    const finish = started => { resolve(started); dismissSheet(overlay); };
    overlay.addEventListener("sheet-dismissed", () => resolve(false));

    if (opts.missing && opts.missing.length) {
      const nameList = (list, none) => (list.length ? `${shortName(list[0].name, 30)}${list.length > 1 ? ` и ещё ${list.length - 1}` : ""}` : none);
      sheet.classList.add("adm-sub-sheet", "ad-wait");
      sheet.innerHTML = `
        <div class="ta-head">
          <div class="ta-head-main"><span class="ta-head-ic">${AD_IC.film}</span><div class="ta-head-txt"><h2>Собрать финал</h2><p>${esc(ctx.label || publicId)}</p></div></div>
          <button type="button" class="ta-close" data-close aria-label="Закрыть">${AD_IC.close}</button>
        </div>
        <div class="ta-body">
          ${stackHtml(ctx.art)}
          <p class="ad-wait-t">Осталось добавить видео серии, остальные слои возьму из отчёта.</p>
        </div>
        <div class="ta-foot ad-foot"><button type="button" class="btn ghost" data-close>Закрыть</button><div class="ad-foot-acts">
          ${ctx.nyaa ? `<button type="button" class="btn ad-btn-ic" id="ad-get-nyaa">${AD_IC.load}<span>Скачать с Nyaa</span></button>` : ""}
          ${ctx.attach ? `<button type="button" class="btn primary ad-btn-ic" id="ad-get-file">${AD_IC.clip}<span>Прикрепить видео</span></button>` : ""}
        </div></div>`;
      const box = sheet.querySelector(".ad-stack");
      paintStack(box, {
        video: { text: "не прикреплено", state: "bad" },
        sub: { text: nameList(opts.subs, "без субтитров"), state: opts.subs.length ? "on" : "" },
        audio: { text: mix ? shortName(mix.name, 30) : nameList(opts.audios, "из видео"), state: opts.audios.length ? "on" : "" },
        intro: { text: opts.intro ? shortName(opts.intro, 30) : "нет", state: opts.intro ? "on" : "" },
        logo: { text: opts.watermark ? shortName(opts.watermark, 30) : "нет", state: opts.watermark ? "on" : "" },
      });
      wireStack(box, ctx.titleId, !!opts.watermark);
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => finish(false)));
      sheet.querySelector("#ad-get-nyaa")?.addEventListener("click", () => { finish(false); ctx.nyaa(); });
      sheet.querySelector("#ad-get-file")?.addEventListener("click", () => { finish(false); ctx.attach(); });
      return;
    }

    const metaSpan = text => (text ? `<span class="ad-meta">${esc(text)}</span>` : "");
    const pillTag = (text, tone = "") => `<span class="ad-pill${tone ? ` ${tone}` : ""}">${esc(text)}</span>`;
    const localRow = () => {
      if (!hasLocalVideo) return "";
      const pct = Math.round((localVideo.progress || 0) * 100);
      const meta = localVideo.state === "downloading" ? `качается: ${pct}%, сборка подождёт` : "на этом компьютере, на сервер не загружается";
      return `<label class="ad-item ad-pick"><input type="radio" name="ad-video" value="local" checked>
          <span class="ad-item-body"><span class="ad-item-top"><b>${esc(localVideo.name)}</b>${pillTag("локально", "is-acc")}</span>${metaSpan(meta)}</span></label>`;
    };
    const videoCount = videoList.length + (hasLocalVideo ? 1 : 0);
    const videoPicker = () => `
      <section class="ad-card">
        <div class="ad-card-head">
          <span class="ad-sec-ic">${AD_IC.video}</span>
          <div class="ad-sec-txt"><b>Видео</b><small>Исходник серии; готовые финалы прошлых сборок внизу</small></div>
          <span class="ad-cnt">${videoCount}</span>
        </div>
        <div class="ad-list">${localRow()}${videoList.map(f => `
          <label class="ad-item ad-pick"><input type="radio" name="ad-video" value="${f.id}"${String(f.id) === videoPick ? " checked" : ""}>
            <span class="ad-item-body">
              <span class="ad-item-top"><b>${esc(f.name)}</b>${f.final ? pillTag("готовый финал", "is-warn") : f.clip ? pillTag("похоже на интро") : ""}</span>
              ${metaSpan(fileMeta(f.id))}
            </span></label>`).join("")}</div>
        <div class="bc-warn ad-warn" id="ad-final-warn" hidden>Это готовый финал прошлой сборки: всё, что в него уже вшито (субтитры, интро, логотип), ляжет второй раз. Для пересборки выберите исходное видео${videoList.some(f => !f.final) ? " выше" : " (прикрепите его к отчёту)"}.</div>
      </section>`;

    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${AD_IC.film}</span>
          <div class="ta-head-txt">
            <h2>Собрать финал</h2>
            <p>${esc(ctx.label || publicId)}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${AD_IC.close}</button>
      </div>
      <div class="ad-grid">
        <div class="ad-main">
          ${restored.length ? `<div class="ad-memo-bar"><span class="ad-memo-ic">${AD_IC.spark}</span><span>Восстановил выбор из прошлой сборки тайтла: <b>${esc(restored.join(", "))}</b>. Проверьте перед запуском.</span></div>` : ""}
          ${videoPicker()}
          <section class="ad-card">
            <div class="ad-card-head">
              <span class="ad-sec-ic">${AD_IC.sub}</span>
              <div class="ad-sec-txt"><b>Субтитры</b><small>Вшиваются в картинку, будут видны на любом плеере</small></div>
              <span class="ad-cnt">${opts.subs.length}</span>
            </div>
            <div class="ad-list">
              ${opts.subs.map(f => `
              <label class="ad-item ad-pick"><input type="radio" name="ad-sub" value="${f.id}"${String(f.id) === subPick ? " checked" : ""}>
                <span class="ad-item-body">
                  <span class="ad-item-top"><b>${esc(f.name)}</b>${SIGNS_RE.test(f.name) ? pillTag("только надписи", "is-acc") : ""}${f.id < 0 ? pillTag("из равок") : ""}</span>
                  ${f.id < 0 ? "" : metaSpan(fileMeta(f.id))}
                </span></label>`).join("")}
              <label class="ad-item ad-pick"><input type="radio" name="ad-sub" value="0"${subPick === "0" ? " checked" : ""}>
                <span class="ad-item-body"><span class="ad-item-top"><b>Без субтитров</b></span><span class="ad-meta">${opts.subs.length ? "собрать видео без субтитров" : "файла субтитров в отчёте нет, видео будет без них"}</span></span></label>
            </div>
            <div class="bc-warn ad-warn" id="ad-sub-warn" hidden>${`Выбрана полная роспись: весь текст серии ляжет поверх картинки. Для озвучки обычно берут ${signs ? `«${esc(signs.name)}»` : "«Без субтитров»"}.`}</div>
            <details class="ad-to ad-note">
              <summary><span class="ad-to-sum">Что будет с оригиналом</span></summary>
              <p class="ar-hint">Из mkv всегда убираются его встроенные субтитры, шрифты, главы и названия дорожек, остаётся одна видеодорожка и одна звуковая. Потом в картинку вшиваются выбранные вами субтитры (или ничего, если не выбрали). Субтитры и надписи, которые уже «выжжены» в само изображение оригинала, убрать нельзя.</p>
            </details>
          </section>
          <section class="ad-card">
            <div class="ad-card-head" id="ad-audio-sec">
              <span class="ad-sec-ic">${AD_IC.audio}</span>
              <div class="ad-sec-txt"><b>Дорожки</b><small>${opts.audios.length ? "Отметьте нужные, все отмеченные звучат вместе" : "Своей озвучки в отчёте пока нет"}</small></div>
              ${opts.audios.length > 1 ? `<button type="button" class="btn ghost sm ad-all-btn" id="ad-audio-all">Отметить все</button>` : ""}
              <span class="ad-cnt">${opts.audios.length}</span>
            </div>
            ${opts.audios.length ? `
            <div class="ad-list">${(mix ? [mix, ...opts.audios.filter(a => a !== mix)] : opts.audios).map(a => `
              <label class="ad-item ad-pick"><input type="checkbox" data-ad-audio="${a.id}"${audioPick.has(a.id) ? " checked" : ""}>
                <span class="ad-item-body">
                  <span class="ad-item-top"><b>${esc(a.name)}</b>${a.archive ? pillTag("архив", "is-acc") : mix && a.id === mix.id ? pillTag("готовый микс", "is-acc") : ""}</span>
                  ${metaSpan(fileMeta(a.id, [a.archive ? "возьму все звуковые файлы внутри" : ""]))}
                </span></label>`).join("")}</div>
            <div class="ar-seg ad-mode-seg" id="ad-mode"${audioPick.size ? "" : " hidden"}>
              <button type="button" data-v="replace"${mode === "replace" ? ' class="on"' : ""}>Заменить оригинал<small>слышна только озвучка</small></button>
              <button type="button" data-v="mix"${mode === "mix" ? ' class="on"' : ""}>Смешать с оригиналом<small>оба звука вместе</small></button>
            </div>
            <div class="bc-warn ad-warn" id="ad-audio-warn" hidden></div>` : `<p class="ar-hint ad-empty-hint">Звук останется из видео. Чтобы заменить его, прикрепите к отчёту WAV, MP3 или архив с дорожками в разделе «Файлы».</p>`}
          </section>
          <section class="ad-card">
            <div class="ad-card-head">
              <span class="ad-sec-ic">${AD_IC.img}</span>
              <div class="ad-sec-txt"><b>Склейка в начале видео</b><small>Карточка с титрами студии; её кадр станет превью в Telegram</small></div>
            </div>
            <div class="ar-fields ad-cover-row" id="ad-cover-img">
              <button type="button" class="btn sm" id="ad-cover-pick">Выбрать картинку…</button>
              <button type="button" class="btn ghost sm" id="ad-cover-clear" hidden>Убрать</button>
              <span class="ar-hint u-m0" id="ad-cover-name">не выбрана (без склейки)</span>
              <img id="ad-cover-thumb" alt="" hidden class="ad-cover-thumb">
            </div>
            <div class="ar-fields ad-splice-row" id="ad-splice-opts" hidden>
              <label class="ar-hint ad-splice-sec">Показывать
                <input class="field-input u-mw80" id="ad-splice-sec" type="number" min="1" max="30" step="1" value="4"> сек.</label>
              ${opts.intro ? `<select class="field-input u-mw260" id="ad-splice-pos"><option value="start">В самом начале, до интро</option><option value="after_intro">После интро</option></select>` : ""}
            </div>
          </section>
        </div>
        <aside class="ad-side">
          ${stackHtml(ctx.art)}
          <section class="ad-card ad-side-card">
            <div class="ad-card-head">
              <span class="ad-sec-ic">${AD_IC.cpu}</span>
              <div class="ad-sec-txt"><b>Где собирать</b><small>У себя быстрее на видеокарте</small></div>
            </div>
            <div class="ar-seg ad-where-seg" id="ad-where">
              <button type="button" class="on" data-where="server">На сервере</button>
              <button type="button" data-where="local" id="ad-where-local" disabled title="Проверяю видеокарту…">У себя (видеокарта)</button>
            </div>
            <p class="ar-hint ad-where-hint" id="ad-where-hint"></p>
            <p class="ar-hint" id="ad-tools-status" hidden></p>
            <label class="ad-item ad-pick ad-up-raw" id="ad-up-raw-row" hidden><input type="checkbox" id="ad-up-raw">
              <span class="ad-item-body"><b>Загрузить и равку в отчёт</b><span class="ad-meta">исходник с ПК уйдёт на сервер отдельным файлом</span></span></label>
          </section>
          <div class="ad-pub-box" id="ad-pub-box" hidden>
            <div class="ad-pub-head">
              <b>Отправка на площадки</b>
              <span class="ad-pub-badge">с проверкой</span>
            </div>
            <div class="ad-pub-checks">
              <label class="ad-pub-opt"><input type="checkbox" id="ad-pub-kodik"><span>Kodik</span></label>
              <label class="ad-pub-opt"><input type="checkbox" id="ad-pub-a365"><span>Anime 365</span></label>
            </div>
            <input class="field-input ad-pub-note" id="ad-pub-note" maxlength="300" placeholder="Комментарий админу (необязательно)" autocomplete="off" hidden>
            <p class="ar-hint ad-pub-hint">После рендера уйдёт заявка админу и владельцу. Без одобрения видео на площадки не попадёт.</p>
          </div>
          <section class="ad-card ad-side-card">
            <div class="ad-card-head">
              <span class="ad-sec-ic">${AD_IC.sliders}</span>
              <div class="ad-sec-txt"><b>Качество и файл</b><small>Профиль кодирования и имя результата</small></div>
              <button type="button" class="pf-link ad-label-link" id="ad-prof-edit">настроить</button>
            </div>
            <select class="field-input" id="ad-profile">${opts.profiles.map(p => `<option value="${p.index}"${p.index === defaultProfile(opts.profiles) ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
            <p class="ar-hint ad-prof-desc" id="ad-profile-desc"></p>
            <div class="ad-est" id="ad-est"><span>Считаю примерный размер…</span></div>
            <label class="ad-field-lbl" for="ad-file-name">Название файла</label>
            <input class="field-input" id="ad-file-name" maxlength="80" placeholder="${esc(publicId)}" value="${esc(stemPick)}" autocomplete="off">
            <p class="ar-hint ad-name-hint" id="ad-file-name-hint"></p>
          </section>
          <details class="ad-to ad-side-to">
            <summary><span class="ad-to-lbl">Кому ещё прислать</span><span class="ad-to-sum" id="ad-to-sum">только мне</span></summary>
            <p class="ar-hint u-my6">Готовое видео всегда ложится в отчёт и приходит вам; отметьте, кому ещё прислать в личку.</p>
            <div class="ad-list" id="ad-recipients">
              ${people.map(p => `<label class="ad-item ad-pick"><input type="checkbox" data-ad-to="${p.telegram_id}" data-ad-name="${esc(p.name)}"${toPick.has(String(p.telegram_id)) ? " checked" : ""}><span class="ad-item-body"><b>${esc(p.name)}</b></span></label>`).join("") || `<p class="ar-hint u-mt6">Других участников нет.</p>`}
            </div>
          </details>
        </aside>
      </div>
      <div class="ta-foot ad-foot">
        <p class="ar-hint ad-sum" id="ad-sum"></p>
        <div class="ad-foot-acts">
          <button type="button" class="btn ghost" data-close>Отмена</button>
          ${can("posts.manage") ? `<button type="button" class="btn ad-btn-ic" id="ad-start-post" title="Соберёт видео и откроет редактор поста для канала, сразу ничего не публикуется">${AD_IC.send}<span>Собрать и пост</span></button>` : ""}
          <button type="button" class="btn primary ad-btn-ic" id="ad-start">${AD_IC.play}<span>Собрать финал</span></button>
        </div>
      </div>`;

    const profileSel = sheet.querySelector("#ad-profile");
    enhanceSelects(sheet, "#ad-profile");
    const syncProfileLabel = () => { profileSel.value = profileSel.value; };
    const selVideo = () => { const c = sheet.querySelector('input[name="ad-video"]:checked'); return c ? c.value : ""; };
    const selSub = () => { const c = sheet.querySelector('input[name="ad-sub"]:checked'); return c ? c.value : "0"; };
    const audioBoxes = [...sheet.querySelectorAll("[data-ad-audio]")];
    const nameInput = sheet.querySelector("#ad-file-name");
    const nameHint = sheet.querySelector("#ad-file-name-hint");
    const cleanStem = raw => String(raw || "").replace(/[\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/^[ .]+|[ .]+$/g, "").slice(0, 80);
    const outName = () => {
      const p = opts.profiles.find(x => String(x.index) === profileSel.value);
      return `${cleanStem(nameInput.value) || publicId}.${/mkv/i.test(p && p.desc || "") ? "mkv" : "mp4"}`;
    };
    const sumEl = sheet.querySelector("#ad-sum");
    const stackBox = sheet.querySelector(".ad-stack");
    wireStack(stackBox, ctx.titleId, !!opts.watermark);
    const SPOT = { video: "ad-video", sub: "ad-sub", audio: "ad-audio-sec", intro: "ad-cover-img", logo: "" };
    stackBox.addEventListener("click", e => {
      const k = e.target.closest("button[data-lay]")?.dataset.lay;
      const card = k && (sheet.querySelector(`input[name="${SPOT[k]}"]`) || sheet.querySelector(`#${SPOT[k] || "none"}`))?.closest(".ad-card");
      if (!card) return;
      card.scrollIntoView({ block: "start", behavior: still() ? "auto" : "smooth" });
      if (!still()) card.animate([{ borderColor: "rgb(var(--fire-rgb))" }, { borderColor: "transparent" }], { duration: 1200, easing: "ease-out" });
    });
    const pressStack = async () => {
      if (still() || !stackBox.isConnected) return;
      stackBox.classList.add("press");
      await new Promise(r => setTimeout(r, 460));
    };
    const paintSum = () => {
      const v = selVideo();
      const video = v === "local" ? localVideo && localVideo.name : (videoList.find(f => String(f.id) === v) || {}).name;
      const sub = (opts.subs.find(f => String(f.id) === selSub()) || {}).name;
      const picked = audioBoxes.filter(c => c.checked).map(c => opts.audios.find(a => a.id === Number(c.dataset.adAudio)));
      const n = picked.length;
      paintStack(stackBox, {
        video: { text: video || "видео", state: "on" },
        sub: { text: sub || "без субтитров", state: sub ? "on" : "" },
        audio: { text: n ? `${n === 1 ? picked[0].name : `${n} ${plural(n, "дорожка", "дорожки", "дорожек")}`}${mode === "mix" ? " + оригинал" : ""}` : "из видео", state: n ? "on" : "" },
        intro: { text: [opts.intro, coverImage ? "склейка" : ""].filter(Boolean).join(" + ") || "нет", state: opts.intro || coverImage ? "on" : "" },
        logo: { text: opts.watermark || "нет", state: opts.watermark ? "on" : "" },
      });
      const subWarn = sheet.querySelector("#ad-sub-warn");
      subWarn.hidden = !(sub && n && mode === "replace" && !SIGNS_RE.test(sub) && /рол|роспис/i.test(sub));
      const audioWarn = sheet.querySelector("#ad-audio-warn");
      if (audioWarn) {
        const own = mix && picked.includes(mix);
        const late = own ? [...new Set(afterMix.filter(a => !picked.includes(a)).map(a => (byOf(a.id) || {}).name).filter(Boolean))] : [];
        audioWarn.textContent = own && n > 1 ? `В «${mix.name}» уже сведены все голоса. С отдельными дорожками они прозвучат дважды.`
          : late.length ? `После микса дорожку прислали: ${late.join(", ")}. Проверьте, что звукарь её учёл.` : "";
        audioWarn.hidden = !audioWarn.textContent;
      }
      const pubPlats = [];
      if ((can("publish.request") || can("publish.review")) && where === "local") {
        if (sheet.querySelector("#ad-pub-kodik")?.checked) pubPlats.push("Kodik");
        if (sheet.querySelector("#ad-pub-a365")?.checked) pubPlats.push("Anime 365");
      }
      sumEl.innerHTML = `<span class="ad-sum-out">Получится <b>${esc(outName())}</b></span><span class="ad-sum-tag">${where === "local" ? "у себя" : "на сервере"}</span>${pubPlats.length ? `<span class="ad-sum-tag is-warn">заявка: ${esc(pubPlats.join(" + "))}</span>` : ""}`;
    };
    const paintName = () => {
      const name = outName();
      const type = name.endsWith(".mkv") ? "document" : "video";
      const top = reportFiles.filter(f => f.file_type === type && f.file_name === name).reduce((m, f) => Math.max(m, Number(f.version) || 1), 0);
      nameHint.textContent = top ? `Получится: ${name}. Такой файл в отчёте уже есть (v${top}), сборка ляжет его новой версией v${top + 1}.` : `Получится: ${name}`;
      paintSum();
    };
    nameInput.addEventListener("input", paintName);
    profileSel.addEventListener("change", paintName);
    paintName();
    const finalWarn = sheet.querySelector("#ad-final-warn");
    const syncFinalWarn = () => { finalWarn.hidden = !videoList.some(f => f.final && String(f.id) === selVideo()); };
    syncFinalWarn();
    sheet.querySelectorAll('input[name="ad-video"]').forEach(r => r.addEventListener("change", syncFinalWarn));
    sheet.querySelectorAll('input[name="ad-sub"]').forEach(r => r.addEventListener("change", paintSum));
    const descEl = sheet.querySelector("#ad-profile-desc");
    const refreshDesc = () => { descEl.textContent = (opts.profiles.find(p => String(p.index) === profileSel.value) || {}).desc || ""; };
    profileSel.addEventListener("change", () => { refreshDesc(); paintEstimate(); });
    refreshDesc();

    const estBox = sheet.querySelector("#ad-est");
    const fmtDur = sec => { sec = Math.round(sec || 0); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
    let estimate = null;
    function renderRange(e) {
      const local = typeof where === "string" && where === "local";
      if (local && localInfo.nvenc && estimate && estimate.duration > 0) {
        return { local: true, low: estimate.duration / 14, high: estimate.duration / 7 };
      }
      return e.render_low != null ? { local: false, low: e.render_low, high: e.render_high } : null;
    }
    function paintEstimate() {
      if (!estBox) return;
      if (!estimate) return;
      const e = estimate.estimates.find(x => String(x.index) === profileSel.value);
      const srcInfo = `исходник ${fmtSize(estimate.source_size)} · ${fmtDur(estimate.duration)} · ${estimate.width}×${estimate.height} · ${estimate.video_kbps} кбит/с`;
      if (!e || e.low == null) { estBox.className = "ad-est"; estBox.innerHTML = `<span>Размер для этого профиля не посчитать.</span><small>${esc(srcInfo)}</small>`; return; }
      estBox.className = `ad-est${e.over_limit ? " bad" : ""}`;
      const mins = x => (x >= 3600 ? `${(x / 3600).toFixed(1)} ч` : `${Math.max(1, Math.round(x / 60))} мин`);
      const range = renderRange(e);
      const renderTxt = range
        ? (range.local ? `Рендер у вас на видеокарте ≈ ${mins(range.low)} – ${mins(range.high)}, плюс скачивание файлов и отправка результата (зависят от интернета).`
          : `Рендер на сервере ≈ ${mins(range.low)} – ${mins(range.high)} (если нужна перекодировка: субтитры, логотип, масштаб).`)
        : "";
      estBox.innerHTML = `<b>≈ ${fmtSize(e.low)} – ${fmtSize(e.high)}</b>
        <span>${renderTxt}</span>
        <span>${e.over_limit ? "Может не поместиться в Telegram (лимит 2 ГБ), выберите профиль полегче." : "Помещается в Telegram (лимит 2 ГБ)."}</span>
        <small>${esc(srcInfo)}. Интро и склейка добавят своё; точность ±30% для режима CRF, ±8% для заданного битрейта.</small>`;
      [...profileSel.options].forEach(o => {
        const x = estimate.estimates.find(y => String(y.index) === o.value);
        const base = (opts.profiles.find(p => String(p.index) === o.value) || {}).name || o.textContent;
        const r = x ? renderRange(x) : null;
        const mid = r ? Math.max(1, Math.round((r.low + r.high) / 2 / 60)) : null;
        o.textContent = x && x.low != null ? `${base} · ≈ ${fmtSize(Math.round((x.low + x.high) / 2))}${mid ? ` · ~${mid} мин` : ""}` : base;
      });
      syncProfileLabel();
    }
    const EST_TRIES = 5;
    let estRun = 0;
    async function loadEstimate() {
      const run = ++estRun;
      const checked = sheet.querySelector('input[name="ad-video"]:checked');
      if (checked && checked.value === "local") {
        estimate = null;
        if (estBox) estBox.innerHTML = `<span>Размер и время рендера посчитаю после скачивания: видео лежит у вас на компьютере, сервер его не видит.</span>`;
        return;
      }
      let lastError = null;
      for (let attempt = 1; attempt <= EST_TRIES; attempt++) {
        if (run !== estRun || !overlay.isConnected) return;
        if (estBox) estBox.innerHTML = `<span>Считаю примерный размер…${attempt > 1 ? ` (попытка ${attempt} из ${EST_TRIES})` : ""}</span>`;
        try {
          const result = await apiGet(`/report/${publicId}/assemble-estimate`, { video: checked ? Number(checked.value) : 0 });
          if (run !== estRun) return;
          estimate = result;
          paintEstimate();
          return;
        } catch (err) {
          lastError = err;
          if (attempt < EST_TRIES) await new Promise(r => setTimeout(r, Math.min(1500 * attempt, 6000)));
        }
      }
      if (run !== estRun) return;
      estimate = null;
      if (estBox) {
        estBox.innerHTML = `<span>Размер оценить не удалось: ${esc((lastError && lastError.message) || "нет ответа")}</span><button type="button" class="btn" data-est-retry>Посчитать снова</button>`;
        estBox.querySelector("[data-est-retry]").addEventListener("click", loadEstimate);
      }
    }
    const onOnline = () => { if (!estimate && overlay.isConnected) loadEstimate(); };
    window.addEventListener("online", onOnline);
    overlay.addEventListener("sheet-dismissed", () => window.removeEventListener("online", onOnline));
    sheet.querySelectorAll('input[name="ad-video"]').forEach(r => r.addEventListener("change", loadEstimate));
    loadEstimate();

    const modeBox = sheet.querySelector("#ad-mode");
    const allBtn = sheet.querySelector("#ad-audio-all");
    const syncMode = () => {
      if (modeBox) modeBox.hidden = !audioBoxes.some(c => c.checked);
      if (allBtn) allBtn.textContent = audioBoxes.every(c => c.checked) ? "Снять все" : "Отметить все";
    };
    audioBoxes.forEach(c => c.addEventListener("change", syncMode));
    syncMode();
    modeBox?.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
      mode = b.dataset.v;
      modeBox.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
      paintSum();
    }));
    allBtn?.addEventListener("click", () => {
      const on = !audioBoxes.every(c => c.checked);
      audioBoxes.forEach(c => { c.checked = on; });
      syncMode();
      syncWhere();
    });

    sheet.querySelector("#ad-cover-pick").addEventListener("click", () => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/png,image/jpeg,image/webp";
      input.addEventListener("change", async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        const label = sheet.querySelector("#ad-cover-name");
        label.textContent = "Загружаю…";
        try {
          const up = await apiUpload("/assemble/cover", file, {});
          coverImage = { file_id: up.file_id, name: up.name };
          label.textContent = up.name || file.name;
          const img = sheet.querySelector("#ad-cover-thumb");
          const blobUrl = /^image\/(png|jpeg|webp)$/.test(file.type) ? URL.createObjectURL(file) : "";
          if (blobUrl.startsWith("blob:")) { img.src = blobUrl; img.hidden = false; } else img.hidden = true;
          sheet.querySelector("#ad-cover-clear").hidden = false;
          sheet.querySelector("#ad-splice-opts").hidden = false;
          if (typeof syncWhere === "function") syncWhere();
        } catch (e) {
          coverImage = null;
          label.textContent = "не выбрана (без склейки)";
          toast(`Не удалось загрузить картинку: ${e.message}`, "error");
        }
      });
      input.click();
    });

    sheet.querySelector("#ad-cover-clear").addEventListener("click", () => {
      coverImage = null;
      sheet.querySelector("#ad-cover-name").textContent = "не выбрана (без склейки)";
      sheet.querySelector("#ad-cover-thumb").hidden = true;
      sheet.querySelector("#ad-cover-clear").hidden = true;
      sheet.querySelector("#ad-splice-opts").hidden = true;
      if (typeof syncWhere === "function") syncWhere();
    });
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => finish(false)));
    const toSum = sheet.querySelector("#ad-to-sum");
    const paintTo = () => {
      const names = [...sheet.querySelectorAll("[data-ad-to]:checked")].map(c => c.dataset.adName);
      toSum.textContent = names.length ? `мне и ${names.length > 2 ? `ещё ${names.length}` : names.join(", ")}` : "только мне";
    };
    sheet.querySelectorAll("[data-ad-to]").forEach(c => c.addEventListener("change", paintTo));
    paintTo();

    sheet.querySelector("#ad-prof-edit").addEventListener("click", () => {
      document.getElementById("open-settings")?.click();
      setTimeout(() => {
        const settings = [...document.querySelectorAll(".overlay")].pop();
        settings?.querySelector('[data-st-go="st-assemble"]')?.click();
        if (!settings || settings === overlay) return;
        new MutationObserver((_m, obs) => {
          if (settings.isConnected) return;
          obs.disconnect();
          refreshProfiles();
        }).observe(document.body, { childList: true });
      }, 150);
    });
    async function refreshProfiles() {
      try {
        const fresh = await apiGet(`/report/${publicId}/assemble-options`);
        if (!overlay.isConnected || !fresh.profiles) return;
        const keep = profileSel.value;
        opts.profiles = fresh.profiles;
        profileSel.innerHTML = opts.profiles.map(p => `<option value="${p.index}">${esc(p.name)}</option>`).join("");
        profileSel.value = opts.profiles.some(p => String(p.index) === keep) ? keep : String(defaultProfile(opts.profiles));
        refreshDesc(); paintName(); paintEstimate();
      } catch (_) { }
    }

    let wherePicked = false;
    const savedWhere = (() => { try { return localStorage.getItem(LAST_WHERE_KEY); } catch (_) { return null; } })();
    let localInfo = { ok: false, nvenc: false, pending: true };
    const whereHint = sheet.querySelector("#ad-where-hint");
    const localBtn = sheet.querySelector("#ad-where-local");
    const canPubReq = can("publish.request") || can("publish.review");
    const pubBox = sheet.querySelector("#ad-pub-box");
    const pubKodik = sheet.querySelector("#ad-pub-kodik");
    const pubA365 = sheet.querySelector("#ad-pub-a365");
    const pubNote = sheet.querySelector("#ad-pub-note");
    const syncPublish = () => {
      if (pubBox) pubBox.hidden = !canPubReq || where !== "local";
      if (pubNote) pubNote.hidden = !canPubReq || where !== "local" || (!pubKodik?.checked && !pubA365?.checked);
      paintSum();
    };
    pubKodik?.addEventListener("change", syncPublish);
    pubA365?.addEventListener("change", syncPublish);
    const syncWhere = () => {
      const mustLocal = selVideo() === "local";
      const serverBtn = sheet.querySelector('#ad-where [data-where="server"]');
      sheet.querySelector("#ad-up-raw-row").hidden = !mustLocal;
      localBtn.disabled = !localInfo.ok;
      serverBtn.disabled = mustLocal;
      if (mustLocal) where = "local";
      else if (where === "local" && localBtn.disabled) where = "server";
      sheet.querySelectorAll("#ad-where button").forEach(b => b.classList.toggle("on", b.dataset.where === where));
      const cantStart = where === "local" && !localInfo.ok;
      sheet.querySelectorAll("#ad-start, #ad-start-post").forEach(b => { b.disabled = cantStart; });
      paintEstimate();
      whereHint.textContent = localInfo.pending ? "Проверяю, можно ли собрать у себя…"
        : mustLocal && !localInfo.ok ? "Видео лежит на вашем компьютере, поэтому собрать можно только у себя, а ffmpeg или кодировщик не нашёлся. Детали строкой ниже."
        : mustLocal ? `Видео возьмётся с этого компьютера${localVideo && localVideo.state === "downloading" ? " (когда докачается, приложение подождёт)" : ""}; на сервер оно не загружается. Рендер пойдёт на ${localInfo.nvenc ? "видеокарте NVIDIA" : "процессоре"}, готовый файл уйдёт в Telegram и в отчёт.`
        : !localInfo.ok ? "Сборка у себя недоступна: не нашёлся ffmpeg или рабочий кодировщик (нужна видеокарта NVIDIA). Детали строкой ниже."
        : where === "local" ? `Рендер пойдёт на этом компьютере (${localInfo.nvenc ? "видеокарта NVIDIA, NVENC" : "процессор"}). Всё то же, что на сервере: интро, склейка, озвучка, логотип. Файлы скачаются с сервера, готовое видео бот отправит в Telegram и прикрепит к отчёту.`
        : "Рендер пойдёт на сервере (2 ядра процессора).";
      syncPublish();
    };
    sheet.querySelectorAll("#ad-where button").forEach(b => b.addEventListener("click", () => { if (!b.disabled) { where = b.dataset.where; wherePicked = true; syncWhere(); } }));
    sheet.querySelectorAll("[data-ad-audio]").forEach(c => c.addEventListener("change", syncWhere));
    sheet.querySelectorAll('input[name="ad-video"]').forEach(r => r.addEventListener("change", syncWhere));
    syncWhere();
    const toolsLine = sheet.querySelector("#ad-tools-status");
    const checkTools = (force = false) => {
      toolsLine.textContent = "Проверяю ffmpeg и видеокарту…";
      toolsLine.hidden = !force;
      localInfo = { ok: false, nvenc: false, pending: true };
      syncWhere();
      const onProgress = p => { toolsLine.hidden = false; toolsLine.textContent = p.label || "Скачиваю ffmpeg…"; };
      const run = force ? prepareLocalRender(onProgress, true).then(st => ({ status: st, ok: !!st.ffmpeg_ok && !!(st.nvenc_h264 || st.nvenc_h265 || st.soft_h264 || st.soft_h265), nvenc: !!(st.nvenc_h264 || st.nvenc_h265) }))
        : localRenderSupport(onProgress);
      run.then(info => {
        localInfo = info;
        if (!wherePicked && info.ok) where = savedWhere === "server" ? "server" : savedWhere === "local" || info.nvenc ? "local" : "server";
        localBtn.title = info.ok ? describeTools(info.status) : "Не найден рабочий кодировщик";
        toolsLine.textContent = describeTools(info.status);
        toolsLine.hidden = info.ok;
        if (!info.ok) {
          const retry = document.createElement("button");
          retry.type = "button"; retry.className = "btn"; retry.style.marginLeft = "8px"; retry.textContent = "Проверить снова";
          retry.addEventListener("click", () => checkTools(true));
          toolsLine.appendChild(retry);
        }
        syncWhere();
      });
    };
    checkTools();

    const rememberTitle = () => {
      const sub = opts.subs.find(f => String(f.id) === selSub());
      writeTitleMemory(ctx.titleId, {
        sub: opts.subs.length ? (sub ? namePattern(sub.name) : "none") : (memo && memo.sub) || null,
        tracks: opts.audios.length
          ? audioBoxes.filter(c => c.checked).map(c => {
            const id = Number(c.dataset.adAudio);
            return { pattern: namePattern((opts.audios.find(a => a.id === id) || {}).name), by: (byOf(id) || {}).telegram_id || null };
          })
          : (memo && memo.tracks) || [],
        mode: opts.audios.length ? mode : (memo && memo.mode) || "replace",
        stem: stemTemplate(cleanStem(nameInput.value), episode) || (memo && memo.stem) || null,
        send_to: [...sheet.querySelectorAll("[data-ad-to]:checked")].map(c => Number(c.dataset.adTo)),
      });
    };

    const startBtns = () => sheet.querySelectorAll("#ad-start, #ad-start-post");
    const start = async (withPost) => {
      if (where === "local" && !localInfo.ok) return;
      startBtns().forEach(b => { b.disabled = true; });
      rememberProfile(opts.profiles.find(p => String(p.index) === profileSel.value));
      rememberTitle();
      if (selVideo() !== "local") { try { localStorage.setItem(LAST_WHERE_KEY, where); } catch (_) { } }
      try {
        const body = {
          post: withPost,
          file_name: nameInput.value.trim(),
          splice: coverImage ? {
            image: coverImage.file_id,
            seconds: Number(sheet.querySelector("#ad-splice-sec").value || 4),
            position: sheet.querySelector("#ad-splice-pos") ? sheet.querySelector("#ad-splice-pos").value : "start",
          } : null,
          video: selVideo() === "local" ? "local" : Number(selVideo()),
          sub: Number(selSub()) || null,
          inscription: null,
          audios: audioBoxes.filter(c => c.checked).map(c => Number(c.dataset.adAudio)),
          mode,
          profile: Number(profileSel.value),
          send_to: [...sheet.querySelectorAll("[data-ad-to]:checked")].map(c => Number(c.dataset.adTo)),
        };
        if (where === "local") {
          if (selVideo() === "local" && sheet.querySelector("#ad-up-raw").checked) body.upload_raw = true;
          if (canPubReq && (pubKodik?.checked || pubA365?.checked)) {
            body.publish = {
              kodik: !!pubKodik?.checked,
              a365: !!pubA365?.checked,
              note: (pubNote?.value || "").trim(),
            };
          }
          await pressStack();
          finish({ local: true, selection: body, post: withPost });
          return;
        }
        await apiPost(`/report/${publicId}/assemble/start`, body);
        await pressStack();
        finish(withPost ? "post" : "final");
      } catch (err) {
        toast(`Не удалось запустить: ${err.message}`, "error");
        startBtns().forEach(b => { b.disabled = false; });
      }
    };
    sheet.querySelector("#ad-start").addEventListener("click", () => start(false));
    sheet.querySelector("#ad-start-post")?.addEventListener("click", () => start(true));
  });
}
