
import { apiGet, apiPost, apiDelete, openSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { openNoticeEditor } from "./team-notice.js";
import { openTicketsSheet } from "./tickets.js";
import { openBirthdaysSheet } from "./birthdays.js";
import { openRolesSheet } from "./roles.js";
import { openAdminLogSheet } from "./admin-log.js";
import { openChannelPostSheet } from "./channel-post.js";
import { openMentionsSheet } from "./mentions.js";
import { openPublishRequestsSheet, fetchPendingPublishCount } from "./publish-requests.js";
import { can } from "./state.js";
import { esc, plural } from "./utils.js";
import { avatarHtml, loadAvatars } from "./profile.js";

const ADM_IC = {
  shield: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  chev: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`,
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6"/></svg>`,
  send: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>`,
  users: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.2A4.5 4.5 0 0 1 21 19"/></svg>`,
  cake: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13h16v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6Z"/><path d="M4 13c0-2 2-3 4-3h8c2 0 4 1 4 3M12 10V6M12 4c.8.8.8 1.6 0 2-.8-.4-.8-1.2 0-2Z"/></svg>`,
  ticket: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 3V6Z"/></svg>`,
  key: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v3M15 12v2"/></svg>`,
  at: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-3.2 6.9"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  log: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
};

function fmtBytes(n) {
  if (n == null) return "—";
  const units = ["Б", "КБ", "МБ", "ГБ"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + " " + units[i];
}

function accessRowHtml(u) {
  const tag = u.is_owner
    ? `<span class="dev-pill">DEV</span>`
    : (u.is_admin ? `<span class="adm-role-pill">админ</span>` : "");
  const label = u.name || `ID ${u.telegram_id}`;
  return `<div class="adm-user-row" data-adm-q="${esc(`${label} ${u.telegram_id}`.toLowerCase())}">
    ${avatarHtml(u.telegram_id, u.name, "sm")}
    <div class="adm-user-main">
      <span class="adm-user-name">${esc(label)}${tag}</span>
    </div>
    <button type="button" class="adm-id-pill" data-copy-id="${u.telegram_id}" title="Скопировать ID">${u.telegram_id}</button>
    ${u.is_admin ? `<span class="adm-lock-pill">защищён</span>` : `<button type="button" class="adm-revoke" data-access-revoke="${u.telegram_id}">Отозвать</button>`}
  </div>`;
}

export async function openAdminPanel() {
  const overlay = openSheet(`<div class="ta-loading"><h2>Админ-панель</h2>${dialogSkeletonHtml(6)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "adm-sheet");
  let accessQuery = "";

  async function refreshAccess() {
    const slot = sheet.querySelector("#admin-access-slot");
    if (!slot) return;
    try {
      const res = await apiGet("/admin/access");
      const users = res.users || [];
      slot.innerHTML = `
        <div class="ta-sec-head">
          <h3>Доступ к боту</h3>
          <span class="ta-sec-n">${users.length}</span>
        </div>
        ${users.length > 4 ? `
          <div class="ta-search-wrap adm-search">
            ${ADM_IC.search}
            <input id="adm-access-q" class="ta-search" type="search" value="${esc(accessQuery)}" placeholder="Поиск по имени или Telegram ID…" autocomplete="off" spellcheck="false">
          </div>` : ""}
        <div class="adm-users-list" id="adm-users-list">
          ${users.length ? users.map(accessRowHtml).join("") : `<div class="ta-empty"><b>Список доступа пуст</b></div>`}
        </div>
        <div class="ta-dock adm-add-dock">
          <div class="ta-dock-row">
            <input type="number" id="access-add-id" class="ta-input" placeholder="telegram_id, например 123456789">
            <button type="button" class="btn primary ta-btn-ic" id="access-add-btn">${ADM_IC.plus}<span>Выдать</span></button>
          </div>
        </div>
      `;
      loadAvatars(slot);
      const applyQ = () => {
        const needle = accessQuery.trim().toLowerCase();
        slot.querySelectorAll("[data-adm-q]").forEach(row => {
          row.hidden = !!needle && !(row.dataset.admQ || "").includes(needle);
        });
      };
      applyQ();
      slot.querySelector("#adm-access-q")?.addEventListener("input", ev => {
        accessQuery = ev.target.value;
        applyQ();
      });
      slot.querySelectorAll("[data-copy-id]").forEach(btn => {
        btn.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(btn.dataset.copyId); toast(`ID ${btn.dataset.copyId} скопирован.`); }
          catch (_) { toast("Не удалось скопировать.", "error"); }
        });
      });
      slot.querySelectorAll("[data-access-revoke]").forEach(btn => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.accessRevoke;
          if (!await askConfirm(`Отозвать доступ у ${id}?`)) return;
          btn.disabled = true;
          try {
            const r = await apiDelete(`/admin/access/${id}`);
            toast(r.removed ? "Доступ отозван." : (r.pending_approval ? "Отправлено владельцу на подтверждение." : "Не удалось отозвать."));
            await refreshAccess();
          } catch (e) { toast(`Не удалось отозвать: ${e.message}`, "error"); btn.disabled = false; }
        });
      });
      const addBtn = slot.querySelector("#access-add-btn");
      const doAdd = async () => {
        if (addBtn.disabled) return;
        const input = slot.querySelector("#access-add-id");
        const id = parseInt(input.value, 10);
        if (!Number.isInteger(id) || id <= 0) { toast("Введите положительный telegram_id числом.", "error"); return; }
        addBtn.disabled = true;
        try {
          const r = await apiPost("/admin/access", { telegram_id: id });
          toast(r.added ? "Доступ выдан." : (r.pending_approval ? "Отправлено владельцу на подтверждение." : "Уже был допущен."));
          await refreshAccess();
        } catch (e) {
          toast(`Не удалось выдать: ${e.message}`, "error");
          addBtn.disabled = false;
        }
      };
      addBtn.addEventListener("click", doAdd);
      slot.querySelector("#access-add-id").addEventListener("keydown", ev => {
        if (ev.key === "Enter") { ev.preventDefault(); doAdd(); }
      });
    } catch (e) {
      slot.innerHTML = `<div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div>`;
    }
  }

  async function refreshSystem() {
    const slot = sheet.querySelector("#admin-system-slot");
    const reqSlot = sheet.querySelector("#admin-requests-slot");
    const subEl = sheet.querySelector("#adm-head-sub");
    if (!slot) return;
    try {
      const [s, pendingPublish] = await Promise.all([apiGet("/admin/system"), fetchPendingPublishCount()]);
      const ffmpegOk = s.ffmpeg_available && s.ffprobe_available;
      if (subEl) {
        subEl.textContent = `${s.allowed_users_count} ${plural(s.allowed_users_count, "участник", "участника", "участников")} · БД ${fmtBytes(s.db_size_bytes)} · ${ffmpegOk ? "ffmpeg OK" : "ffmpeg нет"}`;
      }
      slot.innerHTML = `
        <div class="ta-kpi"><span>Допущено</span><b>${s.allowed_users_count}</b></div>
        <div class="ta-kpi${s.schema_up_to_date ? " is-ok" : " is-warn"}"><span>Схема БД</span><b>${s.schema_version}/${s.schema_total}</b></div>
        <div class="ta-kpi"><span>Размер базы</span><b>${esc(fmtBytes(s.db_size_bytes))}</b></div>
        <div class="ta-kpi${ffmpegOk ? " is-ok" : " is-warn"}"><span>ffmpeg / ffprobe</span><b>${ffmpegOk ? "OK" : "Нет"}</b></div>
      `;
      if (reqSlot) {
        reqSlot.innerHTML = `
          ${can("publish.review") ? `<button type="button" class="adm-nav-btn" id="btn-open-publish-requests">
            <span class="adm-nav-ic">${ADM_IC.upload}</span>
            <span class="adm-nav-txt"><b>Заявки на заливку</b><small>Kodik и Anime 365 от звукарей</small></span>
            ${pendingPublish ? `<span class="adm-badge is-warn">${pendingPublish}</span>` : ""}
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>` : ""}
          <button type="button" class="adm-nav-btn" id="btn-open-access-requests">
            <span class="adm-nav-ic">${ADM_IC.key}</span>
            <span class="adm-nav-txt"><b>Заявки на доступ</b><small>Новые запросы в бота</small></span>
            ${s.pending_access_requests ? `<span class="adm-badge is-warn">${s.pending_access_requests}</span>` : ""}
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>
          ${s.is_owner ? `<button type="button" class="adm-nav-btn" id="btn-open-owner-requests">
            <span class="adm-nav-ic">${ADM_IC.check}</span>
            <span class="adm-nav-txt"><b>На подтверждении</b><small>Действия админов</small></span>
            ${s.pending_owner_requests ? `<span class="adm-badge is-warn">${s.pending_owner_requests}</span>` : ""}
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>` : ""}
          <button type="button" class="adm-nav-btn" id="btn-open-tickets">
            <span class="adm-nav-ic">${ADM_IC.ticket}</span>
            <span class="adm-nav-txt"><b>Тикеты поддержки</b><small>Переписка с участниками</small></span>
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>
          <button type="button" class="adm-nav-btn" id="btn-open-mentions">
            <span class="adm-nav-ic">${ADM_IC.at}</span>
            <span class="adm-nav-txt"><b>Упоминания</b><small>Поднять в рабочем чате</small></span>
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>
          ${s.is_owner ? `<button type="button" class="adm-nav-btn" id="btn-open-admin-log">
            <span class="adm-nav-ic">${ADM_IC.log}</span>
            <span class="adm-nav-txt"><b>Журнал действий</b><small>История админов</small></span>
            <span class="ta-chev">${ADM_IC.chev}</span>
          </button>` : ""}
        `;
        reqSlot.querySelector("#btn-open-publish-requests")?.addEventListener("click", async () => {
          await openPublishRequestsSheet();
          refreshSystem();
        });
        reqSlot.querySelector("#btn-open-tickets").addEventListener("click", () => openTicketsSheet());
        reqSlot.querySelector("#btn-open-access-requests").addEventListener("click", openAccessRequestsSheet);
        reqSlot.querySelector("#btn-open-mentions").addEventListener("click", () => openMentionsSheet());
        reqSlot.querySelector("#btn-open-owner-requests")?.addEventListener("click", openOwnerRequestsSheet);
        reqSlot.querySelector("#btn-open-admin-log")?.addEventListener("click", openAdminLogSheet);
      }
    } catch (e) {
      slot.innerHTML = `<div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div>`;
      if (reqSlot) reqSlot.innerHTML = `<div class="ta-empty is-err">Не удалось загрузить</div>`;
    }
  }

  sheet.innerHTML = `
    <div class="ta-head ta-head-season">
      <div class="ta-head-top">
        <div class="ta-head-main">
          <span class="ta-head-ic">${ADM_IC.shield}</span>
          <div class="ta-head-txt">
            <h2>Админ-панель</h2>
            <p id="adm-head-sub">Доступ команды, очереди и состояние сервера</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${ADM_IC.close}</button>
      </div>
      <div class="ta-kpis" id="admin-system-slot">${dialogSkeletonHtml(1)}</div>
    </div>
    <div class="ta-body">
      <div class="adm-grid">
        <section class="ta-card adm-access-card" id="admin-access-slot">${dialogSkeletonHtml(5)}</section>
        <div class="adm-side">
          <section class="ta-card">
            <div class="ta-sec-head"><h3>Очереди и контроль</h3></div>
            <div class="adm-nav-list" id="admin-requests-slot">${dialogSkeletonHtml(3)}</div>
          </section>
          <section class="ta-card">
            <div class="ta-sec-head"><h3>Инструменты</h3></div>
            <div class="adm-nav-list">
              <button type="button" class="adm-nav-btn" id="btn-open-notice">
                <span class="adm-nav-ic">${ADM_IC.pin}</span>
                <span class="adm-nav-txt"><b>Объявление</b><small>Строка в боте и над вкладками</small></span>
                <span class="ta-chev">${ADM_IC.chev}</span>
              </button>
              <button type="button" class="adm-nav-btn" id="btn-open-post">
                <span class="adm-nav-ic">${ADM_IC.send}</span>
                <span class="adm-nav-txt"><b>Пост в канал</b><small>Конструктор с превью</small></span>
                <span class="ta-chev">${ADM_IC.chev}</span>
              </button>
              <button type="button" class="adm-nav-btn" id="btn-open-roles">
                <span class="adm-nav-ic">${ADM_IC.users}</span>
                <span class="adm-nav-txt"><b>Роли команды</b><small>Пайплайны и специализации</small></span>
                <span class="ta-chev">${ADM_IC.chev}</span>
              </button>
              <button type="button" class="adm-nav-btn" id="btn-open-birthdays">
                <span class="adm-nav-ic">${ADM_IC.cake}</span>
                <span class="adm-nav-txt"><b>Дни рождения</b><small>Автопоздравления в боте</small></span>
                <span class="ta-chev">${ADM_IC.chev}</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
    <div class="ta-foot">
      <span class="ta-foot-hint">Нажмите на ID участника, чтобы скопировать в буфер</span>
      <button type="button" class="btn" data-close>Закрыть</button>
    </div>
  `;
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  sheet.querySelector("#btn-open-notice").addEventListener("click", openNoticeEditor);
  sheet.querySelector("#btn-open-birthdays").addEventListener("click", () => openBirthdaysSheet());
  sheet.querySelector("#btn-open-roles").addEventListener("click", () => openRolesSheet());
  sheet.querySelector("#btn-open-post").addEventListener("click", () => { overlay.remove(); openChannelPostSheet(); });
  await Promise.all([refreshAccess(), refreshSystem()]);
}

async function openAccessRequestsSheet() {
  const overlay = openSheet(`<div class="ta-loading"><h2>Заявки на доступ</h2>${dialogSkeletonHtml(4)}</div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "adm-sub-sheet");

  async function render() {
    let d;
    try {
      d = await apiGet("/access-requests");
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${ADM_IC.key}</span><div class="ta-head-txt"><h2>Заявки на доступ</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${ADM_IC.close}</button></div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    const list = d.requests || [];
    const rows = list.map(r => `
      <div class="adm-req-card" data-req="${r.id}">
        <div class="adm-req-info">
          <b>${esc(r.name)}</b>
          <span>${r.username ? `@${esc(r.username)} · ` : ""}ID ${r.telegram_id}</span>
        </div>
        <div class="adm-req-acts">
          <button type="button" class="btn ghost sm" data-deny="${r.id}">Отклонить</button>
          <button type="button" class="btn primary sm" data-approve="${r.id}">Впустить</button>
        </div>
      </div>
    `).join("");
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${ADM_IC.key}</span>
          <div class="ta-head-txt">
            <h2>Заявки на доступ</h2>
            <p>${list.length ? `Ожидают решения: ${list.length}` : "Очередь пуста"}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${ADM_IC.close}</button>
      </div>
      <div class="ta-body">
        <div class="adm-req-list">${rows || `<div class="ta-empty"><span class="ta-empty-ic">${ADM_IC.check}</span><b>Нет ожидающих заявок</b><p>Все запросы на доступ уже разобраны.</p></div>`}</div>
      </div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>
    `;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelectorAll("[data-approve]").forEach(btn => btn.addEventListener("click", () => resolve(btn.dataset.approve, "approve", btn)));
    sheet.querySelectorAll("[data-deny]").forEach(btn => btn.addEventListener("click", () => resolve(btn.dataset.deny, "deny", btn)));
  }

  async function resolve(id, decision, btn) {
    const row = btn.closest("[data-req]");
    row.querySelectorAll("button").forEach(b => b.disabled = true);
    try {
      const res = await apiPost(`/access-requests/${id}/resolve`, { decision });
      toast(res.detail || (res.resolved ? "Готово." : "Отправлено."));
      await render();
    } catch (e) {
      toast(`Не удалось: ${e.message}`, "error");
      row.querySelectorAll("button").forEach(b => b.disabled = false);
    }
  }

  await render();
}

const OWNER_REQ_ICONS = { delete_report: "🗑", approve_request: "✅", grant_access: "🔓", revoke_access: "⛔" };

async function openOwnerRequestsSheet() {
  const overlay = openSheet(`<div class="ta-loading"><h2>На подтверждении</h2>${dialogSkeletonHtml(4)}</div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "adm-sub-sheet");

  async function render() {
    let d;
    try {
      d = await apiGet("/owner/requests");
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${ADM_IC.check}</span><div class="ta-head-txt"><h2>На подтверждении</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${ADM_IC.close}</button></div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    const list = d.requests || [];
    const rows = list.map(r => `
      <div class="adm-req-card is-col" data-req="${r.id}">
        <div class="adm-req-info">
          <b>${OWNER_REQ_ICONS[r.action_type] || "•"} ${esc(r.label)}</b>
          <span>От ${esc(r.requested_by_name)}</span>
          ${r.description || r.target ? `<p>${esc(r.description || r.target)}</p>` : ""}
        </div>
        <div class="adm-req-acts">
          <button type="button" class="btn ghost sm" data-deny="${r.id}">Отклонить</button>
          <button type="button" class="btn primary sm" data-approve="${r.id}">Разрешить</button>
        </div>
      </div>
    `).join("");
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${ADM_IC.check}</span>
          <div class="ta-head-txt">
            <h2>На подтверждении</h2>
            <p>Действия админов, требующие решения владельца</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${ADM_IC.close}</button>
      </div>
      <div class="ta-body">
        <div class="adm-req-list">${rows || `<div class="ta-empty"><span class="ta-empty-ic">${ADM_IC.check}</span><b>Нет заявок от админов</b><p>Сейчас ничего не ждёт подтверждения.</p></div>`}</div>
      </div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>
    `;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelectorAll("[data-approve]").forEach(btn => btn.addEventListener("click", () => resolve(btn.dataset.approve, "approve", btn)));
    sheet.querySelectorAll("[data-deny]").forEach(btn => btn.addEventListener("click", () => resolve(btn.dataset.deny, "deny", btn)));
  }

  async function resolve(id, decision, btn) {
    const row = btn.closest("[data-req]");
    row.querySelectorAll("button").forEach(b => b.disabled = true);
    try {
      const res = await apiPost(`/owner/requests/${id}/resolve`, { decision });
      toast(res.detail || "Готово.");
      await render();
    } catch (e) {
      toast(`Не удалось: ${e.message}`, "error");
      row.querySelectorAll("button").forEach(b => b.disabled = false);
    }
  }

  await render();
}
