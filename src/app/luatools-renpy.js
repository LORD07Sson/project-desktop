import { invoke } from "./tauri.js";
import { plural } from "./utils.js";
import { toast } from "./api.js";
import { errMsg, esc, withBusy, confirmAction, UI_ICONS } from "./luatools-ui.js";

export const renpyTlProgress = new Map();
export const renpyTlListeners = new Set();

const tlRuns = [];
const tlKeys = new Map();
export function tlStarted(target, name) {
  tlRuns.unshift({ target, name });
  tlRuns.length = Math.min(tlRuns.length, 20);
}
function tlRun(key) {
  if (!tlKeys.has(key)) {
    const run = tlRuns.find(r => r.target.path && key.startsWith(r.target.path.toLowerCase())) || tlRuns.find(r => r.target.appId && ![...tlKeys.values()].includes(r));
    if (run) tlKeys.set(key, run);
  }
  return tlKeys.get(key);
}
export const tlTarget = key => tlRun(key)?.target || { path: key };
export const tlTitle = key => tlRun(key)?.name || key.split(/[\\/]/).filter(p => p && p !== "game").pop() || "Перевод игры";

export function fmtTlEta(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s < 60) return `${s}с`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}м ${r}с`;
  return `${Math.floor(m / 60)}ч ${m % 60}м`;
}

export function parseGlossaryText(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(.+?)\s*(?:->|=>|→|=)\s*(.+)$/);
    if (!m) continue;
    const src = m[1].trim();
    const dst = m[2].trim();
    if (src && dst) out.push({ src, dst });
  }
  return out;
}

export function formatGlossaryText(entries) {
  return (entries || []).map(e => `${e.src} -> ${e.dst}`).join("\n");
}

export async function renderRenpyTlCard(box, appId, sec = null, gameTitle = "") {
  if (!box || !box.isConnected) return;
  let tl;
  let cfg;
  let glossary = [];
  let topWords = [];
  try {
    [tl, cfg, glossary] = await Promise.all([
      invoke("lt_renpy_tl_state", { appId }),
      invoke("lt_renpy_tl_config_get"),
      invoke("lt_renpy_tl_glossary_get"),
    ]);
  } catch { return; }
  if (!box.isConnected) return;
  if (sec) sec.hidden = false;
  let cfgOpen = false;
  let glOpen = false;
  let editOpen = false;
  let editQuery = "";
  let editHits = [];
  let editTimer = null;
  let wordsLoaded = false;
  const loadWords = async () => {
    try { topWords = await invoke("lt_renpy_tl_words", { appId, limit: 60 }); } catch { topWords = []; }
    wordsLoaded = true;
  };
  const runSearch = async (q) => {
    try { editHits = await invoke("lt_renpy_tl_search", { appId, query: q, limit: 30 }); } catch { editHits = []; }
  };
  const drawTl = () => {
    if (!box.isConnected) return;
    const eng = tl.engine || "renpy";
    const isUnity = eng === "unity";
    const isUnreal = eng === "unreal";
    const isGodot = eng === "godot";
    const pct = tl.total ? Math.min(100, Math.round((tl.translated / tl.total) * 100)) : 0;
    const statusLine = tl.running
      ? (tl.phase === "extracting"
        ? `<span class="lt-warn">${isUnity ? "Устанавливаю BepInEx + XUnity.AutoTranslator…" : isUnreal ? "Ищу тексты игры в архивах Unreal…" : isGodot ? "Читаю тексты игры из архива Godot…" : "Читаю английские скрипты игры…"}</span>`
        : tl.phase === "glossary"
          ? `<span class="lt-warn">Ищу имена и термины в текстах игры…</span>`
          : tl.phase === "finalizing"
          ? `<span class="lt-warn">Применяю правки и собираю словарь…</span>`
          : `<span class="lt-warn">Перевожу: ${tl.translated.toLocaleString("ru-RU")} / ${tl.total.toLocaleString("ru-RU")} (${pct}%)</span>`)
      : tl.error
        ? `<span class="lt-err">${esc(tl.error)}</span>`
        : isUnity
          ? (tl.enabled
            ? `<span class="lt-ok">Перевод включён${tl.translated > 0 ? ` · ${tl.translated.toLocaleString("ru-RU")} строк в словаре` : " · переводит на лету при запуске игры"}</span>`
            : (tl.translated > 0 || tl.total > 0 ? `<span class="lt-muted">Перевод выключен${tl.translated > 0 ? ` · ${tl.translated.toLocaleString("ru-RU")} строк` : ""}</span>` : "Не установлен"))
          : tl.total > 0
            ? `<span class="${tl.enabled && tl.translated > 0 ? "lt-ok" : "lt-muted"}">${tl.enabled ? "Перевод включён" : "Перевод выключен"} · ${tl.translated.toLocaleString("ru-RU")} из ${tl.total.toLocaleString("ru-RU")} строк (${pct}%)</span>`
            : "Словарь ещё не создан";
    const metaParts = [];
    if (tl.running && tl.speed > 0.1) metaParts.push(`${Math.round(tl.speed)} строк/с`);
    if (tl.running && tl.eta_sec > 0) metaParts.push(`осталось ~${fmtTlEta(tl.eta_sec)}`);
    if (tl.cached > 0 && tl.running) metaParts.push(`из кэша: ${tl.cached.toLocaleString("ru-RU")}`);
    if (tl.failed > 0) metaParts.push(`ошибок: ${tl.failed}`);
    const startLabel = isUnity
      ? (tl.enabled ? "Обновить и отполировать" : "Установить перевод (EN → RU)")
      : (tl.total > 0 && (tl.translated < tl.total || tl.phase !== "done") ? "Продолжить перевод" : tl.total > 0 ? "Перевести заново" : "Перевести (EN → RU)");
    const descHtml = isUnity
      ? "Ставит BepInEx + XUnity.AutoTranslator в папку игры, переводит интерфейс и диалоги на лету (EN → RU) с кириллическим шрифтом и пост-обработкой словаря." +
        (/IL2CPP/.test(tl.engine_label || "") ? " Игра на IL2CPP: наш плагин сюда не ставится, поэтому перевод идёт только через XUnity, без учёта того, кто говорит, и без подгонки длинных надписей под рамки." : "")
      : isUnreal
        ? "Берёт строки из <code>.locres</code> и собирает патч-пак <code>zzz_pd_translate_P.pak</code>. Если локализации у игры нет, переводит реплики прямо в блюпринтах, таблицах строк и виджетах внутри <code>.utoc/.ucas</code>; оригинал оглавления хранится рядом, и удаление перевода возвращает файлы игры как были."
        : isGodot
          ? "Берёт диалоги, выборы и интерфейс из архива <code>.pck</code> и переводит тем же переводчиком, что и Ren'Py. Если в игре уже есть русский, готовые строки остаются, переводится только то, чего не хватает. Сам архив не меняется."
        : "Читает диалоги, выборы и интерфейс из игры, сохраняет теги <code>{...}</code> и переменные <code>[...]</code>, переводит батчами с общей памятью переводов между играми.";
    const hintHtml = isUnity
      ? `<span><kbd>Alt+0</kbd> панель XUnity · <kbd>Alt+T</kbd> переключить перевод в игре${/IL2CPP/.test(tl.engine_label || "") ? "" : " · <kbd>F8</kbd> читы"}</span>`
      : isUnreal
        ? `<span>Патч-пак подхватывается движком автоматически при запуске игры</span>`
        : isGodot
          ? `<span><kbd>F9</kbd> переключить перевод · правки подхватываются в игре сами</span>`
        : `<span><kbd>F9</kbd> переключить перевод · <kbd>Shift+F9</kbd> обновить словарь</span>`;
    const isActive = tl.enabled && (isUnity || tl.translated > 0);
    const canToggle = !tl.running && (tl.total > 0 || tl.translated > 0 || (isUnity && tl.enabled));
    box.innerHTML = `<div class="lt-mcard${isActive ? " is-active" : ""}">
      <div class="lt-mcard-main">
        <div class="lt-mcard-title"><strong>Перевод (EN → RU)</strong>${tl.engine_label ? `<span class="lt-badge2">${esc(tl.engine_label)}</span>` : ""}${isActive ? '<span class="lt-badge2 is-ok">RU</span>' : ""}</div>
        <p class="lt-mcard-desc">${descHtml}</p>
        <div class="lt-hint-keys">${hintHtml}</div>
        <div class="lt-mcard-status">${statusLine}</div>
        ${tl.running || (tl.total > 0 && tl.translated < tl.total) ? `<div class="lt-tl-bar"><div class="lt-tl-fill" style="width:${pct}%"></div></div>` : ""}
        ${metaParts.length ? `<div class="lt-tl-meta">${metaParts.map(p => `<span>${esc(p)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="lt-row-gap">
        ${tl.running
          ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-cancel">Пауза</button>`
          : `<button class="lt-btn lt-btn-accent" id="lt-tl-start">${startLabel}</button>`}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-toggle">${tl.enabled ? "Выключить" : "Включить"}</button>` : ""}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-edit-btn" title="Найти и поправить любую строку перевода (запоминается в общей базе)">Правка строк</button>` : ""}
        ${!tl.running ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-gl-btn" title="Свой словарь замен, база слов и частые слова игры">Словарь (${((tl.base_dict_size || 0) + glossary.length).toLocaleString("ru-RU")})</button>` : ""}
        ${!tl.running ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-cfg-btn" title="Настройки потоков и стиля">Настройки</button>` : ""}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost lt-btn-dangertext" id="lt-tl-clear" title="Удалить файлы перевода из игры">${UI_ICONS.trash}</button>` : ""}
      </div>
      ${cfgOpen || glOpen || editOpen ? `<div class="lt-mcard-panel">
        ${cfgOpen ? `<div class="lt-tl-cfg">
          <div class="lt-tl-cfg-row">
            <label>Потоки
              <select id="lt-tl-workers">
                ${[4, 8, 12, 16].map(w => `<option value="${w}"${cfg.workers === w ? " selected" : ""}>${w}</option>`).join("")}
              </select>
            </label>
            <label><input type="checkbox" id="lt-tl-autogl"${cfg.auto_glossary !== false ? " checked" : ""}> Авто-добавлять новые слова в словарь</label>
            <label><input type="checkbox" id="lt-tl-colloq"${cfg.colloquial !== false ? " checked" : ""}> Разговорный стиль, маты и 18+ без цензуры</label>
          </div>
          <div class="lt-tl-cfg-row">
            <button class="lt-btn lt-btn-sm" id="lt-tl-cfg-save">Сохранить настройки</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost lt-btn-dangertext" id="lt-tl-tm-clear" title="Удалить глобальную память переводов для всех игр">Очистить общий кэш</button>
          </div>
        </div>` : ""}
        ${glOpen ? (() => {
          const manualGl = glossary.filter(g => !g.auto);
          const autoGl = glossary.filter(g => g.auto);
          const baseCnt = Number(tl.base_dict_size || 0);
          return `<div class="lt-tl-cfg">
          <div class="lt-tl-meta"><span>База: ${baseCnt.toLocaleString("ru-RU")} слов · Своих правил: ${manualGl.length.toLocaleString("ru-RU")} · Авто-слов: ${autoGl.length.toLocaleString("ru-RU")} · Формат: <code>Home -> Дом</code></span></div>
          ${topWords.length ? `<div class="lt-tl-words">${topWords.map(w => `<button type="button" class="lt-tl-word${w.translation ? " is-set" : ""}" data-gl-word="${esc(w.word)}" title="${w.translation ? `${esc(w.word)} → ${esc(w.translation)}` : "Нажмите, чтобы добавить в словарь"}">${esc(w.word)}${w.translation ? ` → ${esc(w.translation)}` : ""} <b>${w.count}</b></button>`).join("")}</div>` : `<div class="lt-tl-meta"><span>Нажмите «Авто-добавить новые слова» или «Перевести», чтобы проанализировать слова игры</span></div>`}
          <textarea class="lt-tl-glossary-ta" id="lt-tl-gl-ta" placeholder="Home -> Дом&#10;Loner -> Одинокий&#10;По одной паре на строку (поддерживает ->, =>, =)">${esc(formatGlossaryText(manualGl))}</textarea>
          <div class="lt-tl-cfg-row">
            ${eng === "renpy" ? `<button class="lt-btn lt-btn-sm lt-btn-accent" id="lt-tl-gl-auto">Авто-добавить новые слова</button>` : ""}
            <button class="lt-btn lt-btn-sm" id="lt-tl-gl-save">Сохранить правила</button>
            ${eng === "renpy" && tl.total > 0 ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tl-gl-apply">Применить к игре</button>` : ""}
          </div>
        </div>`;
        })() : ""}
        ${editOpen ? `<div class="lt-tl-cfg">
          <div class="lt-tl-cfg-row">
            <input type="text" class="lt-input u-flex1" id="lt-tl-search-q" placeholder="Поиск по EN или RU строке…" value="${esc(editQuery)}">
          </div>
          <div id="lt-tl-edit-list" style="display:flex;flex-direction:column;gap:8px;max-height:min(60vh,520px);overflow:auto;margin-top:8px">
            ${editHits.length ? editHits.map((h, idx) => `<div style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03)">
              <div class="lt-muted" style="font-size:12px;word-break:break-word">${esc(h.orig)}</div>
              <div style="display:flex;gap:6px;align-items:center">
                <input type="text" class="lt-input u-flex1" data-tl-edit-in="${idx}" value="${esc(h.tr)}">
                <button type="button" class="lt-btn lt-btn-sm lt-btn-accent" data-tl-edit-save="${idx}">OK</button>
              </div>
            </div>`).join("") : `<div class="lt-muted" style="font-size:12px">${editQuery ? "Ничего не найдено" : "Введите кусок английской или русской фразы для правки"}</div>`}
          </div>
        </div>` : ""}
      </div>` : ""}
    </div>`;
    box.querySelector("#lt-tl-start")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const reextract = tl.total > 0 && tl.translated >= tl.total && tl.phase === "done";
        tlStarted({ appId }, gameTitle);
        tl = await invoke("lt_renpy_tl_start", { appId, reextract });
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cancel")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        await invoke("lt_renpy_tl_cancel", { appId });
        toast("Перевод поставлен на паузу, прогресс сохранён", "info");
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-toggle")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        await invoke("lt_renpy_tl_set", { appId, enable: !tl.enabled });
        tl = await invoke("lt_renpy_tl_state", { appId });
        const onMsg = isUnity
          ? "Перевод включён. Перезапустите игру (Alt+T в игре)"
          : isUnreal
            ? "Перевод включён. Перезапустите игру"
            : "Перевод включён. Перезапустите игру или нажмите F9";
        toast(tl.enabled ? onMsg : "Перевод выключен", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-clear")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      if (!await confirmAction("Удалить файлы перевода этой игры? Общая память переводов останется нетронутой.")) return;
      try {
        await invoke("lt_renpy_tl_clear", { appId });
        tl = await invoke("lt_renpy_tl_state", { appId });
        toast("Перевод удалён из игры", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cfg-btn")?.addEventListener("click", () => { cfgOpen = !cfgOpen; if (cfgOpen) { glOpen = false; editOpen = false; } drawTl(); });
    box.querySelector("#lt-tl-gl-btn")?.addEventListener("click", async () => {
      glOpen = !glOpen;
      if (glOpen) {
        cfgOpen = false;
        editOpen = false;
        if (!wordsLoaded) await loadWords();
      }
      drawTl();
    });
    box.querySelector("#lt-tl-edit-btn")?.addEventListener("click", async () => {
      editOpen = !editOpen;
      if (editOpen) {
        cfgOpen = false;
        glOpen = false;
        await runSearch(editQuery);
      }
      drawTl();
      if (editOpen) box.querySelector("#lt-tl-search-q")?.focus();
    });
    const renderEditList = () => {
      const listEl = box.querySelector("#lt-tl-edit-list");
      if (!listEl) return;
      listEl.innerHTML = editHits.length ? editHits.map((h, idx) => `<div style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03)">
        <div class="lt-muted" style="font-size:12px;word-break:break-word">${esc(h.orig)}</div>
        <div style="display:flex;gap:6px;align-items:center">
          <input type="text" class="lt-input u-flex1" data-tl-edit-in="${idx}" value="${esc(h.tr)}">
          <button type="button" class="lt-btn lt-btn-sm lt-btn-accent" data-tl-edit-save="${idx}">OK</button>
        </div>
      </div>`).join("") : `<div class="lt-muted" style="font-size:12px">${editQuery ? "Ничего не найдено" : "Введите кусок английской или русской фразы для правки"}</div>`;
      listEl.querySelectorAll("[data-tl-edit-save]").forEach(btn => btn.addEventListener("click", () => saveEditRow(Number(btn.dataset.tlEditSave), btn)));
      listEl.querySelectorAll("[data-tl-edit-in]").forEach(inp => inp.addEventListener("keydown", e => {
        if (e.key === "Enter") saveEditRow(Number(inp.dataset.tlEditIn), listEl.querySelector(`[data-tl-edit-save="${inp.dataset.tlEditIn}"]`));
      }));
    };
    const searchInp = box.querySelector("#lt-tl-search-q");
    searchInp?.addEventListener("input", () => {
      editQuery = searchInp.value;
      if (editTimer) clearTimeout(editTimer);
      editTimer = setTimeout(async () => {
        await runSearch(editQuery);
        renderEditList();
      }, 180);
    });
    const saveEditRow = async (idx, btn) => {
      const hit = editHits[idx];
      const inp = box.querySelector(`[data-tl-edit-in="${idx}"]`);
      if (!hit || !inp) return;
      const val = inp.value.trim();
      if (!val) return;
      await withBusy(btn || inp, async () => {
        try {
          await invoke("lt_renpy_tl_edit", { appId, orig: hit.orig, newTr: val });
          hit.tr = val;
          toast(isGodot ? "Сохранено, в игре подхватится за пару секунд" : eng === "renpy" ? "Сохранено, в игре подхватится на лету (или Shift+F9)" : "Сохранено в переводе игры", "ok");
        } catch (err) { toast(errMsg(err), "error"); }
      });
    };
    box.querySelectorAll("[data-tl-edit-save]").forEach(btn => btn.addEventListener("click", () => saveEditRow(Number(btn.dataset.tlEditSave), btn)));
    box.querySelectorAll("[data-tl-edit-in]").forEach(inp => inp.addEventListener("keydown", e => {
      if (e.key === "Enter") saveEditRow(Number(inp.dataset.tlEditIn), box.querySelector(`[data-tl-edit-save="${inp.dataset.tlEditIn}"]`));
    }));
    box.querySelectorAll("[data-gl-word]").forEach(btn => btn.addEventListener("click", () => {
      const ta = box.querySelector("#lt-tl-gl-ta");
      if (!ta) return;
      const w = btn.dataset.glWord;
      const cur = ta.value.trimEnd();
      const exists = parseGlossaryText(cur).some(e => e.src.toLowerCase() === w.toLowerCase());
      if (!exists) {
        ta.value = `${cur ? `${cur}\n` : ""}${w} -> `;
      }
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }));
    box.querySelector("#lt-tl-gl-auto")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        toast("Сканирую игру и автоматически добавляю новые слова…", "info");
        const r = await invoke("lt_renpy_tl_auto_glossary", { appId });
        [tl, glossary] = await Promise.all([
          invoke("lt_renpy_tl_state", { appId }),
          invoke("lt_renpy_tl_glossary_get"),
        ]);
        await loadWords();
        toast(r.added ? `Добавлено +${r.added.toLocaleString("ru-RU")} новых слов (всего в словаре: ${r.total.toLocaleString("ru-RU")})` : `Все слова игры уже в словаре (${r.total.toLocaleString("ru-RU")})`, "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-gl-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const entries = parseGlossaryText(box.querySelector("#lt-tl-gl-ta")?.value || "").map(x => ({ ...x, auto: false }));
        const count = await invoke("lt_renpy_tl_glossary_set", { entries, keepAuto: true });
        glossary = await invoke("lt_renpy_tl_glossary_get");
        await loadWords();
        toast(`Словарь сохранён (всего ${count.toLocaleString("ru-RU")} ${plural(count, "слово", "слова", "слов")})`, "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-gl-apply")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const entries = parseGlossaryText(box.querySelector("#lt-tl-gl-ta")?.value || "").map(x => ({ ...x, auto: false }));
        await invoke("lt_renpy_tl_glossary_set", { entries, keepAuto: true });
        glossary = await invoke("lt_renpy_tl_glossary_get");
        const updated = await invoke("lt_renpy_tl_glossary_apply", { appId });
        await loadWords();
        toast(updated ? `Обновлено ${updated} записей. В игре нажмите Shift+F9` : "Все слова из словаря уже применены", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cfg-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        cfg = {
          workers: Number(box.querySelector("#lt-tl-workers")?.value || 8),
          auto_glossary: Boolean(box.querySelector("#lt-tl-autogl")?.checked),
          colloquial: Boolean(box.querySelector("#lt-tl-colloq")?.checked),
        };
        await invoke("lt_renpy_tl_config_set", { config: cfg });
        cfgOpen = false;
        toast("Настройки перевода сохранены", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-tm-clear")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      if (!await confirmAction("Очистить всю глобальную память переводов? Следующие переводы игр пойдут с нуля.")) return;
      try {
        const cnt = await invoke("lt_renpy_tl_clear_tm");
        toast(cnt ? `Глобальный кэш очищен (${cnt.toLocaleString("ru-RU")} строк)` : "Глобальный кэш уже пуст", "ok");
      } catch (err) { toast(errMsg(err), "error"); }
    }));
  };
  drawTl();
  if (box._pdTlListener) renpyTlListeners.delete(box._pdTlListener);
  let lastDraw = 0;
  const onProgress = (_key, nextState) => {
    if (!box.isConnected) { renpyTlListeners.delete(onProgress); return; }
    const now = Date.now();
    if (!nextState.running || now - lastDraw > 250) {
      lastDraw = now;
      invoke("lt_renpy_tl_state", { appId }).then(fresh => {
        if (!box.isConnected) return;
        tl = fresh;
        const ae = document.activeElement;
        const editing = ae && box.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
        if (!editing) drawTl();
      }).catch(() => { });
    }
  };
  box._pdTlListener = onProgress;
  renpyTlListeners.add(onProgress);
}

export async function renderRenpyHints(sec, appId) {
  if (!sec) return;
  let st;
  try { st = await invoke("lt_renpy_hints_state", { appId }); } catch { return; }
  if (!st?.renpy || !sec.isConnected) return;
  sec.hidden = false;
  const isGodot = st.engine === "godot";
  const engine = isGodot ? `Godot ${st.version}` : st.version ? `Ren'Py ${st.version}` : "Ren'Py (версия не определена)";
  const compat = !st.supported
    ? `<span class="lt-err">${engine}: ${isGodot ? "мод работает только с Godot 4" : "движок слишком старый, нужен 6.99 или новее"}</span>`
    : st.version ? `<span class="lt-ok">${engine}: совместимо</span>` : `${engine}: должно работать, проверится при запуске`;
  const status = {
    off: "Выключено",
    pending: "Включено. Запустите игру, чтобы мод подхватился",
    working: '<span class="lt-ok">Включено и работает в игре</span>',
    error: '<span class="lt-err">Игра упала на моде. Выключите подсказки и сообщите разработчику</span>',
  }[st.status] || "Выключено";
  const found = st.status === "working" && st.choices
    ? `<div class="lt-mcard-status lt-muted">Разобрал сюжет: ${st.choices} ${plural(st.choices, "вариант", "варианта", "вариантов")} ответа в ${st.menus} ${isGodot ? plural(st.menus, "сцене", "сценах", "сценах") : plural(st.menus, "выборе", "выборах", "выборах")}${st.places ? `, карта: ${st.places} ${plural(st.places, "локация", "локации", "локаций")}` : ""}</div>`
    : "";
  sec.querySelector("#lt-renpy-card").innerHTML = `<div class="lt-mcard">
      <div class="lt-mcard-main">
        <p class="lt-mcard-desc">${isGodot ? `Рядом с вариантами ответа видно, к чему они ведут:
          <span class="lt-ok">+15 любовь</span>, <span class="lt-err">−10 терпение</span>, деньги, предметы, задания, переходы и сложность проверок.
          Подсказки к выборам работают, если диалоги игры лежат в JSON или Dialogic. Читы работают в любой игре на Godot 4.` : `Рядом с вариантами ответа видно, к чему они ведут:
          <span class="lt-ok">+1 персонаж</span>, <span class="lt-err">−1 мораль</span>, деньги, предметы, квесты, бои, достижения, сцены и концовки.
          Если выбор доводит параметр до значения, которое проверяет сюжет, рядом стоит <span class="lt-ok">порог</span>.
          Закрытые варианты показываются серым с причиной: чего не хватает и сколько есть сейчас, какой предмет нужен, «уже было» или «позже по сюжету»; прошедшие шаги квестов скрыты. Варианты, которые ведут к новым сценам, помечены «новое», а те, что вы уже брали в прошлых прохождениях, помечены «выбирали».`}</p>
        <div class="lt-hint-keys">
          <span><kbd>F8</kbd> помощник: ${isGodot ? "закрытые варианты с причиной" : "куда идти, параметры и пороги"}, журнал выборов, читы с отменой, настройки</span>
        </div>
        <p class="lt-muted lt-hint-note">Сейвы не меняются. Выключение полностью убирает мод из игры.</p>
        <div class="lt-mcard-status">${compat}</div>
        <div class="lt-mcard-status">${status}</div>
        ${st.enabled && st.locked ? `<div class="lt-mcard-status lt-warn">Архив игры зашифрован. Читы уже работают, а тексты мод соберёт сам: запустите игру и подождите минуту в меню. Подсказки появятся со следующего запуска</div>` : ""}
        ${found}
      </div>
      <div class="lt-row-gap">
        ${st.enabled ? `<button class="lt-btn" id="lt-renpy-run">▶ Запустить</button>` : ""}
        <button class="lt-btn lt-btn-ghost" id="lt-renpy-toggle"${!st.supported && !st.enabled ? " disabled" : ""}>${st.enabled ? "Выключить" : "Включить"}</button>
      </div>
    </div>`;
  sec.querySelector("#lt-renpy-run")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try { await invoke("lt_launch_game", { appId, args: "" }); toast("Запуск через Steam…", "ok"); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
  sec.querySelector("#lt-renpy-toggle").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      await invoke("lt_renpy_hints_set", { appId, enable: !st.enabled });
      toast(st.enabled ? "Подсказки выключены" : "Подсказки включены. Перезапустите игру", "ok");
      renderRenpyHints(sec, appId);
    } catch (err) { toast(errMsg(err), "error"); }
  }));
}
