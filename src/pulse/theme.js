
const VARS = ["--bg", "--bg-2", "--bg-glow-1", "--bg-glow-2", "--surface", "--surface-2", "--surface-3", "--line", "--ink", "--ink-soft", "--ink-dim",
  "--fire", "--ember", "--gold", "--on-accent", "--fire-rgb", "--gold-rgb", "--glow-rgb"];

export function applyTheme(theme) {
  if (!theme) return;
  const root = document.documentElement;
  if (theme.still) root.dataset.motion = "off";
  const accentOnly = theme.light ? ["--fire", "--ember", "--gold", "--on-accent", "--fire-rgb", "--gold-rgb", "--glow-rgb"] : VARS;
  for (const name of accentOnly) if (theme.vars && theme.vars[name]) root.style.setProperty(name, theme.vars[name]);
}
