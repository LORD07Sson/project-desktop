#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.PROJECT_DEBUG_PORT || 9222);
const HOST = "127.0.0.1";

let ws = null;
let wsTarget = null;
let nextId = 1;
const pending = new Map();
const consoleLog = [];
const CONSOLE_MAX = 300;
const contexts = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const redact = text => String(text)
  .replace(/([?&](?:mtok|token|sig|hash|init_?data)=)[^&"'\s\\]+/gi, "$1…")
  .replace(/(\\?"(?:mtok|token|access_token|refresh_token|x-init-data)\\?"\s*:\s*\\?")[^"\\]+/gi, "$1…");

async function listTargets() {
  const res = await fetch(`http://${HOST}:${PORT}/json`);
  const all = await res.json();
  return all.filter(t => t.type === "page" && !String(t.url).startsWith("devtools://"));
}

async function connect(targetIndex = 0) {
  const targets = await listTargets();
  const target = targets[targetIndex];
  if (!target) throw new Error(`Нет окна №${targetIndex}. Запущена ли программа через scripts/debug-launch.ps1?`);
  if (ws && ws.readyState === 1 && wsTarget === target.id) return;
  if (ws) try { ws.close(); } catch (_) { }
  contexts.clear();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  wsTarget = target.id;
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("WebSocket CDP не открылся"));
  });
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method === "Runtime.consoleAPICalled") {
      const text = msg.params.args.map(a => a.value ?? a.description ?? "").join(" ");
      consoleLog.push(`[${msg.params.type}] ${text}`);
      if (consoleLog.length > CONSOLE_MAX) consoleLog.shift();
    } else if (msg.method === "Runtime.executionContextCreated") {
      const c = msg.params.context;
      if (c.auxData?.isDefault) contexts.set(c.auxData.frameId, c.id);
    } else if (msg.method === "Runtime.executionContextsCleared") {
      contexts.clear();
    } else if (msg.method === "Fetch.requestPaused") {
      onRequestPaused(msg.params).catch(e => {
        consoleLog.push(`[sandbox] ${e.message}`);
        cdp("Fetch.continueRequest", { requestId: msg.params.requestId }).catch(() => {});
      });
    } else if (msg.method === "Runtime.exceptionThrown") {
      consoleLog.push(`[exception] ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`);
    } else if (msg.method === "Log.entryAdded") {
      const e = msg.params.entry;
      consoleLog.push(`[${e.level}] ${e.text}${e.url ? " " + e.url : ""}`);
      if (consoleLog.length > CONSOLE_MAX) consoleLog.shift();
    } else if (msg.method?.startsWith("Network.")) {
      onNetwork(msg.method, msg.params);
    }
  };
  ws.onclose = () => { ws = null; for (const p of pending.values()) p.reject(new Error("Программа закрылась или перезапустилась")); pending.clear(); };
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Log.enable").catch(() => {});
  await cdp("Network.enable", { maxPostDataSize: 2000 }).catch(() => {});
  if (sandbox.on) await applySandbox();
  else if (dist.dir) await applyFetch();
}

const netLog = new Map();
const NET_MAX = 400;
function onNetwork(method, p) {
  if (method === "Network.requestWillBeSent") {
    if (/^(data|blob|devtools):/.test(p.request.url)) return;
    netLog.set(p.requestId, { id: p.requestId, t0: p.timestamp, at: new Date().toISOString().slice(11, 19),
      method: p.request.method, url: p.request.url, type: p.type, post: p.request.postData?.slice(0, 500) });
    if (netLog.size > NET_MAX) netLog.delete(netLog.keys().next().value);
    return;
  }
  const r = netLog.get(p.requestId);
  if (!r) return;
  if (method === "Network.responseReceived") { r.status = p.response.status; r.mime = p.response.mimeType; }
  else if (method === "Network.loadingFinished") { r.ms = Math.round((p.timestamp - r.t0) * 1000); r.bytes = p.encodedDataLength; }
  else if (method === "Network.loadingFailed") { r.ms = Math.round((p.timestamp - r.t0) * 1000); r.error = p.canceled ? "canceled" : p.errorText; }
}

function cdp(method, params = {}, timeout = 30000) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) return reject(new Error("CDP не подключён"));
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`CDP ${method}: таймаут`)); }, timeout);
  });
}

async function frameContext(frame) {
  if (!frame) return undefined;
  const page = await cdp("Runtime.evaluate", { expression: "globalThis" });
  const el = await cdp("Runtime.callFunctionOn", {
    objectId: page.result.objectId,
    functionDeclaration: "function (selector) { return document.querySelector(selector); }",
    arguments: [{ value: frame }],
  });
  if (!el.result.objectId) throw new Error("Фрейм не найден: " + frame);
  const { node } = await cdp("DOM.describeNode", { objectId: el.result.objectId });
  const id = contexts.get(node.frameId);
  if (id == null) throw new Error("Фрейм ещё не загрузился или это не iframe: " + frame);
  return id;
}

async function frameOffset(frame) {
  if (!frame) return { x: 0, y: 0 };
  return callInPage("function (selector) { const e = document.querySelector(selector), r = e.getBoundingClientRect(); return { x: r.x + e.clientLeft, y: r.y + e.clientTop }; }", frame);
}

async function evaluate(expression, frame) {
  const r = await cdp("Runtime.evaluate", { expression, contextId: await frameContext(frame), awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

const SNAPSHOT_FN = `function (root, maxText) {
  const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none" && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  document.querySelectorAll("[data-mcp-ref]").forEach(e => e.removeAttribute("data-mcp-ref"));
  const sel = 'button, a[href], input, select, textarea, [role=button], [role=tab], [role=switch], [role=checkbox], [data-open], [data-tab], [onclick], summary, label';
  const scope = root ? document.querySelector(root) : document;
  if (!scope) throw new Error("root не найден: " + root);
  const items = []; let n = 0;
  for (const el of scope.querySelectorAll(sel)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    const text = (el.innerText || el.value || el.placeholder || el.getAttribute("aria-label") || el.title || "").trim().replace(/\\s+/g, " ").slice(0, 80);
    el.setAttribute("data-mcp-ref", ++n);
    items.push({ ref: n, tag: el.tagName.toLowerCase(), type: el.type || undefined, text, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), disabled: el.disabled || undefined, checked: el.checked ?? undefined });
  }
  const textEl = root ? scope : document.querySelector("main, #app, body");
  const body = maxText === 0 ? undefined : (textEl.innerText || "").replace(/\\n{3,}/g, "\\n\\n").slice(0, maxText ?? 6000);
  return { title: document.title, url: location.href, viewport: [innerWidth, innerHeight], scrollY: Math.round(scrollY), elements: items, text: body };
}`;

const WAIT_FN = `async function (selector, text, gone, timeout) {
  const seen = () => {
    if (selector) { const el = document.querySelector(selector); return !!(el && el.getClientRects().length); }
    return (document.body.innerText || "").includes(text);
  };
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (seen() !== !!gone) return Date.now() - t0;
    await new Promise(r => setTimeout(r, 100));
  }
  return -1;
}`;

const INSPECT_FN = `function (selector, props, all) {
  const els = all ? [...document.querySelectorAll(selector)].slice(0, 20) : [document.querySelector(selector)].filter(Boolean);
  if (!els.length) throw new Error("Не найдено: " + selector);
  const def = ["display","position","width","height","margin","padding","gap","color","background-color","font-size","font-weight","line-height","border-radius","opacity","z-index","overflow","transform"];
  return els.map(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    const styles = {}; for (const p of (props && props.length ? props : def)) styles[p] = s.getPropertyValue(p);
    return { tag: el.tagName.toLowerCase(), id: el.id || undefined, cls: el.className?.baseVal ?? (el.className || undefined),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text: (el.innerText || "").trim().slice(0, 120) || undefined, styles,
      overflowing: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 || undefined };
  });
}`;

const RECT_FN = `function (selector, pad) {
  const el = document.querySelector(selector);
  if (!el || !el.getClientRects().length) return null;
  el.scrollIntoView({ block: "nearest" });
  const r = el.getBoundingClientRect();
  return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: r.height + pad * 2, scale: 1 };
}`;

async function callIn(frame, fnSource, ...args) {
  const g = await cdp("Runtime.evaluate", { expression: "globalThis", contextId: await frameContext(frame) });
  const r = await cdp("Runtime.callFunctionOn", {
    objectId: g.result.objectId,
    functionDeclaration: fnSource,
    arguments: args.map(value => ({ value })),
    awaitPromise: true,
    returnByValue: true,
  }, 65000);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
const callInPage = (fnSource, ...args) => callIn(null, fnSource, ...args);

const CENTER_FN = `function (ref, selector, text) {
  let el = null;
  if (ref != null) el = document.querySelector('[data-mcp-ref="' + Number(ref) + '"]');
  else if (selector) el = document.querySelector(selector);
  else {
    el = [...document.querySelectorAll("button, a, [role=button], [role=tab], summary, label, li, div, span")]
      .filter(e => (e.innerText || "").trim() === text && e.getBoundingClientRect().width > 0)
      .sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length)[0] || null;
  }
  if (!el || !el.getClientRects().length) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  const top = document.elementFromPoint(x, y);
  const covered = top && !el.contains(top) && !top.contains(el) ? top.tagName.toLowerCase() + (top.id ? "#" + top.id : "") + (typeof top.className === "string" && top.className ? "." + top.className.trim().split(/\\s+/).join(".") : "") : null;
  return { x, y, covered };
}`;

const AUDIT_FN = `function (root, limit) {
  const scope = root ? document.querySelector(root) : document.body;
  if (!scope) throw new Error("root не найден: " + root);
  const name = e => (e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\\s+/).slice(0, 3).join(".") : ""));
  const text = e => (e.innerText || e.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 50);
  const out = { overflow: [], covered: [], scrollbars: [], broken_images: [], tiny_text: [], offscreen: [] };
  const add = (k, v) => { if (out[k].length < limit) out[k].push(v); };
  const clip = e => {
    const box = { l: 0, t: 0, r: innerWidth, b: innerHeight };
    for (let p = e.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const r = p.getBoundingClientRect();
      box.l = Math.max(box.l, r.left); box.t = Math.max(box.t, r.top); box.r = Math.min(box.r, r.right); box.b = Math.min(box.b, r.bottom);
    }
    return box;
  };
  for (const e of [scope, ...scope.querySelectorAll("*")]) {
    if (e.closest("svg") || !e.getClientRects().length) continue;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    if (e.clientWidth && text(e) && parseFloat(s.fontSize) > 0 && s.display !== "inline" && s.textOverflow !== "ellipsis" && !/^(auto|scroll)$/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 2
      && ![...e.children].some(c => c.scrollWidth > c.clientWidth + 2 && c.clientWidth)) add("overflow", { el: name(e), text: text(e), content: e.scrollWidth, box: e.clientWidth });
    if (/^(auto|scroll)$/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1 && e.offsetWidth - e.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth) > 2) add("scrollbars", { el: name(e) });
    if (e.tagName === "IMG" && e.currentSrc && e.complete && !e.naturalWidth) add("broken_images", { el: name(e), src: e.currentSrc.split("?")[0].slice(-80) });
    if (parseFloat(s.fontSize) > 0 && parseFloat(s.fontSize) < 10 && [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) add("tiny_text", { el: name(e), text: text(e), size: s.fontSize });
    if (e.matches("button, a[href], input, select, textarea, [role=button], [role=tab]") && s.pointerEvents !== "none" && !e.disabled && r.width > 2 && r.height > 2) {
      const x = r.x + r.width / 2, y = r.y + r.height / 2, c = clip(e);
      if (x < 0 || x > innerWidth) { if (c.r > innerWidth - 1 && c.l < 1) add("offscreen", { el: name(e), text: text(e), x: Math.round(x) }); }
      else if (x > c.l && x < c.r && y > c.t && y < c.b) {
        const top = document.elementFromPoint(x, y);
        if (top && !e.contains(top) && !top.contains(e) && !(e.labels && [...e.labels].some(l => l.contains(top)))) {
          const key = name(top), group = out.covered.find(g => g.by === key);
          if (group) { group.count++; if (group.buttons.length < 6) group.buttons.push(text(e) || name(e)); }
          else add("covered", { by: key, count: 1, buttons: [text(e) || name(e)] });
        }
      }
    }
  }
  for (const k of Object.keys(out)) if (!out[k].length) delete out[k];
  return out;
}`;

const STORE_FN = `function (saved) {
  if (!saved) return JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } });
  const s = JSON.parse(saved);
  for (const [store, data] of [[localStorage, s.local], [sessionStorage, s.session]]) {
    for (const k of Object.keys(store)) if (!(k in data)) store.removeItem(k);
    for (const [k, v] of Object.entries(data)) if (store.getItem(k) !== v) store.setItem(k, v);
  }
  return "ok";
}`;

async function centerOf(args) {
  const pos = await callIn(args.frame, CENTER_FN, args.ref ?? null, args.selector ?? null, args.text ?? "");
  if (!pos) throw new Error("Элемент не найден или скрыт (ref/selector/text). Сначала desktop_snapshot.");
  const off = await frameOffset(args.frame);
  return { x: pos.x + off.x, y: pos.y + off.y, covered: pos.covered };
}

async function click({ x, y }, button = "left", count = 1) {
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: count });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: count });
}

const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Space: 32 };
async function press(key, modifiers = 0) {
  const code = KEYS[key];
  const base = { key: key === "Space" ? " " : key, windowsVirtualKeyCode: code || key.toUpperCase().charCodeAt(0), modifiers };
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...base });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

const dist = { dir: null, served: 0 };
let savedStore = null;
const sandbox = { on: false, role: "as-is", perms: null, mocks: [], writes: [], bannerId: null, nextMock: 1 };
const WRITES_MAX = 100;

const BANNER_JS = role => `(() => {
  const mount = () => {
    let b = document.getElementById("ai-sandbox-banner");
    if (!b) {
      b = document.createElement("div");
      b.id = "ai-sandbox-banner";
      b.style.cssText = "position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;" +
        "padding:5px 12px;border-radius:99px;font:600 11px/1.3 system-ui,sans-serif;color:#1a1200;background:#ffc94d;box-shadow:0 4px 14px rgba(0,0,0,.35)";
      document.documentElement.append(b);
    }
    b.textContent = "Песочница ИИ: данные подменены, изменения не сохраняются" + (${JSON.stringify(role)} !== "as-is" ? " · роль: " + ${JSON.stringify(role)} : "");
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", mount) : mount();
})()`;

const ROLES = {
  "as-is": null,
  owner: { whoami: { is_admin: true }, perms: { is_owner: true } },
  admin: { whoami: { is_admin: true }, perms: { is_owner: false }, me: { is_developer: false } },
  member: { whoami: { is_admin: false, nyaa_access: false }, perms: { is_owner: false, permissions: [] }, me: { is_developer: false } },
};

function apiPath(url) {
  const u = new URL(url);
  if (u.hostname.endsWith(".localhost") || u.hostname === "localhost") return null;
  const i = u.pathname.indexOf("/api/");
  return i < 0 ? null : u.pathname.slice(i + 4) + u.search;
}

function corsHeaders(request) {
  const origin = request.headers?.Origin || request.headers?.origin || "*";
  return [
    { name: "Content-Type", value: "application/json; charset=utf-8" },
    { name: "Access-Control-Allow-Origin", value: origin },
    { name: "Access-Control-Allow-Credentials", value: "true" },
    { name: "Access-Control-Allow-Headers", value: "*" },
    { name: "Access-Control-Allow-Methods", value: "GET, POST, PUT, PATCH, DELETE, OPTIONS" },
  ];
}

function fulfillJson(requestId, request, data, status = 200) {
  const body = Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64");
  return cdp("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: corsHeaders(request), body });
}

function findMock(method, path) {
  for (let i = sandbox.mocks.length - 1; i >= 0; i--) {
    const m = sandbox.mocks[i];
    if ((m.method === "*" || m.method === method) && m.re.test(path)) return m;
  }
  return null;
}

function roleTransform(path) {
  const r = ROLES[sandbox.role];
  if (!r) return null;
  const p = path.split("?")[0];
  const patch = p === "/whoami" ? r.whoami : p === "/me/permissions" ? r.perms : p === "/me" ? r.me : null;
  if (!patch) return null;
  if (p === "/me/permissions" && Array.isArray(sandbox.perms)) return data => ({ ...data, ...patch, permissions: sandbox.perms });
  return data => ({ ...data, ...patch });
}

const PASS_POST = /^\/(media\/token|presence\/ping|telemetry\/net)/;
const isWrite = method => method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

function logWrite(method, target, body) {
  sandbox.writes.push({ at: new Date().toISOString().slice(11, 19), method, path: target, body: String(body || "").slice(0, 500) });
  if (sandbox.writes.length > WRITES_MAX) sandbox.writes.shift();
}

const HOST_VERBS = /(^|[_|])(upload|render_run|render_prepare|render_save_copy|clear|remove|delete|install|uninstall|reinstall|restart|quarantine|exclude|kill|set|write|save|add|apply|revert|toggle|launch|run|start|import|export|restore|download|open|merge|rename|fix|freeze|redeem|trust|untrust|solve|put|edit)(_|$)/;
const HOST_READS = /(_list|_status|_info|_state|_path|_get|_read|_load|_latest|_probe|_get_fast)$/;
const HOST_SAFE = /^(set_window_progress|notify_desktop|plugin:(event|window|webview|app|path|resources|menu|tray|log)\|.*)$/;
const hostWrites = (cmd, args) => {
  if (HOST_SAFE.test(cmd)) return false;
  if (cmd === "lt_http" || cmd === "lt_mfg_api") return !args || isWrite(String(args.method || "GET").toUpperCase());
  if (/^mt_/.test(cmd)) return !/^mt_(probe|tool|register|cancel)/.test(cmd);
  return HOST_VERBS.test(cmd) && !HOST_READS.test(cmd);
};

function ipcReply(requestId, request, data, ok = true) {
  const headers = corsHeaders(request).filter(h => h.name !== "Content-Type").concat([
    { name: "Content-Type", value: "application/json" },
    { name: "Tauri-Response", value: ok ? "ok" : "error" },
    { name: "Access-Control-Expose-Headers", value: "Tauri-Response" },
  ]);
  return cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(data)).toString("base64") });
}

async function onIpc(ev) {
  const { requestId, request } = ev;
  if (request.method === "OPTIONS") return cdp("Fetch.continueRequest", { requestId });
  const cmd = decodeURIComponent(new URL(request.url).pathname.slice(1));
  let args = null;
  try { args = JSON.parse(request.postData); } catch (_) { args = null; }

  if (cmd !== "api_fallback") {
    if (!hostWrites(cmd, args)) return cdp("Fetch.continueRequest", { requestId });
    logWrite("HOST", cmd, request.postData);
    return ipcReply(requestId, request, `Песочница: команда ${cmd} не выполнена`, false);
  }

  if (!args) {
    logWrite("HOST", cmd, "тело запроса прочитать не удалось");
    return ipcReply(requestId, request, "Песочница: запрос не разобран и поэтому не отправлен", false);
  }
  const method = String(args.method || "GET").toUpperCase(), target = String(args.path || "");
  const m = findMock(method, target);

  if (ev.responseStatusCode != null) {
    const raw = await cdp("Fetch.getResponseBody", { requestId });
    try {
      const outer = JSON.parse(raw.base64Encoded ? Buffer.from(raw.body, "base64").toString("utf8") : raw.body);
      if (!(outer.status < 400)) return cdp("Fetch.continueRequest", { requestId });
      const data = await reshape(method, target, JSON.parse(outer.body));
      return ipcReply(requestId, request, { ...outer, body: JSON.stringify(data) });
    } catch (e) {
      consoleLog.push(`[sandbox] ${target}: ${e.message}`);
      return cdp("Fetch.continueRequest", { requestId });
    }
  }
  if (m && m.json !== undefined) {
    m.hits++;
    return ipcReply(requestId, request, { status: m.status, body: typeof m.json === "string" ? m.json : JSON.stringify(m.json), via: "sandbox" });
  }
  if (isWrite(method) && !(method === "POST" && PASS_POST.test(target))) {
    logWrite(method, target, args.body);
    return ipcReply(requestId, request, { status: 200, body: JSON.stringify({ ok: true, sandbox: true }), via: "sandbox" });
  }
  if (m?.transform || roleTransform(target)) {
    if (m) m.hits++;
    return cdp("Fetch.continueRequest", { requestId, interceptResponse: true });
  }
  return cdp("Fetch.continueRequest", { requestId });
}

async function reshape(method, target, data) {
  const role = roleTransform(target);
  if (role) data = role(data);
  const m = findMock(method, target);
  return m?.transform ? m.transform(data, target) : data;
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".gif": "image/gif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".mp4": "video/mp4" };

function serveDist(ev) {
  const { requestId, request } = ev;
  const pathname = decodeURIComponent(new URL(request.url).pathname);
  const file = path.resolve(dist.dir, "." + (pathname === "/" ? "/index.html" : pathname));
  const inside = file.startsWith(dist.dir + path.sep);
  if (!inside || request.method !== "GET" || !fs.existsSync(file) || !fs.statSync(file).isFile()) return cdp("Fetch.continueRequest", { requestId });
  dist.served++;
  return cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [
    { name: "Content-Type", value: MIME[path.extname(file).toLowerCase()] || "application/octet-stream" },
    { name: "Cache-Control", value: "no-store" },
  ], body: fs.readFileSync(file).toString("base64") });
}

async function onRequestPaused(ev) {
  const { requestId, request } = ev;
  const host = new URL(request.url).hostname;
  if (dist.dir && host === "tauri.localhost") return serveDist(ev);
  if (!sandbox.on) return cdp("Fetch.continueRequest", { requestId });
  if (host === "ipc.localhost") return onIpc(ev);
  const target = apiPath(request.url);
  if (target == null) return cdp("Fetch.continueRequest", { requestId });
  const method = request.method;

  if (ev.responseStatusCode != null) {
    const raw = await cdp("Fetch.getResponseBody", { requestId });
    const text = raw.base64Encoded ? Buffer.from(raw.body, "base64").toString("utf8") : raw.body;
    let data;
    if (ev.responseStatusCode >= 400) return cdp("Fetch.continueRequest", { requestId });
    try { data = JSON.parse(text); } catch (_) { return cdp("Fetch.continueRequest", { requestId }); }
    return fulfillJson(requestId, request, await reshape(method, target, data), ev.responseStatusCode);
  }

  if (method === "OPTIONS") {
    return cdp("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: corsHeaders(request) });
  }
  const m = findMock(method, target);
  if (m && m.json !== undefined) {
    m.hits++;
    return fulfillJson(requestId, request, m.json, m.status);
  }
  if (method === "POST" && PASS_POST.test(target)) return cdp("Fetch.continueRequest", { requestId });
  if (isWrite(method)) {
    logWrite(method, target, request.postData);
    return fulfillJson(requestId, request, { ok: true, sandbox: true });
  }
  if (m?.transform || roleTransform(target)) {
    if (m) m.hits++;
    return cdp("Fetch.continueRequest", { requestId, interceptResponse: true });
  }
  return cdp("Fetch.continueRequest", { requestId });
}

async function applyFetch() {
  const patterns = [];
  if (sandbox.on) patterns.push({ urlPattern: "*/api/*", requestStage: "Request" }, { urlPattern: "http://ipc.localhost/*", requestStage: "Request" });
  if (dist.dir) patterns.push({ urlPattern: "http://tauri.localhost/*", requestStage: "Request" });
  if (patterns.length) await cdp("Fetch.enable", { patterns });
  else await cdp("Fetch.disable").catch(() => {});
}

const GUARD_JS = `(() => {
  const view = window.chrome?.webview;
  if (!view || window.__aiSandboxGuard) return;
  const original = view.postMessage;
  const isWrite = ${isWrite}, HOST_VERBS = ${HOST_VERBS}, HOST_READS = ${HOST_READS}, HOST_SAFE = ${HOST_SAFE}, hostWrites = ${hostWrites};
  view.postMessage = function (raw) {
    let m = null;
    try { m = JSON.parse(raw); } catch (_) { m = null; }
    const args = m?.payload;
    const blocked = !m?.cmd || (m.cmd === "api_fallback" ? isWrite(String(args?.method || "GET").toUpperCase()) : hostWrites(m.cmd, args));
    if (!blocked) return original.call(view, raw);
    console.warn("[sandbox] заблокировано в запасном канале: " + (m?.cmd || "неизвестная команда"));
    if (m?.error != null) window.__TAURI_INTERNALS__.runCallback(m.error, "Песочница: команда не выполнена");
  };
  window.__aiSandboxGuard = () => { view.postMessage = original; delete window.__aiSandboxGuard; };
})()`;

async function applySandbox() {
  await applyFetch();
  const js = GUARD_JS + ";" + BANNER_JS(sandbox.role);
  if (sandbox.bannerId) await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: sandbox.bannerId }).catch(() => {});
  sandbox.bannerId = (await cdp("Page.addScriptToEvaluateOnNewDocument", { source: js })).identifier;
  await evaluate(js);
}

async function dropSandbox() {
  await applyFetch();
  if (sandbox.bannerId) await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: sandbox.bannerId }).catch(() => {});
  sandbox.bannerId = null;
  await evaluate(`window.__aiSandboxGuard?.(); document.getElementById("ai-sandbox-banner")?.remove()`).catch(() => {});
}

function sandboxStatus() {
  return JSON.stringify({
    on: sandbox.on, role: sandbox.role, perms: sandbox.perms,
    mocks: sandbox.mocks.map(m => ({ id: m.id, method: m.method, pattern: m.re.source, kind: m.json !== undefined ? "json" : "transform", hits: m.hits })),
    writes: sandbox.writes.slice(-20),
  }, null, 1);
}

async function reloadPage(hard = false) {
  await cdp("Page.reload", { ignoreCache: hard });
  await sleep(700);
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`document.readyState === "complete" && !!document.body && document.body.innerText.trim().length > 40`).catch(() => false)) break;
    await sleep(200);
  }
  await sleep(300);
}

const TOOLS = {
  desktop_status: {
    description: "Список окон программы, доступных по отладочному порту. Если ошибка — программа запущена не через scripts/debug-launch.ps1.",
    schema: { type: "object", properties: {} },
    run: async () => JSON.stringify((await listTargets()).map((t, i) => ({ index: i, title: t.title, url: t.url })), null, 1),
  },
  desktop_screenshot: {
    description: "Скриншот окна программы. Это реальная картинка, а не догадка по коду. selector — снять только этот элемент " +
      "(pad — поля вокруг, px); scale 0.1–1 — уменьшить картинку (экономит токены); jpeg: true — JPEG вместо PNG; file — сохранить в .png/.jpg и вернуть только путь.",
    schema: { type: "object", properties: { window: { type: "number", description: "Номер окна из desktop_status, по умолчанию 0" },
      selector: { type: "string" }, frame: { type: "string" }, pad: { type: "number" }, scale: { type: "number" }, jpeg: { type: "boolean" }, file: { type: "string" } } },
    run: async args => {
      await connect(args.window || 0);
      const p = { format: args.jpeg ? "jpeg" : "png" };
      if (args.jpeg) p.quality = 80;
      if (args.selector) {
        const clip = await callIn(args.frame, RECT_FN, args.selector, args.pad ?? 8);
        if (!clip) throw new Error("Элемент не найден или скрыт: " + args.selector);
        const off = await frameOffset(args.frame);
        clip.x += off.x; clip.y += off.y;
        p.clip = clip;
      }
      const s = Math.min(1, Math.max(0.1, args.scale || 1));
      if (s < 1) {
        if (!p.clip) { const [w, h] = await evaluate("[innerWidth, innerHeight]"); p.clip = { x: 0, y: 0, width: w, height: h, scale: 1 }; }
        p.clip.scale = s;
      }
      const r = await cdp("Page.captureScreenshot", p);
      if (args.file) {
        const file = path.resolve(args.file);
        if (!/\.(png|jpe?g)$/i.test(file)) throw new Error("file должен быть .png или .jpg");
        fs.writeFileSync(file, Buffer.from(r.data, "base64"));
        return `Сохранено: ${file}`;
      }
      return { image: r.data, mime: args.jpeg ? "image/jpeg" : "image/png" };
    },
  },
  desktop_snapshot: {
    description: "Видимые интерактивные элементы с номерами ref, их координаты и текст страницы. По ref работают desktop_click и desktop_type. " +
      "root — CSS-селектор области (только её элементы и текст); max_text — лимит текста (0 — без текста, по умолчанию 6000).",
    schema: { type: "object", properties: { window: { type: "number" }, root: { type: "string" }, frame: { type: "string" }, max_text: { type: "number" } } },
    run: async args => { await connect(args.window || 0); return JSON.stringify(await callIn(args.frame, SNAPSHOT_FN, args.root ?? null, args.max_text ?? null)); },
  },
  desktop_wait: {
    description: "Ждать, пока появится элемент (selector) или текст (text) на странице; gone: true — ждать, пока исчезнет. " +
      "timeout в мс (по умолчанию 8000). Используй вместо пауз после кликов и загрузок.",
    schema: { type: "object", properties: { selector: { type: "string" }, text: { type: "string" }, gone: { type: "boolean" }, frame: { type: "string" }, timeout: { type: "number" } } },
    run: async args => {
      await connect(args.window || 0);
      if (!args.selector && !args.text) throw new Error("Нужен selector или text");
      const limit = Math.min(60000, args.timeout || 8000);
      const t0 = Date.now();
      let ms = -1;
      while (ms < 0 && Date.now() - t0 < limit) {
        try {
          const r = await callIn(args.frame, WAIT_FN, args.selector ?? null, args.text ?? "", !!args.gone, limit - (Date.now() - t0));
          if (r >= 0) ms = Date.now() - t0;
        } catch (e) {
          if (!/context|Фрейм/i.test(e.message)) throw e;
          await sleep(200);
        }
      }
      if (ms < 0) throw new Error(`Не дождался за ${limit} мс`);
      return `Готово за ${ms} мс`;
    },
  },
  desktop_hover: {
    description: "Навести мышь на элемент (ref/selector/text) — показать тултипы, hover-стили, выпадающие меню.",
    schema: { type: "object", properties: { ref: { type: "number" }, selector: { type: "string" }, text: { type: "string" }, frame: { type: "string" } } },
    run: async args => {
      await connect(args.window || 0);
      const pos = await centerOf(args);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y });
      return `Курсор (${Math.round(pos.x)}, ${Math.round(pos.y)})`;
    },
  },
  desktop_inspect: {
    description: "Коробка (x,y,w,h), вычисленные стили и переполнение элемента по CSS-селектору. props — свои CSS-свойства " +
      "вместо стандартного набора; all: true — все совпадения (до 20). Для замеров отступов/цветов/обрезки текста.",
    schema: { type: "object", properties: { selector: { type: "string" }, props: { type: "array", items: { type: "string" } }, all: { type: "boolean" }, frame: { type: "string" } }, required: ["selector"] },
    run: async args => { await connect(args.window || 0); return JSON.stringify(await callIn(args.frame, INSPECT_FN, args.selector, args.props ?? null, !!args.all), null, 1); },
  },
  desktop_network: {
    description: "Журнал сетевых запросов с момента подключения: время, метод, URL, статус, длительность, размер, ошибка. " +
      "filter — подстрока/регулярка по URL; errors: true — только ошибки и статусы ≥400; limit (по умолчанию 40); " +
      "body: id запроса — вернуть тело ответа (до 20 КБ); clear: true — очистить журнал.",
    schema: { type: "object", properties: { filter: { type: "string" }, errors: { type: "boolean" }, limit: { type: "number" },
      body: { type: "string" }, clear: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      if (args.body) {
        const r = await cdp("Network.getResponseBody", { requestId: args.body });
        const text = r.base64Encoded ? `(бинарные данные, ${Math.round(r.body.length * 0.75)} байт)` : r.body;
        return text.length > 20000 ? text.slice(0, 20000) + "\n…(обрезано)" : text;
      }
      let re = null;
      if (args.filter) { try { re = new RegExp(args.filter, "i"); } catch (_) { re = null; } }
      let rows = [...netLog.values()].filter(r => !args.filter || (re ? re.test(r.url) : r.url.includes(args.filter)));
      if (args.errors) rows = rows.filter(r => r.error || r.status >= 400);
      rows = rows.slice(-(args.limit || 40)).map(({ t0, ...r }) => r);
      if (args.clear) netLog.clear();
      return rows.length ? JSON.stringify(rows, null, 1) : "(пусто)";
    },
  },
  desktop_reload: {
    description: "Перезагрузить страницу программы (hard: true — без кэша) и дождаться загрузки.",
    schema: { type: "object", properties: { hard: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      await reloadPage(!!args.hard);
      return "Перезагружено";
    },
  },
  desktop_click: {
    description: "Клик мышью по элементу: ref из desktop_snapshot, CSS-селектор или точный текст. double: true — двойной клик; right: true — правый; hidden: true — нажать программно то, что сейчас скрыто (например вкладку: selector .tab-btn[data-tab=\"analytics\"]).",
    schema: { type: "object", properties: { ref: { type: "number" }, selector: { type: "string" }, text: { type: "string" }, frame: { type: "string" }, double: { type: "boolean" }, right: { type: "boolean" }, hidden: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      if (args.hidden) {
        if (!args.selector) throw new Error("Для hidden нужен selector");
        await callIn(args.frame, `function (s) { const e = document.querySelector(s); if (!e) throw new Error("Не найдено: " + s); e.click(); }`, args.selector);
        return "Нажато программно";
      }
      const pos = await centerOf(args);
      await click(pos, args.right ? "right" : "left", args.double ? 2 : 1);
      return `Клик (${Math.round(pos.x)}, ${Math.round(pos.y)})${pos.covered ? `. Внимание: сверху лежит ${pos.covered}, клик мог попасть в него` : ""}`;
    },
  },
  desktop_type: {
    description: "Ввод текста в поле (ref/selector) или в сфокусированный элемент. clear: true — сначала очистить поле.",
    schema: { type: "object", properties: { text: { type: "string" }, ref: { type: "number" }, selector: { type: "string" }, frame: { type: "string" }, clear: { type: "boolean" } }, required: ["text"] },
    run: async args => {
      await connect(args.window || 0);
      if (args.ref != null || args.selector) await click(await centerOf(args));
      if (args.clear) { await press("A", 2); await press("Backspace"); }
      await cdp("Input.insertText", { text: args.text });
      return "Введено";
    },
  },
  desktop_key: {
    description: "Нажать клавишу: Enter, Escape, Tab, Backspace, ArrowDown… ctrl: true для Ctrl+клавиша.",
    schema: { type: "object", properties: { key: { type: "string" }, ctrl: { type: "boolean" } }, required: ["key"] },
    run: async args => { await connect(args.window || 0); await press(args.key, args.ctrl ? 2 : 0); return `Клавиша ${args.key}`; },
  },
  desktop_scroll: {
    description: "Прокрутка колёсиком на dy пикселей (вниз — положительное) в точке x,y (по умолчанию центр).",
    schema: { type: "object", properties: { dy: { type: "number" }, x: { type: "number" }, y: { type: "number" } }, required: ["dy"] },
    run: async args => {
      await connect(args.window || 0);
      const [w, h] = await evaluate("[innerWidth, innerHeight]");
      await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: args.x ?? w / 2, y: args.y ?? h / 2, deltaX: 0, deltaY: args.dy });
      return "Прокручено";
    },
  },
  desktop_eval: {
    description: "Выполнить JavaScript в странице и вернуть значение (для отладки: состояние, стили, getComputedStyle). Не для правки интерфейса — правки делаются в исходниках.",
    schema: { type: "object", properties: { expression: { type: "string" }, frame: { type: "string" } }, required: ["expression"] },
    run: async args => { await connect(args.window || 0); return JSON.stringify(await evaluate(args.expression, args.frame)); },
  },
  desktop_console: {
    description: "Последние сообщения консоли, предупреждения браузера (CSP, сеть) и необработанные ошибки программы (копятся с момента первого подключения). " +
      "errors: true — только error/exception/warning; filter — подстрока; limit — последние N.",
    schema: { type: "object", properties: { clear: { type: "boolean" }, errors: { type: "boolean" }, filter: { type: "string" }, limit: { type: "number" } } },
    run: async args => {
      await connect(args.window || 0);
      let rows = consoleLog;
      if (args.errors) rows = rows.filter(l => /^\[(error|exception|warning|warn|assert)\]/.test(l));
      if (args.filter) rows = rows.filter(l => l.toLowerCase().includes(args.filter.toLowerCase()));
      if (args.limit) rows = rows.slice(-args.limit);
      const out = rows.join("\n") || "(пусто)";
      if (args.clear) consoleLog.length = 0;
      return out;
    },
  },
  desktop_sandbox: {
    description: "Песочница: подмена данных без похода на сервер. on: true — все изменяющие запросы (POST/PUT/PATCH/DELETE) " +
      "перестают уходить на сервер и получают {ok:true}, внизу окна плашка «Песочница ИИ». role: as-is | owner | admin | member — " +
      "смотреть программу глазами роли. reload (по умолчанию true при смене on/role) перезагружает страницу. " +
      "Без аргументов — состояние, моки и журнал перехваченных изменений (writes): так видно, какой запрос отправила бы кнопка. " +
      "Отключение агента снимает песочницу само.",
    schema: { type: "object", properties: { on: { type: "boolean" }, role: { type: "string", enum: Object.keys(ROLES) },
      perms: { type: "array", items: { type: "string" }, description: "права роли из матрицы (например у даббера), подставляются вместо списка /me/permissions" },
      reload: { type: "boolean" }, clear_writes: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      let changed = false;
      if (args.perms !== undefined && JSON.stringify(args.perms) !== JSON.stringify(sandbox.perms)) { sandbox.perms = args.perms; changed = true; }
      if (args.role && args.role !== sandbox.role) { sandbox.role = args.role; changed = true; }
      if (args.on != null && args.on !== sandbox.on) { sandbox.on = args.on; changed = true; }
      if (args.role && args.role !== "as-is" && !sandbox.on) { sandbox.on = true; changed = true; }
      if (args.clear_writes) sandbox.writes.length = 0;
      if (changed) {
        if (sandbox.on) await applySandbox();
        else { await dropSandbox(); sandbox.mocks.length = 0; sandbox.role = "as-is"; sandbox.perms = null; sandbox.writes.length = 0; }
        if (args.reload !== false) await reloadPage();
      }
      return sandboxStatus();
    },
  },
  desktop_mock: {
    description: "Подменить ответ API (включает песочницу). pattern — регулярка по пути после /api (например ^/board, ^/reports\\?). " +
      "Либо json — готовый ответ целиком, либо transform — JS-функция (data, path) => новый data (или просто её тело), " +
      "применяется к НАСТОЯЩЕМУ ответу сервера: размножить карточки, удлинить названия, сдвинуть сроки, обнулить списки. " +
      "method по умолчанию GET, \"*\" — любой. Новые моки главнее старых. reload: true — перезагрузить страницу.",
    schema: { type: "object", properties: {
      pattern: { type: "string" }, method: { type: "string" }, json: {}, transform: { type: "string" },
      status: { type: "number" }, reload: { type: "boolean" } }, required: ["pattern"] },
    run: async args => {
      await connect(args.window || 0);
      if ((args.json === undefined) === (args.transform === undefined)) throw new Error("Нужно ровно одно из: json или transform");
      const m = { id: sandbox.nextMock++, method: (args.method || "GET").toUpperCase(), re: new RegExp(args.pattern), status: args.status || 200, hits: 0 };
      if (args.json !== undefined) m.json = args.json;
      else {
        const body = args.transform.trim();
        m.transform = /^(\(|async\b|function\b|[\w$]+\s*=>)/.test(body) ? new Function(`return (${body});`)() : new Function("data", "path", body);
      }
      sandbox.mocks.push(m);
      if (!sandbox.on) { sandbox.on = true; await applySandbox(); }
      if (args.reload) await reloadPage();
      return sandboxStatus();
    },
  },
  desktop_mock_clear: {
    description: "Убрать мок по id (из desktop_sandbox) или все моки, если id не указан. Песочница остаётся включённой.",
    schema: { type: "object", properties: { id: { type: "number" }, reload: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      if (args.id == null) sandbox.mocks.length = 0;
      else sandbox.mocks = sandbox.mocks.filter(m => m.id !== args.id);
      if (args.reload) await reloadPage();
      return sandboxStatus();
    },
  },
  desktop_viewport: {
    description: "Эмулировать размер окна (width×height в CSS-пикселях), чтобы проверить узкие и широкие раскладки. reset: true — вернуть настоящий размер.",
    schema: { type: "object", properties: { width: { type: "number" }, height: { type: "number" }, reset: { type: "boolean" } } },
    run: async args => {
      await connect(args.window || 0);
      if (args.reset || !args.width) { await cdp("Emulation.clearDeviceMetricsOverride"); return "Размер сброшен"; }
      const [, h] = await evaluate("[innerWidth, innerHeight]");
      await cdp("Emulation.setDeviceMetricsOverride", { width: args.width, height: args.height || h, deviceScaleFactor: 0, mobile: false });
      return `Окно ${args.width}×${args.height || h}`;
    },
  },
  desktop_dist: {
    description: "Показать в открытой программе СВОЮ сборку интерфейса из папки dist вместо установленной (после npm run build), чтобы проверить правки до отправки. " +
      "on: true — включить и перезагрузить, повторный вызов подхватит новую сборку; on: false — вернуть установленную версию. Rust-часть остаётся от установленной программы.",
    schema: { type: "object", properties: { on: { type: "boolean" } }, required: ["on"] },
    run: async args => {
      await connect(args.window || 0);
      const dir = path.join(REPO, "dist");
      if (args.on && !fs.existsSync(path.join(dir, "index.html"))) throw new Error("Нет dist/index.html: сначала npm run build");
      dist.dir = args.on ? dir : null;
      dist.served = 0;
      await applyFetch();
      await reloadPage(true);
      if (!args.on) return "Снова установленная версия";
      return `Показана сборка от ${fs.statSync(path.join(dir, "index.html")).mtime.toLocaleString("ru-RU")}, отдано файлов: ${dist.served}`;
    },
  },
  desktop_audit: {
    description: "Поиск проблем вёрстки: текст шире блока, кнопки, накрытые другим элементом, видимые полосы прокрутки, битые картинки, " +
      "слишком мелкий текст, кнопки за краем окна. widths — проверить на нескольких ширинах подряд (размер потом вернётся); root — область; frame — внутри iframe.",
    schema: { type: "object", properties: { root: { type: "string" }, frame: { type: "string" }, widths: { type: "array", items: { type: "number" } }, height: { type: "number" }, limit: { type: "number" } } },
    run: async args => {
      await connect(args.window || 0);
      const run = () => callIn(args.frame, AUDIT_FN, args.root ?? null, args.limit || 12);
      if (!args.widths?.length) return JSON.stringify(await run(), null, 1);
      const [, h] = await evaluate("[innerWidth, innerHeight]"), out = {};
      try {
        for (const width of args.widths.slice(0, 8)) {
          await cdp("Emulation.setDeviceMetricsOverride", { width, height: args.height || h, deviceScaleFactor: 0, mobile: false });
          await sleep(600);
          out[width] = await run();
        }
      } finally { await cdp("Emulation.clearDeviceMetricsOverride").catch(() => {}); }
      return JSON.stringify(out, null, 1);
    },
  },
  desktop_storage: {
    description: "Настройки интерфейса пользователя (localStorage и sessionStorage): action save — запомнить перед проверкой, restore — вернуть как было. " +
      "Значения наружу не выдаются. При отключении агента запомненное возвращается само.",
    schema: { type: "object", properties: { action: { type: "string", enum: ["save", "restore"] } }, required: ["action"] },
    run: async args => {
      await connect(args.window || 0);
      if (args.action === "save") { savedStore = await callInPage(STORE_FN, null); return "Запомнено"; }
      if (!savedStore) throw new Error("Сначала action: save");
      await callInPage(STORE_FN, savedStore);
      savedStore = null;
      return "Возвращено";
    },
  },
  desktop_batch: {
    description: "Несколько инструментов за один вызов, по порядку: steps — [{tool, args}], pause — пауза в мс между шагами. Останавливается на первой ошибке. " +
      "Пример: клик, ожидание, скриншот.",
    schema: { type: "object", properties: { steps: { type: "array", items: { type: "object", properties: { tool: { type: "string" }, args: { type: "object" } }, required: ["tool"] } }, pause: { type: "number" } }, required: ["steps"] },
    run: async args => {
      const content = [];
      for (const [i, step] of args.steps.slice(0, 30).entries()) {
        const tool = TOOLS[step.tool];
        if (!tool || step.tool === "desktop_batch") throw new Error(`Шаг ${i + 1}: нет инструмента ${step.tool}`);
        try { content.push(...asContent(await tool.run(step.args || {}), `${i + 1}. ${step.tool}: `)); }
        catch (e) { content.push({ type: "text", text: `${i + 1}. ${step.tool}: ОШИБКА ${redact(e.message)}` }); break; }
        if (args.pause) await sleep(Math.min(5000, args.pause));
      }
      return { content };
    },
  },
  desktop_theme: {
    description: "Временно переключить тему окна (light | dark) без сохранения в настройках — чтобы проверить обе.",
    schema: { type: "object", properties: { theme: { type: "string", enum: ["light", "dark"] } }, required: ["theme"] },
    run: async args => {
      await connect(args.window || 0);
      await callInPage("function (t) { document.documentElement.dataset.theme = t; }", args.theme);
      return `Тема ${args.theme} (до перезагрузки)`;
    },
  },
};

function asContent(out, label = "") {
  if (out?.content) return out.content;
  if (out?.image) return [...(label ? [{ type: "text", text: label.trim() }] : []), { type: "image", data: out.image, mimeType: out.mime || "image/png" }];
  return [{ type: "text", text: label + redact(out) }];
}

function send(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "project-desktop", version: "2.0.0" } } });
  }
  if (method === "notifications/initialized" || method?.startsWith("notifications/")) return;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.schema })) } });
  }
  if (method === "tools/call") {
    const tool = TOOLS[params?.name];
    if (!tool) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Нет инструмента ${params?.name}` } });
    try {
      return send({ jsonrpc: "2.0", id, result: { content: asContent(await tool.run(params.arguments || {})) } });
    } catch (e) {
      return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: redact(e.message) }] } });
    }
  }
  if (id != null) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Метод ${method} не поддерживается` } });
}

process.stdin.on("end", async () => {
  const touched = sandbox.on || !!dist.dir;
  if (ws) {
    await cdp("Emulation.clearDeviceMetricsOverride").catch(() => {});
    if (savedStore) await callInPage(STORE_FN, savedStore).catch(() => {});
    dist.dir = null;
    if (sandbox.on) { sandbox.on = false; await dropSandbox().catch(() => {}); }
    else await applyFetch().catch(() => {});
    if (touched) await cdp("Page.reload", { ignoreCache: true }).catch(() => {});
  }
  process.exit(0);
});

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line)).catch(e => process.stderr.write(String(e) + "\n"));
  }
});
