import { esc } from "../utils.js";
import { canvas, episodesWord } from "./night-kit.js";
import { whenText } from "../utils.js";

const PAGES = [["О тайтле", "r"], ["Серии", "g"], ["Герои", "y"], ["Команда", "c"]];
const ROLL_MS = 38;

function mosaic(box, src, w, h) {
  const [c, x] = canvas(w, h), img = new window.Image();
  img.onload = () => {
    const a = img.width / img.height, b = w / h, sw = a > b ? img.height * b : img.width, sh = a > b ? img.height : img.width / b;
    x.drawImage(img, (img.width - sw) / 2, (img.height - sh) * .12, sw, sh, 0, 0, w, h);
    box.append(c, img);
  };
  img.alt = "";
  img.src = src;
}

function about(t) {
  const text = (t.desc || "Описания пока нет.").replace(/([.!?»])([А-ЯЁ«])/g, "$1\n$2");
  const facts = [["Оригинал", t.orig], ["Студия", t.studio], ["Режиссёр", t.director], ["Автор", t.author], ["Жанры", t.genres.join(", ")], ["Возраст", t.rating], ["Оценка", t.score]].filter(f => f[1]);
  return `<div class="tx-two"><p class="tx-txt${text.length > 1000 ? " long" : ""}">${esc(text)}</p>
    <div class="tx-side"><div class="tx-pic" data-poster></div><dl>${facts.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join("")}</dl></div></div>`;
}

function series(t) {
  if (!t.eps.length) return `<p class="tx-lead">Серий в работе пока нет</p>`;
  const left = t.eps.filter(e => !e.ok).length, done = t.eps.length - left, coming = t.next && new Date(t.next) > new Date();
  const lead = !left ? "Все вышедшие серии озвучены" : done ? `Озвучено ${done} из ${t.eps.length}, осталось ${left} ${episodesWord(left)}` : `Ещё не начали, ждут ${left} ${episodesWord(left)}`;
  return `<p class="tx-lead">${lead}</p><ul class="tx-eps">${t.eps.map(e => `<li${e.ok ? ` class="ok"` : ""}><b>${e.n}</b><i></i><span>${e.ok ? "Готова" : "Ждёт озвучки"}</span></li>`).join("")}
    ${coming ? `<li class="up"><b>${t.nextN}</b><i></i><span>Выйдет ${whenText(t.next)}</span></li>` : ""}</ul>`;
}

function heroes(t) {
  if (!t.heroes.length) return `<p class="tx-lead">Героев пока не добавили</p>`;
  return `<ul class="tx-ch">${t.heroes.map((c, i) => `<li${c.r === "main" ? ` class="main"` : ""}><div class="tx-pic" data-ch="${i}"></div><b>${esc(c.n)}</b>
    <span>${c.va ? `Озвучивает ${esc(c.va)}` : c.r === "main" ? "Главный герой" : "Второй план"}</span></li>`).join("")}</ul>`;
}

function team(t) {
  const by = {};
  t.crew.forEach(c => (by[c.role] ||= []).push(c.name));
  const rows = [["Дабберы", t.want.dub, "g"], ["Звукари", t.want.sound, "c"], ["Сабберы", t.want.subs, "y"]];
  const none = rows.filter(r => !r[1].length).map(r => r[0].toLowerCase());
  const who = (kind, role, names) => `<div class="tx-who ${kind}"><em>${esc(role)}</em><b>${names.length ? names.map(esc).join(", ") : "пока никого"}</b></div>`;
  return `<div class="tx-two even"><section><h3>Хотят взяться</h3>${rows.map(([role, names, kind]) => who(kind, role, names)).join("")}
    ${none.length ? `<p class="tx-need">Нужны ${none.join(" и ")}</p>` : `<p class="tx-ok">Есть люди на каждую роль</p>`}</section>
    <section><h3>Уже в команде</h3>${t.crew.length ? Object.entries(by).map(([role, names]) => who("w", role, names)).join("") : `<p class="tx-lead">Команду ещё не собрали</p>`}</section></div>`;
}

const VIEWS = [about, series, heroes, team];

export function openTeletext(root, o) {
  const { title, number, ready, still, onClose, onPage } = o, el = document.createElement("section");
  const [head, ...rest] = title.name.split(/:\s*/);
  el.className = "ttx";
  el.setAttribute("aria-label", `Телетекст: ${title.name}`);
  el.innerHTML = `<header><b class="tx-p"></b><span>Канал ${number}</span><em></em><time></time></header>
    <div class="tx-title"><h2>${esc(head)}</h2>${rest.length ? `<p>${esc(rest.join(": "))}</p>` : ""}</div><main tabindex="-1"></main>
    <footer>${PAGES.map(([name, k], i) => `<button type="button" class="${k}" data-p="${i}"><i>${i + 1}</i>${name}</button>`).join("")}
    <button type="button" class="w" data-page><i>5</i>Вся страница</button><button type="button" class="x" data-x><i>Esc</i>К телевизору</button></footer><div class="tx-crt"></div>`;
  root.append(el);
  const q = s => el.querySelector(s), body = q("main");
  let cur = -1, roll = 0, data = null, failed = false;
  const clock = () => { q("time").textContent = new Date().toLocaleString("ru", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(/\./g, ""); };
  clock();
  const ticking = setInterval(clock, 1000);
  function fill() {
    clearInterval(roll);
    q(".tx-p").textContent = `P10${cur + 1}`;
    if (!data) {
      body.innerHTML = `<p class="tx-lead">Страница не пришла. Закройте телетекст и попробуйте ещё раз</p>`;
      return;
    }
    body.innerHTML = VIEWS[cur](data);
    [...body.children].forEach(x => x.classList.add("tx-in"));
    const poster = body.querySelector("[data-poster]");
    if (poster && data.art) mosaic(poster, data.art, 44, 62);
    body.querySelectorAll("[data-ch]").forEach(b => { const src = data.heroes[+b.dataset.ch].i; if (src) mosaic(b, src, 30, 45); });
  }
  function show(i) {
    i = (i + PAGES.length) % PAGES.length;
    if (i === cur) return;
    cur = i;
    clearInterval(roll);
    el.querySelectorAll("footer [data-p]").forEach(b => b.setAttribute("aria-current", String(+b.dataset.p === i)));
    q("header em").textContent = PAGES[i][0];
    body.innerHTML = "";
    body.scrollTop = 0;
    if (still && (data || failed)) return fill();
    let k = 0;
    roll = setInterval(() => {
      q(".tx-p").textContent = `P${100 + Math.floor(Math.random() * 800)}`;
      if (++k > 7 && (data || failed)) fill();
    }, ROLL_MS);
  }
  ready.then(d => { data = d; }, () => { failed = true; });
  el.querySelectorAll("[data-p]").forEach(b => b.addEventListener("click", () => show(+b.dataset.p)));
  q("[data-x]").addEventListener("click", onClose);
  q("[data-page]").addEventListener("click", onPage);
  show(o.page);
  return {
    el,
    key(k) {
      if (k === "Escape" || k === "Backspace") onClose();
      else if (/^[1-4]$/.test(k)) show(+k - 1);
      else if (k === "5") onPage();
      else if (k === "ArrowRight") show(cur + 1);
      else if (k === "ArrowLeft") show(cur - 1);
      else if (k === "ArrowDown") body.scrollBy({ top: 120 });
      else if (k === "ArrowUp") body.scrollBy({ top: -120 });
      else return false;
      return true;
    },
    close() {
      clearInterval(ticking);
      clearInterval(roll);
      el.classList.add("off");
      setTimeout(() => el.remove(), still ? 0 : 260);
    },
  };
}
