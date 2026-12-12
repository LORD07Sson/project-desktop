use std::collections::HashSet;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::translate::renpy::engine::{
    capitalize_first, en_lower, is_in_base_dict_or_inflected, is_word_char, names_dict,
    ExtractedItem,
};
use crate::translate::renpy::gender::{sounds_like, strip_tags};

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
