
import { apiGet, apiPost, apiUpload, openSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { attachHtml, wireAttachments, pickFile, pastedFile, renderPending, tooBig, CLIP_ICON } from "./attachments.js";
import { esc, relTime } from "./utils.js";
import { loadAvatars } from "./profile.js";

const SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>';
const MSG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 3V6Z"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const MAX_REPLY = 3500;

function initial(name) { return esc(String(name || "?").replace(/^@/, "").charAt(0).toUpperCase() || "?"); }

function listItemHtml(t, activeId) {
  return `
    <button type="button" class="tk-item${t.id === activeId ? " active" : ""}" data-tk="${t.id}">
      <span class="avatar-bubble tk-av">${initial(t.name)}</span>
      <span class="tk-item-main">
        <span class="tk-item-top"><b>${esc(t.name || "без имени")}</b><span>#${t.id}</span></span>
        <span class="tk-item-last">${esc(t.last_message || "без сообщений")}</span>
      </span>
      <span class="tk-item-time">${esc(relTime(t.updated_at))}</span>
    </button>`;
}

function bubbleHtml(p) {
  return `
    <div class="tk-msg ${p.from_support ? "out" : "in"}">
      <div class="tk-msg-meta">${esc(p.from_support ? (p.author || "поддержка") : (p.author || "человек"))} · ${esc(relTime(p.created_at))}</div>
      <div class="tk-bubble">${p.attach ? attachHtml(p.attach) : ""}${p.attach && p.text === `📎 ${p.attach.name}` ? "" : esc(p.text)}</div>
    </div>`;
}

function threadHtml(d) {
  const t = d.ticket;
  const open = t.status === "open";
  return `
    <div class="tk-thread-head">
      <span class="avatar-bubble tk-av lg" data-avatar-for="${t.telegram_id}">${initial(t.name)}</span>
      <div class="tk-thread-title">
        <b>${esc(t.name)}${t.username ? ` <span>@${esc(t.username)}</span>` : ""}</b>
        <span>Обращение #${t.id} · ${open ? "открыто" : `закрыто${t.closed_by ? ` · ${esc(t.closed_by)}` : ""}`}${t.assigned_to ? ` · передано: ${esc(t.assigned_to)}` : ""}</span>
      </div>
      <span class="tk-status ${open ? "open" : "closed"}">${open ? "Открыт" : "Закрыт"}</span>
      ${open
        ? `<button type="button" class="btn" data-tk-close>Закрыть</button>`
        : `<button type="button" class="btn" data-tk-reopen>Открыть заново</button>`}
    </div>
    <div class="tk-messages" id="tk-messages">
      ${d.posts.length ? d.posts.map(bubbleHtml).join("") : `<div class="no-assignee">Сообщений пока нет</div>`}
    </div>
    ${open ? `
    <div class="tk-compose">
      <div class="tk-quick">${(d.quick_replies || []).map((q, i) => `<button type="button" class="qchip" data-tk-quick="${i}" title="${esc(q.text)}">${esc(q.label)}</button>`).join("")}</div>
      <div class="tk-pending" id="tk-pending"></div>
      <div class="tk-input-row">
        <button type="button" class="icon-btn" id="tk-attach" title="Приложить картинку (или Ctrl+V скриншота)" aria-label="Приложить картинку">${CLIP_ICON}</button>
        <textarea id="tk-input" data-keep rows="2" maxlength="${MAX_REPLY}" placeholder="Ответ уйдёт человеку в Telegram от бота…"></textarea>
        <button type="button" class="btn primary tk-send" id="tk-send" title="Отправить (Ctrl+Enter)" aria-label="Отправить">${SEND_ICON}</button>
      </div>
    </div>` : `<div class="tk-closed-note">Обращение закрыто. Откройте заново, чтобы ответить.</div>`}`;
}

export async function openTicketsSheet(initialId) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Тикеты поддержки</h2>${dialogSkeletonHtml(5)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "tk-sheet");
  let status = "open";
  let activeId = initialId || null;
  let list = [];

  sheet.innerHTML = `
    <div class="ta-head tk-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${MSG_ICON}</span>
        <div class="ta-head-txt">
          <h2>Тикеты поддержки</h2>
          <p id="tk-head-sub">Обращения участников из бота</p>
        </div>
      </div>
      <div class="tk-head-r">
        <div class="seg-toggle" role="group" aria-label="Какие тикеты">
          <button type="button" class="seg-btn active" data-tk-status="open">Открытые</button>
          <button type="button" class="seg-btn" data-tk-status="closed">Закрытые</button>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${CLOSE_ICON}</button>
      </div>
    </div>
    <div class="tk-layout">
      <div class="tk-list" id="tk-list">${dialogSkeletonHtml(4)}</div>
      <div class="tk-thread" id="tk-thread"><div class="tk-empty"><div class="ta-empty"><span class="ta-empty-ic">${MSG_ICON}</span><b>Выберите обращение слева</b></div></div></div>
    </div>`;
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());

  const listEl = sheet.querySelector("#tk-list");
  const threadEl = sheet.querySelector("#tk-thread");
  const subEl = sheet.querySelector("#tk-head-sub");

  async function loadList() {
    listEl.innerHTML = dialogSkeletonHtml(4);
    try {
      const d = await apiGet("/tickets", { status });
      list = d.tickets || [];
    } catch (e) {
      listEl.innerHTML = `<div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div>`;
      return;
    }
    sheet.classList.toggle("tk-none", !list.length);
    if (subEl) {
      subEl.textContent = list.length
        ? `${status === "open" ? "Открытых обращений" : "Закрытых обращений"}: ${list.length}`
        : (status === "open" ? "Открытых обращений нет" : "Закрытых обращений нет");
    }
    renderList();
    if (!activeId && list.length) openThread(list[0].id);
    if (!list.length) {
      threadEl.innerHTML = `<div class="tk-empty-box"><div class="ta-empty"><span class="ta-empty-ic">${CHECK_ICON}</span><b>${status === "open" ? "Открытых обращений нет" : "Закрытых обращений нет"}</b><p>${status === "open" ? "Всё разобрано. Новые сообщения из бота появятся здесь автоматически." : "История завершённых обращений пока пуста."}</p></div></div>`;
    }
  }

  function renderList() {
    listEl.innerHTML = list.length
      ? list.map(t => listItemHtml(t, activeId)).join("")
      : `<div class="no-assignee u-p12">Пусто</div>`;
    listEl.querySelectorAll("[data-tk]").forEach(b => b.addEventListener("click", () => openThread(Number(b.dataset.tk))));
  }

  function showThread(d) {
    threadEl.innerHTML = threadHtml(d);
    loadAvatars(threadEl);
    const msgs = threadEl.querySelector("#tk-messages");
    msgs.scrollTop = msgs.scrollHeight;
    wireAttachments(threadEl);
    const input = threadEl.querySelector("#tk-input");
    const send = threadEl.querySelector("#tk-send");
    let pending = null;
    const setPending = file => {
      if (file && tooBig(file)) return;
      pending = file;
      renderPending(threadEl.querySelector("#tk-pending"), file, () => setPending(null));
    };
    threadEl.querySelector("#tk-attach")?.addEventListener("click", async () => {
      const file = await pickFile("image/*");
      if (file) setPending(file);
    });
    input?.addEventListener("paste", e => {
      const file = pastedFile(e);
      if (file) { e.preventDefault(); setPending(file); }
    });
    const doSend = async text => {
      text = (text || "").trim();
      if (!text && !pending) return;
      send.disabled = true;
      try {
        const r = pending
          ? await apiUpload(`/tickets/${d.ticket.id}/reply-attach`, pending, { text })
          : await apiPost(`/tickets/${d.ticket.id}/reply`, { text });
        toast("Ответ доставлен.");
        showThread(r);
        loadList();
      } catch (e) {
        toast(e.message, "error");
        send.disabled = false;
      }
    };
    if (input) {
      input.focus();
      input.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) doSend(input.value); });
      send.addEventListener("click", () => doSend(input.value));
      threadEl.querySelectorAll("[data-tk-quick]").forEach(b => b.addEventListener("click", () => {
        const q = d.quick_replies[Number(b.dataset.tkQuick)];
        input.value = q.text;
        input.focus();
      }));
    }
    const closeBtn = threadEl.querySelector("[data-tk-close]");
    if (closeBtn) closeBtn.addEventListener("click", async () => {
      if (!await askConfirm(`Закрыть обращение #${d.ticket.id}? Человеку придёт уведомление.`)) return;
      closeBtn.disabled = true;
      try {
        const r = await apiPost(`/tickets/${d.ticket.id}/close`, {});
        toast("Обращение закрыто.");
        showThread(r);
        activeId = null;
        loadList();
      } catch (e) { toast(e.message, "error"); closeBtn.disabled = false; }
    });
    const reopenBtn = threadEl.querySelector("[data-tk-reopen]");
    if (reopenBtn) reopenBtn.addEventListener("click", async () => {
      reopenBtn.disabled = true;
      try {
        const r = await apiPost(`/tickets/${d.ticket.id}/reopen`, {});
        toast("Обращение снова открыто.");
        showThread(r);
        loadList();
      } catch (e) { toast(e.message, "error"); reopenBtn.disabled = false; }
    });
  }

  async function openThread(id) {
    activeId = id;
    renderList();
    threadEl.innerHTML = dialogSkeletonHtml(4);
    try {
      showThread(await apiGet(`/tickets/${id}`));
    } catch (e) {
      threadEl.innerHTML = `<div class="tk-empty">Не удалось открыть: ${esc(e.message)}</div>`;
    }
  }

  sheet.querySelectorAll("[data-tk-status]").forEach(b => b.addEventListener("click", () => {
    status = b.dataset.tkStatus;
    sheet.querySelectorAll("[data-tk-status]").forEach(x => x.classList.toggle("active", x === b));
    activeId = null;
    loadList();
  }));

  await loadList();
  if (initialId) openThread(initialId);
}
