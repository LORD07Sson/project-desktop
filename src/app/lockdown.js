
import { state } from "./state.js";
import { apiGet, apiPost, openSheet, toast, askConfirm } from "./api.js";
import { $, esc } from "./utils.js";

const POLL_INTERVAL_MS = 60_000;
let current = null;

function render() {
  const el = $("#lockdown-banner");
  if (!el) return;
  if (!current || !current.on) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  el.innerHTML = `
    <span class="ld-ic">🚨</span>
    <div class="ld-body">
      <b>Аварийный режим:</b> удаление, смена доступов и публикации временно отключены.
      <span class="ld-meta">Включил: ${esc(current.by || "?")}${current.at ? ` · ${esc(current.at)}` : ""}${current.reason ? ` · ${esc(current.reason)}` : ""}</span>
    </div>
    ${current.can_disable ? `<button type="button" class="btn ld-off" id="ld-off">Снять режим</button>` : ""}`;
  el.querySelector("#ld-off")?.addEventListener("click", disableLockdown);
}

export async function refreshLockdown() {
  if (!state.token) return;
  try {
    current = await apiGet("/lockdown");
    render();
  } catch (_) { }
}

export function clearLockdown() {
  current = null;
  render();
}

async function disableLockdown() {
  if (!await askConfirm("Снять аварийный режим? Удаление, доступы и публикации снова заработают у всех.")) return;
  try {
    await apiPost("/lockdown", { on: false });
    toast("Аварийный режим снят, команда получила сообщение.");
    await refreshLockdown();
  } catch (e) { toast(`Не удалось снять: ${e.message}`, "error"); }
}

const LD_IC = {
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  warn: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5M12 17h.01"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>`,
  restore: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
};

const CONSEQUENCES = [
  ["bad", "Удаление отчётов, тайтлов, сезонов, каналов и сообщений", "заблокировано"],
  ["bad", "Выдача и отзыв доступа, одобрение заявок", "заблокировано"],
  ["bad", "Публикация и удаление постов", "заблокировано"],
  ["ok", "Работа с отчётами: файлы, заметки, статусы", "как обычно"],
  ["info", "Вся команда", "получит уведомление с причиной"],
  ["info", "Снять режим", "может только владелец"],
];

export async function openLockdownSheet() {
  await refreshLockdown();
  const on = current && current.on;
  const overlay = openSheet(on ? `
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic is-danger">${LD_IC.warn}</span>
        <div class="ta-head-txt">
          <h2>Аварийный режим включён</h2>
          <p>Включил ${esc(current.by || "?")}${current.at ? ` · ${esc(current.at)}` : ""}</p>
        </div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${LD_IC.close}</button>
    </div>
    <div class="ta-body">
      ${current.reason ? `<div class="ta-card ld-reason-box"><div class="ta-sec-head"><h3>Причина</h3></div><p>${esc(current.reason)}</p></div>` : ""}
      <div class="ta-empty is-err"><b>Ограничения активны</b><p>Удаление, смена доступов и публикации заблокированы для всех, кроме владельца.</p></div>
    </div>
    <div class="ta-foot">
      <div>${current.can_disable && state.isOwner ? `<button type="button" class="btn" id="ld-open-trash">Корзина и кто удалял</button>` : ""}</div>
      <div class="tn-foot-acts">
        ${current.can_disable ? `<button type="button" class="btn primary" id="ld-disable">Снять режим</button>` : ""}
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>
    </div>` : `
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic is-warm">${LD_IC.warn}</span>
        <div class="ta-head-txt">
          <h2>Аварийный режим («Саботаж»)</h2>
          <p>Заморозить удаление, доступы и публикации в экстренной ситуации</p>
        </div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${LD_IC.close}</button>
    </div>
    <div class="ta-body">
      <p class="ta-card-desc">Включайте, только если кто-то из команды злоупотребляет удалением или сливает материалы. Всё удалённое за последние 7 дней владелец может вернуть из корзины.</p>
      <div class="ld-rules">${CONSEQUENCES.map(([kind, what, how]) => `
        <div class="ld-rule is-${kind}">
          <span class="ld-rule-dot"></span>
          <span class="ld-rule-what">${what}</span>
          <span class="ld-rule-how">${how}</span>
        </div>`).join("")}</div>
      <div class="ta-dock ld-dock">
        <label class="ta-dock-lbl" for="ld-reason">Причина (увидит вся команда)</label>
        <input type="text" id="ld-reason" class="ta-input" maxlength="300" placeholder="Например: массово удаляются отчёты">
        <label class="ld-ack-row"><input type="checkbox" id="ld-ack"><span>Я понимаю последствия: ответственность за включение на мне, это попадёт в журнал действий</span></label>
      </div>
    </div>
    <div class="ta-foot">
      <span></span>
      <div class="tn-foot-acts">
        <button type="button" class="btn" data-close>Отмена</button>
        <button type="button" class="btn danger" id="ld-enable" disabled>Включить аварийный режим</button>
      </div>
    </div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ld-sheet");
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  sheet.querySelector("#ld-disable")?.addEventListener("click", async () => { overlay.remove(); await disableLockdown(); });
  sheet.querySelector("#ld-open-trash")?.addEventListener("click", () => { overlay.remove(); openTrashSheet(); });
  const ack = sheet.querySelector("#ld-ack");
  const enable = sheet.querySelector("#ld-enable");
  ack?.addEventListener("change", () => { enable.disabled = !ack.checked; });
  enable?.addEventListener("click", async () => {
    enable.disabled = true;
    try {
      await apiPost("/lockdown", { on: true, reason: sheet.querySelector("#ld-reason").value.trim() });
      overlay.remove();
      toast("Аварийный режим включён, команда и владелец получили сообщение.");
      await refreshLockdown();
    } catch (e) {
      toast(`Не удалось включить: ${e.message}`, "error");
      enable.disabled = false;
    }
  });
}

const KIND_ICON = { report: "Отчёт", title: "Тайтл", season: "Сезон" };

const itemHtml = x => `
  <div class="ld-trash-row">
    <span class="ta-chip is-accent">${esc(KIND_ICON[x.kind] || x.kind_label || "Объект")}</span>
    <div class="ld-trash-main">
      <b>${x.kind === "report" && x.ref ? `${esc(x.ref)} · ` : ""}${esc(x.label || x.kind_label || "")}</b>
      <span>${esc(x.deleted_by)}${x.deleted_at ? ` · ${esc(x.deleted_at)}` : ""}</span>
    </div>
    <button type="button" class="btn primary sm ta-btn-ic" data-restore="${x.id}">${LD_IC.restore}<span>Вернуть</span></button>
  </div>`;

function groupTrash(items) {
  const groups = [];
  for (const x of items) {
    const last = groups[groups.length - 1];
    if (last && last.by === x.deleted_by && last.at === (x.deleted_at || "")) last.items.push(x);
    else groups.push({ by: x.deleted_by, at: x.deleted_at || "", items: [x] });
  }
  return groups;
}

export async function openTrashSheet() {
  const overlay = openSheet(`<div class="ta-loading"><h2>Корзина</h2><div class="ta-quiet">Загружаю…</div></div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ld-trash-sheet");

  async function render() {
    let d;
    try {
      d = await apiGet("/trash");
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${LD_IC.trash}</span><div class="ta-head-txt"><h2>Корзина</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${LD_IC.close}</button></div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    const deleters = d.deleters || [];
    const items = d.items || [];
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${LD_IC.trash}</span>
          <div class="ta-head-txt">
            <h2>Корзина</h2>
            <p>Удалённые объекты хранятся 7 дней и восстанавливаются в один клик</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${LD_IC.close}</button>
      </div>
      <div class="ta-body">
        ${deleters.length ? `<section class="ta-card ld-del-card">
          <div class="ta-sec-head"><h3>Кто удалял за сутки</h3><span class="ta-sec-n">${deleters.length}</span></div>
          <div class="ld-del-chips">${deleters.map(x => `<span class="ta-chip is-warn">${esc(x.name)} <b>${x.count}</b></span>`).join("")}</div>
        </section>` : ""}
        <div class="ta-sec-head">
          <h3>Удалённое</h3>
          ${items.length ? `<span class="ta-sec-n">${items.length}</span>` : ""}
        </div>
        <div class="ld-trash-list">
          ${items.length ? groupTrash(items).map(g => g.items.length > 1 ? `
            <div class="ld-group">
              <div class="ld-group-head">
                <span class="name"><b>${g.items.length} элементов</b> · ${esc(g.by)}${g.at ? ` · ${esc(g.at)}` : ""}</span>
                <button type="button" class="btn primary sm" data-restore-all="${g.items.map(x => x.id).join(",")}">Вернуть все</button>
              </div>
              <div class="ld-group-items">${g.items.map(itemHtml).join("")}</div>
            </div>` : itemHtml(g.items[0])).join("") : `<div class="ta-empty"><span class="ta-empty-ic">${LD_IC.check}</span><b>Корзина пуста</b><p>Удалённые отчёты, тайтлы и сезоны появятся здесь и будут храниться 7 дней.</p></div>`}
        </div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">Срок хранения: 7 дней с момента удаления</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelectorAll("[data-restore-all]").forEach(btn => btn.addEventListener("click", async () => {
      const ids = btn.dataset.restoreAll.split(",");
      btn.disabled = true;
      let ok = 0;
      for (const id of ids) {
        try { await apiPost(`/trash/${id}/restore`, {}); ok += 1; btn.textContent = `Возвращаю ${ok}/${ids.length}…`; } catch (e) { toast(e.message, "error"); }
      }
      toast(`Возвращено: ${ok} из ${ids.length}`, ok === ids.length ? "success" : "error");
      await render();
    }));
    sheet.querySelectorAll("[data-restore]").forEach(btn => btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await apiPost(`/trash/${btn.dataset.restore}/restore`, {});
        toast(r.message, "success");
        await render();
      } catch (e) {
        toast(e.message, "error");
        btn.disabled = false;
      }
    }));
  }

  await render();
}

window.setInterval(refreshLockdown, POLL_INTERVAL_MS);
window.addEventListener("focus", refreshLockdown);
