const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const lvl = s => (s === "ok" ? "ok" : s === "warn" ? "warn" : "bad");

const row = (a, b, cls = "") => `<div class="pd-tool"><span>${esc(a)}</span><i class="${cls}">${esc(b)}</i></div>`;

const note = (text, cls = "") => (text ? `<div class="pd-note${cls ? ` ${cls}` : ""}">${esc(text)}</div>` : "");

function diagNote(obj) {
  if (!obj) return "";
  if (obj.level && obj.level !== "ok") {
    const err = obj.last_error && !String(obj.diagnosis || "").includes(obj.last_error) ? ` (${obj.last_error})` : "";
    return note(`${obj.diagnosis || ""}${err}`, lvl(obj.level));
  }
  if (obj.fails && obj.last_error) return note(`Последний сбой: ${obj.last_error}`, "warn");
  return "";
}

export function renderNetSections(net, ago) {
  if (!net) return "";
  const hasConn = !!(net.checks || net.ip || net.server_ms != null || net.dns_ok != null || net.server_error);
  const parts = [];

  if (hasConn || net.dl || net.up) {
    const meta = [net.at ? ago(net.at) : "", net.checks ? `${net.checks} пров.` : ""].filter(Boolean).join(" · ");
    let body = "";
    if (hasConn) {
      body += row("Откуда", `${net.ip || "—"}${net.country ? ` · ${net.country}` : ""}`);
      const checks = net.checks || 0;
      const srvWarn = net.server_fail >= 3 && net.server_fail * 20 >= Math.max(1, checks);
      const srvVal = `${net.server_ok ? `доступен${net.server_ms != null ? ` · ${net.server_ms} мс` : ""}` : "нет связи"}${net.server_fail ? ` · сбоев ${net.server_fail}` : ""}`;
      body += row("Сервер", srvVal, !net.server_ok ? "bad" : srvWarn ? "warn" : "ok");
      if (!net.server_ok && net.server_error) body += note(net.server_error, "bad");
      const dnsWarn = net.dns_fail >= 3 && net.dns_fail * 20 >= Math.max(1, checks);
      const dnsVal = `${net.dns_ok === false ? "не отвечает" : net.dns_ok ? "работает" : "неизвестно"}${net.dns_provider ? ` · ${net.dns_provider}` : ""}${net.dns_ms != null ? ` · ${net.dns_ms} мс` : ""}${net.dns_fail ? ` · сбоев ${net.dns_fail}` : ""}`;
      body += row("DNS", dnsVal, net.dns_ok === false ? "bad" : dnsWarn ? "warn" : net.dns_ok ? "ok" : "");
    }
    if (net.dl) {
      const dl = net.dl;
      const dlVal = `${dl.median_mbit != null ? `${dl.median_mbit} Мбит/с` : "—"}${dl.last_mbit != null ? ` · посл. ${dl.last_mbit}` : ""} · замеров ${dl.samples}${dl.fails ? ` · обрывов ${dl.fails}` : ""}`;
      body += row("Скачивание", dlVal, lvl(dl.level)) + diagNote(dl);
    } else if (hasConn) {
      body += row("Скачивание", "замеров пока нет");
    }
    if (net.up) {
      const up = net.up;
      const upVal = `${up.median_mbit != null ? `${up.median_mbit} Мбит/с` : "—"}${up.last_mbit != null ? ` · посл. ${up.last_mbit}` : ""} · замеров ${up.samples}${up.fails ? ` · обрывов ${up.fails}` : ""}`;
      body += row("Загрузка", upVal, lvl(up.level)) + diagNote(up);
    }
    parts.push(`<h4>Связь${meta ? `<span class="pd-h4-meta">${esc(meta)}</span>` : ""}</h4>${body}`);
  }

  if (net.render) {
    const rd = net.render;
    const rdVal = `${rd.median_x != null ? `×${rd.median_x}` : "—"}${rd.encoder ? ` · ${rd.encoder}` : ""} · сборок ${rd.samples}${rd.fails ? ` · сбоев ${rd.fails}` : ""}`;
    parts.push(`<h4>Сборка</h4>${row("Рендер", rdVal, lvl(rd.level))}${diagNote(rd)}`);
  }

  return parts.join("");
}
