const root = document.documentElement;
const strip = document.querySelector("#tabstrip");
const apps = document.querySelector("#titlebar-apps");

const flag = (name, value) => {
  if (value === null) root.removeAttribute(name);
  else if (root.getAttribute(name) !== value) root.setAttribute(name, value);
};

function bars() {
  const fan = !!strip?.classList.contains("fan");
  flag("data-apps-off", apps?.hidden ? "" : null);
  flag("data-fan", !fan ? null : !strip.hidden && !apps?.hidden ? "bar" : "on");
}

function sheets() {
  flag("data-report-open", document.querySelector("body > .report-detail-overlay") ? "" : null);
  flag("data-watch-open", document.querySelector("body > .wm-modal") ? "" : null);
}

function tab() {
  flag("data-at-tab", document.querySelector(".tab-panel.active")?.dataset.panel ?? null);
}

bars();
sheets();
tab();
const watch = new MutationObserver(bars);
for (const el of [strip, apps]) if (el) watch.observe(el, { attributes: true, attributeFilter: ["class", "hidden"] });
new MutationObserver(sheets).observe(document.body, { childList: true });
const tabs = new MutationObserver(tab);
document.querySelectorAll(".tab-panel").forEach(p => tabs.observe(p, { attributes: true, attributeFilter: ["class"] }));
