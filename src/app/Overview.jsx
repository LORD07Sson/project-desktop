import brandLogoUrl from "../assets/brand-logo.png";

import { render } from "solid-js/web";
import { pipelinePct, plural, $, esc, initials, STATUS_COLOR_VAR } from "./utils.js";
import { loadPeopleNames, personName } from "./people-names.js";
import { For, Show, createSignal, createEffect, on, onCleanup } from "solid-js";
import { apiGet, openSheet, dialogSkeletonHtml, keepOnReload } from "./api.js";

import { avatarHtml, loadAvatars } from "./profile.js";
import { openReportDetail } from "./report-detail.js";
import { seriesParts } from "./reports.js";
import { openTicketsSheet } from "./tickets.js";
import { openBirthdaysSheet } from "./birthdays.js";
import { iconHtml } from "./icons.js";
import { imgProxy, titleArt } from "./title-page.js";
import { state } from "./state.js";
import { switchTab } from "./tabs.js";
import { setBackdrop } from "./backdrop.js";
import { Crack, Shards, DoomStage, TonedImage, bakePieces, TimeLens, aimLens, aimedTarget, placeTargets, strike, timeJump, crackLevel, gloomLevel, btnCrackHtml } from "./Crack.jsx";

const DAY_MS = 86400000;
const WEEKDAYS_SHORT = ["ВС", "ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ"];
const WEEKDAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const FLOW = ["draft", "review", "revision", "working", "completed"];

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Доброй ночи";
  if (h < 12) return "Доброе утро";
  if (h < 17) return "Добрый день";
  return "Добрый вечер";
}

function todayLabel() {
  const d = new Date();
  const wd = WEEKDAYS[d.getDay()];
  return `${wd[0].toUpperCase()}${wd.slice(1)}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function todayStr() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function daysLeft(deadline) {
  if (!deadline) return null;
  return Math.round((Date.parse(deadline.slice(0, 10)) - Date.parse(todayStr())) / DAY_MS);
}

function ddmm(deadline) {
  return `${deadline.slice(8, 10)}.${deadline.slice(5, 7)}`;
}

const isOpen = r => r.status !== "completed" && r.status !== "cancelled";

function attentionItems(reports) {
  const items = [];
  const seen = new Set();
  const push = (r, rank, tag, tone, sub, short) => {
    if (seen.has(r.public_id)) return;
    seen.add(r.public_id);
    items.push({ r, rank, tag, tone, sub, short: short || tag });
  };
  const open = reports.filter(isOpen);
  open.forEach(r => {
    const left = daysLeft(r.deadline);
    if (left !== null && left < 0) {
      push(r, left / 1000, `просрочено на ${-left} ${plural(-left, "день", "дня", "дней")}`, "red", `${r.status_label} · срок был ${ddmm(r.deadline)}`, `${-left} дн. просрочки`);
    }
  });
  open.forEach(r => {
    const left = daysLeft(r.deadline);
    if (left === 0 || left === 1) push(r, 1 + left, left === 0 ? "сегодня" : "завтра", "yel", `${r.status_label} · дедлайн ${left === 0 ? "сегодня" : "завтра"}`);
  });
  open.filter(r => r.stuck).forEach(r => push(r, 3, "без движения", "blue", `${r.status_label} · статус не менялся 3+ дня`));
  return items.sort((a, b) => a.rank - b.rank);
}

function Sparkline(props) {
  const vals = props.values || [];
  if (vals.length < 2 || vals.every(v => !v)) return <div class="ov2-spark-empty" />;
  const max = Math.max(1, ...vals);
  const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 100},${26 - (v / max) * 22}`).join(" ");
  return (
    <svg class="ov2-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
    </svg>
  );
}

function EmptyStudio(props) {
  const members = props.data.access?.allowed || 0;
  const teamReady = members > 1;
  return (
    <div class="ov2-empty">
      <div class="ov2-empty-mark brand-logo"><img class="brand-img" src={brandLogoUrl} alt="" draggable={false} /></div>
      <h1>Команда готова к первому сезону</h1>
      <p>Серий пока нет, поэтому здесь три шага вместо пустых графиков. Как только появится первая серия, тут будет живой обзор.</p>
      <div class="ov2-steps">
        <div class={`bcell ov2-step${teamReady ? " done" : ""}`}>
          <span class="ov2-step-n">{teamReady ? "✓" : "1"}</span>
          <b>{teamReady ? "Команда в сборе" : "Соберите команду"}</b>
          <p>{teamReady ? `В команде ${members} ${plural(members, "участник", "участника", "участников")}.` : "Пригласите озвучку и звукорежиссёра, доступ выдаётся через бота."}</p>
          <button class="btn" onClick={() => switchTab("team")}>Команда</button>
        </div>
        <div class="bcell ov2-step">
          <span class="ov2-step-n">2</span>
          <b>Выберите тайтл</b>
          <p>Проголосуйте за тайтлы эфир-сезона: лидер голосования и пойдёт в работу.</p>
          <button class="btn primary" onClick={() => switchTab("titles")}>К голосованию</button>
        </div>
        <div class="bcell ov2-step">
          <span class="ov2-step-n">3</span>
          <b>Заведите первую серию</b>
          <p>На «Доске» задаются серия, исполнители и дедлайн. Дальше статусы двигаются по ходу работы.</p>
          <button class="btn" onClick={() => switchTab("board")}>Открыть доску</button>
        </div>
      </div>
    </div>
  );
}

const cleanLabel = s => (s || "").replace(/^[^\p{L}\p{N}]+/u, "");
// Номер серии: поле episode, иначе из названия в любой форме («8 серия», «серия 8», «Святая - 05»).
const epNum = r => { if (r.episode) return Number(r.episode); const m = /(\d+)/.exec(seriesParts(r).ep || ""); return m ? Number(m[1]) : null; };
const showName = r => r.title_name || (r.title || "").replace(/\s*[,—–-]\s*сери[яи].*$/i, "");
const stageOf = r => (r.pipeline_roles && r.pipeline_roles.length && r.pipeline_stage != null
  ? r.pipeline_roles[Math.min(r.pipeline_stage, r.pipeline_roles.length - 1)]
  : cleanLabel(r.status_label));
const STATUS_PCT = { draft: 6, working: 45, revision: 60, review: 75, completed: 100 };
const progressOf = r => pipelinePct(r) ?? STATUS_PCT[r.status] ?? 0;
const statusColor = st => `var(${STATUS_COLOR_VAR[st] || "--s-draft"})`;
const lateText = left => (left === null ? "" : left < 0 ? `−${-left} дн.` : left === 0 ? "сегодня" : left === 1 ? "завтра" : "");
const waitText = r => {
  const names = [...new Map((r.waiting_for || []).map(p => [String(p.telegram_id || p.name), personName(p.telegram_id, p.name)])).values()];
  if (names.length === 1) return `Ждём: ${names[0]}`;
  if (names.length) return `Ждём ${names.length} ${plural(names.length, "человека", "человек", "человек")}`;
  return (r.pipeline_roles || []).length && (r.pipeline_done || 0) >= r.pipeline_roles.length ? "Можно собирать" : stageOf(r);
};
const pad2 = n => String(n).padStart(2, "0");

function countdown(now) {
  const end = new Date(now);
  end.setHours(23, 59, 59, 0);
  const s = Math.max(0, Math.floor((end - now) / 1000));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}

function heroLead(it) {
  const left = daysLeft(it.r.deadline);
  if (it.tone === "blue") return "Статус не менялся три дня и больше: стоит узнать, что мешает.";
  if (left !== null && left < 0) return `Срок был ${ddmm(it.r.deadline)}, серия опаздывает на ${-left} ${plural(-left, "день", "дня", "дней")}.`;
  if (left === 0) return "Сдать нужно сегодня до полуночи.";
  if (left === 1) return "Срок завтра, самое время проверить, всё ли готово.";
  return left !== null ? `Срок ${ddmm(it.r.deadline)}, через ${left} ${plural(left, "день", "дня", "дней")}.` : "Срок не назначен.";
}

function heroKick(it) {
  const left = daysLeft(it.r.deadline);
  if (it.tone === "red") return `Горит · ${it.tag}`;
  if (it.tone === "blue") return "Без движения";
  if (left === 0) return "Горит · сдать сегодня";
  if (left === 1) return "Срок завтра";
  return "Ближайший срок";
}

function Hero(props) {
  const items = props.items;
  const [idx, setIdx] = createSignal(0);
  const [now, setNow] = createSignal(new Date());
  const [paused, setPaused] = createSignal(false);
  const tick = setInterval(() => setNow(new Date()), 1000);
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [leaving, setLeaving] = createSignal([]);
  const fades = new Set();
  let flip;
  const turn = () => {
    clearTimeout(flip);
    if (reducedMotion || paused() || items.length < 2) return;
    flip = setTimeout(() => (document.hidden ? turn() : setIdx(i => (i + 1) % items.length)), 8000);
  };
  createEffect(on([idx, paused], turn));
  createEffect(on(idx, (to, from) => {
    if (from === undefined) return;
    setLeaving(l => [...l.filter(i => i !== to), from]);
    const fade = setTimeout(() => { fades.delete(fade); setLeaving(l => l.filter(i => i !== from)); }, 1200);
    fades.add(fade);
  }, { defer: false }));
  onCleanup(() => { clearInterval(tick); clearTimeout(flip); fades.forEach(clearTimeout); });
  createEffect(() => {
    const r = items[idx()]?.r;
    if (r) setBackdrop(titleArt(r.title_id, "banner", 1440), imgProxy(r.poster_url));
  });
  const go = i => setIdx(i);
  return (
    <section class="kd-hero" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <For each={items}>
        {(it, i) => {
          const r = it.r;
          const poster = imgProxy(r.poster_url);
          const banner = titleArt(r.title_id, "banner", 1440);
          const [bannerFailed, setBannerFailed] = createSignal(false);
          const left = daysLeft(r.deadline);
          const ep = epNum(r);
          const liveLeft = () => { now(); return daysLeft(r.deadline); };
          const crack = () => crackLevel(liveLeft(), now());
          const gloom = () => gloomLevel(liveLeft(), now());
          const broken = () => crack() >= 1;
          const onSlide = () => i() === idx();
          const live = () => onSlide() || leaving().includes(i());
          const [bannerReady, setBannerReady] = createSignal(false);
          let artEl;
          createEffect(() => {
            if (!poster || !broken() || i() !== (idx() + 1) % items.length) return;
            const soon = setTimeout(() => { if (artEl?.clientWidth) bakePieces(r.public_id, poster, artEl.clientWidth, artEl.clientHeight).catch(() => { }); }, 2500);
            onCleanup(() => clearTimeout(soon));
          });
          const [targets, setTargets] = createSignal(null);
          const loadTargets = () => {
            if (targets() !== null || crack() <= 0) return;
            setTargets([]);
            apiGet(`/report/${r.public_id}/strike`).then(d => setTargets(placeTargets(r.public_id, d.targets || []))).catch(() => {});
          };
          return (
            <div class={`kd-slide${onSlide() ? " on" : ""}${live() ? " live" : ""}${banner && !bannerFailed() ? "" : " no-ban"}${crack() > 0 ? " doom" : ""}${broken() ? " dead" : ""}`}
              style={{ "--gloom": gloom().toFixed(3) }}>
              <Show when={poster && !bannerReady()}><TonedImage class="kd-slide-amb" src={poster} gloom={gloom} soft /></Show>
              <Show when={banner}>
                <TonedImage class="kd-slide-ban" src={banner} gloom={gloom} onReady={() => setBannerReady(true)} onFail={() => setBannerFailed(true)} />
              </Show>
              <Show when={poster}>
                <div class={`kd-slide-art${crack() >= 0.5 && crack() < 1 ? " creak" : ""}${crack() > 0 ? " timepiece" : ""}`} style={{ "--creak": `${(7 - crack() * 4.5).toFixed(2)}s` }} ref={el => { artEl = el; }}
                  title="Открыть серию" onMouseEnter={loadTargets}
                  onMouseMove={e => { aimLens(e); e.currentTarget.classList.toggle("aim", !!aimedTarget(e, targets())); }}
                  onClick={e => {
                    const t = crack() > 0 && aimedTarget(e, targets());
                    if (t) strike(e, r.public_id, t, setTargets);
                    else timeJump(e, () => openReportDetail(r.public_id));
                  }}>
                  <Show when={!broken()}>
                    <div class="kd-art-glass">
                      <img src={poster} alt="" />
                      <Crack seed={r.public_id} level={crack} />
                    </div>
                  </Show>
                  <Show when={crack() > 0}><TimeLens src={poster} targets={targets} /></Show>
                  <Shards seed={r.public_id} level={crack} src={poster} active={() => onSlide() && !broken()} />
                </div>
              </Show>
              <div class="kd-slide-fade" />
              <Show when={crack() > 0 && live()}><DoomStage seed={r.public_id} src={poster} level={crack} gloom={gloom} broken={broken} active={onSlide} calm={i() !== 0} /></Show>
              <div class="kd-slide-tx">
                <span class={`kd-kick ${it.tone === "red" || left === 0 ? "hot" : ""}`}><i />{heroKick(it)}</span>
                <h2 class="kd-ttl">{showName(r)}</h2>
                <p class="kd-lead">{heroLead(it)}</p>
                <div class="kd-strip">
                  <div><small>Серия</small><b>{ep != null ? pad2(ep) : r.public_id}</b></div>
                  <div><small>Этап</small><b>{stageOf(r)}</b></div>
                  <div><small>Команда</small><b class="kd-avs">
                    <Show when={(r.assignees || []).length} fallback={<span class="kd-none">не назначено</span>}>
                      <For each={(r.assignees || []).slice(0, 4)}>{a => <span class="avatar sm" data-avatar-for={a.telegram_id || ""}>{initials(a.name || "?")}</span>}</For>
                    </Show>
                  </b></div>
                  <div><small>{left === 0 ? "Осталось" : "Срок"}</small>
                    <b class={left !== null && left <= 1 ? "hot" : ""}>{left === 0 ? (liveLeft() < 0 ? "00:00:00" : countdown(now())) : r.deadline ? ddmm(r.deadline) : "—"}</b></div>
                </div>
                <div class="kd-acts">
                  <button class="btn primary" onClick={() => openReportDetail(r.public_id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none" /></svg>Открыть серию<Show when={broken()}><span class="kd-btn-crack" innerHTML={btnCrackHtml(r.public_id)} /></Show></button>
                  <button class="btn" onClick={() => switchTab("board")}>Открыть доску<Show when={broken()}><span class="kd-btn-crack" innerHTML={btnCrackHtml(`${r.public_id}:board`)} /></Show></button>
                </div>
              </div>
            </div>
          );
        }}
      </For>
      <span class="kd-cb a" /><span class="kd-cb b" /><span class="kd-cb c" /><span class="kd-cb d" />
      <Show when={items.length > 1}>
        <div class="kd-cnt"><b>{pad2(idx() + 1)}</b> / {pad2(items.length)}</div>
        <div class="kd-pager">
          <For each={items}>
            {(it, i) => (
              <button type="button" class={`kd-pg${i() === idx() ? " on" : ""}`} onClick={() => go(i())}>
                <Show when={it.r.poster_url} fallback={<i class="kd-pg-ph" />}><img src={imgProxy(it.r.poster_url)} alt="" /></Show>
                <span><b>{showName(it.r)}</b><span title={it.tag}>{epNum(it.r) != null ? `серия ${epNum(it.r)} · ` : ""}{it.short}</span></span>
                <Show when={i() === idx() && !paused()}><u /></Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}

function Overview(props) {
  const d = props.data;
  if (!d.reports.total) return <EmptyStudio data={d} />;

  const count = st => d.reports.statuses.find(s => s.status === st)?.count || 0;
  const label = st => cleanLabel(d.reports.statuses.find(s => s.status === st)?.label || st);
  const reports = (props.dash?.board?.columns || []).flatMap(c => c.reports || []);
  const activeTotal = d.reports.total - count("completed") - count("cancelled");
  const attention = attentionItems(reports);
  const days = props.trend?.days || [];
  const sum = (key, from = 0) => days.slice(from).reduce((s, x) => s + (x[key] || 0), 0);
  const upcoming = reports
    .filter(r => isOpen(r) && r.deadline && daysLeft(r.deadline) >= 0)
    .sort((a, b) => a.deadline.localeCompare(b.deadline))
    .slice(0, 5);
  const heroItems = attention.length
    ? attention.slice(0, 4)
    : upcoming.slice(0, 3).map(r => { const l = daysLeft(r.deadline); return { r, tone: "", tag: l === 0 ? "сегодня" : l === 1 ? "завтра" : `через ${l} ${plural(l, "день", "дня", "дней")}` }; });
  const openSorted = reports.filter(isOpen).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  const reel = openSorted.slice(0, 24);
  const isMine = r => (r.assignees || []).some(a => String(a.telegram_id) === String(state.telegramId));
  const isHot = r => { const l = daysLeft(r.deadline); return l !== null && l <= 1; };
  const REEL_MODES = [["all", "Все", () => true], ["hot", "Горит", isHot], ["mine", "Мои", isMine]];
  const reelCount = test => openSorted.filter(test).length;
  const [reelMode, setReelMode] = createSignal("all");
  const reelShown = () => openSorted.filter((REEL_MODES.find(m => m[0] === reelMode()) || REEL_MODES[0])[2]).slice(0, 24);
  const [reelEdge, setReelEdge] = createSignal({ start: true, end: false });
  let reelEl;
  const syncReelEdge = () => {
    if (!reelEl) return;
    setReelEdge({ start: reelEl.scrollLeft <= 2, end: reelEl.scrollLeft + reelEl.clientWidth >= reelEl.scrollWidth - 2 });
  };
  const scrollReel = dir => reelEl?.scrollBy({ left: dir * Math.max(240, reelEl.clientWidth * .8), behavior: "smooth" });
  const pickReelMode = mode => { setReelMode(mode); if (reelEl) reelEl.scrollLeft = 0; requestAnimationFrame(syncReelEdge); };
  window.addEventListener("resize", syncReelEdge);
  onCleanup(() => window.removeEventListener("resize", syncReelEdge));
  const openListWithStatus = st => {
    const sel = $("#status-filter");
    if (sel) sel.value = st;
    switchTab("list");
  };
  const maxAssigned = Math.max(1, ...d.performers.map(x => x.assigned));
  const [hoverStatus, setHoverStatus] = createSignal("");
  const summary = [
    `${activeTotal} ${plural(activeTotal, "серия", "серии", "серий")} в работе`,
    (n => (n ? `${n} ${plural(n, "требует", "требуют", "требуют")} внимания` : "срочного нет"))(attention.filter(a => a.tone !== "blue").length),
  ].join(" · ");
  const flowTotal = Math.max(1, FLOW.reduce((s, st) => s + count(st), 0));
  if (!heroItems.length && reel[0]) setBackdrop(titleArt(reel[0].title_id, "banner", 1440), imgProxy(reel[0].poster_url));

  return (
    <div class="kd-ov">
      <div class="kd-hello">
        <h1>{greeting()}{state.name ? `, ${state.name}` : ""}</h1>
        <span>{todayLabel()} · {summary}</span>
        <div class="kd-hello-acts">
          <button class="btn primary" onClick={() => switchTab("titles")}>Взять тайтл</button>
        </div>
      </div>

      <Show when={heroItems.length} fallback={<div class="kd-gl kd-calm">Всё идёт по плану — просроченного и застрявшего нет, сроков впереди тоже нет.</div>}>
        <Hero items={heroItems} />
      </Show>

      <div class="kd-gl kd-pipe">
        <div class="kd-pipe-lbl"><b>Конвейер</b><span>{activeTotal} в работе · {count("completed")} готово</span></div>
        <div class={`kd-pipe-bar${hoverStatus() ? " pick" : ""}`} onPointerLeave={() => setHoverStatus("")}>
          <div class="kd-pipe-tk">
            <For each={FLOW}>{st => <Show when={count(st)}><i class={hoverStatus() === st ? "on" : ""} title={`${label(st)}: ${count(st)}`} style={{ background: statusColor(st), flex: count(st) / flowTotal }} onPointerEnter={() => setHoverStatus(st)} /></Show>}</For>
          </div>
          <div class="kd-pipe-lg">
            <For each={FLOW}>{st => <button type="button" class={`${hoverStatus() === st ? "on" : ""}${count(st) ? "" : " nil"}`} title={`Открыть список: ${label(st)}`} onPointerEnter={() => setHoverStatus(st)} onClick={() => openListWithStatus(st)}><i class="kd-dot" style={{ background: statusColor(st) }} />{label(st)} <b>{count(st)}</b></button>}</For>
          </div>
        </div>
        <button class="btn" onClick={() => switchTab("board")}>Открыть доску</button>
      </div>

      <Show when={reel.length}>
        <div class="kd-sh"><h2>На плёнке</h2><span class="kd-label">{activeTotal} в работе</span>
          <div class="kd-reel-modes" role="group" aria-label="Что показать на плёнке">
            <For each={REEL_MODES}>{([key, name, test]) => <button type="button" class={reelMode() === key ? "on" : ""} aria-pressed={reelMode() === key} onClick={() => pickReelMode(key)}>{name}<b>{reelCount(test)}</b></button>}</For>
          </div>
          <span class="kd-orn" />
          <div class="kd-reel-nav">
            <button type="button" aria-label="Прокрутить назад" disabled={reelEdge().start} onClick={() => scrollReel(-1)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg></button>
            <button type="button" aria-label="Прокрутить вперёд" disabled={reelEdge().end} onClick={() => scrollReel(1)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg></button>
          </div>
          <button type="button" class="kd-link" onClick={() => switchTab("board")}>Вся доска</button></div>
        <Show when={reelShown().length} fallback={<div class="kd-quiet kd-reel-empty">{reelMode() === "mine" ? "На вас сейчас ничего не назначено." : "Горящих сроков нет."}</div>}>
        <div class={`kd-reel${reelShown().length < 3 ? " kd-reel-few" : ""}`} ref={el => { reelEl = el; requestAnimationFrame(syncReelEdge); }} onScroll={syncReelEdge}>
          <For each={reelShown()}>
            {(r, i) => {
              const left = daysLeft(r.deadline);
              const ep = epNum(r);
              const roles = r.pipeline_roles || [];
              return (
                <button type="button" class="kd-fr" onClick={() => openReportDetail(r.public_id)} title={r.title}>
                  <span class="kd-fr-pc">
                    <Show when={r.poster_url} fallback={<span class="kd-fr-ph">{initials(showName(r))}</span>}><img src={imgProxy(r.poster_url)} alt="" loading={i() < 10 ? "eager" : "lazy"} /></Show>
                    <span class="kd-fr-ep">{ep != null ? `${ep} серия` : r.public_id}</span>
                    <Show when={roles.length} fallback={<span class="kd-track"><i style={{ width: `${progressOf(r)}%`, background: statusColor(r.status) }} /></span>}>
                      <span class="kd-seg-tk"><For each={roles}>{(_, n) => <i class={n() < (r.pipeline_done || 0) ? "on" : ""} />}</For></span>
                    </Show>
                  </span>
                  <b>{showName(r)}</b>
                  <span class="kd-fr-sub"><span class="kd-fr-st">{waitText(r)}</span><Show when={lateText(left)}><em class={left < 0 ? "late" : "now"}>{lateText(left)}</em></Show></span>
                </button>
              );
            }}
          </For>
        </div>
        </Show>
      </Show>

      <div class="kd-three">
        <section class="kd-gl">
          <div class="kd-ch"><h3>Ближайшие сроки</h3><button type="button" class="kd-link" onClick={() => switchTab("calendar")}>Календарь</button></div>
          <Show when={upcoming.length} fallback={<div class="kd-quiet">Сроков впереди нет.</div>}>
            <For each={upcoming}>
              {r => {
                const left = daysLeft(r.deadline);
                const dt = new Date(r.deadline.slice(0, 10) + "T00:00:00");
                return (
                  <button type="button" class={`kd-dl${left === 0 ? " today" : ""}`} onClick={() => openReportDetail(r.public_id)}>
                    <span class="kd-dl-d"><b>{pad2(dt.getDate())}</b><small>{WEEKDAYS_SHORT[dt.getDay()]}</small></span>
                    <span class="kd-dl-t"><b>{showName(r)}{epNum(r) != null ? ` · ${epNum(r)}` : ""}</b><span>{stageOf(r)} · {left === 0 ? "сегодня" : left === 1 ? "завтра" : `через ${left} ${plural(left, "день", "дня", "дней")}`}</span></span>
                  </button>
                );
              }}
            </For>
          </Show>
        </section>

        <section class="kd-gl">
          <div class="kd-ch"><h3>Команда</h3><span class="kd-label">серий за всё время</span><button type="button" class="kd-link" onClick={openMonthlyTopSheet}>Рейтинг месяца</button></div>
          <Show when={d.performers.length} fallback={<div class="kd-quiet">Пока никому ничего не назначено.</div>}>
            <For each={d.performers.slice(0, 5)}>
              {p => (
                <div class="kd-mb">
                  <span class="avatar sm" data-avatar-for={p.telegram_id || ""}>{initials(p.name || "?")}</span>
                  <span class="kd-mb-n"><b>{p.name}</b><span class={p.overdue ? "bad" : ""}>{p.overdue ? `${p.overdue} просрочено` : "без просрочек"}</span></span>
                  <span class="kd-mb-ld"><span class="kd-track"><i style={{ width: `${Math.round((p.assigned / maxAssigned) * 100)}%` }} /></span><b>{p.assigned}</b></span>
                </div>
              )}
            </For>
          </Show>
        </section>

        <section class="kd-gl">
          <div class="kd-ch"><h3>Сводка</h3><span class="kd-label">за 14 дней</span><button type="button" class="kd-link" onClick={() => switchTab("analytics")}>Аналитика</button></div>
          <div class="kd-st4">
            <div class="kd-sb"><small>Завершено</small><b>{sum("completed")}<em>{sum("completed", 7)} за неделю</em></b><Sparkline values={days.map(x => x.completed)} /></div>
            <div class="kd-sb"><small>Создано</small><b>{sum("created")}<em>{sum("created", 7)} за неделю</em></b><Sparkline values={days.map(x => x.created)} /></div>
            <div class="kd-sb"><small>Просрочено</small><b class={d.reports.overdue ? "hot" : ""}>{d.reports.overdue}<em class="w">{d.reports.important} {plural(d.reports.important, "важная", "важные", "важных")}</em></b></div>
            <div class="kd-sb"><small>Всего серий</small><b>{d.reports.total}<em>{count("completed")} готово</em></b></div>
            <div class="kd-sb kd-sb-sm">
              <small>Доступ</small><b>{d.access.allowed}</b>
              <span>{plural(d.access.allowed, "участник", "участника", "участников")} · {d.access.pending_requests ? `${d.access.pending_requests} ${plural(d.access.pending_requests, "заявка ждёт", "заявки ждут", "заявок ждут")}` : "заявок нет"}</span>
            </div>
            <button type="button" class="kd-sb kd-sb-sm" title="Открыть тикеты" onClick={() => openTicketsSheet()}>
              <small>Тикеты</small><b class={d.open_tickets ? "warn" : ""}>{d.open_tickets}</b><span>открыто сейчас</span>
            </button>
            <Show when={d.birthdays.length}>
              <button type="button" class="kd-sb kd-sb-sm kd-sb-wide" title="Все дни рождения" onClick={() => openBirthdaysSheet(loadOverview)}>
                <small>День рождения</small><b class="kd-bday">{d.birthdays[0]?.name}</b><span>{d.birthdays[0]?.day}.{String(d.birthdays[0]?.month).padStart(2, "0")}</span>
              </button>
            </Show>
          </div>
        </section>
      </div>

    </div>
  );
}

async function openMonthlyTopSheet() {
  const overlay = openSheet(`<h2>Рейтинг месяца</h2>${dialogSkeletonHtml(5)}`);
  const sheet = overlay.querySelector(".sheet");
  let d;
  try {
    d = await apiGet("/overview/monthly-top");
  } catch (e) {
    sheet.innerHTML = `<h2>Рейтинг месяца</h2><div class="bento-empty">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  const rank = i => `<span class="rank-dot${i < 3 ? ` r${i + 1}` : ""}">${i + 1}</span>`;
  const rows = (d.top || []).map((p, i) => `
    <div class="mini-row">
      <span class="rank">${rank(i)}</span>
      ${avatarHtml(p.telegram_id, p.name, "sm")}
      <span class="name">${esc(p.name)}</span>
      <span class="val ok">${p.completed}${iconHtml("checkcircle")}</span>
    </div>
  `).join("");
  const prepRows = (d.prep_top || []).map((p, i) => `
    <div class="mini-row">
      <span class="rank">${rank(i)}</span>
      ${avatarHtml(p.telegram_id, p.name, "sm")}
      <span class="name">${esc(p.name)}</span>
      <span class="val pen" title="${p.subs} субтитров">${p.series}${iconHtml("edit")}</span>
    </div>
  `).join("");
  sheet.innerHTML = `
    <h2>Рейтинг месяца</h2>
    <div style="color:var(--ink-dim); font-size:12px; margin:-8px 0 12px;">по закрытым отчётам за последние 30 дней</div>
    <div class="mini-list">${rows || `<div class="no-assignee">Пока никто не закрыл ни одной серии за последние 30 дней</div>`}</div>
    ${d.prep_top ? `
    <h3 class="mini-h3">${iconHtml("edit")}Роспись</h3>
    <div style="color:var(--ink-dim); font-size:12px; margin:0 0 12px;">подготовленные серии за 30 дней: субтитры, равки, пайплайн</div>
    <div class="mini-list">${prepRows || `<div class="no-assignee">За 30 дней роспись ещё ничего не выкладывала</div>`}</div>` : ""}
    <div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>
  `;
  loadAvatars(sheet);
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
}

let disposePrev = null;

export async function loadOverview() {
  const root = $("#overview-body");
  if (!keepOnReload(root)) {
    if (disposePrev) { disposePrev(); disposePrev = null; }
    root.innerHTML = `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`;
  }
  let d, trend, dash;
  try {
    [d, trend, dash] = await Promise.all([
      apiGet("/overview"),
      apiGet("/trend").catch(() => null),
      apiGet("/dashboard/project").catch(() => null),
      loadPeopleNames(),
    ]);
    for (const p of d.performers || []) p.name = personName(p.telegram_id, p.name);
  } catch (e) {
    if (disposePrev) { disposePrev(); disposePrev = null; }
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить обзор: ${esc(e.message)}</div>`;
    return false;
  }
  if (disposePrev) { disposePrev(); disposePrev = null; }
  root.innerHTML = "";
  disposePrev = render(() => <Overview data={d} trend={trend} dash={dash} />, root);
  loadAvatars(root);
}
