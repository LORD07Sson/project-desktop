use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::translate::renpy::dict::{base_dict, names_dict};
use crate::translate::renpy::edits::{AtEntry, EditIndex};
use crate::translate::renpy::engine::{
    capitalize_first, en_lower, is_in_base_dict_or_inflected, is_word_char,
    match_case, ExtractedItem, GameTerm,
};
use crate::translate::renpy::gender::{sounds_like, split, strip_tags, Kind};
use crate::translate::renpy::script::ScriptEntry;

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

fn glossary_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_glossary.json"))
}

fn transliterate_surname_ru(surname: &str) -> Option<String> {
    if let Some(&(ru, _)) = names_dict().get(surname) {
        return Some(ru.to_string());
    }
    const SURNAMES: &[(&str, &str)] = &[
        ("Sparrow", "Спэрроу"), ("Graves", "Грейвс"), ("Black", "Блэк"), ("White", "Уайт"),
        ("Green", "Грин"), ("Brown", "Браун"), ("Gray", "Грей"), ("Grey", "Грей"),
        ("Stone", "Стоун"), ("Wolf", "Вульф"), ("Fox", "Фокс"), ("Frost", "Фрост"),
        ("Snow", "Сноу"), ("Storm", "Сторм"), ("Winter", "Уинтер"), ("Summer", "Саммер"),
        ("Spring", "Спринг"), ("King", "Кинг"), ("Knight", "Найт"), ("Bishop", "Бишоп"),
        ("Prince", "Принс"), ("Duke", "Дьюк"), ("Baker", "Бейкер"), ("Miller", "Миллер"),
        ("Cook", "Кук"), ("Fisher", "Фишер"), ("Hunter", "Хантер"), ("Taylor", "Тейлор"),
        ("Walker", "Уокер"), ("Parker", "Паркер"), ("Cooper", "Купер"), ("Carter", "Картер"),
        ("Mason", "Мейсон"), ("Turner", "Тёрнер"), ("Hill", "Хилл"), ("Wood", "Вуд"),
        ("Woods", "Вудс"), ("Cross", "Кросс"), ("Field", "Филд"), ("Fields", "Филдс"),
        ("Bell", "Белл"), ("Banks", "Бэнкс"), ("Brooks", "Брукс"), ("Burns", "Бёрнс"),
        ("Bush", "Буш"), ("Church", "Чёрч"), ("Cole", "Коул"), ("Crane", "Крейн"),
        ("Ford", "Форд"), ("Glass", "Гласс"), ("Gold", "Голд"), ("Hall", "Холл"),
        ("Hart", "Харт"), ("Head", "Хед"), ("Hood", "Худ"), ("Hunt", "Хант"),
        ("Lane", "Лейн"), ("Long", "Лонг"), ("Love", "Лав"), ("Marsh", "Марш"),
        ("Moon", "Мун"), ("Moss", "Мосс"), ("Page", "Пейдж"), ("Park", "Парк"),
        ("Price", "Прайс"), ("Reed", "Рид"), ("Rice", "Райс"), ("Rose", "Роуз"),
        ("Sharp", "Шарп"), ("Short", "Шорт"), ("Steel", "Стил"), ("Sweet", "Суит"),
        ("Ward", "Уорд"), ("West", "Вест"), ("Wild", "Уайлд"), ("Young", "Янг"),
    ];
    if let Some(&(_, ru)) = SURNAMES.iter().find(|&&(en, _)| en == surname) {
        return Some(ru.to_string());
    }
    if is_in_base_dict_or_inflected(&surname.to_ascii_lowercase()) {
        return sounds_like(surname);
    }
    None
}

pub(crate) fn build_titled_surname_glossary(items: &[ExtractedItem], existing: &[GlossaryEntry]) -> Vec<GlossaryEntry> {
    const TITLES: &[(&str, &str)] = &[
        ("Professor", "Профессор"), ("Prof.", "Проф."), ("Doctor", "Доктор"), ("Dr.", "Доктор"),
        ("Mr.", "Мистер"), ("Mister", "Мистер"), ("Mrs.", "Миссис"), ("Ms.", "Мисс"), ("Miss", "Мисс"),
        ("Officer", "Офицер"), ("Captain", "Капитан"), ("Capt.", "Капитан"), ("Detective", "Детектив"),
        ("Sergeant", "Сержант"), ("Sgt.", "Сержант"), ("Lieutenant", "Лейтенант"), ("Lt.", "Лейтенант"),
        ("Major", "Майор"), ("Colonel", "Полковник"), ("General", "Генерал"), ("Mayor", "Мэр"),
        ("Coach", "Тренер"), ("Director", "Директор"), ("Principal", "Директор"), ("Dean", "Декан"),
        ("Inspector", "Инспектор"), ("Instructor", "Инструктор"), ("Agent", "Агент"),
        ("Lady", "Леди"), ("Lord", "Лорд"), ("Sir", "Сэр"),
    ];
    const STOP_NEXT: &[&str] = &[
        "You", "And", "The", "This", "That", "What", "Here", "There", "Right", "Sure",
        "Good", "Nice", "Well", "Please", "Sorry", "Thanks", "Yes", "No", "Wait", "Stop",
        "Come", "Look", "Listen", "Your", "Please",
    ];
    let mut out = existing.to_vec();
    let mut seen: HashSet<String> = existing.iter().map(|e| e.src.to_ascii_lowercase()).collect();
    let mut scan_text = |raw: &str| {
        let clean = strip_tags(raw);
        let words: Vec<&str> = clean.split_whitespace().collect();
        for pair in words.windows(2) {
            let t_raw = pair[0].trim_start_matches(|c: char| !c.is_ascii_alphabetic());
            let Some(&(_, t_ru)) = TITLES.iter().find(|&&(en, _)| en.eq_ignore_ascii_case(t_raw)) else { continue };
            let s_raw = pair[1]
                .trim_matches(|c: char| !c.is_ascii_alphabetic() && c != '\'' && c != '’')
                .split(['\'', '’'])
                .next()
                .unwrap_or("");
            if s_raw.len() < 4 || STOP_NEXT.contains(&s_raw) {
                continue;
            }
            let mut chs = s_raw.chars();
            let Some(first) = chs.next() else { continue };
            if !first.is_ascii_uppercase() || !chs.all(|c| c.is_ascii_lowercase()) {
                continue;
            }
            let Some(s_ru) = transliterate_surname_ru(s_raw) else { continue };
            let src = format!("{t_raw} {s_raw}");
            let key = src.to_ascii_lowercase();
            if seen.insert(key) {
                out.push(GlossaryEntry {
                    src,
                    dst: format!("{t_ru} {s_ru}"),
                    auto: false,
                });
            }
        }
    };
    for it in items {
        scan_text(&it.w);
        scan_text(&it.t);
    }
    out
}

pub(crate) fn load_glossary(app: &AppHandle) -> Vec<GlossaryEntry> {
    glossary_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Vec<GlossaryEntry>>(&s).ok())
        .unwrap_or_default()
}

pub(crate) fn save_glossary(app: &AppHandle, entries: &[GlossaryEntry]) -> Result<usize, String> {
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

pub(crate) fn glossary_exact_match_filtered<'a>(s: &str, glossary: &'a [GlossaryEntry], want_auto: bool) -> Option<&'a str> {
    let trimmed = s.trim();
    for e in glossary {
        if e.auto == want_auto && e.src.eq_ignore_ascii_case(trimmed) {
            return Some(&e.dst);
        }
    }
    if trimmed.contains(['’', '‘']) {
        let key = en_lower(trimmed);
        return glossary
            .iter()
            .find(|e| e.auto == want_auto && en_lower(e.src.trim()) == key)
            .map(|e| e.dst.as_str());
    }
    None
}

pub(crate) fn glossary_exact_match<'a>(s: &str, glossary: &'a [GlossaryEntry]) -> Option<&'a str> {
    glossary_exact_match_filtered(s, glossary, false)
}

pub(crate) fn shield_glossary(shielded: &str, tokens: &mut Vec<String>, glossary: &[GlossaryEntry]) -> String {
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
                        let dst_val = if !chars[i].is_ascii_uppercase() {
                            let mut dchs = entry.dst.chars();
                            if let Some(df) = dchs.next() {
                                let second_upper = dchs.clone().next().map(|c| c.is_uppercase()).unwrap_or(false);
                                if df.is_uppercase() && !second_upper {
                                    let mut low_dst = String::with_capacity(entry.dst.len());
                                    for lc in df.to_lowercase() {
                                        low_dst.push(lc);
                                    }
                                    low_dst.push_str(dchs.as_str());
                                    low_dst
                                } else {
                                    entry.dst.clone()
                                }
                            } else {
                                entry.dst.clone()
                            }
                        } else {
                            capitalize_first(&entry.dst)
                        };
                        let idx = tokens.len();
                        tokens.push(dst_val);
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

fn ru_noun_forms(nom: &str) -> [String; 6] {
    if let Some(stem) = nom.strip_suffix("ия") {
        let s = format!("{stem}и");
        return [
            format!("{s}я"),
            format!("{s}и"),
            format!("{s}и"),
            format!("{s}ю"),
            format!("{s}ей"),
            format!("{s}и"),
        ];
    }
    if let Some(stem) = nom.strip_suffix("ий") {
        let s = format!("{stem}и");
        return [
            format!("{s}й"),
            format!("{s}я"),
            format!("{s}ю"),
            format!("{s}й"),
            format!("{s}ем"),
            format!("{s}и"),
        ];
    }
    if let Some(stem) = nom.strip_suffix('е') {
        return [
            format!("{stem}е"),
            format!("{stem}а"),
            format!("{stem}у"),
            format!("{stem}е"),
            format!("{stem}ем"),
            format!("{stem}е"),
        ];
    }
    if let Some(stem) = nom.strip_suffix('о') {
        return [
            format!("{stem}о"),
            format!("{stem}а"),
            format!("{stem}у"),
            format!("{stem}о"),
            format!("{stem}ом"),
            format!("{stem}е"),
        ];
    }
    if let Some(stem) = nom.strip_suffix('а') {
        let last = stem.chars().last().unwrap_or(' ');
        let gen = if matches!(last, 'г' | 'к' | 'х' | 'ж' | 'ш' | 'ч' | 'щ') { "и" } else { "ы" };
        let ins = if matches!(last, 'ж' | 'ш' | 'ч' | 'щ' | 'ц') { "ей" } else { "ой" };
        return [
            format!("{stem}а"),
            format!("{stem}{gen}"),
            format!("{stem}е"),
            format!("{stem}у"),
            format!("{stem}{ins}"),
            format!("{stem}е"),
        ];
    }
    if let Some(stem) = nom.strip_suffix('я') {
        return [
            format!("{stem}я"),
            format!("{stem}и"),
            format!("{stem}е"),
            format!("{stem}ю"),
            format!("{stem}ей"),
            format!("{stem}е"),
        ];
    }
    if let Some(stem) = nom.strip_suffix('й') {
        return [
            format!("{stem}й"),
            format!("{stem}я"),
            format!("{stem}ю"),
            format!("{stem}я"),
            format!("{stem}ем"),
            format!("{stem}е"),
        ];
    }
    if nom.chars().last().is_some_and(|c| {
        matches!(
            c,
            'б' | 'в' | 'г' | 'д' | 'ж' | 'з' | 'к' | 'л' | 'м' | 'н' | 'п' | 'р' | 'с' | 'т' | 'ф' | 'х' | 'ц' | 'ч' | 'ш' | 'щ'
        )
    }) {
        return [
            nom.to_string(),
            format!("{nom}а"),
            format!("{nom}у"),
            format!("{nom}а"),
            format!("{nom}ом"),
            format!("{nom}е"),
        ];
    }
    [
        nom.to_string(),
        nom.to_string(),
        nom.to_string(),
        nom.to_string(),
        nom.to_string(),
        nom.to_string(),
    ]
}

fn has_cap_word_en(orig: &str, word: &str) -> bool {
    let up = word.to_ascii_uppercase();
    let clean = strip_tags(orig);
    let mut cur = String::new();
    for c in clean.chars().chain(std::iter::once(' ')) {
        if c.is_ascii_alphabetic() || c == '\'' || c == '’' {
            cur.push(c);
        } else if !cur.is_empty() {
            let trimmed = cur.trim_matches(|ch: char| ch == '\'' || ch == '’');
            let base = trimmed
                .strip_suffix("'s")
                .or_else(|| trimmed.strip_suffix("’s"))
                .or_else(|| trimmed.strip_suffix("'S"))
                .or_else(|| trimmed.strip_suffix("’S"))
                .unwrap_or(trimmed);
            if base == word || base == up {
                return true;
            }
            cur.clear();
        }
    }
    false
}

fn is_all_cyrillic(w: &str) -> bool {
    !w.is_empty()
        && w.chars()
            .all(|c| ('\u{0410}'..='\u{044F}').contains(&c) || matches!(c, 'Ё' | 'ё'))
}

pub(crate) fn unify_game_names(
    script: &[ScriptEntry],
    overrides: &HashMap<String, String>,
    edit_index: &EditIndex,
    glossary: &[GlossaryEntry],
    game_terms: &HashMap<String, GameTerm>,
    ru_map: &mut HashMap<String, String>,
    at_map: &mut HashMap<String, AtEntry>,
) {
    const COMMON_CAP_STOP: &[&str] = &[
        "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
        "January", "February", "March", "April", "June", "July", "August", "September",
        "October", "November", "December", "English", "Russian", "Japanese", "American",
        "French", "German", "Spanish", "Chinese", "Korean", "Italian", "Christmas",
        "Halloween", "Earth", "Lord", "Miss", "Mister", "Doctor", "Professor", "Captain",
        "Officer", "Agent", "President", "King", "Queen", "Prince", "Princess", "Mother",
        "Father", "Sister", "Brother", "Well", "Okay", "Please", "Sorry", "Thanks",
        "Thank", "Wait", "Stop", "Look", "Listen", "Come", "Here", "There", "What",
        "Where", "When", "This", "That", "These", "Those", "Your", "They", "Their",
        "Magic", "Light", "Stage", "Rank", "Third", "First", "Second", "Fourth", "Fifth",
        "Level", "Class", "Skill", "Power", "Guard", "Shield", "Weapon", "Armor", "Item",
    ];
    const PLACE_SYNONYMS: &[(&str, &[&str])] = &[
        ("sanctuary", &["святилище", "убежище", "санктуарий"]),
        ("haven", &["убежище", "гавань", "приют", "пристанище"]),
        ("citadel", &["цитадель", "крепость"]),
        ("temple", &["храм", "святилище"]),
        ("shrine", &["святилище", "храм", "алтарь"]),
        ("vault", &["хранилище", "убежище", "склеп"]),
        ("shelter", &["убежище", "приют"]),
        ("fortress", &["крепость", "цитадель"]),
        ("district", &["район", "округ", "квартал"]),
        ("spire", &["шпиль", "башня"]),
    ];
    const NAME_VARIANTS: &[(&str, &[&str])] = &[
        ("eden", &["эдем", "иден"]),
        ("hayes", &["хейс", "хейз"]),
        ("lucia", &["люсия", "лючия"]),
        ("silver", &["сильвер", "серебро"]),
        ("chloe", &["хлоя", "клои", "хлои"]),
        ("claire", &["клэр", "клер"]),
        ("clare", &["клэр", "клер"]),
        ("rachel", &["рэйчел", "рейчел"]),
        ("elena", &["елена", "элена"]),
        ("sophia", &["софия", "софья"]),
        ("sofia", &["софия", "софья"]),
        ("julia", &["джулия", "юлия"]),
        ("natalia", &["наталия", "наталья"]),
        ("jason", &["джейсон", "ясон"]),
        ("ethan", &["итан", "этан"]),
        ("evan", &["эван", "иван"]),
        ("aiden", &["эйден", "айден"]),
        ("kaiden", &["кайден", "кейден"]),
        ("caden", &["кейден", "каден"]),
        ("marcus", &["маркус", "марк"]),
        ("lucas", &["лукас", "люк"]),
        ("noah", &["ноа", "ной"]),
        ("liam", &["лиам", "лайам"]),
        ("elijah", &["элайджа", "илья"]),
        ("isaac", &["айзек", "исаак"]),
        ("gabriel", &["габриэль", "гавриил"]),
        ("michael", &["майкл", "михаил"]),
        ("daniel", &["дэниел", "даниэль"]),
        ("samuel", &["сэмюэл", "самуил"]),
        ("david", &["дэвид", "давид"]),
        ("thomas", &["томас", "фома"]),
        ("peter", &["питер", "пётр"]),
        ("paul", &["пол", "павел"]),
        ("simon", &["саймон", "симон"]),
        ("jacob", &["джейкоб", "якоб"]),
        ("joseph", &["джозеф", "иосиф"]),
        ("sarah", &["сара", "сарра"]),
        ("hannah", &["ханна", "анна"]),
        ("rebecca", &["ребекка", "ревекка"]),
        ("helena", &["хелена", "елена"]),
        ("irene", &["айрин", "ирина"]),
        ("alice", &["элис", "алиса"]),
        ("celine", &["селин", "селина"]),
        ("serena", &["серена", "сирена"]),
        ("catherine", &["кэтрин", "катерина"]),
        ("katherine", &["кэтрин", "катерина"]),
        ("elizabeth", &["элизабет", "елизавета"]),
        ("stephanie", &["стефани", "стефания"]),
        ("melanie", &["мелани", "мелания"]),
        ("emily", &["эмили", "эмилия"]),
        ("natalie", &["натали", "наталья"]),
        ("valerie", &["валери", "валерия"]),
        ("zoe", &["зои", "зоя"]),
        ("maya", &["майя", "мая"]),
        ("leah", &["лиа", "лея"]),
        ("naomi", &["наоми", "ноэми"]),
        ("scarlett", &["скарлетт", "скарлет"]),
        ("charlotte", &["шарлотта", "шарлотт"]),
        ("violet", &["вайолет", "виолетта"]),
        ("hazel", &["хейзел", "хэйзел"]),
        ("grace", &["грейс", "грэйс"]),
        ("faith", &["фейт", "фэйт"]),
        ("chase", &["чейз", "чейс"]),
        ("blake", &["блейк", "блэйк"]),
        ("drake", &["дрейк", "дрэйк"]),
        ("jake", &["джейк", "джэйк"]),
        ("kate", &["кейт", "кэйт"]),
        ("jade", &["джейд", "джэйд"]),
    ];

    let mut skip_en: HashSet<String> = game_terms.keys().map(|k| k.to_ascii_lowercase()).collect();
    for g in glossary {
        if !g.auto {
            skip_en.insert(g.src.trim().to_ascii_lowercase());
        }
    }

    let mut speakers: HashSet<String> = HashSet::new();
    for entry in script {
        let w = strip_tags(&entry.w);
        let w = w.trim();
        if w.len() >= 3 && !w.contains(' ') {
            let mut chs = w.chars();
            if let Some(first) = chs.next() {
                if first.is_ascii_uppercase() && chs.all(|c| c.is_ascii_lowercase()) {
                    speakers.insert(w.to_string());
                }
            }
        }
    }

    let mut mid_caps: HashMap<String, usize> = HashMap::new();
    for orig in ru_map.keys() {
        let clean = strip_tags(orig);
        let mut at_start = true;
        let mut cur = String::new();
        for c in clean.chars().chain(std::iter::once(' ')) {
            if c.is_ascii_alphabetic() || c == '\'' || c == '’' {
                cur.push(c);
            } else {
                if !cur.is_empty() {
                    let trimmed = cur.trim_matches(|ch: char| ch == '\'' || ch == '’');
                    let base = trimmed
                        .strip_suffix("'s")
                        .or_else(|| trimmed.strip_suffix("’s"))
                        .unwrap_or(trimmed);
                    if !at_start && base.len() >= 3 {
                        let mut chs = base.chars();
                        if let Some(first) = chs.next() {
                            if first.is_ascii_uppercase() && chs.all(|ch| ch.is_ascii_lowercase()) {
                                *mid_caps.entry(base.to_string()).or_insert(0) += 1;
                            }
                        }
                    }
                    cur.clear();
                    at_start = false;
                }
                if matches!(c, '.' | '!' | '?' | '…' | '\n' | '"' | '—' | ':' | '*') {
                    at_start = true;
                }
            }
        }
    }

    let mut cand_set: HashSet<String> = HashSet::new();
    for s in &speakers {
        cand_set.insert(s.clone());
    }
    for (w, cnt) in &mid_caps {
        if *cnt >= 2 {
            cand_set.insert(w.clone());
        }
    }

    let mut candidates: Vec<String> = cand_set
        .into_iter()
        .filter(|w| !COMMON_CAP_STOP.contains(&w.as_str()) && !skip_en.contains(&w.to_ascii_lowercase()))
        .collect();
    candidates.sort();

    let nd = names_dict();
    let bd = base_dict();
    let mut rules: Vec<(String, bool, HashMap<String, String>)> = Vec::new();

    for cand in candidates {
        let low_en = cand.to_ascii_lowercase();
        let is_speaker = speakers.contains(&cand);
        let is_place = PLACE_SYNONYMS.iter().any(|&(k, _)| k == low_en.as_str());
        let name_pref = nd.get(cand.as_str()).map(|&(r, _)| r.to_lowercase());
        let base_pref = bd
            .get(low_en.as_str())
            .copied()
            .filter(|&r| !r.contains(' ') && r.chars().count() >= 4 && is_all_cyrillic(r))
            .map(|r| r.to_lowercase());

        let mut seeds: Vec<String> = Vec::new();
        if let Some(&(_, vars)) = NAME_VARIANTS.iter().find(|&&(k, _)| k == low_en.as_str()) {
            for &v in vars {
                let s = v.to_string();
                if !seeds.contains(&s) {
                    seeds.push(s);
                }
            }
        }
        if let Some(&(_, syns)) = PLACE_SYNONYMS.iter().find(|&&(k, _)| k == low_en.as_str()) {
            for &syn in syns {
                let s = syn.to_string();
                if !seeds.contains(&s) {
                    seeds.push(s);
                }
            }
        }
        if is_speaker {
            if let Some(ref np) = name_pref {
                if !seeds.contains(np) {
                    seeds.push(np.clone());
                }
            }
            if let Some(ref bp) = base_pref {
                if !seeds.contains(bp) {
                    seeds.push(bp.clone());
                }
            }
        }

        if seeds.len() < 2 {
            continue;
        }

        let seed_forms: Vec<(String, [String; 6])> = seeds.iter().map(|s| (s.clone(), ru_noun_forms(s))).collect();
        let mut variant_counts: HashMap<String, usize> = HashMap::new();

        for (orig, ru) in ru_map.iter() {
            if !has_cap_word_en(orig, &cand) {
                continue;
            }
            for (tok, kind) in split(ru) {
                if kind != Kind::Word {
                    continue;
                }
                if !is_place && !tok.chars().next().is_some_and(char::is_uppercase) {
                    continue;
                }
                let rlow = tok.to_lowercase();
                if rlow.chars().count() < 3 || !is_all_cyrillic(&rlow) {
                    continue;
                }
                if let Some((seed_nom, _)) = seed_forms.iter().find(|(_, forms)| forms.iter().any(|f| f == &rlow)) {
                    *variant_counts.entry(seed_nom.clone()).or_insert(0) += 1;
                }
            }
        }

        let mut ranked: Vec<(String, usize, u8)> = variant_counts
            .into_iter()
            .filter(|(_, c)| *c > 0)
            .map(|(nom, cnt)| {
                let tie = if is_speaker && name_pref.as_deref() == Some(nom.as_str()) {
                    2
                } else if !is_speaker && base_pref.as_deref() == Some(nom.as_str()) {
                    2
                } else if name_pref.as_deref() == Some(nom.as_str()) || base_pref.as_deref() == Some(nom.as_str()) {
                    1
                } else {
                    0
                };
                (nom, cnt, tie)
            })
            .collect();

        if ranked.len() < 2 {
            continue;
        }
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)).then_with(|| a.0.cmp(&b.0)));
        let total: usize = ranked.iter().map(|x| x.1).sum();
        if total < 3 || ranked[0].1 < 2 {
            continue;
        }
        if ranked[0].1 == ranked[1].1 && ranked[0].2 == ranked[1].2 {
            continue;
        }

        let winner_forms = ru_noun_forms(&ranked[0].0);
        let mut repls: HashMap<String, String> = HashMap::new();
        for (loser, _, _) in ranked.iter().skip(1) {
            let loser_forms = ru_noun_forms(loser);
            for idx in 0..6 {
                let lf = &loser_forms[idx];
                let wf = &winner_forms[idx];
                if lf != wf && !winner_forms.iter().any(|w| w == lf) {
                    repls.entry(lf.clone()).or_insert_with(|| wf.clone());
                }
            }
        }
        if !repls.is_empty() {
            rules.push((cand, is_place, repls));
        }
    }

    if rules.is_empty() {
        return;
    }

    let apply_rules = |orig: &str, text: &str| -> Option<String> {
        let mut active: Vec<(bool, &HashMap<String, String>)> = Vec::new();
        for (cand, is_place, repls) in &rules {
            if has_cap_word_en(orig, cand) {
                active.push((*is_place, repls));
            }
        }
        if active.is_empty() {
            return None;
        }
        let mut toks = split(text);
        let mut changed = false;
        for (tok, kind) in &mut toks {
            if *kind != Kind::Word {
                continue;
            }
            let is_cap = tok.chars().next().is_some_and(char::is_uppercase);
            let rlow = tok.to_lowercase();
            for &(is_place, repls) in &active {
                if !is_place && !is_cap {
                    continue;
                }
                if let Some(target) = repls.get(&rlow) {
                    *tok = match_case(tok, target);
                    changed = true;
                    break;
                }
            }
        }
        if changed {
            Some(toks.into_iter().map(|(s, _)| s).collect())
        } else {
            None
        }
    };

    for (orig, ru) in ru_map.iter_mut() {
        if overrides.contains_key(orig) || edit_index.lookup_any(orig).is_some() {
            continue;
        }
        if let Some(updated) = apply_rules(orig, ru) {
            *ru = updated;
        }
    }
    for entry in at_map.values_mut() {
        if overrides.contains_key(&entry.t) || edit_index.lookup_any(&entry.t).is_some() {
            continue;
        }
        if let Some(updated) = apply_rules(&entry.t, &entry.ru) {
            entry.ru = updated;
        }
    }
}
