
import { apiGet, apiPost, toast } from "./api.js";
import { esc } from "./utils.js";

const TYPE_LABEL = { group: "группа", supergroup: "группа", channel: "канал" };

function chatHtml(c, features) {
  const off = !c.active;
  const kind = `${TYPE_LABEL[c.type] || c.type || "чат"}${c.is_forum ? " · с темами" : ""}${c.username ? ` · @${c.username}` : ""} · ${c.chat_id}`;
  return `
    <div class="bcn${off ? " off" : ""}${c.mention ? " work" : ""}" data-chat="${c.chat_id}">
      <div class="bcn-head">
        <div class="bcn-title"><b>${esc(c.title)}</b><span>${esc(kind)}</span></div>
        ${off ? `<span class="bcn-badge gone">бот удалён</span>` : c.mention ? `<span class="bcn-badge work">рабочий чат</span>` : `<span class="bcn-badge">активен</span>`}
      </div>
      ${off ? `<div class="ar-actions"><button class="btn" data-forget="${c.chat_id}">Убрать из списка</button></div>` : `
      <div class="bcn-features">
        ${features.map(f => `
        <label class="bcn-feature"><span>${esc(f.label)}</span><span class="ar-switch sm"><input type="checkbox" data-feature="${f.key}" ${c.features[f.key] ? "checked" : ""}><i></i></span></label>`).join("")}
      </div>
      <div class="bcn-mention">
        <label class="bcn-feature"><span class="au-cat-lbl"><svg class="au-cat-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg><span>Упоминания по расписанию — сюда</span></span><span class="ar-switch sm"><input type="radio" name="bc-mention" data-mention ${c.mention ? "checked" : ""}><i></i></span></label>
        ${c.mention && c.is_forum ? `<label class="bcn-thread">Тема №<input class="field-input" type="number" min="0" data-thread value="${c.mention_thread_id || ""}" placeholder="общая"></label>` : ""}
      </div>`}
    </div>`;
}

export async function mountBotChats(root) {
  if (!root) return;

  function paint(d) {
    const chats = d.chats || [];
    const mentionCandidates = chats.filter(c => c.active && c.type !== "channel");
    const titleCount = new Map();
    for (const c of mentionCandidates) {
      const k = c.title || String(c.chat_id);
      titleCount.set(k, (titleCount.get(k) || 0) + 1);
    }
    const pickLabel = c => {
      const base = c.title || String(c.chat_id);
      if ((titleCount.get(base) || 0) <= 1) return base;
      return `${base} (${c.is_forum ? "с темами" : c.chat_id})`;
    };
    root.innerHTML = `
      <div class="ar">
        <p class="ar-hint u-m0">Группы и каналы, где состоит бот. Добавьте бота в группу и напишите там любое сообщение — она появится здесь. В новой группе всё включено.</p>
        ${mentionCandidates.length && !chats.some(c => c.mention && c.active) ? `<div class="bc-warn bc-warn-act"><span>Рабочий чат для упоминаний не выбран — рассылка по расписанию сейчас никуда не уходит.</span><span class="bc-pick">${mentionCandidates.map(c => `<button type="button" class="btn" data-pick-mention="${c.chat_id}">Выбрать «${esc(pickLabel(c))}»</button>`).join("")}</span></div>` : ""}
        ${chats.length ? `<div class="bcn-grid">${chats.map(c => chatHtml(c, d.features || [])).join("")}</div>` : `<div class="ar-empty">Бот пока ни в одной группе.</div>`}
      </div>`;

    const save = async (chatId, body) => {
      try {
        paint(await apiPost(`/bot-chats/${chatId}`, body));
        toast("Сохранено.", "success");
      } catch (e) { toast(e.message, "error"); await load(); }
    };
    root.querySelectorAll(".bcn").forEach(card => {
      const chatId = card.dataset.chat;
      card.querySelectorAll("[data-feature]").forEach(cb => cb.addEventListener("change", () => {
        const features = {};
        card.querySelectorAll("[data-feature]").forEach(x => { features[x.dataset.feature] = x.checked; });
        save(chatId, { features });
      }));
      card.querySelector("[data-mention]")?.addEventListener("change", () => save(chatId, { mention: true }));
      card.querySelector("[data-thread]")?.addEventListener("change", e => save(chatId, { mention_thread_id: e.target.value.trim() || 0 }));
    });
    root.querySelectorAll("[data-pick-mention]").forEach(btn => btn.addEventListener("click", () => save(btn.dataset.pickMention, { mention: true })));
    root.querySelectorAll("[data-forget]").forEach(btn => btn.addEventListener("click", async () => {
      try { paint(await apiPost(`/bot-chats/${btn.dataset.forget}/forget`, {})); } catch (e) { toast(e.message, "error"); }
    }));
  }

  async function load() {
    root.innerHTML = `<div class="no-assignee">Загружаю…</div>`;
    try {
      paint(await apiGet("/bot-chats"));
    } catch (e) {
      root.innerHTML = `<div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div>`;
    }
  }

  await load();
}
