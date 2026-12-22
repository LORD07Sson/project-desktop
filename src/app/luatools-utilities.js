import { invoke, openExternal } from "./tauri.js";
import { toast } from "./api.js";
import { ltDlcGenerateUrl, ltIsLoggedIn, ltUsage } from "./luatools-api.js";
import { errMsg, esc, withBusy, confirmAction } from "./luatools-ui.js";

export function catalogizeUtilities(el) {
  const grid = el.querySelector(".lt-tools-grid");
  if (!grid) return;
  grid.classList.add("lt-catalog");
  for (const card of [...grid.querySelectorAll(":scope > .lt-tool-card")]) {
    const det = document.createElement("details");
    det.className = "lt-tool-card lt-cat-item";
    const sum = document.createElement("summary");
    const h = card.querySelector(":scope > h3");
    const d = card.querySelector(":scope > p.lt-muted");
    sum.innerHTML = `<span class="lt-cat-name">${h ? h.innerHTML : ""}</span>${d ? `<span class="lt-cat-desc">${d.innerHTML}</span>` : ""}<span class="lt-cat-chev">›</span>`;
    h?.remove(); d?.remove();
    det.appendChild(sum);
    const body = document.createElement("div");
    body.className = "lt-cat-body";
    while (card.firstChild) body.appendChild(card.firstChild);
    det.appendChild(body);
    card.replaceWith(det);
  }
}

export function renderUtilities(el, opts = {}) {
  const { ltConfig = {}, gameName = id => String(id), ensureNames = async () => {}, cachedDownload } = opts;
  el.innerHTML = `<h3 class="lt-utils-title">Утилиты</h3>
    <div class="lt-tools-grid">
      <div class="lt-tool-card"><h3>🎮 DLC Генератор</h3><p class="lt-muted">Генерация DLC-записей</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-dlc-appid" placeholder="AppID"><button class="lt-btn lt-btn-primary" id="lt-dlc-gen">Сгенерировать</button></div>
        <div id="lt-dlc-result"></div>
      </div>
      <div class="lt-tool-card"><h3>📊 Лимиты API</h3><p class="lt-muted">Использование за сегодня</p><div id="lt-usage-info" class="lt-loading">Загружаю…</div></div>
      <div class="lt-tool-card"><h3>📦 Варианты / Пресеты</h3><p class="lt-muted">Сохранённые lua-конфигурации</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-var-appid" placeholder="AppID"><button class="lt-btn" id="lt-var-list">Показать</button></div>
        <div id="lt-var-result"></div>
      </div>
      <div class="lt-tool-card"><h3>⬇ DepotDownloaderMod</h3><p class="lt-muted">Прямая скачка депо без Steam</p>
        <div id="lt-ddm-info" class="lt-loading">Проверяю…</div>
        <div class="lt-tool-form u-mt8">
          <input type="text" class="lt-input" id="lt-ddm-appid" placeholder="AppID"><input type="text" class="lt-input" id="lt-ddm-depot" placeholder="DepotID">
        </div>
        <div class="lt-tool-form"><button class="lt-btn" id="lt-ddm-install">Установить/Обновить</button><button class="lt-btn lt-btn-primary" id="lt-ddm-run">Скачать</button></div>
        <pre id="lt-ddm-out" class="lt-muted u-logbox"></pre>
      </div>
      <div class="lt-tool-card"><h3>🔑 Hubcap</h3><p class="lt-muted">Альтернативный источник манифестов</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-hubcap-key" placeholder="API-ключ"><button class="lt-btn" id="lt-hubcap-save">Сохранить</button></div>
        <div id="lt-hubcap-status"></div>
      </div>
      <div class="lt-tool-card"><h3>🎮 KerneLua</h3><p class="lt-muted">kernelos.org — источник через Discord</p>
        <div id="lt-kernelua-status">${ltConfig.kernelua_token ? '<span class="lt-ok">Подключено</span>' : '<span class="lt-muted">Не авторизован</span>'}</div>
        <div class="lt-tool-form u-mt8">
          <button class="lt-btn lt-btn-sm" id="lt-kernelua-open">Открыть сайт</button>
          <input type="text" class="lt-input u-flex1" id="lt-kernelua-token" placeholder="Токен (из localStorage)">
          <button class="lt-btn" id="lt-kernelua-save">Сохранить</button>
        </div>
        <p class="lt-muted" style="font-size:.7rem;margin-top:4px">Авторизуйтесь на сайте → DevTools (F12) → Console → <code>localStorage.getItem('kernelua_token')</code></p>
      </div>
      <div class="lt-tool-card"><h3>🌐 DNS-over-HTTPS</h3><p class="lt-muted">Обход блокировок через 1.1.1.1</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-doh-host" value="lua.tools"><button class="lt-btn" id="lt-doh-resolve">Проверить</button></div>
        <div id="lt-doh-result"></div>
      </div>
      <div class="lt-tool-card"><h3>🔓 Steamless</h3><p class="lt-muted">Снятие SteamStub DRM с exe</p>
        <div id="lt-steamless-status" class="lt-loading">Проверяю…</div>
        <div class="lt-tool-form u-mt8">
          <input type="text" class="lt-input u-mw110" id="lt-steamless-appid" placeholder="AppID">
          <button class="lt-btn" id="lt-steamless-find">Найти exe</button>
        </div>
        <div class="lt-tool-form">
          <input type="text" class="lt-input" id="lt-steamless-exe" placeholder="Путь к .exe игры" list="lt-steamless-exes">
          <datalist id="lt-steamless-exes"></datalist>
        </div>
        <div class="lt-tool-form">
          <button class="lt-btn" id="lt-steamless-install-btn">Установить / Обновить</button>
          <button class="lt-btn lt-btn-primary" id="lt-steamless-run-btn">Снять DRM</button>
        </div>
        <pre id="lt-steamless-out" class="lt-muted u-logbox"></pre>
      </div>
      <div class="lt-tool-card"><h3>🧩 SteamAutoCrack</h3><p class="lt-muted">Эмулятор Steam API (Goldberg) для запуска без Steam. Скачивается с GitHub в папку приложения.</p>
        <div id="lt-sac-status" class="lt-muted">—</div>
        <div class="lt-tool-form"><button class="lt-btn lt-btn-primary" id="lt-sac-run">Запустить</button></div>
      </div>
    </div>`;
  catalogizeUtilities(el);

  el.querySelector("#lt-dlc-gen").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = el.querySelector("#lt-dlc-appid").value.trim();
    const aid = parseInt(appId, 10);
    const r = el.querySelector("#lt-dlc-result");
    if (!/^\d+$/.test(appId) || !aid) { r.innerHTML = '<span class="lt-warn">Введите числовой AppID</span>'; return; }
    r.innerHTML = '<div class="lt-loading">Генерирую…</div>';
    try {
      const url = ltDlcGenerateUrl(appId, appId, "");
      await ensureNames([aid]);
      const filePath = await cachedDownload(`dlc:${aid}`, url, `${gameName(aid)} · DLC`);
      await invoke("lt_install_file", { path: filePath, appId: aid, autoUpdate: false });
      r.innerHTML = '<span class="lt-ok">DLC установлены</span>';
    } catch (err) { r.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  el.querySelector("#lt-var-list").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const rawId = el.querySelector("#lt-var-appid").value.trim(); if (!rawId) return;
    const aid = parseInt(rawId, 10); if (!Number.isFinite(aid)) return;
    const r = el.querySelector("#lt-var-result");
    try {
      const variants = await invoke("lt_list_variants", { appId: aid });
      if (!variants.length) { r.innerHTML = '<div class="lt-empty">Нет сохранённых вариантов</div>'; return; }
      r.replaceChildren();
      for (const v of variants) {
        const row = document.createElement("div");
        row.className = "lt-var-row";
        row.innerHTML = `<span><strong></strong> · ${v.depot_count} депо, ${v.dlc_count} DLC${v.is_pinned ? ' 📌' : ''}</span><span class="lt-muted"></span><button class="lt-btn lt-btn-sm lt-var-load">Загрузить</button><button class="lt-btn lt-btn-sm lt-btn-danger lt-var-del">✕</button>`;
        row.querySelector("strong").textContent = v.name;
        row.querySelector(".lt-muted").textContent = v.hash;
        row.querySelector(".lt-var-load").addEventListener("click", e => withBusy(e.currentTarget, async () => {
          try { await invoke("lt_load_variant", { appId: aid, name: v.name }); toast(`Вариант «${v.name}» загружен`, "ok"); }
          catch (err) { toast(errMsg(err), "error"); }
        }));
        row.querySelector(".lt-var-del").addEventListener("click", e => withBusy(e.currentTarget, async () => {
          if (!await confirmAction(`Удалить вариант «${v.name}»?`)) return;
          try { await invoke("lt_delete_variant", { appId: aid, name: v.name }); toast("Удалён", "ok"); el.querySelector("#lt-var-list").click(); }
          catch (err) { toast(errMsg(err), "error"); }
        }));
        r.appendChild(row);
      }
    } catch (err) { r.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  if (ltIsLoggedIn()) ltUsage().then(usage => {
    const u = el.querySelector("#lt-usage-info");
    if (!u) return;
    if (usage) { u.innerHTML = `<div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${Math.min(100, usage.used / usage.limit * 100)}%"></div></div><span>${usage.used} / ${usage.limit}</span>`; }
    else { u.innerHTML = '<span class="lt-muted">Нет данных</span>'; }
  });
  else { el.querySelector("#lt-usage-info").innerHTML = '<span class="lt-warn">Войдите</span>'; }

  invoke("lt_depot_downloader_info").then(info => {
    const e = el.querySelector("#lt-ddm-info"); if (!e) return;
    e.innerHTML = info.installed ? `<span class="lt-ok">Установлен</span> · <span class="lt-muted">${esc(info.exe_path || '')}</span>` : '<span class="lt-warn">Не установлен</span>';
    if (info.latest_tag) e.innerHTML += ` · Последняя: <strong>${esc(info.latest_tag)}</strong>`;
  }).catch(e => { const r = el.querySelector("#lt-ddm-info"); if (r) r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; });
  el.querySelector("#lt-ddm-install")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try { toast("Скачиваю DepotDownloaderMod…", "info"); const path = await invoke("lt_depot_downloader_install"); toast("Установлено: " + path, "ok"); renderUtilities(el, opts); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-ddm-run")?.addEventListener("click", async () => {
    const appId = el.querySelector("#lt-ddm-appid").value.trim();
    const depot = el.querySelector("#lt-ddm-depot").value.trim();
    if (!/^\d+$/.test(appId) || !/^\d+$/.test(depot)) { toast("Укажите числовые AppID и DepotID", "warn"); return; }
    const out = el.querySelector("#lt-ddm-out"); out.textContent = "Скачиваю… (может занять долго)";
    await withBusy(el.querySelector("#lt-ddm-run"), async () => {
      try {
        out.textContent = await invoke("lt_depot_downloader_run", { appId: Number(appId), depotId: Number(depot) });
      } catch (e) { out.textContent = errMsg(e); }
    });
  });

  invoke("lt_config_get").then(cfg => {
    const existing = cfg?.hubcap_key; if (existing) el.querySelector("#lt-hubcap-key").value = existing;
  }).catch(() => {});
  el.querySelector("#lt-hubcap-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const key = el.querySelector("#lt-hubcap-key").value.trim();
    const s = el.querySelector("#lt-hubcap-status"); s.innerHTML = '<div class="lt-loading">Проверяю ключ…</div>';
    try {
      const res = await invoke("lt_hubcap_validate", { apiKey: key });
      await invoke("lt_config_set", { key: "hubcap_key", value: key });
      ltConfig.hubcap_key = key;
      const used = res?.daily_usage ?? res?.usage ?? res?.used;
      const limit = res?.daily_limit ?? res?.limit;
      const expRaw = res?.api_key_expires_at ?? res?.expires_at ?? res?.expiry;
      const exp = expRaw ? (isNaN(Date.parse(expRaw)) ? expRaw : new Date(expRaw).toLocaleDateString()) : null;
      const extra = [
        used != null && limit ? `сегодня ${esc(used)} / ${esc(limit)}` : "",
        exp ? `до ${esc(exp)}` : "",
      ].filter(Boolean).join(" · ");
      s.innerHTML = `<span class="lt-ok">✅ Ключ принят${extra ? ` · ${extra}` : ""}</span>`;
    } catch (err) { s.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  if (ltConfig.kernelua_token) {
    const inp = el.querySelector("#lt-kernelua-token");
    if (inp) inp.value = ltConfig.kernelua_token;
  }
  el.querySelector("#lt-kernelua-open")?.addEventListener("click", () => {
    openExternal("https://kernelos.org/games/");
  });
  el.querySelector("#lt-kernelua-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const token = el.querySelector("#lt-kernelua-token").value.trim();
    const s = el.querySelector("#lt-kernelua-status");
    if (!token) { s.innerHTML = '<span class="lt-error">Введите токен</span>'; return; }
    s.innerHTML = '<div class="lt-loading">Проверяю…</div>';
    try {
      await invoke("lt_kernelua_validate", { token });
      await invoke("lt_config_set", { key: "kernelua_token", value: token });
      ltConfig.kernelua_token = token;
      s.innerHTML = '<span class="lt-ok">Токен принят</span>';
      toast("KerneLua подключён", "ok");
    } catch (err) { s.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  el.querySelector("#lt-doh-resolve")?.addEventListener("click", async () => {
    const host = el.querySelector("#lt-doh-host").value.trim(); if (!host) return;
    const r = el.querySelector("#lt-doh-result"); r.innerHTML = '<div class="lt-loading">…</div>';
    try { const ips = await invoke("lt_doh_resolve", { host }); r.innerHTML = ips.length ? ips.map(ip => `<code>${esc(ip)}</code>`).join(" ") : '<span class="lt-muted">Нет ответа</span>'; }
    catch (e) { r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  invoke("lt_tool_info", { tool: "steamautocrack" }).then(i => {
    const s = el.querySelector("#lt-sac-status");
    if (s) s.textContent = i.installed ? `Установлено · ${i.version || "?"}` : "Не установлено, скачается при запуске (~37 МБ)";
  }).catch(() => {});
  el.querySelector("#lt-sac-run")?.addEventListener("click", e => withBusy(e.currentTarget, () => launchTool("steamautocrack", "SteamAutoCrack")));
  el.querySelector("#lt-steamless-find")?.addEventListener("click", async () => {
    const aid = parseInt(el.querySelector("#lt-steamless-appid").value, 10);
    if (!aid) { toast("Введите AppID", "warn"); return; }
    try {
      const exes = await invoke("lt_find_game_exes", { appId: aid });
      if (!exes.length) { toast("Exe не найден", "warn"); return; }
      el.querySelector("#lt-steamless-exe").value = exes[0];
      el.querySelector("#lt-steamless-exes").innerHTML = exes.map(x => `<option value="${esc(x)}"></option>`).join("");
    } catch (err) { toast(errMsg(err), "error"); }
  });
  invoke("lt_steamless_info").then(info => {
    const s = el.querySelector("#lt-steamless-status");
    if (s) s.innerHTML = info.installed ? `<span class="lt-ok">Установлено${info.version ? ` · ${esc(info.version)}` : ''}</span>` : '<span class="lt-muted">Не установлено</span>';
  }).catch(() => { const s = el.querySelector("#lt-steamless-status"); if (s) s.textContent = "—"; });

  el.querySelector("#lt-steamless-install-btn")?.addEventListener("click", async () => {
    const s = el.querySelector("#lt-steamless-status"); s.innerHTML = '<div class="lt-loading">Скачиваю…</div>';
    try { const v = await invoke("lt_steamless_install"); s.innerHTML = `<span class="lt-ok">Установлено · ${esc(v)}</span>`; toast("Steamless установлен", "ok"); }
    catch (e) { s.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  el.querySelector("#lt-steamless-run-btn")?.addEventListener("click", async () => {
    const exe = el.querySelector("#lt-steamless-exe").value.trim();
    if (!exe) { toast("Укажите путь к exe", "warn"); return; }
    const out = el.querySelector("#lt-steamless-out"); out.textContent = "Обрабатываю…";
    try { const r = await invoke("lt_steamless_run", { exePath: exe }); out.textContent = r; toast("DRM снят", "ok"); }
    catch (e) { out.textContent = String(e); toast("Ошибка Steamless", "error"); }
  });
}

export async function launchTool(tool, label) {
  try {
    const info = await invoke("lt_tool_info", { tool });
    let latest = null;
    try { latest = await invoke("lt_tool_latest", { tool }); } catch { }
    if (!info.installed || (latest && info.version && latest !== info.version)) {
      toast(`${info.installed ? "Обновляю" : "Скачиваю"} ${label}${latest ? ` ${latest}` : ""}…`, "info");
      await invoke("lt_tool_install", { tool });
    }
    await invoke("lt_tool_launch", { tool });
    toast(`${label} запущен`, "ok");
  } catch (e) { toast(`${label}: ${errMsg(e)}`, "error"); }
}

