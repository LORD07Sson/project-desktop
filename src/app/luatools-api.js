
const DEFAULTS = {
  supabase_url: "https://db.lua.tools",
  supabase_anon_key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3NzYwMzkzNzYsImV4cCI6MTg5MzQ1NjAwMCwicm9sZSI6ImFub24iLCJpc3MiOiJzdXBhYmFzZSJ9.f_-K38u3odjltP-g_67FVmG32Vg-_-k-lNBvIaVUVBM",
  api_base: "https://lua.tools",
  manifest_backend_url: "http://167.235.229.108",
  manifest_backend_ua: "secretgoonpoon",
};

import { invoke } from "./tauri.js";
import { apiGet, apiPost } from "./api.js";

async function ltFetch(url, { method = "GET", headers = {}, body } = {}) {
  const r = await invoke("lt_http", { method, url, headers, body: body ?? null });
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: k => r.headers[String(k).toLowerCase()] ?? null },
    text: async () => r.body,
    json: async () => JSON.parse(r.body),
  };
}

let _apiConfig = null;

export function ltSetApiConfig(cfg) { _apiConfig = cfg; }

function cfg(key) { return _apiConfig?.[key] || DEFAULTS[key]; }

const STEAM_SEARCH_URL = "https://store.steampowered.com/api/storesearch/";
const STEAM_FEATURED_URL = "https://store.steampowered.com/api/featuredcategories";
const DAILY_LIMIT = 25;
const OAUTH_PORT = 53789;

const LT_STORAGE_KEY = "lt_session";


let _session = null;

export function ltSession() { return _session; }

export function ltTakeLegacySession() {
  try {
    const raw = localStorage.getItem(LT_STORAGE_KEY);
    localStorage.removeItem(LT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function ltSaveSession(s) {
  _session = s;
  for (const fn of _sessionListeners) { try { fn(s); } catch { } }
}

const _sessionListeners = new Set();
export function ltOnSessionChange(fn) { _sessionListeners.add(fn); }

export async function ltFetchUser(accessToken) {
  const res = await ltFetch(`${cfg("supabase_url")}/auth/v1/user`, {
    headers: { apikey: cfg("supabase_anon_key"), Authorization: `Bearer ${accessToken}` },
  });
  return res.ok ? res.json() : null;
}

export function ltClearSession() {
  _session = null;
  try { localStorage.removeItem(LT_STORAGE_KEY); } catch { }
  for (const fn of _sessionListeners) { try { fn(null); } catch { } }
}

export function ltIsLoggedIn() {
  const s = ltSession();
  if (!s?.access_token) return false;
  if (s.refresh_token) return true; // expired access token is renewed by ltEnsureFresh
  if (s.expires_at && Date.now() / 1000 > s.expires_at) return false;
  return true;
}

let _refreshing = null;
// Renew the access token shortly before expiry; concurrent callers share one request.
export function ltEnsureFresh(marginSec = 120) {
  const s = ltSession();
  if (!s?.refresh_token) return Promise.resolve(s);
  if (s.expires_at && Date.now() / 1000 < s.expires_at - marginSec) return Promise.resolve(s);
  return (_refreshing ||= ltRefreshToken().finally(() => { _refreshing = null; }));
}

async function ltAuthHeaders() {
  await ltEnsureFresh().catch(() => {});
  const s = ltSession();
  if (!s?.access_token) throw new Error("Войдите в lua.tools");
  return { Authorization: `Bearer ${s.access_token}` };
}


export function ltLoginUrl() {
  return `${cfg("supabase_url")}/auth/v1/authorize?provider=discord&redirect_to=http://localhost:${OAUTH_PORT}/callback`;
}

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function ltPkceStart() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, url: `${ltLoginUrl()}&code_challenge=${challenge}&code_challenge_method=s256` };
}

export async function ltPkceExchange(code, verifier) {
  const res = await ltFetch(`${cfg("supabase_url")}/auth/v1/token?grant_type=pkce`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg("supabase_anon_key") },
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.access_token) throw new Error(d.msg || d.error_description || `Обмен кода не удался: ${res.status}`);
  return {
    access_token: d.access_token, refresh_token: d.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (d.expires_in || 3600), user: d.user,
  };
}

export async function ltRefreshToken() {
  const s = ltSession();
  if (!s?.refresh_token) throw new Error("Нет refresh token");
  const res = await ltFetch(`${cfg("supabase_url")}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg("supabase_anon_key") },
    body: JSON.stringify({ refresh_token: s.refresh_token }),
  });
  if (!res.ok) {
    // 400/401 = refresh token revoked or already used: the session is really gone
    if (res.status === 400 || res.status === 401) ltClearSession();
    throw new Error(`Refresh failed: ${res.status}`);
  }
  const data = await res.json();
  if (!data.access_token) throw new Error("Refresh failed: no token");
  ltSaveSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token || s.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: data.user || s.user,
  });
  return ltSession();
}


export async function ltSearchSteam(query) {
  const res = await ltFetch(`${STEAM_SEARCH_URL}?term=${encodeURIComponent(query)}&l=english&cc=US`);
  if (!res.ok) return [];
  const data = await res.json();
  return (data.items || []).slice(0, 8).map(i => ({
    appId: i.id,
    name: i.name,
    icon: i.tiny_image || `https://cdn.cloudflare.steamstatic.com/steam/apps/${i.id}/capsule_sm_120.jpg`,
  }));
}

export async function ltFeatured() {
  try {
    const res = await ltFetch(`${STEAM_FEATURED_URL}?cc=us&l=english`);
    if (!res.ok) return { topSellers: [], newReleases: [] };
    const data = await res.json();
    const clean = c => (c?.items || [])
      .filter(i => i.type === 0 && i.id > 0 && i.large_capsule_image)
      .filter((v, idx, arr) => arr.findIndex(x => x.id === v.id) === idx)
      .slice(0, 20)
      .map(i => ({ appId: i.id, name: i.name, image: i.large_capsule_image, discount: i.discount_percent }));
    return { topSellers: clean(data.top_sellers), newReleases: clean(data.new_releases) };
  } catch { return { topSellers: [], newReleases: [] }; }
}

export async function ltCheckSources(appId) {
  try {
    const res = await ltFetch(`${cfg("manifest_backend_url")}/check_apis?appid=${appId}`, {
      headers: { "User-Agent": cfg("manifest_backend_ua") },
    });
    if (res.ok) return await res.json();
  } catch { }
  try {
    return await apiGet(`/lua-cache/meta?kind=check_apis&appid=${encodeURIComponent(appId)}`) || {};
  } catch { return {}; }
}

export async function ltGameDetails(appId) {
  try {
    const res = await ltFetch(`https://store.steampowered.com/api/appdetails?appids=${appId}&l=english&cc=US`);
    if (!res.ok) return null;
    const data = await res.json();
    const info = data?.[String(appId)];
    if (!info?.success) return null;
    return info.data;
  } catch { return null; }
}


async function ltApi(method, path) {
  const headers = await ltAuthHeaders();
  const res = await ltFetch(`${cfg("api_base")}${path}`, { method, headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); if (j.error) msg = j.error; } catch { }
    throw new Error(msg);
  }
  return res;
}

export async function ltUsage() {
  try {
    await ltEnsureFresh().catch(() => {});
    const token = ltSession()?.access_token;
    if (!token) return null;
    const todayUtc = new Date().toISOString().split("T")[0] + "T00:00:00Z";
    const url = `${cfg("supabase_url")}/rest/v1/user_downloads?select=appid&downloaded_at=gte.${encodeURIComponent(todayUtc)}`;
    const res = await ltFetch(url, {
      method: "HEAD",
      headers: {
        apikey: cfg("supabase_anon_key"),
        Authorization: `Bearer ${token}`,
        Prefer: "count=exact",
      },
    });
    if (!res.ok) return null;
    const range = res.headers.get("Content-Range") || res.headers.get("content-range") || "";
    const parts = range.split("/");
    const used = parts.length === 2 ? parseInt(parts[1], 10) || 0 : 0;
    return { used, limit: DAILY_LIMIT };
  } catch { return null; }
}

export function ltManifestDownloadUrl(appId, source, gameName) {
  let url = `${cfg("api_base")}/api/manifest/download?appid=${appId}&source=${encodeURIComponent(source)}`;
  if (gameName) url += `&game_name=${encodeURIComponent(gameName)}`;
  return url;
}

export function ltDenuvoDownloadUrl(fixId, slot) {
  return `${cfg("api_base")}/api/denuvo/download?fix=${encodeURIComponent(fixId)}&slot=${encodeURIComponent(slot)}`;
}

export function ltDlcGenerateUrl(appId, baseAppId, gameName) {
  let url = `${cfg("api_base")}/api/dlc/generate?appid=${appId}&base=${baseAppId}`;
  if (gameName) url += `&game_name=${encodeURIComponent(gameName)}`;
  return url;
}

export async function ltDlcInfo(appId, baseAppId) {
  const res = await ltApi("GET", `/api/dlc/info?appid=${appId}&base=${baseAppId}`);
  return await res.json();
}


export async function ltSupporterStatus() {
  if (!ltIsLoggedIn()) return null;
  try {
    const res = await ltApi("GET", "/api/me/supporter-status");
    return await res.json();
  } catch { return null; }
}

export async function ltCacheHasBatch(appIds) {
  const ids = [...new Set((appIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))].slice(0, 200);
  if (!ids.length) return {};
  try {
    const res = await apiPost("/lua-cache/has-batch", { appids: ids });
    return res?.available || {};
  } catch { return {}; }
}

export async function ltDenuvoListings() {
  try {
    const res = await ltFetch(`${cfg("api_base")}/api/denuvo/listings`);
    if (res.ok) {
      const data = await res.json();
      return Array.isArray(data) ? data : (data?.games || []);
    }
  } catch { }
  try {
    const data = await apiGet("/lua-cache/meta?kind=denuvo_listings");
    return Array.isArray(data) ? data : (data?.games || null);
  } catch { return null; }
}

export async function ltDenuvoFixes(appId) {
  let data = null;
  try {
    const res = await ltFetch(`${cfg("api_base")}/api/denuvo/fixes?appid=${encodeURIComponent(appId)}`);
    if (res.ok) data = await res.json();
  } catch { }
  if (!data) {
    try { data = await apiGet(`/lua-cache/meta?kind=denuvo_fixes&appid=${encodeURIComponent(appId)}`); } catch { }
  }
  if (!data) return null;
  const list = Array.isArray(data) ? data : (data?.fixes || []);
  return list.map(f => ({
    ...f,
    has_manifest: f.has_manifest ?? f.hasManifest,
    has_fix: f.has_fix ?? f.hasFix,
    manifest_filename: f.manifest_filename ?? f.manifestFilename,
    fix_filename: f.fix_filename ?? f.fixFilename,
    created_at: f.created_at ?? f.createdAt,
  }));
}

const _depotInfoCache = new Map();
export async function ltDepotInfo(appId) {
  if (_depotInfoCache.has(appId)) return _depotInfoCache.get(appId);
  const p = (async () => {
    let raw = null;
    try {
      const res = await ltFetch(`https://api.steamcmd.net/v1/info/${encodeURIComponent(appId)}`);
      if (res.ok) raw = await res.json();
    } catch { }
    if (!raw) {
      try { raw = await apiGet(`/lua-cache/meta?kind=depot_info&appid=${encodeURIComponent(appId)}`); } catch { }
    }
    const app = raw?.data?.[appId];
    if (!app) return null;
    const depots = {};
    for (const [id, d] of Object.entries(app.depots || {})) {
      if (!/^\d+$/.test(id) || typeof d !== "object") continue;
      depots[id] = { name: d.name || "", size: Number(d.manifests?.public?.size) || 0, gid: d.manifests?.public?.gid || "" };
    }
    const pub = app.depots?.branches?.public || {};
    return { depots, buildid: pub.buildid || "", updated: Number(pub.timeupdated) || 0 };
  })().catch(() => null);
  _depotInfoCache.set(appId, p);
  p.then(v => { if (!v && _depotInfoCache.get(appId) === p) _depotInfoCache.delete(appId); });
  return p;
}

export async function ltRedeemBotCode(code) {
  const r = await ltFetch(`${cfg("api_base")}/api/auth/code/redeem`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: code.trim() }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token_hash) throw new Error(j.error === "Invalid code" ? "Неверный или просроченный код" : (j.error || `HTTP ${r.status}`));
  const v = await ltFetch(`${cfg("supabase_url")}/auth/v1/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg("supabase_anon_key") },
    body: JSON.stringify({ type: j.type || "magiclink", token_hash: j.token_hash }),
  });
  const d = await v.json().catch(() => ({}));
  if (!v.ok || !d.access_token) throw new Error(d.msg || d.error_description || `Проверка не прошла: ${v.status}`);
  ltSaveSession({
    access_token: d.access_token, refresh_token: d.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (d.expires_in || 3600), user: d.user,
  });
  return ltSession();
}
