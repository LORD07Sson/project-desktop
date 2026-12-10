//! Регрессионные тесты русской постобработки Ren'Py-перевода.
//!
//! Каждая строка фикстуры — реальная реплика из игры с её контекстом
//! (тип строки, пол говорящего, пол слушателя, настроение) и входом из
//! памяти переводов (TM). Тест прогоняет её через `polish_cached_line` —
//! тот же код, которым приложение обрабатывает попадания в TM, — и
//! сравнивает с ожидаемым результатом.
//!
//! * `cargo test renpy_translate` — регрессии (должны проходить всегда).
//! * `cargo test renpy_translate -- --ignored known_issues` — известные,
//!   ещё не исправленные ошибки: ожидание там — правильный перевод.
//!   Когда ошибка исправлена, строку переносят в `renpy_regressions.tsv`.
//! * `build_regression_fixture` (ignored) пересобирает фикстуру из игр,
//!   см. комментарий у функции.
//!
//! Формат TSV: `game kind gender listener mood orig input expected`,
//! табуляция/перевод строки/обратный слэш внутри полей экранируются как
//! `\t`, `\n`, `\\`. Строки, начинающиеся с `#`, — комментарии.

use super::*;

const REGRESSIONS: &str = include_str!("../test-data/renpy_regressions.tsv");
const KNOWN_ISSUES: &str = include_str!("../test-data/renpy_known_issues.tsv");
const GENDERS: &str = include_str!("../test-data/renpy_regressions_genders.json");

struct Case {
    line: usize,
    game: String,
    kind: String,
    gender: char,
    listener: char,
    mood: usize,
    orig: String,
    input: String,
    expected: String,
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('t') => out.push('\t'),
            Some('n') => out.push('\n'),
            Some('r') => out.push('\r'),
            Some('\\') => out.push('\\'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('\t', "\\t")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
}

fn parse_cases(text: &str) -> Vec<Case> {
    let mut out = Vec::new();
    for (idx, raw) in text.lines().enumerate() {
        let line = raw.trim_end_matches('\r');
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        assert!(
            cols.len() == 8,
            "строка {} фикстуры: ожидалось 8 колонок, найдено {}",
            idx + 1,
            cols.len()
        );
        let ch = |s: &str| s.chars().next().unwrap_or('U');
        out.push(Case {
            line: idx + 1,
            game: cols[0].to_string(),
            kind: cols[1].to_string(),
            gender: ch(cols[2]),
            listener: ch(cols[3]),
            mood: cols[4].parse().unwrap_or(0),
            orig: unescape(cols[5]),
            input: unescape(cols[6]),
            expected: unescape(cols[7]),
        });
    }
    out
}

fn genders_for(game: &str) -> HashMap<String, char> {
    let all: HashMap<String, HashMap<String, String>> =
        serde_json::from_str(GENDERS).expect("renpy_regressions_genders.json не разбирается");
    all.get(game)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.chars().next().map(|c| (k.to_lowercase(), c)))
                .collect()
        })
        .unwrap_or_default()
}

fn run_case(c: &Case, cache: &mut HashMap<String, HashMap<String, char>>) -> String {
    let gg = cache.entry(c.game.clone()).or_insert_with(|| genders_for(&c.game));
    polish_cached_line(
        &c.orig,
        &c.input,
        &c.kind,
        LineMood::from_index(c.mood),
        c.gender,
        c.listener,
        gg,
        true,
    )
}

/// Прогоняет набор и возвращает (всего, список провалов в читаемом виде).
fn check(text: &str) -> (usize, Vec<String>) {
    let cases = parse_cases(text);
    let mut cache = HashMap::new();
    let mut fails = Vec::new();
    for c in &cases {
        let got = run_case(c, &mut cache);
        if got != c.expected {
            fails.push(format!(
                "[{} стр.{} {} пол={} слушатель={}]\n  EN:   {}\n  ждём: {}\n  есть: {}",
                c.game, c.line, c.kind, c.gender, c.listener, c.orig, c.expected, got
            ));
        }
    }
    (cases.len(), fails)
}

fn report(name: &str, total: usize, fails: &[String]) -> String {
    let shown: Vec<&String> = fails.iter().take(60).collect();
    let mut msg = format!("{name}: провалено {} из {}\n\n", fails.len(), total);
    for f in shown {
        msg.push_str(f);
        msg.push_str("\n\n");
    }
    if fails.len() > 60 {
        msg.push_str(&format!("… и ещё {}\n", fails.len() - 60));
    }
    msg
}

#[test]
fn regressions() {
    let (total, fails) = check(REGRESSIONS);
    assert!(total > 0, "фикстура регрессий пуста");
    assert!(fails.is_empty(), "{}", report("Регрессии", total, &fails));
}

#[test]
#[ignore = "известные, ещё не исправленные ошибки перевода"]
fn known_issues() {
    let (total, fails) = check(KNOWN_ISSUES);
    assert!(total > 0, "список известных ошибок пуст");
    assert!(fails.is_empty(), "{}", report("Известные ошибки", total, &fails));
}

#[test]
fn fixture_escaping_roundtrip() {
    let s = "a\tb\nc\\d";
    assert_eq!(unescape(&escape(s)), s);
}

/// Пересобирает `test-data/renpy_regressions.tsv` из реальных игр.
///
/// Переменные окружения:
/// * `PD_FIXTURE_KEYS` — JSON `{"ИГРА": ["англ. строка", ...]}`: какие строки брать;
/// * `PD_FIXTURE_GAMES` — `ИГРА=путь\к\game;ИГРА2=...`;
/// * `PD_FIXTURE_TM` — путь к `renpy_tl_memory.json`;
/// * `PD_FIXTURE_OUT` — папка, куда записать `renpy_regressions.tsv`,
///   `renpy_regressions_genders.json` и `renpy_regressions_mismatch.txt`.
///
/// Ожидание = текущий вывод `polish_cached_line` с контекстом из игры
/// (первое вхождение строки, как в приложении). В mismatch-файл попадают
/// строки, где это расходится с `zz_pd_translate.ru.json` игры — их нужно
/// посмотреть глазами перед коммитом.
#[test]
#[ignore = "генератор фикстуры, запускается вручную"]
fn build_regression_fixture() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("не задана переменная {k}"));
    let keys: HashMap<String, Vec<String>> =
        serde_json::from_str(&std::fs::read_to_string(env("PD_FIXTURE_KEYS")).unwrap()).unwrap();
    let tm = read_json_map(Path::new(&env("PD_FIXTURE_TM")));
    let out_dir = PathBuf::from(env("PD_FIXTURE_OUT"));
    let mut tsv = String::from(
        "# game\tkind\tgender\tlistener\tmood\torig\tinput\texpected\n\
         # Сгенерировано build_regression_fixture; см. renpy_translate_tests.rs\n",
    );
    let mut mismatch = String::new();
    let mut all_genders: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut games: Vec<(String, PathBuf)> = env("PD_FIXTURE_GAMES")
        .split(';')
        .filter_map(|p| p.split_once('=').map(|(g, d)| (g.trim().to_string(), PathBuf::from(d.trim()))))
        .collect();
    games.sort();
    for (game, dir) in games {
        let wanted: HashSet<&String> = keys.get(&game).map(|v| v.iter().collect()).unwrap_or_default();
        let items = load_extracted_items(&dir);
        let gg = load_game_genders(&dir);
        all_genders.insert(
            game.clone(),
            gg.iter().map(|(k, v)| (k.clone(), v.to_string())).collect(),
        );
        let moods = infer_dynamic_moods(&items);
        let listeners = infer_listener_genders(&items, &gg);
        let shipped = read_json_map(&dir.join(RENPY_TL_RU));
        let mut seen = HashSet::new();
        let mut rows: Vec<String> = Vec::new();
        for (idx, it) in items.iter().enumerate() {
            if !wanted.contains(&it.t) || !seen.insert(it.t.clone()) || !is_translatable_line(&it.t) {
                continue;
            }
            if it.k == "ui" && builtin_ui_lookup(&it.t).is_some() {
                continue;
            }
            let Some(hit) = tm_lookup(&tm, &it.t) else { continue };
            let kind = if it.k.is_empty() { "say".to_string() } else { it.k.clone() };
            let gender = resolve_speaker_gender(&it.w, &gg);
            let mood = moods[idx];
            let listener = listeners[idx];
            let got = polish_cached_line(&it.t, hit, &kind, mood, gender, listener, &gg, true);
            if let Some(sh) = shipped.get(&it.t) {
                if sh != &got {
                    mismatch.push_str(&format!("[{game}] {}\n  мод:  {sh}\n  тест: {got}\n\n", it.t));
                }
            }
            rows.push(format!(
                "{game}\t{kind}\t{gender}\t{listener}\t{}\t{}\t{}\t{}\n",
                mood as usize,
                escape(&it.t),
                escape(hit),
                escape(&got)
            ));
        }
        rows.sort();
        for r in rows {
            tsv.push_str(&r);
        }
    }
    std::fs::create_dir_all(&out_dir).unwrap();
    std::fs::write(out_dir.join("renpy_regressions.tsv"), tsv).unwrap();
    std::fs::write(
        out_dir.join("renpy_regressions_genders.json"),
        serde_json::to_string_pretty(&all_genders).unwrap(),
    )
    .unwrap();
    std::fs::write(out_dir.join("renpy_regressions_mismatch.txt"), mismatch).unwrap();
}
