//! Проверки на реальных ошибках перевода: вход — английская строка и ответ Google, сеть не нужна.

use super::*;

fn polish(orig: &str, google: &str, gender: char, listener: char) -> String {
    polish_with(orig, google, gender, listener, &HashMap::new())
}

fn polish_with(orig: &str, google: &str, gender: char, listener: char, terms: &HashMap<String, GameTerm>) -> String {
    let profile = SpeakerProfile::default();
    polish_line_full(
        orig, google, "say", LineMood::Neutral, gender, listener, "Anna", AddressRegister::Ty, Some(&profile), &HashMap::new(), terms, true,
    )
}

/// Сверяет все строки и показывает сразу все расхождения.
fn check(rows: impl IntoIterator<Item = (String, String, String)>) {
    let bad: Vec<String> = rows.into_iter().filter(|(_, got, want)| got != want).map(|(orig, got, want)| format!("{orig}\n  вышло: {got}\n  надо:  {want}")).collect();
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

fn sent_to_google(orig: &str) -> String {
    let (shielded, mut tokens) = shield_text(orig);
    let sent = preprocess_en_for_nmt(&shielded, &mut tokens, true, false);
    unshield_text(&sent, &tokens, orig)
}

fn unify(lines: &[(&str, &str)]) -> HashMap<String, String> {
    let mut ru: HashMap<String, String> = lines.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    crate::translate::renpy::glossary::unify_game_names(
        &[], &HashMap::new(), &crate::translate::renpy::edits::EditIndex::build(&[]), &[], &HashMap::new(), &mut ru, &mut HashMap::new(),
    );
    ru
}

/// Без «you» и без вопроса говорят о себе: род берётся у говорящего, а не у собеседника.
#[test]
fn dropped_subject_takes_speaker_gender() {
    check([
        ("Oh, I almost forgot...", "Ой, чуть не забыл...", 'M', 'F', "Ой, чуть не забыл..."),
        ("Not sure.", "Не уверен.", 'M', 'F', "Не уверен."),
        ("Not sure.", "Не уверен.", 'F', 'M', "Не уверена."),
        ("Happy to help my favorite succubus.", "Рад помочь моему любимому суккубу.", 'M', 'F', "Рад помочь моему любимому суккубу."),
        ("Got him!", "Понял его!", 'M', 'F', "Понял его!"),
        ("So tired...", "Так устал...", 'F', 'M', "Так устала..."),
        ("Understood. Is there anything else?", "Понял. Есть ли что-нибудь ещё?", 'F', 'M', "Поняла. Есть ли что-нибудь ещё?"),
        ("Not ready to tell you, darling.", "Не готов сказать тебе, дорогой.", 'F', 'M', "Не готова сказать тебе, дорогой."),
        ("Couldn't have said it better myself...", "Сам бы не сказал лучше...", 'F', 'M', "Сама бы не сказала лучше..."),
        ("Didn't expect to see you here.", "Не ожидал увидеть тебя здесь.", 'M', 'F', "Не ожидал увидеть тебя здесь."),
    ]
    .map(|(orig, google, gender, listener, want)| (orig.into(), polish(orig, google, gender, listener), want.into())));
}

/// Вопрос без «you» обращён к собеседнику.
#[test]
fn dropped_subject_in_question_takes_listener_gender() {
    check([
        ("Ready for me?", "Готов ко мне?", 'M', 'F', "Готова ко мне?"),
        ("Ready to be healed again?", "Готов снова исцелиться?", 'F', 'M', "Готов снова исцелиться?"),
        ("Forgot already?", "Уже забыл?", 'M', 'F', "Уже забыла?"),
        ("Are you excited?", "Ты взволнован?", 'M', 'F', "Ты взволнована?"),
        ("Thank you, Adele. For giving me a chance.", "Спасибо, Адель. За то, что дал мне шанс.", 'M', 'F', "Спасибо, Адель. За то, что дала мне шанс."),
    ]
    .map(|(orig, google, gender, listener, want)| (orig.into(), polish(orig, google, gender, listener), want.into())));
}

#[test]
fn first_person_gender_away_from_pronoun() {
    check([
        ("I have to admit, you are pretty good.", "Должен признать, ты довольно хорош.", "Должна признать, ты довольно хорош."),
        ("I must warn you - this place used to be a lot bigger.", "Должен тебя предупредить: раньше это место было намного больше.", "Должна тебя предупредить: раньше это место было намного больше."),
        ("Should I have someone else to train him?", "Должен ли я найти для него кого-то ещё?", "Должна ли я найти для него кого-то ещё?"),
        ("It's good to see you, Rumi.", "Рад тебя видеть, Руми.", "Рада тебя видеть, Руми."),
        ("So what if I'm the one who dies next?", "И что, если я умру следующим?", "И что, если я умру следующей?"),
        ("I'm the one who's glad to have a friend like you.", "Я тот, кто рад иметь такого друга, как ты.", "Я та, кто рада иметь такого друга, как ты."),
        ("I also made a number of changes.", "Также я внес ряд изменений.", "Также я внесла ряд изменений."),
        ("Do I seem that uncool...?", "Я кажусь таким некрутым...?", "Я кажусь такой некрутой...?"),
        ("You'll have to leave me alone for a while.", "Тебе придётся оставить меня на некоторое время одного.", "Тебе придётся оставить меня на некоторое время одну."),
        ("I come here hoping I'd run into you. Just... wanted to talk, that's all.", "Я прихожу сюда в надежде встретить тебя. Просто... хотел поговорить, вот и всё.", "Я прихожу сюда в надежде встретить тебя. Просто... хотела поговорить, вот и всё."),
    ]
    .map(|(orig, google, want)| (orig.into(), polish(orig, google, 'F', 'M'), want.into())));
}

/// Чужой род не трогаем.
#[test]
fn other_subjects_keep_their_gender() {
    check([
        ("He got away with just a warning.", "Он отделался лишь предупреждением."),
        ("Is he glad to see her?", "Он рад её видеть?"),
        ("I left him alone.", "Я оставила его одного."),
        ("I know the guy who asked.", "Я знаю того, кто спросил."),
        ("I have to say, he must be tired.", "Надо сказать, он, должно быть, устал."),
    ]
    .map(|(orig, google)| (orig.into(), polish(orig, google, 'F', 'M'), google.into())));
}

#[test]
fn adverbs_are_not_verbs() {
    assert_eq!(polish("But... I've got to do something first.", "Но... Сначала мне нужно кое-что сделать.", 'M', 'F'), "Но... Сначала мне нужно кое-что сделать.");
}

#[test]
fn adjective_follows_its_noun() {
    assert_eq!(
        polish("Didn't know you were such a horny freak.", "Не знал, что ты такой похотливый урод.", 'M', 'F'),
        "Не знал, что ты такой похотливый урод."
    );
    assert_eq!(polish("You're so strong.", "Ты такой сильный.", 'M', 'F'), "Ты такая сильная.");
    assert_eq!(polish("You're so cute here.", "Ты такой милый здесь.", 'M', 'F'), "Ты такая милая здесь.");
    assert_eq!(polish("I have been this strong since birth.", "Я была такой сильной с рождения.", 'F', 'M'), "Я была такой сильной с рождения.");
    assert_eq!(polish("I was so strong.", "Я был таким сильным.", 'F', 'M'), "Я была такой сильной.");
    assert_eq!(polish("This concerns you.", "Это вас касается.", 'M', 'F'), "Это тебя касается.");
}

#[test]
fn formal_you_becomes_ty_in_right_case() {
    assert_eq!(polish("What brings you here?", "Что привело вас сюда?", 'F', 'M'), "Что привело тебя сюда?");
    assert_eq!(polish("What do you think of it?", "Что вы об этом думаете?", 'F', 'M'), "Что ты об этом думаешь?");
    assert_eq!(
        polish("I hope you study well at this university.", "Я надеюсь, вы хорошо учитесь в этом университете.", 'F', 'M'),
        "Я надеюсь, ты хорошо учишься в этом университете."
    );
}

#[test]
fn single_word_replies() {
    for (orig, want) in [
        ("Typical.", "Типично."), ("Wrong.", "Неверно."), ("Out!", "Вон!"), ("BOW!", "ПОКЛОНИСЬ!"), ("Begone!", "Прочь!"),
        ("..romantic.", "..романтично."), ("Say...", "Слушай..."), ("Lonely?", "Одиноко?"), ("Mooore!..", "Ещёёё!.."), ("More!", "Ещё!"),
        ("Correct.", "Верно."), ("Who asked?", "А кто спрашивал?"),
    ] {
        assert_eq!(phrasebook_lookup(orig, true, 'F', false).as_deref(), Some(want), "{orig}");
    }
    // Без знака на конце это может быть кнопка или часть фразы.
    for orig in ["Out", "Close", "More", "That", "Say", "mere", "Mre."] {
        assert_eq!(phrasebook_lookup(orig, true, 'F', false), None, "{orig}");
    }
}

#[test]
fn idioms_do_not_flip_meaning() {
    assert!(!sent_to_google("You were the one who asked.").contains("nobody"));
    assert!(sent_to_google("If she lands a hit on me, I'm done for.").contains("hit on me"));
    assert!(sent_to_google("He keeps hitting on me.").contains("flirting with me"));
    assert!(sent_to_google("No way in hell I'll let you die!").contains("I will never"));
    assert!(sent_to_google("And now, now that he's gone, we can talk.").contains("now, now that"));
    assert!(sent_to_google("Now, now, don't cry.").starts_with("Ну-ну"));
}

#[test]
fn passport_terms_respect_word_ends() {
    let terms: HashMap<String, GameTerm> =
        serde_json::from_str(r#"{"Core Seeker": {"ru": "Искатель Ядра", "plural": "Искатели Ядра"}}"#).unwrap();
    assert_eq!(polish_with("We are Core Seekers.", "Мы Core Seekers.", 'M', 'U', &terms), "Мы Искатели Ядра.");
    assert_eq!(polish_with("A Core Seeker is here.", "Здесь Core Seeker.", 'M', 'U', &terms), "Здесь Искатель Ядра.");
}

#[test]
fn names_are_unified_without_touching_other_words() {
    let ru = unify(&[
        ("It is Lucia.", "Это Люсия."), ("Hey Lucia.", "Эй, Люсия."), ("Find Lucia.", "Найди Лючию."),
        ("It is Marta.", "Это Марта."), ("Hey Marta.", "Эй, Марта."), ("Hi, Marta.", "Привет, Марта."),
        ("It is Hannah.", "Это Ханна."), ("Hey Hannah.", "Эй, Ханна."), ("My sisters Hannah and Anna.", "Мои сёстры Ханна и Анна."),
        ("This is Alice.", "Это Элис."), ("Hey Alice.", "Эй, Элис."), ("I love Alice.", "Я люблю Алису."),
    ]);
    assert_eq!(ru["Find Lucia."], "Найди Люсию.");
    assert_eq!(ru["Hi, Marta."], "Привет, Марта.");
    assert_eq!(ru["My sisters Hannah and Anna."], "Мои сёстры Ханна и Анна.");
    assert_eq!(ru["I love Alice."], "Я люблю Алису.");
}
