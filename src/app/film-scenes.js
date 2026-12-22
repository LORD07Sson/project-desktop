
const SANS = '"Manrope Variable", Manrope, "Segoe UI", sans-serif';
const KANA = '"Yu Gothic UI", "Yu Gothic", Meiryo, "MS PGothic", sans-serif';
const SERIF = 'Cambria, Georgia, "Times New Roman", serif';
export const FILM_FONTS = [`200 80px ${SANS}`, `500 80px ${SANS}`, `800 80px ${SANS}`];

const P_PATH = "M140 0V1440H722Q743 1440 774 1438Q805 1437 833 1432Q953 1413 1034 1350Q1114 1287 1154 1191Q1194 1095 1194 979Q1194 862 1154 766Q1114 670 1033 607Q953 544 833 525Q805 521 774 519Q742 517 722 517H349V0ZM349 715H714Q734 715 758 717Q783 719 805 724Q869 739 908 780Q947 820 964 873Q981 926 981 979Q981 1032 964 1084Q947 1137 908 1178Q869 1218 805 1233Q783 1239 758 1241Q734 1243 714 1243H349Z";
const P_NODES = [[140, 0], [140, 1440], [722, 1440], [833, 1432], [1034, 1350], [1154, 1191], [1194, 979], [1154, 766], [1033, 607], [833, 525], [722, 517], [349, 517], [349, 0], [349, 715], [714, 715], [805, 724], [908, 780], [964, 873], [981, 979], [964, 1084], [908, 1178], [805, 1233], [714, 1243], [349, 1243]];

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const outCubic = k => 1 - (1 - k) ** 3;
const outExpo = k => (k >= 1 ? 1 : 1 - 2 ** (-10 * k));
const inCubic = k => k ** 3;
const inOut = k => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const step = (v, by) => Math.round(v / by) * by;
const rnd = i => { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
const hex = s => { const h = s.replace("#", ""); const f = h.length === 3 ? [...h].map(x => x + x).join("") : h; return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16)); };
const rgba = (c, a = 1) => `rgba(${c[0] | 0}, ${c[1] | 0}, ${c[2] | 0}, ${a})`;
const mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
const lum = c => c.reduce((s, v, i) => s + [0.2126, 0.7152, 0.0722][i] * (v / 255 <= 0.03928 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0);

export function createFilm(canvas, { fire = "#8b5cff", gold = "#d0bcff", ink = "#efedf8", bg = "#0a0810", posters = () => [] } = {}) {
  const stage = canvas.getContext("2d");
  const scratch = document.createElement("canvas");
  let c = stage;
  const FIRE = hex(fire), GOLD = hex(gold), PAPER = mix(hex(ink), [255, 252, 240], 0.45), BLACK = mix(hex(bg), [0, 0, 0], 0.62);
  const RED = [255, 62, 74], WHITE = [255, 255, 255];
  const ON_FLAT = lum(FIRE) > 0.3 ? mix(hex(bg), [0, 0, 0], 0.4) : WHITE;
  const pPath = new window.Path2D(P_PATH);
  const widths = new Map();
  const cache = new Map();
  const tiles = [];
  let W = 1920, H = 1080, S = 1;

  function resize(w, h) {
    canvas.width = Math.round(w);
    canvas.height = Math.round(h);
    S = Math.min(w / 1920, h / 1080);
    W = w / S;
    H = h / S;
    cache.clear();
    tiles.length = 0;
  }

  const fontOf = (size, w, fam) => `${Math.round(w / 10) * 10} ${size}px ${fam}`;
  function measure(str, w = 500, track = -0.04, fam = SANS) {
    const key = `${Math.round(w / 10)}|${track}|${fam.length}|${str}`;
    let v = widths.get(key);
    if (v === undefined) {
      c.font = fontOf(100, w, fam);
      c.letterSpacing = `${track * 100}px`;
      v = c.measureText(str).width / 100 - track;
      widths.set(key, v);
    }
    return v;
  }
  function text(str, x, y, { size = 100, w = 500, align = "left", color = PAPER, alpha = 1, skew = 0, track = -0.04, fam = SANS, rot = 0, scale = 1 } = {}) {
    if (alpha <= 0.003) return;
    const width = measure(str, w, track, fam) * size;
    c.save();
    c.translate(x, y);
    if (rot) c.rotate(rot);
    if (scale !== 1) c.scale(scale, scale);
    if (skew) c.transform(1, 0, skew, 1, 0, 0);
    c.font = fontOf(size, w, fam);
    c.letterSpacing = `${track * size}px`;
    c.fillStyle = Array.isArray(color) ? rgba(color, alpha) : color;
    if (!Array.isArray(color)) c.globalAlpha = alpha;
    c.fillText(str, align === "center" ? -width / 2 : align === "right" ? -width : 0, 0);
    c.restore();
  }
  const fit = (str, width, opt) => width / measure(str, opt?.w, opt?.track, opt?.fam);
  const fill = col => { c.fillStyle = rgba(col); c.fillRect(0, 0, W, H); };
  const line = (x1, y1, x2, y2, col, a, lw = 1.5) => { c.strokeStyle = rgba(col, a); c.lineWidth = lw; c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); };
  const note = (str, x, y, o = {}) => text(str, x, y, { size: 22, w: 500, track: 0, alpha: 0.66, ...o });

  function captions(t, left, mid, col = PAPER) {
    const f = Math.floor(t * 24);
    const two = n => String(n).padStart(2, "0");
    note(left, 44, 54, { color: col });
    note(mid, W / 2, 54, { color: col, align: "center" });
    note(`${two(Math.floor(t / 60))}:${two(Math.floor(f / 24) % 60)}:${two(f % 24)}`, W - 44, 54, { color: col, align: "right" });
  }

  function focus(t, { cx = W / 2, cy = H / 2, rx = 640, ry = 330, n = 90, col = PAPER, a = 0.9, seed = 0 } = {}) {
    const step = Math.floor(t * 13) + seed;
    const far = Math.hypot(W, H) * 0.62;
    c.fillStyle = rgba(col, a);
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const ang = ((i + rnd(i + step * 31)) / n) * Math.PI * 2;
      const k = 1 + rnd(i * 3 + step * 17) * 0.75;
      const wide = 0.004 + rnd(i * 7 + step * 5) * 0.015;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      c.moveTo(cx + ca * rx * k, cy + sa * ry * k);
      c.lineTo(cx + Math.cos(ang - wide) * far, cy + Math.sin(ang - wide) * far);
      c.lineTo(cx + Math.cos(ang + wide) * far, cy + Math.sin(ang + wide) * far);
    }
    c.fill();
  }

  function layer(key, w, h, draw) {
    let el = cache.get(key);
    if (!el) {
      el = document.createElement("canvas");
      el.width = Math.max(1, Math.ceil(w * S));
      el.height = Math.max(1, Math.ceil(h * S));
      const g = el.getContext("2d");
      g.scale(S, S);
      draw(g);
      cache.set(key, el);
    }
    return el;
  }

  function title(u, t) {
    fill(BLACK);
    if (u < 0.15) return;
    const at = u < 0.84 ? 0.15 : u < 1.68 ? 0.84 : 1.68;
    const size = u < 0.84 ? 118 : u < 1.68 ? 290 : fit("Project", W * 0.9, { w: 700, track: -0.05 });
    text("Project", W / 2, H / 2 + size * 0.3, { size, w: u < 1.68 ? 600 : 700, track: -0.05, align: "center", scale: 1 + (u - at) * 0.025 });
    if (u >= 1.68) captions(t, "Глава 1", "声で、生きる");
  }

  function craft(u, t) {
    fill(BLACK);
    const small = u >= 3.967;
    const rows = small
      ? ["翻訳する、", "役を決める、", "声を入れて、混ぜる。", "そして毎週、", "アニメを届ける。"]
      : ["Переводим,", "расписываем роли,", "озвучиваем, сводим", "и каждую неделю", "выпускаем аниме"];
    const size = small ? 82 : 168, v = u - (small ? 3.967 : 0), gap = small ? 0.142 : 0.283;
    rows.forEach((r, i) => {
      const a = clamp((v - i * gap) / 0.2);
      text(r, 44, 60 + size * (0.92 + i * 1.02), { size, w: small ? 700 : 500, fam: small ? KANA : SANS, track: small ? 0 : -0.045, alpha: a > 0 ? lerp(0.32, 1, a) : 0 });
    });
    note(small ? "Project, アニメ吹き替え" : "Project, озвучка аниме", 44, small ? 60 + 82 * 6.1 : H - 44);
    captions(t, "", "");
  }

  const WAVE = [["Каждый сезон", 200, 800], ["нашими", 480, 620], ["голосами", 800, 200]], WAVE_SIZE = 262;
  function wave(u, t) {
    fill(BLACK);
    const k = inOut(seg(u, 1, 1.45)) - inOut(seg(u, 2.18, 2.63));
    WAVE.forEach(([str, a, b], i) => {
      const w = step(lerp(a, b, k), 20), y = H / 2 - WAVE_SIZE * 0.72 + i * WAVE_SIZE * 1.02;
      text(str, W / 2, y, { size: WAVE_SIZE, w, align: "center", skew: -0.19, track: -0.045 });
      const right = W / 2 + measure(str, w, -0.045) * WAVE_SIZE / 2;
      note(String(Math.round(w * outCubic(seg(u, 0, 0.3)))), right + 66, y - WAVE_SIZE * 0.62, { alpha: 0.7 });
    });
    captions(t, "Каждый сезон", "толщина голоса");
  }

  function outline(cx, cy, k, { col = PAPER, a = 1, node = 9, nodes = 1, lw = 2 } = {}) {
    c.save();
    c.translate(cx, cy);
    c.scale(k, -k);
    c.translate(-667, -720);
    c.strokeStyle = rgba(col, a);
    c.lineWidth = lw / k;
    c.stroke(pPath);
    c.restore();
    c.fillStyle = rgba(col, a);
    P_NODES.forEach(([x, y], i) => {
      const s = node * outCubic(clamp(nodes * P_NODES.length - i));
      c.fillRect(cx + (x - 667) * k - s / 2, cy - (y - 720) * k - s / 2, s, s);
    });
  }

  function blueprint(u, t) {
    if (u < 0.975) {
      fill(BLACK);
      const off = (u * 40) % 54;
      for (let x = -off; x < W; x += 54) line(x, 0, x, H, PAPER, 0.07, 1);
      for (let y = 0; y < H; y += 54) line(0, y, W, y, PAPER, 0.07, 1);
      const k = lerp(3.5, 2.9, outCubic(seg(u, 0, 0.975)));
      outline(W / 2 - 330 * k + 200, H / 2 - 20 * k, k, { node: 15, nodes: seg(u, 0, 0.6), lw: 2.5 });
      captions(t, "Глава 1", "чертёж буквы");
      return;
    }
    fill(FIRE);
    if (u < 1.3) { outline(W / 2 - 330 * 2.3, H / 2 - 60, 2.3, { col: ON_FLAT, node: 13, lw: 3 }); return; }
    const big = u >= 1.95;
    const k = (big ? 0.56 : 0.35) * (1 + (u - (big ? 1.95 : 1.3)) * 0.05);
    const cx = W / 2, cy = H / 2;
    for (const y of [0, 517, 1440]) line(0, cy - (y - 720) * k, W, cy - (y - 720) * k, ON_FLAT, 0.42);
    for (const x of [140, 1194]) line(cx + (x - 667) * k, 0, cx + (x - 667) * k, H, ON_FLAT, 0.42);
    outline(cx, cy, k, { col: ON_FLAT, node: big ? 9 : 6, lw: big ? 3 : 2 });
  }

  const VOICE = [..."голос"];
  function voice(u, t) {
    fill(BLACK);
    const size = 460, w = 700, track = -0.03, x0 = W / 2 - measure("голос", w, track) * size / 2, base = H / 2 + size * 0.24, mid = base - size * 0.27;
    const cool = mix(PAPER, FIRE, 0.72);
    const letters = [];
    line(0, base, W * outCubic(seg(u, 0, 0.7)), base, cool, 0.55);
    line(W - W * outCubic(seg(u, 0.1, 0.8)), base - size * 0.54, W, base - size * 0.54, cool, 0.55);
    VOICE.forEach((ch, i) => {
      const v = u - 0.02 - i * 0.135;
      if (v <= 0) return;
      const x = x0 + (measure("голос".slice(0, i + 1), w, track) - measure(ch, w, track)) * size, cx = x + measure(ch, w, 0) * size / 2;
      if (ch === "о") for (let k = 0; k < 7; k++) {
        const p = outCubic(seg(v, k * 0.08, k * 0.08 + 0.75)), rad = size * 0.29 + k * 84 + (v * 34) % 84;
        if (p <= 0) continue;
        c.strokeStyle = rgba(cool, 0.62 * (1 - k / 7.5));
        c.lineWidth = 2.5;
        for (const dir of [0, Math.PI]) { c.beginPath(); c.arc(cx, mid, rad, dir - 0.95 * p, dir + 0.95 * p); c.stroke(); }
      }
      line(x, base - size * 0.62 * outCubic(seg(v, 0, 0.35)), x, base + size * 0.12, cool, 0.55);
      letters.push(() => text(ch, x, base + 26 * (1 - outExpo(seg(v, 0, 0.3))), { size, w, track: 0, alpha: seg(v, 0, 0.06) }));
    });
    letters.forEach(put => put());
    note("声", W / 2, H - 120, { fam: KANA, align: "center", size: 64, w: 700, alpha: 0.9 * seg(u, 1.1, 1.3) });
    captions(t, "Глава 1", "то, чем живёт аниме");
  }

  const HOPS = [["Д", 0], ["Е", 0.586], ["Д", 1.171], ["Л", 1.61], ["А", 2.05], ["Й", 2.342], ["Н", 2.635]];
  const SETS = [["Прописные", [..."АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"], SANS], ["Кана", [..."あいうえおかきくけこさしすせそたちつてと"], KANA], ["Цифры", [..."0123456789"], SANS], ["Знаки", [..."!?…,.:«»()"], SANS]];
  function glyphs(u, t) {
    if (u >= 2.928) {
      fill(RED);
      const size = fit("Дедлайн", W * 0.9, { w: 700, track: -0.05 });
      text("Дедлайн", W / 2, H / 2 + size * 0.3, { size, w: 700, track: -0.05, align: "center", color: BLACK, scale: 1 + (u - 2.928) * 0.02 });
      captions(t, "Глава 1", "締切", BLACK);
      return;
    }
    fill(BLACK);
    let at = 0;
    HOPS.forEach((h, i) => { if (u >= h[1]) at = i; });
    const letter = HOPS[at][0];
    const heat = seg(at, 2, 6);
    const hot = mix(PAPER, RED, heat);
    const base = H * 0.735, size = 780, edge = W * 0.545;
    [["Прописные", 0.72], ["Строчные", 0.54], ["Базовая", 0], ["Нижняя", -0.2]].forEach(([name, k]) => {
      line(44, base - size * k, edge, base - size * k, PAPER, 0.22);
      note(name, 44, base - size * k - 10, { size: 16, alpha: 0.45 });
    });
    text(letter, W * 0.3, base, { size, w: 700, align: "center", color: hot, track: 0 });
    const x0 = W * 0.585, cell = Math.min(74, (W * 0.392) / 10);
    let y = 112;
    for (const [name, list, fam] of SETS) {
      note(name, x0, y, { size: 16, alpha: 0.5 });
      y += 16;
      list.forEach((ch, i) => {
        const x = x0 + (i % 10) * cell, cy = y + Math.floor(i / 10) * cell;
        const on = name === "Прописные" && ch === letter;
        if (on) { c.fillStyle = rgba(hot); c.fillRect(x, cy, cell, cell); }
        c.strokeStyle = rgba(PAPER, 0.17);
        c.lineWidth = 1;
        c.strokeRect(x, cy, cell, cell);
        text(ch, x + cell / 2, cy + cell * 0.63, { size: 27, w: 600, fam, track: 0, align: "center", color: on ? BLACK : PAPER, alpha: on ? 1 : 0.86 });
      });
      y += Math.ceil(list.length / 10) * cell + 44;
    }
    note(`U+0${letter.charCodeAt(0).toString(16).toUpperCase()}   ${letter}`, x0 - 20, 112, { size: 16, align: "right", alpha: 0.75 });
    HOPS.slice(0, at + 1).forEach((h, i) => text(h[0], 44 + i * 46, H - 44, { size: 40, w: 700, color: hot, track: 0 }));
    captions(t, "Глава 1", "глифы");
  }

  const EXCUSES = ["Завтра", "Точно завтра", "Почти готово", "Ещё пять минут", "Микрофон сел", "Кот лёг на пульт", "Соседи сверлят", "Горло болит", "Серия длинная", "Интернет упал", "Я на созвоне", "Сажусь, честно"];
  const LATER = [["明日", "завтра"], ["来週", "на той неделе"], ["来月", "через месяц"], ["来年", "в том году"], ["いつか", "когда-нибудь"]];
  function excuses(u, t) {
    fill(FIRE);
    const k = Math.min(4, Math.floor(u / 0.9167)), v = u - k * 0.9167, [word, sense] = LATER[k];
    text(word, W * 0.29, H * 0.64, { size: word.length > 2 ? 300 : 430, w: 700, fam: KANA, track: 0, align: "center", color: ON_FLAT, scale: 1 + v * 0.03 });
    note(sense, W * 0.29, H * 0.76, { color: ON_FLAT, align: "center", size: 34, alpha: 0.9 });
    EXCUSES.forEach((e, i) => { if (u >= i * 0.3055) text(e, W * 0.585, 166 + i * 70, { size: 58, w: 500, color: ON_FLAT, track: -0.03 }); });
    captions(t, "Глава 2", "отмазки, том 1", ON_FLAT);
  }

  const SLIPS = [["Пятница", "Понедельник"], ["Завтра", "Никогда"], ["Дедлайн", "Кладбище"]];
  function slips(u) {
    fill(PAPER);
    const i = Math.min(2, Math.floor(u / 1.8)), v = u - i * 1.8;
    const [a, b] = SLIPS[i];
    const size = 138, gap = 220, wa = measure(a) * size, wb = measure(b) * size;
    const x = W / 2 - (wa + wb + gap) / 2, y = H / 2 + size * 0.34;
    const show = i === 0 ? seg(u, 0.12, 0.2) : 1, late = seg(v, i ? 0.7 : 0.4, i ? 0.8 : 0.5);
    text(a, x, y, { size, color: BLACK, alpha: show });
    text(b, x + wa + gap, y, { size, color: i === 2 ? RED : BLACK, alpha: late });
    const p = outCubic(seg(v, i ? 0.35 : 0, i ? 0.8 : 0.45)), cx = x + wa + gap / 2, cy = y - 10, r = 52;
    c.strokeStyle = rgba(i === 2 ? RED : BLACK);
    c.lineWidth = 9;
    c.lineCap = "butt";
    c.beginPath();
    c.arc(cx, cy, r, Math.PI, Math.PI + Math.PI * p);
    c.stroke();
    if (p > 0.9) {
      const q = seg(v, i ? 0.62 : 0.3, i ? 0.8 : 0.48), l = 34 * q;
      c.beginPath();
      c.moveTo(cx + r - l, cy + 2);
      c.lineTo(cx + r + 4, cy + 2);
      c.moveTo(cx + r, cy + 6);
      c.lineTo(cx + r, cy + 2 - l);
      c.stroke();
    }
  }

  const NOISE = ["дедлайн", "горит", "просрочено", "вчера", "сегодня", "締切", "где серия?", "опоздал", "ещё не сдано", "напоминаю", "遅刻", "последний срок", "ждём", "ау", "сроки", "завтра эфир", "пинг", "не успел", "перезапись", "死"];
  function columns(u, a) {
    const cw = 330, ch = NOISE.length * 27;
    [0.02, 0.27, 0.52, 0.77].forEach((k, col) => {
      const tile = layer(`col${col}`, cw, ch, g => {
        g.fillStyle = rgba(PAPER);
        g.font = `500 19px ${SANS}`;
        NOISE.forEach((n, i) => g.fillText(NOISE[(i * 7 + col * 5) % NOISE.length], 0, 20 + i * 27));
      });
      c.globalAlpha = a;
      const off = (u * (90 + col * 34) + col * 130) % ch;
      for (let y = -off; y < H; y += ch) c.drawImage(tile, W * k + 40, y, cw, ch);
      c.globalAlpha = 1;
    });
  }
  function digits(u, t) {
    fill(BLACK);
    columns(u, 0.36);
    const i = Math.min(2, Math.floor(u / 0.75)), v = u - i * 0.75;
    text(["3", "2", "1"][i], W / 2, H / 2 + 330, { size: 920, w: 700, align: "center", track: 0, color: i === 2 ? RED : PAPER, scale: 1 + v * 0.05 });
    captions(t, "Глава 2", "обратный отсчёт");
  }

  function clockRow(x, y, size, str, o) {
    const w = o.w, step = measure("0", w, 0) * size * 0.95;
    let px = x;
    for (const ch of str) {
      const digit = /\d/.test(ch);
      const cw = measure(ch, w, 0) * size;
      text(ch, px + (digit ? (step - cw) / 2 : 0), y, { ...o, size, track: 0 });
      px += digit ? step : cw * 0.92;
    }
    return px;
  }
  function board(u) {
    fill(BLACK);
    const steps = ["23:54", "23:55", "23:56", "23:57", "23:58", "23:59", "00:00"];
    const i = Math.min(6, Math.floor(u / 0.3)), late = i === 6;
    const v = u - 1.8, col = late ? RED : PAPER;
    const shake = late ? Math.exp(-v * 9) * 16 : 0;
    c.save();
    c.translate(shake * Math.sin(v * 95), shake * Math.cos(v * 81));
    const size = Math.min((W - 100) / 5.05, (H - 90) / 3), x = 44, w = 500;
    const row = (k, d) => lerp(0.4, 1, seg(u, d, d + 0.16)) * (u >= d ? 1 : 0) * (k || 1);
    text("Дедлайн", x, size * 0.98, { size, w, color: col, alpha: row(1, 0), track: -0.05 });
    const y2 = size * 1.98, word = late ? "Ой" : "Ок";
    text(word, x, y2, { size, w, color: col, alpha: row(1, 0.03), track: -0.05 });
    const ax = x + measure("Ой", w, -0.05) * size + size * 0.1, ay = y2 - size * 0.3, al = size * 0.62;
    c.strokeStyle = rgba(col, row(1, 0.03));
    c.lineWidth = size * 0.082;
    c.beginPath();
    c.moveTo(ax, ay);
    c.lineTo(ax + al, ay);
    c.moveTo(ax + al - size * 0.24, ay - size * 0.24);
    c.lineTo(ax + al, ay);
    c.lineTo(ax + al - size * 0.24, ay + size * 0.24);
    c.stroke();
    const end = clockRow(ax + al + size * 0.09, y2, size, steps[i], { w, color: col, alpha: row(1, 0.05) });
    text("!", end + size * 0.02, y2, { size, w, color: col, alpha: row(1, 0.05) });
    text("Серия 12", x, size * 2.98, { size, w, color: col, alpha: row(1, 0), track: -0.05 });
    c.restore();
  }

  function late(u) {
    fill(BLACK);
    const two = u >= 2.1, v = two ? u - 2.1 : u;
    const size = 158, x = two ? 44 : W * 0.52, p = outCubic(seg(v, 0.1, 1.3));
    const rows = two
      ? ["Где серия?", `(${Math.round(lerp(3, 99, p))}${p >= 1 ? "+" : ""})`, "чат не спит"]
      : ["Опоздал", `(на ${Math.round(lerp(1, 37, p))} дн.)`, "и молчит"];
    rows.forEach((r, i) => text(r, x, 44 + size * (0.86 + i * 0.98), { size, w: 500, track: -0.045, color: i === 1 ? RED : PAPER, alpha: v < i * 0.14 ? 0 : lerp(0.35, 1, seg(v, i * 0.14, i * 0.14 + 0.16)) }));
  }

  function omae(u) {
    fill(BLACK);
    const s = 1 + u * 0.025;
    text("お前はもう、死んでいる", W / 2, H / 2 - 66, { size: 38, w: 400, fam: KANA, track: 0.12, align: "center", alpha: 0.6 * seg(u, 0.1, 0.5), scale: s });
    text("Ты уже мёртв.", W / 2, H / 2 + 46, { size: 112, w: 300, align: "center", alpha: seg(u, 0.6, 1.1), scale: s });
  }

  function nani(u) {
    fill(PAPER);
    const dots = layer("dots", W, H, g => {
      g.fillStyle = rgba(BLACK);
      for (let y = 0; y < H + 24; y += 24) for (let x = (y / 24) % 2 ? 12 : 0; x < W + 24; x += 24) {
        const d = Math.hypot((x - W / 2) / W, (y - H / 2) / H);
        const r = clamp((d - 0.36) * 26, 0, 10);
        if (r > 0.4) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
      }
    });
    c.globalAlpha = 0.24;
    c.drawImage(dots, 0, 0, W, H);
    c.globalAlpha = 1;
    focus(u, { col: BLACK, rx: 820, ry: 380, n: 120, a: 1 });
    const j = Math.floor(u / 0.05), hit = outExpo(seg(u, 0, 0.13));
    const jx = (rnd(j) - 0.5) * 16, jy = (rnd(j + 50) - 0.5) * 16;
    text("なに", W * 0.84 + jx * 2, H * 0.27 + jy, { size: 210, w: 700, fam: KANA, track: 0, align: "center", color: RED, rot: 0.14, alpha: seg(u, 0.1, 0.14) });
    const size = fit("НАНИ?!", W * 0.76, { w: 800, track: -0.05 });
    text("НАНИ?!", W / 2 + jx, H / 2 + size * 0.36 + jy, { size, w: 800, track: -0.05, align: "center", color: BLACK, skew: -0.1, scale: lerp(1.5, 1, hit) });
  }

  function souls(u) {
    fill([5, 3, 4]);
    const g = c.createRadialGradient(W / 2, H / 2, 60, W / 2, H / 2, W * 0.62);
    g.addColorStop(0, "rgba(92, 16, 18, .62)");
    g.addColorStop(1, "rgba(20, 4, 6, 0)");
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    const a = seg(u, 0.15, 0.9) * (1 - seg(u, 2.8, 3.2));
    const band = c.createLinearGradient(0, H / 2 - 190, 0, H / 2 + 190);
    band.addColorStop(0, "rgba(0, 0, 0, 0)");
    band.addColorStop(0.32, "rgba(0, 0, 0, .92)");
    band.addColorStop(0.68, "rgba(0, 0, 0, .92)");
    band.addColorStop(1, "rgba(0, 0, 0, 0)");
    c.globalAlpha = a;
    c.fillStyle = band;
    c.fillRect(0, H / 2 - 190, W, 380);
    c.globalAlpha = 1;
    const k = u / 3.2, col = [168, 26, 30];
    const o = { size: 178, w: 400, fam: SERIF, align: "center", color: col, track: 0.03 };
    for (let i = 4; i > 0; i--) text("ДЕДЛАЙН УМЕР", W / 2, H / 2 + 60, { ...o, alpha: a * 0.09, scale: 1 + k * 0.07 + i * 0.016 });
    text("ДЕДЛАЙН УМЕР", W / 2, H / 2 + 60, { ...o, alpha: a, scale: 1 + k * 0.07 });
  }

  const YA_X = 0.54;
  function ya(cx, baseY, size, w, deg, { color = PAPER, alpha = 1, str = "я" } = {}) {
    const gw = measure(str, w, 0) * size, gh = size * (str === "я" ? YA_X : 0.72);
    const th = deg * Math.PI / 180;
    const px = cx + gw / 2 * Math.cos(th) - gh / 2 * Math.sin(th);
    c.save();
    c.translate(px, baseY);
    c.rotate(th);
    text(str, -gw, 0, { size, w, track: 0, color, alpha });
    c.restore();
  }

  const GROUND = 0.6;
  function gloom(u) {
    fill(BLACK);
    const str = "я не успел", size = 210, w = step(lerp(600, 260, seg(u, 1.1, 2.2)), 20), ground = H * GROUND;
    const full = measure(str, 600, -0.03) * size, x0 = W / 2 - full / 2, y = ground;
    const cool = mix(PAPER, [120, 140, 200], 0.5);
    const gone = 1 - seg(u, 3.1, 3.8);
    const drop = outCubic(seg(u, 1.1, 2.3));
    for (let i = 0; i < 76; i++) {
      const x = rnd(i + 3) * W, len = H * (0.25 + rnd(i + 90) * 0.75) * outCubic(seg(u, 1 + rnd(i) * 0.8, 2.1 + rnd(i) * 0.8));
      if (len <= 0) continue;
      const g = c.createLinearGradient(0, 0, 0, len);
      g.addColorStop(0, rgba(cool, 0.5 * gone));
      g.addColorStop(1, rgba(cool, 0));
      c.fillStyle = g;
      c.fillRect(x, 0, 1 + rnd(i + 40) * 2, len);
    }
    [...str].forEach((ch, i) => {
      const born = 0.1 + i * 0.08;
      if (u < born) return;
      const x = x0 + measure(str.slice(0, i), 600, -0.03) * size - (i ? 0.03 * size : 0) + (i ? 0.03 * size : 0);
      const top = lerp(y - size * 1.02, 0, drop);
      line(x, top, x, y + size * 0.42, PAPER, 0.3 * gone);
      if (i === str.length - 1) line(x0 + full, top, x0 + full, y + size * 0.42, PAPER, 0.3 * gone);
      if (ch === " " || i === 0) return;
      const ft = Math.max(0, u - 2.45 - (str.length - 1 - i) * 0.07);
      text(ch, x + rnd(i + 7) * 60 * ft, y + 1900 * ft * ft, { size, w, color: PAPER, track: 0, rot: (rnd(i + 21) - 0.5) * 3.4 * ft });
    });
    const go = inOut(seg(u, 2.95, 3.6)), gw = measure("я", w, 0) * size;
    const fall = seg(u, 3.3, 3.72), bounce = u > 3.72 ? Math.abs(Math.sin((u - 3.72) * 13)) * Math.exp(-(u - 3.72) * 11) * 9 : 0;
    ya(lerp(x0 + gw / 2, W / 2, go), y, size, w, 90 * inCubic(fall) - bounce);
    const spread = outCubic(seg(u, 3.55, 4.15));
    if (spread > 0) line(W / 2 - W / 2 * spread, y + 3, W / 2 + W / 2 * spread, y + 3, PAPER, 0.9, 4);
  }

  const BEATS = [1.133, 2.267, 3.117, 3.967];
  const VOICES = [["頑張れ", 0.17, 0.27, 54, 0], ["ещё дубль", 0.82, 0.3, 50, 0], ["мы рядом", 0.14, 0.8, 58, 1], ["давай", 0.85, 0.78, 66, 1], ["できる", 0.8, 0.12, 60, 1], ["вставай", 0.31, 0.89, 70, 2], ["дыши", 0.7, 0.91, 62, 2], ["もう一回", 0.19, 0.12, 56, 2]];
  function pulse(u) {
    fill(BLACK);
    const ground = H * GROUND;
    let hit = -1;
    BEATS.forEach((b, i) => { if (u >= b) hit = i; });
    const since = hit >= 0 ? u - BEATS[hit] : 9;
    if (u > 3.917) focus(u, { rx: 760, ry: 420, n: 80, a: 0.75 * seg(u, 3.917, 4.1), cy: H * 0.46 });
    c.strokeStyle = rgba(PAPER, 0.95);
    c.lineWidth = 4;
    c.lineJoin = "round";
    c.beginPath();
    const wide = 210, shape = d => (d < -0.5 || d > 0.5 ? 0 : d < -0.22 ? Math.sin((d + 0.5) / 0.28 * Math.PI) * 0.12 : d < -0.08 ? -(d + 0.22) / 0.14 * 0.3 : d < 0.04 ? lerp(-0.3, 1, (d + 0.08) / 0.12) : d < 0.14 ? lerp(1, -0.36, (d - 0.04) / 0.1) : d < 0.22 ? lerp(-0.36, 0, (d - 0.14) / 0.08) : Math.sin((d - 0.22) / 0.28 * Math.PI) * 0.18);
    for (let x = 0; x <= W; x += 6) {
      let y = 0;
      BEATS.forEach((b, i) => {
        const at = W / 2 * (1 + (u - b) / 0.42);
        if (at > -wide && at < W + wide) y += shape((x - at) / wide) * (90 + i * 50);
      });
      if (x === 0) c.moveTo(x, ground + 3 - y);
      else c.lineTo(x, ground + 3 - y);
    }
    c.stroke();
    const angs = [90, 58, 24, 0, 0], ws = [260, 420, 600, 760, 800], sizes = [210, 240, 300, 380, 620];
    const k = outExpo(clamp(since / 0.22)), n = hit + 1;
    const from = hit >= 0 ? hit : 0;
    const sag = hit >= 0 && hit < 2 ? 12 * seg(since, 0.16, 0.45) : 0;
    const deg = lerp(angs[from], angs[n], k) + sag;
    const hop = hit >= 0 ? Math.sin(clamp(since / 0.3) * Math.PI) * (26 + hit * 12) : 0;
    ya(W / 2, ground - hop, lerp(sizes[from], sizes[n], k), step(lerp(ws[from], ws[n], k), 20), deg, { str: hit >= 3 ? "Я" : "я" });
    const ts = [54, 78, 110, 150, 150], tw = [200, 350, 550, 750, 800];
    const lift = hit >= 3 ? 1 - seg(since, 0, 0.12) : 1;
    text("ты сможешь", W / 2, H * 0.22, { size: lerp(ts[from], ts[n], k), w: step(lerp(tw[from], tw[n], k), 50), align: "center", alpha: seg(u, 0.4, 0.9) * lerp(0.55, 1, seg(hit, -1, 2)) * lift });
    VOICES.forEach(([str, x, y, size, b], i) => {
      const v = u - BEATS[b] - (i % 3) * 0.12;
      if (v <= 0) return;
      const p = outCubic(clamp(v / 0.25));
      text(str, W * x, H * y, { size, w: step(lerp(200, 620, clamp(v / 1.4)), 60), fam: /[а-я]/.test(str) ? SANS : KANA, track: /[а-я]/.test(str) ? -0.03 : 0, align: "center", alpha: 0.72 * p * lift, scale: lerp(0.8, 1, p) });
    });
  }

  const OATH = [["Опоздать", "может каждый."], ["А подняться", "сможешь ты."]];
  function oath(u, t) {
    fill(BLACK);
    const two = u >= 2.4, v = two ? u - 2.4 : u, size = 224, w = two ? 700 : 400, track = -0.045;
    let n = 0;
    OATH[two ? 1 : 0].forEach((str, row) => {
      const x0 = W / 2 - measure(str, w, track) * size / 2, y = H / 2 + size * (row ? 0.86 : -0.16);
      [...str].forEach((ch, i) => {
        const born = 0.08 + n++ * 0.042;
        const x = x0 + (measure(str.slice(0, i + 1), w, track) - measure(ch, w, track)) * size;
        const guide = seg(v, born - 0.16, born) * (1 - seg(v, born + 0.55, born + 1));
        if (guide > 0) line(x, y - size * 0.95, x, y + size * 0.3, mix(PAPER, FIRE, 0.6), 0.6 * guide);
        if (v >= born) text(ch, x, y, { size, w, track: 0, alpha: lerp(0.4, 1, seg(v, born, born + 0.12)) });
      });
    });
    captions(t, "Глава 3", two ? "もう一回" : "");
  }

  const RISE = ["Подъём.", "Чай.", "Микрофон.", "Дубль.", "Ещё дубль.", "Ещё!"];
  function rise(u, t) {
    fill(BLACK);
    const i = Math.min(5, Math.floor(u / 0.6)), v = u - i * 0.6;
    focus(u, { rx: lerp(900, 700, u / 3.6), ry: lerp(470, 330, u / 3.6), n: 70 + i * 14, a: 0.55 + i * 0.09, col: mix(PAPER, FIRE, 0.25) });
    const w = 300 + i * 100, size = Math.min(170 + i * 62, fit(RISE[i], W * 0.72, { w, track: -0.05 }));
    text(RISE[i], W / 2, H / 2 + size * 0.34, { size, w, align: "center", track: -0.05, scale: lerp(1.16, 1, outExpo(clamp(v / 0.16))) });
    captions(t, "Глава 3", "дубль 48");
  }

  function done(u) {
    fill(FIRE);
    if (u < 1.6) {
      const val = 37 * (1 - inOut(seg(u, 0.1, 1.3))), whole = Math.floor(val), frac = val - whole;
      const size = 880, y = H / 2 + size * 0.36;
      note("просрочено, дней", W / 2, 110, { color: ON_FLAT, align: "center", size: 44, alpha: 0.9 });
      c.save();
      c.beginPath();
      c.rect(0, y - size * 0.8, W, size * 0.88);
      c.clip();
      if (frac > 0.01) text(String(whole + 1), W / 2, y - (1 - frac) * size * 0.88, { size, w: 700, align: "center", color: ON_FLAT, track: -0.05 });
      text(String(whole), W / 2, y + frac * size * 0.88, { size, w: 700, align: "center", color: ON_FLAT, track: -0.05 });
      c.restore();
      return;
    }
    const v = u - 1.6, size = fit("Сдано", W * 0.64, { w: 800, track: -0.055 }), s = lerp(1.4, 1, outExpo(clamp(v / 0.2)));
    text("Сдано", W / 2 - W * 0.085, H / 2 + size * 0.34, { size, w: 800, align: "center", color: ON_FLAT, track: -0.055, scale: s });
    const x = W / 2 + W * 0.335, y = H / 2 - 10, p = outCubic(seg(v, 0.25, 0.55));
    c.strokeStyle = rgba(ON_FLAT);
    c.lineWidth = 46;
    c.lineCap = "butt";
    c.lineJoin = "miter";
    const pts = [[x - 110, y + 10], [x - 30, y + 92], [x + 130, y - 110]], l1 = Math.hypot(80, 82), l2 = Math.hypot(160, 202), run = p * (l1 + l2);
    c.beginPath();
    c.moveTo(...pts[0]);
    const a = clamp(run / l1);
    c.lineTo(lerp(pts[0][0], pts[1][0], a), lerp(pts[0][1], pts[1][1], a));
    if (run > l1) { const b = (run - l1) / l2; c.lineTo(lerp(pts[1][0], pts[2][0], b), lerp(pts[1][1], pts[2][1], b)); }
    if (p > 0) c.stroke();
  }

  const pill = (x, y, w, h) => { c.beginPath(); c.roundRect(x, y, w, h, Math.min(w, h) / 2); c.fill(); };
  const ring = (x, y, rad, a0 = 0, a1 = 7) => { c.beginPath(); c.arc(x, y, rad, a0, a1); };

  function dubber(u, col) {
    const rise = outCubic(seg(u, 0, 0.55)), cx = W * 0.77, rad = Math.min(300, W * 0.17), cy = lerp(H + rad * 1.5, H * 0.43, rise);
    const loud = i => 0.25 + 0.75 * Math.abs(Math.sin(i * 0.39 + u * 5.2) * Math.sin(i * 0.13 - u * 3.1));
    c.fillStyle = rgba(mix(col, FIRE, 0.78));
    for (let i = 0; i < 120; i++) {
      const len = (18 + 96 * loud(i) * (0.6 + 0.4 * rnd(i))) * outCubic(seg(u, 0.35 + i * 0.003, 0.75 + i * 0.003));
      c.save();
      c.translate(cx, cy);
      c.rotate(i / 120 * Math.PI * 2 - Math.PI / 2);
      c.fillRect(rad + 20, -3.5, len, 7);
      c.restore();
    }
    c.save();
    c.translate(cx, cy);
    c.scale(1 + 0.012 * Math.sin(u * 7), 1 + 0.012 * Math.sin(u * 7));
    c.rotate(u * 1.5 - 0.9);
    ring(0, 0, rad);
    c.save();
    c.clip();
    if (tiles.length) c.drawImage(tiles[0], -rad, -rad * 1.5, rad * 2, rad * 3);
    else { c.fillStyle = rgba(FIRE); c.fillRect(-rad, -rad, rad * 2, rad * 2); }
    c.restore();
    for (let k = 0; k < 9; k++) { c.strokeStyle = rgba(BLACK, 0.3); c.lineWidth = 2; ring(0, 0, rad * (0.42 + k * 0.065)); c.stroke(); }
    c.fillStyle = rgba(BLACK);
    ring(0, 0, rad * 0.34);
    c.fill();
    text("声", 0, rad * 0.12, { size: rad * 0.34, w: 700, fam: KANA, track: 0, align: "center", color: col });
    c.restore();
    let x = 44;
    [..."Даббер"].forEach((ch, i) => {
      const hit = Math.exp(-(((u - 0.55 - i * 0.075) / 0.13) ** 2)) + 0.8 * Math.exp(-(((u - 1.55 - i * 0.075) / 0.13) ** 2));
      const w = step(500 + 300 * clamp(hit), 20);
      text(ch, x, H * 0.5 - 46 * hit + 60 * (1 - outExpo(seg(u, i * 0.02, i * 0.02 + 0.3))), { size: 290, w, track: 0, color: mix(col, FIRE, clamp(hit) * 0.7) });
      x += (measure(ch, 600, 0) - 0.045) * 290;
    });
  }

  function mixer(u, col) {
    text("Звукарь", 44, 74 + 254 + 50 * (1 - outExpo(seg(u, 0, 0.3))), { size: 292, w: 700, track: -0.05, color: col });
    const y = H * 0.76, n = 60, cw = (W - 88) / n, hush = 1 - outExpo(seg(u, 0.85, 1.15)), blink = seg(u, 1.95, 2.05) * (1 - seg(u, 2.1, 2.22));
    c.fillStyle = rgba(col);
    for (let i = 0; i < n; i++) {
      const loud = outCubic(seg(u, i * 0.006, i * 0.006 + 0.3)) * clamp(0.45 + 0.34 * Math.sin(i * 0.5 + u * 5) + 0.28 * Math.sin(i * 1.6 - u * 8)) * H * 0.34 * hush;
      const peep = 60 * Math.exp(-(((i + 0.5 - n * 0.77) / 2.2) ** 2)) * Math.sin(Math.PI * seg(u, 2, 2.4));
      pill(44 + i * cw, y - loud - peep - 8, cw * 0.62, loud + peep + 8);
    }
    const open = outCubic(seg(u, 1, 1.22));
    if (open <= 0) return;
    const part = inOut(seg(u, 1.12, 1.5)), cx = W * 0.762, cy = H * 0.53, rad = 92 * open * (1 + 0.16 * Math.sin(Math.PI * seg(u, 1.45, 1.7))), dx = 178 * part;
    if (part > 0 && dx < rad * 1.45) {
      const gap = dx * 2, meet = gap < rad * 2 ? Math.acos(gap / (2 * rad)) : 0, ang = meet + (Math.PI / 2 - meet) * 0.5;
      const px = cx - dx + Math.cos(ang) * rad, py = Math.sin(ang) * rad, reach = (cx - px) * 2;
      const grip = rad * Math.min(1.2, reach / (2 * rad)) * Math.min(1, gap / rad), hx = Math.sin(ang) * grip, hy = Math.cos(ang) * grip;
      c.beginPath();
      c.moveTo(px, cy - py);
      c.bezierCurveTo(px + hx, cy - py + hy, 2 * cx - px - hx, cy - py + hy, 2 * cx - px, cy - py);
      c.lineTo(2 * cx - px, cy + py);
      c.bezierCurveTo(2 * cx - px - hx, cy + py - hy, px + hx, cy + py - hy, px, cy + py);
      c.fill();
    }
    const lid = 1 - 0.95 * blink, look = 20 * Math.sin(Math.PI * 2 * seg(u, 2.3, 3.3));
    for (const dir of [-1, 1]) {
      c.fillStyle = rgba(col);
      c.beginPath();
      c.ellipse(cx + dx * dir, cy, rad, rad * lid, 0, 0, 7);
      c.fill();
      const slit = seg(u, 1.45, 1.62);
      if (slit > 0 && lid > 0.3) { c.fillStyle = rgba(FIRE); c.beginPath(); c.ellipse(cx + dx * dir + look, cy, 19 * slit, 62 * slit * lid, 0, 0, 7); c.fill(); }
      const ear = outExpo(seg(u, 1.5, 1.8));
      if (ear > 0) {
        c.fillStyle = rgba(col);
        c.beginPath();
        c.moveTo(cx + dir * 282, cy - 92);
        c.lineTo(cx + dir * 262, cy - 92 - 128 * ear);
        c.lineTo(cx + dir * 146, cy - 118);
        c.closePath();
        c.fill();
        for (let k = -1; k < 2; k++) line(cx + dir * 300, cy + 40 + k * 20, cx + dir * (300 + 104 * ear), cy + 40 + k * 44, col, 1, 6 * ear);
      }
    }
  }

  const CUES = [["Стой!", 1], ["Не уходи", 3], ["Обещаю", 3], ["Я вернусь", 3], ["А-а-а!", 3]];
  function timing(u, col) {
    text("Роспись", 44, 74 + 270 + 50 * (1 - outExpo(seg(u, 0, 0.3))), { size: 310, w: 700, track: -0.05, color: col });
    const head = W * 0.3, y = H * 0.63, tall = 124, speed = W * 0.37;
    let mouth = 0, at = 0.25;
    for (let x = head % 30 - (u * speed) % 30; x < W; x += 30) line(x, y - tall * 0.5 - 44, x, y - tall * 0.5 - 28, col, 0.35, 2);
    c.fillStyle = rgba(col, 0.16);
    c.fillRect(0, y - 2, W, 4);
    for (const [say, beats] of CUES) {
      const v = u - at, full = measure(say, 700, -0.03) * 66 + 96, len = 0.16 * beats + 0.06;
      const k = v <= 0 ? 0 : 1 - Math.exp(-v * 13) * Math.cos(v * 17), x = head - v * speed;
      const w = lerp(tall * 0.42, full, clamp(k, 0, 1.12)), h = lerp(tall * 0.42, tall, clamp(k, 0, 1.12)), live = v > 0 && v < len;
      c.fillStyle = rgba(live ? RED : col, v > len ? 0.88 : 1);
      pill(x, y - h / 2, w, h);
      if (k > 0.45) text(say, x + 48, y + 23, { size: 66, w: 700, track: -0.03, color: PAPER, alpha: seg(k, 0.45, 0.9) });
      at += (full + 74) / speed;
      if (live) mouth = Math.max(mouth, Math.abs(Math.sin(v / 0.16 * Math.PI)));
    }
    c.fillStyle = rgba(RED);
    c.fillRect(head - 4, y - tall * 0.5 - 62, 8, tall + 104);
    const born = outExpo(seg(u, 0.12, 0.42)), mx = W - 280, my = 236, mw = 176 * born, gape = 14 + 118 * mouth;
    if (born <= 0) return;
    const lips = (w, g, lift) => {
      c.beginPath();
      c.moveTo(mx - w, my);
      c.bezierCurveTo(mx - w * 0.55, my - g - lift, mx - w * 0.22, my - g - lift * 1.35, mx, my - g - lift * 0.55);
      c.bezierCurveTo(mx + w * 0.22, my - g - lift * 1.35, mx + w * 0.55, my - g - lift, mx + w, my);
      c.bezierCurveTo(mx + w * 0.6, my + g + lift * 1.5, mx - w * 0.6, my + g + lift * 1.5, mx - w, my);
      c.closePath();
    };
    c.fillStyle = rgba(RED);
    lips(mw, gape * 0.72, 52);
    c.fill();
    c.save();
    lips(mw * 0.76, gape * 0.62, 2);
    c.fillStyle = rgba(BLACK);
    c.fill();
    c.clip();
    c.fillStyle = rgba(WHITE);
    c.fillRect(mx - mw, my - gape * 0.62 - 10, mw * 2, 10 + gape * 0.4);
    c.restore();
  }

  const FROM = [..." 私は絶対に諦めない "], TO = [..."Я НЕ СДАМСЯ"], MESS = [..."字Ж声Щ夢Ю魂Ы心Ф"];
  function flaps(u, col) {
    const size = fit("Переводчик", W - 88, { w: 700, track: -0.05 });
    text("Переводчик", 44, 60 + size * 0.86 + 50 * (1 - outExpo(seg(u, 0, 0.3))), { size, w: 700, track: -0.05, color: col });
    const n = TO.length, cw = (W - 88 + 14) / n, w = cw - 14, h = Math.min(w * 1.32, H * 0.25), y0 = H * 0.5, mid = y0 + h / 2, flips = 4, beat = 0.1;
    const half = (ch, x, top, squash, tint) => {
      if (squash <= 0.01) return;
      c.save();
      c.translate(0, mid);
      c.scale(1, squash);
      c.translate(0, -mid);
      c.beginPath();
      c.rect(x, top ? y0 : mid, w, h / 2);
      c.clip();
      c.fillStyle = rgba(mix(BLACK, col, top ? 0.15 : 0.11));
      c.beginPath();
      c.roundRect(x, y0, w, h, 14);
      c.fill();
      const rus = /[А-ЯЁ]/.test(ch);
      if (ch !== " ") text(ch, x + w / 2, mid + h * (rus ? 0.245 : 0.27), { size: rus ? h * 0.68 : h * 0.72, w: 700, fam: rus ? SANS : KANA, track: 0, align: "center", color: tint });
      c.restore();
    };
    for (let i = 0; i < n; i++) {
      const x = 44 + i * cw, v = u - 0.72 - i * 0.055, turn = clamp(Math.floor(v / beat), -1, flips), p = clamp(v / beat - turn);
      const at = k => (k <= 0 ? FROM[i] : k >= flips ? TO[i] : MESS[(i * 3 + k * 5) % MESS.length]);
      const tint = mix(FIRE, col, turn >= flips ? seg(v, flips * beat, flips * beat + 0.5) : turn < 0 ? 1 : 0.2);
      if (turn < 0 || turn >= flips) { half(at(turn), x, true, 1, tint); half(at(turn), x, false, 1, tint); }
      else {
        half(at(turn + 1), x, true, 1, tint);
        half(at(turn), x, false, 1, tint);
        if (p < 0.5) half(at(turn), x, true, 1 - p * 2, tint);
        else half(at(turn + 1), x, false, p * 2 - 1, tint);
      }
      c.fillStyle = rgba(BLACK);
      c.fillRect(x, mid - 2.5, w, 5);
    }
  }

  const ROLES = [
    [dubber, "Герой дышит твоим голосом", BLACK, PAPER],
    [mixer, "Ты слышишь, как моргает кот", FIRE, ON_FLAT],
    [timing, "У тебя всё попадает в губы", PAPER, BLACK],
    [flaps, "Ты даёшь им русскую душу", BLACK, PAPER],
  ];
  const ROLE_S = 3.1;
  function praise(u, t) {
    const i = Math.min(3, Math.floor(u / ROLE_S)), v = u - i * ROLE_S, [show, words, back, col] = ROLES[i];
    fill(back);
    show(v, col);
    const say = Math.min(116, fit(words, W - 88, { w: 500, track: -0.04 }));
    words.split(" ").reduce((x, word, k) => {
      const a = seg(v, 0.5 + k * 0.1, 0.64 + k * 0.1);
      text(word, x, H - 66 + 22 * (1 - outCubic(a)), { size: say, w: 500, track: -0.04, color: col, alpha: a });
      return x + (measure(word, 500, -0.04) + 0.2) * say;
    }, 44);
    captions(t, "", "", col);
  }

  function thanks(u, t) {
    if (u < 2) {
      fill(BLACK);
      const size = 236;
      ["Без тебя", "серии не будет."].forEach((str, i) => text(str, W / 2, H / 2 + size * (i ? 0.86 : -0.16), { size, w: 500 + i * 200, align: "center", track: -0.045, alpha: lerp(0, 1, seg(u, i * 0.5, i * 0.5 + 0.16)), scale: 1 + u * 0.012 }));
      captions(t, "Глава 3", "君のおかげ");
      return;
    }
    fill(FIRE);
    const v = u - 2, str = "Спасибо", size = fit(str, W * 0.88, { w: 800, track: -0.045 }), full = measure(str, 500, 0) * size;
    let x = W / 2 - full / 2;
    [...str].forEach((ch, i) => {
      const cell = measure(ch, 500, 0) * size, w = step(500 + 300 * Math.sin(v * 5.2 - i * 0.7), 20), own = measure(ch, w, 0) * size;
      text(ch, x + (cell - own) / 2, H / 2 + size * 0.3 + 90 * (1 - outExpo(seg(v, i * 0.03, i * 0.03 + 0.35))), { size, w, track: 0, color: ON_FLAT, alpha: seg(v, i * 0.03, i * 0.03 + 0.08) });
      x += cell;
    });
    text("ありがとう", W / 2, H - 120, { size: 74, w: 700, fam: KANA, track: 0.1, align: "center", color: ON_FLAT, alpha: seg(v, 0.35, 0.55) });
    captions(t, "Глава 3", "каждому из вас", ON_FLAT);
  }

  const HERO_Q = 1.24, HERO_SIZE = 74, HERO_TOP = 6.5;
  function heroRow(s) {
    const lv = clamp(step(s, 0.25), -3, HERO_TOP), size = HERO_SIZE * HERO_Q ** lv, w = clamp(300 + lv * 85, 300, 800);
    const width = (measure("Ты герой", w, -0.05) + 0.1) * size;
    return { size, width, el: layer(`hero${lv}`, width, size * 1.3, g => {
      g.font = fontOf(size, w, SANS);
      g.letterSpacing = `${-0.05 * size}px`;
      g.fillStyle = rgba(BLACK);
      g.fillText("Ты герой", size * 0.05, size);
    }) };
  }
  function ladder(u) {
    fill(PAPER);
    const scroll = 3.4 * outCubic(seg(u, 0, 0.9)) + 1.1 * u + 0.62 * u ** 3;
    for (let n = 0; n < 60; n++) {
      const s = 7.1 + n - scroll;
      if (s < -3) continue;
      const size = HERO_SIZE * HERO_Q ** s, y = 64 + HERO_SIZE * (HERO_Q ** s - 1) / (HERO_Q - 1) * 1.02 + size * 0.3;
      if (y - size > H * 1.1) break;
      const row = heroRow(s), k = size / row.size;
      c.drawImage(row.el, W / 2 - row.width * k / 2, y - size, row.width * k, row.size * 1.3 * k);
    }
  }

  function wall(u, a) {
    const list = tiles;
    c.save();
    c.globalCompositeOperation = "destination-over";
    c.globalAlpha = a;
    if (!list.length) {
      const g = c.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, rgba(FIRE));
      g.addColorStop(1, rgba(GOLD));
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
      c.restore();
      return;
    }
    c.translate(W / 2, H / 2);
    c.rotate(13 * Math.PI / 180);
    const cw = 292, ch = 438, gap = 14, cols = Math.ceil(W * 1.35 / (cw + gap));
    for (let i = 0; i < cols; i++) {
      const dir = i % 2 ? 1 : -1, off = (u * 46 * dir + i * 170) % (ch + gap);
      for (let j = -3; j < 4; j++) {
        const img = list[Math.abs(i * 5 + (j + 3)) % list.length];
        c.drawImage(img, (i - cols / 2) * (cw + gap), j * (ch + gap) + off - ch / 2, cw, ch);
      }
    }
    c.restore();
  }

  function hero(u, t) {
    c.globalCompositeOperation = "source-over";
    fill(BLACK);
    const w = 800, track = -0.045, size = fit("ГЕРОЙ", W * 0.9, { w, track }), y = H / 2 + size * 0.36;
    const x0 = W / 2 - measure("ГЕРОЙ", w, track) * size / 2;
    const before = measure("ГЕР", w, track) * size, ow = measure("О", w, 0) * size;
    const ox = x0 + before + track * size + ow / 2, oy = y - size * 0.36;
    const dive = seg(u, 2.3, 3.4), z = 1 + u * 0.02 + 9.5 * inCubic(dive);
    const pan = inOut(seg(u, 2.2, 3.1));
    c.save();
    c.translate(lerp(ox, W / 2, pan), lerp(oy, H / 2, pan));
    c.scale(z, z);
    c.translate(-ox, -oy);
    c.globalCompositeOperation = "destination-out";
    text("ГЕРОЙ", x0, y, { size, w, track, color: BLACK });
    const iris = inOut(seg(u, 2.1, 2.6));
    if (iris > 0) { c.fillStyle = "#000"; c.beginPath(); c.ellipse(ox, oy, ow * 0.44 * iris, size * 0.36 * iris, 0, 0, 7); c.fill(); }
    c.restore();
    c.globalCompositeOperation = "source-over";
    wall(u, 1 - seg(dive, 0.3, 0.92));
    c.globalCompositeOperation = "source-over";
    if (u < 2.3) captions(t, "Глава 3", "это ты");
  }

  const LEN = [
    [title, 2.8, 2.5], [craft, 5.1, 4.5], [wave, 3.6, 3], [blueprint, 2.6, 2], [voice, 2.7, 2.5], [glyphs, 4.1, 3.5],
    [excuses, 5.5, 4.5], [slips, 5.4, 4.5], [digits, 2.25, 1.5], [board, 3.6, 3], [late, 4.2, 4], [omae, 2.5, 2], [nani, 1.2, 1], [souls, 3.2, 3], [gloom, 4.5, 4],
    [pulse, 5.1, 4.5], [oath, 4.8, 4], [rise, 3.6, 3], [done, 3.2, 3], [praise, ROLE_S * 4, 12], [thanks, 4, 4], [ladder, 3, 2.5], [hero, 3.5, 3],
  ].map(([scene, inner, len]) => [scene, len, inner / len]);
  const CUTS = [];
  const CALM = LEN.slice(0, LEN.findIndex(([scene]) => scene === omae)).reduce((sum, [, len]) => sum + len, 0.3);
  const TOTAL = LEN.reduce((at, [scene, len, pace]) => { CUTS.push([at, scene, pace]); return at + len; }, 0);

  function adopt() {
    const src = posters()[tiles.length];
    if (!src) return;
    const el = document.createElement("canvas");
    el.width = src.width;
    el.height = src.height;
    el.getContext("2d").drawImage(src, 0, 0);
    tiles.push(el);
  }

  let beat = 0;
  function draw(t) {
    if (t > CALM && ++beat % 6 === 0) adopt();
    let i = CUTS.length - 1;
    while (i > 0 && t < CUTS[i][0]) i--;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over";
    c.clearRect(0, 0, canvas.width, canvas.height);
    if (t >= TOTAL) return;
    c.setTransform(S, 0, 0, S, 0, 0);
    CUTS[i][1]((t - CUTS[i][0]) * CUTS[i][2], t);
  }

  async function warm(alive) {
    scratch.width = canvas.width;
    scratch.height = canvas.height;
    const jobs = [];
    for (let w = 200; w <= 800; w += 20) jobs.push(() => WAVE.forEach(([str]) => text(str, 0, 200, { size: WAVE_SIZE, w, skew: -0.19, track: -0.045 })));
    for (let s = -3; s <= HERO_TOP; s += 0.25) jobs.push(() => c.drawImage(heroRow(s).el, 0, 0));
    for (let i = 0; i < 4; i++) for (const v of [0.4, 0.9, 1.1, 1.3, 1.5, 2.4]) jobs.push(() => praise(i * ROLE_S + v, 0));
    for (let v = 0; v < 1.2; v += 0.15) jobs.push(() => thanks(2.01 + v, 0));
    jobs.push(() => glyphs(0, 0), () => excuses(9, 0), () => nani(0.2), () => digits(0, 0));
    for (const job of jobs) {
      if (!alive()) return;
      c = scratch.getContext("2d");
      c.setTransform(S, 0, 0, S, 0, 0);
      job();
      c = stage;
      await new Promise(next => setTimeout(next, 0));
    }
    scratch.width = scratch.height = 1;
  }

  return { draw, resize, warm, length: TOTAL, near: CUTS[CUTS.length - 1][0], reveal: TOTAL - 0.8, cuts: CUTS.map(([at]) => at) };
}
