
import { invoke, listen, sendNotification, pickOutputDir } from "./tauri.js";
import { toast, askConfirm } from "./api.js";
import { esc, plural } from "./utils.js";
import { heroHtml, makeRadar } from "./av-radar.js";
import { glyph } from "./motion.js";

const LS_AUTO_UPDATE = "av-auto-update";
const LS_WEEKLY = "av-weekly-scan";
const LS_LAST_UPDATE = "av-last-update";
const DAY = 24 * 3600 * 1000;

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { } };

const SEV = { high: ["Опасно", "var(--s-stop)"], medium: ["Подозрительно", "var(--s-fix)"], low: ["Проверьте", "var(--ink-dim)"] };
const EVENT = {
  scan: `<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3"/>`,
  quarantine: `<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/><path d="M9.5 12h5"/>`,
  restore: `<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5 5 0 0 1 0 10h-3"/>`,
  delete: `<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/>`,
  exclude: `<circle cx="12" cy="12" r="8"/><path d="M12 8.5v7M8.5 12h7"/>`,
  realtime: `<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>`,
};
const KIND_LABEL = { file: "Файл", process: "Запущенный процесс", autorun: "Автозапуск", connection: "Сеть", "defender-exclusion": "Исключение Защитника" };

const fmtDate = secs => secs ? new Date(secs * 1000).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const fmtSize = n => n > 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`;
const num = n => Number(n || 0).toLocaleString("ru-RU");
const short = n => (n >= 1e6 ? `${(n / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} млн` : n >= 1e4 ? `${Math.round(n / 1e3)} тыс.` : num(n));
const fmtDur = s => s >= 60 ? `${Math.floor(s / 60)} мин ${s % 60} с` : `${s} с`;

export function startAntivirusAuto() {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) return;
  listen("bh-alert", ev => {
    const a = ev.payload || {};
    if (a.severity === "critical" || a.severity === "high") {
      sendNotification({ title: `Антивирус: ${a.title || "подозрительное поведение"}`, body: a.detail || "" });
      toast(`Антивирус: ${a.title}. Откройте Настройки → Антивирус → Поведение.`, "error");
    }
  }).catch(() => {});
  setTimeout(async () => {
    try {
      if (lsGet(LS_AUTO_UPDATE, "1") === "1" && Date.now() - Number(lsGet(LS_LAST_UPDATE, "0")) > DAY) {
        await invoke("av_update_signatures");
        lsSet(LS_LAST_UPDATE, String(Date.now()));
      }
      if (lsGet(LS_WEEKLY, "1") === "1") {
        const st = await invoke("av_status");
        const last = st && st.last_scan && st.last_scan.finished ? st.last_scan.finished * 1000 : 0;
        if (Date.now() - last > 7 * DAY) {
          const report = await invoke("av_scan", { mode: "quick" });
          const found = (report.detections || []).length;
          if (found) {
            sendNotification({ title: "Антивирус: найдены угрозы", body: `Найдено: ${found}. Откройте Настройки → Антивирус.` });
            toast(`Антивирус: найдено ${found}. Откройте Настройки → Антивирус.`, "error");
          }
        }
      }
    } catch (_) { }
  }, 60_000);
}

let running = null;

export async function mountAntivirus(root) {
  let lastScanInfo = null;
  if (!root) return;
  let radar = null;
  let tab = "results";
  let report = null;
  let lastScan = { mode: "quick", paths: null };
  let busy = false;
  let unlisten = null;

  const call = (cmd, args) => invoke(cmd, args);

  const switchRow = (id, title, desc, on) => `
    <label class="av-sw" for="${id}"><div class="av-sw-t"><b>${title}</b><span>${desc}</span></div>
      <span class="mn-switch st-switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""}><span></span></span></label>`;

  async function paintDashboard(st, bh, def) {
    const prot = root.querySelector("#av-prot");
    if (!radar || !prot) return;
    const alerts = await call("bh_alerts").catch(() => []);
    const hot = alerts.filter(a => a.severity === "critical" || a.severity === "high").length;
    const found = report ? report.detections.length : 0;
    const age = st && st.version > 1e9 ? (Date.now() / 1000 - st.version) / 86400 : null;
    const issues = [];
    if (found) issues.push(`В последней проверке найдено угроз: ${found}`);
    if (hot) issues.push(`Тревоги защиты: ${hot}`);
    const warns = [];
    if (bh && !bh.realtime) warns.push("защита файлов в реальном времени выключена");
    if (bh && !bh.enabled) warns.push("поведенческая защита выключена");
    if (age === null) warns.push("базы не обновлялись, нажмите «Обновить базы»");
    else if (age > 3) warns.push(`базы устарели (${Math.floor(age)} дн.)`);
    if (def && def.AntivirusEnabled === false) warns.push("Защитник Windows выключен");
    const level = issues.length ? "bad" : (warns.length ? "warn" : "ok");
    const title = level === "bad" ? (found ? "Найдены угрозы" : "Есть тревоги защиты, откройте «Поведение»") : (level === "warn" ? "Требуется внимание" : "Вы защищены");
    const last = st && st.last_scan && st.last_scan.finished ? `последняя проверка ${fmtDate(st.last_scan.finished)}` : "проверок ещё не было";
    const dbText = st ? (age === null ? "встроенные базы" : (age < 1 ? "базы обновлены сегодня" : `базы обновлены ${Math.floor(age)} дн. назад`)) : "";
    const calm = [...issues, ...warns].map(x => x.replace(/^./, c => c.toUpperCase()));
    radar.calm(level, title, [...calm, `${last}, ${dbText}`.replace(/^./, c => c.toUpperCase())]);
    const keys = ["realtime", "auto_quarantine", "miner", "ransomware", "network", "scripts", "enabled"];
    const names = ["файлы", "карантин", "майнеры", "шифровальщики", "сеть", "скрипты", "монитор"];
    radar.parts(keys.map((k, i) => ({ name: names[i], on: !!(bh && bh[k] && (i < 2 || bh.enabled)) })));
    prot.innerHTML = [
      switchRow("pr-realtime", "Защита файлов в реальном времени", "Новые файлы в Загрузках, на Рабочем столе, в Temp и автозагрузке проверяются сразу", bh && bh.realtime),
      switchRow("pr-autoq", "Угрозы сразу в карантин", "Найденное по базе вредоносное уходит в карантин само (его можно восстановить)", bh && bh.auto_quarantine),
      switchRow("pr-miner", "Защита от майнеров", "Программы без подписи с долгой нагрузкой на процессор и соединениями с пулами", bh && bh.miner),
      switchRow("pr-ransom", "Защита от шифровальщиков", "Массовое переименование файлов, файлы-требования выкупа", bh && bh.ransomware),
      switchRow("pr-network", "Защита от слежки вирусов", "Предупреждает, если программа связывается с известными серверами, которые управляют вирусами", bh && bh.network),
      switchRow("pr-scripts", "Защита от скриптовых атак", "PowerShell с загрузкой из сети, документы-вирусы, автозапуск из Temp, неподписанные из Загрузок", bh && bh.scripts),
      switchRow("pr-master", "Поведенческий монитор", "Общий выключатель слежения за процессами и файлами", bh && bh.enabled),
      switchRow("pr-update", "Автообновление баз", "Раз в сутки при запуске приложения", lsGet(LS_AUTO_UPDATE, "1") === "1"),
      switchRow("pr-weekly", "Проверка раз в неделю", "Быстрая проверка при запуске; скажет, только если что-то найдёт", lsGet(LS_WEEKLY, "1") === "1"),
    ].join("");
    prot.onpointerover = e => radar.hint([...prot.children].indexOf(e.target.closest(".av-sw")));
    prot.onpointerleave = () => radar.hint(-1);
    const bind = (id, fn) => prot.querySelector(`#${id}`).addEventListener("change", async e => { try { await fn(e.target.checked); } catch (err) { toast(String(err), "error"); } setTimeout(refreshHeader, 300); });
    bind("pr-realtime", v => call("bh_set", { key: "realtime", value: v }));
    bind("pr-autoq", v => call("bh_set", { key: "auto_quarantine", value: v }));
    bind("pr-miner", v => call("bh_set", { key: "miner", value: v }));
    bind("pr-ransom", v => call("bh_set", { key: "ransomware", value: v }));
    bind("pr-scripts", v => call("bh_set", { key: "scripts", value: v }));
    bind("pr-network", v => call("bh_set", { key: "network", value: v }));
    bind("pr-master", v => call("bh_set_enabled", { enabled: v }));
    bind("pr-update", async v => { lsSet(LS_AUTO_UPDATE, v ? "1" : "0"); });
    bind("pr-weekly", async v => { lsSet(LS_WEEKLY, v ? "1" : "0"); });
  }

  async function refreshHeader() {
    const [st, def, bh] = await Promise.all([call("av_status").catch(() => null), call("av_defender", { action: "status" }).catch(() => null), call("bh_status").catch(() => null)]);
    lastScanInfo = st && st.last_scan ? { finished: st.last_scan.finished, found: st.last_scan.found ?? st.last_scan.detections ?? 0 } : null;
    paintDashboard(st, bh, def);
    const host = root.querySelector("#av-head");
    if (!host) return;
    const last = st && st.last_scan && st.last_scan.finished ? `${fmtDate(st.last_scan.finished)}, проверено ${num(st.last_scan.scanned)}` : "Запустите быструю проверку, она займёт пару минут";
    const defOn = def && def.AntivirusEnabled;
    host.innerHTML = `
      <div class="av-card"><span class="av-k">Базы</span>
        <b>${st ? short(st.hashes + (st.full_hashes || 0)) : "—"}</b>
        <span${st ? ` title="${esc(`Версия ${st.version}. ${st.updated || ""}`)}"` : ""}>${st ? `известных вирусов, ${num(st.ips)} ${plural(st.ips || 0, "опасный адрес", "опасных адреса", "опасных адресов")}, ${num(st.domains)} ${plural(st.domains || 0, "сайт", "сайта", "сайтов")}` : ""}</span>
        <button class="btn" id="av-update">Обновить базы</button></div>
      <div class="av-card"><span class="av-k">Защитник Windows</span>
        <b${def && !defOn ? ' class="bad"' : ""}>${def ? (defOn ? "Включён" : "Выключен") : "Нет данных"}</b>
        <span>${def ? `следит за файлами постоянно: ${def.RealTimeProtectionEnabled ? "да" : "нет"}` : "Защитник не ответил: служба выключена или её заменил другой антивирус"}</span>
        <div class="u-row-wrap-6"><button class="btn" id="av-def-update">Обновить</button><button class="btn" id="av-def-scan">Быстрая</button><button class="btn" id="av-def-full" title="Работает от имени системы и открывает даже закрытые папки; идёт долго">Полная</button></div></div>
      <div class="av-card"><span class="av-k">Последняя проверка</span><b${lastScanInfo?.found ? ' class="bad"' : ""}>${lastScanInfo?.finished ? (lastScanInfo.found ? `Угроз: ${num(lastScanInfo.found)}` : "Чисто") : "Не было"}</b>
        <span>${esc(last)}</span><span>В карантине: ${st ? st.quarantine : 0}</span></div>`;
    root.querySelector("#av-update").addEventListener("click", updateDb);
    root.querySelector("#av-def-update").addEventListener("click", () => defender("update"));
    root.querySelector("#av-def-scan").addEventListener("click", () => defender("quickscan"));
    root.querySelector("#av-def-full").addEventListener("click", async () => { if (await askConfirm("Полная проверка Защитником Windows идёт долго (от десятков минут). Продолжить?")) defender("fullscan"); });
    const q = root.querySelector('[data-av-tab="quarantine"] small');
    if (q && st) q.textContent = st.quarantine;
  }

  async function updateDb() {
    const btn = root.querySelector("#av-update");
    btn.disabled = true; btn.textContent = "Обновляю…";
    try {
      const r = await call("av_update_signatures");
      lsSet(LS_LAST_UPDATE, String(Date.now()));
      toast(r.updated ? `Базы обновлены: ${r.hashes.toLocaleString("ru-RU")} хешей.` : "Базы уже последние.", "success");
    } catch (e) { toast(String(e), "error"); }
    await refreshHeader();
  }

  async function defender(action) {
    const btn = root.querySelector(action === "update" ? "#av-def-update" : (action === "fullscan" ? "#av-def-full" : "#av-def-scan"));
    btn.disabled = true; btn.textContent = action === "update" ? "Обновляю…" : "Проверяет…";
    try {
      const r = await call("av_defender", { action });
      if (action === "update") toast(r.ok ? "Базы Защитника обновлены." : `Защитник: ${r.message || "не удалось"}`, r.ok ? "success" : "error");
      else if (r && r.ok === false) toast(`Защитник: ${r.message || "не удалось"}`, "error");
      else toast(r && r.threats && (Array.isArray(r.threats) ? r.threats.length : 1) ? "Защитник сообщил об угрозах, смотрите «Безопасность Windows»." : "Защитник: угроз не найдено.", "success");
    } catch (e) { toast(String(e), "error"); }
    await refreshHeader();
  }

  function setBusy(on) {
    busy = on;
    root.querySelectorAll("[data-av-scan]").forEach(b => { b.disabled = on; });
    if (on) radar.start(running?.t0 || Date.now());
    else radar.stop();
  }

  async function follow() {
    setBusy(true);
    report = null;
    paintBody();
    try {
      report = await running.job;
      if (report.cancelled) toast("Проверка остановлена.", "success");
      else toast(report.detections.length ? `Проверка завершена: найдено ${report.detections.length}.` : "Проверка завершена: угроз не найдено.", report.detections.length ? "error" : "success");
    } catch (e) { toast(String(e), "error"); }
    if (!root.isConnected) return;
    setBusy(false);
    tab = "results";
    paintBody();
    refreshHeader();
  }

  async function scan(mode, paths, elevated) {
    if (busy) return;
    if (elevated === undefined) elevated = !!root.querySelector("#av-admin")?.checked;
    const allFiles = !!root.querySelector("#av-allfiles")?.checked;
    lastScan = { mode, paths: paths || null, allFiles };
    if (elevated) toast("Подтвердите запрос Windows (UAC), и проверка пойдёт с правами администратора.", "success");
    const mine = { t0: Date.now(), scan: lastScan, job: call("av_scan", { mode, paths: paths || null, elevated, allFiles }) };
    running = mine;
    const drop = () => { if (running === mine) running = null; };
    mine.job.then(drop, drop);
    await follow();
  }

  function summaryHtml(r) {
    const c = r.coverage;
    const all = c ? Math.max(1, c.total_files || c.files) : 1;
    const share = c ? Math.max(1.5, 100 * c.files / all) : 0;
    return `<div class="av-res" data-s="${r.detections.length ? "bad" : "ok"}">
      <div><b>${r.detections.length ? `Найдено угроз: ${num(r.detections.length)}` : r.cancelled ? "Проверка остановлена" : "Угроз не найдено"}</b><span>Проверено ${num(r.scanned)} за ${fmtDur(r.seconds)}</span></div>
      ${c ? `<div class="av-share"><i style="width:${share.toFixed(1)}%"></i></div><p>${num(c.files)} ${plural(c.files, "файл", "файла", "файлов")} сверено с базой.${all > c.files ? ` Остальные ${num(all - c.files)}: картинки, видео и данные программ, сами они вирус не запустят.` : ""}</p>` : ""}</div>`;
  }

  function detectionRow(d, i) {
    const [sevText, sevColor] = SEV[d.severity] || SEV.low;
    const actions = [];
    if ((d.kind === "file" || d.kind === "process" || d.kind === "autorun") && d.path) actions.push(`<button class="btn danger" data-act="quarantine" data-i="${i}">В карантин</button>`);
    if (d.kind === "process" && d.pid && !d.path) actions.push(`<button class="btn danger" data-act="kill" data-i="${i}">Завершить процесс</button>`);
    if (d.kind === "connection" && d.pid) actions.push(`<button class="btn danger" data-act="kill" data-i="${i}">Завершить процесс</button>`);
    if (d.kind === "autorun" && d.extra && d.extra.value) actions.push(`<button class="btn" data-act="autorun" data-i="${i}">Убрать из автозапуска</button>`);
    if (d.kind === "defender-exclusion") actions.push(`<button class="btn danger" data-act="defex" data-i="${i}">Убрать исключение</button>`);
    actions.push(`<button class="btn" data-act="exclude" data-i="${i}">Исключить</button>`);
    return `
      <div class="bc-chat av-row" data-row="${i}">
        <div class="u-row-base">
          <span class="av-sev" style="--c:${sevColor}">${sevText}</span>
          <b class="u-flex1-200">${esc(d.title)}</b>
          <span class="bc-hint u-m0">${esc(KIND_LABEL[d.kind] || d.kind)}${d.pid ? ` · PID ${d.pid}` : ""}</span>
        </div>
        <div class="bc-hint u-mt4">${esc(d.detail)}</div>
        ${d.path ? `<div class="av-path">${esc(d.path)}</div>` : ""}
        <div class="u-row-wrap-8">${actions.join("")}</div>
      </div>`;
  }

  async function onAction(btn) {
    const d = report.detections[Number(btn.dataset.i)];
    const act = btn.dataset.act;
    btn.disabled = true;
    try {
      if (act === "quarantine") {
        if (!await askConfirm(`Отправить в карантин?\n\n${d.path}\n\nЕсли файл запущен, процесс будет завершён. Из карантина файл можно восстановить.`)) { btn.disabled = false; return; }
        await call("av_quarantine", { path: d.path, pid: d.pid || null, label: (d.extra && d.extra.label) || d.title });
        toast("Файл в карантине.", "success");
      } else if (act === "kill") {
        if (!await askConfirm(`Завершить процесс (PID ${d.pid})?`)) { btn.disabled = false; return; }
        await call("av_kill", { pid: d.pid });
        toast("Процесс завершён.", "success");
      } else if (act === "autorun") {
        await call("av_remove_autorun", { hive: d.extra.hive, value: d.extra.value });
        toast("Запись автозапуска убрана.", "success");
      } else if (act === "defex") {
        await call("av_remove_defender_exclusion", { path: d.extra.exclusion });
        toast("Исключение Защитника убрано.", "success");
      } else if (act === "exclude") {
        if (!await askConfirm("Исключить из проверок? Этот файл больше не будет считаться угрозой.")) { btn.disabled = false; return; }
        await call("av_exclude", { path: d.path || null, sha256: d.sha256 || null });
        toast("Добавлено в исключения.", "success");
      }
      report.detections.splice(Number(btn.dataset.i), 1);
      paintBody();
      refreshHeader();
    } catch (e) { toast(String(e), "error"); btn.disabled = false; }
  }


  async function paintBody() {
    const host = root.querySelector("#av-body");
    root.querySelectorAll("[data-av-tab]").forEach(b => b.classList.toggle("on", b.dataset.avTab === tab));
    if (tab === "results") {
      if (!report) { host.innerHTML = `<div class="no-assignee">${busy ? `${glyph("check")} Проверяю, результат появится здесь` : (st0 => st0 && st0.finished ? `Подробности прошлой проверки${st0.found ? ` (найдено: ${st0.found})` : ""} не сохраняются после перезапуска. Запустите проверку ещё раз, чтобы увидеть результаты.` : "Запустите проверку, и результаты появятся здесь.")(lastScanInfo)}</div>`; return; }
      host.innerHTML = `
        ${summaryHtml(report)}
        ${report.coverage && report.coverage.denied_dirs > 0 && !report.coverage.elevated ? `<div class="bc-warn u-mb10">Закрытых системой папок: <b>${report.coverage.denied_dirs}</b>. Обычно пользователю они недоступны, поэтому их содержимое не проверено.
          <div class="u-mt8"><button class="btn primary" id="av-rescan-admin">Проверить с правами администратора</button></div></div>` : ""}
        ${report.coverage && report.coverage.elevated ? `<div class="bc-hint u-mb8">Проверка выполнена <b>с правами администратора</b>.${report.coverage.denied_dirs ? ` Всё равно закрыто: ${report.coverage.denied_dirs} папок (служебные папки, которые защищает сама система). Для них запустите проверку Защитником Windows (он работает от имени системы).` : ""}</div>` : ""}
        ${report.coverage ? `<details class="av-cover"><summary>Что именно проверено</summary>
          <div class="bc-hint u-my6">Просмотрено файлов: <b>${(report.coverage.total_files || report.coverage.files).toLocaleString("ru-RU")}</b>, из них проверено по базе: <b>${report.coverage.files.toLocaleString("ru-RU")}</b>.
            Процессов: <b>${report.coverage.processes}</b> · папок: <b>${report.coverage.folders.toLocaleString("ru-RU")}</b>.<br>
            Не проверялось: файлов других типов (картинки, видео, текст, данные программ) <b>${(report.coverage.skipped_type || 0).toLocaleString("ru-RU")}</b>${report.coverage.all_files ? "" : " (вредоносный код они сами не запускают; чтобы проверить и их, включите «Все файлы», но это дольше)"}; файлов больше 300 МБ: ${report.coverage.skipped_large} (только по имени); папок без доступа: ${report.coverage.denied_dirs}.<br>
            Типы файлов: ${report.coverage.types.map(t => `.${esc(t)}`).join(" ")}. Проверяются также запущенные процессы, сетевые соединения, автозапуск и исключения Защитника.</div>
          <div class="av-path">${report.coverage.roots.map(esc).join("<br>")}</div>
          ${report.coverage.denied_list && report.coverage.denied_list.length ? `<div class="bc-hint" style="margin:8px 0 2px;">Недоступные папки${report.coverage.denied_dirs > report.coverage.denied_list.length ? ` (первые ${report.coverage.denied_list.length} из ${report.coverage.denied_dirs})` : ""}:</div><div class="av-path">${report.coverage.denied_list.map(esc).join("<br>")}</div>` : ""}
          ${report.mode === "quick" ? `<div class="bc-hint u-mt6">Быстрая проверка смотрит места, где оседают вирусы. Чтобы пройти все диски целиком, запустите «Полную проверку».</div>` : ""}
        </details>` : ""}
        ${report.detections.length ? report.detections.map(detectionRow).join("") : ""}`;
      host.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => onAction(b)));
      host.querySelector("#av-rescan-admin")?.addEventListener("click", () => scan(lastScan.mode, lastScan.paths, true));
    } else if (tab === "quarantine") {
      const items = await call("av_quarantine_list").catch(() => []);
      host.innerHTML = items.length ? `<p class="bc-hint">Файлы в карантине не запускаются. «Восстановить» вернёт файл на место, «Удалить» сотрёт навсегда.</p>` + items.map(q => `
        <div class="bc-chat av-row">
          <div class="u-row-base"><b class="u-flex1-200">${esc(q.name)}</b><span class="bc-hint u-m0">${esc(q.label || "")} · ${fmtSize(q.size)} · ${fmtDate(q.at)}</span></div>
          <div class="av-path">${esc(q.original)}</div>
          <div class="u-row-wrap-8">
            <button class="btn" data-q="restore" data-id="${esc(q.id)}">Восстановить</button>
            <button class="btn" data-q="restore-ex" data-id="${esc(q.id)}">Восстановить и исключить</button>
            <button class="btn danger" data-q="delete" data-id="${esc(q.id)}">Удалить навсегда</button>
          </div></div>`).join("") : `<div class="no-assignee">Карантин пуст.</div>`;
      host.querySelectorAll("[data-q]").forEach(b => b.addEventListener("click", async () => {
        const id = b.dataset.id, kind = b.dataset.q;
        try {
          if (kind === "delete") { if (!await askConfirm("Удалить файл навсегда? Вернуть его будет нельзя.")) return; await call("av_quarantine_delete", { id }); toast("Удалено.", "success"); }
          else { if (!await askConfirm("Вернуть файл на прежнее место? Он снова сможет запускаться.")) return; await call("av_quarantine_restore", { id, exclude: kind === "restore-ex" }); toast("Файл восстановлен.", "success"); }
          paintBody(); refreshHeader();
        } catch (e) { toast(String(e), "error"); }
      }));
    } else if (tab === "history") {
      const list = await call("av_history").catch(() => []);
      host.innerHTML = list.length ? list.map(h => `
        <div class="av-ev" data-k="${esc(h.kind)}"><svg viewBox="0 0 24 24" aria-hidden="true">${EVENT[h.kind] || EVENT.scan}</svg>
          <div><b>${esc(h.title)}</b>${h.detail ? `<p>${esc(h.detail)}</p>` : ""}</div><time>${fmtDate(h.at)}</time></div>`).join("") : `<div class="no-assignee">История пуста. Здесь появятся проверки, карантин и срабатывания защиты.</div>`;
    } else if (tab === "behavior") {
      const [st, alerts] = await Promise.all([call("bh_status").catch(() => null), call("bh_alerts").catch(() => [])]);
      const badge = root.querySelector('[data-av-tab="behavior"] small');
      if (badge) badge.textContent = alerts.length || "";
      host.innerHTML = `
        <div class="bc-chat">
          <label class="bc-feature"><input type="checkbox" id="bh-on" ${st && st.enabled ? "checked" : ""}><span><b>Поведенческая защита:</b> следит за запущенными программами, пока работает приложение</span></label>
          <p class="bc-hint u-mt6">Предупреждает о майнерах (долгая нагрузка у программы без подписи, соединения на порты пулов), запуске неподписанных программ из временных папок, приёмах вирусов (PowerShell с загрузкой из сети, certutil, mshta), вредоносных документах, новых записях автозапуска и признаках шифровальщика.
            Ничего не блокирует сама: решение за вами. ${st && st.running ? "Сейчас работает." : "Сейчас выключена."}</p>
        </div>
        ${alerts.length ? `<div style="display:flex; justify-content:flex-end; margin:8px 0;"><button class="btn" id="bh-clear">Очистить список</button></div>` + alerts.map((a, i) => {
          const [sevText, sevColor] = a.severity === "critical" ? ["Критично", "var(--s-stop)"] : (SEV[a.severity] || SEV.low);
          return `<div class="bc-chat av-row">
            <div class="u-row-base"><span class="av-sev" style="--c:${sevColor}">${sevText}</span><b class="u-flex1-200">${esc(a.title)}</b><span class="bc-hint u-m0">${fmtDate(a.at)}${a.pid ? ` · PID ${a.pid}` : ""}</span></div>
            <div class="bc-hint u-mt4">${esc(a.detail)}</div>
            ${a.path ? `<div class="av-path">${esc(a.path)}</div>` : ""}
            <div class="u-row-wrap-8">
              ${a.pid ? `<button class="btn danger" data-bh="kill" data-i="${i}">Завершить процесс</button>` : ""}
              ${a.path && a.rule !== "ransomware" ? `<button class="btn" data-bh="quarantine" data-i="${i}">В карантин</button>` : ""}
              ${(a.path || a.name) && a.rule !== "ransomware" ? `<button class="btn" data-bh="trust" data-i="${i}">Доверять</button>` : ""}
              <button class="btn" data-bh="dismiss" data-i="${i}">Скрыть</button>
            </div></div>`;
        }).join("") : `<div class="av-clean u-mt10">Подозрительного поведения не замечено</div>`}
        ${st && st.trusted && st.trusted.length ? `<h4 style="margin:16px 0 6px;">Доверенные</h4>` + st.trusted.map(t => `<div class="bc-chat av-row u-row"><span class="av-path u-flex1-m0">${esc(t)}</span><button class="btn" data-bh-untrust="${esc(t)}">Убрать</button></div>`).join("") : ""}`;
      host.querySelector("#bh-on").addEventListener("change", async e => { await call("bh_set_enabled", { enabled: e.target.checked }); setTimeout(paintBody, 400); });
      host.querySelector("#bh-clear")?.addEventListener("click", async () => { await call("bh_dismiss", { id: null }); paintBody(); });
      host.querySelectorAll("[data-bh-untrust]").forEach(b => b.addEventListener("click", async () => { await call("bh_untrust", { value: b.dataset.bhUntrust }); paintBody(); }));
      host.querySelectorAll("[data-bh]").forEach(b => b.addEventListener("click", async () => {
        const a = alerts[Number(b.dataset.i)];
        try {
          if (b.dataset.bh === "kill") { if (!await askConfirm(`Завершить процесс «${a.name}» (PID ${a.pid})?`)) return; await call("av_kill", { pid: a.pid }); toast("Процесс завершён.", "success"); }
          else if (b.dataset.bh === "quarantine") { if (!await askConfirm(`Отправить в карантин?

${a.path}`)) return; await call("av_quarantine", { path: a.path, pid: a.pid || null, label: a.title }); toast("Файл в карантине.", "success"); }
          else if (b.dataset.bh === "trust") { if (!await askConfirm("Доверять этой программе? Поведенческая защита перестанет следить за ней.")) return; await call("bh_trust", { path: a.path || null, name: a.name || null }); toast("Добавлено в доверенные.", "success"); }
          await call("bh_dismiss", { id: a.id });
          paintBody(); refreshHeader();
        } catch (e) { toast(String(e), "error"); }
      }));
    } else {
      const ex = await call("av_exclusions").catch(() => ({ paths: [], hashes: [] }));
      const all = [...ex.paths.map(v => ["Путь", v]), ...ex.hashes.map(v => ["Хеш", v])];
      host.innerHTML = all.length ? `<p class="bc-hint">Из исключений проверка файлы не считает угрозой. Уберите запись, чтобы они снова проверялись.</p>` + all.map(([k, v]) => `
        <div class="bc-chat av-row u-row"><span class="bc-hint" style="margin:0; width:44px;">${k}</span><span class="av-path u-flex1-m0">${esc(v)}</span><button class="btn" data-ex="${esc(v)}">Убрать</button></div>`).join("") : `<div class="no-assignee">Исключений нет.</div>`;
      host.querySelectorAll("[data-ex]").forEach(b => b.addEventListener("click", async () => { await call("av_exclusion_remove", { value: b.dataset.ex }); paintBody(); }));
    }
  }

  root.innerHTML = `
    ${heroHtml()}
    <div class="av-actions" id="av-actions">
      <button class="btn primary av-go" data-av-scan="quick">Проверить</button>
      <div class="seg-toggle" role="group" aria-label="Тип проверки">
        <button type="button" class="seg-btn active" data-av-mode="quick" title="Места, где оседают вирусы: загрузки, AppData, Temp, автозагрузка">Быстрая</button>
        <button type="button" class="seg-btn" data-av-mode="full" title="Все диски целиком">Полная</button>
        <button type="button" class="seg-btn" data-av-mode="custom" title="Выбрать папку">Папка…</button>
      </div>
      <label class="bc-feature u-ml6" title="По умолчанию проверяются программы, скрипты, документы с макросами, архивы и ярлыки. Со всеми файлами проверка идёт заметно дольше."><input type="checkbox" id="av-allfiles"><span>Все файлы</span></label>
      <label class="bc-feature u-ml6" title="Откроет папки, закрытые обычному пользователю: чужие профили, служебные каталоги системы. Windows спросит подтверждение (UAC)."><input type="checkbox" id="av-admin"><span>С правами администратора</span></label>
    </div>
    <h4 class="av-h">Защита</h4>
    <div id="av-prot" class="av-prot"></div>
    <h4 class="av-h">Состояние</h4>
    <div id="av-head" class="av-head"><div class="no-assignee">Загружаю…</div></div>
    <div class="av-tabs">
      <button class="av-tab on" data-av-tab="results">Результаты</button>
      <button class="av-tab" data-av-tab="quarantine">Карантин <small></small></button>
      <button class="av-tab" data-av-tab="behavior">Поведение <small></small></button>
      <button class="av-tab" data-av-tab="history">История</button>
      <button class="av-tab" data-av-tab="exclusions">Исключения</button>
    </div>
    <div id="av-body"></div>
`;

  radar = makeRadar(root);
  root.querySelector(".av-calm .av-actions").replaceWith(root.querySelector("#av-actions"));
  let mode = "quick";
  root.querySelectorAll("[data-av-mode]").forEach(b => b.addEventListener("click", () => {
    mode = b.dataset.avMode;
    root.querySelectorAll("[data-av-mode]").forEach(x => x.classList.toggle("active", x === b));
    const go = root.querySelector(".av-go");
    go.textContent = mode === "full" ? "Полная проверка" : (mode === "custom" ? "Выбрать папку и проверить" : "Проверить");
  }));
  root.querySelector(".av-go").addEventListener("click", async () => {
    if (mode === "full" && !await askConfirm("Полная проверка просматривает все диски, это может занять от нескольких минут до часа. Продолжить?")) return;
    if (mode === "custom") {
      const dir = await pickOutputDir();
      if (!dir) return;
      scan("custom", [dir]);
    } else scan(mode);
  });
  root.querySelector("#av-stop").addEventListener("click", () => { call("av_cancel"); });
  root.querySelectorAll("[data-av-tab]").forEach(b => b.addEventListener("click", () => { tab = b.dataset.avTab; paintBody(); }));

  try {
    unlisten = await listen("av-progress", ev => {
      if (busy) radar.progress(ev.payload || {});
    });
  } catch (_) { }
  new MutationObserver((_m, obs) => { if (!root.isConnected) { if (unlisten) unlisten(); obs.disconnect(); } }).observe(document.body, { childList: true, subtree: true });

  if (running) { lastScan = running.scan; follow(); }
  else paintBody();
  refreshHeader();
}
