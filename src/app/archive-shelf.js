import { esc, plural } from "./utils.js";
import { imgProxy } from "./title-page.js";
import { glyph } from "./motion.js";

const norm = s => String(s || "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const keyOf = (title, season) => `${norm(title)}:${season || 1}`;
const SEASONS = ["Зима", "Весна", "Лето", "Осень"];
const STATE = { have: "в архиве", pour: "заливается сейчас", queue: "в очереди на заливку", held: "ждёт предыдущую серию", gap: "пропущена, в архиве её нет", wait: "ещё не приходила" };
const TICK = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.6 8.4 2.9 2.9 5.9-6.4"/></svg>`;

const airing = iso => {
  const m = /^(\d{4})-(\d{2})/.exec(iso || "");
  if (!m) return { sort: 0, label: "Без даты выхода" };
  const q = Math.floor((Number(m[2]) - 1) / 3);
  return { sort: Number(m[1]) * 4 + q, label: `${SEASONS[q]} ${m[1]}` };
};
const tidy = s => { const t = String(s || "").replaceAll("_", " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const range = list => {
  const out = [];
  for (const n of list) {
    const last = out.at(-1);
    if (last && last[1] === n - 1) last[1] = n; else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : b - a === 1 ? `${a}, ${b}` : `${a}–${b}`)).join(", ");
};
const gb = mb => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} ГБ` : `${mb} МБ`);
const ago = since => {
  const min = Math.max(0, Math.round(Date.now() / 60000 - since / 60));
  return min < 1 ? "только что началась" : min < 60 ? `идёт ${min} мин` : `идёт ${Math.floor(min / 60)} ч ${min % 60} мин`;
};

export function works(d) {
  const map = new Map();
  const at = (title, season) => {
    const key = keyOf(title, season);
    if (!map.has(key)) map.set(key, { key, name: tidy(title), tag: "", season: season || 1, total: 0, poster: "", aired: "", have: new Set(), queue: new Map(), held: new Map(), loose: [] });
    return map.get(key);
  };
  for (const s of d.shelf || []) {
    const w = at(s.tag, s.season);
    Object.assign(w, { name: s.name || tidy(s.tag), tag: s.tag, total: Number(s.total) || 0, poster: s.poster_url || "", aired: s.aired_on || "" });
    s.episodes.forEach(n => w.have.add(n));
  }
  for (const q of d.queue?.items || []) {
    const w = at(q.title, q.season);
    if (q.episode == null) w.loose.push(q); else w.queue.set(q.episode, q);
  }
  for (const h of d.held || []) at(h.title, h.season).held.set(h.episode, h);
  const next = d.context ? keyOf(d.context.title_tag, d.context.season) : "";
  for (const w of map.values()) {
    const seen = [...w.have, ...w.queue.keys(), ...w.held.keys()];
    const last = Math.max(0, ...w.have);
    w.last = last;
    if (last > w.total) w.total = 0;
    w.size = Math.max(w.total, 0, ...seen);
    w.gaps = [];
    for (let n = 1; n < last; n++) if (!w.have.has(n) && !w.queue.has(n) && !w.held.has(n)) w.gaps.push(n);
    w.up = [...w.queue.values(), ...w.loose].find(q => q.active) || null;
    w.busy = w.queue.size + w.held.size + w.loose.length;
    w.full = w.total > 0 && w.have.size >= w.total && !w.gaps.length;
    w.next = w.key === next ? d.context.next_episode : 0;
    w.topic = (d.known_topics || []).find(t => (t.tags || []).some(x => x.toLowerCase() === (w.season > 1 ? `${w.tag}:s${w.season}` : w.tag))) || null;
    w.air = airing(w.aired);
  }
  return [...map.values()];
}

const stateOf = (w, n) => (w.have.has(n) ? "have" : w.queue.has(n) ? (w.queue.get(n).active ? "pour" : "queue") : w.held.has(n) ? "held" : n < w.last ? "gap" : "wait");

export const FILTERS = [
  ["all", "Все", () => true],
  ["going", "Собираются", w => !w.full],
  ["full", "Собраны", w => w.full],
  ["gaps", "С пропусками", w => w.gaps.length > 0],
];

export function pick(list, { filter, find }) {
  const test = (FILTERS.find(f => f[0] === filter) || FILTERS[0])[2];
  const q = norm(find);
  const heat = w => (w.up ? 0 : w.busy ? 1 : w.full ? 3 : 2);
  return list.filter(w => test(w) && (!q || norm(`${w.name} ${w.tag}`).includes(q)))
    .sort((a, b) => b.air.sort - a.air.sort || heat(a) - heat(b) || a.name.localeCompare(b.name, "ru"));
}

export function filtersHtml(list, current) {
  return FILTERS.map(([id, label, test]) => {
    const n = list.filter(test).length;
    return `<button type="button" data-sf-filter="${id}" class="${id === current ? "on" : ""}"${n || id === "all" ? "" : " disabled"}>${label}<em>${n}</em></button>`;
  }).join("");
}

export const sign = w => [w.name, w.total, w.poster, [...w.have].length, w.gaps.length, [...w.queue.keys()].join(), [...w.held.values()].map(h => `${h.episode}${h.forced}`).join(), w.loose.length, w.up?.episode ?? w.up?.post, w.next, w.topic?.topic_id].join("|");

const countText = w => (w.total ? `${w.have.size} из ${w.total}` : `${w.have.size}`);
const noteOf = w => (w.up ? `Заливается ${w.up.episode ?? "серия"}` : w.gaps.length ? `Нет ${range(w.gaps)}` : w.held.size ? `Ждёт: ${range([...w.held.keys()].sort((a, b) => a - b))}` : w.queue.size ? `В очереди: ${w.queue.size}` : w.full ? "Собран" : `Дальше ${w.last + 1}`);

function edgeHtml(w) {
  if (!w.size || w.size > 30) return `<i class="have" style="flex:${w.have.size}"></i><i class="wait" style="flex:${Math.max(0, w.size - w.have.size)}"></i>`;
  return Array.from({ length: w.size }, (_, i) => `<i class="${stateOf(w, i + 1)}"></i>`).join("");
}

export function bookHtml(w, i, open) {
  const src = w.poster ? esc(imgProxy(w.poster)) : "";
  const p = w.size ? Math.round(w.have.size / w.size * 100) : 0;
  const face = src ? `<img src="${src}" alt="" loading="lazy" decoding="async">` : `<span class="sf-noart">${esc(w.name.charAt(0))}</span>`;
  const note = noteOf(w);
  return `<button type="button" class="sf-book${w.up ? " pour" : ""}${w.full ? " full" : ""}${open ? " on" : ""}" data-sf-open="${esc(w.key)}" style="--p:${p}%;--i:${i}" aria-expanded="${open}" title="${esc(w.name)}">
    <span class="sf-stand"><span class="sf-body">
      <span class="sf-dim">${face}</span>
      <span class="sf-ink">${face}</span>
      ${p > 0 && p < 100 ? `<span class="sf-level"></span>` : ""}
      <span class="sf-count">${w.full ? TICK : ""}${countText(w)}</span>
    </span></span>
    <span class="sf-edge">${edgeHtml(w)}</span>
    <span class="sf-name">${esc(w.name)}${w.season > 1 ? ` · ${w.season}` : ""}</span>
    <span class="sf-note${w.gaps.length && !w.up ? " warn" : ""}">${esc(note)}</span>
  </button>`;
}

export function groupsOf(list) {
  const out = [];
  for (const w of list) {
    const g = out.at(-1);
    if (g && g.label === w.air.label) g.list.push(w); else out.push({ label: w.air.label, list: [w] });
  }
  return out;
}

export function shelfHtml(list, openKey) {
  let i = 0;
  return groupsOf(list).map(g => {
    const have = g.list.reduce((s, w) => s + w.have.size, 0);
    return `<section class="sf-group">
      <header><h4>${esc(g.label)}</h4><span>${g.list.length} ${plural(g.list.length, "тайтл", "тайтла", "тайтлов")} · ${have} ${plural(have, "серия", "серии", "серий")}</span></header>
      <div class="sf-row">${g.list.map(w => bookHtml(w, i++, w.key === openKey)).join("")}</div>
    </section>`;
  }).join("");
}

function knots(w, from, to) {
  let out = "";
  for (let n = from; n <= to; n++) {
    const s = stateOf(w, n);
    const q = w.queue.get(n);
    out += `<li class="${s}" style="--n:${n - from}" title="Серия ${n}: ${STATE[s]}${q?.size_mb ? `, ${gb(q.size_mb)}` : ""}"><b>${n}</b>${s === "have" ? TICK : ""}</li>`;
  }
  return out;
}

export function chainHtml(w, from = 1, to = w.size) {
  let head = "";
  if (to - from > 26) {
    let run = from;
    while (run < to && w.have.has(run)) run++;
    const cut = Math.max(from, Math.min(run - 3, to - 20));
    if (cut > from + 3) { head = `<li class="have many" title="Серии ${from}–${cut - 1}: ${STATE.have}"><b>${from}–${cut - 1}</b></li>`; from = cut; }
  }
  return `<ol class="sf-chain${w.up ? " live" : ""}">${head}${knots(w, from, to)}</ol>`;
}

const heldRow = h => `
  <div class="sf-held">
    ${glyph("hold")}<span><b>Серия ${h.episode}</b> пришла раньше ${h.waits_for}-й${h.forced ? ", уходит без ожидания" : " и ждёт её"}</span>
    <button type="button" class="btn" data-hold-release="${esc(h.key)}"${h.forced ? " disabled" : ""}>Отправить без ожидания</button>
    <button type="button" class="btn ghost" data-hold-drop="${esc(h.key)}">Убрать</button>
  </div>`;

export function openHtml(w) {
  const src = w.poster ? esc(imgProxy(w.poster)) : "";
  const facts = [w.season > 1 ? `${w.season} сезон` : "", w.air.sort ? w.air.label : "", w.total ? `${w.have.size} из ${w.total} в архиве` : `${w.have.size} ${plural(w.have.size, "серия", "серии", "серий")} в архиве`].filter(Boolean).join(" · ");
  const line = w.up ? `${glyph("send")}Заливается серия ${w.up.episode ?? "без номера"}${w.up.since ? `, ${ago(w.up.since)}` : ""}`
    : w.gaps.length ? `Не хватает ${w.gaps.length > 1 ? "серий" : "серии"} ${range(w.gaps)}. Перешлите ${w.gaps.length > 1 ? "их" : "её"} боту в личку, он положит в эту же тему.`
      : w.full ? "Сезон собран целиком." : w.next ? `Бот ждёт серию ${w.next} и поставит номер сам.` : `Следующей ляжет серия ${w.last + 1}.`;
  return `
    ${src ? `<span class="q-lead-art sf-art" style="background-image:url('${src}')"></span>` : ""}
    <div class="sf-open-head"><div><h3>${esc(w.name)}</h3><p>${esc(facts)}</p></div>
      <button type="button" class="sf-close" data-sf-close title="Закрыть" aria-label="Закрыть"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></div>
    ${chainHtml(w)}
    <p class="sf-say${w.gaps.length && !w.up ? " warn" : ""}">${line}</p>
    ${[...w.held.values()].map(heldRow).join("")}
    <div class="sf-do">
      ${w.topic ? `<button type="button" class="btn" data-sf-topic="${w.topic.topic_id}">Тема № ${w.topic.topic_id}</button>` : `<span class="sf-none">Темы пока нет, бот создаст её сам</span>`}
      ${w.full ? "" : `<button type="button" class="btn" data-sf-next="${esc(w.key)}">Прописать следующей</button>`}
      <button type="button" class="btn" data-sf-check="${esc(w.key)}">Проверить подпись</button>
    </div>`;
}

export function queueHtml(d, list) {
  const total = d.queue?.total || 0;
  const eta = d.queue?.eta_min || 0;
  const time = eta >= 90 ? `${(eta / 60).toFixed(1)} ч` : `${eta} мин`;
  const order = new Map((d.queue?.items || []).map((q, i) => [keyOf(q.title, q.season), i]).reverse());
  const rows = list.filter(w => w.queue.size || w.loose.length).sort((a, b) => order.get(a.key) - order.get(b.key));
  const say = !total ? "Очередь пуста: всё, что пришло в канал, уже в архиве."
    : `${d.queue.paused ? "Заливка на паузе. " : ""}Ждёт <b>${total}</b> ${plural(total, "серия", "серии", "серий")}${eta ? `, при лимите ${d.queue.limit_mbit} Мбит/с это примерно <b>${time}</b>` : ""}. Идут по одной: тайтл за тайтлом, серия за серией.`;
  return `
    <div class="ar-card-head">
      <h4>${total ? glyph(d.queue.paused ? "hold" : "send") : ""}Очередь заливки <em>${total}</em></h4>
      <button type="button" class="btn danger" id="ar-requeue" title="Все перенесённые серии зальются заново (например, чтобы получили обложку); старая копия удаляется после успешной заливки новой">Перезалить всё заново</button>
    </div>
    <p class="ar-hint">${say}</p>
    ${rows.map(w => {
      const eps = [...w.queue.keys()].sort((a, b) => a - b);
      const mb = [...w.queue.values(), ...w.loose].reduce((s, q) => s + (q.size_mb || 0), 0);
      const from = eps.length ? Math.max(1, Math.min(eps[0], w.last || eps[0]) - 2) : 1;
      const n = eps.length + w.loose.length;
      return `<div class="sf-line${w.up ? " pour" : ""}" data-sf-line="${esc(w.key)}">
        ${w.poster ? `<img src="${esc(imgProxy(w.poster))}" alt="">` : `<span class="sf-noart">${esc(w.name.charAt(0))}</span>`}
        <div class="sf-line-t"><b>${esc(w.name)}</b><span>${w.up ? `${w.up.episode != null ? `Серия ${w.up.episode} заливается` : "Заливается"}${w.up.since ? `, ${ago(w.up.since)}` : ""}` : `${n} ${plural(n, "серия", "серии", "серий")}`}${mb ? ` · ${gb(mb)}` : ""}${w.loose.length ? " · номер поставит счётчик" : ""}</span>
        ${eps.length ? chainHtml(w, from, eps.at(-1)) : ""}</div>
      </div>`;
    }).join("")}
    ${d.queue?.more ? `<p class="ar-hint">И ещё ${d.queue.more}, они появятся здесь по мере заливки.</p>` : ""}`;
}

export function heldHtml(list) {
  const rows = list.filter(w => w.held.size);
  const n = rows.reduce((s, w) => s + w.held.size, 0);
  return `
    <h4>Ждут предыдущую серию <em>${n}</em></h4>
    <p class="ar-hint">Серия, которая пришла раньше предыдущей, ждёт здесь и уходит сама, как только предыдущая ляжет в архив. Если предыдущей не будет, отправьте её без ожидания.</p>
    ${rows.map(w => `<div class="sf-wait"><b>${esc(w.name)}</b>${chainHtml(w, Math.max(1, Math.min(...w.held.keys()) - 3), Math.max(...w.held.keys()))}${[...w.held.values()].map(heldRow).join("")}</div>`).join("")}`;
}

export const tagOf = w => {
  const name = w.name.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
  return name.toLowerCase() === w.tag ? name : tidy(w.tag).replaceAll(" ", "_");
};
