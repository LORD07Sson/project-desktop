
import { apiGet, apiPost, apiUpload, openSheet, dismissSheet, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { can } from "./state.js";
import { getLocalVideo } from "./local-video.js";
import { localRenderSupport, prepareLocalRender, describeTools } from "./local-render.js";
import { isFinalFile } from "./report-overview-core.js";
import { enhanceSelects } from "./fancy-select.js";

const LAST_PROFILE_KEY = "project-assemble-profile";
const LAST_WHERE_KEY = "project-assemble-where";
const TITLE_MEMORY_KEY = "project-assemble-title:";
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

export async function openAssembleDialog(publicId, ctx = {}) {
  const overlay = openSheet(`<h2>Собрать финал</h2><div class="no-assignee">Загружаю файлы отчёта…</div>`);
  const sheet = overlay.querySelector(".sheet");
  let opts, reportFiles;
  try {
    [opts, reportFiles] = await Promise.all([
      apiGet(`/report/${publicId}/assemble-options`),
      apiGet(`/report/${publicId}/files`).then(r => r.files || []).catch(() => []),
    ]);
  } catch (e) {
    sheet.innerHTML = `<h2>Собрать финал</h2><div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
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
  const videos = opts.videos.map(v => ({ ...v, final: isFinalFile(fileById.get(v.id) || { file_name: v.name }) }));
  const videoList = [...videos.filter(v => !v.final), ...videos.filter(v => v.final)];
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
      sheet.innerHTML = `<h2>Собрать финал</h2><div class="bc-warn">Нельзя собрать: ${esc(opts.missing.join("; "))}.</div>
        <p class="ar-hint">Прикрепите к отчёту видео и файл субтитров (.ass, .ssa или .srt).</p>
        <div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelector("[data-close]").addEventListener("click", () => finish(false));
      return;
    }

    const metaSpan = text => (text ? `<span class="ar-meta">${esc(text)}</span>` : "");
    const localRow = () => {
      if (!hasLocalVideo) return "";
      const pct = Math.round((localVideo.progress || 0) * 100);
      const meta = localVideo.state === "downloading" ? `качается: ${pct}% — сборка подождёт` : "на этом компьютере, на сервер не загружается";
      return `<label class="ar-row ad-pick"><input type="radio" name="ad-video" value="local" checked>
          <b>💻 ${esc(localVideo.name)}</b>${metaSpan(meta)}</label>`;
    };
    const videoPicker = () => `<span class="ar-label">Видео <small>Исходник серии; готовые финалы прошлых сборок внизу</small></span>
      <div class="ar-list">${localRow()}${videoList.map(f => `
        <label class="ar-row ad-pick"><input type="radio" name="ad-video" value="${f.id}"${String(f.id) === videoPick ? " checked" : ""}>
          <b>${esc(f.name)}</b>${metaSpan(fileMeta(f.id, [f.final ? "готовый финал" : ""]))}</label>`).join("")}</div>
      <div class="bc-warn ad-warn" id="ad-final-warn" hidden>Это готовый финал прошлой сборки: всё, что в него уже вшито (субтитры, интро, логотип), ляжет второй раз. Для пересборки выберите исходное видео${videoList.some(f => !f.final) ? " выше" : " — прикрепите его к отчёту"}.</div>`;

    sheet.classList.add("ad-sheet");
    sheet.innerHTML = `
      <h2>Собрать финал${ctx.label ? ` <small class="ad-h-sub">${esc(ctx.label)}</small>` : ""}</h2>
      <div class="ad-grid">
        <div class="ad-main">
          ${restored.length ? `<p class="ar-hint ad-memo">Как в прошлый раз для этого тайтла: ${esc(restored.join(", "))}. Проверьте и поменяйте, если нужно.</p>` : ""}
          ${videoPicker()}
          <span class="ar-label">Субтитры <small>Вшиваются в картинку, будут видны всегда</small></span>
          <div class="ar-list">
            ${opts.subs.map(f => `
            <label class="ar-row ad-pick"><input type="radio" name="ad-sub" value="${f.id}"${String(f.id) === subPick ? " checked" : ""}>
              <b>${esc(f.name)}</b>${metaSpan(f.id < 0 ? "из равок серии" : fileMeta(f.id))}</label>`).join("")}
            <label class="ar-row ad-pick"><input type="radio" name="ad-sub" value="0"${subPick === "0" ? " checked" : ""}><b>Без субтитров</b>
              <span class="ar-meta">${opts.subs.length ? "видео без субтитров" : "файла субтитров в отчёте нет — видео будет без них"}</span></label>
          </div>
          <details class="ad-to ad-note">
            <summary><span class="ad-to-sum">Что будет с оригиналом</span></summary>
            <p class="ar-hint">Из mkv всегда убираются его встроенные субтитры, шрифты, главы и названия дорожек — остаётся одна видеодорожка и одна звуковая. Потом в картинку вшиваются выбранные вами субтитры (или ничего, если не выбрали). Субтитры и надписи, которые уже «выжжены» в само изображение оригинала, убрать нельзя.</p>
          </details>
          ${opts.audios.length ? `
          <span class="ar-label">Дорожки${opts.audios.length > 1 ? `<button type="button" class="pf-link ad-label-link" id="ad-audio-all">отметить все</button>` : ""}<small>Отметьте нужные, звучат вместе</small></span>
          <div class="ar-list">${opts.audios.map(a => `
            <label class="ar-row ad-pick"><input type="checkbox" data-ad-audio="${a.id}"${audioPick.has(a.id) ? " checked" : ""}><b>${a.archive ? "📦 " : ""}${esc(a.name)}</b>${metaSpan(fileMeta(a.id, [a.archive ? "архив — возьму все звуковые файлы внутри" : ""]))}</label>`).join("")}</div>
          <div class="ar-seg" id="ad-mode"${audioPick.size ? "" : " hidden"}>
            <button type="button" data-v="replace"${mode === "replace" ? ' class="on"' : ""}>Заменить оригинал<small>слышна только дорожка</small></button>
            <button type="button" data-v="mix"${mode === "mix" ? ' class="on"' : ""}>Смешать с оригиналом<small>оба звука вместе</small></button>
          </div>` : `<span class="ar-label">Дорожки</span><p class="ar-hint">Своей озвучки в отчёте нет — звук останется из видео. Чтобы заменить его, прикрепите к отчёту WAV, MP3 или архив с дорожками (раздел «Файлы») — они появятся здесь.</p>`}
          <span class="ar-label">Склейка — картинка в начале видео <small>Как карточка с титрами у студии; её кадр станет и превью в Telegram</small></span>
          <div class="ar-fields" id="ad-cover-img">
            <button type="button" class="btn" id="ad-cover-pick">Выбрать картинку…</button>
            <button type="button" class="btn ghost" id="ad-cover-clear" hidden>Убрать</button>
            <span class="ar-hint" id="ad-cover-name" style="margin:0;">не выбрана — без склейки</span>
            <img id="ad-cover-thumb" alt="" hidden style="max-height:72px; border-radius:8px;">
          </div>
          <div class="ar-fields" id="ad-splice-opts" hidden>
            <label class="ar-hint" style="margin:0; display:flex; gap:8px; align-items:center;">Показывать
              <input class="field-input" id="ad-splice-sec" type="number" min="1" max="30" step="1" value="4" style="max-width:80px;"> сек.</label>
            ${opts.intro ? `<select class="field-input" id="ad-splice-pos" style="max-width:260px;"><option value="start">В самом начале, до интро</option><option value="after_intro">После интро</option></select>` : ""}
          </div>
          <p class="ar-hint ad-facts">${opts.intro ? `Интро тайтла: ${esc(opts.intro)}.` : "Интро: нет — соберём без него."} ${opts.watermark ? `Водяной знак: ${esc(opts.watermark)}.` : "Водяной знак: нет."}</p>
        </div>
        <aside class="ad-side">
          <span class="ar-label">Где собирать <small>У себя быстрее: рендер на вашей видеокарте, а не на сервере</small></span>
          <div class="ar-seg" id="ad-where">
            <button type="button" class="on" data-where="server">На сервере</button>
            <button type="button" data-where="local" id="ad-where-local" disabled title="Проверяю видеокарту…">У себя (видеокарта)</button>
          </div>
          <p class="ar-hint" id="ad-where-hint"></p>
          <p class="ar-hint" id="ad-tools-status" hidden></p>
          <label class="ar-row ad-pick ad-up-raw" id="ad-up-raw-row" hidden><input type="checkbox" id="ad-up-raw"><b>Загрузить и равку в отчёт после сборки</b>
            <span class="ar-meta">видео с компьютера уйдёт на сервер отдельным файлом — это долго, зато исходник будет в отчёте</span></label>
          <span class="ar-label">Качество и формат <button type="button" class="pf-link ad-label-link" id="ad-prof-edit">изменить свой профиль</button></span>
          <select class="field-input" id="ad-profile">${opts.profiles.map(p => `<option value="${p.index}"${p.index === defaultProfile(opts.profiles) ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
          <p class="ar-hint" id="ad-profile-desc"></p>
          <div class="ad-est" id="ad-est"><span>Считаю примерный размер…</span></div>
          <span class="ar-label">Название файла <small>Как будет называться готовый видеофайл</small></span>
          <input class="field-input" id="ad-file-name" maxlength="80" placeholder="${esc(publicId)}" value="${esc(stemPick)}" autocomplete="off">
          <p class="ar-hint" id="ad-file-name-hint"></p>
          <details class="ad-to">
            <summary><span class="ar-label" style="display:inline;">Кому ещё прислать</span> <span class="ad-to-sum" id="ad-to-sum">только мне</span></summary>
            <p class="ar-hint" style="margin:6px 0;">Готовое видео всегда ложится в отчёт и приходит вам; отметьте, кому ещё прислать в личку.</p>
            <div class="ar-list" id="ad-recipients">
              ${people.map(p => `<label class="ar-row ad-pick"><input type="checkbox" data-ad-to="${p.telegram_id}" data-ad-name="${esc(p.name)}"${toPick.has(String(p.telegram_id)) ? " checked" : ""}><b>${esc(p.name)}</b></label>`).join("") || `<p class="ar-hint" style="margin:6px 0 0;">Других участников нет.</p>`}
            </div>
          </details>
        </aside>
      </div>
      <div class="sheet-actions">
        <p class="ar-hint ad-sum" id="ad-sum"></p>
        <button class="btn" data-close>Отмена</button>
        ${can("posts.manage") ? `<button class="btn" id="ad-start-post" title="Соберёт видео и откроет редактор поста для канала — сразу ничего не публикуется">📣 Собрать и сделать пост</button>` : ""}
        <button class="btn primary" id="ad-start">🎬 Собрать финал</button>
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
    const paintSum = () => {
      const v = selVideo();
      const video = v === "local" ? localVideo && localVideo.name : (videoList.find(f => String(f.id) === v) || {}).name;
      const sub = (opts.subs.find(f => String(f.id) === selSub()) || {}).name;
      const n = audioBoxes.filter(c => c.checked).length;
      const parts = [esc(shortName(video || "видео")), sub ? esc(shortName(sub)) : "без субтитров",
        n ? `${n} ${plural(n, "дорожка", "дорожки", "дорожек")} ${mode === "mix" ? "вместе с оригиналом" : "вместо оригинала"}` : "звук из видео"];
      if (opts.intro) parts.push("интро");
      if (coverImage) parts.push("склейка");
      if (opts.watermark) parts.push("логотип");
      sumEl.innerHTML = `${parts.join(" + ")} → <b>${esc(outName())}</b>, ${where === "local" ? "у себя" : "на сервере"}`;
    };
    const paintName = () => {
      const name = outName();
      const type = name.endsWith(".mkv") ? "document" : "video";
      const top = reportFiles.filter(f => f.file_type === type && f.file_name === name).reduce((m, f) => Math.max(m, Number(f.version) || 1), 0);
      nameHint.textContent = top ? `Получится: ${name} — такой файл в отчёте уже есть (v${top}), сборка ляжет его новой версией v${top + 1}.` : `Получится: ${name}`;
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
        <span>${e.over_limit ? "Может не поместиться в Telegram (лимит 2 ГБ) — выберите профиль полегче." : "Помещается в Telegram (лимит 2 ГБ)."}</span>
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
      if (allBtn) allBtn.textContent = audioBoxes.every(c => c.checked) ? "снять все" : "отметить все";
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
          label.textContent = "не выбрана — без склейки";
          toast(`Не удалось загрузить картинку: ${e.message}`, "error");
        }
      });
      input.click();
    });

    sheet.querySelector("#ad-cover-clear").addEventListener("click", () => {
      coverImage = null;
      sheet.querySelector("#ad-cover-name").textContent = "не выбрана — без склейки";
      sheet.querySelector("#ad-cover-thumb").hidden = true;
      sheet.querySelector("#ad-cover-clear").hidden = true;
      sheet.querySelector("#ad-splice-opts").hidden = true;
      if (typeof syncWhere === "function") syncWhere();
    });
    sheet.querySelector("[data-close]").addEventListener("click", () => finish(false));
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
        : mustLocal && !localInfo.ok ? "Видео лежит на вашем компьютере, поэтому собрать можно только у себя, а ffmpeg или кодировщик не нашёлся. Детали — строкой ниже."
        : mustLocal ? `Видео возьмётся с этого компьютера${localVideo && localVideo.state === "downloading" ? " — когда докачается (приложение подождёт)" : ""}; на сервер оно не загружается. Рендер пойдёт на ${localInfo.nvenc ? "видеокарте NVIDIA" : "процессоре"}, готовый файл уйдёт в Telegram и в отчёт.`
        : !localInfo.ok ? "Сборка у себя недоступна: не нашёлся ffmpeg или рабочий кодировщик (нужна видеокарта NVIDIA). Детали — строкой ниже."
        : where === "local" ? `Рендер пойдёт на этом компьютере (${localInfo.nvenc ? "видеокарта NVIDIA, NVENC" : "процессор"}). Всё то же, что на сервере: интро, склейка, озвучка, логотип. Файлы скачаются с сервера, готовое видео бот отправит в Telegram и прикрепит к отчёту.`
        : "Рендер пойдёт на сервере (2 ядра процессора).";
      paintSum();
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
          finish({ local: true, selection: body, post: withPost });
          return;
        }
        await apiPost(`/report/${publicId}/assemble/start`, body);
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
