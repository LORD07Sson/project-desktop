import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
const plural = (n, one, few, many) => n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;

const version = readFileSync("VERSION", "utf8").trim();
const base = git("tag", "--merged", "HEAD", "--sort=-v:refname", "-l", "v[0-9]*").split("\n").find(tag => tag && tag !== `v${version}`);
if (!base) throw new Error("Не найден тег прошлого стабильного релиза");

const known = readFileSync(".github/release-ru.txt", "utf8").split(/\r?\n/).filter(Boolean).map(line => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1).trim()]);
const commits = git("log", "--no-merges", "--format=%H%x1f%s%x1f%(trailers:key=RU,valueonly,unfold,separator=%x20)%x1e", `${base}..HEAD`, "--", ".", ":(exclude)VERSION")
  .split("\x1e").map(row => row.trim()).filter(Boolean).map(row => {
    const [sha, subject, ru] = row.split("\x1f");
    const text = ru?.trim() || known.find(([short]) => sha.startsWith(short))?.[1];
    if (!text) console.error(`::warning::Нет русского описания: ${sha.slice(0, 8)} ${subject}`);
    return `- ${sha.slice(0, 8)} ${text || subject}`;
  });

console.log(commits.length
  ? `Изменения после ${base.slice(1)}: ${commits.length} ${plural(commits.length, "коммит", "коммита", "коммитов")}\n\n${commits.join("\n")}`
  : `Без изменений после ${base.slice(1)}.`);
