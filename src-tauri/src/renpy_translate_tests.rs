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

#[test]
fn terms_declension_and_auto_glossary() {
    assert_eq!(decline_ru_name("Вальда", "a", 1), "Вальды");
    assert_eq!(decline_ru_name("Вальда", "a", 2), "Вальде");
    assert_eq!(decline_ru_name("Вальда", "a", 3), "Вальду");
    assert_eq!(decline_ru_name("Вальда", "a", 4), "Вальдой");
    assert_eq!(decline_ru_name("Вальда", "a", 5), "Вальде");
    assert_eq!(decline_ru_name("сестрёнка Вальда", "phrase", 2), "сестрёнке Вальде");
    assert_eq!(decline_ru_name("Сильвер", "m", 1), "Сильвера");
    assert_eq!(decline_ru_name("Элоди", "a", 2), "Элоди");
    assert_eq!(decline_ru_name("Джун", "f_cons", 2), "Джун");
    assert_eq!(decline_ru_name("C.X.", "keep", 1), "C.X.");

    let mut terms = HashMap::new();
    terms.insert(
        "rookie".to_string(),
        GameTerm {
            ru: "салага".to_string(),
            else_ru: "новичок".to_string(),
            speakers: vec!["Valda".to_string()],
            ru_variants: vec!["новичок".to_string(), "салага".to_string()],
            ..Default::default()
        },
    );
    assert_eq!(
        apply_game_terms_ru("Hey, rookie!", "Эй, новичок!", "Valda", &terms),
        "Эй, салага!"
    );
    assert_eq!(
        apply_game_terms_ru("Hey, rookie!", "Эй, салага!", "Elodie", &terms),
        "Эй, новичок!"
    );

    assert!(is_junk_auto_glossary_entry("Condicts", "Осуждает"));
    assert!(!is_junk_auto_glossary_entry("Valda", "Вальда"));
    assert!(!is_junk_auto_glossary_entry("Condict", "Кондикт"));
}

#[test]
fn address_register_and_gender_rules() {
    assert_eq!(
        convert_ty_clauses_to_vy("Ты знаешь, что твой план сработал?"),
        "Вы знаете, что ваш план сработал?"
    );
    assert_eq!(
        convert_ty_clauses_to_vy("Я рад тебя видеть, ты готов?"),
        "Я рад вас видеть, вы готовы?"
    );
    let gg = HashMap::new();
    let got_caps = polish_cached_line(
        "Go because {i}YOU{/i} want to have fun.",
        "Иди, потому что {i}ВЫ{/i} хотите повеселиться.",
        "say",
        LineMood::Neutral,
        'F',
        'M',
        &gg,
        true,
    );
    assert_eq!(got_caps, "Иди, потому что {i}ТЫ{/i} хочешь повеселиться.");

    let got_company = polish_cached_line(
        "I hope you do swing by. I've really been enjoying your company so far.",
        "Надеюсь, ты заглянешь. Мне до сих пор очень нравилось ваше общество.",
        "say",
        LineMood::Warm,
        'F',
        'M',
        &gg,
        true,
    );
    assert_eq!(got_company, "Надеюсь, ты заглянешь. Мне до сих пор очень нравилось твоё общество.");

    let got_fem = polish_cached_line(
        "{i}*panting*{/i} Me. Came too.",
        "{i}*тяжело дышит*{/i} Я. Пришёл тоже.",
        "say",
        LineMood::Aroused,
        'F',
        'M',
        &gg,
        true,
    );
    assert_eq!(got_fem, "{i}*тяжело дышит*{/i} Я. Пришла тоже.");
}

#[test]
fn idioms_tsv_integrity_and_rules() {
    let table = idioms_ru_table();
    assert!(table.len() >= 50);
    let gg = HashMap::new();
    assert_eq!(
        polish_cached_line("Haha... fair enough.", "Ха-ха... достаточно справедливо.", "say", LineMood::Playful, 'F', 'M', &gg, true),
        "Ха-ха... резонно."
    );
    assert_eq!(
        polish_cached_line("Like... big time...", "Типа... большое время...", "say", LineMood::Neutral, 'F', 'M', &gg, true),
        "Типа... по-крупному..."
    );
    assert_eq!(
        polish_cached_line("You're a piece of work.", "Ты кусок работы.", "say", LineMood::Neutral, 'F', 'M', &gg, true),
        "Ты тот ещё фрукт."
    );
}

#[test]
fn voice_profile_invariants() {
    let rude = SpeakerProfile { register: VoiceRegister::Rude, profanity: 3, slang: 3, ..Default::default() };
    let polite = SpeakerProfile { register: VoiceRegister::Polite, profanity: 0, slang: 0, ..Default::default() };

    assert_eq!(apply_voice_profile_ru("What?", "Что?", &rude), "Чё?");
    assert_eq!(apply_voice_profile_ru("What?", "Чё?", &polite), "Что?");
    assert_eq!(apply_voice_profile_ru("Anyway, let's go.", "В общем, пойдём.", &rude), "Короче, пойдём.");

    let cleaned = apply_voice_profile_ru(
        "Sorry, I mean right now.",
        "Сорян, типа щас, короче, чё ваще.",
        &polite,
    );
    for forbidden in ["чё", "щас", "короче", "типа", "сорян", "ваще"] {
        assert!(!has_ru_word(&cleaned, &[forbidden]), "found {forbidden} in {cleaned}");
    }

    let mut okay_variants = HashSet::new();
    for line in ["Okay, fine.", "Okay, sure.", "Okay, wait.", "Okay, go.", "Okay, stop."] {
        let out = apply_voice_profile_ru(line, "Хорошо, ладно.", &rude);
        okay_variants.insert(extract_leading_ru_word(&out));
    }
    assert!(okay_variants.len() <= 2);
}

#[test]
fn intonation_invariants() {
    let gg = HashMap::new();
    assert_eq!(
        polish_cached_line("FUCK THEM!!", "К черту их!!", "say", LineMood::Angry, 'M', 'U', &gg, true),
        "К ЧЕРТУ ИХ!!"
    );
    assert_eq!(
        polish_cached_line("Ahh... D-damn... mhm...", "Аххх... Блин... угу...", "say", LineMood::Aroused, 'F', 'M', &gg, true),
        "Аххх... Б-блин... угу..."
    );
    assert_eq!(
        polish_cached_line("See ya~", "Увидимся", "say", LineMood::Playful, 'F', 'M', &gg, true),
        "Увидимся~"
    );
}

fn extract_renpy_tags_seq(s: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' || chars[i] == '[' {
            let close = if chars[i] == '{' { '}' } else { ']' };
            let mut j = i + 1;
            while j < n && chars[j] != close {
                j += 1;
            }
            if j < n && chars[j] == close {
                tags.push(chars[i..=j].iter().collect());
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    tags
}

#[test]
fn ui_menu_and_coverage_rules() {
    let gg = HashMap::new();
    assert_eq!(
        polish_cached_line("Kiss her", "Поцелуй её", "menu", LineMood::Neutral, 'U', 'U', &gg, true),
        "Поцеловать её"
    );
    assert_eq!(
        polish_cached_line("Call Katy", "Позвони Кэти", "menu", LineMood::Neutral, 'U', 'U', &gg, true),
        "Позвонить Кэти"
    );
    assert_eq!(
        polish_cached_line("Gallery Page 1", "Галерея Страница 1", "ui", LineMood::Neutral, 'U', 'U', &gg, true),
        "Галерея страница 1"
    );
    assert_eq!(
        polish_cached_line("Que pasa, prima.", "Que pasa, prima.", "say", LineMood::Neutral, 'F', 'M', &gg, true),
        "Как дела, кузина."
    );
    let en_hey = "H{w=0.05}e{w=0.05}e{w=0.05}e{w=0.05}e{w=0.05}y!";
    let ru_hey = polish_cached_line(en_hey, en_hey, "say", LineMood::Neutral, 'F', 'M', &gg, true);
    assert_eq!(ru_hey, "Э{w=0.05}э{w=0.05}э{w=0.05}э{w=0.05}э{w=0.05}й!");
    assert_eq!(extract_renpy_tags_seq(en_hey), extract_renpy_tags_seq(&ru_hey));

    let en_snore = "{i}*S{w=0.1}n{w=0.1}o{w=0.1}o{w=0.1}o{w=0.1}o{w=0.1}o{w=0.1}o{w=0.1}r{w=0.1}e*{/i}";
    let ru_snore = polish_cached_line(en_snore, en_snore, "say", LineMood::Neutral, 'M', 'U', &gg, true);
    assert_eq!(extract_renpy_tags_seq(en_snore), extract_renpy_tags_seq(&ru_snore));
    assert!(ru_snore.contains('Х'));

    let en_argh = "AAAAA{w=0.1}R{w=0.1}R{w=0.1}R{w=0.1}G{w=0.1}H{i}-... *Muffle*{/i}{nw}";
    let in_argh = "ААААА{w=0.1}R{w=0.1}R{w=0.1}R{w=0.1}G{w=0.1}H{i}-... *Приглушить*{/i}{nw}";
    let ru_argh = polish_cached_line(en_argh, in_argh, "say", LineMood::Neutral, 'M', 'U', &gg, true);
    assert_eq!(extract_renpy_tags_seq(en_argh), extract_renpy_tags_seq(&ru_argh));
    assert!(ru_argh.contains("{w=0.1}Р{w=0.1}Р{w=0.1}Р{w=0.1}Г{w=0.1}Х"));

    let gl = vec![
        GlossaryEntry { src: "Call Paige".into(), dst: "позвони Пейдж".into(), auto: true },
        GlossaryEntry { src: "Custom Term".into(), dst: "Ручной термин".into(), auto: false },
    ];
    assert_eq!(glossary_exact_match("Call Paige", &gl), None);
    assert_eq!(glossary_exact_match("Custom Term", &gl), Some("Ручной термин"));
    assert_eq!(glossary_exact_match_filtered("Call Paige", &gl, true), Some("позвони Пейдж"));
}

#[test]
fn full_path_address_and_voice_regressions() {
    let gg = HashMap::new();
    let terms = HashMap::new();
    let rude = SpeakerProfile { register: VoiceRegister::Rude, profanity: 3, slang: 2, ..Default::default() };
    let casual = SpeakerProfile { register: VoiceRegister::Casual, profanity: 1, slang: 1, ..Default::default() };

    let mk_item = |w: &str, t: &str, c: &str| ExtractedItem {
        k: "say".into(),
        w: w.into(),
        t: t.into(),
        c: c.into(),
        e: String::new(),
    };
    let items = vec![
        mk_item("Valda", "I didn't raise you two to be enemies.", "sc1"),
        mk_item("Elodie", "Hah... hah... shit... you came so much... is it gonna leak out?", "sc1"),
        mk_item("Valda", "HAHAHAHAHA! Rookie, stop, you're killing me!", "sc1"),
        mk_item("Junko", "Yeah, you're strong. Rank A, everyone's terrified of you...", "sc1"),
        mk_item("Jen", "Jeez... What's gotten into you all of a sudden?", "sc1"),
        mk_item("NPC", "Mister... are you sure...?", "sc2"),
    ];
    let listeners = vec![
        "Colt".into(),
        "Colt".into(),
        "Colt".into(),
        "Colt".into(),
        "Colt".into(),
        "Colt".into(),
    ];
    let regs = infer_address_registers(&items, &listeners, &HashMap::new());
    assert_eq!(regs[0], AddressRegister::VyPlural);
    assert_eq!(regs[1], AddressRegister::Ty);
    assert_eq!(regs[2], AddressRegister::Ty);
    assert_eq!(regs[3], AddressRegister::Ty);
    assert_eq!(regs[4], AddressRegister::Ty);
    assert_eq!(regs[5], AddressRegister::Vy);

    let r1 = polish_line_full(
        &items[1].t,
        "Хах... хах... блядь... ты так много кончил... оно вытечет?",
        "say", LineMood::Aroused, 'F', 'M', "Elodie", regs[1], Some(&casual), &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r1), 1);

    let r2 = polish_line_full(
        &items[2].t,
        "ХАХАХАХАХА! Новичок, стой, ты меня убиваешь!",
        "say", LineMood::Scared, 'F', 'M', "Valda", regs[2], Some(&rude), &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r2), 1);
    assert!(r2.contains("Салага"));

    let r3 = polish_line_full(
        &items[3].t,
        "Да, ты сильный. Ранг А, тебя все боятся...",
        "say", LineMood::Neutral, 'F', 'M', "Junko", regs[3], Some(&casual), &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r3), 1);
    assert!(!r3.starts_with("Ну,"));

    let r4 = polish_line_full(
        &items[4].t,
        "Боже... Что на тебя вдруг нашло?",
        "say", LineMood::Neutral, 'F', 'M', "Jen", regs[4], Some(&casual), &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r4), 1);

    let r0 = polish_line_full(
        &items[0].t,
        "Я не воспитывала вас двоих как врагов.",
        "say", LineMood::Sad, 'F', 'U', "Valda", regs[0], Some(&rude), &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r0), 2);

    let r5 = polish_line_full(
        &items[5].t,
        "Мистер... ты уверен...?",
        "say", LineMood::Quiet, 'U', 'M', "NPC", regs[5], None, &gg, &terms, true,
    );
    assert_eq!(line_ty_vy_register(&r5), 2);
    assert_eq!(r5, "Мистер... вы уверены...?");

    assert_eq!(convert_ty_clauses_to_vy("Ты... раздавишь"), "Вы... раздавите");
    assert_eq!(convert_ty_clauses_to_vy("ты обо всем думаешь"), "вы обо всем думаете");
    assert_eq!(convert_ty_clauses_to_vy("ты ничего не можешь"), "вы ничего не можете");
    assert_eq!(
        convert_ty_clauses_to_vy("Если ты хочешь... если хочешь"),
        "Если вы хотите... если хотите"
    );

    assert_eq!(apply_voice_profile_ru("Yeah, yeah, sure.", "Да, да, конечно.", &rude), "Да, да, конечно.");
    assert_eq!(apply_voice_profile_ru("Okay, okay, I got it.", "Ладно, ладно, понял.", &rude), "Ладно, ладно, понял.");
    assert!(!apply_voice_profile_ru("Yeah, right.", "Да, точно.", &rude).starts_with("Ну"));

    let art_items = vec![
        mk_item("Mom", "Well, then I guess it's more homework for you, mister!", "sc3"),
        mk_item("Robert", "Say something, Reina. You've been seething ever since we left the office...", "sc3"),
        mk_item("Aiden", "...your accent gives you away.", "sc3"),
        mk_item("Aiden", "Did Mrs. Bloodstone make it?", "sc3"),
        mk_item("NPC", "Sorry for grabbing you like that. You two look the same.", "sc3"),
    ];
    let art_listeners = vec!["Aiden".into(), "Reina".into(), "Reina".into(), "Reina".into(), "Aiden".into()];
    let art_regs = infer_address_registers(&art_items, &art_listeners, &HashMap::new());
    assert_eq!(art_regs[0], AddressRegister::Ty);
    assert_eq!(art_regs[1], AddressRegister::Ty);
    assert_eq!(art_regs[2], AddressRegister::Ty);
    assert_eq!(art_regs[3], AddressRegister::Ty);
    assert_eq!(art_regs[4], AddressRegister::VyPlural);

    let split_pl = apply_address_register_ru(
        "Sorry for grabbing you like that. You two look the same.",
        "Извини, что так тебя схватил. Ты двое выглядишь одинаково.",
        AddressRegister::VyPlural,
    );
    assert!(split_pl.starts_with("Извини, что так тебя схватил."));
    assert!(split_pl.contains("Вы двое выглядите одинаково."));

    assert_eq!(
        convert_vy_clauses_to_ty("Видели бы вы себя сейчас.", true, 'M'),
        "Видел бы ты себя сейчас."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Видели бы вы себя сейчас.", true, 'F'),
        "Видела бы ты себя сейчас."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Думали ли вы об этом?", true, 'M'),
        "Думал ли ты об этом?"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Не передумали ли вы?", true, 'F'),
        "Не передумала ли ты?"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Хотели бы вы пойти?", true, 'M'),
        "Хотел бы ты пойти?"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Ты когда-нибудь тестировали это?", true, 'M'),
        "Ты когда-нибудь тестировал это?"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Что бы ты ни получали, бери.", true, 'M'),
        "Что бы ты ни получал, бери."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Что бы ты ни намеревались сделать.", true, 'F'),
        "Что бы ты ни намеревалась сделать."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Ты каждый день демонстрируете это.", true, 'M'),
        "Ты каждый день демонстрируешь это."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Ты действительно был рад, когда закончили.", true, 'M'),
        "Ты действительно был рад, когда закончил."
    );

    assert_eq!(
        convert_ty_clauses_to_vy("Ух ты, это потрясающая новость... для тебя обоих!"),
        "Ух ты, это потрясающая новость... для вас обоих!"
    );

    let more_of = polish_cached_line(
        "Are there more of you?",
        "Вас ещё есть?",
        "say",
        LineMood::Neutral,
        'F',
        'M',
        &gg,
        true,
    );
    assert_eq!(more_of, "Есть ещё такие, как ты?");

    let anyway_alright = polish_cached_line(
        "Anyway, let's go, alright?",
        "Ладно, пойдём, ладно?",
        "say",
        LineMood::Neutral,
        'F',
        'M',
        &gg,
        true,
    );
    assert_eq!(anyway_alright, "В общем, пойдём, ладно?");

    let warm = SpeakerProfile { register: VoiceRegister::Neutral, profanity: 0, warm: true, ..Default::default() };
    let predp = polish_line_full(
        "I suppose, we can try.",
        "Я предполагаю, мы можем попробовать.",
        "say", LineMood::Neutral, 'F', 'M', "Jen", AddressRegister::Ty, Some(&warm), &gg, &terms, true,
    );
    assert!(predp.contains("предполагаю,"), "got: {predp}");
    assert!(!predp.contains("преддумаю"), "got: {predp}");

    assert_eq!(convert_vy_clauses_to_ty("Прошло две недели, ты готов?", true, 'M'), "Прошло две недели, ты готов?");
    assert_eq!(convert_vy_clauses_to_ty("Твои родители тебя ждут.", true, 'M'), "Твои родители тебя ждут.");
    assert_eq!(
        convert_vy_clauses_to_ty("Помнишь, когда меня выселили из квартиры?", true, 'M'),
        "Помнишь, когда меня выселили из квартиры?"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Твои родители знали, когда создавали это.", true, 'M'),
        "Твои родители знали, когда создавали это."
    );
    for noun_phrase in [
        "Ты в полёте.",
        "Ты на самолёте.",
        "У тебя на счёте ноль.",
        "Ты в расчёте.",
        "Ты на учёте.",
        "Ты в зачёте.",
    ] {
        assert_eq!(convert_vy_clauses_to_ty(noun_phrase, true, 'M'), noun_phrase);
    }

    let tsun = SpeakerProfile { register: VoiceRegister::Casual, profanity: 1, tsundere: true, ..Default::default() };
    let third_idiot = polish_line_full(
        "He's not dead yet, fucking idiot!",
        "Он ещё не умер, чёртов идиот!",
        "say", LineMood::Angry, 'M', 'M', "Colt", AddressRegister::Ty, Some(&tsun), &gg, &terms, true,
    );
    assert!(third_idiot.contains("идиот"), "got: {third_idiot}");

    let who_really = polish_line_full(
        "Who are you really, Sasha?",
        "Кто ты на самом деле, Саша?",
        "say", LineMood::Neutral, 'F', 'F', "Valda", AddressRegister::Ty, Some(&rude), &gg, &terms, true,
    );
    assert_eq!(who_really, "Кто ты на самом деле, Саша?");

    let burn = polish_cached_line(
        "Find the Condict and burn him when you get there.",
        "Найдите Кондикта и сожгите его, когда доберешься.",
        "say", LineMood::Neutral, 'F', 'M', &gg, true,
    );
    assert_eq!(burn, "Найди Кондикта и сожги его, когда доберешься.");

    let focus = polish_cached_line(
        "Just focus on where you go.",
        "Просто сосредоточьтесь на том, куда бы ты ни пошёл.",
        "say", LineMood::Neutral, 'F', 'M', &gg, true,
    );
    assert_eq!(focus, "Просто сосредоточься на том, куда бы ты ни пошёл.");

    let go_for_you = polish_cached_line(
        "Go because {i}YOU{/i} want to have fun. Go for {i}YOU{/i}.",
        "Иди, потому что {i}ВЫ{/i} хотите повеселиться. Выберите {i}ТЫ{/i}.",
        "say", LineMood::Neutral, 'F', 'M', &gg, true,
    );
    assert_eq!(go_for_you, "Иди, потому что {i}ТЫ{/i} хочешь повеселиться. Выбери {i}ТЫ{/i}.");

    assert!(has_direct_plural_address_en("Clone...? Oh, you magic users are so fucking annoying!"));
    assert!(has_direct_plural_address_en("You bastards won't get away with this!"));
    assert!(has_direct_plural_address_en("You people never learn."));

    assert_eq!(
        convert_vy_clauses_to_ty("Не представляю, через что прошли ты.", true, 'M'),
        "Не представляю, через что прошёл ты."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Не представляю, через что прошли ты.", true, 'F'),
        "Не представляю, через что прошла ты."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Но этим... человеком... были ты.", true, 'M'),
        "Но этим... человеком... был ты."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Но этим... человеком... были ты{/i}", true, 'F'),
        "Но этим... человеком... была ты{/i}"
    );
    assert_eq!(
        convert_vy_clauses_to_ty("В этом виноваты будете ты.", true, 'M'),
        "В этом виноват будешь ты."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("В этом виноваты будете ты, и никто другой.", true, 'F'),
        "В этом виновата будешь ты, и никто другой."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Они были... ты хотела сказать.", true, 'F'),
        "Они были... ты хотела сказать."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Мы ушли... ты.", true, 'M'),
        "Мы ушли... ты."
    );
    assert_eq!(
        convert_vy_clauses_to_ty("Люди говорили... ты.", true, 'F'),
        "Люди говорили... ты."
    );
}

#[test]
#[ignore = "выборка 10 реплик до/после для Elodie, Valda, Jen в CX"]
fn cx_voice_samples() {
    let dir = PathBuf::from(r"E:\GamesS\CX_Protocol-0.03-pc\game");
    let tm = read_json_map(Path::new(r"C:\Users\LORD\AppData\Roaming\com.project.desktop\renpy_tl_memory.json"));
    let items = load_extracted_items(&dir);
    let gg = load_game_genders(&dir);
    let gt = load_game_terms(&dir);
    let gv = load_game_voices(&dir);
    let moods = infer_dynamic_moods(&items);
    let nsfw = infer_scene_nsfw(&items);
    let profiles = infer_speaker_profiles(&items, &nsfw, &gv.profiles);
    let lnames = infer_listeners(&items);
    let lgenders = infer_listener_genders(&items, &gg);
    let regs = infer_address_registers(&items, &lnames, &gv.address);

    for target in ["elodie", "valda", "jen"] {
        if let Some(p) = profiles.get(target) {
            println!("=== {} (reg={:?} prof={} slang={} tsun={} warm={}) ===", target, p.register, p.profanity, p.slang, p.tsundere, p.warm);
        }
        let mut shown = 0usize;
        let mut seen = HashSet::new();
        for (idx, it) in items.iter().enumerate() {
            if it.k != "say" || it.w.trim().to_ascii_lowercase() != target {
                continue;
            }
            if !seen.insert(it.t.clone()) {
                continue;
            }
            let Some(hit) = tm_lookup(&tm, &it.t) else { continue };
            let g = resolve_speaker_gender(&it.w, &gg);
            let before = polish_line_full(&it.t, hit, &it.k, moods[idx], g, lgenders[idx], &it.w, regs[idx], None, &gg, &gt, true);
            let after = polish_line_full(&it.t, hit, &it.k, moods[idx], g, lgenders[idx], &it.w, regs[idx], profiles.get(target), &gg, &gt, true);
            if before != after {
                println!("  EN: {}\n  ДО: {}\n  ПОСЛЕ: {}\n", it.t, before, after);
                shown += 1;
                if shown >= 10 {
                    break;
                }
            }
        }
    }
}

#[test]
#[ignore = "поиск частых калек по ru.json реальных игр"]
fn find_calques() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("не задана переменная {k}"));
    let out_dir = PathBuf::from(env("PD_OUT"));
    let mut games: Vec<(String, PathBuf)> = env("PD_GAMES")
        .split(';')
        .filter_map(|p| p.split_once('=').map(|(g, d)| (g.trim().to_string(), PathBuf::from(d.trim()))))
        .collect();
    games.sort();
    const SUSPECT: &[&str] = &[
        "звонок", "страницу из", "похоронить", "справедливо", "большое время",
        "кусок работы", "сделать смысл", "мой плохой", "что вверху", "нет пути",
        "вне моей лиги", "конечно, вещь", "ад да", "урод из", "на одной странице",
        "назвать это дн", "ударить по дороге", "сломай ногу", "слезь с моей спины",
        "на низком уровне", "скамейке запасных", "присматривать за детьми", "впустую",
    ];
    let mut md = String::from("# Потенциальные кальки\n\n");
    for (game, dir) in games {
        let shipped = read_json_map(&dir.join(RENPY_TL_RU));
        let mut hits: HashMap<&str, Vec<(String, String)>> = HashMap::new();
        for (en, ru) in &shipped {
            let rl = ru.to_lowercase();
            for &needle in SUSPECT {
                if rl.contains(needle) {
                    let v = hits.entry(needle).or_default();
                    if v.len() < 5 {
                        v.push((en.clone(), ru.clone()));
                    }
                }
            }
        }
        md.push_str(&format!("## {game}\n\n"));
        let mut keys: Vec<&&str> = hits.keys().collect();
        keys.sort();
        for k in keys {
            let v = &hits[*k];
            md.push_str(&format!("- `{k}` ({} примеров)\n", v.len()));
            for (en, ru) in v {
                md.push_str(&format!("  - EN: `{}` | RU: `{}`\n", en.replace('`', "'"), ru.replace('`', "'")));
            }
        }
        md.push('\n');
    }
    std::fs::create_dir_all(&out_dir).unwrap();
    std::fs::write(out_dir.join("calques.md"), md).unwrap();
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

struct MetricBucket {
    count: usize,
    examples: Vec<(String, String)>,
}

impl MetricBucket {
    fn new() -> Self {
        Self { count: 0, examples: Vec::new() }
    }

    fn record(&mut self, orig: &str, ru: &str) {
        self.count += 1;
        if self.examples.len() < 5 {
            self.examples.push((orig.to_string(), ru.to_string()));
        }
    }
}

fn score_from_rate(per_1k: f64) -> u8 {
    if per_1k == 0.0 {
        10
    } else if per_1k <= 1.0 {
        9
    } else if per_1k <= 3.0 {
        8
    } else if per_1k <= 6.0 {
        7
    } else if per_1k <= 10.0 {
        6
    } else {
        5
    }
}

fn strip_renpy_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_curly = false;
    let mut in_sq = false;
    for ch in s.chars() {
        if ch == '{' {
            in_curly = true;
            continue;
        }
        if in_curly {
            if ch == '}' {
                in_curly = false;
            }
            continue;
        }
        if ch == '[' {
            in_sq = true;
            continue;
        }
        if in_sq {
            if ch == ']' {
                in_sq = false;
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn has_ru_word(text: &str, words: &[&str]) -> bool {
    text.split(|c: char| !is_cyrillic_char(c))
        .filter(|w| !w.is_empty())
        .any(|w| {
            let lw = w.to_lowercase();
            words.contains(&lw.as_str())
        })
}

fn line_ty_vy_register(text: &str) -> u8 {
    const TY: &[&str] = &["ты", "тебя", "тебе", "тобой", "тобою", "твой", "твоя", "твоё", "твое", "твои", "твоего", "твоей", "твоему", "твою", "твоим", "твоих", "твоими"];
    const VY: &[&str] = &["вы", "вас", "вам", "вами", "ваш", "ваша", "ваше", "ваши", "вашего", "вашей", "вашему", "вашу", "вашим", "ваших", "вашими"];
    let mut mask = 0u8;
    if has_ru_word(text, TY) {
        mask |= 1;
    }
    if has_ru_word(text, VY) {
        mask |= 2;
    }
    mask
}

fn has_wrong_first_person_gender(text: &str, speaker_gender: char) -> bool {
    if speaker_gender != 'F' && speaker_gender != 'M' {
        return false;
    }
    let clean = strip_renpy_tags(text);
    let words: Vec<String> = clean
        .split(|c: char| !is_cyrillic_char(c))
        .filter(|w| !w.is_empty())
        .map(|w| w.to_lowercase())
        .collect();
    const MASC_PRED: &[&str] = &["рад", "готов", "должен", "уверен", "занят", "один", "сам", "виноват", "согласен", "голоден", "был", "сделал", "сказал", "хотел", "видел", "знал", "думал", "понял", "пошёл", "пошел", "пришёл", "пришел", "мог", "решил", "стал", "остался", "чувствовал", "пытался"];
    const FEM_PRED: &[&str] = &["рада", "готова", "должна", "уверена", "занята", "одна", "сама", "виновата", "согласна", "голодна", "была", "сделала", "сказала", "хотела", "видела", "знала", "думала", "поняла", "пошла", "пришла", "могла", "решила", "стала", "осталась", "чувствовала", "пыталась"];
    const GAP: &[&str] = &["не", "уже", "ещё", "еще", "просто", "так", "бы", "же", "тоже", "даже", "всегда", "никогда", "сначала", "тогда", "правда", "реально", "действительно", "совсем", "очень"];
    let target = if speaker_gender == 'F' { MASC_PRED } else { FEM_PRED };
    for i in 0..words.len() {
        if words[i] == "я" {
            let mut j = i + 1;
            let mut steps = 0usize;
            while j < words.len() && steps < 4 {
                if GAP.contains(&words[j].as_str()) {
                    j += 1;
                    steps += 1;
                    continue;
                }
                if target.contains(&words[j].as_str()) {
                    return true;
                }
                break;
            }
        }
    }
    false
}

fn find_stray_en_word(ru: &str, allow_en: &HashSet<String>) -> bool {
    let clean = strip_renpy_tags(ru);
    for w in clean.split(|c: char| !c.is_ascii_alphabetic()) {
        if w.len() >= 4 {
            let lw = w.to_ascii_lowercase();
            if !allow_en.contains(&lw) && !names_dict().contains_key(w) {
                return true;
            }
        }
    }
    false
}

fn has_title_case_ru(ru: &str) -> bool {
    let clean = strip_renpy_tags(ru);
    let mut consec = 0usize;
    for tok in clean.split_whitespace() {
        let letters: Vec<char> = tok.chars().filter(|c| is_cyrillic_char(*c)).collect();
        if letters.len() >= 3
            && letters[0].is_uppercase()
            && letters[1..].iter().any(|c| c.is_lowercase())
        {
            consec += 1;
            if consec >= 2 {
                return true;
            }
        } else {
            consec = 0;
        }
    }
    false
}

fn has_en_stutter(orig: &str) -> bool {
    let clean = strip_renpy_tags(orig);
    for tok in clean.split(|c: char| !c.is_ascii_alphabetic() && c != '-') {
        let b = tok.as_bytes();
        if b.len() >= 4 && b[0].is_ascii_alphabetic() && b[1] == b'-' && b[2].eq_ignore_ascii_case(&b[0]) && b[3].is_ascii_alphabetic() {
            return true;
        }
    }
    false
}

fn has_ru_stutter(ru: &str) -> bool {
    let clean = strip_renpy_tags(ru);
    for tok in clean.split(|c: char| !is_cyrillic_char(c) && c != '-') {
        let chs: Vec<char> = tok.chars().collect();
        if chs.len() >= 4 && is_cyrillic_char(chs[0]) && chs[1] == '-' && chs[2].to_lowercase().next() == chs[0].to_lowercase().next() {
            return true;
        }
    }
    false
}

fn has_intonation_violation(orig: &str, ru: &str) -> bool {
    let o = strip_renpy_tags(orig);
    let r = strip_renpy_tags(ru);
    let ot = o.trim_end();
    let rt = r.trim_end();
    if ot.ends_with('~') && !rt.ends_with('~') {
        return true;
    }
    if ot.ends_with("?!") && !rt.ends_with("?!") && !rt.ends_with("!?") {
        return true;
    }
    if ot.ends_with('?') && !ot.ends_with("?!") && !rt.ends_with('?') && !rt.ends_with("?\"") && !rt.ends_with("?»") {
        return true;
    }
    if ot.ends_with('!') && !ot.ends_with("!?") && !rt.ends_with('!') && !rt.ends_with("!\"") && !rt.ends_with("!»") {
        return true;
    }
    if has_en_stutter(orig) && !has_ru_stutter(ru) {
        return true;
    }
    let o_alpha: Vec<char> = ot.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    let r_alpha: Vec<char> = rt.chars().filter(|c| is_cyrillic_char(*c)).collect();
    if o_alpha.len() >= 6 && o_alpha.iter().all(|c| c.is_uppercase()) && r_alpha.len() >= 4 && !r_alpha.iter().all(|c| c.is_uppercase()) {
        return true;
    }
    false
}

fn extract_leading_ru_word(s: &str) -> String {
    let clean = strip_renpy_tags(s);
    clean
        .trim_start_matches(|c: char| !is_cyrillic_char(c))
        .chars()
        .take_while(|c| is_cyrillic_char(*c))
        .collect::<String>()
        .to_lowercase()
}

#[test]
#[ignore = "отчёт качества перевода по реальным играм"]
fn quality_report() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("не задана переменная {k}"));
    let tm = read_json_map(Path::new(&env("PD_TM")));
    let out_dir = PathBuf::from(env("PD_OUT"));
    let mut games: Vec<(String, PathBuf)> = env("PD_GAMES")
        .split(';')
        .filter_map(|p| p.split_once('=').map(|(g, d)| (g.trim().to_string(), PathBuf::from(d.trim()))))
        .collect();
    games.sort();

    const KNOWN_CALQUES: &[&str] = &[
        "хороший звонок", "вырви страницу из моей книги", "возьми страницу из моей книги",
        "похоронить это глубже", "кусок работы", "не большое дело", "сделать смысл",
        "мой плохой", "что вверху", "нет пути", "достаточно справедливо", "вне моей лиги",
        "нести хуйня", "конечно, вещь", "ад да", "урод из", "большое время", "привыкший?",
        "кусок торта", "тянешь меня за ногу", "пролей бобы", "на одной странице",
        "назвать это днём", "ударить по дороге", "сломай ногу", "слезь с моей спины",
        "оставайся на низком уровне", "оставайтесь на низком уровне",
    ];
    const COLLOQ_MARKERS: &[&str] = &["чё", "щас", "короче", "типа", "ваще", "сорян", "звиняй"];
    const BUREAU_MARKERS: &[&str] = &["однако", "обстоятельство", "осуществить", "подразделение"];
    const MENU_IMP: &[&str] = &["поговорите", "посмотри", "посмотрите", "возьми", "возьмите", "позвони", "позвоните", "открой", "откройте", "скажи", "скажите", "иди", "идите", "спроси", "спросите", "поцелуй", "поцелуйте", "уйди", "уйдите"];
    const SAY_INF_IMP: &[&str] = &["видеть?", "видеть?!", "смотреть!", "слушать!", "ждать!", "остановиться!", "бежать!"];

    let mut md = String::from("# Отчёт качества перевода Ren'Py\n\n");
    let mut json_games = serde_json::Map::new();
    let mut tm_vocab: HashSet<String> = HashSet::new();
    for v in tm.values() {
        for w in strip_renpy_tags(v).split(|c: char| !is_cyrillic_char(c)) {
            if w.chars().count() >= 4 {
                tm_vocab.insert(w.to_lowercase());
            }
        }
    }

    for (game, dir) in games {
        let items = load_extracted_items(&dir);
        let gg = load_game_genders(&dir);
        let game_terms = load_game_terms(&dir);
        let game_voices = load_game_voices(&dir);
        let moods = infer_dynamic_moods(&items);
        let scene_nsfw_flags = infer_scene_nsfw(&items);
        let speaker_profiles = infer_speaker_profiles(&items, &scene_nsfw_flags, &game_voices.profiles);
        let listener_names = infer_listeners(&items);
        let listeners = infer_listener_genders(&items, &gg);
        let address_regs = infer_address_registers(&items, &listener_names, &game_voices.address);
        let shipped = read_json_map(&dir.join(RENPY_TL_RU));

        let mut allow_en: HashSet<String> = [
            "core", "breaker", "uber", "radar", "rank", "division", "sisvalda",
            "titan", "hunter", "artemis", "kindra", "paige", "twrr", "kombat",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        for k in gg.keys() {
            for part in k.split(|c: char| !c.is_ascii_alphabetic()) {
                if part.len() >= 4 {
                    allow_en.insert(part.to_ascii_lowercase());
                }
            }
        }

        let mut total = 0usize;
        let mut say_total = 0usize;
        let mut ui_menu_total = 0usize;

        let mut untranslated = MetricBucket::new();
        let mut mixed_ty_vy = MetricBucket::new();
        let mut register_flip = MetricBucket::new();
        let mut fem_masc_1p = MetricBucket::new();
        let mut masc_fem_1p = MetricBucket::new();
        let mut say_inf_imp = MetricBucket::new();
        let mut menu_imp = MetricBucket::new();
        let mut calques = MetricBucket::new();
        let mut stray_en = MetricBucket::new();
        let mut formal_colloq = MetricBucket::new();
        let mut casual_bureau = MetricBucket::new();
        let mut intonation = MetricBucket::new();
        let mut title_case = MetricBucket::new();
        let mut ui_overflow = MetricBucket::new();
        let mut ty_to_vy_converted: Vec<(String, String, String)> = Vec::new();
        let mut invented_words: HashMap<String, (String, String)> = HashMap::new();

        let mut marker_map: HashMap<(String, &'static str), HashSet<String>> = HashMap::new();
        let mut term_variants_map: HashMap<&'static str, HashSet<String>> = HashMap::new();
        let mut last_reg: HashMap<(String, String, char), u8> = HashMap::new();

        for (idx, it) in items.iter().enumerate() {
            if !is_translatable_line(&it.t) {
                continue;
            }
            total += 1;
            let kind = if it.k.is_empty() { "say" } else { it.k.as_str() };
            if kind == "say" {
                say_total += 1;
            } else {
                ui_menu_total += 1;
            }
            let gender = resolve_speaker_gender(&it.w, &gg);
            let mood = moods[idx];
            let listener = listeners[idx];

            let spk_prof = speaker_profiles.get(&it.w.trim().to_ascii_lowercase());
            let addr_reg = address_regs[idx];
            let ru = if kind == "ui" {
                if let Some(u) = builtin_ui_lookup(&it.t) {
                    u.to_string()
                } else if let Some(hit) = tm_lookup(&tm, &it.t) {
                    polish_line_full(&it.t, hit, kind, mood, gender, listener, &it.w, addr_reg, spk_prof, &gg, &game_terms, true)
                } else if let Some(sh) = shipped.get(&it.t) {
                    sh.clone()
                } else {
                    it.t.clone()
                }
            } else if let Some(hit) = tm_lookup(&tm, &it.t) {
                let before_reg = line_ty_vy_register(hit);
                let out = polish_line_full(&it.t, hit, kind, mood, gender, listener, &it.w, addr_reg, spk_prof, &gg, &game_terms, true);
                if kind == "say" && before_reg == 1 && line_ty_vy_register(&out) == 2 {
                    ty_to_vy_converted.push((it.w.clone(), it.t.clone(), out.clone()));
                }
                let hit_clean = strip_renpy_tags(hit).to_lowercase();
                for w in strip_renpy_tags(&out).split(|c: char| !is_cyrillic_char(c)) {
                    if w.chars().count() >= 5 {
                        let lw = w.to_lowercase();
                        if !hit_clean.contains(&lw) && !tm_vocab.contains(&lw) && invented_words.len() < 50 {
                            invented_words.entry(lw).or_insert_with(|| (hit.to_string(), out.clone()));
                        }
                    }
                }
                out
            } else if let Some(sh) = shipped.get(&it.t) {
                sh.clone()
            } else {
                it.t.clone()
            };

            let ru_clean = strip_renpy_tags(&ru);
            let en_clean = strip_renpy_tags(&it.t);
            let en_low = en_lower(&it.t);
            let ru_low = ru_clean.to_lowercase();

            let has_cyr = ru_clean.chars().any(is_cyrillic_char);
            if !has_cyr || ru_clean.trim() == en_clean.trim() {
                untranslated.record(&it.t, &ru);
            } else if find_stray_en_word(&ru, &allow_en) {
                stray_en.record(&it.t, &ru);
            }

            if kind == "say" {
                let reg = line_ty_vy_register(&ru_clean);
                if reg == 3 && !has_plural_or_formal_en(&it.t) {
                    mixed_ty_vy.record(&it.t, &ru);
                }
                if (reg == 1 || reg == 2) && !it.w.trim().is_empty() && !has_plural_or_formal_en(&it.t) && !en_low.contains("call me") {
                    let scene = it.c.split_whitespace().last().unwrap_or("").to_string();
                    let key = (scene, it.w.trim().to_lowercase(), listener);
                    if let Some(&prev) = last_reg.get(&key) {
                        if prev != reg {
                            register_flip.record(&it.t, &ru);
                        }
                    }
                    last_reg.insert(key, reg);
                }

                if gender == 'F' && has_wrong_first_person_gender(&ru, 'F') {
                    fem_masc_1p.record(&it.t, &ru);
                } else if gender == 'M' && has_wrong_first_person_gender(&ru, 'M') {
                    masc_fem_1p.record(&it.t, &ru);
                }

                if SAY_INF_IMP.iter().any(|p| ru_low.contains(p)) {
                    say_inf_imp.record(&it.t, &ru);
                }

                if mood == LineMood::Formal && has_ru_word(&ru_clean, COLLOQ_MARKERS) {
                    formal_colloq.record(&it.t, &ru);
                }
                if mood != LineMood::Formal && has_ru_word(&ru_clean, BUREAU_MARKERS) {
                    casual_bureau.record(&it.t, &ru);
                }

                let spk = it.w.trim().to_lowercase();
                if !spk.is_empty() {
                    let first_ru = extract_leading_ru_word(&ru);
                    if !first_ru.is_empty() {
                        for &(m_key, m_pref) in &[("Okay", "okay"), ("Anyway", "anyway"), ("Yeah", "yeah")] {
                            if en_low.starts_with(m_pref) {
                                let after = &en_low[m_pref.len()..];
                                if after.is_empty() || after.starts_with([',', '.', '!', '?', ' ']) {
                                    marker_map.entry((spk.clone(), m_key)).or_default().insert(first_ru.clone());
                                }
                            }
                        }
                    }
                }

                if has_intonation_violation(&it.t, &ru) {
                    intonation.record(&it.t, &ru);
                }
            } else if kind == "menu" {
                let ot = en_clean.trim();
                if !ot.starts_with('"') && !ot.starts_with('\'') && !ot.ends_with('?') {
                    let first_ru = extract_leading_ru_word(&ru);
                    if MENU_IMP.contains(&first_ru.as_str()) {
                        menu_imp.record(&it.t, &ru);
                    }
                }
            }

            if KNOWN_CALQUES.iter().any(|c| ru_low.contains(c)) {
                calques.record(&it.t, &ru);
            }

            if kind != "say" {
                if has_title_case_ru(&ru) {
                    title_case.record(&it.t, &ru);
                }
                let elen = en_clean.trim().chars().count();
                let rlen = ru_clean.trim().chars().count();
                if elen >= 6 && (rlen as f64) > (elen as f64) * 1.6 {
                    ui_overflow.record(&it.t, &ru);
                }
            }

            if contains_en_word(&en_low, "valda") {
                for cand in ["вальда", "валда"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("Valda").or_default().insert(cand.to_string());
                    }
                }
            }
            if it.t.contains("C.X.") {
                for cand in ["c.x.", "с.х.", "сиси", "си-си"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("C.X.").or_default().insert(cand.to_string());
                    }
                }
            }
            if it.t.contains("C.P.I.") {
                for cand in ["c.p.i.", "ипц"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("C.P.I.").or_default().insert(cand.to_string());
                    }
                }
            }
            if contains_en_word(&en_low, "condict") || contains_en_word(&en_low, "condicts") {
                for cand in ["кондикт", "condict", "преступник", "осуждён", "осужден", "осуждает"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("Condict").or_default().insert(cand.to_string());
                    }
                }
            }
            if en_low.contains("core breaker") {
                for cand in ["разрушитель ядра", "core breaker", "кернер"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("Core Breaker").or_default().insert(cand.to_string());
                    }
                }
            }
            if contains_en_word(&en_low, "rookie") {
                for cand in ["салага", "новичок"] {
                    if ru_low.contains(cand) {
                        term_variants_map.entry("rookie").or_default().insert(cand.to_string());
                    }
                }
            }
        }

        let marker_inconsist = marker_map.values().filter(|s| s.len() > 2).count();
        let term_multi: Vec<(&str, Vec<String>)> = term_variants_map
            .iter()
            .filter(|(_, v)| v.len() > 1)
            .map(|(k, v)| {
                let mut sorted: Vec<String> = v.iter().cloned().collect();
                sorted.sort();
                (*k, sorted)
            })
            .collect();

        let denom = (total.max(1) as f64) / 1000.0;
        let rate = |n: usize| (n as f64) / denom;

        let cov_err = untranslated.count;
        let gram_err = mixed_ty_vy.count + register_flip.count + fem_masc_1p.count + masc_fem_1p.count + say_inf_imp.count + menu_imp.count;
        let sense_err = calques.count + stray_en.count;
        let voice_err = formal_colloq.count + casual_bureau.count + marker_inconsist;
        let inton_err = intonation.count;
        let term_err = term_multi.len();
        let ui_err = title_case.count + menu_imp.count + ui_overflow.count;

        md.push_str(&format!("## {game} (всего строк: {total}, say: {say_total}, ui/menu: {ui_menu_total})\n\n"));
        md.push_str("| Категория | Ошибок | На 1000 | Оценка |\n|---|---:|---:|---:|\n");
        for (cat, err) in [
            ("Охват", cov_err),
            ("Грамматика", gram_err),
            ("Смысл", sense_err),
            ("Голос", voice_err),
            ("Интонация", inton_err),
            ("Термины (multi-stem)", term_err),
            ("Интерфейс", ui_err),
        ] {
            let r = rate(err);
            md.push_str(&format!("| {cat} | {err} | {r:.2} | {}/10 |\n", score_from_rate(r)));
        }
        md.push('\n');

        let buckets: &[(&str, &MetricBucket)] = &[
            ("Охват: непереведённые", &untranslated),
            ("Грамматика: ты+вы в одной реплике", &mixed_ty_vy),
            ("Грамматика: смена ты/вы в сцене", &register_flip),
            ("Грамматика: F говорящий + м.р. 1л", &fem_masc_1p),
            ("Грамматика: M говорящий + ж.р. 1л", &masc_fem_1p),
            ("Грамматика: инфинитив вместо повел. в say", &say_inf_imp),
            ("Грамматика/UI: повел. в menu", &menu_imp),
            ("Смысл: известные кальки", &calques),
            ("Смысл: лишние англ. слова", &stray_en),
            ("Голос: разговорность в Formal", &formal_colloq),
            ("Голос: канцелярит в say", &casual_bureau),
            ("Интонация: ?/!/~/КАПС/заикание", &intonation),
            ("Интерфейс: Title Case", &title_case),
            ("Интерфейс: длина > 1.6x", &ui_overflow),
        ];

        for &(label, b) in buckets {
            md.push_str(&format!("### {label}: {} ({:.2}/1000)\n", b.count, rate(b.count)));
            for (en, ru) in &b.examples {
                md.push_str(&format!("- EN: `{}`\n  RU: `{}`\n", en.replace('`', "'"), ru.replace('`', "'")));
            }
            md.push('\n');
        }
        md.push_str(&format!("### Реплики, ушедшие ты→вы: {}\n", ty_to_vy_converted.len()));
        for (spk, en, ru) in ty_to_vy_converted.iter().take(25) {
            md.push_str(&format!("- [{spk}] EN: `{}`\n  RU: `{}`\n", en.replace('`', "'"), ru.replace('`', "'")));
        }
        md.push('\n');
        md.push_str(&format!("### Слова, отсутствующие во входе и словаре TM: {}\n", invented_words.len()));
        let mut inv_keys: Vec<&String> = invented_words.keys().collect();
        inv_keys.sort();
        for w in inv_keys.iter().take(30) {
            let (hit_ex, out_ex) = &invented_words[*w];
            md.push_str(&format!("- `{w}`: `{}` → `{}`\n", hit_ex.replace('`', "'"), out_ex.replace('`', "'")));
        }
        md.push('\n');
        md.push_str(&format!("### Голос: маркеры (Okay/Anyway/Yeah) с >2 вариантами у одного говорящего: {marker_inconsist}\n\n"));
        md.push_str(&format!("### Термины с >1 основой: {}\n", term_multi.len()));
        for (term, vars) in &term_multi {
            md.push_str(&format!("- `{term}`: {}\n", vars.join(", ")));
        }
        md.push('\n');

        json_games.insert(
            game,
            serde_json::json!({
                "total": total,
                "say_total": say_total,
                "ui_menu_total": ui_menu_total,
                "scores": {
                    "coverage": score_from_rate(rate(cov_err)),
                    "grammar": score_from_rate(rate(gram_err)),
                    "sense": score_from_rate(rate(sense_err)),
                    "voice": score_from_rate(rate(voice_err)),
                    "intonation": score_from_rate(rate(inton_err)),
                    "terms": score_from_rate(rate(term_err)),
                    "ui": score_from_rate(rate(ui_err)),
                },
                "counts": {
                    "untranslated": untranslated.count,
                    "mixed_ty_vy": mixed_ty_vy.count,
                    "register_flip": register_flip.count,
                    "fem_masc_1p": fem_masc_1p.count,
                    "masc_fem_1p": masc_fem_1p.count,
                    "say_inf_imp": say_inf_imp.count,
                    "menu_imp": menu_imp.count,
                    "calques": calques.count,
                    "stray_en": stray_en.count,
                    "formal_colloq": formal_colloq.count,
                    "casual_bureau": casual_bureau.count,
                    "marker_inconsist": marker_inconsist,
                    "intonation": intonation.count,
                    "term_multi": term_multi.len(),
                    "title_case": title_case.count,
                    "ui_overflow": ui_overflow.count,
                    "ty_to_vy_converted": ty_to_vy_converted.len(),
                    "invented_words": invented_words.len(),
                }
            }),
        );
    }

    std::fs::create_dir_all(&out_dir).unwrap();
    std::fs::write(out_dir.join("report.md"), md).unwrap();
    std::fs::write(
        out_dir.join("report.json"),
        serde_json::to_string_pretty(&serde_json::Value::Object(json_games)).unwrap(),
    )
    .unwrap();
}
