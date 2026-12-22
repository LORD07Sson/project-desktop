
import { state } from "./state.js";
import { apiGet, apiPost, openSheet, toast, askConfirm } from "./api.js";
import { $, esc } from "./utils.js";
import { loadAvatars } from "./profile.js";

const POLL_INTERVAL_MS = 120_000;
let current = null;
let maxLength = 500;
let expanded = false;

function hiddenKey() { return `project_notice_hidden_${state.telegramId || "anon"}`; }
function noticeSig(n) { return n ? `${n.created_at}|${n.text}` : ""; }
function isHidden(n) {
  try { return localStorage.getItem(hiddenKey()) === noticeSig(n); } catch (_) { return false; }
}

const PIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6"/></svg>';
const EDIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function whenText(createdAt) {
  const m = String(createdAt || "").match(/^(\d{4})-(\d\d)-(\d\d)\s+(\d\d:\d\d)/);
  if (!m) return createdAt || "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}, ${m[4]} МСК`;
}

function render() {
  const el = $("#team-notice");
  if (!el) return;
  if (!current || isHidden(current)) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  el.classList.toggle("expanded", expanded);
  el.innerHTML = `
    <span class="tn-ic">${PIN_ICON}</span>
    <div class="tn-body" title="Нажмите, чтобы развернуть или свернуть">
      <div class="tn-text">${esc(current.text)}</div>
      <div class="tn-meta">
        ${current.author ? `<span class="avatar-bubble tn-av" data-avatar-for="${current.author_telegram_id || ""}">${esc(current.author.replace(/^@/, "").charAt(0).toUpperCase())}</span>${esc(current.author)} · ` : ""}${esc(whenText(current.created_at))}
      </div>
    </div>
    <button type="button" class="icon-btn tn-btn" id="tn-edit" title="Изменить объявление" aria-label="Изменить объявление">${EDIT_ICON}</button>
    <button type="button" class="icon-btn tn-btn" id="tn-hide" title="Скрыть у себя (появится снова, если объявление сменят)" aria-label="Скрыть объявление">${CLOSE_ICON}</button>`;
  loadAvatars(el);
  el.querySelector(".tn-body").addEventListener("click", () => {
    if (window.getSelection && String(window.getSelection())) return;
    expanded = !expanded;
    el.classList.toggle("expanded", expanded);
  });
  el.querySelector("#tn-edit").addEventListener("click", openNoticeEditor);
  el.querySelector("#tn-hide").addEventListener("click", () => {
    try { localStorage.setItem(hiddenKey(), noticeSig(current)); } catch (_) { }
    render();
  });
}

export async function refreshTeamNotice() {
  if (!state.token) return;
  try {
    const d = await apiGet("/team-notice");
    current = d.notice || null;
    maxLength = d.max_length || maxLength;
    render();
  } catch (_) { }
}

export function clearTeamNotice() {
  current = null;
  render();
}

export function openNoticeEditor() {
  const overlay = openSheet(`
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${PIN_ICON}</span>
        <div class="ta-head-txt">
          <h2>Объявление для команды</h2>
          <p>Закреплённая строка в боте и над вкладками десктопа</p>
        </div>
      </div>
      <button type="button" class="ta-close" data-close aria-label="Закрыть">${CLOSE_ICON}</button>
    </div>
    <div class="ta-body">
      <div class="tn-preview" id="tn-preview">
        <span class="tn-preview-ic">${PIN_ICON}</span>
        <div class="tn-preview-body">
          <span class="tn-preview-lbl">Так увидит команда</span>
          <span class="tn-preview-txt" id="tn-preview-txt"></span>
        </div>
      </div>
      <label class="ta-dock-lbl" for="tn-input">Текст объявления</label>
      <textarea id="tn-input" data-keep class="tn-input" maxlength="${maxLength}" rows="4" placeholder="Например: Никита в отпуске до 30 сентября, не назначайте ему серии">${esc(current ? current.text : "")}</textarea>
      <div class="tn-meta-bar">
        <span class="tn-tip">Не для срочного, а для фонового «важно помнить». Ctrl+Enter отправит сразу.</span>
        <span class="tn-count" id="tn-count-wrap"><span id="tn-count">0</span> / ${maxLength}</span>
      </div>
    </div>
    <div class="ta-foot">
      <div>${current ? `<button type="button" class="btn danger" id="tn-clear">Убрать объявление</button>` : ""}</div>
      <div class="tn-foot-acts">
        <button type="button" class="btn" data-close>Отмена</button>
        <button type="button" class="btn primary" id="tn-save">${current ? "Заменить" : "Поставить"}</button>
      </div>
    </div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "tn-sheet");
  const input = sheet.querySelector("#tn-input");
  const count = sheet.querySelector("#tn-count");
  const countWrap = sheet.querySelector("#tn-count-wrap");
  const previewTxt = sheet.querySelector("#tn-preview-txt");
  const previewBox = sheet.querySelector("#tn-preview");
  const saveBtn = sheet.querySelector("#tn-save");
  const sync = () => {
    const val = input.value;
    const trimmed = val.trim();
    count.textContent = val.length;
    countWrap.classList.toggle("is-warn", val.length >= maxLength * 0.85);
    previewTxt.textContent = trimmed || "Здесь появится закреплённая строка для всей команды…";
    previewBox.classList.toggle("is-empty", !trimmed);
    saveBtn.disabled = !trimmed;
  };
  input.addEventListener("input", sync);
  sync();
  input.focus();
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  const doSave = async () => {
    const text = input.value.trim();
    if (!text) { toast("Текст не может быть пустым.", "error"); return; }
    saveBtn.disabled = true;
    try {
      const d = await apiPost("/team-notice", { text });
      current = d.notice;
      render();
      overlay.remove();
      toast("Объявление поставлено, его видит вся команда.");
    } catch (err) {
      toast(`Не удалось поставить: ${err.message}`, "error");
      saveBtn.disabled = false;
    }
  };
  saveBtn.addEventListener("click", doSave);
  input.addEventListener("keydown", ev => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); doSave(); }
  });
  const clearBtn = sheet.querySelector("#tn-clear");
  if (clearBtn) clearBtn.addEventListener("click", async () => {
    if (!await askConfirm("Убрать объявление у всей команды?")) return;
    clearBtn.disabled = true;
    try {
      await apiPost("/team-notice/clear", {});
      current = null;
      render();
      overlay.remove();
      toast("Объявление убрано.");
    } catch (err) {
      toast(`Не удалось убрать: ${err.message}`, "error");
      clearBtn.disabled = false;
    }
  });
}

window.setInterval(refreshTeamNotice, POLL_INTERVAL_MS);
