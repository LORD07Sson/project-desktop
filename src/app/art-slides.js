// Character art behind a tile; several characters → a slow crossfade slideshow.

const SLIDE_MS = 5000;
let timer = null;

/** Background layers for a tile. urls: ready-to-use image urls (already proxied), first one shown first. */
export function artSlidesHtml(urls) {
  const list = [...new Set((urls || []).filter(Boolean))];
  if (!list.length) return "";
  const esc = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "%27").replace(/</g, "&lt;");
  startArtSlides();
  list.forEach(watchArt);
  return `<span class="art-slides" aria-hidden="true">${list.map((u, i) => `<i${i ? "" : ` class="on"`} data-art="${esc(u)}" style="background-image:url('${esc(u)}')"></i>`).join("")}</span>`;
}

const RETRY_MS = [2000, 10000, 65000];
const watched = new Set();

function watchArt(url) {
  if (watched.has(url)) return;
  watched.add(url);
  const attempt = n => {
    const img = new Image();
    img.onload = () => {
      watched.delete(url);
      if (!n) return;
      document.querySelectorAll(".art-slides i").forEach(el => {
        if (el.dataset.art !== url) return;
        const bg = el.style.backgroundImage;
        el.style.backgroundImage = "none";
        requestAnimationFrame(() => { el.style.backgroundImage = bg; });
      });
    };
    img.onerror = () => {
      if (n < RETRY_MS.length) setTimeout(attempt, RETRY_MS[n], n + 1);
      else watched.delete(url);
    };
    img.src = url;
  };
  attempt(0);
}

function step() {
  if (document.hidden) return;
  document.querySelectorAll(".art-slides").forEach(box => {
    const slides = box.children;
    if (slides.length < 2) return;
    const cur = [...slides].findIndex(s => s.classList.contains("on"));
    slides[cur < 0 ? 0 : cur].classList.remove("on");
    slides[(cur + 1) % slides.length].classList.add("on");
  });
}

function startArtSlides() {
  if (timer || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  timer = setInterval(step, SLIDE_MS);
}
