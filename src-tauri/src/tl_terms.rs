//! Термины из паспорта игры в черновике.
//! `en` — чем заменить термин в английской строке перед Google: «concrete floor» → «concrete storey»,
//! тогда падеж и род он ставит сам. `fix` — готовые пары форм, если подсказки не нашлось: «ворот» → «Врат».

use std::borrow::Cow;
use std::collections::HashMap;

use crate::renpy_translate::{replace_ru_word, GameTerm};

/// Строка, которая уйдёт в Google. Она же ключ в памяти переводов: старый перевод без подсказки не подойдёт.
pub(crate) fn hint_source<'a>(s: &'a str, terms: &HashMap<String, GameTerm>) -> Cow<'a, str> {
    let mut hints: Vec<(Vec<char>, &str)> = terms
        .iter()
        .filter(|(k, t)| !k.is_empty() && !t.en.trim().is_empty())
        .map(|(k, t)| (k.to_ascii_lowercase().chars().collect(), t.en.trim()))
        .collect();
    if hints.is_empty() {
        return Cow::Borrowed(s);
    }
    hints.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.0.cmp(&b.0)));
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len() + 16);
    let mut changed = false;
    let mut depth = 0usize;
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '{' | '[' => depth += 1,
            '}' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        let at_start = depth == 0 && chars[i].is_alphanumeric() && (i == 0 || !chars[i - 1].is_alphanumeric());
        let hit = if at_start { hints.iter().find_map(|(key, en)| match_len(&chars[i..], key).map(|(n, many)| (n, many, *en))) } else { None };
        let Some((len, many, en)) = hit else {
            out.push(chars[i]);
            i += 1;
            continue;
        };
        let mut put = if many { plural(en) } else { en.to_string() };
        if put.starts_with("the ") && out.to_ascii_lowercase().ends_with("the ") {
            put.drain(..4);
        }
        if chars[i].is_uppercase() {
            put = put[..1].to_ascii_uppercase() + &put[1..];
            // «visit Darkgrave» не должно стать «visit The Grave».
            if put.starts_with("The ") && !starts_sentence(&out) {
                put = format!("the {}", &put[4..]);
            }
        }
        out.push_str(&put);
        i += len;
        changed = true;
    }
    if changed {
        Cow::Owned(out)
    } else {
        Cow::Borrowed(s)
    }
}

/// Готовые пары форм: только если термин есть в английской строке.
pub(crate) fn fix_forms(orig: &str, text: &str, terms: &HashMap<String, GameTerm>) -> String {
    let mut out = text.to_string();
    let mut keys: Vec<&String> = terms.iter().filter(|(_, t)| !t.fix.is_empty()).map(|(k, _)| k).collect();
    if keys.is_empty() {
        return out;
    }
    keys.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    let en: Vec<char> = orig.chars().collect();
    for key in keys {
        let low: Vec<char> = key.to_ascii_lowercase().chars().collect();
        let used = (0..en.len()).any(|i| (i == 0 || !en[i - 1].is_alphanumeric()) && match_len(&en[i..], &low).is_some());
        if used {
            for (from, to) in &terms[key].fix {
                out = replace_ru_word(&out, from, to);
            }
        }
    }
    out
}

/// Длина совпадения и множественное ли число.
fn match_len(text: &[char], key: &[char]) -> Option<(usize, bool)> {
    if text.len() < key.len() || !text.iter().zip(key).all(|(a, b)| a.to_ascii_lowercase() == *b) {
        return None;
    }
    let ends = |n: usize| text.get(n).is_none_or(|c| !c.is_alphanumeric());
    if ends(key.len()) {
        return Some((key.len(), false));
    }
    let many = text[key.len()].eq_ignore_ascii_case(&'s') && ends(key.len() + 1);
    many.then_some((key.len() + 1, true))
}

/// «tamer of Darkness» → «tamers of Darkness», «sortie» → «sorties»
fn plural(en: &str) -> String {
    let (head, tail) = en.find(" of ").map_or((en, ""), |p| en.split_at(p));
    let many = match head.strip_suffix('y') {
        Some(stem) if !stem.ends_with(['a', 'e', 'o', 'u']) => format!("{stem}ies"),
        _ if head.ends_with(['s', 'x']) || head.ends_with("ch") || head.ends_with("sh") => format!("{head}es"),
        _ => format!("{head}s"),
    };
    many + tail
}

fn starts_sentence(before: &str) -> bool {
    before.trim_end_matches([' ', '"', '\'', '(', '*']).chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | '}'))
}
