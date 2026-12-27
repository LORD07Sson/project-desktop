use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use crate::translate::renpy::engine::match_case;

const RENPY_BASE_DICT: &str = include_str!("data/base_dict.tsv");
const RENPY_FORMS: &str = include_str!("data/forms_ru.tsv");
const RENPY_NAMES_DICT: &str = include_str!("data/names_dict.tsv");
/// Пол ещё ~80 тысяч имён без русского написания: имена США и Британии (статистика рождений),
/// имена разных стран из Wikidata и герои наших игр. `U` — имя бывает и мужским, и женским.
const RENPY_NAME_GENDER: &str = include_str!("data/name_gender.tsv");

pub(crate) fn base_dict() -> &'static HashMap<&'static str, &'static str> {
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

#[derive(Default)]
pub(crate) struct Forms {
    pub(crate) short: HashMap<String, (&'static str, &'static str)>,
    pub(crate) short_one: HashMap<String, String>,
    pub(crate) verb: HashMap<String, (usize, usize)>,
    pub(crate) verbs: Vec<Vec<String>>,
    pub(crate) verb_unsure: HashSet<String>,
    pub(crate) adj: HashMap<String, (usize, usize)>,
    pub(crate) adjs: Vec<Vec<String>>,
    pub(crate) order: HashMap<String, &'static str>,
    pub(crate) order_pl: HashMap<String, &'static str>,
}

fn paradigm(stem: &str, ends: &[&str], at: usize, index: &mut HashMap<String, (usize, usize)>) -> Vec<String> {
    let mut out = Vec::with_capacity(ends.len());
    for (slot, end) in ends.iter().enumerate() {
        if *end == "-" {
            out.push(String::new());
            continue;
        }
        let unsure = end.starts_with('~');
        let word = format!("{stem}{}", end.trim_start_matches('~'));
        if !unsure {
            index.entry(word.replace('ё', "е")).or_insert((at, slot));
        }
        out.push(word);
    }
    out
}

pub(crate) fn forms() -> &'static Forms {
    static FORMS: OnceLock<Forms> = OnceLock::new();
    FORMS.get_or_init(|| {
        let mut f = Forms::default();
        for line in RENPY_FORMS.lines() {
            let cols: Vec<&'static str> = line.split('\t').collect();
            match cols.as_slice() {
                ["s", pl, m, w] => {
                    f.short.entry(pl.replace('ё', "е")).or_insert((*m, *w));
                    for one in [m, w] {
                        f.short_one.entry(one.replace('ё', "е")).or_insert_with(|| pl.to_string());
                    }
                }
                ["c", stem, ends @ ..] if ends.len() == 9 => {
                    let at = f.verbs.len();
                    f.verbs.push(paradigm(stem, ends, at, &mut f.verb));
                    f.verb_unsure.extend(ends.iter().filter_map(|e| e.strip_prefix('~')).map(|e| format!("{stem}{e}").replace('ё', "е")));
                }
                ["a", stem, ends @ ..] if ends.len() == 3 => {
                    let at = f.adjs.len();
                    f.adjs.push(paradigm(stem, ends, at, &mut f.adj));
                }
                ["i", from, to] => {
                    f.order.entry(from.replace('ё', "е")).or_insert(*to);
                }
                ["j", from, to] => {
                    f.order_pl.entry(from.replace('ё', "е")).or_insert(*to);
                }
                _ => {}
            }
        }
        f
    })
}

pub(crate) fn names_dict() -> &'static HashMap<&'static str, (&'static str, char)> {
    static NAMES: OnceLock<HashMap<&'static str, (&'static str, char)>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut m = HashMap::with_capacity(2700);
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

pub(crate) fn name_gender_big() -> &'static HashMap<&'static str, char> {
    static NAMES: OnceLock<HashMap<&'static str, char>> = OnceLock::new();
    NAMES.get_or_init(|| {
        RENPY_NAME_GENDER
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .filter_map(|(k, g)| g.chars().next().map(|g| (k, g)))
            .collect()
    })
}

pub(crate) fn fold_latin(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' => 'A',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'È' | 'É' | 'Ê' | 'Ë' => 'E',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'Ì' | 'Í' | 'Î' | 'Ï' => 'I',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => 'o',
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' => 'O',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'Ù' | 'Ú' | 'Û' | 'Ü' => 'U',
            'ý' | 'ÿ' => 'y',
            'Ý' => 'Y',
            'ñ' => 'n',
            'Ñ' => 'N',
            'ç' => 'c',
            'Ç' => 'C',
            _ => c,
        })
        .collect()
}

pub(crate) fn name_dict_lookup(s: &str) -> Option<String> {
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

pub(crate) fn phrasebook_lookup(s: &str, colloquial: bool, gender: char, scene_nsfw: bool) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.len() > 64 {
        return None;
    }
    let punct_start: String = trimmed
        .chars()
        .take_while(|c| matches!(c, '.' | '…'))
        .collect();
    let without_start = &trimmed[punct_start.len()..];
    let punct_end: String = without_start
        .chars()
        .rev()
        .take_while(|c| matches!(c, '.' | '!' | '?' | '…'))
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let core = without_start.trim_end_matches(|c: char| matches!(c, '.' | '!' | '?' | '…')).trim();
    let low = core.to_ascii_lowercase().replace(['’', '‘'], "'");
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
        "fuck you" if colloquial => "Иди нахуй",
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
        "swallow it" if colloquial && scene_nsfw => "Глотай",
        "swallow it" => "Проглоти это",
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
        "cum inside me" | "cum in me" if colloquial => "Кончай в меня",
        "cum inside" if colloquial => "Кончай внутрь",
        "don't pull out" | "dont pull out" if colloquial => "Не вытаскивай",
        "pull out" if colloquial && scene_nsfw => "Вытаскивай",
        "cum for me" if colloquial => "Кончай для меня",
        "cum for us" if colloquial => "Кончай для нас",
        "cum with me" if colloquial => "Кончай со мной",
        "cum on my face" if colloquial => "Кончай мне на лицо",
        "cum on my tits" if colloquial => "Кончай мне на сиськи",
        "enjoy" => "Наслаждайся",
        "enjoying yourself" => "Получаешь удовольствие",
        "i'm in" | "im in" if !scene_nsfw => "Я в деле",
        "you're close" | "youre close" if scene_nsfw => "Ты уже на грани",
        "so close" if scene_nsfw => "Уже почти",
        "w-wait" => "П-погоди",
        "fill me up" if colloquial => "Наполни меня до краёв",
        "spread your legs" if colloquial => "Раздвинь ножки",
        "beg for it" if colloquial => "Умоляй об этом",
        "say my name" => "Назови моё имя",
        "look at me" => "Посмотри на меня",
        "eyes on me" => "Смотри на меня",
        "my eyes are up here" => "Мои глаза вообще-то выше",
        "screw you" if colloquial => "Иди нахуй",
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
        "h-harder" => "С-сильнее",
        "deeper" => "Глубже",
        "locked" => "Заперто",
        "i'm soaking wet" | "im soaking wet" => if fem { "Я вся мокрая" } else { "Я весь мокрый" },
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
        "you're fucking kidding me" | "youre fucking kidding me" | "you are fucking kidding me" => "Да ты издеваешься",
        "you're kidding me" | "youre kidding me" | "you are kidding me" => "Да ты шутишь",
        "you're kidding" | "youre kidding" => "Ты шутишь",
        "are you okay" | "are you ok" => "Ты в порядке",
        "are you sure" => "Точно",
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
        "i get it" | "got it" => if fem { "Поняла" } else if gender == 'M' { "Понял" } else { "Ясно" },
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
        "you're right" | "youre right" => "Твоя правда",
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
        "wait for you" if !punct_start.is_empty() => if fem { "ждала тебя" } else { "ждал тебя" },
        "wait for you" => "Подожду тебя",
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
        "i'm close" | "im close" if colloquial && scene_nsfw => "Я сейчас кончу",
        "i'm close" | "im close" => "Я уже близко",
        "i'm cumming" | "im cumming" if colloquial => "Я кончаю",
        "i came" if colloquial && scene_nsfw => if fem { "Я кончила" } else { "Я кончил" },
        "i came" => if fem { "Я пришла" } else { "Я пришёл" },
        "i'm wet" | "im wet" if colloquial && scene_nsfw => "Я вся мокрая",
        "i'm so wet" | "im so wet" if colloquial && scene_nsfw => "Я вся такая мокрая",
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
        "who" => "Кто",
        "well" if punct_end.contains('?') => "Ну",
        "well" if punct_end.contains('.') || punct_end.contains('…') => "Ну",
        "huh" if punct_end.contains('?') => "А",
        "huh" => "Хм",
        "deal" if punct_end.contains('?') => "По рукам",
        "deal" if !punct_end.is_empty() => "Договорились",
        "right" if punct_end.contains('?') => "Правда",
        "right" if !punct_end.is_empty() => "Верно",
        "fine" if !punct_end.is_empty() => "Ладно",
        "great" if punct_end == "..." || punct_end == "…" => "Ну отлично",
        "great" => "Отлично",
        "done" => "Готово",
        "true" => "Правда",
        "fair" => "Справедливо",
        "nice" => "Отлично",
        "sweet" if !punct_end.is_empty() => "Класс",
        "perfect" => "Идеально",
        "amazing" => "Потрясающе",
        "wonderful" => "Чудесно",
        "weird" | "strange" | "odd" => "Странно",
        "funny" if !punct_end.is_empty() => "Забавно",
        "crazy" | "insane" if !punct_end.is_empty() => "Безумие",
        "terrible" | "awful" | "horrible" if !punct_end.is_empty() => "Ужасно",
        "wait" => "Подожди",
        "move" if !punct_end.is_empty() => "Шевелись",
        "run" if !punct_end.is_empty() => "Беги",
        "stay" if !punct_end.is_empty() => "Останься",
        "listen" if !punct_end.is_empty() => "Слушай",
        "look" if !punct_end.is_empty() => "Смотри",
        "help" if punct_end.contains('!') => "Помогите",
        "die" if punct_end.contains('!') => "Сдохни",
        "whoa" | "woah" => "Ого",
        "pardon" if punct_end.contains('?') => "Простите",
        "besides" => "К тому же",
        "duh" => "Ещё бы",
        "meh" => "Ну такое",
        "yikes" => "Ой-ой",
        "err" => "Э-э",
        "yeah, right" | "yeah right" => "Ага, щас",
        "as if" => "Щас прям",
        "fat chance" => "Держи карман шире",
        "in your dreams" => "Губу закатай",
        "dream on" => "Мечтай дальше",
        "when pigs fly" => "Когда рак на горе свистнет",
        "like hell" | "like hell i will" => "Черта с два",
        "the hell i will" | "the hell i am" => "Ещё чего",
        "my ass" if colloquial => "Щас прям",
        "bite me" => "Выкуси",
        "kiss my ass" if colloquial => "Поцелуй меня в зад",
        "you don't say" | "you dont say" => "Да что ты говоришь",
        "no shit, sherlock" | "no shit sherlock" if colloquial => "Да ладно, Шерлок",
        "thank you, captain obvious" | "thanks, captain obvious" => "Спасибо, Кэп",
        "color me shocked" | "colour me shocked" | "color me surprised" | "colour me surprised" => "Надо же, какой сюрприз",
        "what a shocker" | "big surprise" => "Вот уж неожиданность",
        "oh, joy" | "oh joy" => "Ну надо же, какое счастье",
        "oh, great" | "oh great" | "just great" => "Ну просто прекрасно",
        "oh, wonderful" | "oh wonderful" => "Чудесно, просто блеск",
        "gee, thanks" | "gee thanks" => "Ну спасибочки",
        "real smooth" | "smooth move" => "Ловко, ничего не скажешь",
        "way to go, genius" | "nice job, genius" | "good job, genius" => "Ну ты гений, конечно",
        "tell me about it" => "И не говори",
        "good one" => "Засчитано",
        "nice try" => "Хорошая попытка",
        "very funny" | "ha-ha, very funny" | "haha, very funny" => "Ага, обхохочешься",
        "look who's talking" | "look whos talking" => "И кто бы говорил",
        "speak for yourself" => "За себя говори",
        "don't push it" | "dont push it" | "don't push your luck" | "dont push your luck" => "Не наглей",
        "get over yourself" => "Корону поправь",
        "read the room" => "Чувствуй момент",
        "weird flex, but okay" | "weird flex, but ok" => "Странный повод для гордости, ну да ладно",
        "weird flex" => "Странные понты",
        "famous last words" => "Ага, сглазь ещё",
        "hold my beer" => "Подержи моё пиво",
        "asking for a friend" => "Друг спрашивает",
        "that's what she said" | "thats what she said" => "Так она и сказала",
        "plot twist" => "Вот это поворот",
        "spoiler alert" => "Осторожно, спойлер",
        "skill issue" => "Дело в кривых руках",
        "no cap" => "Без шуток",
        "deadass" => "На полном серьёзе",
        "touch grass" | "go touch grass" => "Выйди траву потрогай",
        "too much information" | "tmi" => "Лишние подробности",
        "nailed it" => "В точку",
        "beat it" => "Проваливай",
        "busted" if !punct_end.is_empty() => "С поличным",
        "based" if !punct_end.is_empty() => "База",
        "phrasing" if !punct_end.is_empty() => "Звучит двусмысленно",
        "shocking" if punct_end == "." || punct_end == "..." || punct_end == "…" => "Вот уж неожиданность",
        "fascinating" if punct_end == "." || punct_end == "..." || punct_end == "…" => "Увлекательно до жути",
        "psych" | "sike" if punct_end.contains('!') => "Шутка, а вот и нет",
        "jinx" if punct_end.contains('!') => "Одновременно",
        "nuts" if !punct_end.is_empty() => "С ума сойти",
        "oof" => "Уф",
        "sheesh" => "Ничего себе",
        "bruh" => "Ну блин",
        "rip" if !punct_end.is_empty() => "Помянем",
        "oh, you're horny" | "oh, youre horny" | "oh you're horny" | "oh, you're honry" | "oh, youre honry" | "oh you're honry" | "oh, you horny" | "oh, you honry" if colloquial => "Оу, ты хорни",
        "you're horny" | "youre horny" | "you horny" | "you're honry" | "youre honry" | "you honry" | "are you horny" | "are you honry" if colloquial => "Ты хорни",
        "so horny" | "so honry" if colloquial => "Так хорни",
        "horny" | "honry" | "horni" if colloquial && !punct_end.is_empty() && punct_start.is_empty() => "Хорни",
        "bonk, go to horny jail" | "bonk go to horny jail" => "Бонк, в хорни-тюрьму",
        "go to horny jail" => "В хорни-тюрьму",
        "horny jail" => "Хорни-тюрьма",
        "who asked" => "А кто спрашивал",
        "didn't ask" | "didnt ask" => "Никто не спрашивал",
        "cry about it" => "Поплачь об этом",
        "cope and seethe" => "Терпи и гори",
        "cope" if !punct_end.is_empty() => "Смирись",
        "thanks for nothing" => "Вот уж спасибо",
        "nice going" => "Отлично сработано, ничего не скажешь",
        "say less" => "Ни слова больше",
        "bet" if !punct_end.is_empty() => "Замётано",
        "for real" | "fr" | "fr fr" => "Серьёзно",
        "lmao" | "lmfao" | "rofl" => "Ору",
        "i can't even" | "i cant even" => "У меня просто слов нет",
        "big mood" => "Лютая жиза",
        "mood" if !punct_end.is_empty() => "Жиза",
        "same" if !punct_end.is_empty() => "Жиза",
        "valid" if !punct_end.is_empty() => "По делу",
        "classic" if !punct_end.is_empty() => "Классика",
        "delulu" => "Делюлу",
        "cringe" | "so cringe" | "that's cringe" | "thats cringe" => "Кринж",
        "big yikes" => "Лютая жесть",
        "let him cook" => "Дай ему раздать",
        "let her cook" => "Дай ей раздать",
        "let me cook" => "Дай мне раздать",
        "i'm cooked" | "im cooked" => "Мне хана",
        "we're cooked" | "were cooked" => "Нам хана",
        "you're cooked" | "youre cooked" => "Тебе хана",
        "sus" if !punct_end.is_empty() => "Подозрительно",
        "bussin" | "that's bussin" | "thats bussin" => "Имба",
        "goated" if !punct_end.is_empty() => "Имба",
        "slay" if !punct_end.is_empty() => "Красота",
        "mid" if !punct_end.is_empty() => "Проходняк",
        "real" if !punct_end.is_empty() => "Жиза",
        "cap" if colloquial && !punct_end.is_empty() => "Пиздёж",
        "cap" if !punct_end.is_empty() => "Враньё",
        "bitch" if colloquial && !punct_end.is_empty() => "Блядина",
        "fucking bitch" if colloquial => "Блядина",
        "out of pocket" => "Перебор",
        "unhinged" if !punct_end.is_empty() => "Отбито",
        "bold of you to assume" => "Смелое предположение",
        "don't waste my time" | "dont waste my time" => "Не трать моё время",
        "spare me" => "Избавь меня от этого",
        "save it" => "Оставь при себе",
        "how pathetic" => "Как жалко",
        "pathetic" if !punct_end.is_empty() => "Жалкое зрелище",
        "not my problem" => "Не моя проблема",
        "step aside" => "Отойди с дороги",
        "move along" => "Проходи мимо",
        "as you wish" => "Как пожелаешь",
        "if you insist" => "Если настаиваешь",
        "watch your tone" => "Следи за тоном",
        "know your place" => "Знай своё место",
        "don't test me" | "dont test me" => "Не испытывай моё терпение",
        "none of your business" => "Не твоё дело",
        "stay out of this" => "Не лезь в это",
        "drop it" => "Закрыли тему",
        "i'm here for you" | "im here for you" => "Я рядом",
        "count on me" => "Можешь на меня рассчитывать",
        "you got this" | "you've got this" => "Ты справишься",
        "hang in there" => "Держись",
        "cheer up" => "Не вешай нос",
        "it'll be okay" | "it will be okay" | "everything will be okay" => "Всё будет хорошо",
        "thank goodness" => "Слава богу",
        "don't beat yourself up" | "dont beat yourself up" => "Не кори себя",
        "i owe you one" => "Я перед тобой в долгу",
        "anytime" if !punct_end.is_empty() => "В любое время",
        "go to hell" => "Катись к чёрту",
        "burn in hell" => "Гори в аду",
        "rot in hell" => "Сгниёшь в аду",
        "drop dead" => "Сдохни",
        "how dare you" => "Да как ты смеешь",
        "the nerve" | "what nerve" | "what a nerve" | "such nerve" | "the audacity" | "the gall" => "Какая наглость",
        "the nerve of this guy" | "the nerve of him" => "Ну и наглость с его стороны",
        "the nerve of this girl" | "the nerve of her" => "Ну и наглость с её стороны",
        "the nerve of you" => "Ну и наглость с твоей стороны",
        "get your hands off me" => "Убери от меня руки",
        "hands off" => "Руки прочь",
        "back off" => "Отвали",
        "get lost" => "Проваливай",
        "shut your mouth" | "shut your trap" => "Закрой рот",
        "don't mess with me" | "dont mess with me" => "Не связывайся со мной",
        "you'll pay for this" | "youll pay for this" => "Ты за это поплатишься",
        "i've had enough" | "ive had enough" => "С меня хватит",
        "that's the last straw" | "thats the last straw" => "Это последняя капля",
        "what is wrong with you" | "what's wrong with you" | "whats wrong with you" => "Да что с тобой не так",
        "what the hell is wrong with you" => "Какого чёрта с тобой не так",
        "are you out of your mind" => "Ты в своём уме",
        "you piece of shit" if colloquial => "Кусок дерьма",
        "you son of a bitch" if colloquial => "Сукин ты сын",
        "you bastard" if colloquial => "Вот же ублюдок",
        "i'm losing it" | "im losing it" => "У меня уже крыша едет",
        "hehehe" => "Хе-хе-хе",
        "ehehe" => "Э-хе-хе",
        "mwahaha" => "Муа-ха-ха",
        "bahaha" => "Бугага",
        "teehee" => "Хи-хи",
        "don't get the wrong idea" | "dont get the wrong idea" => "Только не подумай лишнего",
        "shut up, idiot" | "shut up idiot" => "Заткнись, придурок",
        "baka" if !punct_end.is_empty() => "Дурак",
        "hmph" => "Хмпф",
        "pervert" if !punct_end.is_empty() => "Извращенец",
        "hurt me" if colloquial => "Сделай мне больно",
        "punish me" if colloquial => "Накажи меня",
        "be rough" | "be rough with me" if colloquial => "Будь со мной пожёстче",
        "use me" if colloquial => "Используй меня",
        "break me" if colloquial => "Сломай меня",
        "ruin me" if colloquial => "Испорть меня",
        "make me beg" if colloquial => "Заставь меня умолять",
        "not enough" | "it's not enough" => "Мне мало",
        "never enough" => "Всегда мало",
        "i need more" | "give me more" => "Мне нужно ещё",
        "all night" => "Всю ночь",
        "round two" => "Второй раунд",
        "can't get enough" | "i can't get enough" => "Никак не могу насытиться",
        "kneel" if !punct_end.is_empty() => "На колени",
        "obey me" => "Подчинись мне",
        "crawl" if !punct_end.is_empty() => "Ползи",
        "who gave you permission" => "Кто тебе вообще разрешил",
        "you belong to me" => "Ты принадлежишь мне",
        "stay back" => "Не подходи",
        "don't hurt me" | "dont hurt me" => "Не делай мне больно",
        "please no" | "please, no" => "Прошу, не надо",
        "get away from me" => "Отойди от меня",
        "forgive me" => "Прости меня",
        "don't leave me" | "dont leave me" => "Не бросай меня",
        "like what you see" => "Нравится то, что видишь",
        "bad boy" => "Плохой мальчик",
        "don't look at me" | "dont look at me" => "Не смотри на меня",
        "gross" => "Фу",
        "figures" if !punct_end.is_empty() => "Ожидаемо",
        "noted" => "Принято",
        "jealous" if punct_end.contains('?') => "Ревнуешь",
        "smooth" if !punct_end.is_empty() => "Ловко",
        "nice save" | "good save" | "smooth save" => "Ловко вышло",
        "oh, nice save" | "oh nice save" | "ah, nice save" | "ah nice save" => "Ох, ловко вышло",
        "kidding" if !punct_end.is_empty() => "Шучу",
        "rude" if !punct_end.is_empty() => "Грубо",
        "morning" if !punct_end.is_empty() => "Доброе утро",
        "ready" if punct_end.contains('?') => "Готовы",
        "correct" if !punct_end.is_empty() => "Верно",
        "tsk" => "Тц",
        "tsk, tsk" | "tsk tsk" => "Ай-ай-ай",
        "now now" | "now, now" => "Ну-ну",
        "my my" | "my, my" => "Ой-ой",
        "stunning" if !punct_end.is_empty() => "Потрясающе",
        "leave" if !punct_end.is_empty() => "Уходи",
        "it's" if !punct_end.is_empty() => "Это",
        "its" if punct_end == "..." || punct_end == "…" => "Это",
        "off" if punct_end.contains('!') => "Прочь",
        "no way in hell" => "Ни за что на свете",
        "then do it" => "Тогда сделай это",
        "don't get cocky" => "Не зазнавайся",
        "typical" if !punct_end.is_empty() => "Типично",
        "beautiful" | "pretty" if !punct_end.is_empty() => "Красиво",
        "cute" if !punct_end.is_empty() => "Мило",
        "romantic" if !punct_end.is_empty() => "Романтично",
        "predictable" if !punct_end.is_empty() => "Предсказуемо",
        "wrong" if !punct_end.is_empty() => "Неверно",
        "worse" if !punct_end.is_empty() => "Хуже",
        "more" if !punct_end.is_empty() => "Ещё",
        "that" if !punct_end.is_empty() => "Это",
        "begone" => "Прочь",
        "out" if punct_end.contains('!') => "Вон",
        "bow" if punct_end.contains('!') => "Поклонись",
        "say" if punct_end.starts_with("..") || punct_end == "…" => "Слушай",
        "sad" if punct_end.contains('?') => "Грустно",
        "lonely" if punct_end.contains('?') => "Одиноко",
        "close" if punct_end.contains('?') => "Близко",
        w if w.len() > 4 && w.strip_prefix('m').and_then(|r| r.strip_suffix("re")).is_some_and(|o| o.bytes().all(|b| b == b'o')) => "Ещёёё",
        _ => return None,
    };
    let mut cased = match_case(core, ru);
    if !punct_start.is_empty() && core.chars().next().is_some_and(char::is_lowercase) {
        let mut chs = cased.chars();
        if let Some(first) = chs.next() {
            cased = first.to_lowercase().chain(chs).collect();
        }
    }
    Some(format!("{punct_start}{cased}{punct_end}"))
}

pub(crate) fn builtin_ui_lookup(s: &str) -> Option<&'static str> {
    match s.trim() {
        "Back" => Some("Назад"),
        "History" => Some("История"),
        "Log" => Some("История"),
        "Text Log" => Some("История"),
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

pub(crate) fn game_ui_lookup(s: &str) -> Option<&'static str> {
    match s.trim() {
        "Stock" => Some("Запас"),
        "Guts" | "GUTS" => Some("Смелость"),
        "Train Guts" => Some("Тренировать смелость"),
        "Cheats" => Some("Читы"),
        "Restock" => Some("Пополнить"),
        "Rent" => Some("Аренда"),
        "Tutorial" => Some("Обучение"),
        "Upgrade" => Some("Улучшить"),
        "Downgrade" => Some("Понизить"),
        "Capacity" => Some("Вместимость"),
        "Total" => Some("Итого"),
        "Impact" => Some("Влияние"),
        "Income" => Some("Доход"),
        "Income X" => Some("Доход ×"),
        "Item" => Some("Предмет"),
        "Employees" => Some("Сотрудники"),
        "Staff" => Some("Персонал"),
        "Manage" => Some("Управление"),
        "Wait" => Some("Подождать"),
        "Complete" => Some("Завершено"),
        "Make Out" => Some("Целоваться"),
        "Makeout" => Some("Целоваться"),
        "Spooning" => Some("Ложечкой"),
        "Riding" => Some("Верхом"),
        "Prone Bone" => Some("Лёжа на животе"),
        "Sideways Doggy" => Some("Раком на боку"),
        "Nursing Handjob" => Some("Дрочка с кормлением грудью"),
        "Leglock Missionary" => Some("Миссионерская с захватом ногами"),
        "Choking Missionary" => Some("Миссионерская с удушением"),
        "Couch Missionary" => Some("Миссионерская на диване"),
        "Seated Cowgirl" => Some("Наездница сидя"),
        "Kissing Cowgirl" => Some("Наездница с поцелуями"),
        "Tailjob" => Some("Дрочка хвостом"),
        "Petting / Spooning" => Some("Петтинг / ложечкой"),
        "Uniform Threesome" => Some("Тройничок в форме"),
        "Bedroom" => Some("Спальня"),
        "Living Room" => Some("Гостиная"),
        "Lounge" => Some("Гостиная"),
        "Kitchen" => Some("Кухня"),
        "Bathroom" => Some("Ванная"),
        "Hallway" => Some("Коридор"),
        "Home" => Some("Дом"),
        "Map" => Some("Карта"),
        "Town" => Some("Город"),
        "Park" => Some("Парк"),
        "Cafe" => Some("Кафе"),
        "Bar" => Some("Бар"),
        "Shop" => Some("Магазин"),
        "Beach" => Some("Пляж"),
        "Diner" => Some("Закусочная"),
        "Aquarium" => Some("Океанариум"),
        "Theater" => Some("Театр"),
        "Library" => Some("Библиотека"),
        "College" => Some("Колледж"),
        "Offices" => Some("Офисы"),
        "Office" => Some("Офис"),
        _ => None,
    }
}

pub(crate) fn base_dict_lookup(s: &str) -> Option<String> {
    if let Some(line) = crate::translate::renpy::people::animal_line(s) {
        return Some(line);
    }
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
