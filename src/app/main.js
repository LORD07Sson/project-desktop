
import "@fontsource-variable/manrope";
import { installFileLogging } from "./applog.js";
import { appWindow } from "./tauri.js";
import { installWindowChrome } from "./window-chrome.js";
import { tryRestoreSession } from "./auth.js";

installFileLogging();
installWindowChrome();
startSplash();
import "./root-flags.js";
import "./density.js";
import "./ui-prefs.js";
import "./season.js";
import "./tabs.js";
import "./qc.js";
import "./media-tools.js";
import "./deeplink.js";
import "./tune.js";
import { maybeAutoCheckUpdates } from "./settings.js";
import "./notifications.js";
import "./chat-notify.js";
import "./presence.js";
import "./telemetry.js";
import "./command-palette.js";
import "./select-bar.js";
import "./ref-peek.js";
import "./titlebar-menus.js";
import "./shortcuts-help.js";
import "./idle-scene.js";
import "./file-drop.js";
import "./force-update.js";
import "./lofi.js";
import "./avatar-hover.js";
import "./award-cards.js";
import "./feed-badge.js";
import "./clip-title.js";
import "./watch.js";
import { installLiquidNav } from "./nyaa-fx.js";
import { startEmojiIcons, watchText } from "./icons.js";
import { markBusyText } from "./motion.js";
import { startGlobalTactileIcons } from "./ui-sfx.js";
import { startPasswordReveal } from "./password-reveal.js";
import { initLiveIsland } from "./live-island.js";
import { startAntivirusAuto } from "./antivirus-ui.js";
import { startSplash } from "./splash.js";
installLiquidNav();
document.addEventListener("contextmenu", e => {
  if (e.defaultPrevented) return;
  const t = e.target instanceof window.Element ? e.target : null;
  if (t && t.closest("input, textarea, [contenteditable=''], [contenteditable='true']")) return;
  if (String(window.getSelection?.() || "").trim()) return;
  e.preventDefault();
});
watchText(markBusyText);
startEmojiIcons();
startGlobalTactileIcons();
startPasswordReveal();
initLiveIsland();
startAntivirusAuto();

const pausedAnims = new Set();
const syncAnimPause = () => {
  const paused = document.hidden || !document.hasFocus();
  if (paused) {
    document.documentElement.dataset.paused = "1";
    for (const a of document.getAnimations({ subtree: true })) {
      if (a.playState === "running" && a.effect?.getTiming?.().iterations === Infinity) {
        a.pause();
        pausedAnims.add(a);
      }
    }
  } else {
    delete document.documentElement.dataset.paused;
    for (const a of pausedAnims) {
      if (a.playState === "paused") a.play();
    }
    pausedAnims.clear();
  }
};
window.addEventListener("blur", syncAnimPause);
window.addEventListener("focus", syncAnimPause);
document.addEventListener("visibilitychange", syncAnimPause);
syncAnimPause();

tryRestoreSession();
setTimeout(() => appWindow.show(), 0); // DevSkim: ignore DS172411
setTimeout(maybeAutoCheckUpdates, 3000); // DevSkim: ignore DS172411

setTimeout(() => {
  import("./local-render.js").then(m => m.prepareLocalRender()).catch(() => { });
}, 8000);

const offerRerender = tries => setTimeout(async () => {
  if (document.querySelector("#app-screen").hidden) { if (tries) offerRerender(tries - 1); return; }
  const [check, tabs, { state }] = await Promise.all([import("./post-check.js"), import("./tabs.js"), import("./state.js")]);
  if (!state.isAdmin) return;
  check.offerPostCheck(() => {
    try { localStorage.setItem("project-uploads-part", "check"); } catch (_) { }
    tabs.switchTab("a365");
  });
}, 20000);
offerRerender(30);

for (const type of ["pointerdown", "focusin"]) {
  document.addEventListener(type, e => {
    const el = e.target.closest?.("input, textarea");
    if (el && !el.hasAttribute("autocomplete")) el.setAttribute("autocomplete", "off");
  }, true);
}
