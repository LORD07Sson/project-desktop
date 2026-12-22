
import { $, $all } from "./utils.js";
import { openSheet } from "./api.js";
import { switchTab, refreshAll } from "./tabs.js";

export const GROUPS = [
  {
    title: "Навигация",
    rows: [
      ["F10", "меню разделов: стрелки выбирают, Enter открывает"],
      ["Ctrl + 1…9", "первые девять разделов по порядку меню"],
      ["Ctrl + K", "командная палитра: перейти, найти отчёт, выполнить действие"],
      ["Ctrl + F", "поиск в «Списке» и внутри открытой переписки"],
      ["Esc", "закрыть текущее окно"],
    ],
  },
  {
    title: "Список отчётов",
    rows: [
      ["Клик по строке", "открыть карточку отчёта"],
      ["Правый клик по строке", "быстрые действия без открытия карточки"],
      ["★ у номера", "добавить в избранное или убрать"],
      ["↑ / ↓", "выбрать строку с клавиатуры"],
      ["Enter / Пробел", "открыть выбранную строку или отметить её галочкой"],
    ],
  },
  {
    title: "Карточка отчёта",
    rows: [
      ["📌 в карточке", "открепить отчёт в отдельном маленьком окне поверх остальных программ"],
      ["Alt + ← / →", "предыдущий или следующий отчёт из списка"],
    ],
  },
  {
    title: "Календарь",
    rows: [
      ["← / →", "неделя назад или вперёд"],
    ],
  },
  {
    title: "Через всё приложение",
    rows: [
      ["Ctrl + Shift + P", "показать или скрыть окно, даже свёрнутое в трей"],
      ["?", "этот список"],
    ],
  },
];

function shortcutsHtml() {
  return `
    <h2>Горячие клавиши</h2>
    <div class="shortcuts-list">
      ${GROUPS.map(g => `
        <div class="shortcuts-group">
          <div class="shortcuts-group-title">${g.title}</div>
          ${g.rows.map(([keys, desc]) => `
            <div class="shortcuts-row">
              <span class="shortcuts-keys">${keys.split(" + ").map(k => `<kbd>${k}</kbd>`).join(" <span class=\"shortcuts-plus\">+</span> ")}</span>
              <span class="shortcuts-desc">${desc}</span>
            </div>
          `).join("")}
        </div>
      `).join("")}
    </div>
    <div class="sheet-actions"><button class="btn primary" data-close>Понятно</button></div>
  `;
}

function openShortcutsHelp() {
  const overlay = openSheet(shortcutsHtml());
  overlay.querySelector(".sheet").classList.add("shortcuts-sheet");
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
}

document.addEventListener("keydown", e => {
  if (e.key !== "?") return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || document.querySelector(".overlay")) return;
  e.preventDefault();
  openShortcutsHelp();
});

document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const n = Number(e.key);
  if (!Number.isInteger(n) || n < 1 || n > 9) return;
  const tabs = $all(".tab-btn").filter(b => !b.hidden);
  const btn = tabs[n - 1];
  if (!btn) return;
  e.preventDefault();
  switchTab(btn.dataset.tab);
});

document.addEventListener("keydown", e => {
  const isReload = e.key === "F5" || ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === "KeyR" || e.key.toLowerCase() === "r"));
  if (!isReload) return;
  e.preventDefault();
  refreshAll().catch(() => {});
});

const btn = $("#open-shortcuts");
if (btn) btn.addEventListener("click", openShortcutsHelp);
