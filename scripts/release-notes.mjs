import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
const plural = (n, one, few, many) => n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;

const version = readFileSync("VERSION", "utf8").trim();
const base = git("tag", "--merged", "HEAD", "--sort=-v:refname", "-l", "v[0-9]*").split("\n").find(tag => tag && tag !== `v${version}`);
if (!base) throw new Error("Не найден тег прошлого стабильного релиза");

const commits = git("log", "--no-merges", "--abbrev=8", "--format=- %h %s", `${base}..HEAD`, "--", ".", ":(exclude)VERSION").split("\n").filter(Boolean);

console.log(commits.length
  ? `Изменения после ${base.slice(1)}: ${commits.length} ${plural(commits.length, "коммит", "коммита", "коммитов")}\n\n${commits.join("\n")}`
  : `Без изменений после ${base.slice(1)}.`);
