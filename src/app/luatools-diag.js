export function agoText(ts) {
  if (!ts) return "";
  const min = Math.floor((Date.now() - ts) / 60e3);
  if (min < 1) return "только что";
  if (min < 60) return `${min} мин. назад`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} ч. назад` : new Date(ts).toLocaleDateString("ru-RU");
}

export function humanDlError(e) {
  const t = String(e || "");
  if (/отмен/i.test(t)) return "Отменено";
  if (/404|not found|нет в|нет на сервере/i.test(t)) return t.replace(/:?\s*HTTP 404 Not Found/i, "").trim() || "Нет в источнике";
  if (/401|403|unauthor|forbidden/i.test(t)) return "Нет доступа. Проверьте вход или ключ";
  if (/timed? ?out|таймаут|network|сеть|dns/i.test(t)) return "Сеть недоступна. Попробуйте DNS-over-HTTPS";
  return t;
}


function stripTomlComment(val) {
  let q = "";
  for (let i = 0; i < val.length; i++) {
    const c = val[i];
    if (q) {
      if (q === '"' && c === "\\") { i++; continue; }
      if (c === q) q = "";
    } else {
      if (c === '"' || c === "'") q = c;
      else if (c === "#") return val.slice(0, i).trimEnd();
    }
  }
  return val.trimEnd();
}

export function tomlProblems(src) {
  const errs = [];
  const seenSections = new Set();
  let keys = new Set(), section = "", multi = null, depth = 0;
  src.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (multi) { if (raw.includes(multi)) multi = null; return; }
    if (depth > 0) {
      const clean = stripTomlComment(raw).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "");
      depth += (clean.match(/\[/g) || []).length - (clean.match(/\]/g) || []).length;
      return;
    }
    const line = raw.replace(/^\s+|\s+$/g, "");
    if (!line || line.startsWith("#")) return;
    const secArr = line.match(/^\[\[\s*([A-Za-z0-9_.\-"' ]+?)\s*\]\]\s*(#.*)?$/);
    const secTbl = !secArr && line.match(/^\[\s*([A-Za-z0-9_.\-"' ]+?)\s*\]\s*(#.*)?$/);
    const sec = secArr || secTbl;
    if (sec) {
      const arr = Boolean(secArr);
      if (!arr && seenSections.has(sec[1])) errs.push(`строка ${n}: секция [${sec[1]}] повторяется`);
      seenSections.add(sec[1]); section = sec[1]; keys = new Set();
      return;
    }
    if (line.startsWith("[")) { errs.push(`строка ${n}: неверный заголовок секции`); return; }
    const kv = line.match(/^([A-Za-z0-9_\-."']+)\s*=\s*(.*)$/);
    if (!kv) { errs.push(`строка ${n}: ожидается «ключ = значение»`); return; }
    const full = `${section}.${kv[1]}`;
    if (keys.has(full)) errs.push(`строка ${n}: ключ ${kv[1]} повторяется`);
    keys.add(full);
    const v = stripTomlComment(kv[2]).trim();
    if (!v) { errs.push(`строка ${n}: пустое значение`); return; }
    for (const q of ['"""', "'''"]) if (v.startsWith(q) && v.indexOf(q, 3) < 0) { multi = q; return; }
    const stripped = v.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'[^']*'/g, "");
    if (/["']/.test(stripped)) { errs.push(`строка ${n}: незакрытая кавычка`); return; }
    const bal = (stripped.match(/[[{]/g) || []).length - (stripped.match(/[\]}]/g) || []).length;
    if (bal > 0 && stripped.trim().startsWith("[")) depth = bal;
    else if (bal !== 0) errs.push(`строка ${n}: несбалансированные скобки`);
    else if (!/^(".*"|'.*'|\[.*\]|\{.*\}|true|false|[+-]?(\d[\d_]*(\.\d+)?([eE][+-]?\d+)?|0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|inf|nan)|\d{4}-\d\d-\d\d.*)$/.test(stripped.trim() ? v.trim() : v))
      errs.push(`строка ${n}: непонятное значение «${v.trim().slice(0, 24)}»`);
  });
  if (multi) errs.push("незакрытая многострочная строка");
  if (depth > 0) errs.push("незакрытый массив");
  return errs;
}
