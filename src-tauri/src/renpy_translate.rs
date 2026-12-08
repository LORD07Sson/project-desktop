use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const RENPY_TL_MOD: &str = include_str!("renpy_translate.rpy");
const RENPY_BASE_DICT: &str = include_str!("renpy_base_dict.tsv");
const RENPY_NAMES_DICT: &str = include_str!("renpy_names_dict.tsv");
const RENPY_TL_FILE: &str = "zz_pd_translate.rpy";
const RENPY_TL_PREFIX: &str = "zz_pd_translate.";
const RENPY_TL_STRINGS: &str = "zz_pd_translate.strings.json";
const RENPY_TL_RU: &str = "zz_pd_translate.ru.json";
const RENPY_TL_EXTRACT: &str = "zz_pd_translate.extract";

const MAX_BATCH_ITEMS: usize = 45;
const MAX_BATCH_BYTES: usize = 4200;
const DEFAULT_WORKERS: usize = 8;

fn default_true() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RenpyTlConfig {
    #[serde(default)]
    pub workers: usize,
    #[serde(default = "default_true")]
    pub auto_glossary: bool,
    #[serde(default = "default_true")]
    pub colloquial: bool,
}

impl Default for RenpyTlConfig {
    fn default() -> Self {
        Self {
            workers: DEFAULT_WORKERS,
            auto_glossary: true,
            colloquial: true,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct GlossaryEntry {
    pub src: String,
    pub dst: String,
    #[serde(default)]
    pub auto: bool,
}

#[derive(Clone, Serialize)]
pub struct AutoGlossaryResult {
    pub added: usize,
    pub total: usize,
}

#[derive(Clone, Serialize)]
pub struct WordStat {
    pub word: String,
    pub count: usize,
    pub translation: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct TlSearchHit {
    pub orig: String,
    pub tr: String,
}

#[derive(Clone, Serialize)]
pub struct RenpyTlState {
    pub enabled: bool,
    pub running: bool,
    pub phase: String,
    pub total: usize,
    pub translated: usize,
    pub cached: usize,
    pub failed: usize,
    pub speed: f32,
    pub eta_sec: u64,
    pub error: Option<String>,
    pub base_dict_size: usize,
    pub engine: String,
    pub engine_label: String,
}

struct JobTracker {
    cancel: AtomicBool,
    running: AtomicBool,
    total: AtomicUsize,
    translated: AtomicUsize,
    cached: AtomicUsize,
    failed: AtomicUsize,
    newly_done: AtomicUsize,
    started_at: Mutex<Instant>,
    phase: Mutex<String>,
    error: Mutex<Option<String>>,
    engine: String,
    engine_label: String,
}

impl JobTracker {
    fn new(engine: &str, engine_label: &str) -> Self {
        Self {
            cancel: AtomicBool::new(false),
            running: AtomicBool::new(false),
            total: AtomicUsize::new(0),
            translated: AtomicUsize::new(0),
            cached: AtomicUsize::new(0),
            failed: AtomicUsize::new(0),
            newly_done: AtomicUsize::new(0),
            started_at: Mutex::new(Instant::now()),
            phase: Mutex::new("idle".to_string()),
            error: Mutex::new(None),
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
        }
    }

    fn snapshot(&self, enabled: bool) -> RenpyTlState {
        let total = self.total.load(Ordering::Relaxed);
        let translated = self.translated.load(Ordering::Relaxed);
        let cached = self.cached.load(Ordering::Relaxed);
        let failed = self.failed.load(Ordering::Relaxed);
        let newly_done = self.newly_done.load(Ordering::Relaxed);
        let running = self.running.load(Ordering::Relaxed);
        let elapsed = self
            .started_at
            .lock()
            .map(|t| t.elapsed().as_secs_f32())
            .unwrap_or(0.0);
        let speed = if running && elapsed > 0.5 && newly_done > 0 {
            newly_done as f32 / elapsed
        } else {
            0.0
        };
        let remaining = total.saturating_sub(translated + failed);
        let eta_sec = if running && speed > 0.1 {
            (remaining as f32 / speed).ceil() as u64
        } else {
            0
        };
        RenpyTlState {
            enabled,
            running,
            phase: self.phase.lock().map(|p| p.clone()).unwrap_or_else(|_| "idle".into()),
            total,
            translated,
            cached,
            failed,
            speed,
            eta_sec,
            error: self.error.lock().ok().and_then(|e| e.clone()),
            base_dict_size: base_dict().len() + names_dict().len(),
            engine: self.engine.clone(),
            engine_label: self.engine_label.clone(),
        }
    }
}

fn jobs_map() -> &'static Mutex<HashMap<String, Arc<JobTracker>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<JobTracker>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn base_dict() -> &'static HashMap<&'static str, &'static str> {
    static DICT: OnceLock<HashMap<&'static str, &'static str>> = OnceLock::new();
    DICT.get_or_init(|| {
        let mut m = HashMap::with_capacity(52000);
        for line in RENPY_BASE_DICT.lines() {
            if let Some((k, v)) = line.split_once('\t') {
                if !k.is_empty() && !v.is_empty() {
                    m.insert(k, v);
                }
            }
        }
        m
    })
}

fn names_dict() -> &'static HashMap<&'static str, (&'static str, char)> {
    static NAMES: OnceLock<HashMap<&'static str, (&'static str, char)>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut m = HashMap::with_capacity(1600);
        for line in RENPY_NAMES_DICT.lines() {
            let mut parts = line.split('\t');
            if let (Some(k), Some(v)) = (parts.next(), parts.next()) {
                let g = parts.next().and_then(|s| s.chars().next()).unwrap_or('U');
                if !k.is_empty() && !v.is_empty() {
                    m.insert(k, (v, g));
                }
            }
        }
        m
    })
}

fn speaker_gender(who: &str) -> char {
    let w = who.trim();
    if w.is_empty() {
        return 'U';
    }
    let low = w.to_ascii_lowercase();
    for tok in low.split(|c: char| !c.is_ascii_alphabetic()).filter(|s| !s.is_empty()) {
        match tok {
            "mom" | "mother" | "mama" | "stepmom" | "aunt" | "auntie" | "sister" | "stepsis"
            | "stepsister" | "sis" | "girl" | "woman" | "lady" | "miss" | "mrs" | "ms"
            | "queen" | "princess" | "mistress" | "goddess" | "wife" | "girlfriend" | "gf"
            | "daughter" | "grandma" | "nurse" | "maid" | "waitress" | "actress" | "female" => {
                return 'F';
            }
            "dad" | "father" | "papa" | "stepdad" | "uncle" | "brother" | "stepbro"
            | "stepbrother" | "bro" | "boy" | "man" | "guy" | "dude" | "mr" | "sir" | "lord"
            | "king" | "prince" | "master" | "husband" | "boyfriend" | "bf" | "son"
            | "grandpa" | "male" => {
                return 'M';
            }
            _ => {}
        }
    }
    let dict = names_dict();
    for tok in w.split(|c: char| !c.is_ascii_alphabetic()).filter(|s| s.len() >= 2) {
        let mut chs = tok.chars();
        if let Some(first) = chs.next() {
            let key = format!("{}{}", first.to_ascii_uppercase(), chs.as_str().to_ascii_lowercase());
            if let Some(&(_, g)) = dict.get(key.as_str()) {
                if g != 'U' {
                    return g;
                }
            }
        }
    }
    'U'
}

fn name_dict_lookup(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 28 || trimmed.contains(' ') {
        return None;
    }
    let clean = trimmed.trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | ':' | ';'));
    if clean.len() < 2 {
        return None;
    }
    let mut chs = clean.chars();
    let first = chs.next()?;
    if !first.is_ascii_uppercase() {
        return None;
    }
    let rest: String = chs.collect();
    let is_all_caps = rest.chars().all(|c| c.is_ascii_uppercase());
    let key = if is_all_caps {
        format!("{}{}", first, rest.to_ascii_lowercase())
    } else {
        clean.to_string()
    };
    let (hit, _) = names_dict().get(key.as_str()).copied()?;
    let cased = if is_all_caps { hit.to_uppercase() } else { hit.to_string() };
    if clean == trimmed {
        Some(cased)
    } else {
        Some(trimmed.replacen(clean, &cased, 1))
    }
}

fn phrasebook_lookup(s: &str, colloquial: bool, gender: char) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.len() > 64 {
        return None;
    }
    let punct_end: String = trimmed
        .chars()
        .rev()
        .take_while(|c| matches!(c, '.' | '!' | '?' | '…'))
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let core = trimmed.trim_end_matches(|c: char| matches!(c, '.' | '!' | '?' | '…')).trim();
    let low = core.to_ascii_lowercase();
    let fem = gender == 'F';
    let ru = match low.as_str() {
        "what the hell" => "Какого чёрта",
        "what the fuck" if colloquial => "Какого хуя",
        "who the fuck" if colloquial => "Кто, блядь",
        "where the fuck" if colloquial => "Где, блядь",
        "why the fuck" if colloquial => "Какого хуя",
        "how the fuck" if colloquial => "Каким хуем",
        "shut the fuck up" if colloquial => "Заткнись нахуй",
        "get the fuck out" if colloquial => "Проваливай нахуй",
        "get the fuck off me" if colloquial => "Отъебись от меня",
        "holy shit" | "holy fuck" if colloquial => "Охуеть",
        "no shit" if colloquial => "Да ладно",
        "oh shit" if colloquial => "Вот дерьмо",
        "bullshit" if colloquial => "Хуйня",
        "fuck yeah" if colloquial => "Да, блядь",
        "hell yeah" => "Ещё бы",
        "hell no" => "Черта с два",
        "fuck no" if colloquial => "Нихуя",
        "fuck off" if colloquial => "Отъебись",
        "fuck you" if colloquial => "Пошёл нахуй",
        "fuck it" if colloquial => "Да и хуй с ним",
        "oh fuck" if colloquial => "Ох, блядь",
        "fuck me" if colloquial => "Трахни меня",
        "fuck me harder" if colloquial => "Трахни меня жёстче",
        "rail me" | "pound me" if colloquial => "Трахни меня жёстко",
        "breed me" if colloquial => "Кончи в меня до упора",
        "choke me" if colloquial => "Придуши меня",
        "spank me" if colloquial => "Отшлёпай меня",
        "eat me out" if colloquial => "Вылижи меня",
        "ride me" if colloquial => "Оседлай меня",
        "suck it" if colloquial => "Соси",
        "lick it" if colloquial => "Лижи",
        "swallow it" if colloquial => "Глотай",
        "good slut" | "good little slut" if colloquial => "Хорошая шлюшка",
        "naughty girl" => "Непослушная девочка",
        "bad girl" => "Плохая девочка",
        "dirty girl" if colloquial => "Развратная девочка",
        "dirty slut" | "filthy slut" if colloquial => "Грязная шлюшка",
        "yes, daddy" | "yes daddy" => "Да, папочка",
        "harder, daddy" | "harder daddy" if colloquial => "Сильнее, папочка",
        "please, daddy" | "please daddy" => "Пожалуйста, папочка",
        "yes, mommy" | "yes mommy" => "Да, мамочка",
        "yes, master" | "yes master" => "Да, хозяин",
        "yes, mistress" | "yes mistress" => "Да, госпожа",
        "yes, ma'am" | "yes ma'am" => "Да, мэм",
        "yes, sir" | "yes sir" => "Так точно, сэр",
        "suck my dick" | "suck my cock" | "blow me" if colloquial => "Отсоси мне",
        "cum inside me" | "cum in me" if colloquial => "Кончи в меня",
        "don't pull out" | "dont pull out" if colloquial => "Не вытаскивай",
        "pull out" if colloquial => "Вытаскивай",
        "cum for me" if colloquial => "Кончи для меня",
        "cum with me" if colloquial => "Кончи со мной",
        "cum on my face" if colloquial => "Кончи мне на лицо",
        "cum on my tits" if colloquial => "Кончи мне на сиськи",
        "fill me up" if colloquial => "Наполни меня до краёв",
        "spread your legs" if colloquial => "Раздвинь ножки",
        "beg for it" if colloquial => "Умоляй об этом",
        "say my name" => "Назови моё имя",
        "look at me" => "Посмотри на меня",
        "eyes on me" => "Смотри на меня",
        "my eyes are up here" => "Мои глаза вообще-то выше",
        "screw you" if colloquial => "Пошёл нахуй",
        "piss off" if colloquial => "Отвали",
        "my bad" => "Мой косяк",
        "no way" => "Да ладно",
        "fair enough" => "Справедливо",
        "never mind" | "nevermind" => "Забей",
        "beats me" => "Понятия не имею",
        "you wish" => "Мечтай",
        "spill the beans" | "spill it" => "Выкладывай всё",
        "speak of the devil" => "Лёгок на помине",
        "knock yourself out" => "Валяй, сколько влезет",
        "break a leg" => "Ни пуха ни пера",
        "piece of cake" => "Проще простого",
        "sleep tight" | "sweet dreams" => "Сладких снов",
        "rain check" | "raincheck" => "Перенесём на другой раз",
        "cat got your tongue" => "Язык проглотил",
        "penny for your thoughts" => "О чём задумался",
        "it's on me" | "its on me" | "my treat" => "Я угощаю",
        "on the house" | "it's on the house" => "За счёт заведения",
        "long story short" => "Короче говоря",
        "let's bounce" | "lets bounce" => "Валим отсюда",
        "don't stop" | "dont stop" => "Не останавливайся",
        "keep going" => "Продолжай",
        "just like that" => "Вот так, да",
        "there you go" => "Вот так",
        "there you are" => "А вот и ты",
        "faster" => "Быстрее",
        "harder" => "Сильнее",
        "deeper" => "Глубже",
        "slower" => "Медленнее",
        "right there" => "Прямо там",
        "good girl" => "Хорошая девочка",
        "good boy" => "Хороший мальчик",
        "on your knees" => "На колени",
        "take it off" => "Снимай",
        "strip" if colloquial => "Раздевайся",
        "bend over" => "Нагнись",
        "turn around" => "Повернись",
        "lie down" => "Ложись",
        "sit down" => "Садись",
        "come here" => "Иди сюда",
        "follow me" => "За мной",
        "lead the way" => "Веди",
        "kiss me" => "Поцелуй меня",
        "touch me" => "Прикоснись ко мне",
        "hold me" => "Обними меня",
        "close your eyes" => "Закрой глаза",
        "open your mouth" => "Открой рот",
        "hold still" => "Не дёргайся",
        "that feels so good" => "Как же это приятно",
        "it feels so good" => "Так хорошо",
        "you feel so good" => "С тобой так хорошо",
        "i want you" => "Я хочу тебя",
        "i need you" => "Ты мне нужен",
        "i love you" => "Я люблю тебя",
        "i love it" => "Мне безумно нравится",
        "i missed you" => if fem { "Я скучала по тебе" } else { "Я скучал по тебе" },
        "are you kidding me" | "are you kidding" => "Ты издеваешься",
        "you're kidding" | "youre kidding" => "Ты шутишь",
        "are you okay" | "are you ok" => "Ты в порядке",
        "are you sure" => "Ты уверен",
        "are you close" if colloquial => "Ты уже скоро",
        "what's wrong" | "whats wrong" => "Что случилось",
        "what happened" => "Что произошло",
        "leave me alone" => "Оставь меня в покое",
        "get out" => "Убирайся",
        "stop it" => "Прекрати",
        "trust me" => "Доверься мне",
        "i promise" => "Обещаю",
        "i swear" => "Клянусь",
        "i doubt it" => "Сомневаюсь",
        "i guess so" => "Наверное",
        "i think so" => "Думаю, да",
        "i hope so" => "Надеюсь",
        "i know" => "Я знаю",
        "yeah, i know" => "Да, я знаю",
        "you know" => "Ну, знаешь",
        "i see" => "Понятно",
        "i get it" | "got it" => "Понял",
        "i understand" => "Я понимаю",
        "thank you" | "thanks" => "Спасибо",
        "thanks a lot" | "thank you so much" => "Огромное спасибо",
        "you're welcome" | "youre welcome" => "Пожалуйста",
        "excuse me" => "Извините",
        "you too" => "И тебе",
        "me too" => "Я тоже",
        "me neither" => "Я тоже нет",
        "like this" => "Вот так",
        "that's it" | "thats it" => "Вот и всё",
        "why not" => "Почему бы и нет",
        "not really" => "Не особо",
        "sure thing" => "Без вопросов",
        "have fun" => "Развлекайся",
        "good luck" => "Удачи",
        "you're right" | "youre right" => "Ты прав",
        "you're the best" | "youre the best" => "Ты просто чудо",
        "wow, look at you" => "Ого, ты только посмотри на себя",
        "let's do it" | "lets do it" | "let's do this" | "lets do this" => "Давай сделаем это",
        "oh yeah" | "oh, yeah" => "О да",
        "yeah, yeah" => "Да-да",
        "oh god" | "oh, god" => "О боже",
        "i don't care" | "i dont care" => "Мне плевать",
        "i don't mind" | "i dont mind" => "Я не против",
        "i don't know" | "i dont know" => "Я не знаю",
        "who cares" => "Кому какое дело",
        "whatever" => "Плевать",
        "seriously" => "Серьёзно",
        "really" => "Правда",
        "cut it out" => "Прекрати",
        "knock it off" => "Хватит уже",
        "hang on" => "Погоди",
        "hold on" => "Подожди",
        "wait up" => "Подожди меня",
        "wait a sec" | "wait a second" => "Секунду",
        "wait a minute" => "Погоди минутку",
        "check this out" => "Зацени",
        "what's up" | "whats up" => "Как дела",
        "sounds good" => "Звучит круто",
        "makes sense" => "Логично",
        "you bet" => "Ещё бы",
        "go ahead" => "Валяй",
        "suit yourself" => "Как хочешь",
        "be my guest" => "Валяй, не стесняйся",
        "big deal" => "Подумаешь",
        "so what" => "И что с того",
        "watch out" => "Осторожно",
        "look out" => "Берегись",
        "come on" | "c'mon" => "Давай же",
        "give me a break" => "Да ну тебя",
        "i'm close" | "im close" if colloquial => "Я сейчас кончу",
        "i'm cumming" | "im cumming" if colloquial => "Я кончаю",
        "i came" if colloquial => if fem { "Я кончила" } else { "Я кончил" },
        "i'm wet" | "im wet" if colloquial => "Я вся мокрая",
        "i'm so wet" | "im so wet" if colloquial => "Я вся такая мокрая",
        "i'm horny" | "im horny" if colloquial => if fem { "Я вся горю" } else { "Я возбуждён" },
        "i'm hard" | "im hard" | "i'm so hard" if colloquial => "У меня так стоит",
        "i'm ready" | "im ready" => if fem { "Я готова" } else { "Я готов" },
        "i'm tired" | "im tired" => if fem { "Я устала" } else { "Я устал" },
        "i'm drunk" | "im drunk" => if fem { "Я пьяна" } else { "Я пьян" },
        "i'm naked" | "im naked" => if fem { "Я голая" } else { "Я голый" },
        "i'm back" | "im back" => if fem { "Я вернулась" } else { "Я вернулся" },
        "i'm done" | "im done" => if fem { "Я закончила" } else { "Я закончил" },
        "i'm sure" | "im sure" => if fem { "Я уверена" } else { "Я уверен" },
        "i'm glad" | "im glad" => if fem { "Я рада" } else { "Я рад" },
        "i'm busy" | "im busy" => if fem { "Я занята" } else { "Я занят" },
        "i'm free" | "im free" => if fem { "Я свободна" } else { "Я свободен" },
        "i'm alone" | "im alone" => if fem { "Я одна" } else { "Я один" },
        "i'm yours" | "im yours" => if fem { "Я твоя" } else { "Я твой" },
        "i'm home" | "im home" => "Я дома",
        "i'm fine" | "im fine" => "Я в порядке",
        "i'm sorry" | "im sorry" => "Прости",
        "i'm scared" | "im scared" => "Мне страшно",
        "i'm serious" | "im serious" => "Я серьёзно",
        "don't move" | "dont move" => "Не двигайся",
        "shut up" => "Заткнись",
        "calm down" => "Успокойся",
        "chill out" => "Расслабься",
        "thank god" => "Слава богу",
        "oh my god" => "Боже мой",
        "of course" => "Конечно",
        "no problem" => "Без проблем",
        "never again" => "Больше никогда",
        "not yet" => "Ещё нет",
        "not bad" => "Неплохо",
        "too bad" => "Очень жаль",
        "so close" => "Так близко",
        "right now" => "Прямо сейчас",
        "let's go" | "lets go" => "Погнали",
        "see you later" | "catch you later" => "Ещё увидимся",
        "see you soon" => "Скоро увидимся",
        "good night" => "Спокойной ночи",
        "good morning" => "Доброе утро",
        "good evening" => "Добрый вечер",
        _ => return None,
    };
    Some(format!("{ru}{punct_end}"))
}

fn fix_female_first_person(text: &str) -> String {
    const PAIRS: &[(&str, &str)] = &[
        ("Я был ", "Я была "), ("я был ", "я была "),
        ("Я устал", "Я устала"), ("я устал", "я устала"),
        ("Я рад ", "Я рада "), ("я рад ", "я рада "),
        ("Я рад,", "Я рада,"), ("Я рад.", "Я рада."), ("Я рад!", "Я рада!"),
        ("Я готов ", "Я готова "), ("я готов ", "я готова "),
        ("Я готов.", "Я готова."), ("Я готов!", "Я готова!"),
        ("Я уверен", "Я уверена"), ("я уверен", "я уверена"),
        ("Я знал", "Я знала"), ("я знал", "я знала"),
        ("Я думал", "Я думала"), ("я думал", "я думала"),
        ("Я хотел", "Я хотела"), ("я хотел", "я хотела"),
        ("Я сделал", "Я сделала"), ("я сделал", "я сделала"),
        ("Я сказал", "Я сказала"), ("я сказал", "я сказала"),
        ("Я видел", "Я видела"), ("я видел", "я видела"),
        ("Я слышал", "Я слышала"), ("я слышал", "я слышала"),
        ("Я понял", "Я поняла"), ("я понял", "я поняла"),
        ("Я пришёл", "Я пришла"), ("я пришёл", "я пришла"),
        ("Я ушёл", "Я ушла"), ("я ушёл", "я ушла"),
        ("Я пошёл", "Я пошла"), ("я пошёл", "я пошла"),
        ("Я нашёл", "Я нашла"), ("я нашёл", "я нашла"),
        ("Я кончил", "Я кончила"), ("я кончил", "я кончила"),
        ("Я возбуждён", "Я возбуждена"), ("я возбуждён", "я возбуждена"),
        ("Я смущён", "Я смущена"), ("я смущён", "я смущена"),
        ("Я удивлён", "Я удивлена"), ("я удивлён", "я удивлена"),
        ("Я влюблён", "Я влюблена"), ("я влюблён", "я влюблена"),
        ("Я пьян", "Я пьяна"), ("я пьян", "я пьяна"),
        ("Я свободен", "Я свободна"), ("я свободен", "я свободна"),
        ("Я счастлив", "Я счастлива"), ("я счастлив", "я счастлива"),
        ("Я должен", "Я должна"), ("я должен", "я должна"),
        ("Я скучал", "Я скучала"), ("я скучал", "я скучала"),
        ("Я ждал", "Я ждала"), ("я ждал", "я ждала"),
        ("Я пытался", "Я пыталась"), ("я пытался", "я пыталась"),
        ("Я старался", "Я старалась"), ("я старался", "я старалась"),
        ("Я боялся", "Я боялась"), ("я боялся", "я боялась"),
        ("Я надеялся", "Я надеялась"), ("я надеялся", "я надеялась"),
        ("Я решил", "Я решила"), ("я решил", "я решила"),
        ("Я забыл", "Я забыла"), ("я забыл", "я забыла"),
        ("Я потерял", "Я потеряла"), ("я потерял", "я потеряла"),
        ("Я чувствовал", "Я чувствовала"), ("я чувствовал", "я чувствовала"),
        ("Я любил", "Я любила"), ("я любил", "я любила"),
        ("Я верил", "Я верила"), ("я верил", "я верила"),
        ("Я обещал", "Я обещала"), ("я обещал", "я обещала"),
        ("Я просил", "Я просила"), ("я просил", "я просила"),
        ("Я занят", "Я занята"), ("я занят", "я занята"),
        ("Я согласен", "Я согласна"), ("я согласен", "я согласна"),
        ("Я виноват", "Я виновата"), ("я виноват", "я виновата"),
        ("Я благодарен", "Я благодарна"), ("я благодарен", "я благодарна"),
        ("Я прав.", "Я права."), ("Я прав,", "Я права,"), ("Я прав!", "Я права!"),
        ("Я мокрый", "Я мокрая"), ("я мокрый", "я мокрая"),
        ("Я голый", "Я голая"), ("я голый", "я голая"),
        ("Я не был", "Я не была"), ("я не был", "я не была"),
        ("Я не знал", "Я не знала"), ("я не знал", "я не знала"),
        ("Я не хотел", "Я не хотела"), ("я не хотел", "я не хотела"),
        ("Я не думал", "Я не думала"), ("я не думал", "я не думала"),
        ("Я не делал", "Я не делала"), ("я не делал", "я не делала"),
        ("Я не видел", "Я не видела"), ("я не видел", "я не видела"),
        ("Я не уверен", "Я не уверена"), ("я не уверен", "я не уверена"),
        ("Я не готов", "Я не готова"), ("я не готов", "я не готова"),
        ("Я не должен", "Я не должна"), ("я не должен", "я не должна"),
        ("Я не мог", "Я не могла"), ("я не мог", "я не могла"),
        ("Я смог", "Я смогла"), ("я смог", "я смогла"),
        ("Я просто хотел", "Я просто хотела"), ("я просто хотел", "я просто хотела"),
        ("Я просто пошутил", "Я просто пошутила"), ("я просто пошутил", "я просто пошутила"),
        ("Я уже был", "Я уже была"), ("я уже был", "я уже была"),
        ("Я так устал", "Я так устала"), ("я так устал", "я так устала"),
        ("Я очень рад", "Я очень рада"), ("я очень рад", "я очень рада"),
        ("Я почти кончил", "Я почти кончила"), ("я почти кончил", "я почти кончила"),
        ("Я так близок", "Я так близка"), ("я так близок", "я так близка"),
        ("Я близок ", "Я близка "), ("я близок ", "я близка "),
        ("Я спал", "Я спала"), ("я спал", "я спала"),
        ("Я лежал", "Я лежала"), ("я лежал", "я лежала"),
        ("Я сидел", "Я сидела"), ("я сидел", "я сидела"),
        ("Я стоял", "Я стояла"), ("я стоял", "я стояла"),
        ("Я смотрел", "Я смотрела"), ("я смотрел", "я смотрела"),
        ("Я слушал", "Я слушала"), ("я слушал", "я слушала"),
        ("Я говорил", "Я говорила"), ("я говорил", "я говорила"),
        ("Я спросил", "Я спросила"), ("я спросил", "я спросила"),
        ("Я ответил", "Я ответила"), ("я ответил", "я ответила"),
        ("Я заметил", "Я заметила"), ("я заметил", "я заметила"),
        ("Я встретил", "Я встретила"), ("я встретил", "я встретила"),
        ("Я взял", "Я взяла"), ("я взял", "я взяла"),
        ("Я дал", "Я дала"), ("я дал", "я дала"),
        ("Я начал", "Я начала"), ("я начал", "я начала"),
        ("Я закончил", "Я закончила"), ("я закончил", "я закончила"),
        ("Я вернулся", "Я вернулась"), ("я вернулся", "я вернулась"),
        ("Я проснулся", "Я проснулась"), ("я проснулся", "я проснулась"),
        ("Я оделся", "Я оделась"), ("я оделся", "я оделась"),
        ("Я разделся", "Я разделась"), ("я разделся", "я разделась"),
        ("Я ошибся", "Я ошиблась"), ("я ошибся", "я ошиблась"),
        ("Я испугался", "Я испугалась"), ("я испугался", "я испугалась"),
        ("Я согласился", "Я согласилась"), ("я согласился", "я согласилась"),
        ("Я отказался", "Я отказалась"), ("я отказался", "я отказалась"),
        ("Я влюбился", "Я влюбилась"), ("я влюбился", "я влюбилась"),
        ("Я напился", "Я напилась"), ("я напился", "я напилась"),
        ("Я голоден", "Я голодна"), ("я голоден", "я голодна"),
        ("Я стонал", "Я стонала"), ("я стонал", "я стонала"),
        ("Я дрожал", "Я дрожала"), ("я дрожал", "я дрожала"),
        ("Я сосал", "Я сосала"), ("я сосал", "я сосала"),
        ("Я сам ", "Я сама "), ("я сам ", "я сама "),
    ];
    let mut out = text.to_string();
    for &(from, to) in PAIRS {
        if out.contains(from) {
            let mut res = String::with_capacity(out.len() + 8);
            let mut rest = out.as_str();
            while let Some(idx) = rest.find(from) {
                res.push_str(&rest[..idx]);
                let after = &rest[idx + from.len()..];
                let next_is_cyr = after.chars().next().map(is_cyrillic_char).unwrap_or(false);
                if next_is_cyr && !from.ends_with(' ') && !from.ends_with('.') && !from.ends_with(',') && !from.ends_with('!') {
                    res.push_str(from);
                } else {
                    res.push_str(to);
                }
                rest = after;
            }
            res.push_str(rest);
            out = res;
        }
    }
    out
}

fn has_plural_or_formal_en(orig: &str) -> bool {
    let low = orig.to_ascii_lowercase();
    for w in [
        "guys", "everyone", "everybody", "ladies", "gentlemen", "folks", "people", "boys",
        "girls", "kids", "students", "team", "bitches", "sluts", "losers", "idiots",
        "sir", "ma'am", "madam", "professor", "officer", "detective", "judge", "dean",
        "principal", "doctor", "y'all", "ya'll",
    ] {
        if contains_en_word(&low, w) {
            return true;
        }
    }
    for ph in [
        "you two", "you both", "you three", "you all", "all of you",
        "alright class", "listen class", "good morning class", "hello class",
        "mr.", "mrs.", "ms.", "dr.", "your honor",
    ] {
        if low.contains(ph) {
            return true;
        }
    }
    false
}

fn fix_dialogue_ty(orig: &str, text: &str) -> String {
    if has_plural_or_formal_en(orig) {
        return text.to_string();
    }
    const PAIRS: &[(&str, &str)] = &[
        ("Не останавливайтесь", "Не останавливайся"),
        ("не останавливайтесь", "не останавливайся"),
        ("Поцелуйте меня", "Поцелуй меня"),
        ("поцелуйте меня", "поцелуй меня"),
        ("Трахните меня", "Трахни меня"),
        ("трахните меня", "трахни меня"),
        ("Я вас люблю", "Я тебя люблю"),
        ("я вас люблю", "я тебя люблю"),
        ("Я вас хочу", "Я тебя хочу"),
        ("я вас хочу", "я тебя хочу"),
        ("Возьмите меня", "Возьми меня"),
        ("возьмите меня", "возьми меня"),
        ("Не трогайте меня", "Не трогай меня"),
        ("не трогайте меня", "не трогай меня"),
        ("Вы шутите", "Ты шутишь"),
        ("вы шутите", "ты шутишь"),
        ("Вы уверены", "Ты уверен"),
        ("вы уверены", "ты уверен"),
        ("Вы в порядке", "Ты в порядке"),
        ("вы в порядке", "ты в порядке"),
        ("Вы издеваетесь", "Ты издеваешься"),
        ("вы издеваетесь", "ты издеваешься"),
        ("Вы серьёзно", "Ты серьёзно"),
        ("вы серьёзно", "ты серьёзно"),
        ("Вы с ума сошли", "Ты с ума сошёл"),
        ("вы с ума сошли", "ты с ума сошёл"),
        ("Перестаньте ", "Перестань "),
        ("перестаньте ", "перестань "),
        ("Прекратите ", "Прекрати "),
        ("прекратите ", "прекрати "),
        ("Послушайте,", "Послушай,"),
        ("послушайте,", "послушай,"),
        ("Подождите", "Подожди"),
        ("подождите", "подожди"),
        ("Успокойтесь", "Успокойся"),
        ("успокойтесь", "успокойся"),
        ("Расслабьтесь", "Расслабься"),
        ("расслабьтесь", "расслабься"),
        ("Не волнуйтесь", "Не волнуйся"),
        ("не волнуйтесь", "не волнуйся"),
        ("Не переживайте", "Не переживай"),
        ("не переживайте", "не переживай"),
        ("Не пугайтесь", "Не пугайся"),
        ("не пугайтесь", "не пугайся"),
        ("Не стесняйтесь", "Не стесняйся"),
        ("не стесняйтесь", "не стесняйся"),
        ("Не теряйте ", "Не теряй "),
        ("не теряйте ", "не теряй "),
        ("рискните!", "рискни!"),
        ("Рискните!", "Рискни!"),
        ("воспользуйтесь своим шансом", "используй свой шанс"),
        ("используйте свой шанс", "используй свой шанс"),
        ("и говорите ", "и говори "),
        ("и обсудите ", "и обсуди "),
        ("Поговорите с ", "Поговори с "),
        ("поговорите с ", "поговори с "),
        ("Давайте по-быстрому", "Давай по-быстрому"),
        ("давайте по-быстрому", "давай по-быстрому"),
        ("Давайте закончим", "Давай закругляться"),
        ("давайте закончим", "давай закругляться"),
        ("Давайте отложим", "Давай отложим"),
        ("давайте отложим", "давай отложим"),
        ("Давайте перенесём", "Давай перенесём"),
        ("давайте перенесём", "давай перенесём"),
        ("Давайте уйдём", "Давай уйдём"),
        ("давайте уйдём", "давай уйдём"),
        ("Давайте попробуем", "Давай попробуем"),
        ("давайте попробуем", "давай попробуем"),
        ("Вам знакомо это имя", "Тебе знакомо это имя"),
        ("О чём вы думаете", "О чём ты думаешь"),
        ("о чём вы думаете", "о чём ты думаешь"),
        ("Что вы делаете", "Что ты делаешь"),
        ("что вы делаете", "что ты делаешь"),
        ("делайте всё, что хотите", "делай всё, что хочешь"),
    ];
    let mut s = text.to_string();
    for &(from, to) in PAIRS {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }
    let has_ty = s
        .split(|c: char| !is_cyrillic_char(c))
        .any(|w| {
            matches!(
                w.to_lowercase().as_str(),
                "ты" | "тебя" | "тебе" | "тобой" | "тобою" | "твой" | "твоя" | "твоё" | "твое"
                    | "твои" | "твоего" | "твоей" | "твоему" | "твою" | "твоим" | "твоих" | "твоими"
            )
        });
    if has_ty {
        let orig_low = orig.to_ascii_lowercase();
        let collective = ["your team", "your group", "your club", "your gang", "your squad", "your family", "your parents", "your company"]
            .iter()
            .any(|p| orig_low.contains(p));
        if !collective {
            for &(from, to) in &[
                ("ваш", "твой"),
                ("ваша", "твоя"),
                ("ваше", "твоё"),
                ("ваши", "твои"),
                ("вашего", "твоего"),
                ("вашей", "твоей"),
                ("вашему", "твоему"),
                ("вашу", "твою"),
                ("вашим", "твоим"),
                ("ваших", "твоих"),
                ("вашими", "твоими"),
            ] {
                if s.to_lowercase().contains(from) {
                    s = replace_ru_word(&s, from, to);
                }
            }
        }
    }
    s
}

fn fix_menu_choice(orig: &str, text: &str) -> String {
    let ot = orig.trim();
    if ot.starts_with('"') || ot.starts_with('\'') {
        return text.to_string();
    }
    const LEADS: &[(&str, &str)] = &[
        ("Поговорите ", "Поговорить "),
        ("Поцелуйте ", "Поцеловать "),
        ("Посмотрите ", "Посмотреть "),
        ("Спросите ", "Спросить "),
        ("Скажите ", "Сказать "),
        ("Возьмите ", "Взять "),
        ("Откройте ", "Открыть "),
        ("Закройте ", "Закрыть "),
        ("Подойдите ", "Подойти "),
        ("Уйдите ", "Уйти "),
        ("Останьтесь ", "Остаться "),
        ("Попробуйте ", "Попробовать "),
        ("Помогите ", "Помочь "),
        ("Расскажите ", "Рассказать "),
        ("Покажите ", "Показать "),
        ("Дайте ", "Дать "),
        ("Идите ", "Пойти "),
        ("Следуйте ", "Проследовать "),
        ("Проверьте ", "Проверить "),
        ("Выберите ", "Выбрать "),
        ("Остановитесь", "Остановиться"),
        ("Согласитесь", "Согласиться"),
        ("Откажитесь", "Отказаться"),
        ("Обнимите ", "Обнять "),
        ("Прикоснитесь ", "Прикоснуться "),
        ("Снимите ", "Снять "),
        ("Вставьте ", "Вставить "),
        ("Лижите ", "Вылизать "),
        ("Вылижите ", "Вылизать "),
        ("Пососите ", "Пососать "),
        ("Трахните ", "Трахнуть "),
        ("Шлёпните ", "Шлёпнуть "),
        ("Отшлёпайте ", "Отшлёпать "),
        ("Придушите ", "Придушить "),
        ("Кончите ", "Кончить "),
        ("Вытащите ", "Вытащить "),
        ("Продолжайте ", "Продолжить "),
        ("Переверните ", "Перевернуть "),
        ("Толкните ", "Толкнуть "),
        ("Прижмите ", "Прижать "),
        ("Разденьте ", "Раздеть "),
        ("Раздевайтесь", "Раздеться"),
        ("Наденьте ", "Надеть "),
        ("Позвоните ", "Позвонить "),
        ("Напишите ", "Написать "),
        ("Отправьте ", "Отправить "),
        ("Пригласите ", "Пригласить "),
        ("Извинитесь", "Извиниться"),
        ("Признайтесь", "Признаться"),
        ("Соврите", "Соврать"),
        ("Улыбнитесь", "Улыбнуться"),
        ("Подмигните", "Подмигнуть"),
    ];
    for &(from, to) in LEADS {
        if let Some(rest) = text.strip_prefix(from) {
            return format!("{to}{rest}");
        }
    }
    text.to_string()
}

fn translation_is_suspect(orig: &str, tr: &str) -> bool {
    let t = tr.trim();
    if t.is_empty() || t.contains('⟦') || t.contains('⟧') {
        return true;
    }
    if orig.matches('{').count() != t.matches('{').count()
        || orig.matches('}').count() != t.matches('}').count()
        || orig.matches('[').count() != t.matches('[').count()
        || orig.matches(']').count() != t.matches(']').count()
    {
        return true;
    }
    let mut en_run = 0usize;
    let mut in_tag = false;
    let mut word = String::new();
    for c in t.chars() {
        if c == '{' || c == '[' {
            in_tag = true;
            word.clear();
            continue;
        }
        if in_tag {
            if c == '}' || c == ']' {
                in_tag = false;
            }
            continue;
        }
        if c.is_ascii_alphabetic() {
            word.push(c);
        } else {
            if word.len() >= 3 {
                en_run += 1;
                if en_run >= 5 {
                    return true;
                }
            } else if is_cyrillic_char(c) {
                en_run = 0;
            }
            word.clear();
        }
    }
    if word.len() >= 3 && en_run + 1 >= 5 {
        return true;
    }
    false
}

fn match_case(orig: &str, ru: &str) -> String {
    let trimmed = orig.trim();
    if trimmed.is_empty() || ru.is_empty() {
        return ru.to_string();
    }
    let alpha: Vec<char> = trimmed.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    if !alpha.is_empty() && alpha.iter().all(|c| c.is_ascii_uppercase()) && alpha.len() >= 2 {
        return ru.to_uppercase();
    }
    if alpha.first().map(|c| c.is_ascii_uppercase()).unwrap_or(false) {
        let mut chs = ru.chars();
        if let Some(first) = chs.next() {
            let mut out = String::with_capacity(ru.len() + 2);
            for up in first.to_uppercase() {
                out.push(up);
            }
            out.push_str(chs.as_str());
            return out;
        }
    }
    ru.to_string()
}

fn builtin_ui_lookup(s: &str) -> Option<&'static str> {
    match s.trim() {
        "Back" => Some("Назад"),
        "History" => Some("История"),
        "Skip" => Some("Пропуск"),
        "Skipping" => Some("Пропуск"),
        "Auto" => Some("Авто"),
        "Save" => Some("Сохранить"),
        "Q.Save" => Some("Б.Сохр"),
        "Q.Load" => Some("Б.Загр"),
        "Prefs" => Some("Настройки"),
        "Preferences" => Some("Настройки"),
        "Options" => Some("Настройки"),
        "Settings" => Some("Настройки"),
        "Load" => Some("Загрузить"),
        "Start" => Some("Начать"),
        "New Game" => Some("Новая игра"),
        "Continue" => Some("Продолжить"),
        "Main Menu" => Some("Главное меню"),
        "Return" => Some("Назад"),
        "Gallery" => Some("Галерея"),
        "Music" => Some("Музыка"),
        "Music Room" => Some("Музыка"),
        "Replay" => Some("Повтор"),
        "End Replay" => Some("Завершить повтор"),
        "Extras" => Some("Дополнительно"),
        "Credits" => Some("Титры"),
        "Help" => Some("Помощь"),
        "About" => Some("Об игре"),
        "Quit" => Some("Выход"),
        "Exit" => Some("Выход"),
        "Yes" => Some("Да"),
        "No" => Some("Нет"),
        "Cancel" => Some("Отмена"),
        "Confirm" => Some("Подтвердить"),
        "Close" => Some("Закрыть"),
        "Apply" => Some("Применить"),
        "Reset" => Some("Сбросить"),
        "Default" => Some("По умолчанию"),
        "Defaults" => Some("По умолчанию"),
        "On" => Some("Вкл."),
        "Off" => Some("Выкл."),
        "Enabled" => Some("Включено"),
        "Disabled" => Some("Отключено"),
        "Disable" => Some("Отключить"),
        "Empty Slot" => Some("Пустой слот"),
        "empty slot" => Some("пустой слот"),
        "Download Sync" => Some("Скачать из облака"),
        "Upload Sync" => Some("Загрузить в облако"),
        "Automatic saves" => Some("Автосохранения"),
        "Auto saves" => Some("Автосохранения"),
        "Quick saves" => Some("Быстрые сохранения"),
        "Page {}" => Some("Страница {}"),
        "Display" => Some("Экран"),
        "Window" => Some("В окне"),
        "Fullscreen" => Some("Полный экран"),
        "Rollback Side" => Some("Сторона отката"),
        "Left" => Some("Слева"),
        "Right" => Some("Справа"),
        "Unseen Text" => Some("Непрочитанный текст"),
        "After Choices" => Some("После выборов"),
        "Transitions" => Some("Переходы"),
        "Text Speed" => Some("Скорость текста"),
        "Auto-Forward Time" => Some("Авточтение"),
        "Music Volume" => Some("Громкость музыки"),
        "Sound Volume" => Some("Громкость звуков"),
        "Voice Volume" => Some("Громкость голоса"),
        "Test" => Some("Тест"),
        "Mute All" => Some("Без звука"),
        "Mute" => Some("Без звука"),
        "Unmute" => Some("Вкл. звук"),
        "Language" => Some("Язык"),
        "Accessibility" => Some("Спецвозможности"),
        "Self-Voicing" => Some("Озвучка текста"),
        "Clipboard Voicing" => Some("Озвучка буфера"),
        "Debug Voicing" => Some("Отладка озвучки"),
        "Font Override" => Some("Замена шрифта"),
        "Text Size Scaling" => Some("Размер текста"),
        "Line Spacing Scaling" => Some("Межстрочный интервал"),
        "Audio when minimized" => Some("Звук в свёрнутом окне"),
        "Audio when unfocused" => Some("Звук в фоне"),
        "Keyboard" => Some("Клавиатура"),
        "Mouse" => Some("Мышь"),
        "Gamepad" => Some("Геймпад"),
        "Calibrate" => Some("Калибровка"),
        "Enter" => Some("Enter"),
        "Space" => Some("Пробел"),
        "Arrow Keys" => Some("Стрелки"),
        "Escape" => Some("Escape"),
        "Ctrl" => Some("Ctrl"),
        "Tab" => Some("Tab"),
        "Page Up" => Some("Page Up"),
        "Page Down" => Some("Page Down"),
        "Left Click" => Some("Левая кнопка мыши"),
        "Middle Click" => Some("Средняя кнопка мыши"),
        "Right Click" => Some("Правая кнопка мыши"),
        "Mouse Wheel Up" => Some("Колесо мыши вверх"),
        "Mouse Wheel Down" => Some("Колесо мыши вниз"),
        "Right Trigger\nA/Bottom Button" => Some("Правый триггер\nA / Нижняя кнопка"),
        "Left Trigger\nLeft Shoulder" => Some("Левый триггер\nЛевый бампер"),
        "Right Shoulder" => Some("Правый бампер"),
        "D-Pad, Sticks" => Some("Крестовина, стики"),
        "Start, Guide" => Some("Start, Guide"),
        "Y/Top Button" => Some("Y / Верхняя кнопка"),
        "Advances dialogue and activates the interface." => Some("Листает диалог и активирует интерфейс."),
        "Advances dialogue without selecting choices." => Some("Листает диалог без выбора вариантов."),
        "Navigate the interface." => Some("Навигация по интерфейсу."),
        "Accesses the game menu." => Some("Открывает игровое меню."),
        "Skips dialogue while held down." => Some("Пропускает диалог при удержании."),
        "Toggles dialogue skipping." => Some("Включает/выключает пропуск диалогов."),
        "Rolls back to earlier dialogue." => Some("Откат к предыдущему диалогу."),
        "Rolls forward to later dialogue." => Some("Переход вперёд к более позднему диалогу."),
        "Hides the user interface." => Some("Скрывает интерфейс."),
        "Takes a screenshot." => Some("Делает скриншот."),
        "Toggles assistive {a=https://www.renpy.org/l/voicing}self-voicing{/a}." => Some("Включает/выключает {a=https://www.renpy.org/l/voicing}озвучку текста{/a}."),
        "Opens the accessibility menu." => Some("Открывает меню спецвозможностей."),
        "The dialogue history is empty." => Some("История диалогов пуста."),
        "Are you sure?" => Some("Вы уверены?"),
        "Are you sure you want to quit?" => Some("Вы уверены, что хотите выйти?"),
        "Are you sure you want to overwrite your save?" => Some("Перезаписать сохранение?"),
        "Are you sure you want to delete this save?" => Some("Удалить это сохранение?"),
        "Loading will lose unsaved progress.\nAre you sure you want to do this?" => Some("Несохранённый прогресс будет потерян.\nПродолжить загрузку?"),
        "Are you sure you want to return to the main menu?\nThis will lose unsaved progress." => Some("Вернуться в главное меню?\nНесохранённый прогресс будет потерян."),
        "Are you sure you want to end the replay?" => Some("Завершить повтор?"),
        "Are you sure you want to begin skipping?" => Some("Начать пропуск?"),
        "Are you sure you want to skip to the next choice?" => Some("Пропустить до следующего выбора?"),
        "Are you sure you want to skip unseen dialogue to the next choice?" => Some("Пропустить непрочитанный диалог до следующего выбора?"),
        "Saved." => Some("Сохранено."),
        "Quick save complete." => Some("Быстрое сохранение выполнено."),
        "Cannot save." => Some("Невозможно сохранить."),
        "Cannot quick save." => Some("Невозможно сделать быстрое сохранение."),
        "Saving..." => Some("Сохранение..."),
        "Syncing..." => Some("Синхронизация..."),
        "Synchronization complete." => Some("Синхронизация завершена."),
        _ => None,
    }
}

fn base_dict_lookup(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 28 || trimmed.contains(' ') {
        return None;
    }
    let clean = trimmed.trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | ':' | ';'));
    if clean.is_empty() {
        return None;
    }
    let dict = base_dict();
    let lower = clean.to_ascii_lowercase();
    let hit = dict.get(lower.as_str()).copied()?;
    let cased = match_case(clean, hit);
    if clean == trimmed {
        Some(cased)
    } else {
        Some(trimmed.replacen(clean, &cased, 1))
    }
}

fn is_cyrillic_char(c: char) -> bool {
    ('\u{0400}'..='\u{04FF}').contains(&c)
}

fn replace_ru_word(text: &str, from: &str, to: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = from.chars().collect();
    let nlen = needle.len();
    let len = chars.len();
    if nlen == 0 || len < nlen {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_tag = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '{' || chars[i] == '[' {
            in_tag = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_tag {
            if chars[i] == '}' || chars[i] == ']' {
                in_tag = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = i == 0 || !is_cyrillic_char(chars[i - 1]);
            let next_ok = i + nlen == len || !is_cyrillic_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_lowercase().next() != needle[k].to_lowercase().next() {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    let cap = chars[i].is_uppercase();
                    if cap {
                        let mut tc = to.chars();
                        if let Some(f) = tc.next() {
                            for up in f.to_uppercase() {
                                out.push(up);
                            }
                            out.push_str(tc.as_str());
                        }
                    } else {
                        out.push_str(to);
                    }
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

fn contains_en_word(haystack_lower: &str, word: &str) -> bool {
    let bytes = haystack_lower.as_bytes();
    let wb = word.as_bytes();
    if wb.is_empty() || bytes.len() < wb.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(word) {
        let idx = start + pos;
        let prev_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
        let end = idx + wb.len();
        let next_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if prev_ok && next_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

fn postprocess_ru(orig: &str, tr: &str, colloquial: bool) -> String {
    let mut s = tr.trim().to_string();
    if s.is_empty() {
        return s;
    }
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    for (bad, good) in [
        (" ,", ","),
        (" .", "."),
        (" !", "!"),
        (" ?", "?"),
        (" :", ":"),
        (" ;", ";"),
        (" . . .", "..."),
        (" -- ", " — "),
        (" - ", " — "),
    ] {
        if s.contains(bad) {
            s = s.replace(bad, good);
        }
    }

    const YO_RULES: &[(&str, &str)] = &[
        ("еще", "ещё"),
        ("черт", "чёрт"),
        ("чертов", "чёртов"),
        ("чертова", "чёртова"),
        ("чертово", "чёртово"),
        ("чертовы", "чёртовы"),
        ("пошел", "пошёл"),
        ("пришел", "пришёл"),
        ("ушел", "ушёл"),
        ("нашел", "нашёл"),
        ("прошел", "прошёл"),
        ("дошел", "дошёл"),
        ("зашел", "зашёл"),
        ("отошел", "отошёл"),
        ("идет", "идёт"),
        ("идешь", "идёшь"),
        ("берет", "берёт"),
        ("берешь", "берёшь"),
        ("живет", "живёт"),
        ("живешь", "живёшь"),
        ("зовет", "зовёт"),
        ("зовешь", "зовёшь"),
        ("ждет", "ждёт"),
        ("ждешь", "ждёшь"),
        ("врет", "врёт"),
        ("врешь", "врёшь"),
        ("пойдет", "пойдёт"),
        ("придет", "придёт"),
        ("уйдет", "уйдёт"),
        ("найдет", "найдёт"),
        ("возьмет", "возьмёт"),
        ("возьмешь", "возьмёшь"),
        ("поймет", "поймёт"),
        ("поймешь", "поймёшь"),
        ("вернется", "вернётся"),
        ("вернешься", "вернёшься"),
        ("начнется", "начнётся"),
        ("произойдет", "произойдёт"),
        ("теплый", "тёплый"),
        ("темный", "тёмный"),
        ("зеленый", "зелёный"),
        ("желтый", "жёлтый"),
        ("черный", "чёрный"),
        ("серьезно", "серьёзно"),
        ("серьезный", "серьёзный"),
        ("надежный", "надёжный"),
        ("легкий", "лёгкий"),
        ("тяжелый", "тяжёлый"),
        ("веселый", "весёлый"),
        ("дешевый", "дешёвый"),
        ("причем", "причём"),
        ("ебаный", "ёбаный"),
        ("ебаная", "ёбаная"),
        ("ебаное", "ёбаное"),
        ("ебаные", "ёбаные"),
        ("долбоеб", "долбоёб"),
        ("уебок", "уёбок"),
        ("вперед", "вперёд"),
        ("принес", "принёс"),
        ("унес", "унёс"),
        ("понес", "понёс"),
        ("привез", "привёз"),
        ("увез", "увёз"),
        ("повез", "повёз"),
        ("повезет", "повезёт"),
        ("проведет", "проведёт"),
        ("приведет", "приведёт"),
        ("уведет", "уведёт"),
        ("заведет", "заведёт"),
        ("перейдет", "перейдёт"),
        ("подойдет", "подойдёт"),
        ("отойдет", "отойдёт"),
        ("обойдется", "обойдётся"),
        ("придется", "придётся"),
        ("найдется", "найдётся"),
        ("разберемся", "разберёмся"),
        ("разберешься", "разберёшься"),
        ("разберется", "разберётся"),
        ("соберемся", "соберёмся"),
        ("живем", "живём"),
        ("идем", "идём"),
        ("пойдем", "пойдём"),
        ("возьмем", "возьмём"),
        ("начнем", "начнём"),
        ("вернемся", "вернёмся"),
        ("ждем", "ждём"),
        ("пьем", "пьём"),
        ("даем", "даём"),
        ("встаем", "встаём"),
        ("ребенок", "ребёнок"),
        ("щеку", "щёку"),
        ("свое", "своё"),
        ("мое", "моё"),
        ("твое", "твоё"),
        ("нее", "неё"),
        ("ее", "её"),
        ("вдвоем", "вдвоём"),
        ("втроем", "втроём"),
        ("удивлен", "удивлён"),
        ("влюблен", "влюблён"),
        ("смущен", "смущён"),
        ("возбужден", "возбуждён"),
        ("разозлен", "разозлён"),
        ("оскорблен", "оскорблён"),
        ("поражен", "поражён"),
        ("потрясен", "потрясён"),
        ("напряжен", "напряжён"),
        ("привлечен", "привлечён"),
        ("пощечина", "пощёчина"),
        ("намек", "намёк"),
        ("прием", "приём"),
        ("подъем", "подъём"),
        ("объем", "объём"),
        ("отчет", "отчёт"),
        ("счет", "счёт"),
        ("учет", "учёт"),
        ("зачет", "зачёт"),
        ("полет", "полёт"),
        ("учеба", "учёба"),
        ("ученый", "учёный"),
        ("шепот", "шёпот"),
        ("шепотом", "шёпотом"),
        ("жесткий", "жёсткий"),
        ("жестко", "жёстко"),
        ("четкий", "чёткий"),
        ("четко", "чётко"),
    ];
    for &(from, to) in YO_RULES {
        if s.to_lowercase().contains(from) {
            s = replace_ru_word(&s, from, to);
        }
    }

    if colloquial {
        const CALQUES: &[(&str, &str)] = &[
            ("Что вверх", "Как дела"),
            ("что вверх", "как дела"),
            ("Мой плохой", "Мой косяк"),
            ("мой плохой", "мой косяк"),
            ("Нет проблем", "Без проблем"),
            ("нет проблем", "без проблем"),
            ("О боже мой", "Боже мой"),
            ("о боже мой", "боже мой"),
            ("Держи своих лошадей", "Притормози"),
            ("держи своих лошадей", "притормози"),
            ("Ты шутишь надо мной", "Ты прикалываешься"),
            ("ты шутишь надо мной", "ты прикалываешься"),
            ("Вы шутите надо мной", "Вы прикалываетесь"),
            ("Расслабься, чувак", "Не парься, чувак"),
            ("Позволь мне", "Дай мне"),
            ("позволь мне", "дай мне"),
            ("Не могу поверить в это", "Не могу в это поверить"),
            ("Увидимся позже", "Ещё увидимся"),
            ("увидимся позже", "ещё увидимся"),
            ("сетчатые чулки", "чулки в сеточку"),
            ("Сетчатые чулки", "Чулки в сеточку"),
            ("утренняя эрекция", "утренний стояк"),
            ("утреннюю эрекцию", "утренний стояк"),
            ("утренней эрекции", "утреннего стояка"),
            ("Святое дерьмо", "Охуеть"),
            ("святое дерьмо", "охуеть"),
            ("Хороший. Пойдём.", "Отлично. Пойдём."),
            ("Хороший. Давай", "Отлично. Давай"),
            ("Сделайте мне одолжение", "Сделай мне одолжение"),
        ];
        for &(bad, good) in CALQUES {
            if s.contains(bad) {
                s = s.replace(bad, good);
            }
        }
        let orig_low_calq = orig.to_ascii_lowercase();
        if orig_low_calq.contains("lost it") {
            s = s.replace("не совсем его потерял", "не совсем спятил");
            s = s.replace("ещё не потерял его", "ещё не сошёл с ума");
            s = s.replace("не потерял его", "не сошёл с ума");
        }
        let orig_trim = orig.trim();
        for &(en_end, ru_bad, ru_good) in &[
            ("Move.", " Двигаться.", " Шевелись."),
            ("Move!", " Двигаться!", " Шевелись!"),
            ("Move it.", " Двигаться.", " Шевелись."),
            ("Move it!", " Двигаться!", " Шевелись!"),
            ("Stop.", " Остановиться.", " Стой."),
            ("Stop!", " Остановиться!", " Стой!"),
            ("Wait.", " Ждать.", " Подожди."),
            ("Wait!", " Ждать!", " Подожди!"),
            ("Look.", " Смотреть.", " Смотри."),
            ("Look!", " Смотреть!", " Смотри!"),
            ("Listen.", " Слушать.", " Слушай."),
            ("Listen!", " Слушать!", " Слушай!"),
            ("Run.", " Бежать.", " Беги."),
            ("Run!", " Бежать!", " Беги!"),
            ("Stay.", " Остаться.", " Останься."),
            ("Stay!", " Остаться!", " Останься!"),
            ("Jump.", " Прыгать.", " Прыгай."),
            ("Jump!", " Прыгать!", " Прыгай!"),
            ("Shoot.", " Стрелять.", " Стреляй."),
            ("Shoot!", " Стрелять!", " Стреляй!"),
            ("Smile.", " Улыбаться.", " Улыбнись."),
            ("Smile!", " Улыбаться!", " Улыбнись!"),
        ] {
            if orig_trim.ends_with(en_end) && s.ends_with(ru_bad) {
                let cut = s.len() - ru_bad.len();
                s = format!("{}{}", &s[..cut], ru_good);
            }
        }

        let en_low = orig.to_ascii_lowercase();
        if contains_en_word(&en_low, "fucking") || contains_en_word(&en_low, "motherfucking") {
            for &(from, to) in &[
                ("чёртов", "ёбаный"),
                ("чёртова", "ёбаная"),
                ("чёртово", "ёбаное"),
                ("чёртовы", "ёбаные"),
                ("грёбаный", "ёбаный"),
                ("грёбаная", "ёбаная"),
                ("грёбаное", "ёбаное"),
                ("грёбаные", "ёбаные"),
                ("проклятый", "ёбаный"),
                ("проклятая", "ёбаная"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "bullshit") || contains_en_word(&en_low, "horseshit") {
            for &from in &["чушь", "ерунда", "чепуха", "фигня", "бред"] {
                s = replace_ru_word(&s, from, "хуйня");
            }
        }
        if contains_en_word(&en_low, "shit") {
            for &from in &["блин", "фигня"] {
                s = replace_ru_word(&s, from, "дерьмо");
            }
        }
        if contains_en_word(&en_low, "fuck") {
            s = s.replace("Чёрт побери", "Блядь").replace("чёрт побери", "блядь");
            s = replace_ru_word(&s, "блин", "блядь");
        }
        if contains_en_word(&en_low, "asshole") || contains_en_word(&en_low, "dickhead") {
            for &from in &["придурок", "козёл", "козел", "задница"] {
                s = replace_ru_word(&s, from, "мудак");
            }
        }
        if contains_en_word(&en_low, "dumbass") || contains_en_word(&en_low, "dipshit") {
            for &from in &["придурок", "тупица", "идиот"] {
                s = replace_ru_word(&s, from, "долбоёб");
            }
        }
        if contains_en_word(&en_low, "motherfucker") {
            s = s.replace("Сукин сын", "Уёбок").replace("сукин сын", "уёбок");
            for &from in &["ублюдок", "мерзавец", "подонок"] {
                s = replace_ru_word(&s, from, "уёбок");
            }
        }
        if contains_en_word(&en_low, "cock") || contains_en_word(&en_low, "cocks") {
            for &(from, to) in &[
                ("петух", "член"),
                ("петуха", "члена"),
                ("петуху", "члену"),
                ("петухом", "членом"),
                ("петухе", "члене"),
                ("петухи", "члены"),
                ("петухов", "членов"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "pussy") || contains_en_word(&en_low, "pussies") {
            for &(from, to) in &[
                ("кошка", "киска"),
                ("кошку", "киску"),
                ("кошки", "киски"),
                ("кошке", "киске"),
                ("кошкой", "киской"),
                ("кошечка", "киска"),
                ("кошечку", "киску"),
                ("кошечки", "киски"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "tits")
            || contains_en_word(&en_low, "titties")
            || contains_en_word(&en_low, "boobs")
            || contains_en_word(&en_low, "boobies")
        {
            for &(from, to) in &[
                ("синицы", "сиськи"),
                ("синички", "сиськи"),
                ("синиц", "сисек"),
                ("синичек", "сисек"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "slut") || contains_en_word(&en_low, "whore") {
            for &(from, to) in &[
                ("распутница", "шлюха"),
                ("распутницу", "шлюху"),
                ("распутницы", "шлюхи"),
                ("неряха", "шлюха"),
                ("неряху", "шлюху"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "cowgirl") {
            for &(from, to) in &[
                ("пастушка", "наездница"),
                ("пастушкой", "наездницей"),
                ("пастушку", "наездницу"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if en_low.contains("doggystyle") || en_low.contains("doggy style") {
            s = s.replace("по-собачьи", "раком").replace("По-собачьи", "Раком");
        }
        if contains_en_word(&en_low, "creampie") {
            s = s
                .replace("кремовый пирог", "кончить внутрь")
                .replace("Кремовый пирог", "Кончить внутрь");
        }
        if contains_en_word(&en_low, "deepthroat") {
            s = s
                .replace("глубокое горло", "глубокая глотка")
                .replace("Глубокое горло", "Глубокая глотка");
        }
        if orig.contains("dick") && !orig.contains("Dick") {
            for &(from, to) in &[("дик", "член"), ("дика", "члена"), ("дику", "члену"), ("диком", "членом")] {
                s = replace_ru_word(&s, from, to);
            }
        }
    }

    let orig_first_upper = orig
        .trim_start_matches(|c: char| matches!(c, '"' | '\'' | '(' | ' ' | '\t'))
        .chars()
        .next()
        .map(|c| c.is_ascii_uppercase())
        .unwrap_or(false);
    if orig_first_upper {
        let mut chs = s.chars();
        if let Some(f) = chs.next() {
            if is_cyrillic_char(f) && f.is_lowercase() {
                let mut cap = String::with_capacity(s.len() + 2);
                for up in f.to_uppercase() {
                    cap.push(up);
                }
                cap.push_str(chs.as_str());
                s = cap;
            }
        }
    }
    s
}

fn job_key(game: &Path) -> String {
    game.to_string_lossy().to_lowercase()
}

fn renpy_tl_mod_body() -> String {
    RENPY_TL_MOD.replace("\r\n", "\n")
}

fn tm_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_memory.json"))
}

fn overrides_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_overrides.json"))
}

fn load_overrides(app: &AppHandle) -> HashMap<String, String> {
    overrides_path(app).as_deref().map(read_json_map).unwrap_or_default()
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_config.json"))
}

fn glossary_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_glossary.json"))
}

fn load_glossary(app: &AppHandle) -> Vec<GlossaryEntry> {
    glossary_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Vec<GlossaryEntry>>(&s).ok())
        .unwrap_or_default()
}

fn save_glossary(app: &AppHandle, entries: &[GlossaryEntry]) -> Result<usize, String> {
    let mut seen = HashSet::new();
    let mut clean = Vec::new();
    for e in entries {
        let src = e.src.trim().to_string();
        let dst = e.dst.trim().to_string();
        if src.is_empty() || dst.is_empty() {
            continue;
        }
        let key = src.to_lowercase();
        if seen.insert(key) {
            clean.push(GlossaryEntry { src, dst, auto: e.auto });
        }
    }
    let p = glossary_path(app).ok_or("Нет папки данных приложения")?;
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    std::fs::write(p, body).map_err(|e| e.to_string())?;
    Ok(clean.len())
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn glossary_exact_match<'a>(s: &str, glossary: &'a [GlossaryEntry]) -> Option<&'a str> {
    let trimmed = s.trim();
    for e in glossary {
        if e.src.eq_ignore_ascii_case(trimmed) {
            return Some(&e.dst);
        }
    }
    None
}

fn shield_glossary(shielded: &str, tokens: &mut Vec<String>, glossary: &[GlossaryEntry]) -> String {
    let mut sorted: Vec<&GlossaryEntry> = glossary.iter().filter(|e| !e.auto).collect();
    if sorted.is_empty() {
        return shielded.to_string();
    }
    sorted.sort_by(|a, b| b.src.chars().count().cmp(&a.src.chars().count()));
    let mut cur = shielded.to_string();
    for entry in sorted {
        let needle: Vec<char> = entry.src.chars().map(|c| c.to_ascii_lowercase()).collect();
        let nlen = needle.len();
        if nlen == 0 {
            continue;
        }
        let chars: Vec<char> = cur.chars().collect();
        let len = chars.len();
        if len < nlen {
            continue;
        }
        let mut out = String::with_capacity(cur.len());
        let mut i = 0;
        let mut in_token = false;
        let mut matched_any = false;
        while i < len {
            if chars[i] == '⟦' {
                in_token = true;
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if in_token {
                if chars[i] == '⟧' {
                    in_token = false;
                }
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if i + nlen <= len {
                let prev_ok = i == 0 || !is_word_char(chars[i - 1]);
                let next_ok = i + nlen == len || !is_word_char(chars[i + nlen]);
                if prev_ok && next_ok {
                    let mut eq = true;
                    for k in 0..nlen {
                        if chars[i + k].to_ascii_lowercase() != needle[k] {
                            eq = false;
                            break;
                        }
                    }
                    if eq {
                        let idx = tokens.len();
                        tokens.push(entry.dst.clone());
                        out.push_str(&format!("⟦{idx}⟧"));
                        i += nlen;
                        matched_any = true;
                        continue;
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        if matched_any {
            cur = out;
        }
    }
    cur
}

fn is_en_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '\''
}

fn capitalize_first(s: &str) -> String {
    let mut chs = s.chars();
    let Some(first) = chs.next() else {
        return String::new();
    };
    let mut out = String::with_capacity(s.len() + 2);
    for up in first.to_uppercase() {
        out.push(up);
    }
    out.push_str(chs.as_str());
    out
}

fn replace_en_phrase(text: &str, from: &str, to: &str) -> String {
    let needle: Vec<char> = from.chars().map(|c| c.to_ascii_lowercase()).collect();
    let nlen = needle.len();
    if nlen == 0 {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    if len < nlen {
        return text.to_string();
    }
    let check_prev = is_en_word_char(needle[0]);
    let check_next = is_en_word_char(needle[nlen - 1]);
    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    let mut in_token = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '⟦' {
            in_token = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_token {
            if chars[i] == '⟧' {
                in_token = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = !check_prev || i == 0 || !is_en_word_char(chars[i - 1]);
            let next_ok = !check_next || i + nlen == len || !is_en_word_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_ascii_lowercase() != needle[k] {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    if chars[i].is_ascii_uppercase() {
                        out.push_str(&capitalize_first(to));
                    } else {
                        out.push_str(to);
                    }
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

fn shield_en_phrase(text: &str, tokens: &mut Vec<String>, from: &str, ru_lower: &str) -> String {
    let needle: Vec<char> = from.chars().map(|c| c.to_ascii_lowercase()).collect();
    let nlen = needle.len();
    if nlen == 0 {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    if len < nlen {
        return text.to_string();
    }
    let check_prev = is_en_word_char(needle[0]);
    let check_next = is_en_word_char(needle[nlen - 1]);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_token = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '⟦' {
            in_token = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_token {
            if chars[i] == '⟧' {
                in_token = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = !check_prev || i == 0 || !is_en_word_char(chars[i - 1]);
            let next_ok = !check_next || i + nlen == len || !is_en_word_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_ascii_lowercase() != needle[k] {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    let ru = if chars[i].is_ascii_uppercase() {
                        capitalize_first(ru_lower)
                    } else {
                        ru_lower.to_string()
                    };
                    let idx = tokens.len();
                    tokens.push(ru);
                    out.push_str(&format!("⟦{idx}⟧"));
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

fn collapse_runs(low: &str, keep: usize) -> Option<String> {
    let chars: Vec<char> = low.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(n);
    let mut changed = false;
    let mut i = 0;
    while i < n {
        let c = chars[i];
        let mut j = i + 1;
        while j < n && chars[j] == c {
            j += 1;
        }
        let run = j - i;
        if run >= 3 {
            changed = true;
            for _ in 0..keep {
                out.push(c);
            }
        } else {
            for _ in 0..run {
                out.push(c);
            }
        }
        i = j;
    }
    if changed { Some(out) } else { None }
}

fn collapse_stretched_en(low: &str) -> Option<String> {
    let dict = base_dict();
    if let Some(c1) = collapse_runs(low, 1) {
        if dict.contains_key(c1.as_str()) {
            return Some(c1);
        }
    }
    if let Some(c2) = collapse_runs(low, 2) {
        if dict.contains_key(c2.as_str()) {
            return Some(c2);
        }
    }
    None
}

fn match_moan_en(low: &str) -> Option<&'static str> {
    if low == "schlurp" {
        return Some("хлюп");
    }
    if low == "muah" || low == "mwah" {
        return Some("чмок");
    }
    if low == "mhmm" || low == "mhm" {
        return Some("угу");
    }
    if low.len() >= 4 && low.starts_with('m') && low.contains('p') && low.chars().all(|c| matches!(c, 'm' | 'p' | 'f' | 'h')) {
        return Some("мммф");
    }
    if low.len() >= 3 && (low.starts_with("hn") || low.starts_with("nn")) && low.chars().all(|c| matches!(c, 'h' | 'n' | 'g' | 'r')) {
        return Some("хнгх");
    }
    if low.len() >= 3 && low.chars().all(|c| c == 'm') {
        return Some("мммм");
    }
    if low.len() >= 3 && low.starts_with('a') && low[1..].chars().all(|c| c == 'h') {
        return Some("аххх");
    }
    if low.len() >= 3 && low.starts_with("oo") && low.chars().all(|c| c == 'o' || c == 'h') {
        return Some("ооох");
    }
    if low.len() >= 3 && low.starts_with('o') && low[1..].chars().all(|c| c == 'h') {
        return Some("оххх");
    }
    if low.len() >= 3 && low.starts_with('u') && low[1..].chars().all(|c| c == 'm') {
        return Some("эммм");
    }
    if low.len() >= 4 && low.starts_with('s') && low[1..].chars().all(|c| c == 'h') {
        return Some("тшшш");
    }
    if low.len() >= 4 && low.starts_with("pf") && low.chars().all(|c| matches!(c, 'p' | 'f' | 't')) {
        return Some("пффф");
    }
    if low.len() >= 3 && low.starts_with('h') && low[1..].chars().all(|c| c == 'n') {
        return Some("мммх");
    }
    if (low.starts_with("hng")
        || low.starts_with("nng")
        || low.starts_with("nnng")
        || low.starts_with("mmph")
        || low.starts_with("mmmph"))
        && low.chars().all(|c| matches!(c, 'h' | 'n' | 'g' | 'm' | 'p'))
    {
        return Some("мнгх");
    }
    None
}

fn map_colloquial_en_word(low: &str) -> Option<&'static str> {
    match low {
        "alot" => Some("a lot"),
        "afterall" => Some("after all"),
        "definately" => Some("definitely"),
        "embarassing" => Some("embarrassing"),
        "embarassed" => Some("embarrassed"),
        "harrassment" => Some("harassment"),
        "seriosly" => Some("seriously"),
        "roomates" => Some("roommates"),
        "collegues" => Some("colleagues"),
        "cemetary" => Some("cemetery"),
        "seperate" => Some("separate"),
        "occured" => Some("occurred"),
        "untill" => Some("until"),
        "wierd" => Some("weird"),
        "recieve" => Some("receive"),
        "c'mon" | "c'mooon" | "c'moooon" => Some("come on"),
        "whaddaya" => Some("what do you"),
        "don'tcha" | "dontcha" => Some("don't you"),
        "ain'tcha" => Some("aren't you"),
        "got'chu" | "gotcha" => Some("got you"),
        "y'all" | "ya'll" => Some("you all"),
        "i'ma" | "imma" => Some("I'm going to"),
        "prolly" => Some("probably"),
        "aight" => Some("alright"),
        "whatevs" => Some("whatever"),
        "deets" => Some("details"),
        "welp" => Some("well"),
        "anywho" => Some("anyway"),
        "buncha" => Some("bunch of"),
        "dunno" => Some("don't know"),
        "lemme" => Some("let me"),
        "gimme" => Some("give me"),
        "outta" => Some("out of"),
        "kinda" => Some("kind of"),
        "sorta" => Some("sort of"),
        "sowwy" => Some("sorry"),
        "fwend" => Some("friend"),
        _ => None,
    }
}

fn normalize_en_tokens(text: &str, tokens: &mut Vec<String>) -> String {
    let mut s = text.to_string();
    for &(from, ru) in &[
        ("wakie-wakie", "просыпайся"),
        ("nuh-uh", "не-а"),
        ("uh-huh", "угу"),
        ("mmm-hmm", "угу"),
        ("uh-oh", "ой-ой"),
    ] {
        s = shield_en_phrase(&s, tokens, from, ru);
    }

    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(s.len() + 16);
    let mut i = 0;
    while i < n {
        if chars[i] == '⟦' {
            out.push(chars[i]);
            i += 1;
            while i < n {
                out.push(chars[i]);
                if chars[i] == '⟧' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if chars[i].is_ascii_alphabetic() {
            let start = i;
            i += 1;
            while i < n && (chars[i].is_ascii_alphabetic() || chars[i] == '\'') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let low = word.to_ascii_lowercase();
            let is_cap = chars[start].is_ascii_uppercase();

            if let Some(moan) = match_moan_en(&low) {
                let ru = if is_cap { capitalize_first(moan) } else { moan.to_string() };
                let idx = tokens.len();
                tokens.push(ru);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            if let Some(rep) = map_colloquial_en_word(&low) {
                if is_cap {
                    out.push_str(&capitalize_first(rep));
                } else {
                    out.push_str(rep);
                }
                continue;
            }
            if low.ends_with("in'") && low.len() >= 5 {
                let mut cand = low[..low.len() - 1].to_string();
                cand.push('g');
                if base_dict().contains_key(cand.as_str()) {
                    if is_cap {
                        out.push_str(&capitalize_first(&cand));
                    } else {
                        out.push_str(&cand);
                    }
                    continue;
                }
            }
            if let Some(collapsed) = collapse_stretched_en(&low) {
                if is_cap {
                    out.push_str(&capitalize_first(&collapsed));
                } else {
                    out.push_str(&collapsed);
                }
                continue;
            }
            out.push_str(&word);
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn preprocess_en_for_nmt(shielded: &str, tokens: &mut Vec<String>, colloquial: bool) -> String {
    let mut s = normalize_en_tokens(shielded, tokens);
    let low = s.to_ascii_lowercase();

    if colloquial {
        if ["cock", "dick", "deepthroat", "throat", "suck", "sucking", "mouth", "balls"]
            .iter()
            .any(|w| contains_en_word(&low, w))
        {
            s = replace_en_phrase(&s, "gagged", "choked");
            s = replace_en_phrase(&s, "gagging", "choking");
        }

        const NSFW_REWRITES: &[(&str, &str)] = &[
            ("eat me out", "lick my pussy"),
            ("eat you out", "lick your pussy"),
            ("eat her out", "lick her pussy"),
            ("ate me out", "licked my pussy"),
            ("ate her out", "licked her pussy"),
            ("eating me out", "licking my pussy"),
            ("eating her out", "licking her pussy"),
            ("go down on her", "lick her pussy"),
            ("went down on her", "licked her pussy"),
            ("going down on her", "licking her pussy"),
            ("goes down on her", "licks her pussy"),
            ("go down on him", "suck his cock"),
            ("went down on him", "sucked his cock"),
            ("going down on him", "sucking his cock"),
            ("go down on me", "lick me between my legs"),
            ("went down on me", "licked me between my legs"),
            ("go down on you", "lick you between your legs"),
            ("give me some head", "give me a blowjob"),
            ("give me head", "give me a blowjob"),
            ("give him some head", "give him a blowjob"),
            ("give him head", "give him a blowjob"),
            ("give you some head", "give you a blowjob"),
            ("give you head", "give you a blowjob"),
            ("gave me head", "gave me a blowjob"),
            ("gave him head", "gave him a blowjob"),
            ("giving me head", "giving me a blowjob"),
            ("giving him head", "giving him a blowjob"),
            ("giving head", "giving a blowjob"),
            ("getting head", "getting a blowjob"),
            ("get some head", "get a blowjob"),
            ("got some head", "got a blowjob"),
            ("bust a nut", "cum"),
            ("busted a nut", "came"),
            ("busting a nut", "cumming"),
            ("nut inside", "cum inside"),
            ("nutted inside", "came inside"),
            ("swallow my load", "swallow my sperm"),
            ("swallow his load", "swallow his sperm"),
            ("swallow your load", "swallow your sperm"),
            ("swallowed my load", "swallowed my sperm"),
            ("swallowed his load", "swallowed his sperm"),
            ("blow my load", "ejaculate all my sperm"),
            ("blew his load", "ejaculated all his sperm"),
            ("shoot my load", "shoot my sperm"),
            ("shot his load", "shot his sperm"),
            ("drop my load", "ejaculate my sperm"),
            ("dump my load", "pump my sperm"),
            ("take my load", "take my sperm"),
            ("take his load", "take his sperm"),
            ("hot load", "hot sperm"),
            ("warm load", "warm sperm"),
            ("thick load", "thick sperm"),
            ("sticky load", "sticky sperm"),
            ("huge load", "huge stream of sperm"),
            ("fat load", "huge stream of sperm"),
            ("stop edging me", "stop keeping me on the edge of orgasm"),
            ("edging me", "keeping me on the edge of orgasm"),
            ("edging him", "keeping him on the edge of orgasm"),
            ("edging her", "keeping her on the edge of orgasm"),
            ("rub one out", "masturbate"),
            ("rubbed one out", "masturbated"),
            ("rubbing one out", "masturbating"),
            ("one-night stand", "casual one-night sex"),
            ("one night stand", "casual one-night sex"),
            ("booty call", "late-night call for sex"),
            ("pop her cherry", "take her virginity"),
            ("popped her cherry", "took her virginity"),
            ("pop my cherry", "take my virginity"),
            ("popped my cherry", "took my virginity"),
            ("popping her cherry", "taking her virginity"),
            ("breed me", "impregnate me"),
            ("breed her", "impregnate her"),
            ("breed you", "impregnate you"),
            ("breeding me", "impregnating me"),
            ("breeding her", "impregnating her"),
            ("morning wood", "morning boner"),
            ("blue balls", "aching balls from unfulfilled arousal"),
            ("raw and bareback", "without a condom"),
            ("fuck me raw", "fuck me without a condom"),
            ("fuck her raw", "fuck her without a condom"),
            ("fuck you raw", "fuck you without a condom"),
            ("fucked her raw", "fucked her without a condom"),
            ("do it raw", "do it without a condom"),
            ("hit it raw", "fuck without a condom"),
            ("going raw", "going without a condom"),
            ("quickie, raw", "quickie, without a condom"),
            ("bareback", "without a condom"),
            ("fun-bags", "tits"),
            ("funbags", "tits"),
            ("sweater puppies", "tits"),
            ("tighty-whities", "white briefs"),
            ("tighty whities", "white briefs"),
            ("pitching a tent", "getting a boner in his pants"),
            ("pitched a tent", "got a boner in his pants"),
            ("getting cockblocked", "getting interrupted before sex"),
            ("got cockblocked", "got my sex ruined"),
            ("cockblocked", "interrupted before sex"),
            ("fishnet stockings", "mesh stockings"),
            ("fishnets", "mesh stockings"),
            ("secret kink", "secret fetish"),
            ("praise kink", "fetish for praise"),
            ("breeding kink", "fetish for impregnation"),
            ("free use fantasy", "fantasy of free sexual access"),
            ("free use fetish", "fetish for free sexual access"),
            ("free use", "free sexual access"),
            ("a spitroast", "fucking from both ends at once"),
            ("spitroasted", "fucked from both ends at once"),
            ("spitroast", "sex from both ends at once"),
            ("spit-roast", "sex from both ends at once"),
            ("aftercare", "tender cuddles after sex"),
            ("breathplay", "erotic choking"),
            ("chastity cage", "belt of chastity"),
            ("ruined orgasm", "interrupted orgasm right at the peak"),
            ("foot worship", "kissing and worshipping feet"),
            ("ass worship", "kissing and worshipping ass"),
            ("cock worship", "kissing and worshipping cock"),
            ("body worship", "kissing and worshipping the body"),
            ("titjob", "titfuck"),
            ("boobjob", "titfuck"),
            ("assjob", "rubbing cock between buttcheeks"),
        ];
        for &(from, to) in NSFW_REWRITES {
            s = replace_en_phrase(&s, from, to);
        }

        const NSFW_SHIELDS: &[(&str, &str)] = &[
            ("balls deep", "по самые яйца"),
            ("friends with benefits", "друзья по сексу"),
            ("pegging", "пеггинг"),
            ("facesitting", "сидение на лице"),
            ("face-sitting", "сидение на лице"),
            ("rimjob", "римминг"),
            ("rimjobs", "римминг"),
            ("mating press", "поза спаривания"),
            ("reverse cowgirl", "обратная наездница"),
            ("golden shower", "золотой дождь"),
        ];
        for &(from, ru) in NSFW_SHIELDS {
            s = shield_en_phrase(&s, tokens, from, ru);
        }
    }

    const IDIOM_REWRITES: &[(&str, &str)] = &[
        ("don't be such a brat", "don't be so bratty and spoiled"),
        ("such a brat", "such a spoiled bratty girl"),
        ("spoiled brat", "spoiled capricious kid"),
        ("little brat", "naughty little rascal"),
        (", looking gorgeous", ", you're looking gorgeous"),
        (", looking sexy", ", you're looking sexy"),
        (", looking hot", ", you're looking hot"),
        ("my eyes are up here", "my eyes are higher up"),
        ("sleep tight", "sleep soundly"),
        ("pulling your leg", "joking with you"),
        ("pulling my leg", "joking with me"),
        ("pulling his leg", "joking with him"),
        ("pulling her leg", "joking with her"),
        ("down in the dumps", "sad and gloomy"),
        ("spill the tea", "tell all the gossip"),
        ("don't get cold feet", "don't lose courage at the last moment"),
        ("get cold feet", "lose courage at the last moment"),
        ("got cold feet", "lost courage at the last moment"),
        ("getting cold feet", "losing courage at the last moment"),
        ("shoot your shot", "take your chance"),
        ("shoot my shot", "take my chance"),
        ("shot his shot", "took his chance"),
        ("take a rain check", "postpone it until next time"),
        ("rain check", "postponing until next time"),
        ("raincheck", "postponing until next time"),
        ("address the elephant in the room", "talk about the obvious problem everyone ignores"),
        ("the elephant in the room", "the obvious problem everyone ignores"),
        ("knock yourself out", "go right ahead, do whatever you want"),
        ("drinks are on the house", "drinks are free, paid by the bar"),
        ("it's on the house", "it's free, paid by the house"),
        ("on the house", "free, at the venue expense"),
        ("cat got your tongue", "did you swallow your tongue"),
        ("a penny for your thoughts", "what are you thinking about"),
        ("penny for your thoughts", "what are you thinking about"),
        ("let's bounce", "let's get out of here"),
        ("gotta bounce", "gotta leave now"),
        ("out of my league", "way too good for me"),
        ("out of your league", "way too good for you"),
        ("out of his league", "way too good for him"),
        ("playing hard to get", "acting unattainable on purpose"),
        ("play hard to get", "act unattainable on purpose"),
        ("when push comes to shove", "when things get serious"),
        ("wishy-washy", "spineless and indecisive"),
        ("weirded out", "uncomfortable"),
        ("hit the sack", "go to bed"),
        ("hit the hay", "go to bed"),
        ("call it a night", "finish for tonight"),
        ("call it a day", "finish for today"),
        ("under the weather", "a bit unwell"),
        ("cut me some slack", "give me a break and stop pressuring me"),
        ("giving me the cold shoulder", "ignoring me coldly"),
        ("give me the cold shoulder", "ignore me coldly"),
        ("gave me the cold shoulder", "ignored me coldly"),
        ("bite the bullet", "clench teeth and do it"),
        ("pain in the ass", "huge annoyance"),
        ("pain in my ass", "huge annoyance"),
    ];
    for &(from, to) in IDIOM_REWRITES {
        s = replace_en_phrase(&s, from, to);
    }

    const GENERAL_SHIELDS: &[(&str, &str)] = &[
        ("go get 'em, tiger", "порви их, тигр"),
        ("get 'em, tiger", "порви их, тигр"),
        ("easy there, stud", "полегче, красавчик"),
        ("easy there,", "полегче,"),
        ("spill the beans", "выкладывай всё"),
        ("speak of the devil", "лёгок на помине"),
        ("buzzkill", "кайфолом"),
        ("party pooper", "зануда"),
        ("frat house", "дом братства"),
        ("sorority house", "дом женского клуба"),
        ("mommy knows best", "мамочка знает лучше"),
        (", buttercup", ", солнышко"),
        ("hey buttercup", "эй, солнышко"),
        ("hey sweetcheeks", "привет, красотка"),
        (", sweetcheeks", ", красотка"),
        ("hey, stud", "эй, красавчик"),
        ("there, stud", "там, красавчик"),
        (", stud", ", красавчик"),
        (", boo?", ", малыш?"),
        (", boo.", ", малыш."),
        (", boo!", ", малыш!"),
        ("hey boo", "привет, малыш"),
        (", bae.", ", зайка."),
        (", bae?", ", зайка?"),
        (", bae!", ", зайка!"),
        (", pumpkin,", ", тыковка,"),
        (", pumpkin.", ", тыковка."),
        (", pumpkin?", ", тыковка?"),
    ];
    for &(from, ru) in GENERAL_SHIELDS {
        s = shield_en_phrase(&s, tokens, from, ru);
    }

    s
}

fn is_stop_word(w: &str) -> bool {
    matches!(
        w,
        "the" | "and" | "that" | "this" | "with" | "from" | "have" | "your" | "what"
            | "just" | "like" | "know" | "will" | "would" | "could" | "should" | "about"
            | "there" | "their" | "they" | "them" | "then" | "than" | "when" | "where"
            | "were" | "been" | "into" | "only" | "also" | "some" | "more" | "very"
            | "here" | "back" | "down" | "over" | "much" | "even" | "well" | "good"
            | "make" | "take" | "come" | "want" | "think" | "look" | "time" | "going"
            | "you" | "for" | "are" | "not" | "but" | "can" | "all" | "out" | "one"
            | "had" | "her" | "his" | "she" | "him" | "was" | "did" | "get" | "got"
            | "has" | "how" | "now" | "see" | "way" | "who" | "why" | "too" | "any"
            | "our" | "let" | "put" | "say" | "said" | "still" | "right" | "really"
            | "something" | "anything" | "nothing" | "don" | "didn" | "won"
            | "isn" | "aren" | "wasn" | "cant" | "dont" | "thats" | "youre" | "theyre"
            | "okay" | "yeah" | "sure" | "maybe" | "never" | "always" | "again"
            | "after" | "before" | "because" | "while" | "though" | "through" | "other"
            | "first" | "little" | "doing" | "being" | "having" | "thing"
            | "things" | "around" | "might" | "must" | "need" | "feel" | "tell" | "told"
            | "mean" | "give" | "keep" | "find" | "found" | "every" | "wait"
    )
}

fn analyze_top_words(strings: &[String], glossary: &[GlossaryEntry], limit: usize) -> Vec<WordStat> {
    let mut counts: HashMap<String, (usize, String)> = HashMap::new();
    for s in strings {
        let (shielded, _) = shield_text(s);
        let mut word = String::new();
        let mut in_tok = false;
        for c in shielded.chars() {
            if c == '⟦' {
                in_tok = true;
                if !word.is_empty() {
                    let lw = word.to_ascii_lowercase();
                    if lw.len() >= 3 && !is_stop_word(&lw) && lw.chars().all(|ch| ch.is_ascii_alphabetic()) {
                        let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                        e.0 += 1;
                        if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                            e.1 = word.clone();
                        }
                    }
                    word.clear();
                }
                continue;
            }
            if in_tok {
                if c == '⟧' {
                    in_tok = false;
                }
                continue;
            }
            if c.is_ascii_alphabetic() {
                word.push(c);
            } else if !word.is_empty() {
                let lw = word.to_ascii_lowercase();
                if lw.len() >= 3 && !is_stop_word(&lw) {
                    let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                    e.0 += 1;
                    if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                        e.1 = word.clone();
                    }
                }
                word.clear();
            }
        }
        if !word.is_empty() {
            let lw = word.to_ascii_lowercase();
            if lw.len() >= 3 && !is_stop_word(&lw) {
                let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                e.0 += 1;
                if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                    e.1 = word.clone();
                }
            }
        }
    }
    let gl_map: HashMap<String, String> = glossary
        .iter()
        .map(|g| (g.src.to_lowercase(), g.dst.clone()))
        .collect();
    let base = base_dict();
    let mut list: Vec<WordStat> = counts
        .into_iter()
        .filter(|(_, (cnt, _))| *cnt >= 2)
        .map(|(lw, (count, display))| {
            let translation = gl_map
                .get(&lw)
                .cloned()
                .or_else(|| name_dict_lookup(&display))
                .or_else(|| base.get(lw.as_str()).map(|v| (*v).to_string()));
            WordStat {
                translation,
                word: display,
                count,
            }
        })
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.word.cmp(&b.word)));
    list.truncate(limit);
    list
}

fn load_config(app: &AppHandle) -> RenpyTlConfig {
    let mut cfg = config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<RenpyTlConfig>(&s).ok())
        .unwrap_or_default();
    if cfg.workers == 0 {
        cfg.workers = DEFAULT_WORKERS;
    }
    cfg.workers = cfg.workers.clamp(1, 16);
    cfg
}

fn save_config(app: &AppHandle, cfg: &RenpyTlConfig) -> Result<(), String> {
    let p = config_path(app).ok_or("Нет папки данных приложения")?;
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(p, body).map_err(|e| e.to_string())
}

fn read_json_map(path: &Path) -> HashMap<String, String> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, String>>(&s).ok())
        .unwrap_or_default()
}

fn write_json_atomic<T: Serialize>(path: &Path, val: &T) -> Result<(), String> {
    static WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    let body = serde_json::to_string(val).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(path);
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn resolve_engine(
    app: &AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<(PathBuf, crate::game_translate_engines::GameEngine), String> {
    let root = if let Some(id) = app_id {
        let info = crate::luatools::lt_game_install_path(id);
        PathBuf::from(info.path.ok_or("Игра не установлена")?)
    } else if let Some(p) = path {
        crate::luatools::renpy_manual_known(app, &p)?
    } else {
        return Err("Не указана игра".into());
    };
    let eng = crate::game_translate_engines::detect_engine(&root)
        .ok_or("Движок не поддерживается (нужен Ren'Py, Unity или Unreal Engine)")?;
    Ok((root, eng))
}

fn resolve_game_dirs(app: &AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<Vec<PathBuf>, String> {
    if let Some(id) = app_id {
        let dirs = crate::luatools::renpy_game_dirs(id);
        if dirs.is_empty() {
            return Err("Это не Ren'Py-игра или она не установлена".to_string());
        }
        return Ok(dirs);
    }
    if let Some(p) = path {
        let root = crate::luatools::renpy_manual_known(app, &p)?;
        let dirs = crate::luatools::renpy_game_dirs_in(&root);
        if dirs.is_empty() {
            return Err("Папка игры не найдена".to_string());
        }
        return Ok(dirs);
    }
    Err("Не указана игра".into())
}

fn ensure_mod_installed(game: &Path) -> Result<(), String> {
    let mod_path = game.join(RENPY_TL_FILE);
    let body = renpy_tl_mod_body();
    let needs_write = match std::fs::read_to_string(&mod_path) {
        Ok(cur) => cur != body,
        Err(_) => true,
    };
    if needs_write {
        let _ = std::fs::remove_file(mod_path.with_extension("rpyc"));
        std::fs::write(&mod_path, body).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn find_game_exe(root: &Path) -> Option<PathBuf> {
    let mut exes: Vec<PathBuf> = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("exe"))
                    .unwrap_or(false)
        })
        .collect();
    exes.sort_by_key(|p| {
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        let bad = name.contains("unins")
            || name.contains("crash")
            || name.contains("setup")
            || name.contains("python")
            || name.contains("zsync")
            || name.ends_with("-32.exe");
        (bad, name.len())
    });
    exes.into_iter().next()
}

fn run_game_init_extract(game: &Path) -> Result<(), String> {
    let root = game.parent().ok_or("Не найдена корневая папка игры")?;
    let Some(exe) = find_game_exe(root) else {
        return Ok(());
    };
    let _ = std::fs::write(game.join(RENPY_TL_EXTRACT), "1");
    let mut cmd = std::process::Command::new(&exe);
    cmd.args([".", "quit"]).current_dir(root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return Ok(()),
    };
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(_) => break,
        }
    }
    let _ = std::fs::remove_file(game.join(RENPY_TL_EXTRACT));
    Ok(())
}

fn is_translatable_line(s: &str) -> bool {
    let st = s.trim();
    if st.is_empty() || st.len() > 4000 {
        return false;
    }
    if st.chars().any(|c| ('А'..='я').contains(&c) || c == 'Ё' || c == 'ё') {
        return false;
    }
    let lower = st.to_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with('#')
        || lower.starts_with("images/")
        || lower.starts_with("audio/")
        || lower.starts_with("gui/")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".webp")
        || lower.ends_with(".ogg")
        || lower.ends_with(".mp3")
        || lower.ends_with(".wav")
        || lower.ends_with(".ttf")
        || lower.ends_with(".otf")
        || lower.ends_with(".rpy")
    {
        return false;
    }
    let (shielded, _) = shield_text(st);
    let mut has_latin = false;
    let mut plain_chars = 0usize;
    let mut chars = shielded.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '⟦' {
            while let Some(n) = chars.next() {
                if n == '⟧' {
                    break;
                }
            }
            continue;
        }
        if c.is_ascii_alphabetic() {
            has_latin = true;
        }
        if !c.is_whitespace() {
            plain_chars += 1;
        }
    }
    if !has_latin || plain_chars < 2 {
        return false;
    }
    if !st.contains(' ') && st.contains('_') && st.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return false;
    }
    true
}

fn collect_rpy_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if p.is_dir() {
            if name == "tl" || name == "cache" || name == "saves" {
                continue;
            }
            collect_rpy_files(&p, out);
        } else if name.ends_with(".rpy") && !name.starts_with("zz_pd_") {
            out.push(p);
        }
    }
}

fn fallback_extract_from_rpy(game: &Path) -> Vec<String> {
    let mut files = Vec::new();
    collect_rpy_files(game, &mut files);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for file in files {
        let Ok(content) = std::fs::read_to_string(&file) else { continue };
        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with("image ") || line.starts_with("play ") || line.starts_with("scene ") || line.starts_with("show ") {
                continue;
            }
            let bytes = line.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'"' {
                    let mut s = String::new();
                    i += 1;
                    while i < bytes.len() {
                        if bytes[i] == b'\\' && i + 1 < bytes.len() {
                            match bytes[i + 1] {
                                b'n' => { s.push('\n'); i += 2; }
                                b't' => { s.push('\t'); i += 2; }
                                b'"' => { s.push('"'); i += 2; }
                                b'\\' => { s.push('\\'); i += 2; }
                                _ => {
                                    let ch = line[i + 1..].chars().next().unwrap();
                                    s.push('\\');
                                    s.push(ch);
                                    i += 1 + ch.len_utf8();
                                }
                            }
                        } else if bytes[i] == b'"' {
                            i += 1;
                            break;
                        } else {
                            let ch = line[i..].chars().next().unwrap();
                            s.push(ch);
                            i += ch.len_utf8();
                        }
                    }
                    if is_translatable_line(&s) && seen.insert(s.clone()) {
                        out.push(s);
                    }
                } else {
                    i += 1;
                }
            }
        }
    }
    out
}

#[derive(Clone, Deserialize, Serialize)]
struct ExtractedItem {
    t: String,
    #[serde(default)]
    w: String,
    #[serde(default)]
    k: String,
}

#[derive(Deserialize, Serialize)]
struct ExtractedStringsFile {
    version: u32,
    total: usize,
    strings: Vec<String>,
    #[serde(default)]
    items: Vec<ExtractedItem>,
}

fn load_extracted_strings(game: &Path) -> Vec<String> {
    let p = game.join(RENPY_TL_STRINGS);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(parsed) = serde_json::from_str::<ExtractedStringsFile>(&text) {
            return parsed.strings;
        }
    }
    Vec::new()
}

fn load_extracted_items(game: &Path) -> Vec<ExtractedItem> {
    let p = game.join(RENPY_TL_STRINGS);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(parsed) = serde_json::from_str::<ExtractedStringsFile>(&text) {
            if !parsed.items.is_empty() {
                return parsed.items;
            }
            return parsed
                .strings
                .into_iter()
                .map(|t| ExtractedItem { t, w: String::new(), k: "say".into() })
                .collect();
        }
    }
    Vec::new()
}

fn shield_text(src: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(src.len());
    let mut tokens: Vec<String> = Vec::new();
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut i = 0;

    while i < n {
        let c = chars[i];
        if c == '{' {
            if i + 1 < n && chars[i + 1] == '{' {
                let idx = tokens.len();
                tokens.push("{{".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            let start = i;
            let mut depth = 1usize;
            i += 1;
            while i < n && depth > 0 {
                if chars[i] == '{' {
                    depth += 1;
                } else if chars[i] == '}' {
                    depth -= 1;
                }
                i += 1;
            }
            if depth == 0 {
                let tok: String = chars[start..i].iter().collect();
                let idx = tokens.len();
                tokens.push(tok);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            i = start + 1;
            out.push(c);
        } else if c == '[' {
            if i + 1 < n && chars[i + 1] == '[' {
                let idx = tokens.len();
                tokens.push("[[".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            let start = i;
            let mut depth = 1usize;
            i += 1;
            while i < n && depth > 0 {
                if chars[i] == '[' {
                    depth += 1;
                } else if chars[i] == ']' {
                    depth -= 1;
                }
                i += 1;
            }
            if depth == 0 {
                let tok: String = chars[start..i].iter().collect();
                let idx = tokens.len();
                tokens.push(tok);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            i = start + 1;
            out.push(c);
        } else if c == '%' && i + 1 < n {
            if chars[i + 1] == '%' {
                let idx = tokens.len();
                tokens.push("%%".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            if chars[i + 1] == '(' {
                let start = i;
                let mut j = i + 2;
                while j < n && chars[j] != ')' {
                    j += 1;
                }
                if j + 1 < n && chars[j] == ')' {
                    j += 1;
                    while j < n && (chars[j].is_ascii_digit() || matches!(chars[j], '.' | '+' | '-' | '#')) {
                        j += 1;
                    }
                    if j < n && chars[j].is_ascii_alphabetic() {
                        j += 1;
                        let tok: String = chars[start..j].iter().collect();
                        let idx = tokens.len();
                        tokens.push(tok);
                        out.push_str(&format!("⟦{idx}⟧"));
                        i = j;
                        continue;
                    }
                }
            }
            out.push(c);
            i += 1;
        } else if c == '\n' {
            let idx = tokens.len();
            tokens.push("\n".into());
            out.push_str(&format!(" ⟦{idx}⟧ "));
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    (out, tokens)
}

fn unshield_text(translated: &str, tokens: &[String], original: &str) -> String {
    if tokens.is_empty() {
        return translated.to_string();
    }
    let mut out = String::with_capacity(translated.len() + 32);
    let mut restored = vec![false; tokens.len()];
    let chars: Vec<char> = translated.chars().collect();
    let n = chars.len();
    let mut i = 0;

    while i < n {
        if chars[i] == '⟦' {
            let mut j = i + 1;
            let mut num = String::new();
            while j < n && chars[j] != '⟧' && j < i + 12 {
                if chars[j].is_ascii_digit() {
                    num.push(chars[j]);
                } else if !chars[j].is_whitespace() {
                    break;
                }
                j += 1;
            }
            if j < n && chars[j] == '⟧' {
                if let Ok(idx) = num.parse::<usize>() {
                    if idx < tokens.len() {
                        let tok = &tokens[idx];
                        if tok == "\n" {
                            if out.ends_with(' ') {
                                out.pop();
                            }
                            out.push('\n');
                            j += 1;
                            if j < n && chars[j] == ' ' {
                                j += 1;
                            }
                        } else {
                            out.push_str(tok);
                            j += 1;
                        }
                        restored[idx] = true;
                        i = j;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }

    for (idx, ok) in restored.iter().enumerate() {
        if !ok && (tokens[idx].starts_with('{') || tokens[idx].starts_with('[')) {
            return original.to_string();
        }
    }
    out
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3 / 2);
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            b' ' => out.push('+'),
            other => {
                out.push('%');
                const HEX: &[u8; 16] = b"0123456789ABCDEF";
                out.push(HEX[(other >> 4) as usize] as char);
                out.push(HEX[(other & 0x0F) as usize] as char);
            }
        }
    }
    out
}

fn parse_google_t_response(val: &serde_json::Value) -> Option<Vec<String>> {
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if let Some(s) = item.as_str() {
            out.push(s.to_string());
        } else if let Some(pair) = item.as_array() {
            if let Some(s) = pair.first().and_then(|v| v.as_str()) {
                out.push(s.to_string());
            } else {
                return None;
            }
        } else {
            return None;
        }
    }
    Some(out)
}

async fn translate_batch_google(
    client: &reqwest::Client,
    lines: &[String],
    endpoint_idx: usize,
) -> Result<Vec<String>, String> {
    let url = if endpoint_idx % 2 == 0 {
        "https://translate.googleapis.com/translate_a/t?client=gtx&sl=en&tl=ru"
    } else {
        "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=ru"
    };
    let mut body = String::new();
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            body.push('&');
        }
        body.push_str("q=");
        body.push_str(&url_encode(line));
    }
    let resp = client
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let parsed = parse_google_t_response(&val).ok_or_else(|| "Неверный формат ответа".to_string())?;
    if parsed.len() != lines.len() {
        return Err(format!("count mismatch {} != {}", parsed.len(), lines.len()));
    }
    Ok(parsed)
}

struct TodoItem {
    orig: String,
    shielded: String,
    tokens: Vec<String>,
    gender: char,
    kind: String,
}

async fn translate_batch_with_retry(
    client: &reqwest::Client,
    lines: &[String],
    _cfg: &RenpyTlConfig,
    seed: usize,
    cancel: &AtomicBool,
) -> Result<Vec<String>, String> {
    let mut last_err = String::new();
    for attempt in 0..4usize {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        match translate_batch_google(client, lines, seed + attempt).await {
            Ok(v) => return Ok(v),
            Err(e) => {
                last_err = e;
                let wait = Duration::from_millis(800 * (1u64 << attempt.min(3)));
                tokio::time::sleep(wait).await;
            }
        }
    }
    if lines.len() > 1 && !cancel.load(Ordering::Relaxed) {
        let mid = lines.len() / 2;
        let left = Box::pin(translate_batch_with_retry(client, &lines[..mid], _cfg, seed, cancel)).await?;
        let right = Box::pin(translate_batch_with_retry(client, &lines[mid..], _cfg, seed + 1, cancel)).await?;
        let mut combined = left;
        combined.extend(right);
        return Ok(combined);
    }
    Err(last_err)
}

fn build_batches(items: Vec<TodoItem>, max_items: usize) -> Vec<Vec<TodoItem>> {
    let mut batches = Vec::new();
    let mut cur = Vec::new();
    let mut bytes = 0usize;
    for item in items {
        let len = item.shielded.len();
        if !cur.is_empty() && (cur.len() >= max_items || bytes + len > MAX_BATCH_BYTES) {
            batches.push(std::mem::take(&mut cur));
            bytes = 0;
        }
        bytes += len;
        cur.push(item);
    }
    if !cur.is_empty() {
        batches.push(cur);
    }
    batches
}

fn emit_progress(app: &AppHandle, key: &str, state: &RenpyTlState) {
    let _ = app.emit(
        "renpy-tl-progress",
        serde_json::json!({
            "key": key,
            "state": state,
        }),
    );
}

fn state_from_disk(game: &Path) -> RenpyTlState {
    let enabled = game.join(RENPY_TL_FILE).exists();
    let strings = load_extracted_strings(game);
    let ru = read_json_map(&game.join(RENPY_TL_RU));
    let total = strings.len();
    let translated = if total > 0 {
        strings.iter().filter(|s| ru.contains_key(*s)).count()
    } else {
        ru.len()
    };
    let phase = if total > 0 && translated >= total {
        "done"
    } else {
        "idle"
    };
    RenpyTlState {
        enabled,
        running: false,
        phase: phase.into(),
        total,
        translated,
        cached: translated,
        failed: 0,
        speed: 0.0,
        eta_sec: 0,
        error: None,
        base_dict_size: base_dict().len() + names_dict().len(),
        engine: "renpy".into(),
        engine_label: "Ren'Py".into(),
    }
}

#[tauri::command]
pub fn lt_renpy_tl_state(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<RenpyTlState, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let engine_kind = eng.kind().to_string();
    let engine_label = eng.label();
    match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs: dirs } => {
            let key = job_key(&dirs[0]);
            let enabled = dirs.iter().any(|g| g.join(RENPY_TL_FILE).exists());
            if enabled {
                for g in &dirs {
                    if g.join(RENPY_TL_FILE).exists() {
                        let _ = ensure_mod_installed(g);
                    }
                }
            }
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            let mut total = 0usize;
            let mut translated = 0usize;
            let mut all_extracted = !dirs.is_empty();
            for g in &dirs {
                let st = state_from_disk(g);
                if st.total == 0 {
                    all_extracted = false;
                }
                total += st.total;
                translated += st.translated;
            }
            let phase = if all_extracted && total > 0 && translated >= total { "done" } else { "idle" };
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: phase.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
        crate::game_translate_engines::GameEngine::Unity { root, .. } => {
            let key = job_key(&root);
            let (enabled, translated, total) = crate::game_translate_engines::unity_state(&root);
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: if enabled { "done" } else { "idle" }.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
        crate::game_translate_engines::GameEngine::Unreal { root, paks_dir, .. } => {
            let key = job_key(&root);
            let (enabled, translated, total) = crate::game_translate_engines::unreal_state(&paks_dir);
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            let phase = if total > 0 && translated >= total { "done" } else { "idle" };
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: phase.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_set(app: AppHandle, app_id: Option<u64>, path: Option<String>, enable: bool) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs: dirs } => {
            for game in dirs {
                if enable {
                    ensure_mod_installed(&game)?;
                } else if let Ok(rd) = std::fs::read_dir(&game) {
                    for e in rd.flatten() {
                        let name = e.file_name().to_string_lossy().into_owned();
                        if name == RENPY_TL_FILE || name == "zz_pd_translate.rpyc" {
                            let _ = std::fs::remove_file(e.path());
                        }
                    }
                }
            }
            Ok(())
        }
        crate::game_translate_engines::GameEngine::Unity { root, .. } => {
            crate::game_translate_engines::unity_set(&root, enable)
        }
        crate::game_translate_engines::GameEngine::Unreal { paks_dir, .. } => {
            crate::game_translate_engines::unreal_set(&paks_dir, enable)
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_clear(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs: dirs } => {
            let key = job_key(&dirs[0]);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            for game in dirs {
                if let Ok(rd) = std::fs::read_dir(&game) {
                    for e in rd.flatten() {
                        if e.file_name().to_string_lossy().starts_with(RENPY_TL_PREFIX) {
                            let _ = std::fs::remove_file(e.path());
                        }
                    }
                }
            }
            Ok(())
        }
        crate::game_translate_engines::GameEngine::Unity { root, .. } => {
            let key = job_key(&root);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            crate::game_translate_engines::unity_clear(&root)
        }
        crate::game_translate_engines::GameEngine::Unreal { root, paks_dir, .. } => {
            let key = job_key(&root);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            crate::game_translate_engines::unreal_clear(&paks_dir)
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_cancel(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let key = match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs } => job_key(&game_dirs[0]),
        crate::game_translate_engines::GameEngine::Unity { root, .. } => job_key(&root),
        crate::game_translate_engines::GameEngine::Unreal { root, .. } => job_key(&root),
    };
    if let Ok(map) = jobs_map().lock() {
        if let Some(tracker) = map.get(&key) {
            tracker.cancel.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_renpy_tl_config_get(app: AppHandle) -> RenpyTlConfig {
    load_config(&app)
}

#[tauri::command]
pub fn lt_renpy_tl_config_set(app: AppHandle, config: RenpyTlConfig) -> Result<(), String> {
    save_config(&app, &config)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_get(app: AppHandle) -> Vec<GlossaryEntry> {
    load_glossary(&app)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_set(
    app: AppHandle,
    entries: Vec<GlossaryEntry>,
    keep_auto: Option<bool>,
) -> Result<usize, String> {
    let mut merged = entries;
    if keep_auto.unwrap_or(false) {
        let existing = load_glossary(&app);
        for e in existing {
            if e.auto {
                merged.push(e);
            }
        }
    }
    save_glossary(&app, &merged)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_apply(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<usize, String> {
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    let glossary = load_glossary(&app);
    if glossary.is_empty() {
        return Ok(0);
    }
    let mut total_updated = 0usize;
    for game in dirs {
        let ru_path = game.join(RENPY_TL_RU);
        let mut ru_map = read_json_map(&ru_path);
        let strings = load_extracted_strings(&game);
        let mut updated = 0usize;
        for s in &strings {
            if let Some(dst) = glossary_exact_match(s, &glossary) {
                if ru_map.get(s).map(|v| v.as_str()) != Some(dst) {
                    ru_map.insert(s.clone(), dst.to_string());
                    updated += 1;
                }
            }
        }
        for e in &glossary {
            if !e.auto && ru_map.get(&e.src).map(|v| v.as_str()) != Some(e.dst.as_str()) {
                ru_map.insert(e.src.clone(), e.dst.clone());
                updated += 1;
            }
        }
        if updated > 0 {
            write_json_atomic(&ru_path, &ru_map)?;
            total_updated += updated;
        }
    }
    Ok(total_updated)
}

fn collect_new_words(strings: &[String], glossary: &[GlossaryEntry], max_words: usize) -> Vec<String> {
    let existing: HashSet<String> = glossary.iter().map(|g| g.src.to_lowercase()).collect();
    let base = base_dict();
    let names = names_dict();
    let stats = analyze_top_words(strings, glossary, max_words.saturating_add(existing.len()));
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let mut proper_counts: HashMap<String, usize> = HashMap::new();
    let mut bigram_counts: HashMap<String, usize> = HashMap::new();
    for s in strings {
        let mut prev_word: Option<String> = None;
        let mut after_punct = true;
        let mut in_tag = false;
        let mut cur = String::new();
        for c in s.chars().chain(std::iter::once(' ')) {
            if c == '{' || c == '[' {
                in_tag = true;
                cur.clear();
                prev_word = None;
                continue;
            }
            if in_tag {
                if c == '}' || c == ']' {
                    in_tag = false;
                }
                continue;
            }
            if c.is_ascii_alphabetic() || c == '\'' || c == '-' {
                cur.push(c);
            } else {
                if !cur.is_empty() {
                    let clean = cur.trim_matches(|ch: char| ch == '\'' || ch == '-');
                    if clean.len() >= 3 && clean.len() <= 24 && clean.chars().all(|ch| ch.is_ascii_alphabetic() || ch == '-') {
                        let first_up = clean.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false);
                        let rest_low = clean.chars().skip(1).any(|ch| ch.is_ascii_lowercase());
                        let lw = clean.to_ascii_lowercase();
                        if !after_punct && first_up && rest_low && !is_stop_word(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(clean) {
                            *proper_counts.entry(clean.to_string()).or_insert(0) += 1;
                        }
                        if !is_stop_word(&lw) && clean.len() >= 3 {
                            if let Some(ref pw) = prev_word {
                                let pair = format!("{pw} {lw}");
                                if pair.len() <= 32 {
                                    *bigram_counts.entry(pair).or_insert(0) += 1;
                                }
                            }
                            prev_word = Some(lw);
                        } else {
                            prev_word = None;
                        }
                    } else {
                        prev_word = None;
                    }
                    cur.clear();
                    after_punct = false;
                }
                if matches!(c, '.' | '!' | '?' | '\n' | '"' | '—' | ':') {
                    after_punct = true;
                    prev_word = None;
                } else if !c.is_whitespace() {
                    prev_word = None;
                }
            }
        }
    }

    let mut propers: Vec<(String, usize)> = proper_counts.into_iter().filter(|(_, c)| *c >= 3).collect();
    propers.sort_by(|a, b| b.1.cmp(&a.1));
    for (w, _) in propers {
        let lw = w.to_ascii_lowercase();
        if !existing.contains(&lw) && seen.insert(lw) {
            out.push(w);
        }
    }

    for s in strings {
        let trimmed = s.trim();
        if !trimmed.contains(' ')
            && trimmed.len() >= 3
            && trimmed.len() <= 24
            && trimmed.chars().all(|c| c.is_ascii_alphabetic())
        {
            let lw = trimmed.to_ascii_lowercase();
            if !is_stop_word(&lw) && !existing.contains(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(trimmed) && seen.insert(lw) {
                out.push(trimmed.to_string());
            }
        }
    }
    for st in stats {
        let lw = st.word.to_ascii_lowercase();
        if !existing.contains(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(st.word.as_str()) && seen.insert(lw) {
            out.push(st.word);
            if out.len() >= max_words {
                break;
            }
        }
    }
    let mut bigrams: Vec<(String, usize)> = bigram_counts.into_iter().filter(|(_, c)| *c >= 4).collect();
    bigrams.sort_by(|a, b| b.1.cmp(&a.1));
    for (bg, _) in bigrams.into_iter().take(200) {
        if out.len() >= max_words {
            break;
        }
        if !existing.contains(&bg) && seen.insert(bg.clone()) {
            out.push(bg);
        }
    }
    out.truncate(max_words);
    out
}

async fn auto_learn_glossary(
    app: &AppHandle,
    client: &reqwest::Client,
    cfg: &RenpyTlConfig,
    strings: &[String],
    cancel: &AtomicBool,
) -> Result<AutoGlossaryResult, String> {
    let mut glossary = load_glossary(app);
    let new_words = collect_new_words(strings, &glossary, 4000);
    if new_words.is_empty() {
        return Ok(AutoGlossaryResult { added: 0, total: glossary.len() });
    }
    let chunks: Vec<Vec<String>> = new_words.chunks(MAX_BATCH_ITEMS).map(|c| c.to_vec()).collect();
    let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
    let learned = Arc::new(Mutex::new(Vec::<GlossaryEntry>::new()));
    let mut handles = Vec::with_capacity(chunks.len());

    for (idx, chunk) in chunks.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(permit) = sem.clone().acquire_owned().await else { break };
        let client_c = client.clone();
        let cfg_c = cfg.clone();
        let learned_c = learned.clone();
        let h = tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let no_cancel = AtomicBool::new(false);
            if let Ok(tr_list) = translate_batch_with_retry(&client_c, &chunk, &cfg_c, idx, &no_cancel).await {
                let mut dst = learned_c.lock().unwrap();
                for (w, tr) in chunk.into_iter().zip(tr_list.into_iter()) {
                    let clean_tr = tr.trim().trim_matches(|c: char| matches!(c, '.' | '"' | '\'')).to_string();
                    if !clean_tr.is_empty() && !clean_tr.eq_ignore_ascii_case(&w) {
                        let polished = postprocess_ru(&w, &clean_tr, cfg_c.colloquial);
                        dst.push(GlossaryEntry { src: w, dst: polished, auto: true });
                    }
                }
            }
        });
        handles.push(h);
    }
    for h in handles {
        let _ = h.await;
    }
    let added_entries = learned.lock().unwrap().clone();
    let added = added_entries.len();
    if added > 0 {
        glossary.extend(added_entries);
        let total = save_glossary(app, &glossary)?;
        return Ok(AutoGlossaryResult { added, total });
    }
    Ok(AutoGlossaryResult { added: 0, total: glossary.len() })
}

#[tauri::command]
pub async fn lt_renpy_tl_auto_glossary(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<AutoGlossaryResult, String> {
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    for g in &dirs {
        ensure_mod_installed(g)?;
    }
    let dirs_c = dirs.clone();
    let all_strings = tauri::async_runtime::spawn_blocking(move || -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for g in dirs_c {
            let mut list = load_extracted_strings(&g);
            if list.is_empty() {
                let _ = run_game_init_extract(&g);
                list = load_extracted_strings(&g);
            }
            if list.is_empty() {
                list = fallback_extract_from_rpy(&g);
                if !list.is_empty() {
                    let file_data = ExtractedStringsFile {
                        version: 1,
                        total: list.len(),
                        strings: list.clone(),
                        items: Vec::new(),
                    };
                    let _ = write_json_atomic(&g.join(RENPY_TL_STRINGS), &file_data);
                }
            }
            for s in list {
                if seen.insert(s.clone()) {
                    out.push(s);
                }
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?;

    if all_strings.is_empty() {
        return Err("Не удалось извлечь строки из игры".into());
    }
    let cfg = load_config(&app);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let cancel = AtomicBool::new(false);
    auto_learn_glossary(&app, &client, &cfg, &all_strings, &cancel).await
}

#[tauri::command]
pub fn lt_renpy_tl_words(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WordStat>, String> {
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    let mut strings = Vec::new();
    for g in dirs {
        strings.extend(load_extracted_strings(&g));
    }
    let glossary = load_glossary(&app);
    Ok(analyze_top_words(&strings, &glossary, limit.unwrap_or(60).clamp(10, 300)))
}

#[tauri::command]
pub fn lt_renpy_tl_search(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<TlSearchHit>, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let q = query.trim().to_lowercase();
    let max_hits = limit.unwrap_or(30).clamp(1, 100);
    let mut hits = Vec::new();
    let mut seen = HashSet::new();
    let mut push_if = |k: String, v: String| -> bool {
        if hits.len() >= max_hits {
            return true;
        }
        if !q.is_empty() && !k.to_lowercase().contains(&q) && !v.to_lowercase().contains(&q) {
            return false;
        }
        if seen.insert(k.clone()) {
            hits.push(TlSearchHit { orig: k, tr: v });
        }
        hits.len() >= max_hits
    };
    match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs } => {
            'outer_rp: for g in game_dirs {
                let map = read_json_map(&g.join(RENPY_TL_RU));
                for (k, v) in map {
                    if push_if(k, v) {
                        break 'outer_rp;
                    }
                }
            }
        }
        crate::game_translate_engines::GameEngine::Unity { root, .. } => {
            for (k, v) in crate::game_translate_engines::unity_read_translations(&root) {
                if push_if(k, v) {
                    break;
                }
            }
        }
        crate::game_translate_engines::GameEngine::Unreal { .. } => {
            let mut full = false;
            for (k, v) in load_overrides(&app) {
                if push_if(k, v) {
                    full = true;
                    break;
                }
            }
            if !full {
                if let Some(tp) = tm_path(&app) {
                    for (k, v) in read_json_map(&tp) {
                        if push_if(k, v) {
                            break;
                        }
                    }
                }
            }
        }
    }
    Ok(hits)
}

#[tauri::command]
pub fn lt_renpy_tl_edit(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    orig: String,
    new_tr: String,
) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let trimmed_new = new_tr.trim().to_string();
    if orig.is_empty() || trimmed_new.is_empty() {
        return Err("Пустая строка перевода".into());
    }
    if let Some(op) = overrides_path(&app) {
        let mut ov = read_json_map(&op);
        ov.insert(orig.clone(), trimmed_new.clone());
        let _ = write_json_atomic(&op, &ov);
    }
    if let Some(tp) = tm_path(&app) {
        let mut tm = read_json_map(&tp);
        tm.insert(orig.clone(), trimmed_new.clone());
        let _ = write_json_atomic(&tp, &tm);
    }
    match eng {
        crate::game_translate_engines::GameEngine::RenPy { game_dirs } => {
            for g in game_dirs {
                let rp = g.join(RENPY_TL_RU);
                let mut map = read_json_map(&rp);
                map.insert(orig.clone(), trimmed_new.clone());
                write_json_atomic(&rp, &map)?;
            }
        }
        crate::game_translate_engines::GameEngine::Unity { root, .. } => {
            crate::game_translate_engines::unity_edit_translation(&root, &orig, &trimmed_new)?;
        }
        crate::game_translate_engines::GameEngine::Unreal { paks_dir, game_dir, .. } => {
            if let Ok(locres_files) = crate::game_translate_engines::extract_unreal_locres(&paks_dir, &game_dir) {
                let mut merged = tm_path(&app).as_deref().map(read_json_map).unwrap_or_default();
                for (k, v) in load_overrides(&app) {
                    merged.insert(k, v);
                }
                merged.insert(orig, trimmed_new);
                let _ = crate::game_translate_engines::write_unreal_patch_pak(&paks_dir, &locres_files, &merged);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn lt_renpy_tl_start(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    reextract: Option<bool>,
) -> Result<RenpyTlState, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let engine_kind = eng.kind().to_string();
    let engine_label = eng.label();

    match eng {
        crate::game_translate_engines::GameEngine::Unity { root, il2cpp, x64 } => {
            let key = job_key(&root);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };
            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);
            let cfg = load_config(&app);
            let glossary = load_glossary(&app);
            let overrides = load_overrides(&app);
            let app_bg = app.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();
            tauri::async_runtime::spawn(async move {
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(60))
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new());
                let tm_file = tm_path(&app_bg);
                let mut tm_map = tauri::async_runtime::spawn_blocking({
                    let tp = tm_file.clone();
                    move || tp.as_deref().map(read_json_map).unwrap_or_default()
                })
                .await
                .unwrap_or_default();
                let mut seed_pairs: Vec<(String, String)> = Vec::new();
                for (k, v) in &overrides {
                    seed_pairs.push((k.clone(), v.clone()));
                }
                for g in &glossary {
                    if !g.auto {
                        seed_pairs.push((g.src.clone(), g.dst.clone()));
                    }
                }
                for key_ui in [
                    "Start", "New Game", "Continue", "Load", "Save", "Options", "Settings",
                    "Preferences", "Back", "Return", "Quit", "Exit", "Yes", "No", "Cancel",
                    "Confirm", "Close", "Apply", "Reset", "Default", "Defaults", "On", "Off",
                    "Enabled", "Disabled", "Gallery", "Music", "Help", "About", "Credits",
                    "Extras", "History", "Skip", "Auto", "Main Menu", "Fullscreen", "Window",
                    "Display", "Audio", "Sound Volume", "Music Volume", "Voice Volume", "Mute All",
                ] {
                    if let Some(ru_ui) = builtin_ui_lookup(key_ui) {
                        seed_pairs.push((key_ui.to_string(), ru_ui.to_string()));
                    }
                }
                let res = crate::game_translate_engines::unity_install_and_sync(
                    &app_bg,
                    &client,
                    &root,
                    il2cpp,
                    x64,
                    &mut tm_map,
                    &seed_pairs,
                    |src, dst| {
                        if let Some(ov) = overrides.get(src) {
                            return ov.clone();
                        }
                        if let Some(gl) = glossary_exact_match(src, &glossary) {
                            return gl.to_string();
                        }
                        if let Some(ui) = builtin_ui_lookup(src) {
                            return ui.to_string();
                        }
                        let mut p = postprocess_ru(src, dst, cfg.colloquial);
                        if cfg.colloquial {
                            p = fix_dialogue_ty(src, &p);
                        }
                        p
                    },
                )
                .await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    if let Some(tp) = tm_file {
                        let _ = write_json_atomic(&tp, &tm_map);
                    }
                })
                .await;
                match res {
                    Ok(cnt) => {
                        tracker_bg.total.store(cnt, Ordering::Relaxed);
                        tracker_bg.translated.store(cnt, Ordering::Relaxed);
                        *tracker_bg.phase.lock().unwrap() = "done".into();
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                    }
                    Err(e) => {
                        *tracker_bg.phase.lock().unwrap() = "error".into();
                        *tracker_bg.error.lock().unwrap() = Some(e);
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                    }
                }
            });
            return Ok(initial);
        }
        crate::game_translate_engines::GameEngine::Unreal { root, paks_dir, game_dir } => {
            let key = job_key(&root);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };
            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);
            let cfg = load_config(&app);
            let app_bg = app.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();
            tauri::async_runtime::spawn(async move {
                let extracted = tauri::async_runtime::spawn_blocking({
                    let pd = paks_dir.clone();
                    let gd = game_dir.clone();
                    move || crate::game_translate_engines::extract_unreal_locres(&pd, &gd)
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let locres_files = match extracted {
                    Ok(v) => v,
                    Err(e) => {
                        *tracker_bg.phase.lock().unwrap() = "error".into();
                        *tracker_bg.error.lock().unwrap() = Some(e);
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                        return;
                    }
                };
                let mut seen = HashSet::new();
                let mut unique_strings = Vec::new();
                for lf in &locres_files {
                    for (s, _) in &lf.strings {
                        if is_translatable_line(s) && seen.insert(s.clone()) {
                            unique_strings.push(s.clone());
                        }
                    }
                }
                if unique_strings.is_empty() {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some("В файлах .locres не найдено английских строк".into());
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                    return;
                }
                let tm_file = tm_path(&app_bg);
                let tm_map = tauri::async_runtime::spawn_blocking({
                    let tp = tm_file.clone();
                    move || tp.as_deref().map(read_json_map).unwrap_or_default()
                })
                .await
                .unwrap_or_default();
                let shared_tm = Arc::new(Mutex::new(tm_map));
                let glossary = load_glossary(&app_bg);
                let overrides = load_overrides(&app_bg);
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(25))
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new());
                let total_all = unique_strings.len();
                tracker_bg.total.store(total_all, Ordering::Relaxed);
                *tracker_bg.started_at.lock().unwrap() = Instant::now();
                *tracker_bg.phase.lock().unwrap() = "translating".into();
                emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

                let mut ru_map: HashMap<String, String> = HashMap::with_capacity(total_all);
                let mut todo: Vec<TodoItem> = Vec::new();
                let mut cached_count = 0usize;
                {
                    let tm_guard = shared_tm.lock().unwrap();
                    for s in &unique_strings {
                        if let Some(ov_hit) = overrides.get(s) {
                            ru_map.insert(s.clone(), ov_hit.clone());
                            cached_count += 1;
                        } else if let Some(gl_hit) = glossary_exact_match(s, &glossary) {
                            ru_map.insert(s.clone(), gl_hit.to_string());
                            cached_count += 1;
                        } else if let Some(ui_hit) = builtin_ui_lookup(s) {
                            ru_map.insert(s.clone(), ui_hit.to_string());
                            cached_count += 1;
                        } else if let Some(hit) = tm_guard.get(s) {
                            let mut fixed = postprocess_ru(s, hit, cfg.colloquial);
                            if cfg.colloquial {
                                fixed = fix_dialogue_ty(s, &fixed);
                            }
                            ru_map.insert(s.clone(), fixed);
                            cached_count += 1;
                        } else if let Some(name_hit) = name_dict_lookup(s) {
                            ru_map.insert(s.clone(), name_hit);
                            cached_count += 1;
                        } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, 'U') {
                            ru_map.insert(s.clone(), phrase_hit);
                            cached_count += 1;
                        } else if let Some(base_hit) = base_dict_lookup(s) {
                            ru_map.insert(s.clone(), postprocess_ru(s, &base_hit, cfg.colloquial));
                            cached_count += 1;
                        } else {
                            let (mut shielded, mut tokens) = shield_text(s);
                            shielded = shield_glossary(&shielded, &mut tokens, &glossary);
                            shielded = preprocess_en_for_nmt(&shielded, &mut tokens, cfg.colloquial);
                            todo.push(TodoItem {
                                orig: s.clone(),
                                shielded,
                                tokens,
                                gender: 'U',
                                kind: "say".into(),
                            });
                        }
                    }
                }
                tracker_bg.cached.fetch_add(cached_count, Ordering::Relaxed);
                tracker_bg.translated.fetch_add(cached_count, Ordering::Relaxed);
                emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

                let shared_ru = Arc::new(Mutex::new(ru_map));
                if !todo.is_empty() {
                    let batches = build_batches(todo, MAX_BATCH_ITEMS);
                    let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
                    let mut handles = Vec::with_capacity(batches.len());
                    for (bidx, batch) in batches.into_iter().enumerate() {
                        if tracker_bg.cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        let Ok(permit) = sem.clone().acquire_owned().await else { break };
                        let client_c = client.clone();
                        let cfg_c = cfg.clone();
                        let tracker_c = tracker_bg.clone();
                        let ru_c = shared_ru.clone();
                        let tm_c = shared_tm.clone();
                        let app_c = app_bg.clone();
                        let key_c = key_bg.clone();
                        let h = tauri::async_runtime::spawn(async move {
                            let _permit = permit;
                            if tracker_c.cancel.load(Ordering::Relaxed) {
                                return;
                            }
                            let shielded_lines: Vec<String> = batch.iter().map(|it| it.shielded.clone()).collect();
                            match translate_batch_with_retry(&client_c, &shielded_lines, &cfg_c, bidx, &tracker_c.cancel).await {
                                Ok(translated_lines) => {
                                    let count = batch.len();
                                    let mut finals = Vec::with_capacity(count);
                                    for (it, tr) in batch.into_iter().zip(translated_lines.into_iter()) {
                                        let mut candidate = unshield_text(&tr, &it.tokens, &it.orig);
                                        if translation_is_suspect(&it.orig, &candidate) && !tracker_c.cancel.load(Ordering::Relaxed) {
                                            let single = [it.shielded.clone()];
                                            if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                                if let Some(first) = retried.into_iter().next() {
                                                    let alt = unshield_text(&first, &it.tokens, &it.orig);
                                                    if !translation_is_suspect(&it.orig, &alt) {
                                                        candidate = alt;
                                                    }
                                                }
                                            }
                                        }
                                        let mut polished = postprocess_ru(&it.orig, &candidate, cfg_c.colloquial);
                                        if cfg_c.colloquial {
                                            polished = fix_dialogue_ty(&it.orig, &polished);
                                        }
                                        finals.push((it.orig, polished));
                                    }
                                    {
                                        let mut rm = ru_c.lock().unwrap();
                                        let mut tm = tm_c.lock().unwrap();
                                        for (orig, polished) in finals {
                                            tm.insert(orig.clone(), polished.clone());
                                            rm.insert(orig, polished);
                                        }
                                    }
                                    tracker_c.translated.fetch_add(count, Ordering::Relaxed);
                                    tracker_c.newly_done.fetch_add(count, Ordering::Relaxed);
                                }
                                Err(e) => {
                                    if e != "cancelled" {
                                        tracker_c.failed.fetch_add(batch.len(), Ordering::Relaxed);
                                    }
                                }
                            }
                            emit_progress(&app_c, &key_c, &tracker_c.snapshot(true));
                        });
                        handles.push(h);
                    }
                    for h in handles {
                        let _ = h.await;
                    }
                }

                let final_ru = shared_ru.lock().unwrap().clone();
                let final_tm = shared_tm.lock().unwrap().clone();
                let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
                let write_res = tauri::async_runtime::spawn_blocking(move || {
                    if let Some(tp) = tm_file {
                        let _ = write_json_atomic(&tp, &final_tm);
                    }
                    if !final_ru.is_empty() {
                        crate::game_translate_engines::write_unreal_patch_pak(&paks_dir, &locres_files, &final_ru)?;
                        crate::game_translate_engines::unreal_save_meta(&paks_dir, total_all, final_ru.len(), locres_files.len());
                    }
                    Ok::<(), String>(())
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));

                if let Err(e) = write_res {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some(e);
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                } else {
                    *tracker_bg.phase.lock().unwrap() = if cancelled { "cancelled".into() } else { "done".into() };
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                }
            });
            return Ok(initial);
        }
        crate::game_translate_engines::GameEngine::RenPy { game_dirs: dirs } => {
            for g in &dirs {
                ensure_mod_installed(g)?;
            }
            let key = job_key(&dirs[0]);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };

            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);

            let cfg = load_config(&app);
            let force_extract = reextract.unwrap_or(false);
            let app_bg = app.clone();
            let dirs_bg = dirs.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();

            tauri::async_runtime::spawn(async move {
                let per_dir: Vec<(PathBuf, Vec<ExtractedItem>)> = tauri::async_runtime::spawn_blocking({
                    let ds = dirs_bg.clone();
                    move || {
                        let mut res = Vec::new();
                        for g in ds {
                            let mut existing = if force_extract { Vec::new() } else { load_extracted_items(&g) };
                            if existing.is_empty() {
                        let _ = run_game_init_extract(&g);
                        existing = load_extracted_items(&g);
                    }
                    if existing.is_empty() {
                        let raw = fallback_extract_from_rpy(&g);
                        if !raw.is_empty() {
                            let file_data = ExtractedStringsFile {
                                version: 1,
                                total: raw.len(),
                                strings: raw.clone(),
                                items: Vec::new(),
                            };
                            let _ = write_json_atomic(&g.join(RENPY_TL_STRINGS), &file_data);
                            existing = raw
                                .into_iter()
                                .map(|t| ExtractedItem { t, w: String::new(), k: "say".into() })
                                .collect();
                        }
                    }
                    if !existing.is_empty() {
                        res.push((g, existing));
                    }
                }
                res
            }
        })
        .await
        .unwrap_or_default();

        let total_all: usize = per_dir.iter().map(|(_, v)| v.len()).sum();
        if total_all == 0 {
            *tracker_bg.phase.lock().unwrap() = "error".into();
            *tracker_bg.error.lock().unwrap() = Some("Не удалось извлечь английские строки. Запустите игру один раз с включённым переводом и попробуйте снова.".into());
            tracker_bg.running.store(false, Ordering::Relaxed);
            emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
            return;
        }

        let tm_file = tm_path(&app_bg);
        let tm_map = tauri::async_runtime::spawn_blocking({
            let tp = tm_file.clone();
            move || tp.as_deref().map(read_json_map).unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        let shared_tm = Arc::new(Mutex::new(tm_map));
        let glossary = load_glossary(&app_bg);
        let overrides = load_overrides(&app_bg);
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        tracker_bg.total.store(total_all, Ordering::Relaxed);
        *tracker_bg.started_at.lock().unwrap() = Instant::now();
        *tracker_bg.phase.lock().unwrap() = "translating".into();
        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

        let mut all_strings_for_gl = Vec::new();
        for (game_bg, items) in per_dir {
            if tracker_bg.cancel.load(Ordering::Relaxed) {
                break;
            }
            let ru_path = game_bg.join(RENPY_TL_RU);
            let mut ru_map = if force_extract {
                HashMap::new()
            } else {
                tauri::async_runtime::spawn_blocking({
                    let rp = ru_path.clone();
                    move || read_json_map(&rp)
                })
                .await
                .unwrap_or_default()
            };

            let mut todo: Vec<TodoItem> = Vec::new();
            let mut cached_count = 0usize;
            {
                let tm_guard = shared_tm.lock().unwrap();
                for item in &items {
                    let s = &item.t;
                    let gender = speaker_gender(&item.w);
                    if let Some(ov_hit) = overrides.get(s) {
                        ru_map.insert(s.clone(), ov_hit.clone());
                        cached_count += 1;
                    } else if let Some(gl_hit) = glossary_exact_match(s, &glossary) {
                        ru_map.insert(s.clone(), gl_hit.to_string());
                        cached_count += 1;
                    } else if item.k == "ui" && builtin_ui_lookup(s).is_some() {
                        ru_map.insert(s.clone(), builtin_ui_lookup(s).unwrap().to_string());
                        cached_count += 1;
                    } else if ru_map.contains_key(s) {
                        cached_count += 1;
                    } else if let Some(hit) = tm_guard.get(s) {
                        let mut fixed = postprocess_ru(s, hit, cfg.colloquial);
                        if gender == 'F' {
                            fixed = fix_female_first_person(&fixed);
                        }
                        if item.k == "menu" {
                            fixed = fix_menu_choice(s, &fixed);
                        } else if cfg.colloquial {
                            fixed = fix_dialogue_ty(s, &fixed);
                        }
                        ru_map.insert(s.clone(), fixed);
                        cached_count += 1;
                    } else if let Some(name_hit) = name_dict_lookup(s) {
                        ru_map.insert(s.clone(), name_hit);
                        cached_count += 1;
                    } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, gender) {
                        ru_map.insert(s.clone(), phrase_hit);
                        cached_count += 1;
                    } else if let Some(base_hit) = base_dict_lookup(s) {
                        ru_map.insert(s.clone(), postprocess_ru(s, &base_hit, cfg.colloquial));
                        cached_count += 1;
                    } else {
                        let (mut shielded, mut tokens) = shield_text(s);
                        shielded = shield_glossary(&shielded, &mut tokens, &glossary);
                        shielded = preprocess_en_for_nmt(&shielded, &mut tokens, cfg.colloquial);
                        todo.push(TodoItem {
                            orig: s.clone(),
                            shielded,
                            tokens,
                            gender,
                            kind: item.k.clone(),
                        });
                    }
                }
            }
            if cfg.auto_glossary {
                all_strings_for_gl.extend(items.into_iter().map(|it| it.t));
            }

            tracker_bg.cached.fetch_add(cached_count, Ordering::Relaxed);
            tracker_bg.translated.fetch_add(cached_count, Ordering::Relaxed);
            if cached_count > 0 {
                let _ = write_json_atomic(&ru_path, &ru_map);
            }
            emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

            if todo.is_empty() {
                continue;
            }

            let batches = build_batches(todo, MAX_BATCH_ITEMS);
            let shared_ru = Arc::new(Mutex::new(ru_map));
            let batches_done = Arc::new(AtomicUsize::new(0));
            let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
            let mut handles = Vec::with_capacity(batches.len());

            for (bidx, batch) in batches.into_iter().enumerate() {
                if tracker_bg.cancel.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(permit) = sem.clone().acquire_owned().await else { break };
                let client_c = client.clone();
                let cfg_c = cfg.clone();
                let tracker_c = tracker_bg.clone();
                let ru_c = shared_ru.clone();
                let tm_c = shared_tm.clone();
                let done_c = batches_done.clone();
                let rp_c = ru_path.clone();
                let app_c = app_bg.clone();
                let key_c = key_bg.clone();

                let h = tauri::async_runtime::spawn(async move {
                    let _permit = permit;
                    if tracker_c.cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let shielded_lines: Vec<String> = batch.iter().map(|it| it.shielded.clone()).collect();
                    match translate_batch_with_retry(&client_c, &shielded_lines, &cfg_c, bidx, &tracker_c.cancel).await {
                        Ok(translated_lines) => {
                            let count = batch.len();
                            let mut finals: Vec<(String, String)> = Vec::with_capacity(count);
                            for (it, tr) in batch.into_iter().zip(translated_lines.into_iter()) {
                                let mut candidate = unshield_text(&tr, &it.tokens, &it.orig);
                                if translation_is_suspect(&it.orig, &candidate) && !tracker_c.cancel.load(Ordering::Relaxed) {
                                    let single = [it.shielded.clone()];
                                    if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                        if let Some(first) = retried.into_iter().next() {
                                            let alt = unshield_text(&first, &it.tokens, &it.orig);
                                            if !translation_is_suspect(&it.orig, &alt) {
                                                candidate = alt;
                                            }
                                        }
                                    }
                                }
                                let mut polished = postprocess_ru(&it.orig, &candidate, cfg_c.colloquial);
                                if it.gender == 'F' {
                                    polished = fix_female_first_person(&polished);
                                }
                                if it.kind == "menu" {
                                    polished = fix_menu_choice(&it.orig, &polished);
                                } else if cfg_c.colloquial {
                                    polished = fix_dialogue_ty(&it.orig, &polished);
                                }
                                finals.push((it.orig, polished));
                            }
                            {
                                let mut rm = ru_c.lock().unwrap();
                                let mut tm = tm_c.lock().unwrap();
                                for (orig, polished) in finals {
                                    tm.insert(orig.clone(), polished.clone());
                                    rm.insert(orig, polished);
                                }
                            }
                            tracker_c.translated.fetch_add(count, Ordering::Relaxed);
                            tracker_c.newly_done.fetch_add(count, Ordering::Relaxed);
                        }
                        Err(e) => {
                            if e != "cancelled" {
                                tracker_c.failed.fetch_add(batch.len(), Ordering::Relaxed);
                            }
                        }
                    }
                    let finished = done_c.fetch_add(1, Ordering::Relaxed) + 1;
                    if finished % 6 == 0 {
                        let snapshot_map = ru_c.lock().unwrap().clone();
                        let _ = tauri::async_runtime::spawn_blocking(move || {
                            let _ = write_json_atomic(&rp_c, &snapshot_map);
                        })
                        .await;
                    }
                    emit_progress(&app_c, &key_c, &tracker_c.snapshot(true));
                });
                handles.push(h);
            }

            for h in handles {
                let _ = h.await;
            }

            let final_ru = shared_ru.lock().unwrap().clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let _ = write_json_atomic(&ru_path, &final_ru);
            })
            .await;
        }

        let final_tm = shared_tm.lock().unwrap().clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Some(tp) = tm_file {
                let _ = write_json_atomic(&tp, &final_tm);
            }
        })
        .await;

        let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
        if !cancelled && cfg.auto_glossary && !all_strings_for_gl.is_empty() {
            let _ = auto_learn_glossary(&app_bg, &client, &cfg, &all_strings_for_gl, &tracker_bg.cancel).await;
        }
        *tracker_bg.phase.lock().unwrap() = if cancelled { "cancelled".into() } else { "done".into() };
        tracker_bg.running.store(false, Ordering::Relaxed);
        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
    });

            Ok(initial)
        }
    }
}
