use std::collections::HashMap;

use crate::translate::renpy::engine::{adjust_past_verb_gender_ru, GameTerm};
use crate::translate::renpy::gender::{split, strip_tags, Kind};
use crate::translate::renpy::script::ScriptEntry;

const NEAR: usize = 3;

type Forms = [&'static str; 6];

struct Role {
    en: &'static [&'static str],
    ru: &'static [(Forms, Forms)],
}

const ROLES: &[Role] = &[
    Role {
        en: &["neighbor", "neighbour", "roommate"],
        ru: &[(["сосед", "соседа", "соседу", "соседа", "соседом", "соседе"], ["соседка", "соседки", "соседке", "соседку", "соседкой", "соседке"])],
    },
    Role {
        en: &["classmate"],
        ru: &[
            (["одноклассник", "одноклассника", "однокласснику", "одноклассника", "одноклассником", "однокласснике"], ["одноклассница", "одноклассницы", "однокласснице", "одноклассницу", "одноклассницей", "однокласснице"]),
            (["однокурсник", "однокурсника", "однокурснику", "однокурсника", "однокурсником", "однокурснике"], ["однокурсница", "однокурсницы", "однокурснице", "однокурсницу", "однокурсницей", "однокурснице"]),
        ],
    },
    Role {
        en: &["friend"],
        ru: &[(["друг", "друга", "другу", "друга", "другом", "друге"], ["подруга", "подруги", "подруге", "подругу", "подругой", "подруге"])],
    },
    Role {
        en: &["student", "pupil", "apprentice"],
        ru: &[
            (["студент", "студента", "студенту", "студента", "студентом", "студенте"], ["студентка", "студентки", "студентке", "студентку", "студенткой", "студентке"]),
            (["ученик", "ученика", "ученику", "ученика", "учеником", "ученике"], ["ученица", "ученицы", "ученице", "ученицу", "ученицей", "ученице"]),
        ],
    },
    Role {
        en: &["teacher"],
        ru: &[
            (["учитель", "учителя", "учителю", "учителя", "учителем", "учителе"], ["учительница", "учительницы", "учительнице", "учительницу", "учительницей", "учительнице"]),
            (["преподаватель", "преподавателя", "преподавателю", "преподавателя", "преподавателем", "преподавателе"], ["преподавательница", "преподавательницы", "преподавательнице", "преподавательницу", "преподавательницей", "преподавательнице"]),
        ],
    },
    Role {
        en: &["stranger"],
        ru: &[(["незнакомец", "незнакомца", "незнакомцу", "незнакомца", "незнакомцем", "незнакомце"], ["незнакомка", "незнакомки", "незнакомке", "незнакомку", "незнакомкой", "незнакомке"])],
    },
    Role {
        en: &["liar", "cheater"],
        ru: &[
            (["лжец", "лжеца", "лжецу", "лжеца", "лжецом", "лжеце"], ["лгунья", "лгуньи", "лгунье", "лгунью", "лгуньей", "лгунье"]),
            (["лгун", "лгуна", "лгуну", "лгуна", "лгуном", "лгуне"], ["лгунья", "лгуньи", "лгунье", "лгунью", "лгуньей", "лгунье"]),
            (["врун", "вруна", "вруну", "вруна", "вруном", "вруне"], ["врунья", "вруньи", "врунье", "врунью", "вруньей", "врунье"]),
            (["обманщик", "обманщика", "обманщику", "обманщика", "обманщиком", "обманщике"], ["обманщица", "обманщицы", "обманщице", "обманщицу", "обманщицей", "обманщице"]),
        ],
    },
    Role {
        en: &["thief"],
        ru: &[(["вор", "вора", "вору", "вора", "вором", "воре"], ["воровка", "воровки", "воровке", "воровку", "воровкой", "воровке"])],
    },
    Role {
        en: &["traitor"],
        ru: &[(["предатель", "предателя", "предателю", "предателя", "предателем", "предателе"], ["предательница", "предательницы", "предательнице", "предательницу", "предательницей", "предательнице"])],
    },
    Role {
        en: &["idiot"],
        ru: &[(["идиот", "идиота", "идиоту", "идиота", "идиотом", "идиоте"], ["идиотка", "идиотки", "идиотке", "идиотку", "идиоткой", "идиотке"])],
    },
    Role {
        en: &["fool"],
        ru: &[(["дурак", "дурака", "дураку", "дурака", "дураком", "дураке"], ["дура", "дуры", "дуре", "дуру", "дурой", "дуре"])],
    },
    Role {
        en: &["pervert"],
        ru: &[(["извращенец", "извращенца", "извращенцу", "извращенца", "извращенцем", "извращенце"], ["извращенка", "извращенки", "извращенке", "извращенку", "извращенкой", "извращенке"])],
    },
    Role {
        en: &["lover"],
        ru: &[(["любовник", "любовника", "любовнику", "любовника", "любовником", "любовнике"], ["любовница", "любовницы", "любовнице", "любовницу", "любовницей", "любовнице"])],
    },
    Role {
        en: &["rival"],
        ru: &[(["соперник", "соперника", "сопернику", "соперника", "соперником", "сопернике"], ["соперница", "соперницы", "сопернице", "соперницу", "соперницей", "сопернице"])],
    },
    Role {
        en: &["guest"],
        ru: &[(["гость", "гостя", "гостю", "гостя", "гостем", "госте"], ["гостья", "гостьи", "гостье", "гостью", "гостьей", "гостье"])],
    },
    Role {
        en: &["customer", "client"],
        ru: &[
            (["клиент", "клиента", "клиенту", "клиента", "клиентом", "клиенте"], ["клиентка", "клиентки", "клиентке", "клиентку", "клиенткой", "клиентке"]),
            (["покупатель", "покупателя", "покупателю", "покупателя", "покупателем", "покупателе"], ["покупательница", "покупательницы", "покупательнице", "покупательницу", "покупательницей", "покупательнице"]),
            (["посетитель", "посетителя", "посетителю", "посетителя", "посетителем", "посетителе"], ["посетительница", "посетительницы", "посетительнице", "посетительницу", "посетительницей", "посетительнице"]),
        ],
    },
    Role {
        en: &["patient"],
        ru: &[(["пациент", "пациента", "пациенту", "пациента", "пациентом", "пациенте"], ["пациентка", "пациентки", "пациентке", "пациентку", "пациенткой", "пациентке"])],
    },
    Role {
        en: &["assistant", "helper"],
        ru: &[
            (["помощник", "помощника", "помощнику", "помощника", "помощником", "помощнике"], ["помощница", "помощницы", "помощнице", "помощницу", "помощницей", "помощнице"]),
            (["ассистент", "ассистента", "ассистенту", "ассистента", "ассистентом", "ассистенте"], ["ассистентка", "ассистентки", "ассистентке", "ассистентку", "ассистенткой", "ассистентке"]),
        ],
    },
    Role {
        en: &["owner"],
        ru: &[
            (["хозяин", "хозяина", "хозяину", "хозяина", "хозяином", "хозяине"], ["хозяйка", "хозяйки", "хозяйке", "хозяйку", "хозяйкой", "хозяйке"]),
            (["владелец", "владельца", "владельцу", "владельца", "владельцем", "владельце"], ["владелица", "владелицы", "владелице", "владелицу", "владелицей", "владелице"]),
        ],
    },
    Role {
        en: &["fan", "admirer"],
        ru: &[
            (["поклонник", "поклонника", "поклоннику", "поклонника", "поклонником", "поклоннике"], ["поклонница", "поклонницы", "поклоннице", "поклонницу", "поклонницей", "поклоннице"]),
            (["фанат", "фаната", "фанату", "фаната", "фанатом", "фанате"], ["фанатка", "фанатки", "фанатке", "фанатку", "фанаткой", "фанатке"]),
        ],
    },
    Role {
        en: &["employee", "worker"],
        ru: &[
            (["сотрудник", "сотрудника", "сотруднику", "сотрудника", "сотрудником", "сотруднике"], ["сотрудница", "сотрудницы", "сотруднице", "сотрудницу", "сотрудницей", "сотруднице"]),
            (["работник", "работника", "работнику", "работника", "работником", "работнике"], ["работница", "работницы", "работнице", "работницу", "работницей", "работнице"]),
        ],
    },
    Role {
        en: &["servant"],
        ru: &[(["слуга", "слуги", "слуге", "слугу", "слугой", "слуге"], ["служанка", "служанки", "служанке", "служанку", "служанкой", "служанке"])],
    },
    Role {
        en: &["prisoner"],
        ru: &[(["пленник", "пленника", "пленнику", "пленника", "пленником", "пленнике"], ["пленница", "пленницы", "пленнице", "пленницу", "пленницей", "пленнице"])],
    },
    Role {
        en: &["hunter"],
        ru: &[(["охотник", "охотника", "охотнику", "охотника", "охотником", "охотнике"], ["охотница", "охотницы", "охотнице", "охотницу", "охотницей", "охотнице"])],
    },
    Role {
        en: &["singer"],
        ru: &[(["певец", "певца", "певцу", "певца", "певцом", "певце"], ["певица", "певицы", "певице", "певицу", "певицей", "певице"])],
    },
    Role {
        en: &["dancer"],
        ru: &[
            (["танцор", "танцора", "танцору", "танцора", "танцором", "танцоре"], ["танцовщица", "танцовщицы", "танцовщице", "танцовщицу", "танцовщицей", "танцовщице"]),
            (["танцовщик", "танцовщика", "танцовщику", "танцовщика", "танцовщиком", "танцовщике"], ["танцовщица", "танцовщицы", "танцовщице", "танцовщицу", "танцовщицей", "танцовщице"]),
        ],
    },
    Role {
        en: &["artist"],
        ru: &[(["художник", "художника", "художнику", "художника", "художником", "художнике"], ["художница", "художницы", "художнице", "художницу", "художницей", "художнице"])],
    },
    Role {
        en: &["writer"],
        ru: &[(["писатель", "писателя", "писателю", "писателя", "писателем", "писателе"], ["писательница", "писательницы", "писательнице", "писательницу", "писательницей", "писательнице"])],
    },
    Role {
        en: &["athlete"],
        ru: &[(["спортсмен", "спортсмена", "спортсмену", "спортсмена", "спортсменом", "спортсмене"], ["спортсменка", "спортсменки", "спортсменке", "спортсменку", "спортсменкой", "спортсменке"])],
    },
    Role {
        en: &["witness"],
        ru: &[(["свидетель", "свидетеля", "свидетелю", "свидетеля", "свидетелем", "свидетеле"], ["свидетельница", "свидетельницы", "свидетельнице", "свидетельницу", "свидетельницей", "свидетельнице"])],
    },
    Role {
        en: &["accomplice"],
        ru: &[(["сообщник", "сообщника", "сообщнику", "сообщника", "сообщником", "сообщнике"], ["сообщница", "сообщницы", "сообщнице", "сообщницу", "сообщницей", "сообщнице"])],
    },
    Role {
        en: &["companion"],
        ru: &[
            (["спутник", "спутника", "спутнику", "спутника", "спутником", "спутнике"], ["спутница", "спутницы", "спутнице", "спутницу", "спутницей", "спутнице"]),
            (["компаньон", "компаньона", "компаньону", "компаньона", "компаньоном", "компаньоне"], ["компаньонка", "компаньонки", "компаньонке", "компаньонку", "компаньонкой", "компаньонке"]),
        ],
    },
    Role {
        en: &["heir"],
        ru: &[(["наследник", "наследника", "наследнику", "наследника", "наследником", "наследнике"], ["наследница", "наследницы", "наследнице", "наследницу", "наследницей", "наследнице"])],
    },
    Role {
        en: &["foreigner"],
        ru: &[(["иностранец", "иностранца", "иностранцу", "иностранца", "иностранцем", "иностранце"], ["иностранка", "иностранки", "иностранке", "иностранку", "иностранкой", "иностранке"])],
    },
    Role {
        en: &["traveler", "traveller"],
        ru: &[(["путешественник", "путешественника", "путешественнику", "путешественника", "путешественником", "путешественнике"], ["путешественница", "путешественницы", "путешественнице", "путешественницу", "путешественницей", "путешественнице"])],
    },
    Role {
        en: &["participant"],
        ru: &[(["участник", "участника", "участнику", "участника", "участником", "участнике"], ["участница", "участницы", "участнице", "участницу", "участницей", "участнице"])],
    },
    Role {
        en: &["elf"],
        ru: &[
            (["эльф", "эльфа", "эльфу", "эльфа", "эльфом", "эльфе"], ["эльфийка", "эльфийки", "эльфийке", "эльфийку", "эльфийкой", "эльфийке"]),
            (["полуэльф", "полуэльфа", "полуэльфу", "полуэльфа", "полуэльфом", "полуэльфе"], ["полуэльфийка", "полуэльфийки", "полуэльфийке", "полуэльфийку", "полуэльфийкой", "полуэльфийке"]),
        ],
    },
    Role {
        en: &["vampire"],
        ru: &[(["вампир", "вампира", "вампиру", "вампира", "вампиром", "вампире"], ["вампирша", "вампирши", "вампирше", "вампиршу", "вампиршей", "вампирше"])],
    },
    Role {
        en: &["demon"],
        ru: &[(["демон", "демона", "демону", "демона", "демоном", "демоне"], ["демоница", "демоницы", "демонице", "демоницу", "демоницей", "демонице"])],
    },
    Role {
        en: &["orc"],
        ru: &[(["орк", "орка", "орку", "орка", "орком", "орке"], ["орчиха", "орчихи", "орчихе", "орчиху", "орчихой", "орчихе"])],
    },
    Role {
        en: &["goblin"],
        ru: &[(["гоблин", "гоблина", "гоблину", "гоблина", "гоблином", "гоблине"], ["гоблинша", "гоблинши", "гоблинше", "гоблиншу", "гоблиншей", "гоблинше"])],
    },
    Role {
        en: &["dwarf", "gnome"],
        ru: &[(["гном", "гнома", "гному", "гнома", "гномом", "гноме"], ["гномиха", "гномихи", "гномихе", "гномиху", "гномихой", "гномихе"])],
    },
    Role {
        en: &["dragon"],
        ru: &[(["дракон", "дракона", "дракону", "дракона", "драконом", "драконе"], ["драконица", "драконицы", "драконице", "драконицу", "драконицей", "драконице"])],
    },
    Role {
        en: &["centaur"],
        ru: &[(["кентавр", "кентавра", "кентавру", "кентавра", "кентавром", "кентавре"], ["кентаврица", "кентаврицы", "кентаврице", "кентаврицу", "кентаврицей", "кентаврице"])],
    },
    Role {
        en: &["alien"],
        ru: &[(["инопланетянин", "инопланетянина", "инопланетянину", "инопланетянина", "инопланетянином", "инопланетянине"], ["инопланетянка", "инопланетянки", "инопланетянке", "инопланетянку", "инопланетянкой", "инопланетянке"])],
    },
];

fn runs(word: &str) -> Vec<(char, usize)> {
    let mut out: Vec<(char, usize)> = Vec::new();
    for c in word.chars() {
        match out.last_mut() {
            Some(last) if last.0 == c => last.1 += 1,
            _ => out.push((c, 1)),
        }
    }
    out
}

fn animal_sound(word: &str, alone: bool) -> Option<(String, &'static [&'static str])> {
    let runs = runs(&word.to_ascii_lowercase());
    let base: String = runs.iter().map(|r| r.0).collect();
    let n = |i: usize| runs[i].1.min(8);
    let long = |c: &str, times: usize| c.repeat(times.clamp(1, 8));
    let most = |list: &[usize]| list.iter().map(|&i| n(i)).max().unwrap_or(1);
    Some(match base.as_str() {
        "nya" | "nyah" => (format!("н{}", long("я", n(2))), &["ня", "няа", "нях", "няах", "нья"]),
        "nyan" => (format!("н{}н", long("я", n(2))), &["нян", "ньян"]),
        "pur" if n(2) >= 2 => (format!("м{}{}", long("у", n(1)), long("р", n(2))), &["мур", "пур"]),
        "purfect" if alone && n(2) >= 2 => (format!("му{}чательно", long("р", n(2))), &[]),
        "mr" if n(1) >= 2 => (format!("{}{}", long("м", n(0)), long("р", n(1))), &["мр"]),
        "mrp" | "brp" if n(1) >= 2 => (format!("м{}п", long("р", n(1))), &["мрп", "брп"]),
        "meow" | "miaow" | "meaow" => (format!("м{}{}", long("я", most(&(1..runs.len() - 1).collect::<Vec<_>>())), long("у", n(runs.len() - 1))), &["мяу", "меу", "мет", "меоу", "миау"]),
        "mew" if alone || n(1) + n(2) > 2 => (format!("м{}{}", long("я", n(1)), long("у", n(2))), &["мяу", "мяуканье"]),
        "mrow" | "mraow" | "mreow" => (format!("м{}{}{}", long("р", n(1)), long("я", most(&(2..runs.len() - 1).collect::<Vec<_>>())), long("у", n(runs.len() - 1))), &["мроу", "мрау", "мряу", "мреу"]),
        "his" if n(2) >= 3 || alone && n(2) == 2 => (long("ш", n(2).max(3)), &["шипение", "хис"]),
        "hs" if n(1) >= 3 => (long("ш", n(1)), &["хс"]),
        "rawr" => (format!("{}{}{}", long("р", n(0).max(2)), long("а", n(1)), long("р", n(3))), &["рор", "рар", "равр"]),
        "gr" if n(1) >= 2 => (format!("г{}", long("р", n(1))), &["гр"]),
        "awo" if n(2) >= 2 => (format!("а{}", long("у", n(2).max(3))), &["ура", "аву", "о", "оу", "ау"]),
        "wof" if n(1) >= 2 => (format!("г{}в", long("а", n(1) - 1)), &["гав"]),
        "arf" | "ruf" if alone => (format!("г{}в", long("а", n(if base == "arf" { 0 } else { 1 }))), &["гав"]),
        "yip" if alone => (format!("т{}в", long("я", n(1))), &["тяв"]),
        _ if base.len() >= 4 && base.len() % 2 == 0 && base.as_bytes().chunks(2).all(|c| c == b"mr") => (runs.iter().map(|&(c, k)| long(if c == 'm' { "м" } else { "р" }, k)).collect(), &["мрмр", "мрмрмр", "мрмрмрмр"]),
        _ => return None,
    })
}

fn cased_sound(was: &str, sound: &str) -> String {
    if was.len() > 1 && was.chars().all(|c| c.is_uppercase()) {
        sound.to_uppercase()
    } else {
        keep_case(was, sound)
    }
}

pub(crate) fn animal_line(orig: &str) -> Option<String> {
    let mut toks = split(orig);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    if words.is_empty() || !orig.contains(|c: char| c.is_ascii_punctuation()) && words.len() == 1 && orig.trim().len() <= 4 {
        return None;
    }
    for &at in &words {
        let parts: Option<Vec<String>> = toks[at].0.split('-').map(|w| animal_sound(w, true).map(|(ru, _)| cased_sound(w, &ru))).collect();
        toks[at].0 = parts?.join("-");
    }
    for pair in words.windows(2) {
        if pair[1] == pair[0] + 2 && toks[pair[0] + 1].0 == " " {
            toks[pair[0] + 1].0 = "-".to_string();
            if !toks[pair[1]].0.chars().all(char::is_uppercase) {
                toks[pair[1]].0 = toks[pair[1]].0.to_lowercase();
            }
        }
    }
    Some(toks.into_iter().map(|t| t.0).collect())
}

pub(crate) fn fix_animal_sounds(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let words: Vec<(String, Kind)> = split(orig).into_iter().filter(|t| t.1 == Kind::Word).collect();
    if words.iter().any(|w| game_genders.contains_key(&w.0.to_lowercase())) {
        return text.to_string();
    }
    if let Some(line) = animal_line(orig) {
        return line;
    }
    let sounds: Vec<(String, &[&str])> = words.iter().filter_map(|w| animal_sound(&w.0, false)).collect();
    if sounds.is_empty() {
        return text.to_string();
    }
    let mut toks = split(text);
    let mut from = 0;
    for (sound, known) in &sounds {
        let found = (from..toks.len()).find(|&i| {
            let low: String = runs(&toks[i].0.to_lowercase()).iter().map(|r| r.0).collect();
            toks[i].1 == Kind::Word && toks[i].0.chars().count() >= 2 && known.contains(&low.as_str())
        });
        if let Some(i) = found {
            toks[i].0 = cased_sound(&toks[i].0, sound);
            from = i + 1;
        }
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn fix_race_words(orig: &str, text: &str) -> String {
    const CREATURES: &[&str] = &["кош", "кот", "лис", "волк", "волч", "крол", "зай", "собак", "пёс", "дракон", "монстр", "слиз", "эльф", "гоблин", "демон", "вампир", "паук", "коров", "птиц", "зме", "русал", "робот", "призрак", "мыш", "панд", "тигр", "орк"];
    let low = orig.to_lowercase();
    let mut out = text.to_string();
    let words: Vec<&str> = low.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect();
    let girls = |w: &str| w == "girl" || w == "girls";
    let cat = words.iter().any(|w| matches!(*w, "catgirl" | "catgirls")) || words.windows(2).any(|w| w[0] == "cat" && girls(w[1]));
    if cat || low.contains("girl") {
        let mut toks = split(&out);
        for t in toks.iter_mut().filter(|t| t.1 == Kind::Word) {
            let ru = t.0.to_lowercase();
            let Some((first, second)) = ru.split_once('-') else { continue };
            let girl = |w: &str| w.starts_with("девуш") || w.starts_with("девоч");
            let new = if cat && girl(first) && second.starts_with("кош") {
                format!("кошко{}", first.replace("девоч", "девуш"))
            } else if cat && girl(second) && first.starts_with("кош") {
                format!("кошко{}", second.replace("девоч", "девуш"))
            } else if girl(first) && CREATURES.iter().any(|c| second.starts_with(c)) {
                format!("{}-{second}", first.replace("девоч", "девуш"))
            } else {
                continue;
            };
            t.0 = keep_case(&t.0, &new);
        }
        out = toks.into_iter().map(|t| t.0).collect();
    }
    if words.contains(&"affirmative") {
        out = out.replace("Утвердительный", "Подтверждаю").replace("Утвердительно", "Подтверждаю");
    }
    if low.trim_start().starts_with("negative.") {
        out = out.replacen("Отрицательный.", "Отрицательно.", 1);
    }
    out
}

fn en_words(text: &str) -> Vec<String> {
    strip_tags(text)
        .replace('’', "'")
        .to_ascii_lowercase()
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

fn pronoun_gender(words: &[String]) -> char {
    let she = words.iter().any(|w| matches!(w.as_str(), "she" | "her" | "hers" | "herself" | "she's" | "she'd" | "she'll"));
    let he = words.iter().any(|w| matches!(w.as_str(), "he" | "him" | "his" | "himself" | "he's" | "he'd" | "he'll"));
    match (she, he) {
        (true, false) => 'F',
        (false, true) => 'M',
        (false, false) => 'U',
        (true, true) => '?',
    }
}

fn find_role(words: &[String]) -> Option<(usize, &'static Role)> {
    let mut found = None;
    for (n, w) in words.iter().enumerate() {
        let bare = w.trim_end_matches("'s");
        let plural = bare.strip_suffix('s').unwrap_or("");
        if let Some(role) = ROLES.iter().find(|r| r.en.contains(&bare) || r.en.contains(&plural)) {
            if found.is_some() || !role.en.contains(&bare) {
                return None;
            }
            found = Some((n, role));
        }
    }
    found
}

fn only_describes(words: &[String]) -> bool {
    !words.iter().any(|w| {
        w.ends_with("ing")
            || w.contains('\'')
            || matches!(
                w.as_str(),
                "with" | "for" | "to" | "by" | "at" | "in" | "on" | "of" | "from" | "like" | "than" | "that" | "what" | "who" | "where" | "when" | "if" | "and" | "or" | "but" | "as"
                    | "i" | "you" | "he" | "she" | "we" | "they" | "it" | "me" | "him" | "them" | "us" | "sorry" | "glad" | "happy" | "fine" | "okay" | "about" | "around" | "friends"
            )
    })
}

pub(crate) fn mentioned_gender(script: &[ScriptEntry], at: usize, speaker: char, listener: char) -> char {
    let entry = &script[at];
    let bare = strip_tags(&entry.t);
    let clauses: Vec<Vec<String>> = bare.split(|c: char| matches!(c, '.' | ',' | '!' | '?' | ';' | ':' | '…' | '—' | '(' | ')' | '"' | '\n')).map(en_words).filter(|w| !w.is_empty()).collect();
    if find_role(&clauses.concat()).is_none() {
        return 'U';
    }
    let Some((n, (role, kind))) = clauses.iter().enumerate().find_map(|(n, c)| find_role(c).map(|r| (n, r))) else { return 'U' };
    let words = &clauses[n];
    for b in (0..role).rev() {
        let who = match words[b].as_str() {
            w @ ("you're" | "i'm" | "she's" | "he's") => w.split('\'').next().unwrap_or(""),
            "are" | "were" | "am" | "was" | "is" => {
                if let Some(p) = words.get(b + 1).filter(|w| b + 1 < role && matches!(w.as_str(), "you" | "i" | "she" | "he")) {
                    if !only_describes(&words[b + 2..role]) {
                        break;
                    }
                    return match p.as_str() { "you" => listener, "i" => speaker, "she" => 'F', _ => 'M' };
                }
                b.checked_sub(1).map_or("", |p| words[p].as_str())
            }
            _ => continue,
        };
        if !only_describes(&words[b + 1..role]) {
            break;
        }
        match who {
            "you" => return listener,
            "i" => return speaker,
            "she" => return 'F',
            "he" => return 'M',
            _ => {}
        }
        break;
    }
    if role <= 3 && !words[..role].iter().any(|w| matches!(w.as_str(), "her" | "his" | "she" | "he")) {
        match clauses.get(n + 1).and_then(|c| c.first()).map(String::as_str) {
            Some("she" | "she's") => return 'F',
            Some("he" | "he's") => return 'M',
            _ => {}
        }
    }
    let mine = words[..role].iter().rev().take(3).any(|w| w == "my");
    if !mine || kind.en.contains(&"friend") || pronoun_gender(&en_words(&entry.t)) != 'U' {
        return 'U';
    }
    let voice = strip_tags(&entry.w).trim().to_ascii_lowercase();
    if !matches!(voice.as_str(), "" | "n" | "narrator" | "thoughts" | "your thoughts") {
        return 'U';
    }
    let same = |e: &ScriptEntry| e.f == entry.f && e.s == entry.s;
    let mut found = 'U';
    let after = script[at + 1..].iter().take(NEAR).take_while(|e| same(e));
    let before = script[..at].iter().rev().take(NEAR).take_while(|e| same(e));
    for e in after.chain(before) {
        match pronoun_gender(&en_words(&e.t)) {
            'U' => {}
            g if found == 'U' || found == g => found = g,
            _ => return 'U',
        }
    }
    if found == '?' { 'U' } else { found }
}

fn agree(word: &str, case: usize, female: bool) -> Option<String> {
    const PRONOUNS: &[&str] = &["мо", "тво", "сво"];
    const FULL: &[&str] = &["наш", "ваш", "эт", "одн", "сам"];
    let low = word.to_lowercase();
    if matches!(low.as_str(), "его" | "её" | "ее" | "их" | "чего" | "кого" | "него") {
        return None;
    }
    for p in PRONOUNS {
        if low.strip_prefix(p).is_some_and(|e| matches!(e, "й" | "я" | "ю" | "его" | "ему" | "им" | "ем" | "ём" | "ей")) {
            let end = if female { ["я", "ей", "ей", "ю", "ей", "ей"] } else { ["й", "его", "ему", "его", "им", "ём"] };
            return Some(format!("{p}{}", end[case]));
        }
    }
    if matches!(low.as_str(), "этот" | "один") {
        return Some(match (female, low.as_str()) { (true, "этот") => "эта".into(), (true, _) => "одна".into(), _ => low });
    }
    for p in FULL {
        if low.strip_prefix(p).is_some_and(|e| matches!(e, "" | "а" | "у" | "ого" | "его" | "ому" | "ему" | "им" | "ом" | "ем" | "ой" | "ей")) {
            let soft = matches!(*p, "наш" | "ваш");
            let end = match (female, soft) {
                (true, true) => ["а", "ей", "ей", "у", "ей", "ей"],
                (true, false) => ["а", "ой", "ой", "у", "ой", "ой"],
                (false, true) => ["", "его", "ему", "его", "им", "ем"],
                (false, false) => ["", "ого", "ому", "ого", "им", "ом"],
            };
            if case == 0 && !female && !soft {
                return Some(match *p { "эт" => "этот".into(), "одн" => "один".into(), _ => "сам".into() });
            }
            return Some(format!("{p}{}", end[case]));
        }
    }
    let ending = ["ого", "его", "ому", "ему", "ый", "ий", "ой", "ым", "им", "ом", "ем", "ая", "яя", "ую", "юю", "ей"].iter().find(|e| low.ends_with(**e))?;
    let stem = low.strip_suffix(ending)?;
    if stem.chars().count() < 3 {
        return None;
    }
    let last = stem.chars().last()?;
    let hush = matches!(last, 'ж' | 'ш' | 'ч' | 'щ');
    let velar = matches!(last, 'к' | 'г' | 'х');
    let soft = !velar && !hush && matches!(*ending, "его" | "ему" | "ий" | "им" | "ем" | "яя" | "юю" | "ей");
    if !female && case == 0 && matches!(stem, "друг" | "молод" | "больш" | "чуж" | "плох" | "дорог" | "родн" | "прост" | "пуст" | "мужск" | "так" | "как") {
        return Some(format!("{stem}ой"));
    }
    let end = if female {
        if soft { ["яя", "ей", "ей", "юю", "ей", "ей"] } else if hush { ["ая", "ей", "ей", "ую", "ей", "ей"] } else { ["ая", "ой", "ой", "ую", "ой", "ой"] }
    } else if soft {
        ["ий", "его", "ему", "его", "им", "ем"]
    } else if hush {
        ["ий", "его", "ему", "его", "им", "ем"]
    } else if velar {
        ["ий", "ого", "ому", "ого", "им", "ом"]
    } else {
        ["ый", "ого", "ому", "ого", "ым", "ом"]
    };
    Some(format!("{stem}{}", end[case]))
}

fn agrees(word: &str, case: usize, female: bool) -> bool {
    let low = word.to_lowercase().replace('ё', "е");
    agree(&low, case, female).is_some_and(|w| w.replace('ё', "е") == low)
}

fn keep_case(was: &str, now: &str) -> String {
    let mut chars = now.chars();
    match chars.next() {
        Some(c) if was.chars().next().is_some_and(char::is_uppercase) => c.to_uppercase().chain(chars).collect(),
        _ => now.to_string(),
    }
}

fn is_genitive(before: Option<&str>) -> bool {
    let Some(w) = before else { return false };
    if matches!(w, "у" | "от" | "до" | "из" | "без" | "для" | "возле" | "около" | "кроме" | "после" | "против" | "ради" | "с" | "со" | "нет") {
        return true;
    }
    if matches!(w, "на" | "в" | "про" | "за" | "через" | "и" | "не" | "я" | "ты" | "он" | "она" | "мы" | "вы" | "они" | "уже" | "ещё" | "только" | "просто" | "даже" | "тоже") {
        return false;
    }
    let verb = ["ть", "ти", "чь", "ться", "тся", "л", "ла", "ли", "лся", "лась", "лись", "ю", "у", "ешь", "ёшь", "ишь", "ет", "ёт", "ит", "ем", "им", "ете", "ите", "ут", "ют", "ат", "ят", "й", "йте"];
    !verb.iter().any(|e| w.ends_with(e))
}

pub(crate) fn fix_role_gender(orig: &str, text: &str, person: char, game_terms: &HashMap<String, GameTerm>) -> String {
    if person != 'F' && person != 'M' {
        return text.to_string();
    }
    let Some((_, role)) = find_role(&en_words(orig)) else { return text.to_string() };
    if game_terms.keys().any(|t| en_words(t).iter().any(|w| role.en.contains(&w.as_str()))) {
        return text.to_string();
    }
    let female = person == 'F';
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for (n, &at) in words.iter().enumerate() {
        let low = toks[at].0.to_lowercase();
        let Some((case, forms, same_acc)) = role.ru.iter().find_map(|(m, f)| {
            let (from, to) = if female { (m, f) } else { (f, m) };
            from.iter().position(|w| *w == low).map(|c| (c, to, from[1] == from[3]))
        }) else {
            continue;
        };
        let mut first = n;
        while first > 0 && toks[words[first - 1]..words[first]].iter().all(|t| t.1 != Kind::Break) {
            if !agrees(&toks[words[first - 1]].0, case, !female) {
                break;
            }
            first -= 1;
        }
        let before = first
            .checked_sub(1)
            .filter(|&p| toks[words[p]..words[first]].iter().all(|t| t.1 != Kind::Break))
            .map(|p| toks[words[p]].0.to_lowercase());
        let case = match case {
            1 if female && same_acc && !is_genitive(before.as_deref()) => 3,
            2 if matches!(before.as_deref(), Some("о" | "об" | "обо" | "на" | "в" | "при")) => 5,
            c => c,
        };
        for &w in &words[first..n] {
            if let Some(rep) = agree(&toks[w].0, case, female) {
                toks[w].0 = keep_case(&toks[w].0, &rep);
            }
        }
        toks[at].0 = keep_case(&toks[at].0, forms[case]);
        changed = true;
        if case == 0 {
            let clause = (0..at).rev().find(|&j| toks[j].1 == Kind::Break).map_or(0, |j| j + 1);
            for j in clause..at {
                if matches!(toks[j].0.to_lowercase().as_str(), "какой" | "такой" | "какая" | "такая") && agrees(&toks[j].0, 0, !female) {
                    if let Some(rep) = agree(&toks[j].0, 0, female) {
                        toks[j].0 = keep_case(&toks[j].0, &rep);
                    }
                }
            }
        }
        if toks.get(at + 1).is_some_and(|t| t.0 == ",") {
            if let Some(&next) = words.get(n + 1).filter(|&&w| toks[at + 2..w].iter().all(|t| t.1 != Kind::Break)) {
                let low = toks[next].0.to_lowercase();
                let mut rel_pos = n + 1;
                let mut rel_prep: Option<String> = None;
                let is_rel_prep = |w: &str| {
                    matches!(
                        w,
                        "с" | "со" | "о" | "об" | "обо" | "к" | "ко" | "у" | "от" | "до" | "из" | "из-за"
                            | "без" | "для" | "против" | "ради" | "возле" | "около" | "вокруг" | "после"
                            | "вместо" | "кроме" | "про" | "через" | "за" | "под" | "над" | "перед" | "между"
                            | "в" | "во" | "на" | "при" | "по" | "рядом" | "вместе"
                    )
                };
                if is_rel_prep(&low) {
                    let mut p = n + 1;
                    while p < n + 3 {
                        let Some(&pw) = words.get(p).filter(|&&w| toks[at + 2..w].iter().all(|t| t.1 != Kind::Break)) else { break };
                        let pl = toks[pw].0.to_lowercase();
                        if is_rel_prep(&pl) {
                            rel_prep = Some(pl);
                            p += 1;
                        } else {
                            break;
                        }
                    }
                    rel_pos = p;
                }
                if let Some(&rel_tok) = words.get(rel_pos).filter(|&&w| toks[at + 2..w].iter().all(|t| t.1 != Kind::Break)) {
                    let rlow = toks[rel_tok].0.to_lowercase();
                    let rel_rep: Option<&str> = if female {
                        match rlow.as_str() {
                            "который" => Some("которая"),
                            "которого" => {
                                if matches!(
                                    rel_prep.as_deref(),
                                    Some("у" | "от" | "до" | "из" | "из-за" | "без" | "для" | "против" | "ради" | "возле" | "около" | "вокруг" | "после" | "вместо" | "кроме")
                                ) {
                                    Some("которой")
                                } else {
                                    Some("которую")
                                }
                            }
                            "которому" | "которым" | "котором" => Some("которой"),
                            _ => None,
                        }
                    } else {
                        match rlow.as_str() {
                            "которая" => Some("который"),
                            "которую" => Some("которого"),
                            "которой" => match rel_prep.as_deref() {
                                Some("с" | "со" | "над" | "под" | "перед" | "между" | "за") => Some("которым"),
                                Some("о" | "об" | "обо" | "в" | "во" | "на" | "при") => Some("котором"),
                                Some("к" | "ко" | "по") => Some("которому"),
                                Some("у" | "от" | "до" | "из" | "из-за" | "без" | "для" | "против" | "ради" | "возле" | "около" | "вокруг" | "после" | "вместо" | "кроме") => Some("которого"),
                                _ => None,
                            },
                            _ => None,
                        }
                    };
                    if let Some(to) = rel_rep {
                        toks[rel_tok].0 = to.into();
                        if matches!(rlow.as_str(), "который" | "которая") {
                            let verb = words[rel_pos + 1..].iter().copied().take_while(|&w| toks[rel_tok..w].iter().all(|t| t.1 != Kind::Break)).find_map(|w| {
                                adjust_past_verb_gender_ru(&toks[w].0, female).filter(|v| *v != toks[w].0).map(|v| (w, v))
                            });
                            if let Some((w, v)) = verb {
                                toks[w].0 = v;
                            }
                        }
                    }
                }
                let participle = ["ущ", "ющ", "ащ", "ящ", "вш"].iter().any(|m| low.contains(m));
                if participle && agrees(&low, case, !female) {
                    if let Some(rep) = agree(&low, case, female) {
                        toks[next].0 = rep;
                    }
                }
            }
        }
        if case == 0 {
            if let Some(&next) = words.get(n + 1).filter(|&&w| toks[at..w].iter().all(|t| t.1 != Kind::Break)) {
                let last = toks.get(next + 1).is_none_or(|t| t.1 == Kind::Break);
                if last && agrees(&toks[next].0, 0, !female) {
                    if let Some(rep) = agree(&toks[next].0, 0, female) {
                        toks[next].0 = rep;
                    }
                } else if let Some(rep) = adjust_past_verb_gender_ru(&toks[next].0, female) {
                    toks[next].0 = rep;
                }
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|(s, _)| s).collect()
}
