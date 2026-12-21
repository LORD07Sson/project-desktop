
import { apiGet, apiPost, openSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { esc, relTime } from "./utils.js";
import { loadAvatars } from "./profile.js";
import { enhanceSelects } from "./fancy-select.js";

const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const AT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-3.2 6.9"/></svg>';
const SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>';

function timesWord(n) {
  const m10 = n % 10, m100 = n % 100;
  return m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "раза" : "раз";
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

export async function openMentionsSheet(onChange) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Список на упоминание</h2>${dialogSkeletonHtml(5)}</div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "mn-sheet");

  function render(d) {
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${AT_ICON}</span>
          <div class="ta-head-txt">
            <h2>Список на упоминание</h2>
            <p>Поднимаем в рабочем чате, пока нет доступа к боту</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${X_ICON}</button>
      </div>
      <div class="ta-body">
        <div class="mn-auto${d.auto_enabled ? " is-on" : ""}">
          <label class="mn-switch"><input type="checkbox" id="mn-auto"${d.auto_enabled ? " checked" : ""}><span></span></label>
          <div class="mn-auto-text">
            <b>Напоминать самому раз в ${d.interval_days} ${d.interval_days === 1 ? "день" : (d.interval_days < 5 ? "дня" : "дней")}</b>
            <span>${d.auto_enabled
              ? (d.next_send ? `Следующее: ${esc(fmtDate(d.next_send))}` : "Первое при ближайшей проверке")
              : "Автонапоминание выключено"}${d.last_sent ? ` · последнее ${esc(fmtDate(d.last_sent))}` : ""}</span>
          </div>
          <button type="button" class="btn primary ta-btn-ic" id="mn-send"${d.watchlist.length ? "" : " disabled"}>${SEND_ICON}<span>Упомянуть · ${d.watchlist.length}</span></button>
        </div>
        <div class="ta-dock mn-dock">
          <label class="ta-dock-lbl">Добавить в список</label>
          <div class="mn-add">
            <select id="mn-cand" class="field-input" aria-label="Добавить из тех, кто писал боту">
              <option value="">${d.candidates.length ? "+ из тех, кто писал боту…" : "Все уже в списке или с доступом"}</option>
              ${d.candidates.map(c => `<option value="${c.telegram_id}">${esc(c.name)}${c.username ? ` (@${esc(c.username)})` : ""}</option>`).join("")}
            </select>
            <input type="number" id="mn-id" class="ta-input" placeholder="или Telegram ID" aria-label="Telegram ID">
            <button type="button" class="btn" id="mn-add-id">Добавить</button>
          </div>
        </div>
        <div class="ta-sec-head mn-list-head">
          <h3>В списке</h3>
          ${d.watchlist.length ? `<span class="ta-sec-n">${d.watchlist.length}</span>` : ""}
        </div>
        <div class="mn-list">
          ${d.watchlist.length ? d.watchlist.map(w => `
            <div class="mn-row">
              <span class="avatar-bubble mn-av" data-avatar-for="${w.telegram_id}">${esc(String(w.name).replace(/^@/, "").charAt(0).toUpperCase())}</span>
              <span class="mn-name"><b>${esc(w.name)}</b><span>${w.username ? `@${esc(w.username)} · ` : ""}ID ${w.telegram_id}</span></span>
              <span class="ta-chip${w.count >= 3 ? " is-warn" : ""}">${w.count ? `упомянут <b>${w.count}</b> ${timesWord(w.count)}` : "ещё не упоминали"}${w.last_mentioned_at ? ` · ${esc(relTime(w.last_mentioned_at))}` : ""}</span>
              <button type="button" class="ta-act-btn is-danger" data-mn-del="${w.telegram_id}" title="Убрать из списка" aria-label="Убрать ${esc(w.name)}">${X_ICON}</button>
            </div>`).join("") : `<div class="ta-empty"><span class="ta-empty-ic">${AT_ICON}</span><b>Список пуст</b><p>Кому выдали доступ в бота, тот автоматически пропадает из списка.</p></div>`}
        </div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">Выбывают сами сразу после выдачи доступа</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;
    enhanceSelects(sheet, "#mn-cand");
    loadAvatars(sheet);
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    const call = async (path, body, ok) => {
      try {
        const r = await apiPost(path, body);
        render(r);
        if (ok) toast(ok);
        if (onChange) onChange(r);
      } catch (e) { toast(e.message, "error"); render(d); }
    };
    sheet.querySelector("#mn-auto").addEventListener("change", e => call("/mentions/auto", { enabled: e.target.checked }, e.target.checked ? "Автонапоминание включено." : "Автонапоминание выключено."));
    sheet.querySelector("#mn-cand").addEventListener("change", e => { if (e.target.value) call("/mentions/toggle", { telegram_id: Number(e.target.value) }); });
    const addById = () => {
      const id = parseInt(sheet.querySelector("#mn-id").value, 10);
      if (!id) { toast("Введите Telegram ID числом.", "error"); return; }
      call("/mentions/toggle", { telegram_id: id, add_by_id: true }, "Добавлено.");
    };
    sheet.querySelector("#mn-add-id").addEventListener("click", addById);
    sheet.querySelector("#mn-id").addEventListener("keydown", ev => {
      if (ev.key === "Enter") { ev.preventDefault(); addById(); }
    });
    sheet.querySelectorAll("[data-mn-del]").forEach(b => b.addEventListener("click", () => call("/mentions/toggle", { telegram_id: Number(b.dataset.mnDel) })));
    sheet.querySelector("#mn-send").addEventListener("click", async e => {
      const btn = e.currentTarget;
      if (!await askConfirm(`Упомянуть ${d.watchlist.length} чел. в рабочем чате прямо сейчас?`)) return;
      btn.disabled = true;
      await call("/mentions/send", {}, "Упоминание отправлено в рабочий чат.");
    });
  }

  try {
    render(await apiGet("/mentions"));
  } catch (e) {
    sheet.innerHTML = `
      <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${AT_ICON}</span><div class="ta-head-txt"><h2>Список на упоминание</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${X_ICON}</button></div>
      <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  }
}
