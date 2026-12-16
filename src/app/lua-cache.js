
import { apiGet, apiPost, toast } from "./api.js";
import { esc } from "./utils.js";
import { confirmAction, withBusy } from "./luatools-ui.js";

const mb = n => (!n ? "0 КБ" : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const when = ts => {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export async function mountLuaCache(root) {
  let d;
  const save = async (patch, quiet) => {
    try { d = await apiPost("/lua-cache", patch); if (!quiet) toast("Сохранено", "success"); render(); }
    catch (e) { toast(e.message, "error"); }
  };
  const load = async () => {
    try { d = await apiGet("/lua-cache"); render(); }
    catch (e) { root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; }
  };
  const render = () => {
    const effective = d.target || d.docs_target;
    const fallback = d.chats.find(c => String(c.chat_id) === String(d.docs_target));
    const stat = (n, label) => `<div class="ar-card au-kpi"><b>${n}</b><span>${label}</span></div>`;
    root.innerHTML = `
      <div class="ar u-grid-14">
        <div class="au-kpis">
          ${stat(d.stats.entries, "файлов в кэше")}${stat(mb(d.stats.bytes), "объём")}${stat(d.stats.hits, "загрузок из кэша")}
        </div>
        <div class="ar-card">
          <div class="ar-card-head"><h4>Кэш LuaProject в Telegram</h4>
            <label class="ar-switch"><input type="checkbox" id="lc-enabled" ${d.enabled ? "checked" : ""}><i></i></label></div>
          <p class="ar-hint u-m0">Тема в группе: <b>«${esc(d.topic_name)}»</b>.${effective ? "" : ' <span class="u-err">Группа не выбрана, кэш не пополняется.</span>'}</p>
          <label class="ar-label" for="lc-target">Группа</label>
          <select id="lc-target" class="field-input ar-select">
            <option value=""${d.target ? "" : " selected"}>Как у архива документов${fallback ? ` (${esc(fallback.title)})` : ""}</option>
            ${d.chats.map(c => `<option value="${c.chat_id}"${String(c.chat_id) === String(d.target) ? " selected" : ""}>${esc(c.title)}${c.is_forum ? " · с темами" : ""} (${c.chat_id})</option>`).join("")}
          </select>
          <label class="ar-label" for="lc-ttl">Срок свежести копии, дней</label>
          <p class="ar-hint u-m0">Старше срока файл качается заново с lua.tools; если он не изменился, повторно в Telegram не заливается.</p>
          <div class="ar-fields">
            <input id="lc-ttl" class="field-input u-mw90" type="number" min="1" max="365" step="1" value="${d.ttl_days}">
            <button class="btn primary" id="lc-ttl-save">Сохранить</button>
            <button class="btn u-mla" id="lc-refresh">Обновить</button>
          </div>
        </div>
        <div class="ar-card">
          <div class="ar-card-head"><h4>Файлы <em>${d.items.length}</em></h4></div>
          ${d.items.length ? `<div class="au-list">${d.items.map(i => `
            <div class="ar-row au-lc-row">
              <div class="u-minw0 u-flex1">
                <div class="au-lc-name">${esc(i.label || i.name)}<span class="au-pill ${i.fresh ? "ok" : "warn"}">${i.fresh ? "свежий" : "устарел"}</span></div>
                <div class="ar-meta">${esc(i.name)} · ${mb(i.size)}${i.buildid ? ` · Steam ${esc(i.buildid)}` : ""} · ${when(i.checked_at)} · из кэша ${i.hits}×</div>
              </div>
              <div class="ar-row-actions">
                ${i.fresh ? `<button class="btn" data-lc-expire="${esc(i.key)}" title="Следующая загрузка пойдёт с lua.tools">Устарел</button>` : ""}
                <button class="btn danger" data-lc-del="${esc(i.key)}">Удалить</button>
              </div>
            </div>`).join("")}</div>` : '<p class="ar-hint">Пока пусто: файлы появятся после первых загрузок в LuaProject.</p>'}
        </div>
      </div>`;
    root.querySelector("#lc-enabled").addEventListener("change", e => save({ enabled: e.target.checked }));
    root.querySelector("#lc-target").addEventListener("change", e => save({ target: e.target.value }));
    root.querySelector("#lc-ttl-save").addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const n = Math.round(Number(root.querySelector("#lc-ttl").value));
      if (!Number.isFinite(n) || n < 1 || n > 365) { toast("Укажите срок от 1 до 365 дней", "warn"); return; }
      await save({ ttl_days: n });
    }));
    root.querySelector("#lc-refresh").addEventListener("click", e => withBusy(e.currentTarget, load));
    root.querySelectorAll("[data-lc-del]").forEach(b => b.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      if (!await confirmAction(`Удалить запись «${b.dataset.lcDel}» из кэша?`)) return;
      await save({ delete: b.dataset.lcDel }, true);
    })));
    root.querySelectorAll("[data-lc-expire]").forEach(b => b.addEventListener("click", e => withBusy(e.currentTarget, () => save({ expire: b.dataset.lcExpire }, true))));
  };
  await load();
}
