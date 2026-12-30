import "@fontsource-variable/manrope";
import { applyTheme } from "./theme.js";
import { showTeam } from "./team.js";

let started = false;

document.addEventListener("error", e => {
  if (e.target.tagName === "IMG" && e.target.closest(".tm-av")) e.target.remove();
}, true);

function showEmpty(text) {
  const wrap = document.querySelector("#wrap");
  const box = document.createElement("div");
  box.className = "pl-empty";
  const b = document.createElement("b");
  b.textContent = "Здесь пока пусто";
  box.append(b, document.createTextNode(String(text || "")));
  wrap.replaceChildren(box);
}

window.addEventListener("message", ev => {
  if (ev.origin !== window.location.origin || ev.source !== window.parent) return;
  const msg = ev.data;
  if (!msg || msg.source !== "app" || started) return;
  if (msg.type === "pulse-error") { started = true; applyTheme(msg.theme); showEmpty(String(msg.text || "Не удалось загрузить данные.")); return; }
  if (msg.type !== "pulse-data" || !msg.data) return;
  started = true;
  const data = msg.data;
  applyTheme(msg.theme);
  if (!data.team?.people?.length) { showEmpty("Когда в команде появятся люди, здесь будет видно, кого ждут серии и кто чем занят."); return; }
  showTeam(document.querySelector("#wrap"), data, { send: out => window.parent.postMessage({ source: "pulse", ...out }, window.location.origin) });
});

window.parent.postMessage({ source: "pulse", type: "ready" }, window.location.origin);
