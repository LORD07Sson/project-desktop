
import { apiGet, apiPost, toast, askConfirm } from "./api.js";
import { esc, plural } from "./utils.js";
import { flip, pressDone, still } from "./motion.js";
import { rollText } from "./roll-digits.js";
import { bookHtml, filtersHtml, groupsOf, heldHtml, openHtml, pick, queueHtml, shelfHtml, sign, tagOf, works } from "./archive-shelf.js";

const NL = String.fromCharCode(10);

const chatOption = (c, selected) =>
  `<option value="${c.chat_id}"${String(c.chat_id) === String(selected) ? " selected" : ""}>${esc(c.title)}${c.is_forum ? " · с темами" : ""} (${c.chat_id})</option>`;

function pickerHtml(id, label, chats, selected, hint) {
  const known = chats.some(c => String(c.chat_id) === String(selected));
  return `
    <label class="ar-label" for="${id}">${label}</label>
    <select id="${id}" class="field-input ar-select">
      <option value=""${selected ? "" : " selected"}>— не выбрано —</option>
      ${selected && !known ? `<option value="${esc(selected)}" selected>ID ${esc(selected)} (бота нет в списке)</option>` : ""}
      ${chats.map(c => chatOption(c, selected)).join("")}
    </select>
    <p class="ar-hint">${hint}</p>`;
}

const SAMPLE = "#Младшая_сестра_моего_друга_досаждает #1_сезон #4K #7";

const POLL_MS = 7000;
const NAMELESS = "тема создана вручную";

const ICON = {
  shelf: '<path d="M4 5h4v12H4zM10 5h4v12h-4zM16.4 6.2l3.4-.8 2 11.4-3.4.7zM3 20h18"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  queue: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  topics: '<path d="M4 5h16v11H9l-5 4z"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M5 12.5 10 17.5 19 7"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

function previewHtml(r) {
  if (!r.ok) return `<div class="bc-warn">${esc(r.error)}</div>`;
  const i = r.info;
  const facts = [i.season ? `${i.season} сезон` : "", i.episode != null ? `${i.episode} серия` : "", i.quality || ""].filter(Boolean).join(" · ");
  const match = r.title_match
    ? `Тайтл студии: <b>${esc(r.title_match.name)}</b> — ${r.title_match.taken ? `взят в работу: заведутся отчёты «${esc(r.episode_label || "")}» на каждую роль, видео станет равкой серии` : "не взят в работу: отчётов не будет, видео приложится к серии"}`
    : "Тайтл студии не найден, серия ляжет только в архив.";
  const autoNote = r.auto && r.auto.includes("episode") ? " Номер серии подставлен автоматически из «Следующей серии»." : "";
  const waits = r.waits_for ? ` <b>Серия ${r.waits_for} ещё не в архиве, поэтому эта серия встанет в очередь и перенесётся после неё.</b>` : "";
  const topic = r.topic.new ? "Тема тайтла будет создана заново, в ней закрепится превью с постером." : `Серия ляжет в существующую тему № ${r.topic.id}.`;
  return `
    <div class="ar-result">
      <div><span class="ar-label">Файл в архиве</span><div class="ar-mono">${esc(r.filename)}</div></div>
      <div><span class="ar-label">Подпись под видео</span>
        <div class="ar-caption">${String(r.caption_html).split(NL).join("<br>")}</div></div>
      <p class="ar-hint u-m0">Разобрано: <b>${esc(i.title)}</b>${facts ? ` · ${esc(facts)}` : ""}<br>${match}<br>${topic}${autoNote}${waits}</p>
    </div>`;
}

const settingsHtml = d => {
  const channels = (d.chats || []).filter(c => c.type === "channel");
  const groups = (d.chats || []).filter(c => c.type !== "channel");
  const target = groups.find(c => String(c.chat_id) === String(d.target));
  return `
    <div class="ar-grid">
      <div class="ar-card">
        <h4>Откуда и куда</h4>
        ${pickerHtml("ar-source", "Канал-источник", channels, d.source, "Бот должен быть админом канала, тогда он видит каждый новый пост.")}
        ${pickerHtml("ar-target", "Архивная группа", groups, d.target, "Группа с включёнными «Темами»; у бота права «Управлять темами», «Публиковать» и «Закреплять».")}
        ${d.target && target && target.status && target.status !== "administrator" ? `<div class="bc-warn">Бот в этой группе не админ: темы он не увидит и создать не сможет.</div>` : ""}
        ${d.target && target && !target.is_forum ? `<div class="bc-warn">В этой группе не включены темы, поэтому серии пойдут в общую ленту.</div>` : ""}
      </div>
      <div class="ar-card">
        <h4>Название файла и темы</h4>
        <span class="ar-label">Латинское название</span>
        <div class="ar-seg" id="ar-name-pref">
          <button data-name-pref="romaji" class="${d.name_pref !== "english" ? "on" : ""}">Ромадзи<small>Kimi ni Todoke</small></button>
          <button data-name-pref="english" class="${d.name_pref === "english" ? "on" : ""}">Английское<small>Your Name</small></button>
        </div>
        <p class="ar-hint">Берётся из Shikimori и AniList автоматически; если английского нет, остаётся ромадзи. Для отдельного тайтла название можно задать вручную во вкладке «Подпись».</p>
        <details class="ar-how"><summary>Как это работает</summary>
          <p class="ar-hint">Каждое новое видео бот переименовывает («[DreamyVoice] Romaji Title TV (7).mp4»), оформляет подпись и кладёт в тему тайтла. Тему он создаёт сам и закрепляет в ней превью с постером. Тайтл, сезон, качество и серия берутся из хештегов: <code>#Название_тайтла #1_сезон #4K #7</code>.<br>Историю канала Telegram боту не отдаёт: старые серии <b>перешлите боту в личку</b> (можно пачкой), уже перенесённые он пропустит.</p>
        </details>
      </div>
    </div>`;
};

const topicsHtml = topics => topics.length ? topics.map(t => {
  const bound = (t.tags || []).length > 0;
  const raw = bound ? t.tags[0] : (t.suggest || "");
  const tag = raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "";
  return `
    <div class="ar-topic${bound ? " bound" : ""}" data-topic-row="${t.topic_id}">
      <div class="ar-topic-head">
        <div><b>${esc(bound && t.name === NAMELESS ? tag.replaceAll("_", " ") : t.name)}</b><span class="ar-meta">тема № ${t.topic_id}</span></div>
        <label class="ar-switch sm" title="Если включено, серии этого тайтла ложатся в эту тему"><input type="checkbox" data-topic-use="${t.topic_id}" ${bound ? "checked" : ""}><i></i></label>
      </div>
      <div class="ar-topic-foot">
        <input class="field-input" data-topic-tag="${t.topic_id}" value="${esc(tag)}" placeholder="Название_тайтла (как в хештеге)" title="Хештег тайтла, по нему бот находит тему">
        <button type="button" class="btn" data-forget-topic="${t.topic_id}" title="Убрать из списка и снять привязки (сама тема в Telegram останется)">Убрать</button>
      </div>
    </div>`;
}).join("") : `<div class="ar-empty">Тем пока нет. Они появятся, когда вы создадите тему в группе или придёт первая серия.</div>`;

const nextHtml = c => `
  <form id="ar-ctx" class="ar-card">
    <h4>Следующая серия</h4>
    <p class="ar-hint">Достаточно один раз выложить серию с хештегами, и бот запомнит тайтл, а дальше сам поставит 2, 3, 4… только для новых постов. Можно прописать вручную: тогда оно не сменится на другой тайтл и не забывается. Явные хештеги в подписи всегда главнее.</p>
    <div class="ar-fields">
      <input class="field-input" id="ar-ctx-tag" placeholder="Название_тайтла (как в хештеге)" value="${esc(c ? c.title_tag : "")}" style="flex:3; min-width:200px;">
      <input class="field-input u-w90" id="ar-ctx-season" type="number" min="1" placeholder="Сезон" value="${c && c.season ? c.season : ""}">
      <input class="field-input u-w90" id="ar-ctx-quality" placeholder="4K" value="${esc(c && c.quality ? c.quality : "")}">
      <input class="field-input u-w100" id="ar-ctx-next" type="number" min="1" placeholder="Серия" value="${c ? c.next_episode : 1}" title="Номер следующей серии">
    </div>
    <div class="ar-actions" style="justify-content:flex-start; margin-top:12px;">
      <button class="btn primary" type="submit">Сохранить</button>
      ${c ? `<button class="btn" type="button" id="ar-ctx-clear">Сбросить</button>` : ""}
    </div>
    <p class="ar-hint u-mt12">${c ? `Сейчас: <b>${esc(c.title_tag.split("_").join(" "))}</b>${c.season ? ` · ${c.season} сезон` : ""}${c.quality ? ` · ${esc(c.quality)}` : ""} — следующая серия <b>${c.next_episode}</b>.${c.auto ? " Запомнено ботом по последней серии; забудется, если 3 дня не будет новых. Чтобы закрепить, нажмите «Сохранить»." : ""}` : "Не задано: бот берёт тайтл и номер только из хештегов поста."}</p>
  </form>`;

const frameHtml = tabs => `
  <div class="ar">
    <div class="ar-hero" data-ar-hero>
      <div class="ar-hero-top">
        <div class="ar-hero-text"><h3>Архив серий</h3><p data-ar-route></p></div>
        <label class="ar-switch" title="Автоперенос новых серий"><input type="checkbox" id="ar-enabled"><i></i><span data-ar-state></span></label>
      </div>
      <div class="ar-stats">
        ${["done", "queue", "held", "works"].map(k => `<div><b data-ar-num="${k}"></b><span data-ar-word="${k}"></span></div>`).join("")}
      </div>
    </div>
    <div class="ar-tabs" role="tablist">
      ${tabs.map(([k, label]) => `<button type="button" data-ar-tab="${k}">${icon(k)}${label}<em data-ar-badge="${k}" hidden></em></button>`).join("")}
    </div>
    <section data-ar-pane="shelf" hidden>
      <div class="sf-bar"><div class="sf-filters" data-ar-box="filters"></div><input class="field-input" id="sf-find" type="search" placeholder="Найти тайтл…" aria-label="Найти тайтл на полке"></div>
      <div class="sf-shelf" data-sf-shelf></div>
    </section>
    <section data-ar-pane="queue" hidden>
      <div class="ar-card" data-ar-box="queue"></div>
      <div class="ar-card" data-ar-box="held"></div>
    </section>
    <section data-ar-pane="topics" hidden>
      <div class="ar-card">
        <div class="ar-card-head"><h4>Темы тайтлов <em data-ar-topics></em></h4><input class="field-input ar-search" id="ar-topic-search" placeholder="Найти тему…"></div>
        <p class="ar-hint">Создайте тему в архивной группе, и она появится здесь сама (бот должен быть админом группы), а серия с похожим названием ляжет в неё. Если тему создали до подключения бота, укажите её номер ниже.</p>
        <div class="ar-topics" data-ar-box="topics"></div>
      </div>
      <form id="ar-bind" class="ar-card ar-inline">
        <h4>Привязать к существующей теме</h4>
        <div class="ar-fields">
          <input class="field-input" id="ar-tag" placeholder="Название_тайтла (как в хештеге)">
          <input class="field-input" id="ar-topic" type="number" min="1" placeholder="№ темы" style="max-width:120px;">
          <button class="btn primary" type="submit">Привязать</button>
        </div>
      </form>
    </section>
    <section data-ar-pane="next" data-ar-box="next" hidden></section>
    <section data-ar-pane="check" hidden>
      <div class="ar-card">
        <h4>Проверка подписи</h4>
        <p class="ar-hint">Вставьте подпись поста из канала, покажу, как бот её разберёт и что получится в архиве. Ничего не отправляется.</p>
        <textarea class="field-input" id="ar-sample" rows="2">${esc(SAMPLE)}</textarea>
        <div class="ar-actions" style="justify-content:flex-start; margin-top:10px;"><button type="button" class="btn primary" id="ar-preview">Показать, что получится</button></div>
        <div class="u-mt14" id="ar-preview-out"></div>
      </div>
    </section>
    <section data-ar-pane="settings" data-ar-box="settings" hidden></section>
  </div>`;

const TABS = [["shelf", "Полка"], ["queue", "Очередь"], ["topics", "Темы"], ["next", "Следующая"], ["check", "Подпись"], ["settings", "Настройки"]];

export async function mountArchive(root) {
  if (!root) return;
  let data = null;
  let list = [];
  let tab = "";
  let open = "";
  let busy = false;
  const seek = { filter: "all", find: "" };
  const drawn = {};
  const signs = new Map();
  let order = "";
  const $ = sel => root.querySelector(sel);

  const put = (name, html) => {
    if (drawn[name] === html) return;
    const box = $(`[data-ar-box="${name}"]`);
    if (box.contains(document.activeElement) && document.activeElement.matches("input, textarea, select")) return;
    drawn[name] = html;
    box.innerHTML = html;
  };

  const showTab = name => {
    tab = name;
    root.querySelectorAll("[data-ar-tab]").forEach(b => b.classList.toggle("on", b.dataset.arTab === name));
    root.querySelectorAll("[data-ar-pane]").forEach(p => { p.hidden = p.dataset.arPane !== name; });
    if (name === "check" && !$("#ar-preview-out").innerHTML) runPreview();
    if (name === "shelf") seatOpen();
  };

  const seatOpen = () => {
    const box = $(".sf-open");
    const book = $(".sf-book.on");
    if (!box || !book) return;
    let last = book;
    box.style.position = "absolute";
    const line = book.offsetTop;
    for (const el of book.parentElement.children) if (el !== box && el.offsetTop === line) last = el;
    box.style.position = "";
    if (last.nextElementSibling !== box) last.after(box);
    box.style.setProperty("--at", `${book.offsetLeft + book.offsetWidth / 2 - box.offsetLeft}px`);
  };

  const placeOpen = grow => {
    const w = list.find(x => x.key === open);
    const book = $(".sf-book.on");
    let box = $(".sf-open");
    if (!w || !book) { box?.remove(); return; }
    if (!box) { box = document.createElement("div"); box.className = "sf-open"; }
    if (box.parentElement !== book.parentElement) book.after(box);
    const html = openHtml(w);
    if (box.__html !== html) { box.innerHTML = html; box.__html = html; }
    seatOpen();
    if (!grow) return;
    const reveal = () => box.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" });
    if (still()) reveal();
    else {
      const h = box.offsetHeight;
      box.animate([{ height: 0, opacity: 0, marginBottom: "-14px" }, { height: `${h}px`, opacity: 1, marginBottom: 0 }], { duration: 340, easing: "cubic-bezier(.25,.9,.3,1)" }).finished.then(reveal, () => {});
    }
  };

  const drawShelf = move => {
    const box = $("[data-sf-shelf]");
    const seen = pick(list, seek);
    if (!seen.some(w => w.key === open)) open = "";
    const now = groupsOf(seen).map(g => `${g.label}:${g.list.map(w => w.key).join()}`).join("|");
    if (now === order && box.firstElementChild) {
      for (const w of seen) {
        if (signs.get(w.key) === sign(w)) continue;
        const el = box.querySelector(`[data-sf-open="${window.CSS.escape(w.key)}"]`);
        const grew = Number(el.dataset.have || 0) < w.have.size;
        el.insertAdjacentHTML("afterend", bookHtml(w, 0, w.key === open));
        const fresh = el.nextElementSibling;
        el.remove();
        if (grew) fresh.classList.add("land");
      }
    } else {
      const change = () => {
        box.innerHTML = seen.length ? shelfHtml(seen, open)
          : `<div class="ar-empty">${list.length ? "Ничего не нашлось. Измените поиск или фильтр." : "Полка пока пустая. Перешлите боту серии в личку или выложите новую в канал, и здесь появится первый тайтл."}</div>`;
      };
      if (move) flip(box, ".sf-book", el => el.dataset.sfOpen, change);
      else {
        change();
        box.classList.add("rise");
        setTimeout(() => box.classList.remove("rise"), 1400);
      }
      order = now;
    }
    signs.clear();
    for (const w of seen) {
      signs.set(w.key, sign(w));
      box.querySelector(`[data-sf-open="${window.CSS.escape(w.key)}"]`).dataset.have = w.have.size;
    }
    placeOpen(false);
  };

  const draw = d => {
    const first = !data;
    data = d;
    list = works(d);
    if (first) root.innerHTML = frameHtml(TABS);
    const source = (d.chats || []).find(c => String(c.chat_id) === String(d.source));
    const target = (d.chats || []).find(c => String(c.chat_id) === String(d.target));
    const topics = d.known_topics || [];
    const nums = { done: d.done || 0, queue: d.queue?.total || 0, held: (d.held || []).length, works: list.filter(w => w.have.size).length };
    const words = { done: "перенесено", queue: d.queue?.paused ? "на паузе" : "в очереди", held: "ждут предыдущую", works: plural(nums.works, "тайтл", "тайтла", "тайтлов") };
    $("[data-ar-hero]").classList.toggle("on", !!d.enabled);
    $("[data-ar-route]").innerHTML = `${source ? esc(source.title) : "Источник не выбран"} <span class="ar-arrow">→</span> ${target ? esc(target.title) : "архив не выбран"}`;
    $("#ar-enabled").checked = !!d.enabled;
    $("[data-ar-state]").textContent = d.enabled ? "Включён" : "Выключен";
    for (const k in nums) {
      rollText($(`[data-ar-num="${k}"]`), nums[k]);
      $(`[data-ar-word="${k}"]`).textContent = words[k];
    }
    for (const [k, n] of [["queue", nums.queue + nums.held], ["topics", topics.length]]) {
      const em = $(`[data-ar-badge="${k}"]`);
      em.hidden = !n;
      em.textContent = n;
    }
    $("[data-ar-topics]").textContent = topics.length;
    $("#ar-topic-search").hidden = topics.length < 5;
    put("filters", filtersHtml(list, seek.filter));
    put("queue", queueHtml(d, list));
    put("held", heldHtml(list));
    put("topics", topicsHtml(topics));
    put("next", nextHtml(d.context));
    put("settings", settingsHtml(d));
    filterTopics();
    drawShelf(!first);
    if (first) showTab(d.source && d.target ? "shelf" : "settings");
  };

  const filterTopics = () => {
    const q = $("#ar-topic-search").value.trim().toLowerCase();
    root.querySelectorAll("[data-topic-row]").forEach(row => {
      row.hidden = !!q && !`${row.textContent} ${row.querySelector("[data-topic-tag]").value}`.toLowerCase().includes(q);
    });
  };

  const load = async () => {
    if (busy) return;
    busy = true;
    try { draw(await apiGet("/archive")); }
    catch (e) { if (!data) root.innerHTML = `<div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div>`; }
    finally { busy = false; }
  };

  const send = async (path, body, { btn, done, text } = {}) => {
    if (btn) btn.disabled = true;
    try {
      const d = await apiPost(path, body);
      if (btn && done) await pressDone(btn, done, 700);
      if (text) toast(text, "success");
      document.activeElement?.blur?.();
      draw(d);
    } catch (e) {
      toast(e.message, "error");
      if (btn?.isConnected) btn.disabled = false;
      for (const k in drawn) delete drawn[k];
      load();
    }
  };

  async function runPreview() {
    const out = $("#ar-preview-out");
    out.innerHTML = `<div class="no-assignee">Разбираю…</div>`;
    try {
      const r = await apiPost("/archive/preview", { caption: $("#ar-sample").value });
      out.innerHTML = previewHtml(r);
      if (!r.ok) return;
      out.insertAdjacentHTML("beforeend", `
        <form id="ar-name" class="ar-namebox" data-tag="${esc(r.info.title_tag)}" data-kind="${esc((r.file_title || "").match(/(TV|Movie|OVA|ONA|Special)$/i)?.[1] || "TV")}">
          <span class="ar-label">Название тайтла в имени файла</span>
          <div class="ar-fields">
            <input class="field-input" id="ar-name-input" value="${esc(r.file_title || "")}" placeholder="Название в имени файла (ромадзи или английское)">
            <button class="btn primary" type="submit">Запомнить для тайтла</button>
          </div>
          <div class="ar-chips">${["romaji", "english"].filter(k => r.name_options && r.name_options[k]).map(k => `<button class="ar-chipbtn" type="button" data-name-opt="${esc(r.name_options[k])}" title="Подставить в поле, потом нажмите «Запомнить для тайтла»">${k === "romaji" ? "Ромадзи" : "English"}: ${esc(r.name_options[k])}</button>`).join("")}</div>
          <p class="ar-hint u-m0">Если бот подобрал не то, впишите нужное, оно запомнится для этого тайтла. Если оставить пустым, снова будет автоматически.</p>
        </form>`);
    } catch (e) { out.innerHTML = `<div class="bc-warn">${esc(e.message)}</div>`; }
  }

  const dropTopic = async id => {
    try {
      let last = data;
      for (const tag of data.known_topics.find(t => t.topic_id === id)?.tags || []) last = await apiPost("/archive/topic/delete", { title_tag: tag });
      document.activeElement?.blur?.();
      draw(last);
      toast("Тема отключена.", "success");
    } catch (e) { toast(e.message, "error"); load(); }
  };

  const requeue = async btn => {
    if (!await askConfirm("Вернуть в очередь ВСЕ перенесённые серии и залить заново? Старая копия каждой серии удаляется только после того, как новая успешно залита. На сотню серий уйдёт несколько часов.")) return;
    btn.disabled = true;
    try { await apiPost("/archive/requeue", {}); toast("Серии возвращены в очередь, бот начнёт в течение 30 секунд.", "success"); setTimeout(load, 4000); }
    catch (e) { toast(e.message, "error"); }
    btn.disabled = false;
  };

  const toggleBook = key => {
    const old = $(".sf-open");
    if (old) { old.remove(); $(".sf-book.on")?.setAttribute("aria-expanded", "false"); $(".sf-book.on")?.classList.remove("on"); }
    open = open === key ? "" : key;
    if (!open) return;
    const book = $(`[data-sf-open="${window.CSS.escape(open)}"]`);
    book.classList.add("on");
    book.setAttribute("aria-expanded", "true");
    placeOpen(true);
  };

  const CLICKS = {
    "[data-ar-tab]": b => showTab(b.dataset.arTab),
    "[data-sf-filter]": b => {
      seek.filter = b.dataset.sfFilter;
      root.querySelectorAll("[data-sf-filter]").forEach(x => x.classList.toggle("on", x === b));
      drawn.filters = filtersHtml(list, seek.filter);
      drawShelf(true);
    },
    "[data-sf-close]": () => { const b = $(".sf-book.on"); toggleBook(open); b?.focus({ preventScroll: true }); },
    "[data-sf-open]": b => toggleBook(b.dataset.sfOpen),
    "[data-sf-topic]": b => { $("#ar-topic-search").value = data.known_topics.find(t => String(t.topic_id) === b.dataset.sfTopic)?.tags[0] || ""; filterTopics(); showTab("topics"); },
    "[data-sf-next]": b => {
      const w = list.find(x => x.key === b.dataset.sfNext);
      showTab("next");
      $("#ar-ctx-tag").value = tagOf(w);
      $("#ar-ctx-season").value = w.season;
      $("#ar-ctx-next").value = w.gaps[0] || w.last + 1;
      $("#ar-ctx-next").focus();
    },
    "[data-sf-check]": b => {
      const w = list.find(x => x.key === b.dataset.sfCheck);
      $("#ar-sample").value = `#${tagOf(w)} #${w.season}_сезон #4K #${w.gaps[0] || (w.full ? w.last : w.last + 1)}`;
      $("#ar-preview-out").innerHTML = "";
      showTab("check");
    },
    "[data-name-pref]": b => send("/archive", { name_pref: b.dataset.namePref }, { text: "Сохранено для новых серий." }),
    "[data-hold-release]": b => send("/archive/hold/release", { key: b.dataset.holdRelease }, { btn: b, done: "Уходит" }),
    "[data-hold-drop]": b => send("/archive/hold/drop", { key: b.dataset.holdDrop }, { btn: b, done: "Убрано" }),
    "[data-forget-topic]": b => send("/archive/topic/forget", { topic_id: Number(b.dataset.forgetTopic) }, { btn: b, done: "Убрано" }),
    "[data-name-opt]": b => { $("#ar-name-input").value = `${b.dataset.nameOpt} ${b.closest("form").dataset.kind}`; },
    "#ar-requeue": requeue,
    "#ar-ctx-clear": b => send("/archive/context", { clear: true }, { btn: b, done: "Сброшено" }),
    "#ar-preview": () => runPreview(),
  };
  root.addEventListener("click", e => {
    for (const sel in CLICKS) {
      const b = e.target.closest(sel);
      if (b && root.contains(b)) { CLICKS[sel](b); return; }
    }
  });
  root.addEventListener("input", e => {
    if (e.target.id === "ar-topic-search") filterTopics();
    if (e.target.id === "sf-find") { seek.find = e.target.value; drawShelf(true); }
  });
  root.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    if (e.target.id === "sf-find" && e.target.value) { e.target.value = ""; seek.find = ""; drawShelf(true); }
    else if (tab === "shelf" && open) CLICKS["[data-sf-close]"]();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  root.addEventListener("change", e => {
    const t = e.target;
    if (t.id === "ar-enabled") send("/archive", { enabled: t.checked }, { text: t.checked ? "Автоперенос включён." : "Автоперенос выключен." });
    else if (t.id === "ar-source") send("/archive", { source: t.value }, { text: "Канал сохранён." });
    else if (t.id === "ar-target") send("/archive", { target: t.value }, { text: "Группа сохранена." });
    else if (t.dataset.topicUse) {
      const id = Number(t.dataset.topicUse);
      const tag = $(`[data-topic-tag="${id}"]`).value.trim();
      if (!t.checked) dropTopic(id);
      else if (!tag) { t.checked = false; toast("Впишите название тайтла как в хештеге.", "error"); }
      else send("/archive/topic", { title_tag: tag, topic_id: id }, { text: "Тема подключена." });
    }
  });
  root.addEventListener("submit", async e => {
    e.preventDefault();
    const btn = e.target.querySelector("[type=submit]");
    if (e.target.id === "ar-ctx") {
      send("/archive/context", { title_tag: $("#ar-ctx-tag").value, season: $("#ar-ctx-season").value, quality: $("#ar-ctx-quality").value, next_episode: $("#ar-ctx-next").value }, { btn, done: "Сохранено" });
    } else if (e.target.id === "ar-bind") {
      await send("/archive/topic", { title_tag: $("#ar-tag").value, topic_id: $("#ar-topic").value }, { text: "Тема привязана." });
      btn.disabled = false;
    } else if (e.target.id === "ar-name") {
      btn.disabled = true;
      try {
        await apiPost("/archive/name", { title_tag: e.target.dataset.tag, name: $("#ar-name-input").value });
        await pressDone(btn, "Запомнил", 700);
        runPreview();
      } catch (err) { toast(err.message, "error"); btn.disabled = false; }
    }
  });

  if (window.ResizeObserver) {
    let width = 0;
    const seats = new window.ResizeObserver(([entry]) => {
      const now = Math.round(entry.contentRect.width);
      if (now && now !== width) { width = now; if (tab === "shelf") seatOpen(); }
    });
    seats.observe(root);
  }
  const timer = setInterval(() => {
    if (!root.isConnected) { clearInterval(timer); return; }
    if (data && !document.hidden && root.offsetParent) load();
  }, POLL_MS);

  root.innerHTML = `<div class="no-assignee">Загружаю…</div>`;
  await load();
}
