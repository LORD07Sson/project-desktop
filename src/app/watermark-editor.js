import { apiGet, apiPost, apiUpload, apiBlob, openSheet, dismissSheet, toast, dialogSkeletonHtml, mediaUrl, askConfirm } from "./api.js";
import { pickFile } from "./attachments.js";
import { esc } from "./utils.js";
import { pressDone, still } from "./motion.js";

const EMPTY = { has: false, corner: "br", opacity: 60, scale: 15, x: null, y: null };
const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const IC = {
  drop: ic(`<path d="M12 3.5s6 6.4 6 10.8a6 6 0 0 1-12 0C6 9.9 12 3.5 12 3.5Z"/><path d="M9.2 15a3 3 0 0 0 2.5 2.6"/>`),
  trash: ic(`<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>`),
  close: ic(`<path d="M6 6l12 12M18 6 6 18"/>`),
  plus: ic(`<path d="M12 6v12M6 12h12"/>`),
  minus: ic(`<path d="M6 12h12"/>`),
  frame: ic(`<rect x="3" y="6" width="18" height="12" rx="2"/>`),
  find: ic(`<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>`),
};
const SCENES = [["art", "Кадр"], ["dark", "Тёмная сцена"], ["light", "Светлая сцена"]];
const SPOTS = [0, .5, 1].flatMap(y => [0, .5, 1].map(x => [x, y]));
const SPOT_NAMES = ["Слева сверху", "Сверху", "Справа сверху", "Слева", "По центру", "Справа", "Слева снизу", "Снизу", "Справа снизу"];

export function loadWatermark(titleId) {
  return apiGet(`/titles/${titleId}/watermark`).catch(() => ({ ...EMPTY }));
}

export function watermarkSectionHtml(titleId, wm) {
  const art = titleId ? ["banner", "poster"].map(k => `url('${esc(mediaUrl(`/titles/${titleId}/art/${k}`, { w: 960 }))}')`).join(",") : "";
  const src = wm.has ? mediaUrl(`/titles/${titleId}/watermark/image`, { v: Date.now() }) : "";
  const lead = titleId ? "Накладывается на все серии тайтла при сборке финала." : "Для серий без тайтла и тайтлов, у которых нет своего логотипа.";
  const slider = (id, name, min, step, value) => `<label class="wmk-range"><span>${name}</span><b id="${id}-val">${value}%</b><input id="${id}" type="range" min="${min}" max="100" step="${step}" value="${value}"></label>`;
  const head = `<div class="wmk-head"><h3>${titleId ? "Логотип на видео" : "Логотип студии"}</h3><p>${lead}</p></div>`;
  if (!wm.has) {
    return `<div class="wmk" id="ta-watermark">${head}
      <button type="button" class="wmk-slot" id="wm-pick"><i>${IC.drop}</i><b>Загрузить логотип</b><small>PNG с прозрачным фоном</small></button>
      ${titleId ? `<p class="wmk-note">Пока своего нет, при сборке берётся логотип студии. <button type="button" class="pf-link" id="wm-open-studio">Открыть его</button></p>` : ""}
    </div>`;
  }
  return `<div class="wmk" id="ta-watermark">${head}
    <div class="wmk-grid">
      <div class="wmk-left">
        <div class="wmk-screen">
          <div class="wm-view" id="wm-view">
            <div class="wm-stage" id="wm-stage" data-bg="art"${art ? ` style="--art:${art}"` : ""}>
              <i class="wm-g wm-safe"></i><i class="wmk-guide x" hidden></i><i class="wmk-guide y" hidden></i>
              <img class="wm-logo" id="wm-logo" tabindex="0" draggable="false" src="${src}" alt="Логотип, двигается мышью и стрелками">
            </div>
          </div>
          <div class="wmk-zoom">
            <button type="button" id="wm-zoom-out" title="Отдалить" aria-label="Отдалить">${IC.minus}</button>
            <span id="wm-zoom-val">100%</span>
            <button type="button" id="wm-zoom-in" title="Приблизить" aria-label="Приблизить">${IC.plus}</button>
            <button type="button" id="wm-zoom-fit" title="Весь кадр" aria-label="Весь кадр">${IC.frame}</button>
            <button type="button" id="wm-zoom-logo" title="Приблизить к логотипу" aria-label="Приблизить к логотипу">${IC.find}</button>
          </div>
        </div>
        <div class="wmk-scenes">${SCENES.map(([k, t], i) => `<button type="button" class="${i ? "" : "on"}" data-wm-scene="${k}"><span class="wm-stage" data-bg="${k}"${art ? ` style="--art:${art}"` : ""}><img src="${src}" alt=""></span><small>${t}</small></button>`).join("")}</div>
        <p class="wmk-note" id="wm-tip">Тащите логотип мышью. Стрелки двигают на 1%, с Shift на 5%, колесо приближает.</p>
      </div>
      <div class="wmk-side">
        <div class="wmk-file">
          <span class="wmk-thumb"><img src="${src}" alt=""></span>
          <span class="wmk-name"><b title="${esc(wm.name || "logo.png")}">${esc(wm.name || "logo.png")}</b><button type="button" class="pf-link" id="wm-pick">Заменить</button></span>
          <button type="button" class="wmk-del" id="wm-clear" title="Убрать логотип" aria-label="Убрать логотип">${IC.trash}</button>
        </div>
        <div class="wmk-trim" id="wm-trim-row" hidden><span></span><button type="button" class="btn sm" id="wm-trim">Обрезать</button></div>
        <div class="wmk-place">
          <div class="wmk-pad" role="group" aria-label="Место на кадре">${SPOTS.map(([x, y], i) => `<button type="button" data-wm-preset="${x}:${y}" title="${SPOT_NAMES[i]}" aria-label="${SPOT_NAMES[i]}"><i></i></button>`).join("")}</div>
          <div class="wmk-where"><b id="wm-pos-name"></b><span id="wm-pos-label"></span>
            <button type="button" class="wmk-snap" id="wm-snap" aria-pressed="false">Магнит к краям</button></div>
        </div>
        ${slider("wm-scale", "Размер", 1, 1, wm.scale)}
        ${slider("wm-opacity", "Видимость", 5, 5, wm.opacity)}
        <p class="wmk-warn" id="wm-warn" hidden></p>
        <button type="button" class="btn primary" id="wm-save" disabled>Сохранить</button>
      </div>
    </div>
  </div>`;
}

async function readLogo(titleId) {
  const shot = await window.createImageBitmap(await apiBlob(`/titles/${titleId}/watermark/image`));
  const w = Math.min(240, shot.width), h = Math.max(1, Math.round(shot.height * w / shot.width));
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const c = canvas.getContext("2d", { willReadFrequently: true });
  c.drawImage(shot, 0, 0, w, h);
  shot.close();
  const px = c.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1, ink = 0;
  const tones = new Float64Array(256);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, a = px[i + 3];
    if (a < 12) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    ink += a;
    tones[Math.round(px[i] * .2126 + px[i + 1] * .7152 + px[i + 2] * .0722)] += a;
  }
  if (x1 < 0) return null;
  const seen = bg => tones.reduce((sum, n, tone) => sum + n * Math.abs(tone - bg) / 255, 0) / ink;
  return { empty: 1 - (x1 - x0 + 1) * (y1 - y0 + 1) / (w * h), light: seen(225), dark: seen(30) };
}

export function wireWatermarkSection(sheet, titleId, wm, rerender) {
  sheet.querySelector("#wm-open-studio")?.addEventListener("click", () => openStudioWatermark());
  const CORNER_POS = { tl: [0, 0], tr: [1, 0], bl: [0, 1], br: [1, 1], c: [.5, .5] };
  const startPos = wm.x != null && wm.y != null ? [wm.x, wm.y] : (CORNER_POS[wm.corner] || [1, 1]);
  let wmX = startPos[0], wmY = startPos[1];
  let wmSnap = false, look = null;
  const stage = sheet.querySelector("#wm-stage");
  const logo = sheet.querySelector("#wm-logo");
  const MARGIN = 0.02;
  const field = id => Number(sheet.querySelector(`#${id}`)?.value ?? wm[id.slice(3)]);
  const saveBtn = sheet.querySelector("#wm-save");
  const stamp = () => [wmX.toFixed(4), wmY.toFixed(4), field("wm-opacity"), field("wm-scale")].join();
  let saved = stamp();
  const place = (box, img) => {
    const sw = box.clientWidth, w = sw * field("wm-scale") / 100, m = sw * MARGIN;
    img.style.width = `${w}px`;
    const h = img.offsetHeight || w * .4;
    img.style.left = `${m + Math.max(0, sw - w - 2 * m) * wmX}px`;
    img.style.top = `${m + Math.max(0, box.clientHeight - h - 2 * m) * wmY}px`;
    img.style.opacity = String(field("wm-opacity") / 100);
  };
  const layoutLogo = () => {
    if (!stage || !logo) return;
    place(stage, logo);
    sheet.querySelectorAll(".wmk-scenes .wm-stage").forEach(box => place(box, box.querySelector("img")));
    const spot = SPOTS.findIndex(([x, y]) => Math.abs(x - wmX) < .012 && Math.abs(y - wmY) < .012);
    sheet.querySelectorAll("[data-wm-preset]").forEach((b, i) => b.classList.toggle("on", i === spot));
    sheet.querySelector("#wm-pos-name").textContent = SPOT_NAMES[spot] || "Своё место";
    sheet.querySelector("#wm-pos-label").textContent = spot >= 0 ? "" : `${Math.round(wmX * 100)}% слева, ${Math.round(wmY * 100)}% сверху`;
    for (const id of ["wm-scale", "wm-opacity"]) {
      const input = sheet.querySelector(`#${id}`);
      input.style.setProperty("--p", `${(input.value - input.min) / (input.max - input.min) * 100}%`);
      sheet.querySelector(`#${id}-val`).textContent = id === "wm-scale" ? `${input.value}% · ${Math.round(19.2 * input.value)} px` : `${input.value}%`;
    }
    const warn = sheet.querySelector("#wm-warn"), k = field("wm-opacity") / 100;
    const lost = look ? [look.light * k < .13 ? "светлых" : "", look.dark * k < .13 ? "тёмных" : ""].filter(Boolean) : [];
    warn.hidden = !lost.length;
    const hopeless = lost.length === 1 && (lost[0] === "светлых" ? look.light : look.dark) < .2;
    warn.textContent = lost.length ? `На ${lost.join(" и ")} сценах логотип почти не виден. ${hopeless ? "Поможет картинка с обводкой или тенью." : "Поднимите видимость."}` : "";
    if (!saveBtn.classList.contains("pd-ok")) saveBtn.disabled = stamp() === saved;
  };
  const glide = () => {
    if (still() || !stage) return;
    sheet.querySelector(".wmk").classList.add("glide");
    clearTimeout(glide.t);
    glide.t = setTimeout(() => sheet.querySelector(".wmk")?.classList.remove("glide"), 380);
  };
  const setPos = (x, y, snap = true) => {
    const near = v => (snap && wmSnap ? ([0, .5, 1].find(t => Math.abs(v - t) < 0.025) ?? v) : v);
    wmX = Math.max(0, Math.min(1, near(x)));
    wmY = Math.max(0, Math.min(1, near(y)));
    layoutLogo();
  };
  const guides = on => {
    for (const [cls, v] of [["x", wmX], ["y", wmY]]) {
      const g = stage.querySelector(`.wmk-guide.${cls}`);
      g.hidden = !on || ![0, .5, 1].includes(v);
      g.style.setProperty("--at", v === .5 ? "50%" : v ? `${100 - 2 * (cls === "y" ? 16 / 9 : 1)}%` : `${2 * (cls === "y" ? 16 / 9 : 1)}%`);
    }
  };
  if (stage && logo) {
    logo.addEventListener("load", layoutLogo);
    new window.ResizeObserver(layoutLogo).observe(stage);
    readLogo(titleId).then(r => {
      look = r;
      if (!sheet.isConnected || !r) return;
      const row = sheet.querySelector("#wm-trim-row");
      row.hidden = r.empty < .12;
      row.querySelector("span").textContent = `Вокруг рисунка пусто: ${Math.round(r.empty * 100)}% картинки`;
      layoutLogo();
    }).catch(() => {});
    const view = sheet.querySelector("#wm-view");
    let zoom = 1;
    const ZOOM_MIN = 1, ZOOM_MAX = 8;
    const applyZoom = (z, anchorX = 0.5, anchorY = 0.5) => {
      const oldW = stage.clientWidth, oldH = stage.clientHeight;
      const ax = (view.scrollLeft + view.clientWidth * anchorX) / oldW;
      const ay = (view.scrollTop + view.clientHeight * anchorY) / oldH;
      zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
      stage.style.width = `${zoom * 100}%`;
      layoutLogo();
      view.scrollLeft = ax * stage.clientWidth - view.clientWidth * anchorX;
      view.scrollTop = ay * stage.clientHeight - view.clientHeight * anchorY;
      const val = sheet.querySelector("#wm-zoom-val");
      if (val) val.textContent = `${Math.round(zoom * 100)}%`;
    };
    view.addEventListener("wheel", e => {
      e.preventDefault();
      const r = view.getBoundingClientRect();
      applyZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }, { passive: false });
    sheet.querySelector("#wm-zoom-in").addEventListener("click", () => applyZoom(zoom * 1.5));
    sheet.querySelector("#wm-zoom-out").addEventListener("click", () => applyZoom(zoom / 1.5));
    sheet.querySelector("#wm-zoom-fit").addEventListener("click", () => applyZoom(1));
    sheet.querySelector("#wm-zoom-logo").addEventListener("click", () => {
      applyZoom(5);
      const cx = logo.offsetLeft + logo.offsetWidth / 2, cy = logo.offsetTop + logo.offsetHeight / 2;
      view.scrollLeft = cx - view.clientWidth / 2;
      view.scrollTop = cy - view.clientHeight / 2;
    });
    sheet.querySelector("#wm-snap").addEventListener("click", e => {
      wmSnap = !wmSnap;
      e.currentTarget.setAttribute("aria-pressed", String(wmSnap));
    });
    sheet.querySelectorAll("[data-wm-scene]").forEach(b => b.addEventListener("click", () => {
      stage.dataset.bg = b.dataset.wmScene;
      sheet.querySelectorAll("[data-wm-scene]").forEach(x => x.classList.toggle("on", x === b));
    }));
    let pan = null;
    view.addEventListener("pointerdown", e => {
      if (e.button !== 1) return;
      pan = { x: e.clientX, y: e.clientY, sl: view.scrollLeft, st: view.scrollTop };
      view.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    view.addEventListener("pointermove", e => {
      if (!pan) return;
      view.scrollLeft = pan.sl - (e.clientX - pan.x);
      view.scrollTop = pan.st - (e.clientY - pan.y);
    });
    view.addEventListener("pointerup", () => { pan = null; });
    const toFraction = (clientX, clientY, grabX, grabY) => {
      const r = stage.getBoundingClientRect();
      const w = logo.offsetWidth, h = logo.offsetHeight, m = r.width * MARGIN;
      const left = clientX - r.left - grabX, top = clientY - r.top - grabY;
      return [(left - m) / Math.max(1, r.width - w - 2 * m), (top - m) / Math.max(1, r.height - h - 2 * m)];
    };
    let drag = null;
    stage.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      const lr = logo.getBoundingClientRect();
      drag = e.target === logo ? { gx: e.clientX - lr.left, gy: e.clientY - lr.top } : { gx: lr.width / 2, gy: lr.height / 2 };
      stage.setPointerCapture(e.pointerId);
      const [x, y] = toFraction(e.clientX, e.clientY, drag.gx, drag.gy);
      if (e.target !== logo) glide();
      setPos(x, y);
      guides(wmSnap);
      e.preventDefault();
    });
    stage.addEventListener("pointermove", e => {
      if (!drag) return;
      const [x, y] = toFraction(e.clientX, e.clientY, drag.gx, drag.gy);
      setPos(x, y);
      guides(wmSnap);
    });
    const stop = () => { drag = null; guides(false); };
    stage.addEventListener("pointerup", stop);
    stage.addEventListener("pointercancel", stop);
    logo.addEventListener("keydown", e => {
      const step = e.shiftKey ? 0.05 : 0.01;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault();
      setPos(wmX + d[0], wmY + d[1], false);
    });
    sheet.querySelectorAll("[data-wm-preset]").forEach(btn => btn.addEventListener("click", () => {
      const [x, y] = btn.dataset.wmPreset.split(":").map(Number);
      glide();
      setPos(x, y, false);
    }));
    layoutLogo();
  }
  sheet.querySelectorAll("#wm-opacity, #wm-scale").forEach(x => x.addEventListener("input", layoutLogo));
  const wmFields = () => ({ x: String(wmX), y: String(wmY), opacity: String(field("wm-opacity")), scale: String(field("wm-scale")) });

  sheet.querySelector("#wm-pick").addEventListener("click", async () => {
    const file = await pickFile("image/png");
    if (!file) return;
    try {
      const done = await apiUpload(`/titles/${titleId}/watermark`, file, wmFields());
      toast(done && done.trimmed ? "Логотип загружен, пустые поля обрезаны." : "Логотип загружен.", "success");
      await rerender();
    } catch (e) { toast(`Не удалось загрузить: ${e.message}`, "error"); }
  });
  saveBtn?.addEventListener("click", async () => {
    const f = wmFields(), sent = stamp();
    saveBtn.disabled = true;
    try {
      await apiPost(`/titles/${titleId}/watermark/settings`, { x: Number(f.x), y: Number(f.y), opacity: Number(f.opacity), scale: Number(f.scale) });
    } catch (e) {
      toast(`Не удалось сохранить: ${e.message}`, "error");
      saveBtn.disabled = false;
      return;
    }
    saved = sent;
    await pressDone(saveBtn, "Сохранено", 1200);
    saveBtn.classList.remove("pd-ok");
    saveBtn.style.minWidth = "";
    saveBtn.textContent = "Сохранить";
    layoutLogo();
  });
  sheet.querySelector("#wm-trim")?.addEventListener("click", async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await apiPost(`/titles/${titleId}/watermark/trim`, {});
      toast(r.trimmed ? "Пустые поля обрезаны, на видео логотип остался на том же месте." : "Обрезать нечего, пустых полей нет.", "success");
      await rerender();
    } catch (err) {
      toast(`Не удалось обрезать: ${err.message}`, "error");
      btn.disabled = false;
    }
  });
  sheet.querySelector("#wm-clear")?.addEventListener("click", async () => {
    if (!await askConfirm(titleId ? "Убрать логотип у тайтла?" : "Убрать логотип студии?")) return;
    try {
      await apiPost(`/titles/${titleId}/watermark/delete`, {});
      await rerender();
    } catch (e) { toast(`Не удалось убрать: ${e.message}`, "error"); }
  });
}

export async function openStudioWatermark() {
  const overlay = openSheet(dialogSkeletonHtml(4), "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("wmk-sheet");
  async function render() {
    const wm = await loadWatermark(0);
    sheet.innerHTML = `<button type="button" class="ta-close" data-close aria-label="Закрыть">${IC.close}</button>${watermarkSectionHtml(0, wm)}`;
    sheet.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
    wireWatermarkSection(sheet, 0, wm, render);
  }
  await render();
}
