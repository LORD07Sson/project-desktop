import { apiGet, apiPost, toast } from "./api.js";
import { esc } from "./utils.js";
import { makeDial, makeNight } from "./dial.js";

const DIALS = [
  ["archive", "Архив серий", "Заливка в группу Telegram. С пустой очередью бот сам снимает лимит, перед большой пачкой верните 45."],
  ["torrent", "Торренты", "Очередь Nyaa и видео с Nyaa в отчётах. Действует на новые скачивания."],
  ["a365", "Anime 365", "Финалы и архив на smotret-anime.org. Меняется на ходу, даже посреди заливки."],
  ["social", "Видео по ссылкам", "YouTube и другие сайты, которые бот качает из чата."],
  ["total", "Общий потолок", "Когда идут две большие загрузки, каждая получает не больше половины."],
];
const NIGHT = [["archive", "Архив серий"], ["torrent", "Торренты"], ["a365", "Anime 365"]];
const lim = v => (v ? `${v} Мбит/с` : "без лимита");

export async function mountSpeed(root) {
  let d;
  try { d = await apiGet("/speed"); }
  catch (e) { root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; return; }

  const paintNow = () => {
    root.querySelector(".sp-now").textContent = `Сейчас ${d.night_now ? "ночной" : "обычный"} режим: архив ${lim(d.effective_archive)}, торренты ${lim(d.effective_torrent)}, Anime 365 ${lim(d.effective_a365)}.`;
    root.querySelector(".sp-night").classList.toggle("off", !d.night_on);
  };
  const post = async body => {
    try {
      d = await apiPost("/speed", body);
      if (root.isConnected) paintNow();
      return true;
    } catch (e) {
      toast(`Не сохранилось: ${e.message}`, "error");
      return false;
    }
  };

  root.innerHTML = `
    <p class="sp-now"></p>
    <div class="sp-grid">${DIALS.map(([k, title, sub]) => `<section class="ar-card sp-card"><h4>${title}</h4><div data-dial="${k}"></div><p>${sub}</p></section>`).join("")}
      <p class="sp-tip">Крутите ручку мышью, стрелками или впишите число. Дальше 50 Мбит/с хостинг сам режет канал, поэтому деления там жёлтые. Последнее деление снимает лимит.</p></div>
    <section class="ar-card sp-night">
      <div class="ar-card-head"><h4>Ночной режим</h4><label class="ar-switch sm"><input type="checkbox" aria-label="Ночной режим" ${d.night_on ? "checked" : ""}><i></i></label></div>
      <p class="ar-hint u-m0">Пока студия спит, можно качать быстрее. Часы по Москве, потяните края дуги.</p>
      <div class="sp-row"><div data-night></div>${NIGHT.map(([k, title]) => `<div class="sp-mini"><div data-ndial="${k}"></div><span>${title}</span></div>`).join("")}</div>
    </section>`;
  const valueOf = k => d[`${k}_mbit`] ?? d[k] ?? (k === "a365" ? 40 : 0);
  DIALS.forEach(([k, title]) => root.querySelector(`[data-dial="${k}"]`).replaceWith(makeDial({ value: valueOf(k), name: title, onSave: v => post({ [k]: v }) })));
  NIGHT.forEach(([k, title]) => root.querySelector(`[data-ndial="${k}"]`).replaceWith(makeDial({ value: d[`night_${k}`] ?? valueOf(k), name: `${title} ночью`, onSave: v => post({ [`night_${k}`]: v }) })));
  root.querySelector("[data-night]").replaceWith(makeNight({ from: d.night_from, to: d.night_to, onSave: v => post({ night_from: v.from, night_to: v.to }) }));
  root.querySelector(".sp-night input").addEventListener("change", async e => { if (!await post({ night_on: e.target.checked })) e.target.checked = !e.target.checked; });
  paintNow();
}
