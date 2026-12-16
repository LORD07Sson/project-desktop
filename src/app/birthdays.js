
import { apiGet, apiPost, openSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { esc, plural } from "./utils.js";

const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const TRASH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';
const CAKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13h16v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6Z"/><path d="M4 13c0-2 2-3 4-3h8c2 0 4 1 4 3M12 10V6M12 4c.8.8.8 1.6 0 2-.8-.4-.8-1.2 0-2Z"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

export function daysUntil(month, day, from = new Date()) {
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const at = y => {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return new Date(y, month - 1, month === 2 && day === 29 && !leap ? 28 : day);
  };
  let next = at(today.getFullYear());
  if (next < today) next = at(today.getFullYear() + 1);
  return Math.round((next - today) / 86400000);
}

function whenLabel(n) {
  if (n === 0) return "сегодня";
  if (n === 1) return "завтра";
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? "день" : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "дня" : "дней");
  return `через ${n} ${w}`;
}

function ageLabel(b) {
  if (!b.year) return "";
  const next = new Date();
  next.setDate(next.getDate() + daysUntil(b.month, b.day));
  return `${daysUntil(b.month, b.day) === 0 ? "исполняется" : "исполнится"} ${next.getFullYear() - b.year}`;
}

function rowHtml(b) {
  const n = daysUntil(b.month, b.day);
  return `
    <div class="bd-row${n === 0 ? " today" : ""}">
      <div class="bd-date"><b>${b.day}</b><span>${MONTHS_GEN[b.month - 1].slice(0, 3)}</span></div>
      <div class="bd-main">
        <b>${esc(b.name)}</b>
        <span>${b.day} ${MONTHS_GEN[b.month - 1]}${b.year ? ` ${b.year}` : ""}${ageLabel(b) ? ` · ${ageLabel(b)}` : ""}</span>
      </div>
      <span class="bd-when${n <= 7 ? " soon" : ""}">${whenLabel(n)}</span>
      <button type="button" class="ta-act-btn is-danger" data-bd-del="${b.id}" title="Удалить" aria-label="Удалить ${esc(b.name)}">${TRASH_ICON}</button>
    </div>`;
}

export async function openBirthdaysSheet(onChange) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Дни рождения</h2>${dialogSkeletonHtml(4)}</div>`);
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "bd-sheet");

  function render(list) {
    const sorted = list.slice().sort((a, b) => daysUntil(a.month, a.day) - daysUntil(b.month, b.day));
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic is-warm">${CAKE_ICON}</span>
          <div class="ta-head-txt">
            <h2>Дни рождения</h2>
            <p>Бот поздравляет сам · видно на «Обзоре» и в «Календаре»</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${CLOSE_ICON}</button>
      </div>
      <div class="ta-body">
        <form class="ta-dock bd-dock" id="bd-form">
          <label class="ta-dock-lbl" for="bd-name">Добавить участника</label>
          <input id="bd-name" class="ta-input" type="text" maxlength="100" placeholder="Имя, например Никита (nikita_dub)" required aria-label="Имя">
          <div class="bd-dock-row">
            <input id="bd-date" class="ta-input" type="text" inputmode="numeric" maxlength="10" placeholder="дд.мм.гггг" autocomplete="off" required aria-label="Дата рождения">
            <label class="bd-noyear"><input type="checkbox" id="bd-noyear"><span>без года</span></label>
            <button class="btn primary ta-btn-ic" type="submit">${PLUS_ICON}<span>Добавить</span></button>
          </div>
        </form>
        <div class="ta-sec-head bd-list-head">
          <h3>Календарь команды</h3>
          ${sorted.length ? `<span class="ta-sec-n">${sorted.length}</span>` : ""}
        </div>
        <div class="bd-list">${sorted.length ? sorted.map(rowHtml).join("") : `<div class="ta-empty"><span class="ta-empty-ic">${CAKE_ICON}</span><b>Пока никого нет</b><p>Добавьте первый день рождения выше, и бот напомнит команде вовремя.</p></div>`}</div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">${sorted.length ? `Всего ${sorted.length} ${plural(sorted.length, "запись", "записи", "записей")}` : "Сортировка по ближайшей дате"}</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    const dateInput = sheet.querySelector("#bd-date");
    const noYearInput = sheet.querySelector("#bd-noyear");
    noYearInput.addEventListener("change", () => {
      dateInput.placeholder = noYearInput.checked ? "дд.мм" : "дд.мм.гггг";
      dateInput.maxLength = noYearInput.checked ? 5 : 10;
    });
    dateInput.addEventListener("input", e => {
      const maxDigits = noYearInput.checked ? 4 : 8;
      const digits = e.target.value.replace(/\D/g, "").slice(0, maxDigits);
      e.target.value = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(".");
    });
    sheet.querySelector("#bd-form").addEventListener("submit", async e => {
      e.preventDefault();
      const name = sheet.querySelector("#bd-name").value.trim();
      const noYear = noYearInput.checked;
      const dm = dateInput.value.trim().match(noYear ? /^(\d\d)\.(\d\d)(?:\.(\d{4}))?$/ : /^(\d\d)\.(\d\d)\.(\d{4})$/);
      const m = dm && [null, dm[3] || "2000", dm[2], dm[1]];
      if (!name || !m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) { toast(`Укажите имя и дату в виде ${noYear ? "дд.мм" : "дд.мм.гггг"}.`, "error"); return; }
      const btn = e.submitter || sheet.querySelector("#bd-form button");
      btn.disabled = true;
      try {
        const d = await apiPost("/birthdays", { name, month: Number(m[2]), day: Number(m[3]), year: noYear ? null : Number(m[1]) });
        toast(`${name} — добавлено.`);
        render(d.birthdays || []);
        if (onChange) onChange();
      } catch (err) {
        toast(`Не удалось добавить: ${err.message}`, "error");
        btn.disabled = false;
      }
    });
    sheet.querySelectorAll("[data-bd-del]").forEach(b => b.addEventListener("click", async () => {
      const item = list.find(x => String(x.id) === b.dataset.bdDel);
      if (!await askConfirm(`Удалить день рождения «${item ? item.name : ""}»?`)) return;
      b.disabled = true;
      try {
        const d = await apiPost(`/birthdays/${b.dataset.bdDel}/delete`, {});
        render(d.birthdays || []);
        if (onChange) onChange();
      } catch (err) {
        toast(`Не удалось удалить: ${err.message}`, "error");
        b.disabled = false;
      }
    }));
  }

  try {
    const d = await apiGet("/birthdays");
    render(d.birthdays || []);
  } catch (e) {
    sheet.innerHTML = `
      <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic is-warm">${CAKE_ICON}</span><div class="ta-head-txt"><h2>Дни рождения</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${CLOSE_ICON}</button></div>
      <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  }
}
