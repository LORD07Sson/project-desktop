
import { apiGet, apiPost, askConfirm, toast } from "./api.js";
import { esc, plural } from "./utils.js";

const TABS = [
  ["factory", "Завод", '<path d="M3 20V9l6 4V9l6 4V5h3v15zM7 20v-3M12 20v-3"/>'],
  ["overview", "Доска", '<path d="M4 5h7v7H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 14h7v5H4z"/>'],
  ["archive", "Архив серий", '<path d="M4 7h16M6 7v11h12V7M10 11h4"/>'],
  ["chats", "Чаты бота", '<path d="M4 5h16v11H9l-5 4z"/>'],
  ["reports", "Отчёты", '<path d="M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3"/>'],
  ["docs", "Документы", '<path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6"/>'],
  ["lua", "Lua и другие", '<path d="M12 3v12M7 10l5 5 5-5M4 19h16"/>'],
  ["speed", "Скорость", '<path d="M12 14l4-5M4 17a8 8 0 1 1 16 0"/>'],
  ["logs", "Логи", '<path d="M5 4h14v16H5zM8 9h8M8 13h8M8 17h5"/>'],
];
const HELP = {
  factory: {
    how: ["Четыре линии: серии, отчёты, документы и сборка финалов. Слева лежит то, что ждёт, справа то, что уже готово. Пресс работает, пока линии есть что делать.",
      "«Остановить» и «Запустить» действуют сразу, кнопка рядом открывает настройки линии."],
    news: ["Завод показывает, какой файл идёт прямо сейчас, а счётчики и стопки меняются на глазах."],
  },
  overview: {
    how: ["Доска собирает всё в три колонки: что ждёт вашего решения, что в работе и что готово. Нажмите на карточку, чтобы увидеть ход и открыть отчёт или настройки.",
      "Когда заливка или сборка заканчивается, карточка сама переезжает в «Готово»."],
    news: ["Доска вместо сводки: видно каждую серию, отчёт и финал, а придержанную серию можно отправить прямо отсюда."],
  },
  archive: {
    how: ["Бот ловит новые серии в канале-источнике, определяет тайтл и номер серии, создаёт тему тайтла в архивной группе и заливает серию строго по порядку.",
      "Если серия не распознана или не тот номер, она ждёт вашего решения, а не уходит наугад. Лимит скорости и отдых между пачками защищают канал от ограничений хостинга."],
    news: ["Полка сезонов: видно, сколько серий каждого тайтла уже в архиве, каких не хватает и какая заливается сейчас.", "Серии, ждущие предыдущую, можно отправить прямо с полки."],
  },
  chats: {
    how: ["Список чатов, где состоит бот. Для каждого можно включить или выключить его функции и выбрать рабочий чат для упоминаний."],
    news: [],
  },
  reports: {
    how: ["Завершённые отчёты по расписанию уезжают в архивную группу: бот берёт самый давний подходящий, создаёт тему тайтла и кладёт в неё карточку (номер, автор, даты, заметки, список файлов).",
      "Фильтры решают, что переносить; окно времени и размер пачки — когда и сколько. Сами отчёты в студии не меняются."],
    news: ["Фильтры, окно времени, предпросмотр очереди, журнал переносов; готовятся маршруты по направлениям."],
  },
  docs: {
    how: ["Файлы отчётов (видео, торренты, субтитры, звук, надписи, архивы) копируются в архивную группу. Если файл уже в Telegram, он пересылается по id без закачки; если лежит на диске сервера, заливается по-настоящему с учётом лимита скорости.",
      "После заливки видео с диска подменяется ссылкой на Telegram-файл, а копия на диске стирается."],
    news: ["Правила по видам файлов и размеру, дедупликация, предпросмотр очереди; готовятся маршруты по направлениям."],
  },
  lua: {
    how: ["Что участник скачал в LuaTools с lua.tools (lua и zip манифестов, DLC, Denuvo-фиксы и их манифесты), бот кладёт в архивную группу, в тему «lua и другие».",
      "Следующий, кто качает то же самое, получает копию из Telegram, если она свежая (срок задаётся ниже), так лимит lua.tools не тратится. Устаревшая копия качается заново с lua.tools; если файл не изменился, в Telegram он повторно не заливается, только продлевается дата.",
      "Копия устаревает и сама: при заливке запоминается номер сборки игры в Steam, и как только выходит патч (сборка сменилась), копия больше не выдаётся, и следующая загрузка идёт с источника."],
    news: ["Новая вкладка: кэш LuaTools в Telegram.", "Автосверка со Steam: патч игры сразу делает копию устаревшей."],
  },
  speed: {
    how: ["Каждый вид загрузки имеет свой потолок скорости, чтобы хостинг не включал ограничение канала (оно приходит выше ~50 Мбит/с надолго).",
      "Ночной режим меняет лимиты по часам, а общий потолок делит канал между архивом и торрентами, когда они идут вместе."],
    news: ["Лимиты теперь ставятся ручками и сохраняются сами.", "Часы ночного режима задаются дугой на циферблате."],
  },
  logs: {
    how: ["Здесь все логи сервера: журнал служб, bot.log, системные логи и записи в базе. Автоочистка раз в сутки оставляет последние N дней.", "Журнал действий админов не очищается: это след безопасности."],
    news: ["Полосы показывают, какой лог занимает больше места.", "Перед очисткой вкладка переспрашивает, а срок хранения сохраняется сам."],
  },
};

const svg = d => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const fmtBytes = n => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} ГБ` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.round(n / 1024)} КБ`);

async function mountLogs(root) {
  let d;
  const load = async () => { d = await apiGet("/logs"); };
  try { await load(); }
  catch (e) { root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; return; }

  const paint = () => {
    const total = d.sources.reduce((a, x) => a + (x.bytes || 0), 0);
    const top = Math.max(1, ...d.sources.map(x => x.bytes || 0));
    const sized = d.sources.filter(x => x.bytes > 0).sort((a, b) => b.bytes - a.bytes);
    root.innerHTML = `
    <div class="ar u-grid-14">
      <div class="ar-card">
        <div class="ar-card-head"><h4>Автоочистка</h4><label class="ar-switch sm"><input type="checkbox" id="lg-auto" aria-label="Автоочистка" ${d.auto ? "checked" : ""}><i></i></label></div>
        <p class="ar-hint u-mb10">Раз в сутки сервер оставляет в логах только последние дни. Журнал действий админов не очищается: это след безопасности.</p>
        <label class="lg-keep">Хранить <input class="field-input" type="number" min="1" max="365" id="lg-days" value="${d.keep_days}"> <span>${plural(d.keep_days, "день", "дня", "дней")}</span></label>
      </div>
      <div class="ar-card">
        <div class="ar-card-head"><h4>Все логи${total ? ` <em>${fmtBytes(total)}</em>` : ""}</h4>
          <button type="button" class="btn" data-lg-clean="all">Убрать старое</button></div>
        ${sized.length > 1 ? `<div class="lg-bar" aria-hidden="true">${sized.map((x, i) => `<i style="flex-grow:${x.bytes}; --i:${i}"></i>`).join("")}</div>` : ""}
        <div class="au-list">
          ${d.sources.map(x => `
          <div class="ar-row au-log-row">
            <div class="lg-t"><b>${esc(x.title)}</b><div class="ar-hint u-m0">${esc(x.sub)}</div>${x.bytes != null ? `<span class="lg-line"><i style="width:${Math.max(1, x.bytes / top * 100).toFixed(1)}%; --i:${Math.max(0, sized.indexOf(x))}"></i></span>` : ""}</div>
            <span class="ar-meta au-log-sz">${x.bytes != null ? fmtBytes(x.bytes) : `${Number(x.rows).toLocaleString("ru-RU")} ${plural(Number(x.rows), "запись", "записи", "записей")}`}</span>
            <button type="button" class="btn" data-lg-clean="${x.key}">Очистить</button>
          </div>`).join("")}
        </div>
      </div>
    </div>`;
    const save = async () => {
      const days = root.querySelector("#lg-days");
      days.value = Math.max(1, Math.min(365, parseInt(days.value, 10) || d.keep_days));
      try {
        d = await apiPost("/logs", { auto: root.querySelector("#lg-auto").checked, keep_days: Number(days.value) });
        toast("Сохранено.", "success");
      } catch (err) { toast(`Не сохранилось: ${err.message}`, "error"); }
      paint();
    };
    root.querySelector("#lg-auto").addEventListener("change", save);
    root.querySelector("#lg-days").addEventListener("change", save);
    root.querySelectorAll("[data-lg-clean]").forEach(b => b.addEventListener("click", async () => {
      const src = b.dataset.lgClean;
      const everything = src !== "all";
      const name = d.sources.find(x => x.key === src)?.title;
      if (!await askConfirm(everything ? `Стереть «${name}» целиком? Вернуть записи не получится.` : `Убрать из всех логов записи старше ${d.keep_days} ${plural(d.keep_days, "дня", "дней", "дней")}?`, { danger: everything })) return;
      b.disabled = true;
      try {
        const r = await apiPost("/logs/clean", { source: src, everything });
        d = r;
        let freedBytes = 0;
        let freedRows = 0;
        for (const [k, v] of Object.entries(r.freed || {})) {
          if (["snapshots", "messages"].includes(k)) freedRows += Number(v) || 0;
          else freedBytes += Number(v) || 0;
        }
        const parts = [];
        if (freedBytes > 0) parts.push(`освобождено ${fmtBytes(freedBytes)}`);
        if (freedRows > 0) parts.push(`удалено ${freedRows.toLocaleString("ru-RU")} записей`);
        toast(parts.length ? `Очищено: ${parts.join(" · ")}.` : (everything ? "Уже пусто." : "Очищено: старше срока хранения ничего не было."), "success");
        paint();
      } catch (err) { toast(`Не получилось очистить: ${err.message}`, "error"); b.disabled = false; }
    }));
  };
  paint();
}

const STATE = { done: "отправлен", failed: "ошибка", retry: "повтор", dup: "дубль — пропущен", skipped: "исключён" };
const CAT_SVG = {
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3V9Z"/>',
  torrent: '<path d="M12 3v12M7 10l5 5 5-5M4 19h16"/>',
  sub: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 12h4M13 12h4M7 15h6"/>',
  audio: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  inscr: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  zip: '<path d="M4 7h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Z"/><path d="M10 11h4M12 3v4"/>',
  other: '<path d="M7 3h7l5 5v13H7Z"/><path d="M14 3v5h5"/>',
  photo: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 15-5-5-8 8"/>',
};
const catIcon = k => (CAT_SVG[k] ? `<svg class="au-cat-ic" viewBox="0 0 24 24" aria-hidden="true">${CAT_SVG[k]}</svg>` : "");

function wireDocsRoutes(box, d, saveAll) {
  const st = { routes: d.routes.map(r => ({ ...r })), def: { scheme: d.default_route.scheme, prefix: d.default_route.prefix } };
  const chatOpts = sel => `<option value=""${sel ? "" : " selected"}>— группа по умолчанию —</option>${d.chats.map(c => `<option value="${c.chat_id}"${String(c.chat_id) === String(sel) ? " selected" : ""}>${esc(c.title)}${c.is_forum ? " · с темами" : ""}</option>`).join("")}`;
  const schemeOpts = sel => Object.entries(d.schemes).map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(l)}</option>`).join("");
  const titleName = id => (d.titles.find(t => t.id === id) || {}).name || `№${id}`;

  const paint = () => {
    box.innerHTML = `
    <div class="ar-card">
      <h4>Маршруты <em>${st.routes.length}</em></h4>
      <p class="ar-hint u-mb10">Маршрут решает, в какую группу и тему уедет файл. Файл проверяется по маршрутам сверху вниз, срабатывает первый подошедший; если не подошёл ни один, срабатывает маршрут «По умолчанию». Пустое условие значит «любой»: маршрут без видов берёт любые виды, без тайтлов любые тайтлы. Порядок меняйте стрелками: чем выше, тем важнее.</p>
      ${st.routes.map((r, i) => `
      <div class="ar-result" data-rt="${i}" style="display:grid; gap:8px; margin-bottom:10px;">
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <input class="field-input u-mw220" data-f="name" value="${esc(r.name)}" title="Название маршрута (только для вас)">
          <span class="ar-meta">отправлено <b>${r.sent || 0}</b></span>
          <span class="u-flex1"></span>
          <button class="btn" data-up title="Выше — приоритетнее">↑</button><button class="btn" data-down title="Ниже">↓</button>
          <button class="btn danger" data-del>Удалить</button>
          <label class="ar-switch sm" title="Выключенный маршрут не участвует"><input type="checkbox" data-f="on" ${r.on ? "checked" : ""}><i></i></label>
        </div>
        <div>
          <span class="ar-label">Какие виды файлов <small>— пусто: любые</small></span>
          <div class="u-row-wrap-6">${Object.entries(d.cat_labels).map(([k, l]) => `
            <label class="ar-row ad-pick" style="padding:4px 10px;"><input type="checkbox" data-cat="${k}" ${r.cats.includes(k) ? "checked" : ""}><span>${esc(String(l).split(" (")[0])}</span></label>`).join("")}</div>
        </div>
        <div>
          <span class="ar-label">Только эти тайтлы <small>— пусто: любые</small></span>
          <div class="u-row6-wrap">
            ${r.titles.map(id => `<button type="button" class="btn" data-untitle="${id}">${esc(titleName(id))} ✕</button>`).join("")}
            <select class="field-input ar-select" data-addtitle style="max-width:240px;"><option value="">+ тайтл…</option>${d.titles.filter(t => !r.titles.includes(t.id)).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select>
          </div>
        </div>
        <div class="u-row-end">
          <label class="u-grid-4"><span class="ar-label u-m0">Размер от, МБ</span><input class="field-input u-mw100" type="number" min="0" data-f="min_mb" value="${r.min_mb || 0}"></label>
          <label class="u-grid-4"><span class="ar-label u-m0">до, МБ (0 — без предела)</span><input class="field-input u-mw100" type="number" min="0" data-f="max_mb" value="${r.max_mb || 0}"></label>
        </div>
        <div class="u-row-end">
          <label class="u-grid-4"><span class="ar-label u-m0">Куда слать</span><select class="field-input ar-select" data-f="target">${chatOpts(r.target)}</select></label>
          <label class="u-grid-4"><span class="ar-label u-m0">Схема тем</span><select class="field-input ar-select" data-f="scheme">${schemeOpts(r.scheme)}</select></label>
          <label class="u-grid-4"><span class="ar-label u-m0">Префикс названия темы</span><input class="field-input u-mw200" data-f="prefix" value="${esc(r.prefix)}"></label>
        </div>
      </div>`).join("") || `<p class="ar-hint">Своих маршрутов нет, всё уезжает по маршруту «По умолчанию».</p>`}
      <button class="btn" id="rt-add">+ Добавить маршрут</button>
      <button class="btn primary" id="rt-save" style="margin-left:6px;">Сохранить маршруты</button>
    </div>

    <div class="ar-card u-mt14">
      <div class="ar-card-head"><h4>Маршрут по умолчанию</h4><span class="ar-meta">отправлено <b>${d.default_route.sent}</b></span></div>
      <p class="ar-hint u-mb8">Сюда попадает всё, что не подошло ни одному маршруту. Группа — «Архивная группа» из верхней карточки. «Тема на тайтл» — по теме на каждый тайтл, «на вид файлов» — по теме на субтитры, звук и т. д., «одна общая» — одна тема на всё, «без тем» — общая лента группы (для групп без тем).</p>
      <div class="u-row-end">
        <label class="u-grid-4"><span class="ar-label u-m0">Схема тем</span><select class="field-input ar-select" id="rt-def-scheme">${schemeOpts(st.def.scheme)}</select></label>
        <label class="u-grid-4"><span class="ar-label u-m0">Префикс названия темы</span><input class="field-input u-mw200" id="rt-def-prefix" value="${esc(st.def.prefix)}"></label>
        <button class="btn" id="rt-def-save">Сохранить</button>
      </div>
    </div>

    <div class="ar-card u-mt14">
      <h4>Проверить на файле</h4>
      <p class="ar-hint u-mb8">Выберите вид, размер и тайтл, и я покажу, по какому маршруту, в какую группу и тему уедет такой файл. Ничего не отправляется. Проверяются сохранённые маршруты.</p>
      <div class="u-row-end">
        <label class="u-grid-4"><span class="ar-label u-m0">Вид</span><select class="field-input ar-select" id="rt-t-cat">${Object.entries(d.cat_labels).map(([k, l]) => `<option value="${k}">${esc(String(l).split(" (")[0])}</option>`).join("")}</select></label>
        <label class="u-grid-4"><span class="ar-label u-m0">Размер, МБ</span><input class="field-input u-mw100" type="number" min="0" id="rt-t-size" value="5"></label>
        <label class="u-grid-4"><span class="ar-label u-m0">Тайтл</span><select class="field-input ar-select" id="rt-t-title"><option value="">— любой —</option>${d.titles.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label>
        <button class="btn" id="rt-test">Проверить</button>
      </div>
      <div id="rt-test-out" class="ar-hint u-mt8"></div>
    </div>`;

    const row = el => st.routes[Number(el.closest("[data-rt]").dataset.rt)];
    const pull = () => box.querySelectorAll("[data-rt]").forEach(el => {
      const r = st.routes[Number(el.dataset.rt)];
      el.querySelectorAll("[data-f]").forEach(f => {
        const k = f.dataset.f;
        r[k] = f.type === "checkbox" ? f.checked : (f.type === "number" ? Number(f.value || 0) : f.value);
      });
      r.cats = [...el.querySelectorAll("[data-cat]:checked")].map(c => c.dataset.cat);
    });
    box.querySelectorAll("[data-up]").forEach(b => b.addEventListener("click", () => {
      pull(); const i = Number(b.closest("[data-rt]").dataset.rt);
      if (i > 0) { [st.routes[i - 1], st.routes[i]] = [st.routes[i], st.routes[i - 1]]; paint(); }
    }));
    box.querySelectorAll("[data-down]").forEach(b => b.addEventListener("click", () => {
      pull(); const i = Number(b.closest("[data-rt]").dataset.rt);
      if (i < st.routes.length - 1) { [st.routes[i + 1], st.routes[i]] = [st.routes[i], st.routes[i + 1]]; paint(); }
    }));
    box.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => { pull(); st.routes.splice(Number(b.closest("[data-rt]").dataset.rt), 1); paint(); }));
    box.querySelectorAll("[data-untitle]").forEach(b => b.addEventListener("click", () => {
      pull(); const r = row(b); r.titles = r.titles.filter(id => id !== Number(b.dataset.untitle)); paint();
    }));
    box.querySelectorAll("[data-addtitle]").forEach(sel => sel.addEventListener("change", () => {
      if (!sel.value) return;
      pull(); row(sel).titles.push(Number(sel.value)); paint();
    }));
    box.querySelector("#rt-add").addEventListener("click", () => {
      pull();
      st.routes.push({ id: "r" + Date.now().toString(36), name: `Маршрут ${st.routes.length + 1}`, on: true, cats: [], titles: [], min_mb: 0, max_mb: 0, target: "", scheme: "title", prefix: "Документы", sent: 0 });
      paint();
    });
    box.querySelector("#rt-save").addEventListener("click", () => {
      pull();
      saveAll({ routes: st.routes.map(({ sent, ...r }) => r) });
    });
    box.querySelector("#rt-def-save").addEventListener("click", () =>
      saveAll({ default_scheme: box.querySelector("#rt-def-scheme").value, default_prefix: box.querySelector("#rt-def-prefix").value }));
    box.querySelector("#rt-test").addEventListener("click", async () => {
      const out = box.querySelector("#rt-test-out");
      try {
        const r = await apiPost("/docs-archive/test", {
          cat: box.querySelector("#rt-t-cat").value, size_mb: Number(box.querySelector("#rt-t-size").value || 0),
          title_id: Number(box.querySelector("#rt-t-title").value || 0) || null,
        });
        const chat = (d.chats.find(c => String(c.chat_id) === String(r.target)) || {}).title || r.target || "— группа не выбрана —";
        out.innerHTML = r.skipped
          ? `Файл будет <b>пропущен</b>: ${esc(r.skipped)}.`
          : `Маршрут <b>${esc(r.route)}</b> → группа <b>${esc(chat)}</b> → тема <b>${esc(r.topic)}</b>${r.reply ? ". Торрент отправится ответом на видео этого отчёта, если оно уже в той же группе" : ""}.`;
      } catch (e) { out.textContent = e.message; }
    });
  };
  paint();
}

async function mountDocs(root) {
  const load = async () => {
    let d;
    try { d = await apiGet("/docs-archive"); }
    catch (e) { root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; return; }
    const target = d.chats.find(c => String(c.chat_id) === String(d.target));
    const excludedIds = new Set(d.excluded_titles.map(t => t.id));
    root.innerHTML = `
    <div class="ar u-grid-14">
      <div class="ar-card">
        <div class="ar-card-head"><h4>Архив документов</h4>
          <label class="ar-switch"><input type="checkbox" id="dc-enabled" ${d.enabled ? "checked" : ""}><i></i></label></div>
        <p class="ar-hint u-m0">Файлы отчётов бот копирует в архивную группу, по теме на тайтл. Файлы уже в Telegram, поэтому копирование мгновенное и без нагрузки на канал. Видео с диска сервера заливается с лимитом скорости (${d.limit_mbit ? `${d.limit_mbit} Мбит/с` : "без ограничения"}), после чего в отчёте подменяется на файл из Telegram и место на диске освобождается.</p>
        <label class="ar-label" for="dc-target">Архивная группа</label>
        <select id="dc-target" class="field-input ar-select">
          <option value=""${d.target ? "" : " selected"}>— не выбрана —</option>
          ${d.chats.map(c => `<option value="${c.chat_id}"${String(c.chat_id) === String(d.target) ? " selected" : ""}>${esc(c.title)}${c.is_forum ? " · с темами" : ""} (${c.chat_id})</option>`).join("")}
        </select>
        ${target && !target.is_forum ? `<div class="bc-warn">В группе не включены темы, всё пойдёт в общую ленту.</div>` : ""}
        <div class="ar-actions" style="margin-top:10px; display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
          <span class="ar-meta">Отправлено <b>${d.done}</b></span>
          ${d.dup ? `<span class="ar-meta">дублей пропущено <b>${d.dup}</b></span>` : ""}
          ${d.skipped ? `<span class="ar-meta">по правилам пропущено <b>${d.skipped}</b></span>` : ""}
          ${d.failed ? `<span class="ar-meta u-err">ошибок <b>${d.failed}</b></span>` : ""}
          <span class="ar-meta">освобождено на диске сервера <b>${fmtBytes(d.freed_bytes)}</b></span>
        </div>
      </div>

      <div class="ar-card">
        <h4>Правила по видам файлов</h4>
        <p class="ar-hint u-mb8">Что отправлять и какого размера максимум (0 — без ограничения). Файлы, которые не подходят под правила, пропускаются, а при смене правил проверяются заново.</p>
        ${d.rules.map(r => `
        <div class="bcn-feature" data-dc-rule="${r.cat}" style="gap:10px; align-items:center;">
          <span class="u-flex1 au-cat-lbl">${catIcon(r.cat)}<span>${esc(r.label)}</span></span>
          <input class="field-input u-mw90" type="number" min="0" step="1" value="${r.max_mb}" data-dc-max title="Максимум, МБ">
          <span class="ar-meta">МБ</span>
          <label class="ar-switch sm"><input type="checkbox" data-dc-on ${r.on ? "checked" : ""}><i></i></label>
        </div>`).join("")}
        <button class="btn u-mt8" id="dc-rules-save">Сохранить размеры</button>
      </div>

      <div id="dc-routes"></div>

      <div class="ar-card">
        <h4>Подача</h4>
        <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:end;">
          <label class="u-grid-4"><span class="ar-label u-m0">Файлов за проход (раз в минуту)</span>
            <input class="field-input u-mw110" type="number" min="1" max="50" id="dc-batch" value="${d.batch}"></label>
          <label class="u-grid-4"><span class="ar-label u-m0">Окно работы по Москве (например 02:00-08:00; пусто — всегда)</span>
            <input class="field-input u-mw180" id="dc-window" value="${esc(d.window)}" placeholder="круглосуточно"></label>
          <button class="btn" id="dc-feed-save">Сохранить</button>
        </div>
        ${d.window && !d.in_window ? `<p class="ar-hint" style="margin:8px 0 0;">Сейчас вне окна, бот ждёт.</p>` : ""}
        <span class="ar-label">Порядок</span>
        <div class="ar-seg" id="dc-order">
          <button data-order="new" class="${d.order === "new" ? "on" : ""}">Новые первыми<small>свежие версии раньше накопившихся</small></button>
          <button data-order="old" class="${d.order === "old" ? "on" : ""}">По порядку<small>от самых старых</small></button>
        </div>
        <label class="bcn-feature"><span>После завершения отчёта удалять его кэш на сервере. Файлы останутся в Telegram и скачаются снова при необходимости.</span><span class="ar-switch sm"><input type="checkbox" id="dc-free-cache" ${d.free_cache ? "checked" : ""}><i></i></span></label>
        <label class="bcn-feature"><span>Брать и старые файлы, которые накопились раньше (иначе только новые)</span><span class="ar-switch sm"><input type="checkbox" id="dc-backfill" ${d.backfill ? "checked" : ""}><i></i></span></label>
        <p class="ar-hint u-mt6">Файлы одного отчёта идут подряд: видео, под ним торрент (ответом на видео), потом субтитры, звук, надписи. Одинаковые файлы (то же имя и размер) второй раз не отправляются; zip подписывается списком содержимого.</p>
      </div>

      <div class="ar-card">
        <h4>Исключённые тайтлы <em>${d.excluded_titles.length}</em></h4>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
          ${d.excluded_titles.map(t => `<button type="button" class="btn" data-dc-unex="${t.id}" title="Вернуть в архив">${esc(t.name)} ✕</button>`).join("") || `<span class="ar-hint u-m0">Все тайтлы архивируются.</span>`}
        </div>
        <select id="dc-ex-add" class="field-input ar-select"><option value="">+ Исключить тайтл…</option>
          ${d.titles.filter(t => !excludedIds.has(t.id)).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select>
      </div>

      <div class="ar-card">
        <div class="ar-card-head"><h4>Ближайшие файлы <em>${d.pending}</em></h4>
          <div class="ar-actions">
            <button class="btn" id="dc-pause">${d.paused ? "Снять паузу" : "Пауза"}</button>
            ${d.failed ? `<button class="btn" id="dc-retry">Повторить ошибки (${d.failed})</button>` : ""}
            <button class="btn" id="dc-refresh">Обновить</button>
          </div>
        </div>
        ${d.paused ? `<p class="ar-hint u-mb8"><b>На паузе.</b></p>` : ""}
        ${d.upcoming.length ? `<div class="ar-list">${d.upcoming.map(r => `
          <div class="ar-row"><b class="au-cat-lbl">${catIcon(r.cat)}<span>${esc(r.public_id || "")} · ${esc(r.name || r.type || "файл")}</span></b>
            <span class="ar-meta">${fmtBytes(r.size)}${r.version > 1 ? ` · v${r.version}` : ""}</span>
            <button class="btn" data-dc-ex="${r.file}">Исключить</button></div>`).join("")}</div>` : `<p class="ar-hint">${d.enabled ? "Очередь пуста." : "Архив выключен, очередь не считается."}</p>`}
      </div>

      <div class="ar-card">
        <h4>Журнал</h4>
        ${d.recent.length ? `<div class="ar-list">${d.recent.map(r => `
          <div class="ar-row"><b>${esc(r.public_id || "")} · ${esc(r.name || r.type || "файл")}</b>
            <span class="ar-meta${r.state === "failed" ? " u-err" : ""}">${esc(STATE[r.state] || r.state)}${r.error && r.state !== "dup" ? ` — ${esc(r.error)}` : ""}</span>
            ${r.state === "skipped" ? `<button class="btn" data-dc-restore="${r.file}">Вернуть</button>` : ""}</div>`).join("")}</div>` : `<p class="ar-hint">Пока ничего не отправлено.</p>`}
      </div>
    </div>`;
    const save = async (body, quiet) => {
      try { await apiPost("/docs-archive", body); if (!quiet) toast("Сохранено.", "success"); }
      catch (e) { toast(e.message, "error"); }
      load();
    };
    wireDocsRoutes(root.querySelector("#dc-routes"), d, body => save(body));
    root.querySelector("#dc-enabled").addEventListener("change", e => save({ enabled: e.target.checked }));
    root.querySelector("#dc-target").addEventListener("change", e => save({ target: e.target.value }));
    root.querySelector("#dc-free-cache").addEventListener("change", e => save({ free_cache: e.target.checked }));
    root.querySelector("#dc-backfill").addEventListener("change", e => save({ backfill: e.target.checked }));
    root.querySelector("#dc-rules-save").addEventListener("click", () => {
      const rules = {};
      root.querySelectorAll("[data-dc-rule]").forEach(row => {
        rules[row.dataset.dcRule] = { on: row.querySelector("[data-dc-on]").checked, max_mb: Number(row.querySelector("[data-dc-max]").value || 0) };
      });
      save({ rules });
    });
    root.querySelectorAll("[data-dc-on]").forEach(c => c.addEventListener("change", () => root.querySelector("#dc-rules-save").click()));
    root.querySelector("#dc-feed-save").addEventListener("click", () =>
      save({ batch: Number(root.querySelector("#dc-batch").value), window: root.querySelector("#dc-window").value.trim() }));
    root.querySelectorAll("[data-order]").forEach(b => b.addEventListener("click", () => save({ order: b.dataset.order }, true)));
    root.querySelector("#dc-ex-add").addEventListener("change", e => {
      if (e.target.value) save({ excluded_titles: [...excludedIds, Number(e.target.value)] });
    });
    root.querySelectorAll("[data-dc-unex]").forEach(b => b.addEventListener("click", () =>
      save({ excluded_titles: [...excludedIds].filter(id => id !== Number(b.dataset.dcUnex)) })));
    root.querySelectorAll("[data-dc-ex]").forEach(b => b.addEventListener("click", () => save({ exclude_file: Number(b.dataset.dcEx) }, true)));
    root.querySelectorAll("[data-dc-restore]").forEach(b => b.addEventListener("click", () => save({ restore_file: Number(b.dataset.dcRestore) }, true)));
    root.querySelector("#dc-pause").addEventListener("click", () => save({ paused: !d.paused }, true));
    root.querySelector("#dc-retry")?.addEventListener("click", () => save({ retry: true }));
    root.querySelector("#dc-refresh").addEventListener("click", load);
  };
  await load();
}

export function mountAutomation(root) {
  if (!root) return;
  root.innerHTML = `
    <div class="ar-tabs au-tabs" role="tablist">
      ${TABS.map(([k, label, ic]) => `<button type="button" data-au-tab="${k}">${svg(ic)}${label}</button>`).join("")}
    </div>
    <div class="u-mt14" id="au-pane"></div>`;
  const pane = root.querySelector("#au-pane");
  const mounted = {};
  let refreshBoard = null;
  const show = name => {
    root.querySelectorAll("[data-au-tab]").forEach(b => b.classList.toggle("on", b.dataset.auTab === name));
    pane.querySelectorAll("[data-au-pane]").forEach(p => { p.hidden = p.dataset.auPane !== name; });
    if (mounted[name]) {
      if (name === "logs") {
        const existing = pane.querySelector(`[data-au-pane="${name}"]`);
        const target = existing?.__body || existing;
        if (target) mountLogs(target);
      } else if (name === "overview") refreshBoard?.();
      return;
    }
    mounted[name] = true;
    const host = document.createElement("div");
    host.dataset.auPane = name;
    pane.appendChild(host);
    const help = HELP[name];
    if (help) {
      const info = document.createElement("details");
      info.className = "au-help";
      let open = false;
      try { open = localStorage.getItem(`au-help-${name}`) === "1"; } catch (_) { }
      info.open = open;
      info.innerHTML = `<summary><span class="au-help-sum">Как это работает${help.news.length ? ` <em class="au-help-new">что нового</em>` : ""}</span></summary>
        <div class="au-help-body">${help.how.map(t => `<p>${esc(t)}</p>`).join("")}${help.news.length ? `<p class="au-news"><b>Что нового</b></p><ul>${help.news.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}</div>`;
      info.addEventListener("toggle", () => { try { localStorage.setItem(`au-help-${name}`, info.open ? "1" : "0"); } catch (_) { } });
      host.appendChild(info);
      const body = document.createElement("div");
      host.appendChild(body);
      host.__body = body;
    }
    const target = host.__body || host;
    if (name === "factory") import("./automation-factory.js").then(m => m.mountFactory(target, show));
    else if (name === "overview") import("./automation-board.js").then(m => { refreshBoard = m.mountBoard(target, show); });
    else if (name === "archive") import("./archive.js").then(m => m.mountArchive(target));
    else if (name === "chats") import("./bot-chats.js").then(m => m.mountBotChats(target));
    else if (name === "reports") import("./reports-archive.js").then(m => m.mountReportsArchive(target));
    else if (name === "docs") mountDocs(target);
    else if (name === "logs") mountLogs(target);
    else if (name === "lua") import("./lua-cache.js").then(m => m.mountLuaCache(target));
    else import("./automation-speed.js").then(m => m.mountSpeed(target));
  };
  root.querySelectorAll("[data-au-tab]").forEach(b => b.addEventListener("click", () => show(b.dataset.auTab)));
  show("factory");
  const onRefresh = () => {
    if (!root.isConnected) { document.removeEventListener("app:refresh", onRefresh); return; }
    const active = root.querySelector("[data-au-tab].on");
    if (!active) return;
    const name = active.dataset.auTab;
    pane.querySelector(`[data-au-pane="${name}"]`)?.remove();
    mounted[name] = false;
    show(name);
  };
  document.addEventListener("app:refresh", onRefresh);
}
