import { invoke, listen, revealInFolder } from "./tauri.js";
import { toast } from "./api.js";
import { errMsg, esc, withBusy, UI_ICONS, HOME_ICONS } from "./luatools-ui.js";

const stateByApp = new Map();
let pollTimer = null;
let hotkeyUnlisten = null;
let renderSeq = 0;

function getState(appId) {
  if (!stateByApp.has(appId)) {
    stateByApp.set(appId, {
      pid: 0,
      valType: "i32",
      smartType: "auto",
      smartLabel: "",
      smartMode: "no_decrease",
      smartVal: "",
      smartRefineVal: "",
      smartTracking: false,
      smartPhase: "idle",
      smartWarmup: 0,
      smartTotal: 0,
      smartPruned: 0,
      smartTruncated: false,
      smartInit: "",
      smartHits: [],
      query: "",
      hasScan: false,
      total: 0,
      hits: [],
      watched: [],
      watchSnap: null,
      obsOpen: false,
      manualOpen: false,
    });
  }
  return stateByApp.get(appId);
}

function stopPoll() {
  renderSeq += 1;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (hotkeyUnlisten) { try { hotkeyUnlisten(); } catch { } hotkeyUnlisten = null; }
}

function nextHotkeySlot(watched) {
  const used = new Set(watched.map(w => w.slot).filter(Boolean));
  for (let i = 1; i <= 9; i++) {
    if (!used.has(i)) return i;
  }
  return 0;
}

const MODES = [
  ["no_decrease", "Не тратится (не падает)"],
  ["no_increase", "Не растёт (не прибавляется)"],
  ["freeze", "Заморозить (держит число)"],
  ["x2", "Множитель ×2 (к приросту)"],
  ["x5", "Множитель ×5 (к приросту)"],
  ["x10", "Множитель ×10 (к приросту)"],
];

export async function renderTrainerTab(body, appId) {
  stopPoll();
  const mySeq = renderSeq;
  body.innerHTML = '<div class="lt-loading">Анализирую игру и процессы…</div>';
  let info;
  try {
    info = await invoke("lt_trainer_analyze", { appId });
  } catch (e) {
    body.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`;
    return;
  }
  if (!body.isConnected || mySeq !== renderSeq) return;

  const st = getState(appId);
  if (info.recommended_types?.length && !st.hasScan && !st.smartTracking) {
    st.valType = info.recommended_types[0];
  }
  const prevPid = st.pid;
  if (info.game_process && (!st.pid || !info.processes.some(p => p.pid === st.pid))) {
    st.pid = info.game_process.pid;
    st.hasScan = false;
    st.hits = [];
    st.total = 0;
    st.smartTracking = false;
    st.smartHits = [];
    st.smartTruncated = false;
    if (prevPid && prevPid !== st.pid) {
      await invoke("lt_trainer_freeze_clear", { pid: prevPid }).catch(() => {});
      st.watched = [];
    }
  } else if (st.pid && !info.processes.some(p => p.pid === st.pid)) {
    await invoke("lt_trainer_freeze_clear", { pid: st.pid }).catch(() => {});
    st.pid = 0;
    st.hasScan = false;
    st.hits = [];
    st.total = 0;
    st.smartTracking = false;
    st.smartHits = [];
    st.smartTruncated = false;
    st.watched = [];
  }

  if (st.pid && st.watched.length) {
    try {
      const fz = await invoke("lt_trainer_freeze_list", { pid: st.pid });
      const byAddr = new Map((fz || []).map(x => [x.addr, x]));
      for (const w of st.watched) {
        const addrs = w.mirrors?.length ? w.mirrors : [w.addr];
        const hit = addrs.map(a => byAddr.get(a)).find(Boolean);
        if (hit) w.frozen = !!hit.active;
      }
    } catch { }
  }

  try {
    st.watchSnap = await invoke("lt_trainer_watch_status");
  } catch { }

  const syncSlot = async w => {
    if (!st.pid) return;
    const addrs = w.mirrors?.length ? w.mirrors : [w.addr];
    for (const a of addrs) {
      await invoke("lt_trainer_freeze_set", {
        pid: st.pid,
        addr: a,
        valType: w.valType || "i32",
        value: String(w.value ?? "0"),
        enabled: !!w.frozen,
        mode: w.mode || "no_decrease",
        hotkeySlot: w.slot || 0,
      }).catch(() => {});
    }
  };

  const addWatched = item => {
    const mirrors = Array.isArray(item.mirrors) && item.mirrors.length
      ? item.mirrors.slice(0, 4)
      : [item.addr];
    const hasDup = st.watched.some(w => {
      const wm = w.mirrors?.length ? w.mirrors : [w.addr];
      return mirrors.some(a => wm.includes(a));
    });
    if (hasDup) return false;
    const slot = nextHotkeySlot(st.watched);
    const entry = {
      addr: item.addr,
      mirrors,
      hex: item.hex,
      valType: item.valType || "i32",
      value: item.value,
      label: item.label,
      desc: item.desc || "",
      mode: item.mode || "no_decrease",
      slot,
      frozen: false,
    };
    st.watched.push(entry);
    if (slot) syncSlot(entry);
    return true;
  };

  const drawSmartBody = (force = false) => {
    const box = body.querySelector("#lt-tr-smart-body");
    if (!box) return;
    const sig = st.smartTracking
      ? `${st.smartPhase}|${st.smartWarmup}|${st.smartTotal}|${st.smartPruned}|${st.smartTruncated}|${st.smartInit}|${st.smartLabel}|${st.watched.length}|${st.smartHits.map(h => `${h.addr}:${h.prev_value}:${h.value}:${h.mirrors}:${h.confidence}:${h.changes}`).join(",")}`
      : "idle";
    if (!force && box.dataset.sig === sig) return;
    const prevScroll = box.querySelector(".lt-tr-hits")?.scrollTop || 0;
    box.dataset.sig = sig;
    if (!st.smartTracking) {
      box.innerHTML = `<div class="lt-tr-steps">
        <span class="lt-tr-step"><span class="lt-tr-step-n">1</span>Выберите параметр и введите число с экрана</span>
        <span class="lt-tr-step-arr">→</span>
        <span class="lt-tr-step"><span class="lt-tr-step-n">2</span>Измените его в игре</span>
        <span class="lt-tr-step-arr">→</span>
        <span class="lt-tr-step"><span class="lt-tr-step-n">3</span>Уточните новое число или получите адрес сразу</span>
      </div>`;
      return;
    }
    const refineBar = `<div class="lt-tr-refine-bar">
      <input type="text" class="lt-input lt-grow lt-tr-s-val" id="lt-smart-refine-val" placeholder="Новое число после изменения в игре…" value="${esc(st.smartRefineVal)}">
      <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-smart-refine-go">Уточнить (=)</button>
      <button class="lt-btn lt-btn-sm lt-btn-ghost" data-smart-rmode="increased" title="Отсеять только выросшие">↑ Выросло</button>
      <button class="lt-btn lt-btn-sm lt-btn-ghost" data-smart-rmode="decreased" title="Отсеять только упавшие">↓ Упало</button>
    </div>`;
    let content = "";
    if (st.smartPhase === "refine_needed") {
      content = `<div class="lt-empty lt-empty-sm"><span class="lt-ok">● Найдено ${st.smartTotal.toLocaleString()} адресов</span> со значением <strong>${esc(st.smartInit)}</strong> (маленькое число). Измените ${st.smartLabel ? `«${esc(st.smartLabel)}»` : "число"} в игре, введите новое число ниже и нажмите <strong>«Уточнить (=)»</strong>.</div>`;
    } else if (!st.smartHits.length) {
      content = `<div class="lt-empty lt-empty-sm"><span class="lt-ok">● Готов: отслеживаю ${st.smartTotal.toLocaleString()} чистых адресов</span>${st.smartPruned ? ` (отсеяно шума: ${st.smartPruned.toLocaleString()})` : ""} со значением <strong>${esc(st.smartInit)}</strong>. Измените ${st.smartLabel ? `«${esc(st.smartLabel)}»` : "число"} в игре или введите новое число ниже.</div>`;
    } else {
      const needMore = st.smartHits.length === 1 && (st.smartHits[0].mirrors || 1) > 4;
      content = `${needMore ? `<div class="lt-empty lt-empty-sm u-mt8"><span class="lt-warn">● Осталось ${st.smartTotal.toLocaleString()} адресов</span>, это ещё слишком много для точного попадания. Измените ${st.smartLabel ? `«${esc(st.smartLabel)}»` : "число"} в игре ещё раз и нажмите <strong>«Уточнить (=)»</strong>.</div>` : ""}<div class="lt-tr-hits u-mt8"><table class="lt-table"><thead><tr><th>Было → Стало</th><th>Точность</th><th>Тип</th><th>Адрес</th><th></th></tr></thead><tbody>
        ${st.smartHits.map((h, idx) => {
          const added = st.watched.some(w => w.addr === h.addr);
          const conf = h.confidence ?? 65;
          return `<tr>
            <td><span class="lt-muted">${esc(h.prev_value)}</span> → <strong>${esc(h.value)}</strong> <span class="${String(h.delta).startsWith("-") ? "lt-warn" : "lt-ok"}">(${esc(h.delta)})</span></td>
            <td><strong class="${conf >= 95 ? "lt-ok" : "lt-muted"}">${conf}%</strong>${h.changes >= 2 ? ' <span class="lt-ok" style="font-size:.7rem">×' + h.changes + '</span>' : ""}</td>
            <td><span class="lt-chip lt-chip-depot">${esc((h.val_type || "i32").toUpperCase())}</span>${h.mirrors > 1 ? ` <span class="lt-muted" style="font-size:.7rem">×${h.mirrors}</span>` : ""}</td>
            <td><code>${esc(h.hex)}</code></td>
            <td class="lt-td-actions">
              ${added ? '<span class="lt-ok" style="font-size:.75rem">В трейнере</span>' : `<button class="lt-btn lt-btn-sm lt-btn-primary" data-smart-add-idx="${idx}">+ Добавить${st.smartLabel ? ` «${esc(st.smartLabel)}»` : ""}</button>`}
            </td>
          </tr>`;
        }).join("")}
      </tbody></table></div>`;
    }
    const truncWarn = st.smartTruncated
      ? '<div class="lt-empty lt-empty-sm u-mt8"><span class="lt-warn">⚠ Достигнут лимит 1.2M адресов (слишком частая цифра)</span>, просканирована не вся память. Если адрес не найдётся, начните с ненулевого числа.</div>'
      : "";
    box.innerHTML = truncWarn + content + refineBar;
    const hitsEl = box.querySelector(".lt-tr-hits");
    if (hitsEl && prevScroll) hitsEl.scrollTop = prevScroll;

    const refInp = box.querySelector("#lt-smart-refine-val");
    refInp?.addEventListener("input", e => { st.smartRefineVal = e.target.value; });
    refInp?.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); box.querySelector("#lt-smart-refine-go")?.click(); }
    });
    const runRefine = async (btn, mode) => withBusy(btn, async () => {
      const rv = (refInp?.value || "").trim();
      if (mode === "exact" && !rv) { toast("Введите новое число из игры", "warn"); return; }
      if (mode === "exact") st.smartRefineVal = rv;
      refineInFlight = true;
      try {
        const res = await invoke("lt_trainer_smart_track_refine", {
          pid: st.pid,
          value: mode === "exact" ? rv : null,
          mode,
        });
        st.smartTotal = res.total_candidates ?? st.smartTotal;
        st.smartPruned = res.pruned_noise ?? st.smartPruned;
        st.smartTruncated = !!res.truncated;
        st.smartPhase = res.phase || st.smartPhase;
        st.smartHits = res.changed || [];
        if (!st.smartHits.length) {
          toast(mode === "exact" ? `Среди отслеживаемых адресов нет значения ${rv}` : "Подходящих изменений не найдено", "warn");
          drawSmartBody();
          return;
        }
        const h = st.smartHits[0];
        if (st.smartHits.length === 1 && h && (h.mirrors || 1) <= 4 && st.smartTotal <= 4) {
          addWatched({
            addr: h.addr,
            mirrors: h.mirror_addrs,
            hex: h.hex,
            valType: h.val_type || "i32",
            value: h.value,
            label: st.smartLabel || `Значение ${st.watched.length + 1}`,
            mode: st.smartMode || "no_decrease",
          });
          st.smartTracking = false;
          st.smartHits = [];
          st.smartRefineVal = "";
          st.smartTruncated = false;
          await invoke("lt_trainer_smart_track_stop").catch(() => {});
          toast(`Найдено 100%: ${st.smartLabel || "Значение"} (${h.prev_value} → ${h.value})`, "ok");
          draw();
          return;
        }
        st.smartRefineVal = "";
        st.smartPhase = "ready";
        toast(`Осталось адресов: ${st.smartTotal.toLocaleString()}. Измените число ещё раз и уточните`, "info");
        drawSmartBody();
      } catch (err) { toast(errMsg(err), "error"); }
      finally { refineInFlight = false; }
    });
    box.querySelector("#lt-smart-refine-go")?.addEventListener("click", e => runRefine(e.currentTarget, "exact"));
    box.querySelectorAll("[data-smart-rmode]").forEach(b => b.addEventListener("click", e => runRefine(e.currentTarget, b.dataset.smartRmode)));
    box.querySelectorAll("[data-smart-add-idx]").forEach(b => b.addEventListener("click", async () => {
      const h = st.smartHits[Number(b.dataset.smartAddIdx)];
      if (!h) return;
      const label = st.smartLabel || `Значение ${st.watched.length + 1}`;
      const added = addWatched({
        addr: h.addr,
        mirrors: h.mirror_addrs,
        hex: h.hex,
        valType: h.val_type || "i32",
        value: h.value,
        label,
        mode: st.smartMode || "no_decrease",
      });
      if (added) {
        st.smartTracking = false;
        st.smartHits = [];
        st.smartRefineVal = "";
        await invoke("lt_trainer_smart_track_stop").catch(() => {});
        toast(`Добавлено: ${label}`, "ok");
        draw();
      }
    }));
  };

  const drawObserverBody = (force = false) => {
    const box = body.querySelector("#lt-tr-obs-body");
    if (!box) return;
    const snap = st.watchSnap;
    const isRunning = !!snap?.running && snap.pid === st.pid;
    const statusEl = body.querySelector("#lt-tr-obs-stat");
    if (statusEl) {
      statusEl.innerHTML = isRunning
        ? `<span class="lt-ok">● Наблюдаю</span> · тик ${snap.ticks || 0}`
        : '<span class="lt-muted">Выключен</span>';
    }
    const toggleBtn = body.querySelector("#lt-tr-obs-toggle");
    if (toggleBtn) {
      toggleBtn.textContent = isRunning ? "Остановить" : "Наблюдать";
      toggleBtn.classList.toggle("lt-btn-ghost", isRunning);
      toggleBtn.classList.toggle("lt-btn-primary", !isRunning);
      toggleBtn.disabled = !st.pid || !!info.anticheat;
    }
    const list = snap?.candidates || [];
    const sig = `${isRunning}|${st.watched.length}|${list.map(c => `${c.addr}:${c.prev_value}:${c.value}:${c.score}:${c.mirrors}`).join(",")}`;
    if (!force && box.dataset.sig === sig) return;
    const prevScroll = box.querySelector(".lt-tr-hits")?.scrollTop || 0;
    box.dataset.sig = sig;
    if (!list.length) {
      box.innerHTML = `<div class="lt-empty lt-empty-sm">${isRunning ? "Жду дискретных изменений в памяти (нули, битовые маски и UI-анимации отсеиваются)…" : "Нажмите «Наблюдать», если нужно искать неизвестные значения без ввода числа. Поиск вслепую может находить служебные поля движка, поэтому для точности используйте «Умный поиск» выше."}</div>`;
      return;
    }
    box.innerHTML = `<div class="lt-tr-hits"><table class="lt-table"><thead><tr><th>Тип</th><th>Оценка</th><th>Изменение</th><th>Адрес</th><th></th></tr></thead><tbody>
      ${list.map(c => {
        const added = st.watched.some(w => w.addr === c.addr);
        const score = c.score ?? 50;
        return `<tr>
          <td><span class="lt-chip lt-chip-depot">${esc(c.category)}</span>${c.mirrors > 1 ? ` <span class="lt-muted" style="font-size:.7rem">×${c.mirrors}</span>` : ""}</td>
          <td><strong class="${score >= 80 ? "lt-ok" : "lt-muted"}">${score}%</strong></td>
          <td><span class="lt-muted">${esc(c.prev_value)}</span> → <strong>${esc(c.value)}</strong> <span class="${String(c.delta).startsWith("-") ? "lt-warn" : "lt-ok"}">(${esc(c.delta)})</span></td>
          <td><code>${esc(c.hex)}</code></td>
          <td class="lt-td-actions">
            ${added ? '<span class="lt-ok" style="font-size:.75rem">В трейнере</span>' : `<button class="lt-btn lt-btn-sm" data-obs-add="${c.addr}" data-obs-hex="${esc(c.hex)}" data-obs-type="${esc(c.val_type)}" data-obs-val="${esc(c.value)}">+ В трейнер</button>`}
          </td>
        </tr>`;
      }).join("")}
    </tbody></table></div>`;
    const hitsEl = box.querySelector(".lt-tr-hits");
    if (hitsEl && prevScroll) hitsEl.scrollTop = prevScroll;
    box.querySelectorAll("[data-obs-add]").forEach(b => b.addEventListener("click", async () => {
      const addr = Number(b.dataset.obsAdd);
      const valType = b.dataset.obsType || "i32";
      const mirrors = st.pid ? await invoke("lt_trainer_detect_mirrors", { pid: st.pid, addr, valType }).catch(() => [addr]) : [addr];
      const added = addWatched({
        addr,
        mirrors,
        hex: b.dataset.obsHex,
        valType,
        value: b.dataset.obsVal,
        label: `Значение ${st.watched.length + 1}`,
        mode: "no_decrease",
      });
      if (added) draw();
    }));
  };

  const draw = () => {
    const scroller = body.closest(".lt-detail-body, .lt-main, main") || body.parentElement;
    const savedPageScroll = scroller ? scroller.scrollTop : 0;
    const activeProc = info.processes.find(p => p.pid === st.pid) || null;
    const ready = !!activeProc && !info.anticheat;
    const watching = !!st.watchSnap?.running && st.watchSnap.pid === st.pid;
    body.innerHTML = `
      <div class="lt-panel lt-tr-hero">
        <div class="lt-tr-head">
          <div class="lt-tr-title-wrap">
            <span class="lt-tr-dot ${info.anticheat ? "is-warn" : (activeProc ? "is-live" : "")}"></span>
            <span class="lt-tr-hero-title">${activeProc ? (info.anticheat ? "Обнаружен античит" : "Трейнер подключён") : "Ожидание процесса игры"}</span>
          </div>
          ${info.save_dirs?.length ? info.save_dirs.slice(0, 2).map((d, idx) => `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-tr-savedir="${idx}" title="${esc(d)}">${HOME_ICONS.folder} Сохранения</button>`).join("") : ""}
          <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tr-reanalyze">${UI_ICONS.refresh} Обновить</button>
          ${info.installed && !info.game_process ? '<button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-tr-launch">▶ Запустить игру</button>' : ""}
        </div>
        <div class="lt-tr-stats">
          <div class="lt-tr-stat">
            <span class="lt-tr-stat-k">Движок</span>
            <span class="lt-tr-stat-v">${esc(info.engine)}</span>
            ${info.engine_detail ? `<span class="lt-tr-stat-sub" title="${esc(info.engine_detail)}">${esc(info.engine_detail)}</span>` : ""}
          </div>
          <div class="lt-tr-stat">
            <span class="lt-tr-stat-k">Защита памяти</span>
            ${info.anticheat
              ? `<span class="lt-tr-stat-v is-warn">⚠ ${esc(info.anticheat)}</span><span class="lt-tr-stat-sub">Доступ ограничен</span>`
              : activeProc
                ? '<span class="lt-tr-stat-v is-ok">✓ Античита нет</span><span class="lt-tr-stat-sub">Память открыта для чтения и записи</span>'
                : '<span class="lt-tr-stat-v">Ожидание</span><span class="lt-tr-stat-sub">Запустите игру или выберите процесс</span>'}
          </div>
          <div class="lt-tr-stat">
            <span class="lt-tr-stat-k">Целевой процесс</span>
            <select class="lt-select lt-tr-stat-sel" id="lt-tr-proc">
              <option value="0">— Выберите процесс —</option>
              ${info.processes.map(p => `<option value="${p.pid}" ${p.pid === st.pid ? "selected" : ""}>${p.matched_game ? "★ " : ""}${esc(p.name)} (PID ${p.pid})</option>`).join("")}
            </select>
          </div>
        </div>
      </div>

      <div class="lt-panel lt-tr-finder u-mt12">
        <div class="lt-tr-head">
          <div class="lt-panel-title lt-grow" style="margin-bottom:0">Умный поиск</div>
        </div>
        <div class="lt-tr-searchbar">
          <input type="text" class="lt-input lt-tr-s-name" id="lt-smart-label" placeholder="Название (например: Монеты)" value="${esc(st.smartLabel)}" ${ready ? "" : "disabled"}>
          <select class="lt-select lt-tr-s-type" id="lt-smart-type" ${ready ? "" : "disabled"}>
            ${[["auto", "Авто (все)"], ["i32", "i32"], ["f32", "f32"], ["f64", "f64"], ["i64", "i64"]].map(([t, lbl]) => `<option value="${t}" ${st.smartType === t ? "selected" : ""}>${lbl}</option>`).join("")}
          </select>
          <input type="text" class="lt-input lt-tr-s-val" id="lt-smart-val" placeholder="Текущее число в игре (например: 802)" value="${esc(st.smartVal)}" ${ready ? "" : "disabled"}>
          ${st.smartTracking
            ? '<button class="lt-btn lt-btn-ghost" id="lt-smart-stop">Отмена</button>'
            : `<button class="lt-btn lt-btn-primary" id="lt-smart-go" ${ready ? "" : "disabled"}>Найти и отследить</button>`}
        </div>
        <div id="lt-tr-smart-body"></div>
      </div>

      <div class="lt-panel u-mt12">
        <div class="lt-tr-head">
          <div class="lt-tr-title-wrap">
            <span class="lt-panel-title" style="margin-bottom:0">Активный трейнер</span>
            <span class="lt-tr-count">${st.watched.length}</span>
            <span class="lt-tr-hk-hint"><kbd>Num 1</kbd>–<kbd>Num 9</kbd> в игре</span>
          </div>
          ${st.watched.some(w => !w.frozen) ? '<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tr-freeze-all">Включить все</button>' : ""}
          ${st.watched.some(w => w.frozen) ? '<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tr-unfreeze">Выключить все</button>' : ""}
          ${st.watched.length ? '<button class="lt-btn lt-btn-sm lt-btn-ghost lt-btn-dangertext" id="lt-tr-clear">Очистить всё</button>' : ""}
        </div>
        ${st.watched.length ? `<div class="lt-tr-watch u-mt10">${st.watched.map((w, idx) => `
          <div class="lt-tr-wrow ${w.frozen ? "is-active" : ""}" data-w-idx="${idx}">
            ${w.slot ? `<span class="lt-tr-hk" title="Вкл/выкл прямо в игре">Num ${w.slot}</span>` : '<span class="lt-tr-hk is-none">—</span>'}
            <button class="lt-switch ${w.frozen ? "is-on" : ""}" data-w-freeze="${idx}" aria-label="Вкл/выкл"></button>
            <span class="lt-tr-wstate ${w.frozen ? "is-on" : ""}">${w.frozen ? "ВКЛ" : "ВЫКЛ"}</span>
            <input type="text" class="lt-input lt-tr-wname" value="${esc(w.label)}" placeholder="Название" title="${esc(w.hex)}${w.mirrors?.length > 1 ? ` (зеркал: ${w.mirrors.length})` : ""}" data-w-name="${idx}">
            ${w.mirrors?.length > 1 ? `<span class="lt-muted" style="font-size:.7rem" title="Синхронные копии в памяти">×${w.mirrors.length}</span>` : ""}
            <select class="lt-select lt-tr-wmode" data-w-mode="${idx}">
              ${MODES.map(([id, lbl]) => `<option value="${id}" ${(w.mode || "no_decrease") === id ? "selected" : ""}>${lbl}</option>`).join("")}
            </select>
            <input type="text" class="lt-input lt-tr-wval" value="${esc(w.dirty ? w.draft : w.value)}" data-w-val="${idx}">
            <button class="lt-btn lt-btn-sm lt-btn-primary" data-w-apply="${idx}">Записать</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-set="${idx}:0" title="Сбросить в 0">0</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-add="${idx}:-10" title="Отнять 10">-10</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-add="${idx}:100" title="Прибавить 100">+100</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-add="${idx}:1000" title="Прибавить 1000">+1k</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-set="${idx}:99999" title="Поставить 99999">99k</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-del="${idx}" title="Убрать">✕</button>
          </div>`).join("")}</div>` : `<div class="lt-tr-empty">
            <div class="lt-tr-empty-t">Список активных опций пока пуст</div>
            <div class="lt-tr-empty-s">Найдите монеты, очки или шкалу через «Умный поиск» выше. Адрес добавится сюда и получит хоткей Num 1–9.</div>
          </div>`}
      </div>

      <details class="lt-panel lt-tr-details u-mt12" id="lt-tr-obs-details" ${(watching || st.obsOpen) ? "open" : ""}>
        <summary>Фоновый наблюдатель (поиск без ввода числа)</summary>
        <div class="lt-tr-details-body">
          <div class="lt-tr-obs-bar">
            <span id="lt-tr-obs-stat" class="lt-muted lt-grow" style="font-size:.78rem"></span>
            <button class="lt-btn lt-btn-sm ${watching ? "lt-btn-ghost" : "lt-btn-primary"}" id="lt-tr-obs-toggle" ${ready ? "" : "disabled"}>${watching ? "Остановить" : "Наблюдать"}</button>
          </div>
          <div id="lt-tr-obs-body" class="u-mt8"></div>
        </div>
      </details>

      <details class="lt-panel lt-tr-details u-mt12" id="lt-tr-manual-details" ${(st.hasScan || st.manualOpen) ? "open" : ""}>
        <summary>Ручной сканер памяти</summary>
        <div class="lt-tr-details-body">
          <div class="lt-row-gap">
            <select class="lt-select" id="lt-tr-type" ${ready ? "" : "disabled"}>
              ${["i32", "f32", "f64", "i64"].map(t => `<option value="${t}" ${st.valType === t ? "selected" : ""}>${t}</option>`).join("")}
            </select>
            <input type="text" class="lt-input lt-grow" id="lt-tr-val" placeholder="Значение" value="${esc(st.query)}" ${ready ? "" : "disabled"}>
            <button class="lt-btn lt-btn-primary" id="lt-tr-first" ${ready ? "" : "disabled"}>Первый скан</button>
            ${st.hasScan ? '<button class="lt-btn lt-btn-ghost" id="lt-tr-reset">Сброс</button>' : ""}
          </div>
          ${st.hasScan ? `<div class="lt-row-gap u-mt8">
            <button class="lt-btn lt-btn-sm lt-btn-accent" data-tr-next="exact">Отсеять (=)</button>
            <button class="lt-btn lt-btn-sm" data-tr-next="increased">Выросло (↑)</button>
            <button class="lt-btn lt-btn-sm" data-tr-next="decreased">Уменьшилось (↓)</button>
            <button class="lt-btn lt-btn-sm" data-tr-next="changed">Изменилось</button>
            <button class="lt-btn lt-btn-sm" data-tr-next="unchanged">Не изменилось</button>
            <span class="lt-muted u-mla">Найдено: <strong>${st.total.toLocaleString()}</strong>${st.total > st.hits.length ? ` (показано ${st.hits.length})` : ""}</span>
          </div>` : ""}
          ${st.hits.length ? `<div class="lt-tr-hits u-mt10"><table class="lt-table"><thead><tr><th>Адрес</th><th>Значение</th><th></th></tr></thead><tbody>
            ${st.hits.map(h => `<tr>
              <td><code>${esc(h.hex)}</code></td>
              <td data-hit-val="${h.addr}"><strong>${esc(h.value)}</strong></td>
              <td class="lt-td-actions"><button class="lt-btn lt-btn-sm" data-tr-watch="${h.addr}" data-tr-hex="${esc(h.hex)}" data-tr-v="${esc(h.value)}">+ В трейнер</button></td>
            </tr>`).join("")}
          </tbody></table></div>` : ""}
        </div>
      </details>`;

    drawSmartBody(true);
    drawObserverBody(true);
    if (scroller && savedPageScroll) scroller.scrollTop = savedPageScroll;

    body.querySelector("#lt-tr-obs-details")?.addEventListener("toggle", e => { st.obsOpen = e.currentTarget.open; });
    body.querySelector("#lt-tr-manual-details")?.addEventListener("toggle", e => { st.manualOpen = e.currentTarget.open; });
    body.querySelector("#lt-tr-reanalyze")?.addEventListener("click", () => renderTrainerTab(body, appId));
    body.querySelector("#lt-tr-launch")?.addEventListener("click", async () => {
      try { await invoke("lt_launch_game", { appId, args: "" }); toast("Запускаю игру. Нажмите «Обновить» через пару секунд", "info"); }
      catch (e) { toast(errMsg(e), "error"); }
    });
    body.querySelectorAll("[data-tr-savedir]").forEach(b => b.addEventListener("click", () => {
      const dir = info.save_dirs[Number(b.dataset.trSavedir)];
      if (dir) revealInFolder(dir).catch(e => toast(errMsg(e), "error"));
    }));
    body.querySelector("#lt-tr-proc")?.addEventListener("change", async e => {
      const oldPid = st.pid;
      st.pid = Number(e.target.value) || 0;
      st.hasScan = false; st.hits = []; st.total = 0;
      st.smartTracking = false; st.smartHits = []; st.smartTruncated = false;
      if (oldPid && oldPid !== st.pid) {
        await invoke("lt_trainer_freeze_clear", { pid: oldPid }).catch(() => {});
        await invoke("lt_trainer_watch_stop").catch(() => {});
        st.watchSnap = null;
        st.watched = [];
      }
      await invoke("lt_trainer_smart_track_stop").catch(() => {});
      draw();
    });
    const manualValInp = body.querySelector("#lt-tr-val");
    manualValInp?.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        (st.hasScan ? body.querySelector('[data-tr-next="exact"]') : body.querySelector("#lt-tr-first"))?.click();
      }
    });
    body.querySelector("#lt-smart-label")?.addEventListener("input", e => { st.smartLabel = e.target.value; });
    const smartValInput = body.querySelector("#lt-smart-val");
    smartValInput?.addEventListener("input", e => { st.smartVal = e.target.value; });
    smartValInput?.addEventListener("keydown", e => {
      if (e.key === "Enter" && !st.smartTracking) { e.preventDefault(); body.querySelector("#lt-smart-go")?.click(); }
    });
    body.querySelector("#lt-smart-type")?.addEventListener("change", e => {
      st.smartType = e.target.value;
    });
    body.querySelector("#lt-smart-go")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const v = smartValInput.value.trim();
      if (!v) { toast("Введите текущее число из игры", "warn"); return; }
      st.smartVal = v;
      st.smartRefineVal = "";
      try {
        const res = await invoke("lt_trainer_smart_track_start", { pid: st.pid, valType: st.smartType, value: v });
        const count = typeof res === "number" ? res : (res?.count || 0);
        const pruned = typeof res === "object" ? (res?.pruned_noise || 0) : 0;
        const truncated = typeof res === "object" && !!res?.truncated;
        if (!count) { toast(`Значение ${v} не найдено в памяти`, "warn"); return; }
        st.smartTracking = true;
        st.smartPhase = count > 120000 ? "refine_needed" : "ready";
        st.smartWarmup = 2;
        st.smartTotal = count;
        st.smartPruned = pruned;
        st.smartTruncated = truncated;
        st.smartInit = v;
        st.smartHits = [];
        toast(truncated
          ? `Лимит 1.2M адресов (частая цифра). Лучше начните с ненулевого числа или уточните`
          : (count > 120000
            ? `Найдено ${count.toLocaleString()} адресов. Измените ${st.smartLabel ? `«${st.smartLabel}»` : "число"} и нажмите «Уточнить (=)»`
            : `Готов (${count.toLocaleString()} чистых адресов). Измените ${st.smartLabel ? `«${st.smartLabel}»` : "число"} в игре`), truncated ? "warn" : "ok");
        draw();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    body.querySelector("#lt-smart-stop")?.addEventListener("click", async () => {
      st.smartTracking = false; st.smartHits = [];
      await invoke("lt_trainer_smart_track_stop").catch(() => {});
      draw();
    });

    body.querySelector("#lt-tr-obs-toggle")?.addEventListener("click", async () => {
      const isRunning = !!st.watchSnap?.running && st.watchSnap.pid === st.pid;
      try {
        if (isRunning) {
          await invoke("lt_trainer_watch_stop");
          toast("Наблюдатель остановлен", "info");
        } else {
          await invoke("lt_trainer_watch_start", { pid: st.pid });
          toast("Наблюдаю за игрой…", "ok");
        }
        st.watchSnap = await invoke("lt_trainer_watch_status");
        draw();
      } catch (err) { toast(errMsg(err), "error"); }
    });
    body.querySelector("#lt-tr-type")?.addEventListener("change", e => {
      st.valType = e.target.value;
      st.hasScan = false; st.hits = []; st.total = 0;
      draw();
    });
    const valInput = body.querySelector("#lt-tr-val");
    valInput?.addEventListener("input", e => { st.query = e.target.value; });
    body.querySelector("#lt-tr-first")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const v = valInput.value.trim();
      if (!v) { toast("Введите значение для поиска", "warn"); return; }
      st.query = v;
      try {
        const r = await invoke("lt_trainer_scan_first", { pid: st.pid, valType: st.valType, value: v });
        st.hasScan = true; st.total = r.total; st.hits = r.shown || [];
        toast(`Найдено совпадений: ${r.total.toLocaleString()}`, r.total ? "ok" : "warn");
        draw();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    body.querySelector("#lt-tr-reset")?.addEventListener("click", () => {
      st.hasScan = false; st.hits = []; st.total = 0; draw();
    });
    body.querySelectorAll("[data-tr-next]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
      const mode = b.dataset.trNext;
      const v = valInput.value.trim();
      if (mode === "exact" && !v) { toast("Введите новое значение", "warn"); return; }
      st.query = v;
      try {
        const r = await invoke("lt_trainer_scan_next", { pid: st.pid, mode, value: mode === "exact" ? v : null });
        st.total = r.total; st.hits = r.shown || [];
        toast(`Осталось совпадений: ${r.total.toLocaleString()}`, r.total ? "ok" : "warn");
        draw();
      } catch (err) { toast(errMsg(err), "error"); }
    })));
    body.querySelectorAll("[data-tr-watch]").forEach(b => b.addEventListener("click", async () => {
      const addr = Number(b.dataset.trWatch);
      const mirrors = st.pid ? await invoke("lt_trainer_detect_mirrors", { pid: st.pid, addr, valType: st.valType }).catch(() => [addr]) : [addr];
      const added = addWatched({
        addr,
        mirrors,
        hex: b.dataset.trHex,
        valType: st.valType,
        value: b.dataset.trV,
        label: st.smartLabel || `Значение ${st.watched.length + 1}`,
        mode: "no_decrease",
      });
      if (!added) { toast("Уже в трейнере", "info"); return; }
      draw();
    }));
    body.querySelectorAll("[data-w-name]").forEach(inp => inp.addEventListener("input", () => {
      const w = st.watched[Number(inp.dataset.wName)];
      if (w) w.label = inp.value;
    }));
    body.querySelectorAll("[data-w-mode]").forEach(sel => sel.addEventListener("change", async () => {
      const w = st.watched[Number(sel.dataset.wMode)];
      if (!w) return;
      w.mode = sel.value;
      await syncSlot(w);
    }));
    const applyWrite = async (idx, nextVal) => {
      const w = st.watched[idx];
      if (!w || !st.pid) return;
      const trimmed = String(nextVal ?? "").trim();
      if (!trimmed) { toast("Введите число", "warn"); return; }
      try {
        const addrs = w.mirrors?.length ? w.mirrors : [w.addr];
        for (const a of addrs) {
          await invoke("lt_trainer_write", { pid: st.pid, addr: a, valType: w.valType, value: trimmed });
        }
        w.value = trimmed;
        w.dirty = false;
        w.draft = "";
        const inp = body.querySelector(`[data-w-val="${idx}"]`);
        if (inp) inp.value = w.value;
        if (!w.frozen) {
          setTimeout(async () => {
            if (!body.isConnected || !st.pid) return;
            try {
              const check = await invoke("lt_trainer_read", { pid: st.pid, addrs: [w.addr], valType: w.valType || "i32" });
              const cur = check?.[0]?.value;
              const targetNum = Number(trimmed.replace(",", "."));
              const curNum = Number(String(cur ?? "").replace(",", "."));
              if (cur !== undefined && Number.isFinite(targetNum) && Number.isFinite(curNum) && Math.abs(curNum - targetNum) > 0.05) {
                toast(`${w.label}: игра вернула ${cur}. Включите тумблер ВКЛ или ищите базовый адрес`, "warn");
                return;
              }
            } catch { }
            toast(`${w.label}: записано ${trimmed}`, "ok");
          }, 180);
        } else {
          toast(`${w.label}: записано и удерживается ${w.value}`, "ok");
        }
      } catch (err) { toast(errMsg(err), "error"); }
    };
    body.querySelectorAll("[data-w-val]").forEach(inp => {
      inp.addEventListener("input", () => {
        const w = st.watched[Number(inp.dataset.wVal)];
        if (!w) return;
        w.dirty = true;
        w.draft = inp.value;
      });
      inp.addEventListener("keydown", e => {
        const idx = Number(inp.dataset.wVal);
        const w = st.watched[idx];
        if (!w) return;
        if (e.key === "Enter") {
          e.preventDefault();
          applyWrite(idx, inp.value);
          inp.blur();
        } else if (e.key === "Escape") {
          w.dirty = false;
          w.draft = "";
          inp.value = w.value;
          inp.blur();
        }
      });
    });
    body.querySelectorAll("[data-w-apply]").forEach(b => b.addEventListener("click", () => {
      const idx = Number(b.dataset.wApply);
      const w = st.watched[idx];
      const inp = body.querySelector(`[data-w-val="${idx}"]`);
      const next = w?.dirty ? w.draft : (inp ? inp.value : w?.value);
      applyWrite(idx, next);
    }));
    body.querySelectorAll("[data-w-add]").forEach(b => b.addEventListener("click", () => {
      const [idx, delta] = b.dataset.wAdd.split(":").map(Number);
      const w = st.watched[idx];
      if (!w) return;
      const base = w.dirty ? w.draft : w.value;
      const cur = Number(String(base).replace(",", ".")) || 0;
      const next = delta < 0 ? Math.max(0, cur + delta) : cur + delta;
      applyWrite(idx, next);
    }));
    body.querySelectorAll("[data-w-set]").forEach(b => b.addEventListener("click", () => {
      const [idx, val] = b.dataset.wSet.split(":");
      applyWrite(Number(idx), val);
    }));
    body.querySelectorAll("[data-w-freeze]").forEach(b => b.addEventListener("click", async () => {
      const idx = Number(b.dataset.wFreeze);
      const w = st.watched[idx];
      if (!w || !st.pid) return;
      const inp = body.querySelector(`[data-w-val="${idx}"]`);
      const next = w.dirty ? w.draft.trim() : (inp ? inp.value.trim() : w.value);
      if (next) w.value = next;
      w.dirty = false;
      w.draft = "";
      w.frozen = !w.frozen;
      await syncSlot(w);
      draw();
    }));
    body.querySelectorAll("[data-w-del]").forEach(b => b.addEventListener("click", async () => {
      const idx = Number(b.dataset.wDel);
      const w = st.watched[idx];
      if (w && st.pid) {
        const addrs = w.mirrors?.length ? w.mirrors : [w.addr];
        for (const a of addrs) {
          invoke("lt_trainer_freeze_set", {
            pid: st.pid, addr: a, valType: w.valType || "i32", value: w.value,
            enabled: false, mode: w.mode || "freeze", hotkeySlot: 0,
          }).catch(() => {});
        }
      }
      st.watched.splice(idx, 1);
      draw();
    }));
    body.querySelector("#lt-tr-freeze-all")?.addEventListener("click", async () => {
      for (const w of st.watched) {
        w.frozen = true;
        await syncSlot(w);
      }
      toast("Все опции включены", "ok");
      draw();
    });
    body.querySelector("#lt-tr-unfreeze")?.addEventListener("click", async () => {
      for (const w of st.watched) {
        w.frozen = false;
        await syncSlot(w);
      }
      toast("Все опции выключены", "ok");
      draw();
    });
    body.querySelector("#lt-tr-clear")?.addEventListener("click", async () => {
      await invoke("lt_trainer_freeze_clear", { pid: st.pid || null }).catch(() => {});
      st.watched = [];
      toast("Трейнер очищен", "ok");
      draw();
    });
  };

  let pollInFlight = false;
  let refineInFlight = false;
  let waitTicks = 0;
  draw();
  listen("lt-trainer-hotkey", ev => {
    if (!body.isConnected || mySeq !== renderSeq) return;
    const p = ev.payload || {};
    if (p.pid !== st.pid) return;
    const idx = st.watched.findIndex(w => (p.slot && w.slot === p.slot) || w.addr === p.addr || (w.mirrors && w.mirrors.includes(p.addr)));
    if (idx < 0) return;
    const hit = st.watched[idx];
    hit.frozen = !!p.active;
    if (p.stale) toast(`${hit.label}: адрес стал недоступен, заморозка отключена`, "warn");
    const row = body.querySelector(`.lt-tr-wrow[data-w-idx="${idx}"]`);
    if (row) {
      row.classList.toggle("is-active", hit.frozen);
      const sw = row.querySelector(`[data-w-freeze="${idx}"]`);
      if (sw) sw.classList.toggle("is-on", hit.frozen);
      const stEl = row.querySelector(".lt-tr-wstate");
      if (stEl) {
        stEl.classList.toggle("is-on", hit.frozen);
        stEl.textContent = hit.frozen ? "ВКЛ" : "ВЫКЛ";
      }
    } else {
      draw();
    }
  }).then(fn => {
    if (mySeq !== renderSeq || !body.isConnected) {
      try { fn(); } catch { }
      return;
    }
    hotkeyUnlisten = fn;
  }).catch(() => {});

  const handleProcessExit = async deadPid => {
    if (!deadPid || st.pid !== deadPid) return;
    st.pid = 0;
    st.hasScan = false;
    st.hits = [];
    st.total = 0;
    st.smartTracking = false;
    st.smartHits = [];
    st.smartTruncated = false;
    st.watched = [];
    info.processes = (info.processes || []).filter(p => p.pid !== deadPid);
    if (info.game_process?.pid === deadPid) info.game_process = null;
    if (st.watchSnap?.pid === deadPid) st.watchSnap = { ...st.watchSnap, running: false, candidates: [] };
    await invoke("lt_trainer_freeze_clear", { pid: deadPid }).catch(() => {});
    await invoke("lt_trainer_smart_track_stop").catch(() => {});
    toast("Процесс игры завершён, список адресов и заморозка сброшены", "warn");
    if (body.isConnected) draw();
  };

  pollTimer = setInterval(async () => {
    if (!body.isConnected || mySeq !== renderSeq) { stopPoll(); return; }
    if (pollInFlight || refineInFlight) return;
    if (!st.pid) {
      if (!info.installed) return;
      waitTicks += 1;
      if (waitTicks < 4) return;
      waitTicks = 0;
      pollInFlight = true;
      try {
        const fresh = await invoke("lt_trainer_analyze", { appId });
        if (!body.isConnected || mySeq !== renderSeq) return;
        if (fresh?.game_process) {
          info = fresh;
          st.pid = fresh.game_process.pid;
          if (fresh.recommended_types?.length && !st.hasScan && !st.smartTracking) {
            st.valType = fresh.recommended_types[0];
          }
          toast(`Подключено к процессу ${fresh.game_process.name}`, "ok");
          draw();
        }
      } catch { }
      finally { pollInFlight = false; }
      return;
    }
    waitTicks = 0;
    pollInFlight = true;
    const curPid = st.pid;
    try {

    if (st.smartTracking) {
      try {
        const res = await invoke("lt_trainer_smart_track_poll", { pid: curPid });
        if (!res.active) {
          st.smartTracking = false;
          drawSmartBody();
        } else {
          st.smartPhase = res.phase || "ready";
          st.smartWarmup = res.warmup_done || 0;
          st.smartTotal = res.total_candidates ?? st.smartTotal;
          st.smartPruned = res.pruned_noise ?? st.smartPruned;
          st.smartTruncated = !!res.truncated;
          st.smartHits = res.changed || [];
          const top = st.smartHits[0];
          if (st.smartPhase === "ready" && st.smartHits.length === 1 && top && (top.confidence || 0) >= 95 && (top.mirrors || 1) <= 4) {
            addWatched({
              addr: top.addr,
              mirrors: top.mirror_addrs,
              hex: top.hex,
              valType: top.val_type || "i32",
              value: top.value,
              label: st.smartLabel || `Значение ${st.watched.length + 1}`,
              mode: st.smartMode || "no_decrease",
            });
            st.smartTracking = false;
            st.smartHits = [];
            st.smartRefineVal = "";
            st.smartTruncated = false;
            await invoke("lt_trainer_smart_track_stop").catch(() => {});
            toast(`Найдено точно (${top.confidence}%): ${st.smartLabel || "Значение"} (${top.prev_value} → ${top.value})`, "ok");
            draw();
            return;
          }
          const refEl = body.querySelector("#lt-smart-refine-val");
          if (!refEl || document.activeElement !== refEl) drawSmartBody();
        }
      } catch (err) {
        if (/заверш|открыть процесс/i.test(errMsg(err))) {
          await handleProcessExit(curPid);
          return;
        }
      }
    }

    if (st.watchSnap?.running) {
      try {
        st.watchSnap = await invoke("lt_trainer_watch_status");
        drawObserverBody(!st.watchSnap?.running);
      } catch { }
    }

    const byType = new Map();
    for (const h of st.hits.slice(0, 30)) {
      if (!byType.has(st.valType)) byType.set(st.valType, []);
      byType.get(st.valType).push(h.addr);
    }
    for (const w of st.watched) {
      const t = w.valType || "i32";
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(w.addr);
    }
    for (const [vt, list] of byType) {
      const addrs = [...new Set(list)];
      if (!addrs.length) continue;
      try {
        const live = await invoke("lt_trainer_read", { pid: curPid, addrs, valType: vt });
        const byAddr = new Map(live.map(x => [x.addr, x.value]));
        if (vt === st.valType) {
          for (const h of st.hits) {
            if (!byAddr.has(h.addr)) continue;
            h.value = byAddr.get(h.addr);
            const td = body.querySelector(`[data-hit-val="${h.addr}"]`);
            if (td) td.innerHTML = `<strong>${esc(h.value)}</strong>`;
          }
        }
        st.watched.forEach((w, idx) => {
          if ((w.valType || "i32") !== vt || !byAddr.has(w.addr)) return;
          w.value = byAddr.get(w.addr);
          if (w.dirty) return;
          const inp = body.querySelector(`[data-w-val="${idx}"]`);
          if (inp && document.activeElement !== inp) inp.value = w.value;
        });
      } catch (err) {
        if (/заверш|открыть процесс/i.test(errMsg(err))) {
          await handleProcessExit(curPid);
          return;
        }
      }
    }
    } finally {
      pollInFlight = false;
    }
  }, 650);
}
