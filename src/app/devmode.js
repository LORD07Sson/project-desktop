
import { state } from "./state.js";
import { apiGet, apiPost, askConfirm, openSheet, toast } from "./api.js";
import { esc, relTime } from "./utils.js";
import { actionLabel, cleanDetail, forgetPeopleNames } from "./people-names.js";
import { openExternal } from "./tauri.js";
import { openReportDetail } from "./report-detail.js";
import { openDmWith } from "./messages.js";
import { switchTab } from "./tabs.js";

const DEV_MODE_KEY = "project-dev-mode";

export function isDevModeOn() {
  try { return localStorage.getItem(DEV_MODE_KEY) === "1"; } catch (_) { return false; }
}
export function setDevModeOn(on) {
  try { localStorage.setItem(DEV_MODE_KEY, on ? "1" : "0"); } catch (_) {}
}
export function devModeActive() { return !!state.isDeveloper && isDevModeOn(); }

export function devPanelHtml(d) {
  return `
    <div class="dev-head"><span class="kd-label">Служебные данные</span><span class="dev-tag">режим разработчика</span></div>
    <div class="dev-bento">
      <div class="dev-bcell wide">
        <div class="h">Идентификаторы</div>
        <div class="dev-ids">
          <button class="dev-id" data-copy="${esc(String(d.telegram_id))}" title="Копировать"><span>telegram_id</span><b>${d.telegram_id}</b></button>
          <button class="dev-id" data-copy="${d.internal_id != null ? d.internal_id : ""}" title="Копировать"><span>internal id</span><b>${d.internal_id != null ? d.internal_id : "—"}</b></button>
          <div class="dev-id static"><span>в базе с</span><b class="plain">${esc(d.created_at || "—")}</b></div>
        </div>
      </div>
      <div class="dev-bcell wide">
        <div class="h">Быстрые действия</div>
        <div class="dev-actions">
          ${String(d.telegram_id) !== String(state.telegramId) ? `<button class="btn" data-dev-dm>Написать в чате</button>` : ""}
          ${d.username ? `<button class="btn" data-dev-tg>Открыть в Telegram</button><button class="btn" data-copy="@${esc(d.username)}">Скопировать @${esc(d.username)}</button>` : ""}
          <button class="btn" data-dev-json>Скопировать все данные</button>
        </div>
      </div>
      <div class="dev-bcell">
        <div class="h">Имя в команде</div>
        <div class="dev-inline-row">
          <input type="text" id="dev-name-input" class="field-input" maxlength="40" placeholder="Пусто — имя из Telegram">
          <button id="dev-name-save" class="dev-save-btn">Сохранить</button>
        </div>
      </div>
      <div class="dev-bcell">
        <div class="h">Цель месяца</div>
        <div class="dev-inline-row">
          <input type="number" id="dev-goal-input" class="field-input" min="0" max="500" placeholder="0 — без цели">
          <button id="dev-goal-save" class="dev-save-btn">Сохранить</button>
        </div>
      </div>
      <div class="dev-bcell wide">
        <div class="h">Положение баннера</div>
        <div class="dev-inline-row">
          <input type="range" id="dev-banner-input" min="0" max="100" value="${Number(d.banner_pos_y ?? 50)}" aria-label="Положение баннера по вертикали">
          <span class="dev-range-val" id="dev-banner-val">${Number(d.banner_pos_y ?? 50)}%</span>
          <button id="dev-banner-save" class="dev-save-btn">Сохранить</button>
        </div>
      </div>
      <div class="dev-bcell wide" id="dev-overdue" hidden>
        <div class="h">Просроченные серии</div>
        <div class="dev-hint" id="dev-overdue-list"></div>
        <div class="dev-actions">
          <input type="date" id="dev-overdue-date" class="field-input" aria-label="Новый срок">
          <button class="dev-save-btn" id="dev-overdue-move">Дать личный срок</button>
          <button class="btn danger" id="dev-overdue-clear">Снять просрочку</button>
        </div>
      </div>
      <div class="dev-bcell wide">
        <div class="h">Последние действия</div>
        <div class="dev-acts" id="dev-acts"><div class="dev-hint">загружаю…</div></div>
      </div>
      <div class="dev-bcell wide">
        <div class="h">Профиль</div>
        <div class="dev-hint">Специализации назначаются через «Роли» в карточке участника.</div>
        <input type="text" id="dev-status-input" class="field-input" maxlength="80" placeholder="Короткий статус" value="${esc(d.status_text || "")}">
        <textarea id="dev-bio-input" class="field-textarea" maxlength="300" placeholder="О себе">${esc(d.bio || "")}</textarea>
        <button id="dev-profile-save" class="dev-save-btn">Сохранить</button>
      </div>
      <div class="dev-bcell">
        <div class="h">Дата вступления</div>
        <div class="dev-inline-row">
          <input type="text" inputmode="numeric" maxlength="10" placeholder="дд.мм.гггг" autocomplete="off" id="dev-joined-input" class="field-input" value="${esc((d.created_at || "").slice(0, 10).split("-").reverse().join("."))}">
          <button id="dev-joined-save" class="dev-save-btn">Сохранить</button>
        </div>
      </div>
      <div class="dev-bcell">
        <div class="h">Выдать награду</div>
        <div class="dev-inline-row dev-badge-row">
          <input type="text" id="dev-badge-icon" class="field-input" placeholder="🐉" maxlength="8">
          <input type="text" id="dev-badge-label" class="field-input" placeholder="Название" maxlength="60">
          <button id="dev-badge-grant" class="dev-save-btn">Выдать</button>
        </div>
      </div>
    </div>
  `;
}

function fillDevOverdue(root, telegramId, list) {
  const card = root.querySelector("#dev-overdue");
  if (!card || !list.length) return;
  card.hidden = false;
  const host = card.querySelector("#dev-overdue-list");
  host.innerHTML = `<div class="dev-od-chips">${list.map(r => {
    const dt = String(r.deadline || "").slice(5, 10).split("-").reverse().join(".");
    return `<button type="button" class="dev-od-chip" data-dev-report="${esc(r.public_id)}" title="Открыть ${esc(r.public_id)} · срок ${esc(r.deadline || "")}"><b>${esc(r.public_id)}</b><span>${esc(r.title || "")}</span>${dt ? `<i>${esc(dt)}</i>` : ""}</button>`;
  }).join("")}</div>`;
  host.querySelectorAll("[data-dev-report]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.devReport)));
  const date = card.querySelector("#dev-overdue-date");
  date.min = new Date().toISOString().slice(0, 10);
  const run = async deadline => {
    const what = deadline ? `Дать личный срок ${deadline}` : "Снять просрочку";
    if (!await askConfirm(`${what} этому человеку по сериям: ${list.length}? Меняется только у него, общий срок отчётов и остальные исполнители не меняются.`, { yes: "Применить" })) return;
    try {
      const r = await apiPost(`/dev/user/${telegramId}/clear-overdue`, { deadline });
      toast(`Изменено серий: ${r.changed}.`);
      card.dispatchEvent(new CustomEvent("dev-saved", { bubbles: true }));
    } catch (e) { toast(`Не удалось изменить: ${e.message}`, "error"); }
  };
  card.querySelector("#dev-overdue-move").addEventListener("click", () => {
    if (!date.value) { toast("Выберите новую дату.", "error"); return; }
    run(date.value);
  });
  card.querySelector("#dev-overdue-clear").addEventListener("click", () => run(""));
}

function cleanActTitle(raw) {
  let title = String(actionLabel(raw) || "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, "").replace(/\s+/g, " ").trim();
  title = title.replace(/сдал\(а\)/gi, "сдал этап");
  let src = "";
  const sm = title.match(/\s*\((десктоп|мини-апп|бот|desktop|mini-app|miniapp|bot|телеграм|telegram|веб|web|приложение)\)\s*$/i);
  if (sm) { src = sm[1]; title = title.slice(0, sm.index).trim(); }
  return { title, src };
}

async function fillDevExtra(root, telegramId) {
  const box = root.querySelector("#dev-acts");
  if (!box) return;
  let x;
  try { x = await apiGet(`/dev/user/${telegramId}/extra`); }
  catch (e) { box.innerHTML = `<div class="dev-hint">Не удалось загрузить: ${esc(e.message)}</div>`; return; }
  if (!box.isConnected) return;
  const goal = root.querySelector("#dev-goal-input");
  if (goal) goal.value = x.monthly_goal || 0;
  const name = root.querySelector("#dev-name-input");
  if (name) name.value = x.display_name || "";
  fillDevOverdue(root, telegramId, x.overdue || []);
  const evs = x.events || [];
  const users = state.users && state.users.length ? state.users : ((await apiGet("/assignable-users").catch(() => null))?.users || []);
  const byId = new Map(users.map(u => [Number(u.id), u.name]));
  const detailText = d => { const m = String(d).match(/^U-0*(\d+)$/); return (m && byId.get(Number(m[1]))) || cleanDetail(d); };
  if (!box.isConnected) return;
  box.innerHTML = evs.length ? evs.map(ev => {
    const { title, src } = cleanActTitle(ev.action);
    const det = ev.detail ? detailText(ev.detail) : "";
    return `
    <button type="button" class="dev-act" data-dev-report="${esc(ev.public_id || "")}">
      <span class="dev-act-top"><b>${esc(title)}</b>${src ? `<i class="dev-act-src">${esc(src)}</i>` : ""}<time>${esc(relTime(ev.created_at))}</time></span>
      ${det ? `<span class="dev-act-det">${esc(det)}</span>` : ""}
      <small>${ev.public_id ? `<span class="dev-act-id">${esc(ev.public_id)}</span>` : ""}${esc(ev.title || "")}</small>
    </button>`;
  }).join("") : `<div class="dev-hint">Действий пока нет.</div>`;
  box.querySelectorAll("[data-dev-report]").forEach(b => b.addEventListener("click", () => {
    openReportDetail(b.dataset.devReport);
  }));
}

function wireSave(root, sel, send, done, onSaved) {
  const btn = root.querySelector(sel);
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await send();
      toast(done);
      if (onSaved) await onSaved();
    } catch (e) { toast(`Не удалось сохранить: ${e.message}`, "error"); }
    finally { btn.disabled = false; }
  });
}

export function wireDevPanel(root, telegramId, onSaved, d) {
  fillDevExtra(root, telegramId);
  root.querySelector("#dev-overdue")?.addEventListener("dev-saved", () => { if (onSaved) onSaved(); });
  root.querySelector("[data-dev-dm]")?.addEventListener("click", () => {
    openDmWith(telegramId);
    switchTab("messages");
  });
  root.querySelector("[data-dev-tg]")?.addEventListener("click", () => {
    openExternal(`https://t.me/${encodeURIComponent(d.username)}`).catch(e => toast(`Не удалось открыть Telegram: ${e}`, "error"));
  });
  root.querySelector("[data-dev-json]")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(d, null, 2)); toast("Данные скопированы."); }
    catch (_) { toast("Не удалось скопировать.", "error"); }
  });
  wireSave(root, "#dev-name-save", async () => {
    await apiPost(`/dev/user/${telegramId}/profile`, { display_name: root.querySelector("#dev-name-input").value });
    forgetPeopleNames();
  }, "Имя сохранено.", onSaved);
  wireSave(root, "#dev-goal-save", () => apiPost(`/dev/user/${telegramId}/goal`, { goal: Number(root.querySelector("#dev-goal-input").value) || 0 }), "Цель сохранена.", onSaved);
  const bannerRange = root.querySelector("#dev-banner-input");
  const bannerVal = root.querySelector("#dev-banner-val");
  if (bannerRange && bannerVal) {
    bannerRange.addEventListener("input", () => { bannerVal.textContent = `${bannerRange.value}%`; });
  }
  wireSave(root, "#dev-banner-save", () => apiPost(`/dev/user/${telegramId}/profile`, { banner_pos_y: Number(root.querySelector("#dev-banner-input").value) }), "Положение сохранено.", onSaved);
  root.querySelectorAll("[data-copy]").forEach(btn => btn.addEventListener("click", async () => {
    const v = btn.dataset.copy;
    if (!v) return;
    try { await navigator.clipboard.writeText(v); toast("Скопировано."); } catch (_) { toast("Не удалось скопировать.", "error"); }
  }));
  const profileBtn = root.querySelector("#dev-profile-save");
  if (profileBtn) profileBtn.addEventListener("click", async () => {
    const status_text = root.querySelector("#dev-status-input").value;
    const bio = root.querySelector("#dev-bio-input").value;
    profileBtn.disabled = true;
    try {
      await apiPost(`/dev/user/${telegramId}/profile`, { status_text, bio });
      toast("Сохранено.");
      if (onSaved) await onSaved();
    } catch (e) { toast(`Не удалось сохранить: ${e.message}`, "error"); }
    finally { profileBtn.disabled = false; }
  });

  root.querySelector("#dev-joined-input")?.addEventListener("input", e => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 8);
    e.target.value = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(".");
  });
  const joinedBtn = root.querySelector("#dev-joined-save");
  if (joinedBtn) joinedBtn.addEventListener("click", async () => {
    const dm = root.querySelector("#dev-joined-input").value.trim().match(/^(\d\d)\.(\d\d)\.(\d{4})$/);
    if (!dm || +dm[2] < 1 || +dm[2] > 12 || +dm[1] < 1 || +dm[1] > 31) { toast("Укажите дату в виде дд.мм.гггг.", "error"); return; }
    const date = `${dm[3]}-${dm[2]}-${dm[1]}`;
    joinedBtn.disabled = true;
    try {
      await apiPost(`/dev/user/${telegramId}/joined`, { date });
      toast("Дата вступления обновлена.");
      if (onSaved) await onSaved();
    } catch (e) { toast(`Не удалось сохранить дату: ${e.message}`, "error"); }
    finally { joinedBtn.disabled = false; }
  });

  const badgeBtn = root.querySelector("#dev-badge-grant");
  if (badgeBtn) badgeBtn.addEventListener("click", async () => {
    const icon = root.querySelector("#dev-badge-icon").value || "🏅";
    const label = root.querySelector("#dev-badge-label").value.trim();
    if (!label) { toast("Нужно название награды.", "error"); return; }
    badgeBtn.disabled = true;
    try {
      await apiPost(`/dev/user/${telegramId}/badge`, { icon, label });
      toast("Награда выдана.");
      if (onSaved) await onSaved();
    } catch (e) { toast(`Не удалось выдать награду: ${e.message}`, "error"); }
    finally { badgeBtn.disabled = false; }
  });
}

const REPORT_DOCS = {
  id: "Внутренний номер записи в базе. На него ссылаются файлы, заметки и журнал, поэтому не меняется.",
  public_id: "Номер отчёта, который видит команда, например R-000063.",
  user_id: "Внутренний номер того, кто создал отчёт. Это не Telegram ID.",
  title: "Короткое название отчёта: тайтл и номер серии.",
  status: "Текущий статус. draft — черновик, review — озвучка, revision — перезапись, working — в работе, completed — завершено, cancelled — отменено. Меняется кнопками вверху карточки.",
  created_at: "Когда отчёт создан. От этой даты начинается полоса в календаре. Время в UTC.",
  updated_at: "Когда запись менялась в последний раз. Время в UTC.",
  priority: "Приоритет: normal — обычный, high — высокий, urgent — срочный. Меняется в блоке «Детали».",
  deadline: "Срок сдачи. Меняется в блоке «Срок».",
  deadline_reminder_sent: "Старая отметка: напоминал ли бот о сроке. 0 — нет.",
  deadline_reminder_stage: "Этап напоминаний о сроке, до которого бот уже дошёл. 0 — ещё не напоминал.",
  overdue_notified: "Сообщал ли бот о просрочке: 1 — да, 0 — нет.",
  overdue_notified_at: "День последнего сообщения о просрочке.",
  pipeline_roles: "Цепочка работы в виде «роль:внутренний номер человека» через запятую. «~параллельно» в начале значит, что этап делают одновременно. Меняется через «изменить» в разделе «Пайплайн».",
  pipeline_stage: "Номер текущего этапа цепочки, счёт с нуля. Отметки о сдаче от этого числа сами не меняются.",
  title_id: "Номер тайтла, к которому относится отчёт. Пусто — отчёт без тайтла.",
  work_role: "Роль, для которой заведена эта работа. Пусто — не указана.",
  title_episode_id: "Номер серии тайтла, откуда берутся общие равки и исходники. Пусто — серия не привязана.",
};

const TITLE_DOCS = {
  id: "Внутренний номер тайтла в базе.",
  season_id: "Номер сезона, в котором находится тайтл.",
  name: "Название тайтла в команде.",
  created_by: "Внутренний номер того, кто добавил тайтл. Это не Telegram ID.",
  created_at: "Когда тайтл добавлен. Время в UTC.",
  poster_url: "Адрес постера.",
  shiki_id: "Номер тайтла на Shikimori: оттуда берутся описание, жанры и серии, по нему же работает плеер.",
  anilist_id: "Номер тайтла на AniList, второй источник данных.",
  meta_synced_at: "Когда данные тайтла обновлялись с внешних сайтов. После смены привязки очищается.",
  intro_file_id: "Файл заставки в хранилище.",
  intro_file_name: "Имя файла заставки.",
  watermark_file_id: "Файл логотипа в хранилище.",
  watermark_file_name: "Имя файла логотипа.",
  watermark_corner: "В каком углу видео стоит логотип.",
  watermark_opacity: "Прозрачность логотипа.",
  watermark_scale: "Размер логотипа.",
  watermark_x: "Сдвиг логотипа по горизонтали.",
  watermark_y: "Сдвиг логотипа по вертикали.",
};

function rawValueHtml(k, v) {
  if (v == null || v === "") return `<span class="dev-raw-nil">—</span>`;
  const str = String(v);
  if (k === "pipeline_roles" && str.includes(",")) {
    const items = str.split(",").map(s => s.trim()).filter(Boolean);
    return `<span class="dev-raw-pills">${items.map(it => {
      const [role, uid] = it.split(":");
      return `<span class="dev-raw-pill">${esc(role)}${uid ? ` <i>#${esc(uid)}</i>` : ""}</span>`;
    }).join("")}</span>`;
  }
  return esc(str);
}

function rawHtml(row, editable = {}, docs = {}) {
  return `<div class="dev-raw-card"><dl class="dev-raw">${Object.entries(row).map(([k, v]) => {
    const nil = v == null || v === "";
    return `<div class="dev-raw-row" data-raw-k="${esc(k.toLowerCase())}">
      <dt>${docs[k] ? `<details class="dev-doc"><summary><span>${esc(k)}</span><i class="dev-doc-q" aria-hidden="true">?</i></summary><p>${esc(docs[k])}</p></details>` : `<span>${esc(k)}</span>`}</dt>
      <dd><button type="button" class="dev-raw-v${nil ? " nil" : ""}" data-copy="${esc(String(v ?? ""))}" title="${nil ? "" : "Нажмите, чтобы скопировать"}">${rawValueHtml(k, v)}</button>${editable[k] ? `<button type="button" class="dev-raw-edit" data-dev-edit="${esc(k)}">изменить</button>` : ""}</dd>
    </div>`;
  }).join("")}</dl></div>`;
}

const REPORT_EDITABLE = {
  title: "Короткое название, от 1 до 200 знаков",
  created_at: "ГГГГ-ММ-ДД ЧЧ:ММ:СС",
  user_id: "ID того, кто создал отчёт (внутренний, не Telegram)",
  title_id: "ID тайтла; пусто — без тайтла",
  title_episode_id: "ID серии тайтла; пусто — без привязки",
  work_role: "Роль; пусто — без роли",
  pipeline_stage: "Номер этапа, целое число от нуля",
  deadline_reminder_sent: "Целое число от нуля",
  deadline_reminder_stage: "Целое число от нуля",
  overdue_notified: "Целое число от нуля",
  overdue_notified_at: "ГГГГ-ММ-ДД; пусто — не напоминали",
};

function editReportField(publicId, field, current, onSaved) {
  const overlay = openSheet(`
    <h2>${esc(field)}</h2>
    <p class="tn-hint">${esc(publicId)}. ${esc(REPORT_EDITABLE[field])}. Правка идёт напрямую в базу, без уведомлений, и записывается в журнал.</p>
    <div class="row"><input type="text" id="dev-field-value" value="${esc(String(current ?? ""))}" aria-label="Новое значение"></div>
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dev-field-save">Сохранить</button>
    </div>`);
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  const save = overlay.querySelector("#dev-field-save");
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await apiPost(`/dev/report/${encodeURIComponent(publicId)}/field`, { field, value: overlay.querySelector("#dev-field-value").value });
      overlay.remove();
      toast("Поле сохранено.");
      onSaved();
    } catch (e) { toast(`Не удалось сохранить: ${e.message}`, "error"); save.disabled = false; }
  });
}

function wireCopy(box, row) {
  const copy = async text => {
    try { await navigator.clipboard.writeText(text); toast("Скопировано."); }
    catch (_) { toast("Не удалось скопировать.", "error"); }
  };
  box.querySelectorAll("[data-copy]").forEach(b => b.addEventListener("click", () => { if (b.dataset.copy) copy(b.dataset.copy); }));
  box.querySelector("[data-dev-json]")?.addEventListener("click", () => copy(JSON.stringify(row, null, 2)));
}

export async function fillReportDevPanel(box, publicId) {
  box.innerHTML = `<div class="dev-hint">загружаю…</div>`;
  let row;
  try { row = await apiGet(`/dev/report/${encodeURIComponent(publicId)}/raw`); }
  catch (e) { box.innerHTML = `<div class="dev-hint">Не удалось загрузить: ${esc(e.message)}</div>`; return; }
  box.innerHTML = `
    <div class="dev-actions dev-actions-top">
      <button class="btn" data-dev-json>Скопировать JSON</button>
      <button class="btn" data-dev-reset title="Бот снова напомнит о сроке и просрочке">Сбросить напоминания</button>
      <input type="search" class="field-input dev-raw-q" id="dev-raw-q" placeholder="Фильтр полей…" aria-label="Фильтр полей">
    </div>
    ${rawHtml(row, REPORT_EDITABLE, REPORT_DOCS)}`;
  wireCopy(box, row);
  box.querySelector("#dev-raw-q")?.addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    box.querySelectorAll(".dev-raw-row").forEach(r => {
      r.hidden = !!q && !r.dataset.rawK.includes(q) && !r.textContent.toLowerCase().includes(q);
    });
  });
  box.querySelectorAll("[data-dev-edit]").forEach(b => b.addEventListener("click", () => {
    editReportField(publicId, b.dataset.devEdit, row[b.dataset.devEdit], () => fillReportDevPanel(box, publicId));
  }));
  box.querySelector("[data-dev-reset]").addEventListener("click", async () => {
    if (!await askConfirm(`Сбросить напоминания для ${publicId}? Бот сможет снова написать исполнителям о сроке и просрочке.`, { yes: "Сбросить", danger: true })) return;
    try {
      await apiPost(`/dev/report/${encodeURIComponent(publicId)}/reset-reminders`, {});
      toast("Напоминания сброшены.");
      fillReportDevPanel(box, publicId);
    } catch (e) { toast(`Не удалось сбросить: ${e.message}`, "error"); }
  });
}

export async function appendTitleDevPanel(sheet, titleId) {
  const box = document.createElement("section");
  box.className = "tpg-dev";
  sheet.querySelector(".tpg")?.appendChild(box);
  const fill = async () => {
    let row;
    try { row = await apiGet(`/dev/title/${titleId}/raw`); }
    catch (e) { box.innerHTML = `<div class="dev-hint">Не удалось загрузить служебные данные: ${esc(e.message)}</div>`; return; }
    box.innerHTML = `
      <div class="dev-head"><span class="kd-label">Служебные данные</span><span class="dev-tag">режим разработчика</span></div>
      <div class="dev-binding">
        <label>Shikimori ID<input type="number" min="1" class="field-input" id="dev-shiki" value="${esc(String(row.shiki_id ?? ""))}"></label>
        <label>AniList ID<input type="number" min="1" class="field-input" id="dev-anilist" value="${esc(String(row.anilist_id ?? ""))}"></label>
        <button class="dev-save-btn" id="dev-binding-save">Сохранить привязку</button>
        <button class="btn" data-dev-json>Скопировать запись</button>
      </div>
      ${rawHtml(row, {}, TITLE_DOCS)}`;
    wireCopy(box, row);
    const save = box.querySelector("#dev-binding-save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await apiPost(`/dev/title/${titleId}/binding`, { shiki_id: box.querySelector("#dev-shiki").value, anilist_id: box.querySelector("#dev-anilist").value });
        toast("Привязка сохранена.");
        fill();
      } catch (e) { toast(`Не удалось сохранить: ${e.message}`, "error"); save.disabled = false; }
    });
  };
  await fill();
}
