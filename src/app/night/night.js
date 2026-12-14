import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import delaCyr from "@fontsource/dela-gothic-one/files/dela-gothic-one-cyrillic-400-normal.woff2?url";
import delaLat from "@fontsource/dela-gothic-one/files/dela-gothic-one-latin-400-normal.woff2?url";
import teleCyr from "@fontsource-variable/handjet/files/handjet-cyrillic-wght-normal.woff2?url";
import teleLat from "@fontsource-variable/handjet/files/handjet-latin-wght-normal.woff2?url";
import teleZero from "./zero.woff2?url";
import { esc } from "../utils.js";
import { FLAT_VS, SCREEN_FS, HAZE_FS, FINAL_FS } from "./night-glsl.js";
import { rays, picture, episodesWord, whenText, shortName, DISPLAY, PIXEL } from "./night-kit.js";
import { materials } from "./night-mats.js";
import { modelKit } from "./night-models.js";
import { buildTV, SLOTS } from "./night-tv.js";
import { buildRoom, dayPart } from "./night-room.js";
import { makeTapes, dropTapes } from "./night-tapes.js";
import { RayTracer } from "./night-rays.js";
import { createToys, loadPicture } from "./night-toys.js";
import { nekoFile } from "./night-neko.js";
import { miyabiFile } from "./night-miyabi.js";
import { SOFA } from "./night-sofa.js";
import { openTeletext } from "./night-teletext.js";
import { plainEpisodes } from "./night-data.js";
import "./night.css";

const CYR = "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116";
const FONTS = [
  [DISPLAY, delaCyr, CYR, "400"], [DISPLAY, delaLat, "U+0000-00FF,U+2000-206F", "400"],
  [PIXEL, teleZero, "U+30", "100 900"], [PIXEL, teleCyr, CYR, "100 900"], [PIXEL, teleLat, "U+0000-002F,U+0031-00FF,U+2000-206F", "100 900"],
];
const LEVELS = [
  { pr: 1.5, aa: 4, rt: .5, hz: 80, fog: .003, mirror: 1, bloom: 1 },
  { pr: 1, aa: 2, rt: .36, hz: 60, fog: 0, mirror: 1, bloom: 1 },
  { pr: 1, aa: 0, rt: 0, fog: 0, mirror: 2, bloom: .5 },
  { pr: .8, aa: 0, rt: 0, fog: 0, mirror: 0, bloom: .5 },
];
const PER_WALL = SLOTS.length;
const STRIP = 2.2;
const KEYS_AT = { deck: 3.2, boom: 3.2, panel: 4, cat: 2.6, neko: 2.2, miyabi: 2.2, vac: 5, cactus: 6, folders: 1 };
const POWER = { spot: 34, near: .8, neon: 2.2, tv: 9, sun: 1.5 };
const SPOTS = [[-6.5, 10.6, 6.2, -4.6, 4.2, [52, 40, 92]], [.4, 10.8, 6.6, .2, 4.4, [92, 76, 58]], [7, 10.4, 6, 5, 4, [88, 48, 34]]];

function spot(x, y, z, ax, ay, c, power = 14, az = 0) {
  const d = new THREE.Vector3(ax - x, ay - y, az - z).normalize(), u = new THREE.Vector3(0, 1, 0).cross(d).normalize().multiplyScalar(.2), v = d.clone().cross(u);
  return { p: { x, y, z }, u, v, c, spot: power };
}
const FIND = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>';
const KEYS = [["mid", "Ловят сигнал", "озвучка идёт"], ["zero", "Нет сигнала", "ещё не начали"], ["ok", "В эфире", "всё готово"], ["none", "Ждут команду", "не в работе"], ["novote", "Без голоса", "ты не голосовал"]];
const RAYS_KEY = "project_night_rays";
const LEVEL_KEY = "project_night_level";

let fonts = null;
const loadFonts = () => fonts ||= Promise.all(FONTS.map(async ([name, url, unicodeRange, weight]) => document.fonts.add(await new window.FontFace(name, `url(${url})`, { unicodeRange, weight }).load())));
const norm = s => String(s || "").toLowerCase().replace(/ё/g, "е");
const stored = (store, key) => { try { return store.getItem(key); } catch (_) { return null; } };
const save = (store, key, value) => { try { store.setItem(key, value); } catch (_) { } };

export async function mountNight(host, o) {
  const root = document.createElement("div");
  root.className = "air";
  root.tabIndex = -1;
  root.innerHTML = `<canvas class="gl"></canvas><div class="scrim"></div><div class="hud"></div><div class="say" hidden></div><div class="lab" hidden></div><div class="warm"><b>Прогреваем лампы</b><i></i></div>`;
  host.replaceChildren(root);
  await loadFonts();
  const q = s => root.querySelector(s), cv = q(".gl"), hud = q(".hud"), lab = q(".lab"), speech = q(".say");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const isStill = () => document.documentElement.dataset.motion === "off" || reduced.matches;
  let still = isStill();
  root.classList.toggle("still", still);

  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: false, powerPreference: "high-performance" });
  const gl = renderer.getContext(), named = gl.getExtension("WEBGL_debug_renderer_info"), gpu = named ? gl.getParameter(named.UNMASKED_RENDERER_WEBGL) : "";
  const canTrace = !!gl.getExtension("EXT_color_buffer_float");
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#050308");
  scene.fog = new THREE.FogExp2("#07040c", .012);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture;
  const cam = new THREE.PerspectiveCamera(40, 1, .1, 80);
  scene.add(cam);
  cam.layers.enable(1);
  cam.layers.enable(3);

  const season = document.documentElement.dataset.season || "", [kit, girl, fox] = await Promise.all([modelKit(), nekoFile(), miyabiFile()]), ctx = { mats: materials(), season, kit, cast: { neko: girl, miyabi: fox } };
  let titles = o.titles(), wall = 0;
  const walls = () => Math.max(1, Math.ceil(titles.length / PER_WALL));
  let tvs = await Promise.all(titles.slice(0, PER_WALL).map((t, k) => buildTV(ctx, t, k, k)));
  if (!root.isConnected) {
    renderer.dispose();
    renderer.forceContextLoss();
    return null;
  }
  tvs.forEach(v => scene.add(v.g));
  loadPicture();
  const room = buildRoom(ctx, scene, tvs), { neon, cat, neko, miyabi, vac, deck, led, mic, books } = room;
  room.posters();
  books.name(titles);

  const atlas = new THREE.WebGLRenderTarget(512, 384, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  const flat = new THREE.Scene(), flatCam = new THREE.OrthographicCamera(0, 4, 3, 0, -1, 1), tileGeo = new THREE.PlaneGeometry(1, 1);
  const tiles = () => {
    flat.children.slice().forEach(m => { flat.remove(m); m.material.dispose(); });
    tvs.forEach(v => {
      const m = new THREE.Mesh(tileGeo, new THREE.ShaderMaterial({ uniforms: v.u, vertexShader: FLAT_VS, fragmentShader: SCREEN_FS, defines: { FLAT: 1 }, toneMapped: false }));
      m.position.set(v.tile % 4 + .5, Math.floor(v.tile / 4) + .5, 0);
      flat.add(m);
    });
  };
  tiles();
  const tracer = canTrace ? new RayTracer(renderer, { atlas: atlas.texture, wall: room.wallMap, neon: neon.map, board: led.map }) : null;

  const torch = new THREE.SpotLight("#fff0d2", 0, 40, .15, .7, 1);
  scene.add(torch, torch.target);
  const key = new THREE.PointLight("#fff2e0", 0, 4.4, 1.2);
  key.position.set(.6, 1.4, .5);
  cam.add(key);
  const rack = new THREE.Group();
  cam.add(rack);

  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, cam));
  const haze = new ShaderPass({ uniforms: { tDiffuse: { value: null }, tHaze: { value: null }, uK: { value: 1 } }, vertexShader: FLAT_VS, fragmentShader: HAZE_FS });
  composer.addPass(haze);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .4, .6, .95);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const fin = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uT: { value: 0 }, uG: { value: 0 }, uTint: { value: new THREE.Color("#ffffff") } }, vertexShader: FLAT_VS, fragmentShader: FINAL_FS });
  composer.addPass(fin);

  const pos = new THREE.Vector3(0, 4.6, 24), look = new THREE.Vector3(0, 4.5, 0), tp = new THREE.Vector3(), tl = new THREE.Vector3(), vA = new THREE.Vector3();
  let cur = -1, hov = null, filter = null, query = "", mx = 0, my = 0, px = 0, py = 0, glitch = still ? 0 : 1, zoomAt = 0, act = window.performance.now(), tele = null, teleAt = 0, tapes = [], ptr = null, peek = 0, swap = null, night = false, dark = 0, tipOff = 0, skip = false, shownMode = -1, seek = false;
  const aim = new THREE.Vector3(0, 4, 1), aimed = new THREE.Vector3(0, 4, 1);
  let wantRays = stored(localStorage, RAYS_KEY) !== "0", good = 0, hold = 12000, raised = 0;
  const best = /intel|uhd|iris|swiftshader|basic render|llvmpipe/i.test(gpu) ? 2 : 0;
  let level = Math.max(0, Math.min(LEVELS.length - 1, +(stored(sessionStorage, LEVEL_KEY) ?? best) || 0));
  const details = new Map();
  const touch = () => { act = window.performance.now(); };
  const tracing = () => !!tracer && wantRays && LEVELS[level].rt > 0;
  const getDetails = t => {
    if (!details.has(t.id)) {
      const p = o.details(t);
      p.catch(() => details.delete(t.id));
      details.set(t.id, p);
    }
    return details.get(t.id);
  };

  const drawTapes = eps => { dropTapes(rack, tapes); tapes = makeTapes(rack, tvs[cur], cam.aspect, eps); };
  const epsOf = v => v.full?.eps || plainEpisodes(v.t);

  let mode = null, busy = false;
  function warm() {
    renderer.setRenderTarget(composer.renderTarget1);
    const ready = renderer.compileAsync(scene, cam);
    renderer.setRenderTarget(null);
    return ready;
  }

  function size() {
    const w = root.clientWidth, h = root.clientHeight, L = LEVELS[level], on = tracing();
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(L.pr, window.devicePixelRatio * Math.min(1, L.pr)));
    renderer.setSize(w, h, false);
    for (const t of [composer.renderTarget1, composer.renderTarget2]) if (t.samples !== L.aa) { t.samples = L.aa; t.dispose(); }
    const p = renderer.getPixelRatio();
    composer.setPixelRatio(p);
    composer.setSize(w, h);
    bloom.setSize(w * p * L.bloom, h * p * L.bloom);
    rays.uRT.value = on ? 1 : 0;
    if (on) tracer.setSize(w * p * L.rt, h * p * L.rt, Math.floor(w * p), Math.floor(h * p));
    haze.enabled = on && L.fog > 0;
    for (const l of [...tvs.map(v => v.light), neon.l, led.light, mic.light, torch]) l.visible = !on;
    room.mirror.every = L.mirror;
    room.mirror.size(w * p * .5, h * p * .5);
    scene.environmentIntensity = on ? .035 : .16;
    if (mode !== null && mode !== on) {
      busy = true;
      warm().finally(() => { busy = false; touch(); });
    }
    mode = on;
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
    touch();
    if (cur >= 0) drawTapes(epsOf(tvs[cur]));
  }
  function quality(n) {
    level = n;
    slow = -40;
    good = 0;
    save(sessionStorage, LEVEL_KEY, level);
    size();
    const b = q(".ray:not([data-wall])");
    if (!b) return;
    b.setAttribute("aria-pressed", String(tracing()));
    b.querySelector("b").textContent = tracing() ? "вкл" : "выкл";
  }

  const passKey = (v, k) => k === "novote" ? !v.t.my_vote : v.status === k;
  const passQuery = v => !query || (/^\d+$/.test(query) ? String(v.i + 1) === query : norm(v.t.name).includes(norm(query)) || norm(v.t.studio).includes(norm(query)));
  const away = () => filter || !query ? [] : titles.map((t, i) => ({ t, i })).filter(passQuery);
  const fits = v => (!filter || passKey(v, filter)) && passQuery(v);

  function say() {
    const f = q(".found");
    if (!f) return;
    const here = tvs.filter(fits).length, n = here || away().length;
    f.textContent = !query && !filter ? "" : !n ? "Такого канала нет" : here ? `Нашлось: ${n}` : "На другой стене, жми Enter";
    f.classList.toggle("none", !n);
    touch();
  }

  function drawWall() {
    const total = titles.reduce((a, t) => a + t.total, 0), done = titles.reduce((a, t) => a + t.done, 0), seasons = o.seasons(), n = walls();
    hud.className = "hud wall";
    hud.innerHTML = `<div class="big"><div class="sls">${seasons.slice(0, 8).map(s => seasons.length > 1 ? `<button type="button" class="sl" data-s="${s.id}" aria-pressed="${s.on}">${esc(s.name)}</button>` : `<span class="sl">${esc(s.name)}</span>`).join("")}</div>
      ${total ? `<strong>${done}<i>/${total}</i></strong><em>${episodesWord(total)} озвучено. Чем больше, тем чище сигнал</em>` : `<strong>${titles.length}</strong><em>тайтлов ждут голосов и команду</em>`}</div>
      <div class="dock"><div class="dk">${tracer ? `<button type="button" class="ray" aria-pressed="${tracing()}" title="Свет, тени и отражения считаются лучами">Лучи<b>${tracing() ? "вкл" : "выкл"}</b></button>` : ""}
      ${n > 1 ? `<button type="button" class="ray" data-wall>Стена<b>${wall + 1} из ${n}</b></button>` : ""}
      <label class="find">${FIND}<input type="text" spellcheck="false" autocomplete="off" maxlength="40" placeholder="Найти канал: название или номер" aria-label="Найти канал"><span class="found" aria-live="polite"></span></label></div>
      <div class="keys">${KEYS.map(([k, a, b]) => [k, a, b, tvs.filter(v => passKey(v, k)).length]).filter(k => k[3]).map(([k, a, b, c]) => `<button type="button" data-f="${k}" aria-pressed="${filter === k}" class="k-${k}"><b>${c}</b><span>${a}<small>${b}</small></span></button>`).join("")}</div></div>`;
    hud.querySelectorAll("[data-f]").forEach(b => b.addEventListener("click", () => {
      filter = filter === b.dataset.f ? null : b.dataset.f;
      hud.querySelectorAll("[data-f]").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.f === filter)));
      say();
    }));
    hud.querySelectorAll("[data-s]").forEach(b => b.addEventListener("click", () => o.pickSeason(+b.dataset.s)));
    q("[data-wall]")?.addEventListener("click", () => turnWall((wall + 1) % walls()));
    q(".ray:not([data-wall])")?.addEventListener("click", () => {
      wantRays = !tracing();
      if (wantRays && !LEVELS[level].rt) level = 1;
      save(localStorage, RAYS_KEY, wantRays ? "1" : "0");
      size();
      drawWall();
    });
    const inp = q(".find input");
    inp.value = query;
    inp.addEventListener("input", () => { query = inp.value.trim(); say(); });
    say();
  }

  const placeText = t => !(t.likes + t.dislikes) ? ["Без голосов", "будь первым"] : o.isLeader(t) ? ["Лидер", "в голосовании"] : [`${o.rankOf(t)}-е место`, "в голосовании"];

  function signalText(v) {
    const eps = epsOf(v), wait = eps.filter(e => !e.ok).map(e => e.n), left = wait.length;
    if (v.status === "none") return "Ещё не в работе, ждёт команду";
    if (!left) return "Сигнал чистый, всё готово";
    if (v.status === "zero") return `Ещё не начали, ждут ${left} ${episodesWord(left)}`;
    return `Осталось озвучить: ${left < 6 ? wait.join(", ") : `${wait[0]}–${wait.at(-1)}`}`;
  }

  function metaHtml(v) {
    const t = v.t, coming = t.next && new Date(t.next) > new Date();
    return `<span>${esc([t.epsText, t.studio].filter(Boolean).join("  /  "))}</span>${coming ? `<b>${t.nextN} серия выйдет ${whenText(t.next)}</b>` : ""}`;
  }

  function drawFocus() {
    const v = tvs[cur], t = v.t, [m, ...rest] = t.name.split(/:\s*/), sub = rest.join(": "), n = m.length, [p1, p2] = placeText(t);
    const state = { ok: "В эфире", zero: "Нет сигнала", mid: "Идёт озвучка", none: "Ждёт команду" }[v.status], count = t.total ? `${t.done} из ${t.total}` : t.likes ? `За ${t.likes}` : "Нужны голоса";
    hud.className = `hud focus s-${v.status}`;
    hud.style.setProperty("--t", `#${v.tint.getHexString()}`);
    hud.innerHTML = `<div class="ch">${String(v.i + 1).padStart(2, "0")}</div><button type="button" class="back">← Все каналы</button>
      <div class="inf"><div class="rk"><span>${p1}</span><i>${p2}</i></div>
      <h1 style="--fs:${n < 18 ? 84 : n < 30 ? 64 : n < 48 ? 50 : 38}px">${esc(m)}</h1>${sub ? `<p class="sub">${esc(sub)}</p>` : ""}
      <div class="mt">${metaHtml(v)}</div>
      <div class="sig"><div class="pl"><b>${t.total ? Math.round(t.done / t.total * 100) : 0}%</b><span>${signalText(v)}</span></div><canvas width="1240" height="150"></canvas></div>
      <div class="ac vote-actions">${o.voteHtml(t)}<button type="button" class="mr">Подробнее</button>${o.takeHtml(t)}</div></div>
      <div class="tape" aria-hidden="true"><div>${`<span>${state}</span><i></i><span>${count}</span><i></i>`.repeat(12)}</div></div>`;
    q(".back").addEventListener("click", () => go(-1));
    q(".mr").addEventListener("click", () => openText(0));
    o.wire(hud);
  }

  function refreshFocus() {
    if (cur < 0 || toys.on) return;
    const v = tvs[cur];
    q(".pl span").textContent = signalText(v);
    q(".mt").innerHTML = metaHtml(v);
  }

  function openText(page) {
    if (tele || cur < 0 || toys.on) return;
    const v = tvs[cur];
    setHover(null);
    touch();
    root.classList.add("dive");
    teleAt = window.performance.now();
    if (!still) { glitch = .8; v.u.uKick.value = .8; }
    tele = openTeletext(root, { title: v.t, number: v.i + 1, page, still, ready: getDetails(v.t), onClose: closeText, onPage: () => o.openPage(v.t) });
    root.focus({ preventScroll: true });
  }
  function closeText() {
    if (!tele) return;
    tele.close();
    tele = null;
    root.classList.remove("dive");
    touch();
    if (!still) glitch = .7;
    root.focus({ preventScroll: true });
  }

  function go(i) {
    if (tele) closeText();
    if (i >= 0) i = (i + tvs.length) % tvs.length;
    if (toys.on) {
      toys.leave();
      root.classList.remove("near");
      if (i === cur) { home(); return; }
    }
    if (i === cur) return;
    const was = cur;
    cur = i;
    filter = null;
    query = "";
    setHover(null);
    touch();
    if (!still) glitch = 1;
    o.sfx(i < 0 ? "lamp" : "tune");
    root.classList.toggle("zoom", i >= 0);
    o.onFocus?.(i >= 0);
    root.focus({ preventScroll: true });
    if (i < 0) {
      tapes.forEach(a => { a.out = true; });
      fin.uniforms.uTint.value.set("#ffffff");
      tvs[was].u.uMix.value = 1.2;
      drawWall();
      return;
    }
    const v = tvs[i];
    v.off = false;
    zoomAt = window.performance.now() / 1000;
    if (!still) v.u.uKick.value = 1;
    v.knobs[0].userData.r -= Math.PI * 2;
    fin.uniforms.uTint.value.copy(v.tint);
    drawTapes(epsOf(v));
    drawFocus();
    getDetails(v.t).then(d => {
      if (v.full) return;
      v.full = d;
      if (tvs[cur] !== v || tele) return;
      drawTapes(d.eps);
      tapes.forEach(a => { a.t0 = window.performance.now() - 250 + a.k * 30; });
      refreshFocus();
      touch();
    }, () => {});
  }

  function home() {
    touch();
    o.sfx("lamp");
    if (!still) glitch = .6;
    o.onFocus?.(cur >= 0);
    root.focus({ preventScroll: true });
    if (cur < 0) drawWall();
    else { zoomAt = window.performance.now() / 1000; drawFocus(); }
  }
  function near(kind, at) {
    if (tele) closeText();
    if (!toys.can(kind)) return;
    setHover(null);
    if (cur < 0) { filter = null; query = ""; }
    if (!toys.open(kind, at)) return;
    touch();
    o.sfx("camera");
    if (!still) glitch = .6;
    root.classList.add("near");
    o.onFocus?.(true);
    root.focus({ preventScroll: true });
  }
  function leaveToy() {
    if (!toys.on) return;
    toys.leave();
    root.classList.remove("near");
    home();
  }
  async function openTitle(i) {
    leaveToy();
    const n = Math.floor(i / PER_WALL);
    if (n !== wall) await turnWall(n);
    const k = tvs.findIndex(v => v.i === i);
    if (k >= 0) go(k);
  }
  function tip(text, color = "#d7ff3e", ms = 0) {
    const now = window.performance.now();
    if (!ms && now < tipOff) return;
    tipOff = ms ? now + ms : 0;
    lab.hidden = !text;
    if (!text) return;
    lab.style.setProperty("--t", color);
    if (lab.textContent !== text) lab.innerHTML = `<b>${esc(text)}</b>`;
  }
  function setNight(on) {
    night = on;
    o.sfx("lamp");
    touch();
    if (!still) glitch = .45;
  }
  const luck = () => { setTimeout(() => { if (cur < 0 && root.isConnected) go(Math.floor(Math.random() * tvs.length)); }, still ? 0 : 520); };
  const toys = createToys({
    root, hud, cam, scene, room, sfx: o.sfx, radio: o.radio, tvs: () => tvs, cur: () => cur, titles: () => titles, night: () => night, setNight, openTitle, pickRandom: luck, tip, touch,
    close: leaveToy, channel: d => { go(cur + d); near("panel"); }, flash: () => { if (!still) glitch = .5; },
  });
  size();
  const ro = new ResizeObserver(size);
  ro.observe(root);

  const ray = new THREE.Raycaster(), v2 = new THREE.Vector2();
  let targets = [];
  ray.layers.enable(1);
  const collect = () => { targets = []; scene.traverse(x => { if (x.isMesh && x.userData.pick && !["tape", "panel"].includes(x.userData.pick.kind)) targets.push(x); }); };
  collect();
  const shoot = e => {
    const r = cv.getBoundingClientRect();
    v2.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v2, cam);
    return ray;
  };
  const pick = e => {
    const h = shoot(e).intersectObjects(cur < 0 ? targets : [...tapes.map(a => a.g), tvs[cur].board], cur >= 0)[0], p = h?.object.userData.pick;
    return p ? { ...p, at: h.point, ...(p.kind === "folder" ? { i: h.instanceId } : {}) } : null;
  };
  const soon = () => titles.filter(t => t.next && new Date(t.next) > new Date()).sort((a, b) => new Date(a.next) - new Date(b.next))[0];

  function setHover(h) {
    if (h?.kind === hov?.kind && h?.i === hov?.i) return;
    hov = h;
    cv.style.cursor = h ? "pointer" : "";
    lab.hidden = !h;
    touch();
    if (!h) return;
    const tint = i => `#${tvs[i].tint.getHexString()}`, put = (c, a, b) => { lab.style.setProperty("--t", c); lab.innerHTML = `<b>${esc(a)}</b>${b ? `<span>${esc(b)}</span>` : ""}`; };
    if (h.kind === "tv") { const t = tvs[h.i].t; tvs[h.i].knobs[0].userData.r -= Math.PI / 6; put(tint(h.i), t.name, t.total ? `${t.done} из ${t.total}` : `За ${t.likes}`); }
    else if (h.kind === "cat") put("#d7ff3e", "Погладить кота");
    else if (h.kind === "neko") put("#ff5a4c", "Неко", neko.riding ? "катается на пылесосе" : "греется рядом с котом");
    else if (h.kind === "miyabi") put("#57c7d4", "Мияби", "смотрит эфир");
    else if (h.kind === "vac") put("#d7ff3e", "Робот-пылесос", vac.mode === "dock" ? "заряжается" : "убирает студию");
    else if (h.kind === "deck") put("#ff9a6b", "Магнитофон", "радио студии");
    else if (h.kind === "boom") put("#ff9a6b", "Бумбокс", "поймать станцию");
    else if (h.kind === "panel") put(tint(cur), "Покрутить ручки");
    else if (h.kind === "console") put("#d7ff3e", "Поиграть", "«Помехи»");
    else if (h.kind === "cactus") put("#7dffa8", "Рассмотреть кактус");
    else if (h.kind === "folder") { const t = titles[h.i]; put("#d7ff3e", t ? t.name : "Папки тайтлов", t?.total ? `${t.done} из ${t.total}` : ""); }
    else if (h.kind === "garland") put("#ffb444", "Гирлянда", room.garland.mode);
    else if (h.kind === "mug") put("#ffb444", room.stuff.mug.left ? "Глотнуть чаю" : "Чай кончился");
    else if (h.kind === "neon") put("#ffb444", "Вывеска", "цвет и свет");
    else if (h.kind === "next") { const t = soon(); put("#ffb444", t ? `${shortName(t)}: ${t.nextN} серия выйдет ${whenText(t.next)}` : "Новых серий пока не видно"); }
    else { const e = tapes[h.i].ep; put(tint(cur), `${e.n} серия`, e.ok ? "готова" : "ждёт"); }
  }

  root.addEventListener("pointermove", e => {
    const r = root.getBoundingClientRect();
    mx = (e.clientX - r.left) / r.width - .5;
    my = (e.clientY - r.top) / r.height - .5;
    touch();
    ptr = e.target === cv ? { clientX: e.clientX, clientY: e.clientY } : null;
    if (toys.on) { if (ptr) cv.style.cursor = toys.move(shoot(e), e, mx); else tip(null); }
    else if (!ptr) setHover(null);
    else seek = true;
  });
  root.addEventListener("pointerleave", () => { ptr = null; if (toys.on) tip(null); else setHover(null); });
  cv.addEventListener("pointerdown", e => {
    skip = toys.on;
    if (!toys.on || e.button) return;
    cv.setPointerCapture(e.pointerId);
    touch();
    toys.down(shoot(e), e);
  });
  const drop = e => { if (toys.on) toys.up(shoot(e)); };
  cv.addEventListener("pointerup", drop);
  cv.addEventListener("pointercancel", drop);
  cv.addEventListener("click", e => {
    if (skip || toys.on) { root.focus({ preventScroll: true }); return; }
    const h = pick(e);
    root.focus({ preventScroll: true });
    if (!h) return;
    if (h.kind === "tv") go(h.i);
    else if (h.kind === "tape") openText(1);
    else if (h.kind === "garland") { room.garland.next(); o.sfx("lamp"); hov = null; setHover(h); }
    else if (h.kind === "mug") {
      const m = room.stuff.mug;
      if (m.t < 1) return;
      m.t = 0;
      o.sfx(m.left ? "sip" : "page");
      m.left = m.left ? m.left - 1 : 4;
      hov = null;
      setHover(h);
    }
    else if (h.kind === "next") { const i = tvs.findIndex(v => v.t === soon()); if (i >= 0) go(i); }
    else {
      if (h.kind === "cat") { cat.poke(); o.sfx("meow"); }
      near(h.kind, h.kind === "folder" ? books.items[h.i].group : undefined);
    }
  });
  let wheelAt = 0;
  root.addEventListener("wheel", e => {
    if (tele || e.ctrlKey || e.target.closest?.(".tall")) return;
    e.preventDefault();
    if (toys.on) { touch(); toys.wheel(e.deltaY); return; }
    const now = Date.now();
    if (Math.abs(e.deltaY) < 4 || now - wheelAt < 420) return;
    wheelAt = now;
    if (cur < 0) go(hov?.kind === "tv" ? hov.i : 0);
    else go(cur + Math.sign(e.deltaY));
  }, { passive: false });

  function onKey(e) {
    if (!root.isConnected || !root.clientWidth || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    if (document.querySelector(".overlay, .cmdk-overlay") || (e.target !== document.body && !root.contains(e.target))) return;
    touch();
    const eat = () => { e.preventDefault(); e.stopPropagation(); };
    if (tele) { if (tele.key(e.key)) eat(); return; }
    if (toys.on) {
      if (e.key === "Escape") { leaveToy(); eat(); }
      else if (!e.target.closest?.("button, input") && toys.key(e, true)) eat();
      return;
    }
    const inp = q(".find input");
    if (e.target === inp) {
      if (e.key === "Enter") { enter(); eat(); }
      else if (e.key === "Escape") { if (query) { inp.value = query = ""; say(); } else root.focus({ preventScroll: true }); eat(); }
      return;
    }
    const button = e.target.closest?.("button");
    if (e.key === "ArrowRight" || e.key === "ArrowDown") { go(cur + 1); eat(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { go(cur <= 0 ? tvs.length - 1 : cur - 1); eat(); }
    else if (e.key === "Escape") {
      if (cur >= 0) { go(-1); eat(); }
      else if (filter || query) { filter = null; query = ""; drawWall(); eat(); }
    } else if (e.key === "Enter" && cur >= 0 && !button) { openText(0); eat(); }
    else if (inp && e.key.length === 1 && e.key !== " ") inp.focus();
  }
  const offKey = e => { if (toys.on) toys.key(e, false); };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("keyup", offKey, true);

  async function enter() {
    const i = tvs.findIndex(fits), far = i < 0 && away()[0];
    if (far) await turnWall(Math.floor(far.i / PER_WALL));
    const k = far ? tvs.findIndex(v => v.i === far.i) : i;
    if (k >= 0) go(k);
  }

  async function turnWall(n) {
    if (swap) return;
    swap = true;
    tvs.forEach(v => { v.leave = true; });
    if (!still) glitch = 1;
    await new Promise(r => setTimeout(r, still ? 0 : 420));
    const next = await Promise.all(titles.slice(n * PER_WALL, (n + 1) * PER_WALL).map((t, k) => buildTV(ctx, t, n * PER_WALL + k, k)));
    if (!root.isConnected) return;
    tvs.forEach(v => { scene.remove(v.g); dropTV(v); });
    tvs = next.map((v, k) => { v.g.traverse(x => { if (x.userData.pick?.kind === "tv") x.userData.pick = { kind: "tv", i: k }; }); scene.add(v.g); return v; });
    room.dress(tvs);
    wall = n;
    shownMode = -1;
    born = window.performance.now();
    tiles();
    collect();
    size();
    drawWall();
    swap = null;
  }

  const beatOf = () => {
    if (!document.documentElement.dataset.lofiLive) return null;
    const a = [...document.querySelectorAll("#lofi-btn .li-wave i")].map(x => (parseFloat(x.style.height) - 3) / 11 || 0);
    return a.length ? Math.max(a[2] || 0, (a[1] || 0) * .8) : null;
  };

  function scope(c, v, T, beat) {
    const x = c.getContext("2d"), W = c.width, H = c.height, eps = epsOf(v), N = Math.max(1, eps.length), n = 248, bw = W / n, col = `#${v.tint.getHexString()}`;
    x.clearRect(0, 0, W, H);
    x.strokeStyle = "rgba(255,255,255,.16)";
    x.lineWidth = 2;
    for (let i = 1; i < N; i++) { x.beginPath(); x.moveTo(i / N * W, 18); x.lineTo(i / N * W, H - 18); x.stroke(); }
    for (let i = 0; i < n; i++) {
      const k = i / n * N, on = eps[Math.floor(k)]?.ok, env = Math.sin((k % 1) * Math.PI);
      const a = on ? (.2 + .8 * Math.abs(Math.sin(i * .9 + v.u.uSeed.value * 9) * Math.cos(i * .37)) * (.65 + .35 * Math.sin(T * 5 - i * .16)) * (.75 + beat * .5)) * env : still ? .05 : Math.random() * .1 + (Math.random() > .985 ? .4 : 0);
      const h = Math.max(3, a * (H - 22));
      x.fillStyle = on ? col : "rgba(255,255,255,.3)";
      x.fillRect(i * bw, (H - h) / 2, bw * .58, h);
    }
    const f = eps.findIndex(e => !e.ok);
    if (f > 0) { x.fillStyle = "#fff"; x.fillRect(f / N * W - 2, 4, 5, H - 8); }
  }

  const prims = [], packs = [], lamps = [], screens = [], lounge = [room.couch.g, miyabi.root, vac.g];
  let said = "", cosy = 0, held = 0, odd = false;
  const strike = () => { tvs.forEach(v => { v.u.uKick.value = Math.max(v.u.uKick.value, .9); }); if (!still) glitch = Math.max(glitch, .55); touch(); };
  function feed() {
    prims.length = lamps.length = 0;
    tvs.forEach(v => {
      const p = v.g.position, a = v.g.rotation.y, s = v.g.scale.x, c = Math.cos(a), n = Math.sin(a), zf = v.zs * s;
      prims.push({ x: p.x, y: p.y, z: p.z, kind: 10 + v.tile, hx: v.W / 2 * s, hy: v.H / 2 * s, hz: zf, yaw: a, color: v.albedo, dim: v.dim, screen: [v.sx * s, v.sy * s, v.sW / 2 * s, v.sH / 2 * s] });
      if (v.on < .02) return;
      const k = POWER.tv * v.dim * (1 + v.hover * .35);
      lamps.push({ p: { x: p.x + v.sx * s * c + zf * n, y: p.y + v.sy * s, z: p.z - v.sx * s * n + zf * c }, u: { x: v.sW * .47 * s * c, y: 0, z: -v.sW * .47 * s * n }, v: { x: 0, y: v.sH * .46 * s, z: 0 }, c: [k, k, k], tile: v.tile });
    });
    const open = cur < 0 || tvs[cur].g.position.y > 2.6 || Math.abs(tvs[cur].g.position.x - SOFA.x) > 4.6;
    if (lounge[0].visible !== open) { lounge.forEach(g => { g.visible = open; }); if (!still) glitch = Math.max(glitch, .9); }
    const ride = open && neko.riding, fine = ["neko", "miyabi", "vac"].includes(toys.id), pack = (...list) => { const from = prims.length; list.forEach(p => prims.push(...p)); packs.push([from, prims.length]); }, girl = p => fine ? p.prims : p.coarse;
    prims.push(...deck.prims, ...led.prims, ...room.fixed);
    if (mic.mic.visible) prims.push(...mic.prims);
    if (ride) prims.push(...cat.prims);
    else if (open) prims.push(...vac.prims);
    packs.length = 0;
    if (ride) pack(girl(neko), vac.prims);
    else pack(cat.prims, girl(neko));
    if (open) pack(girl(miyabi), girl(room.couch));
    const np = neon.g.position, na = neon.g.rotation.y, nc = Math.cos(na), ns = Math.sin(na), far = cur >= 0 ? .3 : toys.on && toys.id !== "neon" ? .6 : 1, g = neon.power * far;
    lamps.push({ p: { x: np.x, y: np.y + .44, z: np.z }, u: { x: 1.9 * nc, y: 0, z: -1.9 * ns }, v: { x: 0, y: .26, z: 0 }, c: neon.rgb[0].map(k => k * g * neon.lit(0) * POWER.neon), both: true });
    lamps.push({ p: { x: np.x, y: np.y - .42, z: np.z }, u: { x: 1.45 * nc, y: 0, z: -1.45 * ns }, v: { x: 0, y: .28, z: 0 }, c: neon.rgb[1].map(k => k * g * neon.lit(1) * POWER.neon), both: true });
    const lp = led.g.position, la = led.g.rotation.y;
    lamps.push({ p: { x: lp.x + Math.sin(la) * .13, y: lp.y, z: lp.z + Math.cos(la) * .13 }, u: { x: 1.2 * Math.cos(la), y: 0, z: -1.2 * Math.sin(la) }, v: { x: 0, y: .4, z: 0 }, c: [.75 * far, .28 * far, .07 * far] });
    const air = tvs.find(v => v.sign?.visible);
    if (air) { const p = air.g.position, z = p.z + air.sign.position.z + .11; lamps.push({ p: { x: p.x + .1, y: p.y + air.sign.position.y, z }, u: { x: .68, y: 0, z: 0 }, v: { x: 0, y: .16, z: 0 }, c: [4.5, .5, .7] }); }
    for (const [x, y, z, ax, ay, c] of SPOTS) lamps.push(spot(x, y, z, ax, ay, c.map(k => k * POWER.spot * (toys.id === "folders" ? .22 : toys.id === "neko" ? .5 : cur >= 0 || toys.on ? POWER.near : 1) * (1 - dark))));
    if (dark > .01) lamps.push(spot(pos.x + .7, pos.y - .5, pos.z, aimed.x, aimed.y, [24000 * dark, 21000 * dark, 16000 * dark], 190, aimed.z));
    if (cosy > .01) lamps.push({ p: { x: SOFA.x + 4.2, y: 4.4, z: SOFA.z + 2.6 }, u: { x: .62, y: 0, z: -1 }, v: { x: -.5, y: .8, z: -.3 }, c: [9.5, 6.9, 5].map(k => k * cosy * (1 - dark)), both: true });
    const u = tracer.u, d = room.part, fill = (cur >= 0 || toys.on ? 2 : 1) * (1 - dark * .93);
    lamps.push({ p: { x: 1, y: 8.3, z: 17 }, u: { x: -6.2, y: 0, z: 0 }, v: { x: 0, y: 5, z: 0 }, c: d.sky.map(k => (k + .05) * 3.2 * fill) });
    lamps.push({ p: { x: 0, y: 11.5, z: 6 }, u: { x: 6, y: 0, z: 0 }, v: { x: 0, y: .55, z: .8 }, c: [2.3, 1.9, 2.6].map(k => k * fill), both: true });
    u.uNeonC.value.set(np.x, np.y, np.z, g * 1.25);
    u.uNeonR.value.set(ns, nc, 2.2, .9);
    u.uSunDir.value.set(...d.dir).normalize();
    const sunK = (cur >= 0 ? .8 : 1) * POWER.sun * (1 - dark * .9);
    u.uHist.value = dark > .01 ? 7 : 28;
    u.uSun.value.set(...d.sun).multiplyScalar(sunK);
    u.uSky.value.set(...d.sky);
    u.uFog.value = LEVELS[level].fog * d.air;
    haze.uniforms.uK.value = 1;
    tracer.prims(prims, packs);
    tracer.lamps(lamps);
  }

  const order = k => (k * 5) % PER_WALL;
  const stale = () => dayPart().word !== room.part.word;
  let clockAt = 0, last = window.performance.now(), prev = last, raf = 0, beat = 0, stop = false, slow = 0, born = 0, traced = 0;
  function frame(now) {
    if (stop) return;
    if ((!root.isConnected && now - act > 45000) || (!root.clientWidth && !document.hidden && now - act > 180000)) { destroy(); return; }
    raf = requestAnimationFrame(frame);
    if (document.hidden || !root.clientWidth) { last = prev = now; return; }
    if (!born) { born = now; q(".warm")?.remove(); }
    const gap = now - prev;
    prev = now;
    if (busy) { last = now; return; }
    const focused = document.hasFocus(), calm = now - act > 1600 && !glitch && now - born > 2600;
    if (focused && !calm && now - born > 4000) {
      slow = gap > 21 && gap < 400 ? slow + 1 : Math.max(0, slow - .5);
      good = Math.max(0, good + (gap < 18.5 ? gap : gap < 400 ? -gap * 2 : 0));
      if (slow > 50 && level < LEVELS.length - 1) {
        if (now - raised < 40000) hold = Math.min(600000, hold * 3);
        quality(level + 1);
      }
    } else if (focused && calm && level > best && good > hold && cur < 0 && !toys.on) {
      raised = now;
      quality(level - 1);
    }
    if (calm && cur < 0 && !toys.on && now - clockAt > 20000) {
      clockAt = now;
      if (!query && !filter && stale()) { o.onStale?.(); return; }
    }
    if (tele && now - teleAt > 900) { last = now; return; }
    if (toys.id === "game") touch();
    if (still && now - act > 700) { last = now; return; }
    const step = calm ? (focused ? 1000 / 60 : 1000 / 30) : 0;
    if (now - last < step - 1.5) return;
    const dt = Math.min(.05, (now - last) / 1000), T = still ? 12 : now / 1000, mu = beatOf(), ease = k => still ? 1 : 1 - Math.exp(-dt * k);
    last = now;
    beat += ((mu === null ? .3 : mu) - beat) * ease(16);
    if (!still) { px += (mx - px) * ease(4); py += (my - py) * ease(4); }
    if (toys.on) toys.aim(tp, tl, px, py, ease);
    else if (cur < 0) { tp.set(px * 3.4, 4.55 - py * 1.4, Math.max(15.6, 29.2 / cam.aspect)); tl.set(px * 1.1, 3.95, 0); }
    else {
      const v = tvs[cur], g = v.g, vw = tele ? v.sW * .9 : v.W / .43, d = vw / (2 * Math.tan(20 * Math.PI / 180) * cam.aspect);
      if (tele) tl.set(g.position.x + v.sx, g.position.y + v.sy, g.position.z + v.W * .33);
      else tl.set(g.position.x - .235 * vw, g.position.y - vw / cam.aspect * .085, g.position.z + v.W * .33);
      tp.copy(tl);
      tp.z += d;
      if (!tele) { tp.x += px * .5; tp.y -= py * .3; }
    }
    const e = ease(toys.on ? 4.4 : cur < 0 ? 3.2 : tele ? 7 : 4.6);
    pos.lerp(tp, e);
    look.lerp(tl, e);
    cam.position.copy(pos);
    cam.lookAt(look);
    cam.rotateZ((tp.x - pos.x) * .012);
    const rs = o.radio?.state() || null, id = toys.id, wide = cur < 0 && !id, slowdown = still ? 0 : dt;
    toys.tick(T, dt, now);
    if (tipOff && now > tipOff) { tipOff = 0; tip(null); }
    const modeNow = picture.value.z;
    tvs.forEach((v, i) => {
      const on = i === cur, over = hov?.kind === "tv" && hov.i === i, live = !v.leave && (cur >= 0 || fits(v)), ready = now - born > 500 + order(i) * 110, goal = live && !v.off && (ready || still) ? 1 : 0, back = id === "game" ? (v.tile === 6 ? 1 : .08) : id && id !== "panel" ? .42 : cur >= 0 && !on ? .1 : 1;
      if (v.sign) v.sign.visible = !on && live && v.status === "ok" && (id !== "game" || v.tile !== 6);
      v.on = still ? goal : v.on + Math.sign(goal - v.on) * Math.min(Math.abs(goal - v.on), dt * (goal ? 2.6 : 3.4));
      if (v.on !== goal) touch();
      if (v.note && now > v.note) { v.note = 0; v.paint(); }
      v.dim += (back * (1 - dark * .5) - v.dim) * ease(7);
      if (on || shownMode !== modeNow) v.sink(on ? dt : 9, modeNow);
      v.hover += ((over ? 1 : 0) - v.hover) * ease(10);
      v.led.visible = v.on > .5 || T % 2 < 1;
      v.u.uOn.value = v.on;
      v.u.uT.value = T % 1000;
      v.u.uDim.value = v.dim;
      v.u.uHover.value = v.hover;
      v.u.uKick.value = Math.max(0, v.u.uKick.value - dt * 1.9);
      v.light.intensity = (v.status === "zero" ? 2.2 + (still ? 1 : Math.random() * 2) : 4.2 + beat * 2.4) * v.dim * v.on * (1 + v.hover * .6);
      v.g.rotation.y = v.base * (on ? .2 : 1) + v.hover * px * .25;
      v.g.scale.setScalar(1 + v.hover * .045);
      v.knobs.forEach(k => { k.rotation.z += (k.userData.r - k.rotation.z) * ease(9); });
      if (!on) v.u.uMix.value = Math.min(1.2, v.u.uMix.value + dt * 2);
    });
    shownMode = modeNow;
    if (cur >= 0 && tvs[cur].two && !still) { const u = tvs[cur].u.uMix, goal = (T - zoomAt) % 11 < 6 ? 1.2 : -.2; u.value += Math.sign(goal - u.value) * Math.min(Math.abs(goal - u.value), dt * 2.6); }
    const fl = !still && Math.random() > .996 ? .4 : 1;
    dark += ((night ? 1 : 0) - dark) * ease(6);
    if (night) touch();
    if (dark > .01) {
      ray.setFromCamera(v2.set(mx * 2, -my * 2), cam);
      const z = cur < 0 ? 1 : look.z;
      aim.copy(ray.ray.direction).multiplyScalar((z - pos.z) / ray.ray.direction.z).add(pos);
      aimed.lerp(aim, ease(14));
      torch.position.set(pos.x + .7, pos.y - .5, pos.z);
      torch.target.position.copy(aimed);
    }
    torch.intensity = dark * 60;
    neon.tick(T, Math.min(1, .78 + beat * .3) * fl * (1 - dark * .97), still);
    neon.l.intensity = (16 + beat * 22) * fl * (cur >= 0 ? .25 : 1) * (1 - dark * .92);
    rays.uStrip.value.setRGB(1, .6, .34).multiplyScalar(STRIP * (id ? id === "folders" ? .12 : .3 : cur >= 0 ? .4 : 1) * (1 - dark * .96));
    ctx.mats.strip.color.copy(rays.uStrip.value).multiplyScalar(.9);
    cat.rim.intensity = (tracing() ? 8 : 6) * (id === "cat" ? .6 : 1) * (1 - dark * .92);
    mic.mic.visible = wide;
    rack.visible = !id;
    mic.mic.position.y = 3.1 + Math.sin(T * .9) * .03;
    room.weather.tick(T, still ? 0 : dt);
    room.garland?.tick(T);
    if (room.garland) room.garland.all.visible = id !== "cactus";
    room.stuff.tick(T, dt, beat, rs);
    if (!id) books.pull = hov?.kind === "folder" ? hov.i : -1;
    books.tick(dt);
    if (cur < 0) { cat.tick(T, id === "cat" ? dt : slowdown, mx, my, hov?.kind === "cat", !id && now - act > 20000, id === "cat", o.sfx); led.tick(T); }
    if (cur < 0) {
      tvs.forEach((v, i) => { const s = screens[i] ||= { tint: v.tint }; s.x = v.g.position.x + v.sx; s.y = v.g.position.y + v.sy; s.z = v.g.position.z + v.zs; s.tint = v.tint; s.live = v.on > .5 && v.status !== "zero"; });
      screens.length = tvs.length;
      cosy += ((id === "miyabi" || neko.riding && (id === "neko" || id === "vac") ? 1 : id === "vac" ? .4 : 0) - cosy) * (1 - Math.exp(-dt * 3));
      const own = id === "neko" || id === "miyabi" || id === "vac", step2 = own ? dt : slowdown, air = { mx, my, cam, still, beat: mu === null ? 0 : beat, dark, torch, power: neon.power, neon: neon.rgb, sun: room.part.sun, part: room.part.sign, late: room.part.sign === "vecher" || room.part.sign === "noch", quiet: !!id && !own, sfx: o.sfx, renderer, screens, pick: hov?.kind === "tv" ? hov.i : -1, strike };
      held += step2;
      if (own || dt > .009 || (odd = !odd)) {
        const go = held;
        held = 0;
        if (["hug", "slash"].includes(miyabi.actor.name)) vac.away();
        vac.tick(T, go, { ...air, close: id === "vac" || id === "neko" });
        neko.tick(T, go, { ...air, close: id === "neko" || (id === "vac" && neko.riding), greet: id === "neko", over: hov?.kind === "neko", sleepy: !id && now - act > 20000 });
        miyabi.tick(T, go, { ...air, close: id === "miyabi", greet: true, over: hov?.kind === "miyabi", sleepy: !id && now - act > 45000 });
      }
      const who = [neko, miyabi].find(a => a.line), line = who ? who.line : "";
      if (line !== said) { said = line; speech.hidden = !line; if (line) speech.innerHTML = `<i>${who === neko ? "Неко" : "Мияби"}</i><b>${esc(line)}</b>`; }
    }
    deck.tick(T, dt, beat, mu !== null && !still, rs);
    key.intensity += ((id ? KEYS_AT[id] || 0 : cur >= 0 ? 9 : 0) - key.intensity) * ease(5);
    key.position.set(...(id ? [1.9, 1.8, .2] : [.6, 1.4, .5]));
    tapes.forEach(a => {
      const k = still ? 1 : 1 - Math.pow(1 - Math.min(1, Math.max(0, (now - a.t0) / 620)), 4);
      a.up += ((hov?.kind === "tape" && hov.i === a.k ? 1 : 0) - a.up) * ease(12);
      a.g.position.y = a.out ? a.g.position.y - (still ? 9 : dt * 5) : a.lo + (a.y - a.lo) * k + Math.sin(T * 1.4 + a.k * .7) * .008 + a.up * .05;
      a.g.rotation.set(-.08 + (1 - k) * 1.6 - a.up * .12, px * .35 + .06, (1 - k) * .6 + a.up * .035);
      a.g.scale.setScalar(1 + a.up * .05);
      a.reels.forEach(r => { r.rotation.z = -T * (2.4 + a.up * 4) - a.k; });
    });
    const cs = hud.querySelector("canvas");
    if (cs && !tele) scope(cs, tvs[cur], T, beat);
    glitch = still ? 0 : Math.max(0, glitch - dt * 2.4);
    fin.uniforms.uG.value = glitch * glitch;
    fin.uniforms.uT.value = T % 1000;
    bloom.strength = .25 + beat * .14;
    if (tracing()) {
      if (now - traced > 1000 / (calm ? 40 : LEVELS[level].hz) - 2) {
        traced = now;
        renderer.setRenderTarget(atlas);
        renderer.render(flat, flatCam);
        renderer.setRenderTarget(null);
        feed();
        tracer.render(scene, cam);
        haze.uniforms.tHaze.value = tracer.fog;
      }
    }
    if (!tele && (cur < 0 || tvs[cur].row === 0)) room.mirror.render(renderer, cam, !id && cur < 0 && dt < .009);
    composer.render(dt);
    if (ptr && !tele && !id && now - peek > (seek ? 16 : 140)) { peek = now; seek = false; if (cur < 0 || now - zoomAt * 1000 > 900) setHover(pick(ptr)); }
    if (hov || (id && !lab.hidden)) placeLabel();
  }

  const LABELS = { cat, neko, miyabi, vac, deck, neon, next: led };
  function placeLabel() {
    if (toys.on) {
      if (!ptr) { tip(null); return; }
      const r = root.getBoundingClientRect(), half = lab.offsetWidth / 2 + 12;
      lab.style.transform = `translate(${Math.max(half, Math.min(r.width - half, ptr.clientX - r.left))}px,${Math.max(20, ptr.clientY - r.top - 64)}px) translate(-50%,-30%) rotate(-2.5deg)`;
      return;
    }
    if (hov.kind === "tv") { const v = tvs[hov.i]; vA.set(v.g.position.x, v.g.position.y - v.H / 2, v.g.position.z + v.W * .33); }
    else if (hov.kind === "tape") tapes[hov.i].g.getWorldPosition(vA);
    else if (hov.kind in LABELS) vA.set(...LABELS[hov.kind].label);
    else vA.copy(hov.at);
    vA.project(cam);
    const w = root.clientWidth, half = lab.offsetWidth / 2 + 12, x = Math.max(half, Math.min(w - half, (vA.x * .5 + .5) * w)), y = (-vA.y * .5 + .5) * root.clientHeight - (hov.kind === "tape" ? 130 : hov.kind in LABELS || hov.kind === "tv" ? 0 : 70);
    lab.style.transform = `translate(${x}px,${y}px) translate(-50%,-30%) rotate(-2.5deg)`;
  }

  const mo = new MutationObserver(() => { still = isStill(); root.classList.toggle("still", still); touch(); });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });

  function dropTV(v) {
    v.g.traverse(x => {
      x.geometry?.dispose();
      if (x.material?.isShaderMaterial) x.material.dispose();
    });
    v.u.tA.value.dispose();
    v.u.tB.value.dispose();
    v.u.tO.value.dispose();
  }

  function destroy() {
    if (stop) return;
    stop = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    mo.disconnect();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("keyup", offKey, true);
    toys.dispose();
    neon.dispose();
    cat.dispose();
    neko.dispose();
    miyabi.dispose();
    vac.dispose();
    room.mirror.dispose();
    tele?.close();
    dropTapes(rack, tapes);
    tvs.forEach(dropTV);
    scene.traverse(x => {
      x.geometry?.dispose();
      if (x.material) [x.material].flat().forEach(m => { m.map?.dispose(); m.bumpMap?.dispose(); m.dispose(); });
    });
    ctx.kit.dispose();
    tracer?.dispose();
    atlas.dispose();
    tileGeo.dispose();
    pm.dispose();
    composer.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    root.remove();
    o.onDestroy?.();
  }

  const board = () => { const t = soon(); led.say(t ? `СКОРО  ${shortName(t).toUpperCase()}, ${t.nextN} СЕРИЯ ${whenText(t.next).toUpperCase()}` : "СЛЕДИМ ЗА ЭФИРОМ"); };
  board();
  await warm();
  if (!root.isConnected) { destroy(); return null; }
  drawWall();
  raf = requestAnimationFrame(frame);
  root.focus({ preventScroll: true });

  return {
    get stale() { return stale(); },
    destroy,
    update(list) {
      titles = list || o.titles();
      tvs.forEach(v => {
        const t = titles[v.i];
        if (!t) return;
        const vote = t.my_vote, old = v.vote ?? v.t.my_vote;
        v.t = t;
        v.vote = vote;
        v.sync();
        if (vote !== old) {
          details.delete(t.id);
          v.paint(vote === 1 ? ["ГОЛОС ЗА", "#12a150"] : vote === -1 ? ["ГОЛОС ПРОТИВ", "#c8142e"] : ["ГОЛОС СНЯТ", "#3a3448"]);
          v.note = window.performance.now() + 1500;
          if (!still) { v.u.uKick.value = .6; glitch = Math.max(glitch, .4); }
          v.knobs.forEach(k => { k.userData.r -= .9; });
        }
      });
      board();
      books.name(titles);
      if (toys.on) { touch(); return; }
      if (cur < 0) drawWall();
      else {
        const [a, b] = placeText(tvs[cur].t);
        q(".rk span").textContent = a;
        q(".rk i").textContent = b;
        refreshFocus();
      }
      touch();
    },
    show(where) { where.replaceChildren(root); prev = last = window.performance.now(); touch(); root.focus({ preventScroll: true }); },
  };
}
