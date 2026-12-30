import { esc, toDate, ago, words, avatar, sessions, sessionBody, sessionMeta, personCard, dayFrom } from "./person.js";
import { roll, swapText, flip, glide, nameTips, flyFace, slideIn } from "./motion.js";

let dayAt = dayFrom(null);
const PREFS_KEY = "pulse-team-prefs";
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_) { return {}; } };
const savePrefs = p => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch (_) { } };
const SORTS = [["work", "по долгам"], ["seen", "по визиту"], ["act", "по активности"], ["name", "по имени"]];
const FEED_STEP = 40;
const fmtDay = d => d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });

function barsHtml(days) {
  const mx = Math.max(1, ...days), avg = days.reduce((a, b) => a + b, 0) / days.length;
  return `<div class="tm-bars">${days.map((c, i) => `<i data-i="${i}" class="${i === 13 ? "today" : ""}${c ? "" : " z"}" style="--n:${i};--v:${c ? Math.max(4, c / mx * 100) : 2}%"></i>`).join("")}
    ${avg ? `<span class="tm-avg" style="bottom:calc((100% - 14px) * ${(avg / mx).toFixed(4)})"><em>ср ${Math.round(avg)}</em></span>` : ""}</div>
    <div class="tm-bars-x"><span>${fmtDay(dayAt(0))}</span><span>${fmtDay(dayAt(7))}</span><span>сегодня</span></div>`;
}

function segments(total, parts) {
  const cells = parts.flatMap(([n, cls]) => Array(Math.min(total, n)).fill(cls));
  return `<span class="tm-segs">${Array.from({ length: Math.max(total, cells.length) }, (_, i) => `<i class="${cells[i] || ""}" style="--k:${i}"></i>`).join("")}</span>`;
}

export function showTeam(wrap, data, { send = () => { } } = {}) {
  const team = data.team || { people: [] };
  const people = team.people || [];
  const byName = Object.fromEntries(people.map(p => [p.name, p]));
  const persons = (data.algo && data.algo.persons) || {};
  const owner = !!data.workmap;
  dayAt = dayFrom(data.today);
  const feed = (data.workmap && data.workmap.recent) || (data.algo && data.algo.feed) || [];
  const allSess = sessions(feed);
  let feedShown = Math.min(FEED_STEP, allSess.length);
  const sess = allSess.slice(0, feedShown);
  const votes = team.votes;
  const weekOf = p => { const d = persons[p.name] && persons[p.name].days14; return d && d.length === 14 ? d.slice(7).reduce((a, b) => a + (Number(b) || 0), 0) : Number(p.week) || 0; };
  const midnight = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const seen = people.filter(p => p.last_at), never = people.filter(p => !p.last_at);
  const online = people.filter(p => p.online).length;
  const week = people.filter(p => weekOf(p) > 0).length;
  const todayPeople = people.filter(p => !p.online && p.last_at && toDate(p.last_at).getTime() >= midnight);
  const prefs = loadPrefs();
  const votedN = people.filter(p => p.voted).length;
  const plist = Object.values(persons);
  const teamDays = plist.length ? Array.from({ length: 14 }, (_, i) => plist.reduce((a, pi) => a + ((pi.days14 || [])[i] || 0), 0)) : null;
  const hasDays = teamDays && teamDays.some(Boolean);
  const thisWeek = hasDays ? teamDays.slice(7).reduce((a, b) => a + b, 0) : 0, lastWeek = hasDays ? teamDays.slice(0, 7).reduce((a, b) => a + b, 0) : 0;
  const delta = lastWeek ? Math.round((thisWeek - lastWeek) / lastWeek * 100) : null;
  const toolSum = {};
  for (const p of people) for (const t of (persons[p.name] && persons[p.name].tools) || []) {
    if (!(t.count > 0)) continue;
    const row = toolSum[t.label] || (toolSum[t.label] = { label: t.label, value: 0, count: 0 });
    row.value++; row.count += t.count;
  }
  const places = Object.values(toolSum).sort((a, b) => b.value - a.value || b.count - a.count).slice(0, 6);
  const debtors = people.filter(p => p.work && p.work.waiting > 0).sort((a, b) => b.work.overdue - a.work.overdue || b.work.waiting - a.work.waiting);
  const hasWork = people.some(p => p.work);
  const maxWait = Math.max(1, ...debtors.map(p => p.work.waiting));
  const topDay = hasDays ? Object.entries(persons).map(([n, pi]) => [n, (pi.days14 || []).slice(7).reduce((a, b) => a + (Number(b) || 0), 0)]).sort((a, b) => b[1] - a[1])[0] : null;
  const topShare = topDay && thisWeek ? Math.round(topDay[1] / thisWeek * 100) : 0;
  const onlinePeople = people.filter(p => p.online);

  const errs = data.errors;
  const ERR_KIND = { toast: ["!", "показано на экране"], api: ["⇅", "сбой связи или сервера"], crash: ["✕", "сбой программы"] };
  const errHtml = g => {
    const [icon, kindText] = ERR_KIND[g.kind] || ["!", ""];
    return `<details class="tm-err is-${esc(g.kind)}"><summary><i aria-hidden="true">${icon}</i>
      <span class="tm-err-t"><b>${esc(g.message)}</b><small>${esc(kindText)} · ${g.count} ${words(g.count, "раз", "раза", "раз")} · ${g.people.length} ${words(g.people.length, "человек", "человека", "человек")} · ${esc(ago(g.last_at))}</small></span>
      <span class="tm-stack">${g.people.slice(0, 4).map(n => av(n, "xs")).join("")}</span></summary>
      <div class="tm-err-cases">${g.cases.map(c => `<div class="tm-case">
        <div class="tm-case-h">${av(c.who, "xs")}<b>${esc(c.who)}</b><small>${esc(ago(c.at))}${c.screen ? ` · ${esc(c.screen)}` : ""}${c.version ? ` · v${esc(c.version)}` : ""}</small></div>
        <ol class="tm-trail">${(c.trail || []).map(t => `<li>${esc(t)}</li>`).join("")}<li class="bad">${esc(c.detail || "ошибка")}</li></ol>
      </div>`).join("")}</div></details>`;
  };
  const av = (name, size = "", ring = "") => avatar(byName[name], name, size, ring);
  const spark = days => {
    const mx = Math.max(1, ...days);
    if (!days.some(Boolean)) return `<span class="tm-spark idle">${days.map(() => '<i class="z"></i>').join("")}</span>`;
    return `<span class="tm-spark" aria-label="Активность за 14 дней">${days.map(c => `<i style="height:${c ? Math.max(14, Math.round(c / mx * 100)) : 6}%"${c ? "" : ' class="z"'}></i>`).join("")}</span>`;
  };
  const verKey = v => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?/i.exec(String(v || ""));
    return m ? [+m[1], +m[2], +m[3], m[4] == null ? Infinity : +m[4]] : null;
  };
  const verCmp = (a, b) => { for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
  const chan = v => (/-alpha/i.test(String(v)) ? "alpha" : "stable");
  const newest = list => list.filter(verKey).sort((a, b) => verCmp(verKey(b), verKey(a)))[0] || null;
  const latestBy = { alpha: newest(people.map(p => p.version).filter(v => v && chan(v) === "alpha")), stable: newest(people.map(p => p.version).filter(v => v && chan(v) === "stable")) };
  const latestVer = latestBy.stable || latestBy.alpha;
  const isOld = p => { const top = p.version && latestBy[chan(p.version)]; return !!(top && verKey(p.version) && verCmp(verKey(p.version), verKey(top)) < 0); };
  const shortVer = v => String(v).replace(/\+.*$/, "");
  const PRE_VER = "до v2.3.9";
  const verHtml = p => p.version ? `<span class="tm-ver${isOld(p) ? " old" : ""}" title="${esc(p.version)}">v${esc(shortVer(p.version))}</span>`
    : p.desktop ? `<span class="tm-ver old" title="Версии до 2.3.9 номер не сообщают, программу пора обновить">${PRE_VER}</span>` : "";
  const withVer = people.filter(p => p.version), oldPeople = people.filter(isOld);
  const unknownVer = people.filter(p => !p.version && (p.desktop || p.last_at));
  const loadBar = w => `<i class="tm-load" style="--w:${Math.round(w.waiting / maxWait * 100)}%;--l:${w.waiting ? Math.round(w.overdue / w.waiting * 100) : 0}%"></i>`;
  const workHtml = p => {
    const w = p.work;
    if (!w) return "";
    if (w.paused) return `<span class="tm-work calm-w"><span>на паузе до ${esc(fmtDay(new Date(`${w.paused}T12:00:00`)))}</span></span>`;
    if (!w.waiting) return `<span class="tm-work calm-w"><span>долгов нет</span>${w.done ? `<em>закрыто ${w.done}</em>` : ""}</span>`;
    return `<span class="tm-work"><span><b>${w.waiting}</b> ${words(w.waiting, "серия ждёт", "серии ждут", "серий ждёт")}</span>${w.overdue ? `<em class="bad">${w.overdue} просрочено</em>` : w.done ? `<em>закрыто ${w.done}</em>` : ""}${loadBar(w)}</span>`;
  };
  const pathOf = p => {
    const last = allSess.find(x => x.who === p.name && x.places.length);
    return last ? last.places.slice(-3).join(" → ") : "";
  };
  const footHtml = p => {
    if (!hasDays) return "";
    const days = (persons[p.name] && persons[p.name].days14) || Array(14).fill(0), w = weekOf(p), path = pathOf(p);
    return `<span class="tm-tile-bot${path ? " turns" : ""}"><span class="tm-face">${spark(days.length === 14 ? days : Array(14).fill(0))}<span class="tm-week">${isOld(p) ? verHtml(p) : w ? `${w.toLocaleString("ru-RU")} ${words(w, "действие", "действия", "действий")}` : "за неделю тихо"}</span></span>${path ? `<span class="tm-face back"><small>${esc(path)}</small></span>` : ""}</span>`;
  };
  const tile = (p, i) => `<button type="button" class="tm-tile tm-rise${p.online ? " on" : ""}" style="--i:${i}" data-p="${esc(p.name)}" ${filterAttrs(p)}>
      <span class="tm-tile-top">${av(p.name, "", p.online ? "is-on" : "")}<span class="tm-who"><b>${esc(p.name)}</b><small>${esc(p.roles.length ? p.roles.join(" · ") : "без роли")}</small></span>
        <em class="tm-state${p.online ? " is-on" : ""}">${p.online ? "в сети" : esc(ago(p.last_at))}</em></span>
      ${workHtml(p)}
      ${footHtml(p)}
    </button>`;
  const filterAttrs = p => `data-on="${p.online ? 1 : 0}" data-act="${weekOf(p) > 0 ? 1 : 0}" data-nv="${votes && !p.voted ? 1 : 0}" data-wait="${p.work && p.work.waiting ? 1 : 0}" data-q="${esc(`${p.name} ${p.roles.join(" ")}`.toLowerCase())}" data-w="${weekOf(p)}" data-debt="${p.work ? p.work.overdue * 1000 + p.work.waiting : 0}" data-n="${people.indexOf(p)}"`;
  const sessHtml = s => `<div class="tm-s tm-rise" style="--i:${Math.min(12, Math.max(0, allSess.indexOf(s)) % FEED_STEP + 4)}">${av(s.who, "sm")}<div class="tm-s-body">
      <div class="tm-s-h"><button type="button" class="tm-link" data-p="${esc(s.who)}">${esc(s.who)}</button><small>${sessionMeta(s)}</small></div>
      ${sessionBody(s)}
    </div></div>`;
  const voteHtml = () => {
    if (!votes) return `<p class="tm-muted">Сезона для голосования пока нет.</p>`;
    return votes.titles.map((t, i) => {
      const total = t.likes.length + t.dislikes.length;
      return `<div class="tm-vote tm-rise" style="--i:${Math.min(12, i + 3)}"><span class="tm-rank">${i + 1}</span><div class="tm-vote-b">
        <b title="${esc(t.name)}">${esc(t.name)}</b>
        ${segments(people.length, [[t.likes.length, "up"], [t.dislikes.length, "dn"]])}
        <span class="tm-vrow"><span class="tm-stack">${t.likes.map(n => av(n, "xs")).join("")}${t.dislikes.map(n => av(n, "xs", "dn")).join("")}</span>
          <small>${total ? `<b class="up">${t.likes.length}</b> за${t.dislikes.length ? ` · <b class="dn">${t.dislikes.length}</b> против` : ""}` : "нет голосов"}</small></span>
      </div></div>`;
    }).join("");
  };

  wrap.classList.add("team-mode");
  const verNote = oldPeople.length || unknownVer.length ? "" : withVer.length ? `программа у всех свежая, ${esc(shortVer(latestVer))}` : "";
  const stale = [...oldPeople, ...unknownVer];
  const staleHtml = () => stale.length ? `<div class="tm-old" tabindex="0">
      <div class="tm-old-b"><span class="tm-stack">${stale.slice(0, 6).map(p => av(p.name, "xs")).join("")}</span><span><b>${stale.length}</b> со старой программой</span>${latestVer ? `<small>свежая ${esc(shortVer(latestVer))}</small>` : ""}</div>
      <div class="tm-old-pop"><div>${stale.map((p, i) => `<button type="button" style="--i:${i}" data-p="${esc(p.name)}">${av(p.name, "xs")}<span>${esc(p.name)}</span>${verHtml(p) || `<span class="tm-ver unk">версия неизвестна</span>`}</button>`).join("")}</div></div>
    </div>` : "";
  const overdueAll = debtors.reduce((a, p) => a + p.work.overdue, 0);
  wrap.innerHTML = `<div class="tm">
    <header class="tm-head tm-rise">
      <div><h1>Команда</h1><p>${[`${online} из ${people.length} в сети`, hasWork ? (debtors.length ? `${debtors.length} ${words(debtors.length, "человек", "человека", "человек")} с долгами по сериям` : "долгов по сериям нет") : "", verNote].filter(Boolean).join(" · ")}</p></div>
      ${staleHtml()}
    </header>
    <div class="tm-bento${places.length ? "" : " three"}">
      ${hasWork ? `<div class="tm-b tm-debt tm-rise" style="--i:0">
        <div class="tm-b-h"><span>Кого ждут серии</span><small>${overdueAll ? "красное: срок прошёл" : ""}</small></div>
        <div class="tm-debts">${debtors.slice(0, 6).map(p => `<button type="button" data-p="${esc(p.name)}">${av(p.name, "xs")}<span>${esc(p.name)}</span>${loadBar(p.work)}<em title="${esc(`${p.work.waiting} ждёт, из них просрочено ${p.work.overdue}`)}">${p.work.waiting}</em></button>`).join("") || `<p class="tm-muted">Все части сданы.</p>`}</div>
        ${debtors.length > 6 ? `<button type="button" class="tm-rest" data-filter-go="wait"><span class="tm-stack">${debtors.slice(6, 12).map(p => av(p.name, "xs")).join("")}</span>ещё ${debtors.length - 6}</button>` : ""}
      </div>` : ""}
      ${hasDays ? `<div class="tm-b tm-act tm-rise" style="--i:1">
        <div class="tm-b-h"><span>Активность в программе</span><small>14 дней</small></div>
        <div class="tm-big"><b data-roll="${thisWeek}"></b>${delta != null ? `<em class="tm-delta ${delta >= 0 ? "up" : "dn"}" title="К прошлой неделе">${delta >= 0 ? "+" : "−"}${Math.abs(delta)} %</em>` : ""}</div>
        <small class="tm-big-sub" data-def="${esc(`действий за 7 дней${topShare >= 50 ? `, из них ${topShare} % у ${topDay[0]}` : ""}`)}">${esc(`действий за 7 дней${topShare >= 50 ? `, из них ${topShare} % у ${topDay[0]}` : ""}`)}</small>
        ${barsHtml(teamDays)}
      </div>` : `<div class="tm-b tm-rise" style="--i:1"><div class="tm-b-h"><span>Активны за неделю</span></div><div class="tm-big"><b data-roll="${week}"></b><small>из ${people.length}</small></div>${segments(people.length, [[week, "on"]])}<div class="tm-faces">${people.filter(p => weekOf(p) > 0).map(p => `<button type="button" class="tm-live-p" data-p="${esc(p.name)}">${av(p.name, "sm")}<span>${esc(p.name)}</span></button>`).join("")}</div></div>`}
      <div class="tm-b tm-live tm-rise" style="--i:2">
        <div class="tm-b-h"><span>Сейчас в сети</span>${onlinePeople.length ? `<i class="tm-pulse" aria-hidden="true"></i>` : ""}</div>
        <div class="tm-live-av">${onlinePeople.length ? onlinePeople.map(p => `<button type="button" class="tm-live-p" data-p="${esc(p.name)}">${av(p.name, "sm", "is-on")}<span>${esc(p.name)}</span></button>`).join("") : `<small class="tm-big-sub">${seen[0] ? `последний вход: ${esc(seen[0].name)}, ${esc(ago(seen[0].last_at))}` : "никого"}</small>`}</div>
        ${todayPeople.length ? `<div class="tm-today"><small>Сегодня уже заходили</small><span class="tm-stack big">${todayPeople.map(p => `<button type="button" class="tm-av-btn" data-p="${esc(p.name)}" title="${esc(p.name)} · ${esc(ago(p.last_at))}">${av(p.name, "sm")}</button>`).join("")}</span></div>` : ""}
      </div>
      ${places.length ? `<div class="tm-b tm-rise" style="--i:3">
        <div class="tm-b-h"><span>Чем пользуются</span><small>людей за 30 дней</small></div>
        <div class="tm-places">${places.map((x, i) => `<div style="--i:${i}"><span title="${esc(x.label)}">${esc(x.label)}</span>${segments(people.length, [[x.value, "on"]])}<em>${x.value}</em></div>`).join("")}</div>
      </div>` : ""}
    </div>
    <div class="tm-main">
      <div class="tm-left">
        <section><div class="tm-sec-h"><h2>Люди <span class="tm-count">${people.length}</span></h2>
          <div class="tm-tools">
            <label class="tm-search"><input type="search" placeholder="Имя или роль" aria-label="Найти человека" autocomplete="off" spellcheck="false"><kbd>/</kbd></label>
            <button type="button" class="tm-sort" title="Порядок карточек"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 13V3M5 3 2.5 5.5M5 3l2.5 2.5"/><path d="M11 3v10M11 13l2.5-2.5M11 13l-2.5-2.5"/></svg><em class="tm-sort-w"></em></button>
            <div class="tm-seg" role="tablist" aria-label="Кого показать"><i class="tm-seg-ind"></i>
              ${[["all", "Все", people.length], ["on", "В сети", online], ...(hasWork ? [["wait", "С долгами", debtors.length]] : []), ["act", "Активные", week], ...(votes ? [["nv", "Без голоса", votes.not_voted.length]] : [])]
                .map(([k, l, n], i) => `<button type="button" role="tab" data-filter="${k}" aria-selected="${i === 0}">${l}<em>${n}</em></button>`).join("")}
            </div>
          </div></div>
          <div class="tm-tiles">${seen.map(tile).join("") || `<p class="tm-muted">Пока никто не заходил.</p>`}</div>
          ${never.length ? `<div class="tm-never"><span>Ещё ни разу не заходили</span><div>${never.map(p => `<button type="button" class="tm-chip" data-p="${esc(p.name)}" ${filterAttrs(p)}>${av(p.name, "xs")}${esc(p.name)}</button>`).join("")}</div></div>` : ""}
          <p class="tm-muted tm-none" hidden>Никого под этот фильтр.</p>
        </section>
        ${errs ? `<section class="tm-errs"><h2>Ошибки <span>${errs.total}</span><small>${errs.retention_hours || 24} ч · у тех, кто включил статистику</small></h2>
          ${errs.groups.length ? `<div class="tm-elist">${errs.groups.map(errHtml).join("")}</div>` : `<p class="tm-muted">Ошибок не было.</p>`}
        </section>` : ""}
        <section><h2>Кто что делал <span>${allSess.length}</span></h2>
          ${sess.length ? `<div class="tm-feed">${sess.map(sessHtml).join("")}</div>${allSess.length > feedShown ? `<button type="button" class="tm-more">Показать ещё</button>` : ""}` : `<p class="tm-muted">${owner ? "Пока ничего не замечено." : "Ленту действий видит только владелец."}</p>`}
        </section>
      </div>
      <aside class="tm-right"><section><h2>Голосование ${votes && votes.season ? `<span>${esc(votes.season)}</span>` : ""}</h2>
        ${votes ? `<div class="tm-vsum">${segments(people.length, [[votedN, "on"]])}<small>${votedN} из ${people.length} проголосовали</small>${votes.not_voted.length ? `<button type="button" class="tm-mini" data-filter-go="nv">Кто ещё нет</button>` : ""}</div>` : ""}
        <div class="tm-votes">${voteHtml()}</div></section></aside>
    </div>
    <div class="tm-scrim" hidden></div><aside class="tm-drawer" hidden aria-label="Сведения о человеке"></aside>
  </div>`;

  wrap.querySelectorAll("[data-roll]").forEach(el => roll(el, Number(el.dataset.roll) || 0));
  const act = wrap.querySelector(".tm-act .tm-bars");
  if (act) {
    const box = act.closest(".tm-act"), num = box.querySelector(".tm-big b"), sub = box.querySelector(".tm-big-sub"), delta = box.querySelector(".tm-delta");
    act.addEventListener("mouseover", e => {
      const bar = e.target.closest("[data-i]");
      if (!bar) return;
      const i = Number(bar.dataset.i);
      roll(num, teamDays[i]);
      delta?.classList.add("off");
      const lead = Object.entries(persons).map(([n, pi]) => [n, Number((pi.days14 || [])[i]) || 0]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1])[0];
      sub.textContent = `${words(teamDays[i], "действие", "действия", "действий")} · ${i === 13 ? "сегодня" : fmtDay(dayAt(i))}${lead && teamDays[i] ? ` · больше всех ${lead[0]} (${Math.round(lead[1] / teamDays[i] * 100)}%)` : ""}`;
    });
    act.addEventListener("mouseleave", () => { roll(num, thisWeek); delta?.classList.remove("off"); sub.textContent = sub.dataset.def; });
  }
  glide(wrap.querySelector(".tm-debts"), "button");
  glide(wrap.querySelector(".tm-live-av"), "button");
  glide(wrap.querySelector(".tm-faces"), "button");
  nameTips(wrap.querySelector(".tm"));
  const seg = wrap.querySelector(".tm-seg"), ind = seg && seg.querySelector(".tm-seg-ind");
  const search = wrap.querySelector(".tm-search input"), sortBtn = wrap.querySelector(".tm-sort");
  const tilesBox = wrap.querySelector(".tm-tiles"), nevBox = wrap.querySelector(".tm-never > div");
  const peopleEls = () => [...wrap.querySelectorAll(".tm-tiles .tm-tile, .tm-never .tm-chip")];
  const view = { filter: seg && seg.querySelector(`[data-filter="${prefs.filter}"]`) ? prefs.filter : "all", sort: SORTS.some(x => x[0] === prefs.sort) ? prefs.sort : hasWork ? "work" : "seen", q: "" };
  const moveInd = btn => { if (ind && btn) { ind.style.width = `${btn.offsetWidth}px`; ind.style.transform = `translateX(${btn.offsetLeft - 4}px)`; } };
  const apply = () => {
    if (!seg) return;
    const btn = seg.querySelector(`[data-filter="${view.filter}"]`);
    seg.querySelectorAll("[data-filter]").forEach(b => b.setAttribute("aria-selected", String(b === btn)));
    moveInd(btn);
    const q = view.q.trim().toLowerCase();
    let shown = 0;
    peopleEls().forEach(el => {
      const ok = (view.filter === "all" || el.dataset[view.filter] === "1") && (!q || (el.dataset.q || "").includes(q));
      el.hidden = !ok; if (ok) shown++;
    });
    const nev = wrap.querySelector(".tm-never");
    if (nev) nev.hidden = ![...nev.querySelectorAll(".tm-chip")].some(c => !c.hidden);
    wrap.querySelector(".tm-none").hidden = shown > 0;
    const cnt = wrap.querySelector(".tm-count");
    if (cnt) cnt.textContent = shown === people.length ? String(people.length) : `${shown} из ${people.length}`;
  };
  const applySort = () => {
    if (sortBtn) swapText(sortBtn.querySelector(".tm-sort-w"), SORTS.find(x => x[0] === view.sort)[1]);
    const cmp = view.sort === "work" ? (a, b) => b.dataset.debt - a.dataset.debt || a.dataset.n - b.dataset.n
      : view.sort === "act" ? (a, b) => b.dataset.w - a.dataset.w || a.dataset.n - b.dataset.n
      : view.sort === "name" ? (a, b) => a.dataset.p.localeCompare(b.dataset.p, "ru", { sensitivity: "base" })
        : (a, b) => a.dataset.n - b.dataset.n;
    if (tilesBox) [...tilesBox.querySelectorAll(".tm-tile")].sort(cmp).forEach(el => tilesBox.appendChild(el));
    if (nevBox) [...nevBox.querySelectorAll(".tm-chip")].sort(cmp).forEach(el => nevBox.appendChild(el));
  };
  const remember = () => savePrefs({ filter: view.filter, sort: view.sort });
  const setFilter = key => { flip(peopleEls(), () => { view.filter = key; apply(); }); remember(); };
  if (seg) {
    applySort(); apply();
    requestAnimationFrame(() => moveInd(seg.querySelector('[aria-selected="true"]')));
    seg.addEventListener("click", e => { const b = e.target.closest("[data-filter]"); if (b) setFilter(b.dataset.filter); });
  }
  sortBtn?.addEventListener("click", () => {
    view.sort = SORTS[(SORTS.findIndex(x => x[0] === view.sort) + 1) % SORTS.length][0];
    flip(peopleEls(), applySort); remember();
  });
  search?.addEventListener("input", () => { flip(peopleEls(), () => { view.q = search.value; apply(); }); });
  wrap.querySelectorAll("[data-filter-go]").forEach(b => b.addEventListener("click", () => {
    setFilter(b.dataset.filterGo);
    wrap.querySelector(".tm-seg").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  const more = wrap.querySelector(".tm-more"), feedBox = wrap.querySelector(".tm-feed");
  more?.addEventListener("click", () => {
    const next = allSess.slice(feedShown, feedShown + FEED_STEP);
    feedShown += next.length;
    feedBox.insertAdjacentHTML("beforeend", next.map(sessHtml).join(""));
    if (feedShown >= allSess.length) more.remove();
    else more.textContent = `Показать ещё · осталось ${allSess.length - feedShown}`;
  });
  if (more) more.textContent = `Показать ещё · осталось ${allSess.length - feedShown}`;

  const drawer = wrap.querySelector(".tm-drawer"), scrim = wrap.querySelector(".tm-scrim");
  let showRaf = 0;
  const close = () => { cancelAnimationFrame(showRaf); drawer.classList.remove("on"); scrim.classList.remove("on"); setTimeout(() => { if (!drawer.classList.contains("on")) { drawer.hidden = true; scrim.hidden = true; } }, 220); };
  let current = null;
  const navList = () => peopleEls().filter(el => !el.hidden).map(el => el.dataset.p);
  const open = (name, from = null, dir = 0) => {
    const p = byName[name]; if (!p) return;
    current = name;
    const nav = navList(), pos = nav.indexOf(name);
    const arrows = pos >= 0 && nav.length > 1 ? `<span class="tm-d-nav"><button type="button" data-nav="-1" aria-label="Предыдущий" title="Предыдущий (←)">‹</button><small>${pos + 1} / ${nav.length}</small><button type="button" data-nav="1" aria-label="Следующий" title="Следующий (→)">›</button></span>` : "";
    const version = p.version ? `Версия программы ${esc(shortVer(p.version))}${isOld(p) ? `, есть новее: ${esc(shortVer(latestBy[chan(p.version)]))}` : ""}` : p.desktop ? "Программа старая, пора обновить" : "";
    drawer.innerHTML = personCard(data, name, { nav: arrows, version });
    drawer.querySelector(".pd-x").addEventListener("click", close);
    drawer.querySelectorAll("[data-nav]").forEach(b => b.addEventListener("click", () => step(Number(b.dataset.nav))));
    drawer.querySelectorAll("[data-open]").forEach(b => b.addEventListener("click", () => send({ type: "open-report", public_id: b.dataset.open })));
    const fresh = drawer.hidden;
    drawer.hidden = false; scrim.hidden = false;
    if (dir) slideIn([...drawer.children].flatMap(x => x.classList.contains("pc-h") ? [...x.children].slice(0, 2) : [x]), dir);
    else if (fresh) {
      drawer.style.transition = "none"; drawer.style.transform = "none";
      const face = drawer.querySelector(".pc-h .tm-av");
      flyFace(from, face);
      drawer.style.transform = ""; void drawer.offsetWidth; drawer.style.transition = "";
    }
    cancelAnimationFrame(showRaf);
    showRaf = requestAnimationFrame(() => { drawer.classList.add("on"); scrim.classList.add("on"); });
  };
  const step = d => {
    const nav = navList(), i = nav.indexOf(current);
    if (i >= 0 && nav.length > 1) open(nav[(i + d + nav.length) % nav.length], null, d);
  };
  const isOpen = () => !drawer.hidden;
  wrap.addEventListener("click", e => {
    const b = e.target.closest("[data-p]");
    if (b && !drawer.contains(b)) open(b.dataset.p, b.querySelector(".tm-av"));
  });
  scrim.addEventListener("click", close);
  document.addEventListener("keydown", e => {
    const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]");
    if (e.key === "Escape") {
      if (isOpen()) close();
      else if (typing && search && e.target === search && search.value) { search.value = ""; view.q = ""; apply(); }
      return;
    }
    if (isOpen() && !typing && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); step(e.key === "ArrowLeft" ? -1 : 1); return; }
    if (!isOpen() && !typing && search && (e.key === "/" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f"))) { e.preventDefault(); search.focus(); search.select(); }
  });
}
