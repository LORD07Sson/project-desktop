import { invoke, revealInFolder } from "./tauri.js";
import { toast } from "./api.js";
import { errMsg, esc, withBusy, UI_ICONS, HOME_ICONS } from "./luatools-ui.js";

const stateByApp = new Map();
let pollTimer = null;

function getState(appId) {
  if (!stateByApp.has(appId)) {
    stateByApp.set(appId, {
      pid: 0,
      valType: "i32",
      query: "",
      hasScan: false,
      total: 0,
      hits: [],
      watched: [],
    });
  }
  return stateByApp.get(appId);
}

function stopPoll() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

export async function renderTrainerTab(body, appId) {
  stopPoll();
  body.innerHTML = '<div class="lt-loading">Анализирую игру и процессы…</div>';
  let info;
  try {
    info = await invoke("lt_trainer_analyze", { appId });
  } catch (e) {
    body.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`;
    return;
  }
  if (!body.isConnected) return;

  const st = getState(appId);
  if (info.recommended_types?.length && !st.hasScan) {
    st.valType = info.recommended_types[0];
  }
  if (info.game_process && (!st.pid || !info.processes.some(p => p.pid === st.pid))) {
    st.pid = info.game_process.pid;
    st.hasScan = false;
    st.hits = [];
    st.total = 0;
  } else if (st.pid && !info.processes.some(p => p.pid === st.pid)) {
    st.pid = 0;
    st.hasScan = false;
    st.hits = [];
    st.total = 0;
  }

  const draw = () => {
    const activeProc = info.processes.find(p => p.pid === st.pid) || null;
    const ready = !!activeProc && !info.anticheat;
    body.innerHTML = `
      <div class="lt-panel lt-tr-card">
        <div class="lt-row-gap">
          <div class="lt-panel-title lt-grow">Авто-анализ игры</div>
          <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tr-reanalyze">${UI_ICONS.refresh} Обновить</button>
          ${info.installed && !info.game_process ? '<button class="lt-btn lt-btn-sm lt-btn-accent" id="lt-tr-launch">▶ Запустить игру</button>' : ""}
        </div>
        <div class="lt-tr-meta">
          <span class="lt-pill">Движок: <strong>${esc(info.engine)}</strong>${info.engine_detail ? ` · ${esc(info.engine_detail)}` : ""}</span>
          ${info.anticheat
            ? `<span class="lt-pill is-warn">⚠ ${esc(info.anticheat)}</span>`
            : '<span class="lt-pill is-ok">✓ Античита нет — память открыта</span>'}
          ${activeProc
            ? `<span class="lt-pill is-ok">● Подключён: ${esc(activeProc.name)} (PID ${activeProc.pid})</span>`
            : '<span class="lt-pill">○ Процесс игры не найден — запустите игру</span>'}
        </div>
        <div class="lt-row-gap u-mt10">
          <select class="lt-select lt-grow" id="lt-tr-proc">
            <option value="0">— Выберите процесс —</option>
            ${info.processes.map(p => `<option value="${p.pid}" ${p.pid === st.pid ? "selected" : ""}>${p.matched_game ? "★ " : ""}${esc(p.name)} (PID ${p.pid})</option>`).join("")}
          </select>
          ${info.save_dirs?.length ? info.save_dirs.slice(0, 2).map((d, idx) => `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-tr-savedir="${idx}" title="${esc(d)}">${HOME_ICONS.folder} Сохранения</button>`).join("") : ""}
        </div>
      </div>

      <div class="lt-panel u-mt12">
        <div class="lt-panel-title">Сканнер памяти</div>
        <div class="lt-row-gap u-mt8">
          <select class="lt-select" id="lt-tr-type">
            ${["i32", "i64", "f32", "f64"].map(t => `<option value="${t}" ${st.valType === t ? "selected" : ""}>${t}${info.recommended_types?.[0] === t ? " (рек.)" : ""}</option>`).join("")}
          </select>
          <input type="text" class="lt-input lt-grow" id="lt-tr-val" placeholder="Значение из игры (например: 724)" value="${esc(st.query)}" ${ready ? "" : "disabled"}>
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
        </div>` : '<p class="lt-muted u-mt8" style="font-size:.78rem">Введите текущее число из игры (монеты, очки, цена) → «Первый скан», затем измените число в игре и нажмите «Отсеять (=)» — через 1–2 шага останется нужный адрес.</p>'}
        ${st.hits.length ? `<div class="lt-tr-hits u-mt10"><table class="lt-table"><thead><tr><th>Адрес</th><th>Значение</th><th></th></tr></thead><tbody>
          ${st.hits.map(h => `<tr>
            <td><code>${esc(h.hex)}</code></td>
            <td data-hit-val="${h.addr}"><strong>${esc(h.value)}</strong></td>
            <td class="lt-td-actions"><button class="lt-btn lt-btn-sm" data-tr-watch="${h.addr}" data-tr-hex="${esc(h.hex)}" data-tr-v="${esc(h.value)}">+ В трейнер</button></td>
          </tr>`).join("")}
        </tbody></table></div>` : ""}
      </div>

      <div class="lt-panel u-mt12">
        <div class="lt-row-gap">
          <div class="lt-panel-title lt-grow">Активный трейнер (${st.watched.length})</div>
          ${st.watched.some(w => w.frozen) ? '<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tr-unfreeze">Снять все заморозки</button>' : ""}
        </div>
        ${st.watched.length ? `<div class="lt-tr-watch u-mt8">${st.watched.map((w, idx) => `
          <div class="lt-tr-wrow" data-w-idx="${idx}">
            <input type="text" class="lt-input lt-tr-wname" value="${esc(w.label)}" placeholder="Название" data-w-name="${idx}">
            <code class="lt-muted">${esc(w.hex)}</code>
            <input type="text" class="lt-input lt-tr-wval" value="${esc(w.value)}" data-w-val="${idx}">
            <button class="lt-btn lt-btn-sm lt-btn-primary" data-w-apply="${idx}">Записать</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-add="${idx}:1000" title="+1000">+1k</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-set="${idx}:99999" title="Поставить 99999">99k</button>
            <button class="lt-btn lt-btn-sm ${w.frozen ? "lt-btn-accent" : "lt-btn-ghost"}" data-w-freeze="${idx}" title="Держать значение замороженным">❄ ${w.frozen ? "Заморожен" : "Заморозить"}</button>
            <button class="lt-btn lt-btn-sm lt-btn-ghost" data-w-del="${idx}" title="Убрать">✕</button>
          </div>`).join("")}</div>` : '<div class="lt-empty lt-empty-sm">Добавьте найденный адрес кнопкой «+ В трейнер», чтобы менять и замораживать значение на лету.</div>'}
      </div>`;

    body.querySelector("#lt-tr-reanalyze")?.addEventListener("click", () => renderTrainerTab(body, appId));
    body.querySelector("#lt-tr-launch")?.addEventListener("click", async () => {
      try { await invoke("lt_launch_game", { appId, args: "" }); toast("Запускаю игру — нажмите «Обновить» через пару секунд", "info"); }
      catch (e) { toast(errMsg(e), "error"); }
    });
    body.querySelectorAll("[data-tr-savedir]").forEach(b => b.addEventListener("click", () => {
      const dir = info.save_dirs[Number(b.dataset.trSavedir)];
      if (dir) revealInFolder(dir).catch(e => toast(errMsg(e), "error"));
    }));
    body.querySelector("#lt-tr-proc")?.addEventListener("change", e => {
      st.pid = Number(e.target.value) || 0;
      st.hasScan = false; st.hits = []; st.total = 0;
      draw();
    });
    body.querySelector("#lt-tr-type")?.addEventListener("change", e => {
      st.valType = e.target.value;
      st.hasScan = false; st.hits = []; st.total = 0;
      draw();
    });
    const valInput = body.querySelector("#lt-tr-val");
    valInput?.addEventListener("input", e => { st.query = e.target.value; });
    valInput?.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        (st.hasScan ? body.querySelector('[data-tr-next="exact"]') : body.querySelector("#lt-tr-first"))?.click();
      }
    });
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
    body.querySelectorAll("[data-tr-watch]").forEach(b => b.addEventListener("click", () => {
      const addr = Number(b.dataset.trWatch);
      if (st.watched.some(w => w.addr === addr)) { toast("Уже в трейнере", "info"); return; }
      st.watched.push({ addr, hex: b.dataset.trHex, valType: st.valType, value: b.dataset.trV, label: `Значение ${st.watched.length + 1}`, frozen: false });
      draw();
    }));
    body.querySelectorAll("[data-w-name]").forEach(inp => inp.addEventListener("input", () => {
      const w = st.watched[Number(inp.dataset.wName)];
      if (w) w.label = inp.value;
    }));
    const applyWrite = async (idx, nextVal) => {
      const w = st.watched[idx];
      if (!w || !st.pid) return;
      try {
        await invoke("lt_trainer_write", { pid: st.pid, addr: w.addr, valType: w.valType, value: String(nextVal) });
        w.value = String(nextVal);
        const inp = body.querySelector(`[data-w-val="${idx}"]`);
        if (inp) inp.value = w.value;
        toast(`${w.label}: записано ${w.value}`, "ok");
      } catch (err) { toast(errMsg(err), "error"); }
    };
    body.querySelectorAll("[data-w-apply]").forEach(b => b.addEventListener("click", () => {
      const idx = Number(b.dataset.wApply);
      const inp = body.querySelector(`[data-w-val="${idx}"]`);
      if (inp) applyWrite(idx, inp.value.trim());
    }));
    body.querySelectorAll("[data-w-add]").forEach(b => b.addEventListener("click", () => {
      const [idx, delta] = b.dataset.wAdd.split(":").map(Number);
      const w = st.watched[idx];
      if (!w) return;
      const cur = Number(String(w.value).replace(",", ".")) || 0;
      applyWrite(idx, cur + delta);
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
      const v = inp ? inp.value.trim() : w.value;
      try {
        await invoke("lt_trainer_freeze_set", { pid: st.pid, addr: w.addr, valType: w.valType, value: v, enabled: !w.frozen });
        w.frozen = !w.frozen;
        w.value = v;
        draw();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    body.querySelectorAll("[data-w-del]").forEach(b => b.addEventListener("click", async () => {
      const idx = Number(b.dataset.wDel);
      const w = st.watched[idx];
      if (w?.frozen && st.pid) {
        invoke("lt_trainer_freeze_set", { pid: st.pid, addr: w.addr, valType: w.valType, value: w.value, enabled: false }).catch(() => {});
      }
      st.watched.splice(idx, 1);
      draw();
    }));
    body.querySelector("#lt-tr-unfreeze")?.addEventListener("click", async () => {
      await invoke("lt_trainer_freeze_clear", { pid: st.pid || null }).catch(() => {});
      st.watched.forEach(w => { w.frozen = false; });
      toast("Все заморозки сняты", "ok");
      draw();
    });
  };

  draw();
  pollTimer = setInterval(async () => {
    if (!body.isConnected || !st.pid) { if (!body.isConnected) stopPoll(); return; }
    const addrs = [...new Set([...st.hits.slice(0, 30).map(h => h.addr), ...st.watched.map(w => w.addr)])];
    if (!addrs.length) return;
    try {
      const live = await invoke("lt_trainer_read", { pid: st.pid, addrs, valType: st.valType });
      const byAddr = new Map(live.map(x => [x.addr, x.value]));
      for (const h of st.hits) {
        if (!byAddr.has(h.addr)) continue;
        h.value = byAddr.get(h.addr);
        const td = body.querySelector(`[data-hit-val="${h.addr}"]`);
        if (td) td.innerHTML = `<strong>${esc(h.value)}</strong>`;
      }
      st.watched.forEach((w, idx) => {
        if (!byAddr.has(w.addr)) return;
        w.value = byAddr.get(w.addr);
        const inp = body.querySelector(`[data-w-val="${idx}"]`);
        if (inp && document.activeElement !== inp) inp.value = w.value;
      });
    } catch { }
  }, 1200);
}
