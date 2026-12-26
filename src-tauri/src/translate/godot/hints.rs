use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::GodotTexts;

const NEXT_KEYS: &[&str] = &["go to", "goto", "go_to", "next", "next_id", "next_node", "targets"];
const TERMS: &[(&str, &str)] = &[
    ("love", "любовь"), ("affection", "симпатия"), ("heat", "возбуждение"), ("lust", "похоть"), ("arousal", "возбуждение"), ("patience", "терпение"),
    ("obedience", "послушание"), ("trust", "доверие"), ("friendship", "дружба"), ("relationship", "отношения"), ("happiness", "счастье"), ("mood", "настроение"),
    ("respect", "уважение"), ("fear", "страх"), ("anger", "злость"), ("stress", "стресс"), ("sanity", "рассудок"), ("willpower", "воля"),
    ("resistance", "сопротивление"), ("awareness", "настороженность"), ("suspicion", "подозрение"), ("notoriety", "дурная слава"), ("reputation", "репутация"),
    ("corruption", "порча"), ("karma", "карма"), ("morality", "мораль"), ("cash", "деньги"), ("money", "деньги"), ("gold", "золото"), ("coins", "монеты"),
    ("credits", "кредиты"), ("vigor", "бодрость"), ("focus", "фокус"), ("energy", "энергия"), ("stamina", "выносливость"), ("health", "здоровье"), ("hp", "здоровье"),
    ("mana", "мана"), ("max_vigor", "макс. бодрость"), ("max_focus", "макс. фокус"), ("gym_max_vigor", "макс. бодрость"), ("lecture_max_focus", "макс. фокус"),
    ("o_progress", "прогресс до оргазма"), ("strength", "сила"), ("intelligence", "интеллект"), ("charisma", "харизма"), ("subterfuge", "скрытность"),
    ("perversion", "развратность"), ("agility", "ловкость"), ("dexterity", "ловкость"), ("luck", "удача"), ("experience", "опыт"), ("xp", "опыт"), ("level", "уровень"),
    ("skill_points", "очки навыков"), ("random_cravings", "случайная тяга"), ("random_sensitivities", "случайная чувствительность"),
    ("random_opinions_skills", "случайное мнение или навык"), ("craving", "тяга"), ("sensitivity", "чувствительность"), ("opinion", "мнение"), ("sex_skill", "навык"),
    ("heart_level", "сердца"), ("heat_state", "возбуждение"), ("obedience_level", "послушание"), ("obedience_stage", "послушание"), ("quest_stage", "шаг задания"), ("quest_flag", "задание"),
    ("has_item", "предмет"), ("can_afford_item", "хватает денег на"), ("talent_learned", "талант"), ("mc_attr", "характеристика"), ("is_phase", "время суток"),
    ("girl_phase_flag", "сегодня в это время было"), ("girl_day_flag", "сегодня было"), ("girl_flag", "событие"), ("mc_flag", "событие"),
    ("girl_status_effect", "состояние"), ("leverage_flag", "рычаг давления"), ("is_aware_state", "состояние"), ("current_room_is", "место"), ("is_raining", "дождь"),
    ("room_is_public", "людное место"), ("room_can_be_locked", "дверь запирается"), ("secluded_area_is_nearby", "рядом есть укромное место"),
    ("voyeur_in_room", "кто-то подглядывает"), ("has_used_attack", "приём уже использован"), ("has_h_move", "доступное действие"), ("has_gift_for", "есть подарок для"),
    ("global_counter", "счётчик"), ("p1_slot_filled", "надето"), ("p1_slot_pulled", "сдвинуто"), ("morning", "утро"), ("afternoon", "день"), ("evening", "вечер"), ("night", "ночь"),
    ("next", "следующая часть дня"), ("room_is_locked", "дверь заперта"), ("mc_is_naked", "вы раздеты"),
];
const BAD_WHEN_UP: &[&str] = &["notoriety", "awareness", "suspicion", "stress", "fear", "anger", "resistance", "corruption"];

pub(super) fn is_graph(v: &Value) -> bool {
    let Value::Object(m) = v else { return false };
    let nodes: Vec<_> = m.values().filter_map(|x| x.as_object()).collect();
    nodes.len() >= 2 && nodes.iter().filter(|n| NEXT_KEYS.iter().any(|k| n.contains_key(*k))).count() * 2 > nodes.len()
}

fn nexts(n: &Value) -> Vec<String> {
    let Some(v) = NEXT_KEYS.iter().find_map(|k| n.get(*k)) else { return Vec::new() };
    let one = |x: &Value| x.as_str().map(String::from).or_else(|| x.as_i64().map(|i| i.to_string()));
    match v {
        Value::Array(a) => a.iter().filter_map(one).collect(),
        x => one(x).into_iter().collect(),
    }
}

fn s<'a>(n: &'a Value, k: &str) -> &'a str {
    n.get(k).and_then(|v| v.as_str()).unwrap_or("")
}

fn is_choice(id: &str, n: &Value) -> bool {
    id.to_ascii_uppercase().starts_with("CHOICE") || matches!(s(n, "type").to_ascii_lowercase().as_str(), "choice" | "option" | "response")
}

fn upper(x: &str) -> String {
    let mut c = x.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

pub(super) fn name_trees(out: &mut GodotTexts, graphs: Vec<(String, Value)>) {
    let mut refs: HashSet<&str> = HashSet::new();
    for n in graphs.iter().filter_map(|g| g.1.as_object()).flat_map(|m| m.values()) {
        refs.extend([s(n, "dest_node"), s(n, "subtree_id")].into_iter().filter(|x| !x.is_empty()));
    }
    let name = |path: &str, skip: usize| {
        let segs: Vec<&str> = path.trim_end_matches(".json").split('/').collect();
        segs[skip.min(segs.len() - 1)..].join("_")
    };
    let hits = |skip: usize| graphs.iter().filter(|g| refs.contains(name(&g.0, skip).as_str())).count();
    let best = (0..8).max_by_key(|k| (hits(*k), *k)).unwrap_or(0);
    let ids: Vec<String> = graphs.iter().map(|g| name(&g.0, best)).collect();
    for (id, (path, v)) in ids.into_iter().zip(graphs) {
        let id = if out.trees.contains_key(&id) { path.trim_end_matches(".json").to_string() } else { id };
        out.paths.insert(id.clone(), path);
        out.trees.insert(id, v);
    }
}

pub(super) fn graph_lines(out: &mut GodotTexts) {
    let mut people: BTreeSet<String> = BTreeSet::new();
    for n in out.trees.values().filter_map(|t| t.as_object()).flat_map(|m| m.values()) {
        for (k, v) in n.as_object().into_iter().flatten() {
            if k.ends_with("person_id") || k.ends_with("girl_id") || k.ends_with("character_id") {
                if let Some(p) = v.as_str().filter(|p| p.len() > 2 && !matches!(*p, "clear" | "none" | "slideshow" | "null")) {
                    people.insert(p.to_string());
                }
            }
        }
    }
    let trees = std::mem::take(&mut out.trees);
    for (tree, t) in &trees {
        let path = out.paths.get(tree).cloned().unwrap_or_default();
        let main = path.split(['/', '_', '.']).find(|x| people.contains(*x)).map(upper).unwrap_or_default();
        let second = t
            .as_object()
            .into_iter()
            .flat_map(|m| m.values())
            .map(|n| s(n, "second_person_id"))
            .find(|p| people.contains(*p))
            .map(upper)
            .unwrap_or_default();
        for (id, n) in t.as_object().into_iter().flatten() {
            let text = s(n, "text");
            if text.starts_with('#') {
                continue;
            }
            let tag = ["NPC_nametag", "speaker_name", "character", "who"].iter().map(|k| s(n, k)).find(|x| !x.is_empty()).unwrap_or("");
            let who = match n.get("speaker") {
                Some(Value::String(w)) => w.clone(),
                Some(Value::Number(i)) if matches!(i.as_i64(), Some(1 | 3)) => main.clone(),
                Some(Value::Number(i)) if i.as_i64() == Some(2) => second.clone(),
                Some(Value::Number(i)) if i.as_i64() == Some(0) => String::new(),
                _ => tag.to_string(),
            };
            out.keys.insert("text".into());
            out.add(text, &who, if is_choice(id, n) { "menu" } else { "say" }, tree);
            if !tag.is_empty() {
                out.keys.insert("NPC_nametag".into());
                out.add(tag, "", "ui", tree);
            }
        }
    }
    out.trees = trees;
}

struct Ret<'a> {
    tree: &'a str,
    outputs: Option<&'a Map<String, Value>>,
    fallback: Option<String>,
    up: Option<&'a Ret<'a>>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Branch {
    Sure,
    Yes,
    No,
    Maybe,
}

#[derive(Default)]
struct Walk {
    left: usize,
    seen: HashSet<(String, String, u8)>,
    effects: BTreeMap<(Branch, String), Effect>,
    notes: Vec<(Branch, &'static str, String)>,
}

#[derive(Clone)]
struct Effect {
    lo: f64,
    hi: f64,
    vague: String,
    order: usize,
    down_good: bool,
    neutral: bool,
}

struct Ctx<'a> {
    trees: &'a BTreeMap<String, Value>,
    ramps: HashMap<(&'a str, &'a str), &'a str>,
    paths: &'a HashMap<String, String>,
    names: &'a HashMap<String, String>,
    reactions: &'a HashMap<String, Value>,
}

impl<'a> Ctx<'a> {
    fn term(&self, key: &str) -> String {
        if let Some((_, r)) = TERMS.iter().find(|(k, _)| *k == key) {
            return r.to_string();
        }
        if let Some(n) = self.names.get(key).filter(|n| n.chars().any(|c| matches!(c, 'А'..='я'))) {
            return n.split(" ({").next().unwrap_or(n).to_string();
        }
        for p in ["craving", "sensitivity", "opinion", "sex_skill"] {
            if let Some(rest) = key.strip_prefix(p).and_then(|r| r.strip_prefix('_')) {
                return format!("{}: {}", self.term(p), self.term(rest));
            }
        }
        self.names.get(key).cloned().unwrap_or_else(|| key.replace('_', " "))
    }

    fn effect(&self, w: &mut Walk, b: Branch, who: &str, key: &str, v: &Value) {
        let (mut num, mut vague) = (v.as_f64(), String::new());
        if let Some(t) = v.as_str() {
            num = t.parse().ok();
            if num.is_none() {
                let (a, z) = t.split_once(':').unwrap_or((t, ""));
                if let Ok(r) = a.parse::<f64>() {
                    vague = if r < 0.0 { "↓" } else { "↑" }.repeat((r.abs().round() as usize).clamp(1, 3));
                    num = Some(r);
                } else {
                    let size = match a {
                        "low" => "немного",
                        "medium" => "средне",
                        "high" | "very_high" => "сильно",
                        _ => "",
                    };
                    let neg = z.starts_with('-') || a.contains("cost");
                    vague = format!("{}{}{size}", if neg { "↓" } else { "↑" }, if size.is_empty() { "" } else { " " });
                    num = Some(if neg { -1.0 } else { 1.0 });
                }
            }
        }
        let Some(x) = num.filter(|x| *x != 0.0) else { return };
        let label = if who.is_empty() { self.term(key) } else { format!("{} {who}", self.term(key)) };
        let order = w.effects.len();
        let down_good = BAD_WHEN_UP.contains(&key);
        let e = w.effects.entry((b, label)).or_insert(Effect { lo: x, hi: x, vague: vague.clone(), order, down_good, neutral: key == "o_progress" });
        e.lo = e.lo.min(x);
        e.hi = e.hi.max(x);
        if vague.chars().count() > e.vague.chars().count() {
            e.vague = vague;
        }
    }

    fn note(&self, w: &mut Walk, b: Branch, kind: &'static str, text: String) {
        if !text.is_empty() && !w.notes.iter().any(|n| n.2 == text) {
            w.notes.push((b, kind, text));
        }
    }

    fn person(&self, tree: &str, n: &Value) -> String {
        let t = s(n, "reaction_target");
        if t == "PLAYER" {
            return String::new();
        }
        let path = self.paths.get(tree).map(String::as_str).unwrap_or("");
        let owner = path.rsplit('/').nth(1).unwrap_or("");
        if t == "MAIN_PERSON" && self.reactions.keys().any(|k| k.starts_with(&format!("{owner}/"))) {
            return upper(owner);
        }
        String::new()
    }

    fn react(&self, w: &mut Walk, b: Branch, tree: &str, n: &Value) {
        let who = self.person(tree, n);
        let id = s(n, "reaction_id");
        let over = self.reactions.get(&format!("{}/{id}", if who.is_empty() { "player".into() } else { who.to_lowercase() }));
        let own = n.as_object().into_iter().flatten().filter(|(k, _)| k.starts_with("reaction_"));
        let set: Vec<(&String, &Value)> = match over {
            Some(o) => o.as_object().into_iter().flatten().collect(),
            None => own.collect(),
        };
        for (k, v) in set {
            if !(k.ends_with("resources") || k.ends_with("attributes") || k.ends_with("rewards") || k.ends_with("stats")) {
                continue;
            }
            for (key, x) in v.as_object().into_iter().flatten() {
                self.effect(w, b, if k.contains("player") { "" } else { &who }, key, x);
            }
        }
    }

    fn signal(&self, w: &mut Walk, b: Branch, sig: &str) {
        let p: Vec<&str> = sig.split(':').collect();
        let a = |i: usize| p.get(i).copied().unwrap_or("");
        match p[0] {
            "set_quest_stage" | "advance_quest" => self.note(w, b, "good", format!("задание «{}»: шаг {}", self.term(a(1)), a(2))),
            "give_item" | "add_item" => self.note(w, b, "good", format!("получите: {}", self.term(a(1)))),
            "take_item" | "remove_item" => self.note(w, b, "bad", format!("отдадите: {}", self.term(a(1)))),
            "unlock_photo" | "unlock_scene" | "unlock_gallery" => self.note(w, b, "good", "новое фото или сцена в галерее".into()),
            "apply_anger_strike" => self.note(w, b, "bad", format!("{} разозлится", upper(a(1)))),
            "recover_from_anger" => self.note(w, b, "good", format!("{} перестанет злиться", upper(a(1)))),
            "restore_patience" => self.note(w, b, "good", format!("терпение {} восстановится", upper(a(1)))),
            "set_leverage_flag" => self.note(w, b, "good", format!("рычаг давления на {}: {}", upper(a(1)), self.term(a(2)))),
            "set_heart_level" => self.note(w, b, "good", format!("сердца {}: {}", upper(a(1)), a(2))),
            "set_obedience_stage" => self.note(w, b, "good", format!("послушание {}: ступень {}", upper(a(1)), a(2))),
            "mod_player_attribute" | "add_stat" | "mod_stat" => self.effect(w, b, "", a(1), &json!(a(2))),
            _ => {}
        }
    }

    fn label(&self, w: &mut Walk, tree: &'a str, label: &str, b: Branch, hop: usize, ret: Option<&Ret<'a>>) {
        if let Some(n) = self.ramps.get(&(tree, label)) {
            self.go(w, tree, n, b, hop, ret);
        }
    }

    fn go(&self, w: &mut Walk, tree: &'a str, id: &str, b: Branch, hop: usize, ret: Option<&Ret<'a>>) {
        if w.left == 0 || !w.seen.insert((tree.into(), id.into(), b as u8)) {
            return;
        }
        w.left -= 1;
        let Some(n) = self.trees.get(tree).and_then(|t| t.get(id)) else { return };
        if is_choice(id, n) {
            return;
        }
        let unsure = |x: Branch| if x == Branch::Sure { Branch::Maybe } else { x };
        let outs = |k: &str| n.get(k).and_then(|v| v.as_object());
        for sig in n.get("signals").and_then(|v| v.as_array()).into_iter().flatten().filter_map(|x| x.as_str()) {
            self.signal(w, b, sig);
        }
        if id.starts_with("TRANSITION") {
            let phase = s(n, "phase");
            if !phase.is_empty() && phase != "no_change" {
                self.note(w, b, "info", format!("пройдёт время: {}", self.term(&phase.to_lowercase())));
            }
            let room = s(n, "room_id");
            if !room.is_empty() {
                self.note(w, b, "info", format!("переход: {}", self.term(room)));
            }
        }
        if id.starts_with("OFFRAMP") {
            let out = s(n, "dest_outcome");
            match s(n, "dest_type") {
                "SAME_TREE" => self.label(w, tree, out, b, hop, ret),
                "OUTSIDE_TREE" if hop > 0 && !s(n, "dest_node").starts_with("nav_") => {
                    if let Some((k, _)) = self.trees.get_key_value(s(n, "dest_node")) {
                        self.label(w, k, out, b, hop - 1, ret);
                    }
                }
                "TERMINATE" => {
                    if let Some(r) = ret {
                        match r.outputs.and_then(|o| o.get(out)).and_then(|x| x.as_str()) {
                            Some(l) => self.label(w, r.tree, l, b, hop, r.up),
                            None => {
                                if let Some(f) = &r.fallback {
                                    self.go(w, r.tree, f, b, hop, r.up);
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
            return;
        }
        if id.starts_with("EVENT") {
            match s(n, "event_type") {
                "REACTION" => self.react(w, b, tree, n),
                "NEGOTIATION" => self.note(w, b, "info", "начнутся переговоры".into()),
                "SUBTREE" => {
                    let sub = match s(n, "subtree_id") {
                        "" => tree,
                        x => x,
                    };
                    if let (Some((k, _)), true) = (self.trees.get_key_value(sub), hop > 0) {
                        let r = Ret { tree, outputs: outs("subtree_outputs"), fallback: nexts(n).into_iter().next(), up: ret };
                        self.label(w, k, s(n, "subtree_start"), b, hop - 1, Some(&r));
                        return;
                    }
                }
                "SPLIT" => {
                    let kind = s(n, "split_type");
                    if kind == "PERMISSION_CHECK" {
                        if let Some(d) = n.pointer("/split_permission_difficulties/success").and_then(|x| x.as_f64()).filter(|d| *d > 0.0) {
                            self.note(w, b, "info", format!("нужно согласие, сложность {d} из 10"));
                        }
                        let o = outs("split_permission_outcomes");
                        for (keys, nb) in [(["yes_love", "yes_heat", "yes_obey"], Branch::Yes), (["refusal", "objection", ""], Branch::No)] {
                            let nb = if b == Branch::Sure { nb } else { b };
                            for l in keys.iter().filter_map(|k| o.and_then(|o| o.get(*k))).filter_map(|x| x.as_str()).collect::<BTreeSet<_>>() {
                                self.label(w, tree, l, nb, hop, ret);
                            }
                        }
                        return;
                    }
                    let mut labels: BTreeSet<&str> = BTreeSet::new();
                    for (k, v) in n.as_object().into_iter().flatten().filter(|(k, _)| k.starts_with("split_")) {
                        if k.ends_with("_outcome") {
                            labels.extend(v.as_str().filter(|x| !x.is_empty()));
                        } else if k.ends_with("random_outcomes") {
                            labels.extend(v.as_object().into_iter().flatten().map(|x| x.0.as_str()));
                        } else if k.ends_with("_outcomes") {
                            labels.extend(v.as_object().into_iter().flatten().filter_map(|x| x.1.as_str()).filter(|x| !x.is_empty()));
                        }
                    }
                    let nb = if labels.len() > 1 { unsure(b) } else { b };
                    for l in labels {
                        self.label(w, tree, l, nb, hop, ret);
                    }
                    return;
                }
                _ => {}
            }
        }
        let next = nexts(n);
        let has_choice = next.iter().any(|x| {
            let Some(c) = self.trees[tree].get(x) else { return false };
            is_choice(x, c) || x.starts_with("LOGIC") && nexts(c).iter().any(|y| self.trees[tree].get(y).is_some_and(|z| is_choice(y, z)))
        });
        if has_choice {
            return;
        }
        let nb = if next.len() > 1 { unsure(b) } else { b };
        for x in &next {
            self.go(w, tree, x, nb, hop, ret);
        }
    }

    fn condition(&self, n: &Value) -> String {
        let mut out = Vec::new();
        for (op, mark) in [("if_boolean", ""), ("if_equal", " = "), ("if_greater", " больше "), ("if_less", " меньше ")] {
            for (k, v) in n.get(op).and_then(|x| x.as_object()).into_iter().flatten() {
                let mut parts = k.split(':');
                let head = self.term(parts.next().unwrap_or(""));
                let rest: Vec<String> = parts.map(|p| TERMS.iter().find(|t| t.0 == p).map(|t| t.1.to_string()).unwrap_or_else(|| upper(&self.term(p)))).collect();
                let name = if rest.is_empty() { head } else { format!("{head}: {}", rest.join(", ")) };
                out.push(match v {
                    Value::Bool(true) if mark.is_empty() => name,
                    Value::Bool(false) if mark.is_empty() => format!("не {name}"),
                    Value::String(x) if x.is_empty() => format!("{name}{mark}нет"),
                    Value::String(x) => format!("{name}{mark}{x}"),
                    x => format!("{name}{mark}{x}"),
                });
            }
        }
        for (k, v) in n.get("has_garment").and_then(|x| x.as_object()).into_iter().flatten() {
            out.push(format!("{}надето: {}", if v == &json!(true) { "" } else { "не " }, self.term(k)));
        }
        out.join(if s(n, "if_operator") == "OR" { " или " } else { ", " })
    }
}

fn number(x: f64) -> String {
    let t = if x.fract() == 0.0 { format!("{}", x.abs() as i64) } else { format!("{:.1}", x.abs()) };
    format!("{}{t}", if x < 0.0 { "−" } else { "+" })
}

fn render(w: &Walk) -> Vec<Value> {
    let mut rows: Vec<(Branch, usize, &str, String)> = Vec::new();
    for ((b, label), e) in &w.effects {
        let amount = if !e.vague.is_empty() {
            e.vague.clone()
        } else if e.lo == e.hi {
            number(e.lo)
        } else {
            format!("{}…{}", number(e.lo), number(e.hi))
        };
        let up = e.lo + e.hi > 0.0;
        let kind = if e.neutral || e.lo < 0.0 && e.hi > 0.0 { "info" } else if up != e.down_good { "good" } else { "bad" };
        rows.push((*b, 100 + e.order, kind, format!("{amount} {label}")));
    }
    for (i, (b, k, t)) in w.notes.iter().enumerate() {
        rows.push((*b, i, k, t.clone()));
    }
    rows.sort_by_key(|r| (r.0, r.1));
    let sure: HashSet<String> = rows.iter().filter(|r| r.0 == Branch::Sure).map(|r| r.3.clone()).collect();
    rows.iter()
        .filter(|r| r.0 == Branch::Sure || !sure.contains(&r.3))
        .map(|(b, _, k, t)| {
            let p = match b {
                Branch::Sure => "",
                Branch::Yes => "при согласии: ",
                Branch::No => "при отказе: ",
                Branch::Maybe => "возможно: ",
            };
            json!([k, format!("{p}{t}")])
        })
        .collect()
}

pub(super) fn build(texts: &GodotTexts) -> Value {
    let mut ramps = HashMap::new();
    for (t, v) in &texts.trees {
        for (id, n) in v.as_object().into_iter().flatten() {
            if let Some(k) = n.get("string_key").and_then(|x| x.as_str()) {
                ramps.insert((t.as_str(), k), id.as_str());
            }
        }
    }
    let ctx = Ctx { trees: &texts.trees, ramps, paths: &texts.paths, names: &texts.names, reactions: &texts.reactions };
    let mut trees = Map::new();
    for (tree, v) in &texts.trees {
        let Some(nodes) = v.as_object() else { continue };
        let mut group: HashMap<&str, usize> = HashMap::new();
        let mut needs: HashMap<&str, BTreeSet<String>> = HashMap::new();
        for (gi, (id, n)) in nodes.iter().enumerate() {
            if is_choice(id, n) || id.starts_with("LOGIC") {
                continue;
            }
            for x in nexts(n) {
                let Some((k, c)) = nodes.get_key_value(&x) else { continue };
                if is_choice(k, c) {
                    group.entry(k).or_insert(gi);
                    needs.entry(k).or_default().insert(String::new());
                } else if k.starts_with("LOGIC") {
                    for y in nexts(c) {
                        if let Some((k2, _)) = nodes.get_key_value(&y).filter(|(k2, c2)| is_choice(k2, c2)) {
                            group.entry(k2).or_insert(gi);
                            needs.entry(k2).or_default().insert(ctx.condition(c));
                        }
                    }
                }
            }
        }
        let mut list = Map::new();
        for (id, n) in nodes.iter().filter(|(id, n)| is_choice(id, n)) {
            let mut w = Walk { left: 260, ..Default::default() };
            let next = nexts(n);
            if let Some(c) = n.get("cost_amount") {
                let key = s(n, "cost_resource");
                match c.as_f64() {
                    Some(x) => ctx.effect(&mut w, Branch::Sure, "", key, &json!(-x)),
                    None => ctx.note(&mut w, Branch::Sure, "bad", format!("потратится {}", ctx.term(key))),
                }
            }
            for x in &next {
                ctx.go(&mut w, tree, x, if next.len() > 1 { Branch::Maybe } else { Branch::Sure }, 3, None);
            }
            let need = needs.get(id.as_str()).filter(|c| !c.contains("")).map(|c| c.iter().cloned().collect::<Vec<_>>().join(" или ")).unwrap_or_default();
            list.insert(id.clone(), json!({ "t": s(n, "text"), "go": next, "h": render(&w), "g": group.get(id.as_str()), "n": need }));
        }
        if !list.is_empty() {
            trees.insert(tree.clone(), Value::Object(list));
        }
    }
    for (name, text) in &texts.timelines {
        let list = timeline_choices(&ctx, text);
        if !list.is_empty() {
            trees.insert(name.clone(), Value::Object(list));
        }
    }
    let terms: BTreeMap<&str, &str> = TERMS.iter().copied().collect();
    json!({ "trees": trees, "terms": terms })
}

fn timeline_choices(ctx: &Ctx, text: &str) -> Map<String, Value> {
    let rows: Vec<(usize, &str)> = text.lines().filter(|l| !l.trim().is_empty()).map(|l| (l.len() - l.trim_start().len(), l.trim())).collect();
    let mut out = Map::new();
    let mut group = 0;
    let mut last: Option<(usize, usize)> = None;
    for (i, &(pad, l)) in rows.iter().enumerate() {
        let Some(c) = l.strip_prefix("- ") else { continue };
        let end = (i + 1..rows.len()).find(|&j| rows[j].0 <= pad).unwrap_or(rows.len());
        if last != Some((pad, i)) {
            group += 1;
        }
        last = Some((pad, end));
        let (title, rest) = c.split_once(" | ").or_else(|| c.split_once(" [if")).unwrap_or((c, ""));
        let need = rest.trim_start_matches("[if").split(']').next().unwrap_or("").replace(['{', '}'], "").trim().to_string();
        let mut w = Walk::default();
        let mut deep = usize::MAX;
        for &(p, b) in &rows[i + 1..end] {
            if p > deep {
                continue;
            }
            deep = usize::MAX;
            let branch = if b.starts_with("- ") || b.starts_with("if ") || b.starts_with("elif ") || b.starts_with("else") {
                deep = p;
                continue;
            } else {
                Branch::Sure
            };
            if let Some(x) = b.strip_prefix("set {") {
                let (name, x) = x.split_once('}').unwrap_or((x, ""));
                let x = x.trim();
                let sign = if x.starts_with("-=") { "-" } else { "" };
                match x.strip_prefix("+=").or_else(|| x.strip_prefix("-=")) {
                    Some(v) => ctx.effect(&mut w, branch, "", name.rsplit('.').next().unwrap_or(name), &json!(format!("{sign}{}", v.trim()))),
                    None => ctx.note(&mut w, branch, "info", format!("{} {x}", ctx.term(name.rsplit('.').next().unwrap_or(name)))),
                }
            } else if b.starts_with("[end_timeline") {
                ctx.note(&mut w, branch, "info", "сцена закончится".into());
            } else if let Some(j) = b.strip_prefix("jump ") {
                ctx.note(&mut w, branch, "info", format!("переход: {}", ctx.term(j.trim_end_matches('/'))));
            }
        }
        out.insert(format!("CHOICE_{i}"), json!({ "t": title.trim(), "go": [], "h": render(&w), "g": group, "n": need }));
    }
    out
}

pub(super) fn timeline_lines(out: &mut GodotTexts) {
    for (name, text) in out.timelines.clone() {
        for l in text.lines().map(str::trim) {
            if let Some(c) = l.strip_prefix("- ") {
                let t = c.split(" | ").next().unwrap_or(c).split(" [if").next().unwrap_or(c);
                out.add(t.trim(), "", "menu", &name);
                continue;
            }
            if l.starts_with(['[', '#']) || ["set ", "jump ", "label ", "if ", "elif ", "else", "do ", "join ", "leave ", "update ", "return", "while "].iter().any(|p| l.starts_with(p)) {
                continue;
            }
            let (who, t) = match l.split_once(": ") {
                Some((w, t)) if w.split_whitespace().count() <= 3 && !w.contains(['.', '!', '?']) => (w.split(" (").next().unwrap_or(w).trim_matches('"'), t),
                _ => ("", l),
            };
            out.add(t.trim(), who, "say", &name);
        }
    }
}
