import * as THREE from "three";
import { canvas, tex, picture, shortName } from "./night-kit.js";
import { createGame, GW, GH } from "./night-game.js";
import { NEON_COLORS } from "./night-sign.js";
import { SOFA } from "./night-sofa.js";
import { LINES } from "./night-voice.js";

const SEEN = "project_night_seen";
const PICTURE = "project_night_picture";
const BEST = "project_night_arcade";
const MODES = ["Цвет", "Ч/Б", "Янтарь", "Зелёный"];
const TAN = Math.tan(20 * Math.PI / 180);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
const read = (k, d) => { try { return JSON.parse(window.localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
const write = (k, v) => { try { window.localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const V = (x, y, z) => new THREE.Vector3(x, y, z);

export function loadPicture() {
  const p = read(PICTURE, {});
  picture.value.set(clamp(+p.bright || 1, .4, 1.6), clamp(p.color ?? 1, 0, 2), clamp(p.mode | 0, 0, 3), clamp(p.noise ?? 1, 0, 1));
}

export function createToys(a) {
  const { hud, cam, room, sfx, radio } = a;
  let toy = null, yaw = 0, pitch = 0, zoom = 1, sy = 0, sp = 0, sz = 1, grab = null, moved = 0, syncAt = 0, last = null, mx = 0;
  const seen = new Set(read(SEEN, []));
  const savePicture = () => write(PICTURE, { bright: picture.value.x, color: picture.value.y, mode: picture.value.z, noise: picture.value.w });
  const world = (o, x, y, z) => { o.updateWorldMatrix(true, false); return o.localToWorld(V(x, y, z)); };
  const rs = () => radio?.state() || null;
  const radioLine = s => s.status === "idle" ? "Тишина. Нажми «Играть»" : s.text;

  const deck = {
    id: "deck", name: "Магнитофон", tip: "Клавиши нажимаются, ручки крутятся мышью",
    view: () => ({ c: V(7.9, 4.2, 1.1), w: 3.5, h: 1.76, yaw: -.1, pitch: .03 }), limit: [-.55, .4, -.12, .4],
    hits: () => room.deck.hits,
    title: () => radio ? radio.stations[rs().index].name : "Радио недоступно",
    sub: () => radio ? `${radio.stations[rs().index].note} / ${radioLine(rs())}` : "",
    controls: () => radio ? [
      { t: "acts", list: [["Назад", () => deck.key(0)], [() => rs().on ? "Стоп" : "Играть", () => deck.key(1), () => rs().on], ["Вперёд", () => deck.key(2)]] },
      { t: "range", label: "Громкость", get: () => rs().volume, set: v => radio.setLevel("volume", v) },
      { t: "range", label: "Треск винила", get: () => rs().crackle, set: v => radio.setLevel("crackle", v) },
      { t: "range", label: "Дождь", get: () => rs().rain, set: v => radio.setLevel("rain", v) },
    ] : [],
    key(i) {
      room.deck.push(i);
      sfx("clack");
      if (!radio) return;
      const s = rs();
      if (i === 0) radio.pick(s.index - 1);
      else if (i === 1) radio.toggle();
      else if (i === 2) radio.pick(s.index + 1);
      else if (i === 3) { if (s.on) radio.toggle(); }
      else radio.setLevel("rain", s.rain > .02 ? 0 : .5);
    },
    say: p => p.id === "key" ? ["Назад", "Играть или стоп", "Вперёд", "Стоп", "Дождь"][p.i] : p.id === "knob" ? [`Громкость ${Math.round(rs()?.volume * 100)}%`, `Треск винила ${Math.round(rs()?.crackle * 100)}%`][p.i] : "Катушки: играть или стоп",
    press(h, p) { if (p.id === "key") deck.key(p.i); else if (p.id === "reel") deck.key(1); else return true; return false; },
    drag(dx, dy, p) { if (radio && p.id === "knob") { const k = p.i ? "crackle" : "volume"; radio.setLevel(k, rs()[k] + (dx - dy) * .004); } },
  };

  const boom = {
    id: "boom", name: "Бумбокс", tip: "Тяни красную стрелку по шкале и отпусти на станции",
    ready: () => !!room.stuff.boom,
    view: () => ({ c: world(room.stuff.boom.g, 0, .4, .16), w: 3, h: 1.4, yaw: -.1, pitch: .06 }), limit: [-.5, .5, -.1, .5],
    hits: () => room.stuff.boom.hits,
    title: () => radio ? radio.stations[boom.near()].name : "Радио недоступно",
    sub: () => radio ? `${radio.stations[boom.near()].note} / ${radioLine(rs())}` : "",
    near: () => clamp(Math.round(room.stuff.boom.tune * 8 - .5), 0, 7),
    controls: () => radio ? [
      { t: "chips", tall: true, list: radio.stations.map(s => s.name), get: () => rs().index, set: i => { radio.pick(i); sfx("clack"); } },
      { t: "range", label: "Громкость", get: () => rs().volume, set: v => radio.setLevel("volume", v) },
    ] : [],
    say: p => p.id === "key" ? ["Включить или выключить", "Станция назад", "Станция вперёд", "Дождь", "Треск винила", "Случайная станция"][p.i] : p.id === "knob" ? [`Громкость ${Math.round(rs()?.volume * 100)}%`, `Дождь ${Math.round(rs()?.rain * 100)}%`][p.i] : p.id === "tune" ? radio?.stations[boom.near()].name : "",
    press(h, p) {
      const b = room.stuff.boom, s = rs();
      if (p.id === "tune") { b.hand = true; boom.slide(h); return true; }
      if (p.id !== "key") return true;
      b.push(p.i);
      sfx("clack");
      if (!radio) return false;
      [() => radio.toggle(), () => radio.pick(s.index - 1), () => radio.pick(s.index + 1), () => radio.setLevel("rain", s.rain > .02 ? 0 : .5), () => radio.setLevel("crackle", s.crackle > .02 ? 0 : .5), () => radio.pick(s.index + 1 + Math.floor(Math.random() * 7))][p.i]();
      return false;
    },
    slide(h) {
      const b = room.stuff.boom, was = b.tune;
      if (h) b.tune = clamp((b.g.worldToLocal(h.point.clone()).x + .38) / .76, .02, .98);
      if (Math.abs(b.tune - was) > .004) { sfx("hiss"); b.static = 1; }
    },
    drag(dx, dy, p, h) { if (p.id === "tune") boom.slide(h); else if (radio && p.id === "knob") { const k = p.i ? "rain" : "volume"; radio.setLevel(k, rs()[k] + (dx - dy) * .004); } },
    drop(p) { if (p?.id !== "tune") return; const b = room.stuff.boom, i = boom.near(); b.hand = false; if (!radio) return; if (i !== rs().index || !rs().on) radio.pick(i); sfx("clack"); },
    leave() { if (room.stuff.boom) room.stuff.boom.hand = false; },
  };

  const panel = {
    id: "panel", name: "Ручки телевизора", tip: "Настройка общая для всех каналов",
    tv: () => a.tvs()[a.cur()],
    view() { const v = panel.tv(), W = v.W; return v.side ? { c: world(v.g, v.sx + v.sW / 2 + W * .05, W * .05, W * .33), w: W * .98, h: W * .5, yaw: 0, pitch: .02 } : { c: world(v.g, W * .2, -W * .25, W * .33), w: W * .92, h: W * .44, yaw: 0, pitch: .05 }; },
    limit: [-.5, .5, -.15, .5],
    hits: () => [...panel.tv().knobs, panel.tv().keys],
    title: () => shortName(panel.tv().t),
    sub: () => panel.tv().off ? "Телевизор выключен" : `Режим: ${MODES[picture.value.z]}`,
    controls: () => [
      { t: "chips", list: MODES, get: () => picture.value.z, set: i => panel.mode(i) },
      { t: "range", label: "Яркость", get: () => (picture.value.x - .4) / 1.2, set: v => { picture.value.x = .4 + v * 1.2; savePicture(); } },
      { t: "range", label: "Насыщенность", get: () => picture.value.y / 2, set: v => { picture.value.y = v * 2; savePicture(); } },
      { t: "range", label: "Помехи", get: () => picture.value.w, set: v => { picture.value.w = v; savePicture(); } },
      { t: "acts", list: [[() => panel.tv().off ? "Включить" : "Выключить", () => panel.power()], ["Как было", () => { picture.value.set(1, 1, 0, 1); savePicture(); sfx("lamp"); }]] },
    ],
    mode(i) { picture.value.z = i; panel.tv().u.uKick.value = .7; panel.tv().press(i); savePicture(); sfx("clack"); },
    power() { const v = panel.tv(); v.off = !v.off; v.press(4); sfx(v.off ? "lamp" : "tune"); },
    what: i => panel.tv().side ? ["channel", "bright"][i] : ["bright", "noise"][i],
    say: p => p.id === "tkey" ? (p.i === 4 ? "Питание" : MODES[p.i]) : { channel: "Переключить канал", bright: `Яркость ${Math.round((picture.value.x - .4) / 1.2 * 100)}%`, noise: `Помехи ${Math.round(picture.value.w * 100)}%` }[panel.what(p.i)],
    press(h, p) { if (p.id !== "tkey") { panel.turn = 0; return true; } if (p.i === 4) panel.power(); else panel.mode(p.i); return false; },
    drag(dx, dy, p) {
      const k = (dx - dy) * .006, w = panel.what(p.i);
      if (w === "bright") picture.value.x = clamp(picture.value.x + k, .4, 1.6);
      else if (w === "noise") picture.value.w = clamp(picture.value.w + k, 0, 1);
      else {
        panel.turn += dx - dy;
        panel.tv().knobs[0].userData.r -= (dx - dy) * .012;
        if (Math.abs(panel.turn) > 70) { const d = Math.sign(panel.turn); grab = null; a.channel(d); }
        return;
      }
      savePicture();
    },
    tick() { const v = panel.tv(); v.knobs.forEach((k, i) => { const w = panel.what(i); if (w === "bright") k.userData.r = (1 - picture.value.x) * 3.6; else if (w === "noise") k.userData.r = (.5 - picture.value.w) * 4.6; }); },
  };

  const gc = document.createElement("canvas"), film = new THREE.DataTexture(new Uint8Array(GW * GH * 4), GW, GH);
  gc.width = GW;
  gc.height = GH;
  const gx = gc.getContext("2d", { willReadFrequently: true });
  film.colorSpace = THREE.SRGBColorSpace;
  film.flipY = true;
  film.minFilter = film.magFilter = THREE.LinearFilter;
  const game = createGame(gx, {
    best: () => +read(BEST, 0) || 0,
    save: n => { if (n > (+read(BEST, 0) || 0)) write(BEST, n); },
    title: n => { const l = a.tvs().filter(v => v.art); return l.length ? l[n % l.length] : null; },
    top: () => a.titles().slice().sort((x, y) => y.likes - x.likes).map(t => ({ name: shortName(t), likes: t.likes })),
    sfx,
  });
  const held = new Set();
  const play = {
    id: "game", name: "Приставка", tip: "Мышь или стрелки двигают антенну, клик или пробел запускает сигнал", bare: true,
    ready: () => !!play.tv() && !!room.stuff.pad,
    tv: () => a.tvs().find(v => v.tile === 6),
    view() { const v = play.tv(); return { c: world(v.g, v.sx, v.sy + v.H * .03, v.zs), w: v.sW * 1.62, h: v.sH * 1.4, yaw: v.g.rotation.y, pitch: 0, flat: true }; },
    limit: [0, 0, 0, 0],
    hits: () => [play.tv().scr],
    title: () => "Помехи", sub: () => `Счёт ${game.score()} / рекорд ${+read(BEST, 0) || 0}`,
    controls: () => [],
    enter() {
      const v = play.tv();
      room.stuff.held = 1;
      held.clear();
      game.start();
      play.own = v.u.tO.value;
      play.owner = v;
      play.wait = 0;
      v.u.tO.value = film;
      v.u.uKick.value = 1;
    },
    press() { if (game.mode === "idle") game.start(); else game.press(); return false; },
    move() { if (!held.size) game.steer(clamp(.5 + mx * 1.62, 0, 1)); },
    key(e, down) {
      const side = { ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1 }[e.code];
      if (side) { if (down) held.add(side); else held.delete(side); game.hold(held.size ? [...held].at(-1) : 0); return true; }
      if (e.code !== "Space" && e.code !== "Enter") return false;
      if (down && !e.repeat) play.press();
      return true;
    },
    tick(T, dt) {
      const v = play.tv(), p = [...(window.navigator.getGamepads?.() || [])].find(Boolean);
      if (!v) return;
      if (p) {
        const x = p.buttons[14]?.pressed ? -1 : p.buttons[15]?.pressed ? 1 : Math.abs(p.axes[0]) > .25 ? p.axes[0] : 0, fire = p.buttons[0]?.pressed;
        if (x || play.stick) game.hold(x);
        if (fire && !play.fire) play.press();
        play.stick = !!x;
        play.fire = fire;
      }
      play.wait += dt;
      if (play.wait > .0078) { game.draw(T, Math.min(play.wait, .033)); play.wait = 0; film.image.data.set(gx.getImageData(0, 0, GW, GH).data); film.needsUpdate = true; }
      v.u.uSig.value = 1;
      room.stuff.lean = held.size ? -[...held].at(-1) : play.stick ? -Math.sign(p.axes[0] || 0) : 0;
    },
    leave() { room.stuff.held = 0; game.stop(); held.clear(); play.owner.u.tO.value = play.own; play.owner.sync(); },
  };

  const pet = {
    id: "cat", name: "Кот", tip: "Води мышью по шёрстке. Пустое место тянет камеру, колёсико приближает",
    view: () => ({ c: room.cat.at.clone(), w: 3.1, h: 1.74, yaw: -.12, pitch: .03 }), limit: [-.7, .5, -.1, .5],
    hits: () => room.cat.hits,
    title: () => { const c = room.cat; return c.upset > .35 ? "Хвост не трогать!" : c.joy > .75 ? "Растаял" : c.joy > .3 ? "Мурчит" : c.joy > .06 ? "Присматривается" : "Ждёт, когда погладят"; },
    sub: () => room.cat.strokes ? `Поглажен ${room.cat.strokes} ${[2, 3, 4].includes(room.cat.strokes % 10) && ![12, 13, 14].includes(room.cat.strokes % 100) ? "раза" : "раз"}` : "Ещё ни разу не гладили",
    controls: () => [{ t: "bar", label: "Мурчание", get: () => room.cat.joy }, { t: "acts", list: [["Пусть выберет тайтл", () => { room.cat.poke(); sfx("meow"); a.pickRandom(); }]] }],
    say: () => "",
    press(h) { room.cat.touch(h); return true; },
    move(h, down) {
      if (!h) { room.cat.release(); last = null; return; }
      if (last) room.cat.pet(h, Math.min(.2, last.distanceTo(h.point)) * (down ? 1 : .45));
      else room.cat.touch(h);
      last = (last || V(0, 0, 0)).copy(h.point);
    },
    drag() { },
    leave() { room.cat.release(); last = null; },
  };

  const petting = who => ({
    press(h) { room[who].touch(h); return true; },
    move(h, down) {
      if (!h) { room[who].release(); last = null; return; }
      if (last) room[who].pet(h, Math.min(.2, last.distanceTo(h.point)) * (down ? 1 : .5));
      else room[who].touch(h);
      last = (last || V(0, 0, 0)).copy(h.point);
    },
    drag() { },
    leave() { room[who].release(); last = null; },
    close: () => room[who].close(),
    say: () => "",
    soft: true,
  });
  const moves = (who, list) => ({ t: "acts", list: list.map(([s, k]) => [s, () => room[who].act(k), () => room[who].mood === k]) });
  const speak = who => ({ t: "acts", label: "Реплики", list: Object.entries(LINES).map(([k, l]) => [l.label, () => room[who].say(k), () => room[who].said === k]) });

  const MOODS = { idle: "Греется под вывеской", wash: "Умывается", blep: "Дразнится", mlem: "Облизывается", yawn: "Зевает", nya: "Ня!", hiss: "Хвост не трогать!", joy: "Жмурится от счастья", nap: "Дремлет", stroke: "Гладит кота", peek: "Разглядывает тебя", hug: "Обнимает", ridehug: "Обнимает", hello: "Машет тебе", love: "Засмущалась", welcome: "Встречает", leap: "Прыгает!", leapup: "Прыгает!", ride: "Едет на пылесосе" };
  const girl = {
    ...petting("neko"),
    id: "neko", name: "Неко", tip: "Гладь по голове мышью. Пустое место тянет камеру, колёсико приближает",
    view: () => ({ c: room.neko.at, w: 3.3, h: room.neko.state.base === "ride" ? 2.35 : 1.72, yaw: -.1, pitch: room.neko.state.base === "ride" ? .16 : .05 }), limit: [-.6, .55, -.02, .4],
    hits: () => room.neko.hits,
    title: () => MOODS[room.neko.mood] || MOODS.idle,
    sub: () => "Нэкомия Мана, «Хитрые зайцы»",
    controls: () => [{ t: "bar", label: "Довольна", get: () => room.neko.joy }, moves("neko", [["Обнять", "hug"], ["Умыться", "wash"], ["Язык", "blep"], ["Облизнуться", "mlem"], ["Зевнуть", "yawn"], ["Ня", "nya"], ["Фыркнуть", "hiss"], ["Погладить кота", "stroke"]]), speak("neko"), { t: "acts", list: [["Прокатиться на пылесосе", () => room.neko.ride(), () => room.neko.riding]] }],
  };

  const FOX = { idle: "Смотрит эфир", keen: "Увлеклась серией", calm: "Задремала", listen: "Прислушивается", stretch: "Потягивается", slash: "Иай!", bow: "Кланяется", shy: "Засмущалась", pat: "Гладит духа", hug: "Обнимает", hello: "Машет тебе", love: "Признаётся", welcome: "Встречает" };
  const fox = {
    ...petting("miyabi"),
    id: "miyabi", name: "Мияби", tip: "Гладь по голове мышью. Наведи на телевизор на стене, и она посмотрит туда же",
    view: () => { const up = room.miyabi.lift, c = room.miyabi.at; c.y += up * .72; return { c, w: 3.4 + up * .5, h: 1.85 + up * .75, yaw: .98, pitch: .07 }; }, limit: [-.65, .4, -.04, .4],
    hits: () => room.miyabi.hits,
    title: () => FOX[room.miyabi.mood] || FOX.idle,
    sub: () => "Хосими Мияби, «Отдел 6»",
    controls: () => [moves("miyabi", [["Обнять", "hug"], ["Удар катаной", "slash"], ["Погладить духа", "pat"], ["Потянуться", "stretch"], ["Прислушаться", "listen"], ["Смутить", "shy"], ["Поклон", "bow"]]), speak("miyabi")],
  };

  const VAC = { dock: "На зарядке", clean: "Убирает студию", leave: "Выезжает", home: "Едет на базу", pause: "Пауза", ride: "Везёт Неко" };
  const robot = {
    id: "vac", name: "Робот-пылесос", tip: "Пустое место тянет камеру, колёсико приближает",
    view: () => ({ c: room.neko.riding && room.neko.state.base === "ride" ? room.neko.at : V(room.vac.at.x, .42, room.vac.at.z), w: 3.2, h: room.neko.state.base === "ride" ? 2.35 : 1.6, yaw: .05, pitch: room.neko.state.base === "ride" ? .16 : .26 }), limit: [-.7, .7, -.12, .5],
    hits: () => room.vac.hits,
    title: () => VAC[room.vac.mode], sub: () => `Убрано ${room.vac.state.area.toFixed(1).replace(".", ",")} м² за сеанс`,
    controls: () => [{ t: "bar", label: "Заряд", get: () => room.vac.state.power }, { t: "acts", list: [[() => ["dock", "pause"].includes(room.vac.mode) ? "Пуск" : "Пауза", () => { if (room.vac.mode === "dock") room.vac.start(); else room.vac.pause(); sfx("beep"); }], ["На базу", () => { room.vac.home(); sfx("beep"); }], ["Сигнал", () => { room.vac.beep(); sfx("beep"); }], ["Позвать Неко", () => { if (room.neko.ride()) sfx("nya"); }, () => room.neko.riding]] }],
    say: () => "Нажми: пуск или пауза",
    press() { if (room.vac.mode === "dock") room.vac.start(); else room.vac.pause(); sfx("beep"); return false; },
    close: () => room.neko.riding ? room.neko.close() : null,
  };

  const cactus = {
    id: "cactus", name: "Кактус", tip: "Тяни мышью, чтобы повернуть горшок. Иголки настоящие",
    ready: () => !!room.stuff.cactus,
    view: () => ({ c: world(room.stuff.cactus.g, 0, .43, 0), w: 1.85, h: .96, yaw: 0, pitch: .07 }), limit: [-.4, .4, -.14, .06],
    hits: () => room.stuff.cactus.hits,
    title: () => { const c = room.stuff.cactus; return c.wet < .12 ? "Хочет пить" : c.open > 1 ? `Цветёт: ${c.open} ${c.open < 5 ? "цветка" : "цветков"}` : "Цветёт"; },
    sub: () => { const h = room.stuff.cactus.hours; return h === null ? "Ещё ни разу не поливали" : h < 1 ? "Только что полит" : h < 24 ? "Полит сегодня" : `Полит ${Math.floor(h / 24)} дн. назад`; },
    controls: () => [{ t: "bar", label: "Влага", get: () => room.stuff.cactus.wet }, { t: "acts", list: [["Полить", () => { if (room.stuff.cactus.water()) sfx("water"); }]] }],
    say: () => "",
    press() { moved = 0; return true; },
    drag(dx, dy) { room.stuff.cactus.spin += dx * .009; pitch = clamp(pitch + dy * .004, -.14, .06); },
    drop(p, h) {
      if (moved > 6 || !h) return;
      const c = room.stuff.cactus;
      if (c.g.worldToLocal(h.point.clone()).y > .25) { c.shake(); sfx("prick"); a.flash(); a.tip("Ай! Колется", "#ff8aa0", 900); } else sfx("drum");
    },
  };

  const folders = {
    id: "folders", name: "Папки тайтлов", tip: "Каждая папка открывает свой канал", group: 0,
    view() { const g = room.books.groups[folders.group]; return { c: V((g.x0 + g.x1) / 2, g.y + .34, 1), w: Math.max(2.5, (g.x1 - g.x0) * 2.3), yaw: 0, pitch: .05 }; },
    limit: [-.5, .5, -.1, .5],
    hits: () => [room.books.mesh],
    mine: () => room.books.items.map((b, i) => ({ ...b, i })).filter(b => b.group === folders.group),
    title() { const i = room.books.pull; return i >= 0 ? folders.label(i) : "Выбери папку"; },
    sub() { const t = a.titles()[room.books.pull]; return t ? (t.total ? `${t.done} из ${t.total} озвучено` : `За ${t.likes}`) : "Наведи на корешок или выбери в списке"; },
    label: i => a.titles()[i] ? a.titles()[i].name : "Пустая папка",
    controls: () => [{ t: "chips", tall: true, list: folders.mine().filter(b => a.titles()[b.i]).map(b => shortName(a.titles()[b.i])), get: () => folders.mine().filter(b => a.titles()[b.i]).findIndex(b => b.i === room.books.pull), set: i => folders.open(folders.mine().filter(b => a.titles()[b.i])[i].i) }],
    open(i) { room.books.pull = i; sfx("page"); if (a.titles()[i]) a.openTitle(i); },
    say: p => folders.label(p.k),
    move(h) { const k = h ? h.instanceId : -1; if (k !== room.books.pull && (k < 0 || room.books.items[k].group === folders.group)) { room.books.pull = k; if (k >= 0) sfx("page"); } },
    press(h) { folders.open(h.instanceId); return false; },
    leave() { room.books.pull = -1; },
  };

  const neon = {
    id: "neon", name: "Вывеска", tip: "Клик по надписи меняет её цвет",
    view: () => ({ c: room.neon.at.clone(), w: 7.6, h: 3.3, yaw: -.12, pitch: 0 }), limit: [-.7, .5, -.35, .35],
    hits: () => room.neon.hits,
    title: () => a.night() ? "Свет погашен" : "Неон горит", sub: () => "Стеклянные трубки, цвет у каждой строки свой",
    controls: () => [
      { t: "colors", label: "Верхняя строка", get: () => room.neon.look.a, set: c => neon.paint("a", c) },
      { t: "colors", label: "Нижняя строка", get: () => room.neon.look.b, set: c => neon.paint("b", c) },
      { t: "acts", list: [["Мигание", () => { room.neon.set("blink", !room.neon.look.blink); sfx("lamp"); }, () => room.neon.look.blink], [() => a.night() ? "Включить свет" : "Погасить свет", () => a.setNight(!a.night())]] },
    ],
    paint(k, c) { room.neon.set(k, c); sfx("lamp"); },
    say: () => "Сменить цвет",
    press(h, p) { const k = p.i ? "b" : "a", i = NEON_COLORS.indexOf(room.neon.look[k]); neon.paint(k, NEON_COLORS[(i + 1) % NEON_COLORS.length]); return false; },
  };

  const all = { deck, boom, panel, console: play, cat: pet, neko: girl, miyabi: fox, vac: robot, cactus, folder: folders, neon };

  const html = (c, i) => c.t === "range" ? `<label class="tg"><span>${c.label}</span><b></b><input type="range" min="0" max="1" step="0.01" data-c="${i}"></label>`
    : c.t === "bar" ? `<div class="tg"><span>${c.label}</span><b></b><i class="tb" data-c="${i}"></i></div>`
      : c.t === "chips" ? `<div class="tc${c.tall ? " tall" : ""}">${c.list.map((s, k) => `<button type="button" data-c="${i}" data-k="${k}">${esc(s)}</button>`).join("")}</div>`
        : c.t === "colors" ? `<div class="tg"><span>${c.label}</span><div class="tw">${NEON_COLORS.map(s => `<button type="button" data-c="${i}" data-k="${s}" style="--s:${s}" aria-label="Цвет ${s}"></button>`).join("")}</div></div>`
          : `<div class="ta"${c.label ? ` data-l="${c.label}"` : ""}>${c.list.map((s, k) => `<button type="button" data-c="${i}" data-k="${k}"></button>`).join("")}</div>`;
  const textOf = s => typeof s === "function" ? s() : s;
  let panelOf = [];

  function draw() {
    panelOf = toy.controls();
    hud.className = `hud near t-${toy.id}`;
    hud.style.setProperty("--t", toy === panel ? `#${panel.tv().tint.getHexString()}` : "#d7ff3e");
    hud.innerHTML = `<button type="button" class="back">← ${a.cur() >= 0 ? "К каналу" : "К стене"}</button><div class="toy"><div class="rk"><span>${toy.name}</span></div><h1></h1><p class="sub"></p>${panelOf.length ? `<div class="ctl">${panelOf.map(html).join("")}</div>` : ""}<em>${toy.tip}</em></div>`;
    hud.querySelector(".back").addEventListener("click", () => a.close());
    hud.querySelectorAll("[data-c]").forEach(el => {
      const c = panelOf[+el.dataset.c], k = el.dataset.k;
      if (c.t === "range") el.addEventListener("input", () => { c.set(+el.value); a.touch(); sync(); });
      else if (c.t !== "bar") el.addEventListener("click", () => {
        const own = toy;
        if (c.t === "acts") c.list[k][1]();
        else c.set(c.t === "colors" ? k : +k);
        a.touch();
        if (toy === own && toy) sync();
      });
    });
    sync();
  }

  function put(el, s) { if (el && el.textContent !== s) el.textContent = s; }
  function sync() {
    put(hud.querySelector(".toy h1"), toy.title());
    put(hud.querySelector(".toy .sub"), toy.sub());
    hud.querySelectorAll("[data-c]").forEach(el => {
      const c = panelOf[+el.dataset.c], k = el.dataset.k;
      if (c.t === "range" || c.t === "bar") {
        const v = c.get();
        if (c.t === "range" && el !== document.activeElement) el.value = v;
        el.style.setProperty("--v", `${Math.round(v * 100)}%`);
        put(el.parentElement.querySelector("b"), `${Math.round(v * 100)}%`);
      } else if (c.t === "acts") {
        put(el, textOf(c.list[k][0]));
        if (c.list[k][2]) el.setAttribute("aria-pressed", String(!!c.list[k][2]()));
      } else el.setAttribute("aria-pressed", String(c.t === "colors" ? c.get() === k : c.get() === +k));
    });
  }

  const ring = (() => {
    const [c, x] = canvas(64, 64);
    x.strokeStyle = "#fff";
    x.lineWidth = 5;
    x.beginPath();
    x.arc(32, 32, 24, 0, 7);
    x.stroke();
    x.fillStyle = "#fff";
    x.beginPath();
    x.arc(32, 32, 8, 0, 7);
    x.fill();
    return tex(c);
  })();
  const dots = [["deck", () => V(8.4, 4.75, 1.3)], ["boom", () => room.stuff.boom && world(room.stuff.boom.g, .5, .58, .25)], ["console", () => room.stuff.console && world(room.stuff.console, .42, .3, .3)], ["cat", () => V(7.4, 7.55, 1.4)], ["neko", () => !room.neko.riding && V(6.45, 7.75, 1.4)], ["miyabi", () => V(SOFA.x + .75, 2.55, SOFA.z + .3)], ["vac", () => room.vac.mode === "dock" && V(room.vac.at.x + .42, .75, room.vac.at.z + .1)], ["cactus", () => room.stuff.cactus && world(room.stuff.cactus.g, -.25, .5, .25)], ["folder", () => V(-7.7, 4.15, 1.3)], ["neon", () => V(3.75, 7.9, .5)]].map(([id, at]) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: ring, color: "#d7ff3e", transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
    s.layers.set(3);
    a.scene.add(s);
    return { id, at, s };
  });

  const part = h => {
    for (let o = h?.object; o; o = o.parent) if (o.userData.part) return { ...o.userData.part, ...(h.instanceId !== undefined ? { i: h.instanceId, k: h.instanceId } : {}) };
    return null;
  };

  return {
    get on() { return !!toy; },
    get id() { return toy?.id || null; },
    can: kind => !!all[kind] && (all[kind].ready?.() ?? true),
    open(kind, at) {
      const next = all[kind];
      if (!next || !(next.ready?.() ?? true)) return false;
      toy?.leave?.();
      if (kind === "folder") folders.group = at ?? 0;
      toy = next;
      yaw = pitch = 0;
      zoom = 1;
      grab = null;
      last = null;
      if (!seen.has(kind)) { seen.add(kind); write(SEEN, [...seen]); }
      toy.enter?.();
      draw();
      return true;
    },
    leave() {
      if (!toy) return;
      const was = toy;
      toy = null;
      grab = null;
      was.leave?.();
      a.root.classList.remove("hug");
      a.tip(null);
    },
    aim(tp, tl, px, py, ease) {
      const s = toy.view();
      sy += (yaw - sy) * ease(9);
      sp += (pitch - sp) * ease(9);
      sz += (zoom - sz) * ease(8);
      const w = Math.max(s.w, (s.h || 0) * cam.aspect) / sz, y = s.yaw + sy + (s.flat ? 0 : px * .1), p = s.pitch + sp - (s.flat ? 0 : py * .06), d = w / (2 * TAN * cam.aspect), side = s.flat ? 0 : w * .2;
      tl.set(s.c.x - Math.cos(y) * side, s.c.y, s.c.z + Math.sin(y) * side);
      tp.set(tl.x + Math.sin(y) * Math.cos(p) * d, tl.y + Math.sin(p) * d, tl.z + Math.cos(y) * Math.cos(p) * d);
      const hug = toy.close?.();
      if (hug?.k > 0) { tp.lerp(hug.eye, hug.k); tl.lerp(hug.look, hug.k); }
      a.root.classList.toggle("hug", hug?.k > .3);
    },
    down(ray, e) {
      const h = ray.intersectObjects(toy.hits(), true)[0] || null, p = part(h);
      moved = 0;
      if (h && toy.press && !toy.press(h, p)) { grab = null; return; }
      grab = { x: e.clientX, y: e.clientY, p: h ? p : null };
    },
    move(ray, e, x) {
      mx = x;
      const h = ray.intersectObjects(toy.hits(), true)[0] || null, p = part(h);
      if (grab) {
        const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
        grab.x = e.clientX;
        grab.y = e.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        if (grab.p) toy.drag?.(dx, dy, grab.p, h);
        else { yaw = clamp(yaw - dx * .004, toy.limit[0], toy.limit[1]); pitch = clamp(pitch + dy * .003, toy.limit[2], toy.limit[3]); }
      }
      if (!toy) return "";
      toy.move?.(h, !!grab);
      const s = grab?.p || (!grab && p);
      a.tip(s && toy.say ? toy.say(s) : null, "#d7ff3e");
      return grab ? "grabbing" : !h ? (toy.bare ? "none" : "grab") : toy === pet || toy.soft ? "grab" : toy.bare ? "none" : "pointer";
    },
    up(ray) {
      if (!grab) return;
      const p = grab.p;
      grab = null;
      toy?.drop?.(p, p ? ray.intersectObjects(toy.hits(), true)[0] || null : null);
    },
    wheel(dy) { if (!toy.bare) zoom = clamp(zoom * (dy > 0 ? .88 : 1.14), .75, 2.1); },
    key: (e, down) => !!toy?.key?.(e, down),
    tick(T, dt, now) {
      const wall = !toy && a.cur() < 0 && !a.night();
      dots.forEach((d, i) => {
        const at = wall && !seen.has(d.id) && d.at();
        d.s.visible = !!at;
        if (!at) return;
        d.s.position.copy(at);
        const k = (T * .55 + i * .37) % 1;
        d.s.scale.setScalar(.2 + k * .16);
        d.s.material.opacity = Math.sin(k * Math.PI) * .9;
      });
      if (!toy) return;
      toy.tick?.(T, dt);
      if (toy && now - syncAt > 110) { syncAt = now; sync(); }
    },
    dispose() { toy?.leave?.(); toy = null; ring.dispose(); film.dispose(); },
  };
}
