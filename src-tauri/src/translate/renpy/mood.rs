use std::collections::{HashMap, VecDeque};

use crate::translate::renpy::engine::{
    contains_en_word, detect_en_leading_stutter, en_lower, find_en_stretched_trigger,
    fix_dialogue_ty, replace_ru_phrase, stable_line_hash, ExtractedItem,
};

pub(crate) const LINE_MOOD_COUNT: usize = 30;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LineMood {
    Neutral = 0,
    Formal = 1,
    Cold = 2,
    Warm = 3,
    Playful = 4,
    Flirty = 5,
    Quiet = 6,
    Tsundere = 7,
    Angry = 8,
    Unhinged = 9,
    Scared = 10,
    Sad = 11,
    Aroused = 12,
    Masochist = 13,
    Nympho = 14,
    Dominant = 15,
    Yandere = 16,
    Smart = 17,
    FamilyIntimate = 18,
    Strict = 19,
    Sarcastic = 20,
    Kuudere = 21,
    Gyaru = 22,
    Goth = 23,
    Tech = 24,
    Catgirl = 25,
    Puppy = 26,
    Rich = 27,
    Tomboy = 28,
    Milf = 29,
}

impl LineMood {
    pub(crate) fn from_index(idx: usize) -> Self {
        match idx {
            1 => Self::Formal,
            2 => Self::Cold,
            3 => Self::Warm,
            4 => Self::Playful,
            5 => Self::Flirty,
            6 => Self::Quiet,
            7 => Self::Tsundere,
            8 => Self::Angry,
            9 => Self::Unhinged,
            10 => Self::Scared,
            11 => Self::Sad,
            12 => Self::Aroused,
            13 => Self::Masochist,
            14 => Self::Nympho,
            15 => Self::Dominant,
            16 => Self::Yandere,
            17 => Self::Smart,
            18 => Self::FamilyIntimate,
            19 => Self::Strict,
            20 => Self::Sarcastic,
            21 => Self::Kuudere,
            22 => Self::Gyaru,
            23 => Self::Goth,
            24 => Self::Tech,
            25 => Self::Catgirl,
            26 => Self::Puppy,
            27 => Self::Rich,
            28 => Self::Tomboy,
            29 => Self::Milf,
            _ => Self::Neutral,
        }
    }
}

pub(crate) fn score_line_moods(orig: &str) -> [u16; LINE_MOOD_COUNT] {
    let mut sc = [0u16; LINE_MOOD_COUNT];
    let low = en_lower(orig);

    const FORMAL_PHRASES: &[&str] = &[
        "excuse me", "allow me", "if you please", "my apologies", "with respect",
    ];
    const FORMAL_WORDS: &[&str] = &[
        "sir", "ma'am", "madam", "pardon", "certainly", "indeed", "perhaps",
        "however", "furthermore", "shall", "apologies", "regards", "kindly", "unfortunately",
    ];
    for &p in FORMAL_PHRASES {
        if low.contains(p) { sc[LineMood::Formal as usize] += 2; }
    }
    for &w in FORMAL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Formal as usize] += 2; }
    }

    const COLD_PHRASES: &[&str] = &[
        "don't waste my time", "doesn't concern", "not my problem", "as you wish",
        "if you insist", "move along", "step aside", "spare me", "how pathetic",
        "watch your tone", "know your place", "you bore me", "don't test me",
        "none of your business", "stay out of this", "save it",
    ];
    const COLD_WORDS: &[&str] = &[
        "irrelevant", "dismissed", "predictable", "meaningless", "pointless", "disappointing",
    ];
    for &p in COLD_PHRASES {
        if low.contains(p) { sc[LineMood::Cold as usize] += 3; }
    }
    for &w in COLD_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Cold as usize] += 2; }
    }

    const WARM_PHRASES: &[&str] = &[
        "i'm here for you", "count on me", "you got this", "you've got this",
        "hang in there", "cheer up", "it'll be okay", "everything will be okay",
        "thank goodness", "so proud of you", "don't beat yourself up", "means a lot to me",
        "glad you're okay", "take care of yourself", "i owe you one",
    ];
    const WARM_WORDS: &[&str] = &["sweetheart", "darling", "kind", "gentle", "grateful"];
    for &p in WARM_PHRASES {
        if low.contains(p) { sc[LineMood::Warm as usize] += 3; }
    }
    for &w in WARM_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Warm as usize] += 2; }
    }

    if orig.contains("???") || orig.contains("?!") || orig.contains("!?") {
        sc[LineMood::Playful as usize] += 2;
    }
    if find_en_stretched_trigger(orig).is_some() {
        sc[LineMood::Playful as usize] += 3;
    }
    const PLAYFUL_WORDS: &[&str] = &[
        "lmao", "lmfao", "rofl", "lol", "bruh", "wtf", "bro", "dude", "fr",
        "cringe", "simp", "delulu", "rizz", "sus", "kinda", "gonna", "wanna", "nope", "yep",
    ];
    for &w in PLAYFUL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Playful as usize] += 2; }
    }
    if low.contains("no cap") || low.contains("deadass") || low.contains("some kind of joke") {
        sc[LineMood::Playful as usize] += 3;
    }

    const FLIRTY_PHRASES: &[&str] = &[
        "my eyes are up here", "like what you see", "bad boy", "checking me out",
        "hitting on me", "aren't you cute", "you're cute", "looking handsome",
    ];
    const FLIRTY_WORDS: &[&str] = &[
        "wink", "naughty", "tempting", "teasing", "stud", "sweetcheeks", "buttercup", "flirt", "handsome",
    ];
    for &p in FLIRTY_PHRASES {
        if low.contains(p) { sc[LineMood::Flirty as usize] += 3; }
    }
    for &w in FLIRTY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Flirty as usize] += 2; }
    }

    if detect_en_leading_stutter(orig) > 0 {
        sc[LineMood::Quiet as usize] += 3;
    }
    const QUIET_PHRASES: &[&str] = &[
        "um...", "uh...", "don't look at me", "i shouldn't", "is it okay",
        "too loud", "so embarrassing", "sorry...", "excuse me...",
    ];
    const QUIET_WORDS: &[&str] = &[
        "shy", "timid", "blush", "blushes", "whisper", "whispers", "mumble", "quietly", "nervous",
    ];
    for &p in QUIET_PHRASES {
        if low.contains(p) { sc[LineMood::Quiet as usize] += 3; }
    }
    for &w in QUIET_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Quiet as usize] += 2; }
    }

    const TSUNDERE_PHRASES: &[&str] = &[
        "it's not like i", "not like i", "don't get the wrong idea", "didn't do it for you",
        "shut up, idiot", "shut up idiot", "whatever, idiot", "you idiot", "you pervert",
    ];
    const TSUNDERE_WORDS: &[&str] = &["baka", "hmph", "pervert", "shameless", "dummy", "moron"];
    for &p in TSUNDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Tsundere as usize] += 4; }
    }
    for &w in TSUNDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tsundere as usize] += 3; }
    }

    const ANGRY_PHRASES: &[&str] = &[
        "go to hell", "burn in hell", "rot in hell", "drop dead", "i'll kill you", "how dare you",
        "get your hands off", "hands off", "shut your mouth", "shut your trap", "you'll pay for this",
        "don't mess with me", "i've had enough", "last straw", "out of your mind",
        "what the hell is wrong with you", "piece of shit", "son of a bitch",
        "fuck off", "fuck you", "shut the fuck up", "get the fuck out", "piss off",
    ];
    for &p in ANGRY_PHRASES {
        if low.contains(p) { sc[LineMood::Angry as usize] += 4; }
    }
    if contains_en_word(&low, "bastard") || contains_en_word(&low, "furious") {
        sc[LineMood::Angry as usize] += 3;
    }
    let alpha_cnt = orig.chars().filter(|c| c.is_ascii_alphabetic()).count();
    let upper_cnt = orig.chars().filter(|c| c.is_ascii_uppercase()).count();
    if alpha_cnt >= 8 && upper_cnt * 10 >= alpha_cnt * 8 && orig.contains('!') {
        sc[LineMood::Angry as usize] += 3;
    }

    const UNHINGED_PHRASES: &[&str] = &[
        "hehehe", "mwahaha", "bahaha", "ehehe", "batshit", "apeshit", "fucked in the head",
        "screw loose", "watch it burn", "watch the world burn", "i'm losing it", "lost my mind",
        "out of my mind", "i'm gonna snap", "about to snap",
    ];
    const UNHINGED_WORDS: &[&str] = &["psycho", "maniac", "lunatic", "unhinged", "feral", "deranged"];
    for &p in UNHINGED_PHRASES {
        if low.contains(p) { sc[LineMood::Unhinged as usize] += 4; }
    }
    for &w in UNHINGED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Unhinged as usize] += 3; }
    }

    const SCARED_PHRASES: &[&str] = &[
        "stay back", "don't hurt me", "please no", "please, no", "get away from me",
        "what was that", "don't kill", "have mercy", "help me",
    ];
    const SCARED_WORDS: &[&str] = &["terrified", "scared", "trembling", "shaking", "panic", "frightened"];
    for &p in SCARED_PHRASES {
        if low.contains(p) { sc[LineMood::Scared as usize] += 4; }
    }
    for &w in SCARED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Scared as usize] += 3; }
    }

    const SAD_PHRASES: &[&str] = &[
        "forgive me", "i failed", "it hurts", "don't leave me", "all alone",
        "nobody cares", "why did you", "i miss you", "breaks my heart",
    ];
    const SAD_WORDS: &[&str] = &["crying", "tears", "sobs", "sob", "hopeless", "lonely", "miserable"];
    for &p in SAD_PHRASES {
        if low.contains(p) { sc[LineMood::Sad as usize] += 3; }
    }
    for &w in SAD_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Sad as usize] += 2; }
    }

    const AROUSED_PHRASES: &[&str] = &[
        "so wet", "i'm wet", "turn me on", "turned on", "so hot", "want you so bad",
        "touch me", "kiss me", "can't hold back", "driving me crazy", "so horny", "you're horny",
        "feeling horny", "i'm horny",
    ];
    const AROUSED_WORDS: &[&str] = &[
        "horny", "honry", "horni", "throbbing", "aching", "panting", "moan", "moans", "aroused", "lust",
    ];
    for &p in AROUSED_PHRASES {
        if low.contains(p) { sc[LineMood::Aroused as usize] += 3; }
    }
    for &w in AROUSED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Aroused as usize] += 3; }
    }

    const MASOCHIST_PHRASES: &[&str] = &[
        "hurt me", "punish me", "spank me", "choke me", "slap me", "be rough",
        "use me", "break me", "ruin me", "make me beg", "i deserve it",
        "good slut", "yes, master", "yes, daddy", "own me", "harder, daddy",
        "treat me like", "your toy", "your pet", "your bitch", "your slut",
        "hit me", "beat me", "step on me", "whip me", "tie me up", "collar me",
        "leash me", "use my body", "do whatever you want to me", "i'm your toy",
        "i'm your slut", "i'm your bitch", "i'm worthless", "i'm pathetic",
        "harder please", "make it hurt", "i love the pain", "mark me", "leave a mark",
    ];
    const MASOCHIST_WORDS: &[&str] = &["rougher", "degrade", "humiliate", "masochist", "submissive"];
    for &p in MASOCHIST_PHRASES {
        if low.contains(p) { sc[LineMood::Masochist as usize] += 4; }
    }
    for &w in MASOCHIST_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Masochist as usize] += 4; }
    }

    const NYMPHO_PHRASES: &[&str] = &[
        "not enough", "never enough", "need more", "want more", "give me more",
        "round two", "all night", "don't stop", "keep going", "can't get enough",
        "every hole", "breed me", "fill me up", "fill me", "cum inside",
        "so hungry for", "starved for", "again and again", "fuck me again",
        "one more round", "don't pull out", "put it back in", "need your cock",
        "need it inside", "can't stop cumming", "make me cum again", "so deep",
        "stretch me", "use all of me", "milk me", "drain me", "every drop",
        "never stop", "all day", "more please", "harder, faster",
    ];
    const NYMPHO_WORDS: &[&str] = &["insatiable", "craving", "nympho", "nonstop", "addicted"];
    for &p in NYMPHO_PHRASES {
        if low.contains(p) { sc[LineMood::Nympho as usize] += 4; }
    }
    for &w in NYMPHO_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Nympho as usize] += 4; }
    }

    const DOMINANT_PHRASES: &[&str] = &[
        "on your knees", "beg for it", "beg me", "who gave you permission",
        "speak when spoken to", "you belong to me", "my pet", "my toy",
        "good boy", "good girl", "be a good", "pathetic little", "serve me",
        "do as i say", "do as you're told", "kiss my feet", "lick it", "obey me",
    ];
    const DOMINANT_WORDS: &[&str] = &["kneel", "obey", "crawl", "pathetically", "submit", "mistress"];
    for &p in DOMINANT_PHRASES {
        if low.contains(p) { sc[LineMood::Dominant as usize] += 4; }
    }
    for &w in DOMINANT_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Dominant as usize] += 3; }
    }

    const YANDERE_PHRASES: &[&str] = &[
        "only mine", "you're only mine", "mine forever", "nobody else can have you",
        "no one else can have you", "if anyone touches you", "i'll kill anyone",
        "don't look at other", "only look at me", "never let you go",
        "you can't leave me", "never leave me", "we'll be together forever",
        "forever together", "they don't deserve you", "watched you sleep",
        "always watching you", "you belong only to me", "only have eyes for me",
        "i'll never forgive her", "stay with me forever",
    ];
    const YANDERE_WORDS: &[&str] = &["yandere", "obsessed", "obsession", "possessive"];
    for &p in YANDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Yandere as usize] += 4; }
    }
    for &w in YANDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Yandere as usize] += 4; }
    }

    const SMART_PHRASES: &[&str] = &[
        "technically speaking", "statistically speaking", "according to", "in theory",
        "as expected", "makes logical sense", "the probability", "if my calculations",
        "from a scientific", "empirical evidence", "statistically", "theoretically",
    ];
    const SMART_WORDS: &[&str] = &[
        "hypothesis", "logically", "equation", "formula", "algorithm", "specimen",
        "phenomenon", "intriguing", "predictable", "calculating", "analytical",
        "empirical", "deduction", "quantum", "theorem", "neurological",
    ];
    for &p in SMART_PHRASES {
        if low.contains(p) { sc[LineMood::Smart as usize] += 3; }
    }
    for &w in SMART_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Smart as usize] += 3; }
    }

    const FAMILY_INTIMATE_PHRASES: &[&str] = &[
        "big brother", "little brother", "big sis", "little sis", "big sister", "little sister",
        "stepbro", "stepsis", "stepbrother", "stepsister", "step-brother", "step-sister",
        "stepmom", "step-mom", "stepmother", "stepdad", "step-dad", "stepfather",
        "my aunt", "auntie", "my cousin", "step-cousin",
        "we're siblings", "we are siblings", "we're family", "we are family",
        "we're related", "we are related", "not blood related", "not really related",
        "you're my brother", "you're my sister", "i'm your sister", "i'm your brother",
        "i'm your mom", "i'm your aunt", "mom will hear", "dad will hear",
        "don't tell mom", "don't tell dad", "our little secret", "keep this between us",
        "what if mom finds out", "what if dad finds out", "if anyone finds out",
        "we shouldn't be doing this", "under the same roof", "in the next room",
        "door is unlocked", "lock the door", "they'll hear us", "they might hear",
        "onii-chan", "onee-chan", "oniichan", "oneechan",
    ];
    for &p in FAMILY_INTIMATE_PHRASES {
        if low.contains(p) { sc[LineMood::FamilyIntimate as usize] += 4; }
    }

    const STRICT_PHRASES: &[&str] = &[
        "against the rules", "follow the rules", "unacceptable", "behave yourself",
        "mind your manners", "pay attention", "no excuses", "that's an order",
        "disappointed in you", "do it properly", "stop slacking", "straighten up",
        "enough nonsense", "see me after class", "in my office", "zero tolerance",
        "this is your final warning", "not tolerated",
    ];
    const STRICT_WORDS: &[&str] = &["detention", "discipline", "inappropriate", "disgraceful", "reprimand", "punctual"];
    for &p in STRICT_PHRASES {
        if low.contains(p) { sc[LineMood::Strict as usize] += 4; }
    }
    for &w in STRICT_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Strict as usize] += 3; }
    }

    const SARCASTIC_PHRASES: &[&str] = &[
        "oh, brilliant", "how original", "genius idea", "no shit", "what a surprise",
        "color me surprised", "gee, thanks", "oh, really now", "good luck with that",
        "cry me a river", "boo hoo", "yeah, right", "sure, whatever you say",
        "shocking, truly", "my hero", "slow clap",
    ];
    const SARCASTIC_WORDS: &[&str] = &["sarcasm", "sarcastic", "shocking", "brilliant"];
    for &p in SARCASTIC_PHRASES {
        if low.contains(p) { sc[LineMood::Sarcastic as usize] += 4; }
    }
    for &w in SARCASTIC_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Sarcastic as usize] += 2; }
    }

    const KUUDERE_PHRASES: &[&str] = &[
        "waste of time", "doesn't matter", "as you wish", "if you insist",
        "suit yourself", "not interested", "how tedious", "how troublesome",
        "how bothersome", "meaningless", "irrelevant",
    ];
    const KUUDERE_WORDS: &[&str] = &["irrelevant", "pointless", "tedious", "troublesome", "bothersome", "indifferent"];
    for &p in KUUDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Kuudere as usize] += 3; }
    }
    for &w in KUUDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Kuudere as usize] += 3; }
    }

    const GYARU_PHRASES: &[&str] = &[
        "omg", "spill the tea", "like, totally", "for realsies", "so extra",
        "party hard", "total vibe", "omg no way", "you're so cute",
    ];
    const GYARU_WORDS: &[&str] = &["bestie", "totes", "vibes", "slay", "lowkey", "highkey", "adorbs", "hottie", "selfie"];
    for &p in GYARU_PHRASES {
        if low.contains(p) { sc[LineMood::Gyaru as usize] += 3; }
    }
    for &w in GYARU_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Gyaru as usize] += 3; }
    }

    const GOTH_PHRASES: &[&str] = &[
        "dead inside", "black soul", "eternal night", "the void", "meaningless existence",
        "so bleak", "pain is beauty", "into the abyss", "darkness consumes",
    ];
    const GOTH_WORDS: &[&str] = &[
        "abyss", "macabre", "gothic", "cemetery", "graveyard", "existential",
        "conformist", "normie", "bleak", "morbid", "nihilism", "mortal",
    ];
    for &p in GOTH_PHRASES {
        if low.contains(p) { sc[LineMood::Goth as usize] += 4; }
    }
    for &w in GOTH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Goth as usize] += 3; }
    }

    const TECH_PHRASES: &[&str] = &[
        "stack overflow", "frame rate", "gg ez", "source code", "in the code",
        "fix the bug", "hack the", "boot up", "reboot the", "hardcoded",
    ];
    const TECH_WORDS: &[&str] = &[
        "debugging", "debug", "compiler", "compile", "codebase", "firewall",
        "exploit", "backdoor", "decrypt", "encryption", "syntax", "runtime",
        "segfault", "glitch", "buggy", "kernel", "localhost", "database",
        "deploy", "overclock", "lagging", "speedrun", "nerfed", "buffed",
        "noob", "afk", "respawn", "hacker", "coding", "programmer",
    ];
    for &p in TECH_PHRASES {
        if low.contains(p) { sc[LineMood::Tech as usize] += 4; }
    }
    for &w in TECH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tech as usize] += 3; }
    }

    const CATGIRL_PHRASES: &[&str] = &[
        "scratch behind", "behind my ears", "pet my head", "my tail", "my ears",
        "don't touch my tail", "head pats", "headpats", "purrs softly",
    ];
    const CATGIRL_WORDS: &[&str] = &[
        "nya", "nyaa", "nyaaa", "nyan", "meow", "purr", "purrs", "purring",
        "catnip", "headpat", "hisses", "neko", "kitty",
    ];
    for &p in CATGIRL_PHRASES {
        if low.contains(p) { sc[LineMood::Catgirl as usize] += 4; }
    }
    for &w in CATGIRL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Catgirl as usize] += 4; }
    }

    const PUPPY_PHRASES: &[&str] = &[
        "good puppy", "little puppy", "your puppy", "wag my tail", "wagging my tail",
        "belly rub", "belly rubs", "good doggy", "be a good dog", "collar and leash",
        "welcome home", "pat my head",
    ];
    const PUPPY_WORDS: &[&str] = &["woof", "arf", "bark", "barks", "walkies", "doggy", "puppy"];
    for &p in PUPPY_PHRASES {
        if low.contains(p) { sc[LineMood::Puppy as usize] += 4; }
    }
    for &w in PUPPY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Puppy as usize] += 4; }
    }

    const RICH_PHRASES: &[&str] = &[
        "beneath me", "my estate", "my butler", "my chauffeur", "filthy rich",
        "money can buy", "how tacky", "how pedestrian", "high society", "ohoho", "ohohoho",
    ];
    const RICH_WORDS: &[&str] = &["peasant", "commoner", "commoners", "uncultured", "vulgar", "plebeian", "champagne", "tacky"];
    for &p in RICH_PHRASES {
        if low.contains(p) { sc[LineMood::Rich as usize] += 4; }
    }
    for &w in RICH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Rich as usize] += 3; }
    }

    const TOMBOY_PHRASES: &[&str] = &[
        "arm wrestle", "spar with me", "kick your ass", "beat your ass", "bring it on",
        "don't underestimate me", "hit the gym", "bench press", "race you", "chicken out",
        "bet you can't", "let's spar",
    ];
    const TOMBOY_WORDS: &[&str] = &["sparring", "pushups", "workout", "wimp", "wuss", "tomboy"];
    for &p in TOMBOY_PHRASES {
        if low.contains(p) { sc[LineMood::Tomboy as usize] += 4; }
    }
    for &w in TOMBOY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tomboy as usize] += 3; }
    }

    const MILF_PHRASES: &[&str] = &[
        "ara ara", "ara-ara", "my, my", "come to mommy", "let mommy", "mommy's",
        "be a dear", "young man", "youth these days", "let me take care of you",
        "poor thing", "oh, you're blushing", "such a naughty",
    ];
    for &p in MILF_PHRASES {
        if low.contains(p) { sc[LineMood::Milf as usize] += 4; }
    }

    sc
}

pub(crate) fn best_mood_from_scores(sc: &[u16; LINE_MOOD_COUNT]) -> (LineMood, u16) {
    let mut best_idx = 0usize;
    let mut best_val = 0u16;
    for (idx, &v) in sc.iter().enumerate().skip(1) {
        if v > best_val {
            best_val = v;
            best_idx = idx;
        }
    }
    (LineMood::from_index(best_idx), best_val)
}

pub(crate) fn detect_line_mood(orig: &str) -> LineMood {
    let sc = score_line_moods(orig);
    let (m, v) = best_mood_from_scores(&sc);
    if v >= 2 { m } else { LineMood::Neutral }
}

pub(crate) fn apply_sprite_emotion_scores(emo: &str, sc: &mut [u16; LINE_MOOD_COUNT]) {
    if emo.trim().is_empty() {
        return;
    }
    let low = emo.to_ascii_lowercase();
    let has = |toks: &[&str]| toks.iter().any(|t| low.contains(t));
    if has(&["angry", "mad", "furious", "rage", "pissed", "glare", "annoyed", "scowl"]) {
        sc[LineMood::Angry as usize] += 4;
    }
    if has(&["smirk", "grin", "tease", "wink", "flirt", "playful", "mischief"]) {
        sc[LineMood::Flirty as usize] += 3;
        sc[LineMood::Playful as usize] += 2;
    }
    if has(&["blush", "shy", "embarrass", "nervous", "timid", "sweat", "bashful"]) {
        sc[LineMood::Quiet as usize] += 3;
    }
    if has(&["sad", "cry", "crying", "tears", "depress", "hurt", "gloom", "frown"]) {
        sc[LineMood::Sad as usize] += 4;
    }
    if has(&["scared", "fear", "shock", "panic", "terrif", "afraid", "surprise"]) {
        sc[LineMood::Scared as usize] += 4;
    }
    if has(&["cold", "stoic", "stern", "bored", "aloof", "serious", "icy"]) {
        sc[LineMood::Cold as usize] += 3;
    }
    if has(&["strict", "stern", "glare", "cross", "disapprove"]) {
        sc[LineMood::Strict as usize] += 3;
    }
    if has(&["yandere", "obsess", "manic", "crazy", "psycho", "dark_smile"]) {
        sc[LineMood::Yandere as usize] += 4;
    }
    if has(&["think", "ponder", "glasses", "curious", "analyze"]) {
        sc[LineMood::Smart as usize] += 2;
    }
    if has(&["smug", "eyeroll", "skeptic", "unimpressed", "sarcas"]) {
        sc[LineMood::Sarcastic as usize] += 3;
    }
    if has(&["blank", "deadpan", "stoic", "expressionless", "kuudere"]) {
        sc[LineMood::Kuudere as usize] += 3;
    }
    if has(&["goth", "gloomy", "brood"]) {
        sc[LineMood::Goth as usize] += 3;
    }
    if has(&["neko", "cat", "meow"]) {
        sc[LineMood::Catgirl as usize] += 3;
    }
    if has(&["happy", "smile", "warm", "gentle", "kind", "laugh", "cheerful"]) {
        sc[LineMood::Warm as usize] += 3;
    }
    if has(&["crazy", "yandere", "insane", "maniac", "psycho", "evil", "creepy", "unhinged"]) {
        sc[LineMood::Unhinged as usize] += 4;
    }
    if has(&["horny", "aroused", "ahegao", "lust", "lewd", "pant", "orgasm", "cum", "naked", "nude"]) {
        sc[LineMood::Aroused as usize] += 4;
    }
    if has(&["pout", "tsun"]) {
        sc[LineMood::Tsundere as usize] += 3;
    }
    if has(&["dom", "smug", "command", "dominant"]) {
        sc[LineMood::Dominant as usize] += 3;
    }
}

pub(crate) fn infer_dynamic_moods(items: &[ExtractedItem]) -> Vec<LineMood> {
    const WINDOW_SIZE: usize = 16;
    let mut windows: HashMap<String, VecDeque<[u16; LINE_MOOD_COUNT]>> = HashMap::new();
    let mut out = Vec::with_capacity(items.len());
    let mut prev_mood = LineMood::Neutral;
    for it in items {
        let mut sc = score_line_moods(&it.t);
        apply_sprite_emotion_scores(&it.e, &mut sc);
        let (line_mood, line_val) = best_mood_from_scores(&sc);
        if it.k != "say" || it.w.trim().is_empty() {
            let chosen = if line_val >= 2 { line_mood } else { LineMood::Neutral };
            prev_mood = chosen;
            out.push(chosen);
            continue;
        }
        let key = it.w.trim().to_ascii_lowercase();
        let win = windows.entry(key).or_insert_with(|| VecDeque::with_capacity(WINDOW_SIZE + 1));
        if win.len() >= WINDOW_SIZE {
            win.pop_front();
        }
        win.push_back(sc);

        let chosen = if line_val >= 3 {
            line_mood
        } else {
            let trimmed_low = it.t.trim().to_ascii_lowercase();
            let is_short_ambiguous = trimmed_low.len() <= 24
                && matches!(
                    trimmed_low.trim_end_matches(&['.', '!', '?', '…'][..]),
                    "fine" | "sure" | "whatever" | "really" | "oh, really" | "if you say so"
                        | "how nice" | "okay" | "ok" | "yes" | "more" | "please"
                );
            if is_short_ambiguous && prev_mood != LineMood::Neutral {
                match prev_mood {
                    LineMood::Angry | LineMood::Cold | LineMood::Tsundere | LineMood::Strict | LineMood::Kuudere | LineMood::Goth => LineMood::Cold,
                    LineMood::Aroused
                    | LineMood::Masochist
                    | LineMood::Nympho
                    | LineMood::Dominant
                    | LineMood::Flirty
                    | LineMood::Playful
                    | LineMood::Yandere
                    | LineMood::FamilyIntimate
                    | LineMood::Sarcastic
                    | LineMood::Gyaru
                    | LineMood::Catgirl
                    | LineMood::Puppy
                    | LineMood::Tomboy
                    | LineMood::Milf => prev_mood,
                    _ => LineMood::Neutral,
                }
            } else {
                let mut agg = [0u32; LINE_MOOD_COUNT];
                let mut total_w = 0u32;
                for (pos, entry) in win.iter().enumerate() {
                    let recency = (pos as u32) + 1;
                    for idx in 1..LINE_MOOD_COUNT {
                        let v = (entry[idx] as u32) * recency;
                        agg[idx] += v;
                        total_w += v;
                    }
                }
                let mut best_idx = 0usize;
                let mut best_w = 0u32;
                for (idx, &v) in agg.iter().enumerate().skip(1) {
                    if v > best_w {
                        best_w = v;
                        best_idx = idx;
                    }
                }
                if best_w >= 8 && total_w > 0 && best_w * 100 >= total_w * 35 {
                    LineMood::from_index(best_idx)
                } else if line_val >= 2 {
                    line_mood
                } else {
                    LineMood::Neutral
                }
            }
        };
        prev_mood = chosen;
        out.push(chosen);
    }
    out
}

fn apply_playful_tone_ru(orig: &str, text: &str) -> String {
    let low = en_lower(orig);
    let emphatic_q = orig.contains("???") || orig.contains("?!") || orig.contains("!?") || find_en_stretched_trigger(orig).is_some();
    let mut s = text.to_string();

    if low.contains("joke") || low.contains("kidding") {
        if emphatic_q || contains_en_word(&low, "lmao") || contains_en_word(&low, "lol") || contains_en_word(&low, "bro") || contains_en_word(&low, "bruh") {
            s = s.replace("это какая-то шутка", "это чё, рофл такой");
            s = s.replace("Это какая-то шутка", "Это чё, рофл такой");
            s = s.replace("какая-то шутка", "рофл какой-то");
            s = s.replace("это шутка", "это рофл");
            s = s.replace("Это шутка", "Это рофл");
        }
    }
    if emphatic_q || contains_en_word(&low, "wtf") || contains_en_word(&low, "bro") || contains_en_word(&low, "bruh") || contains_en_word(&low, "dude") {
        for &(from, to) in &[
            ("Что за ", "Чё за "),
            ("что за ", "чё за "),
            ("Что происходит", "Чё происходит"),
            ("что происходит", "чё происходит"),
            ("Что ты делаешь", "Чё ты делаешь"),
            ("что ты делаешь", "чё ты делаешь"),
            ("Что случилось", "Чё случилось"),
            ("что случилось", "чё случилось"),
            ("Это что,", "Это чё,"),
            ("это что,", "это чё,"),
            ("Это что ", "Это чё "),
            ("это что ", "это чё "),
            ("Что это за ", "Чё это за "),
            ("что это за ", "чё это за "),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if low.contains("for real") || contains_en_word(&low, "fr") || low.contains("seriously??") || low.contains("seriously?!") {
        s = s.replace("Ты серьёзно", "Ты реально").replace("ты серьёзно", "ты реально");
    }
    if low.contains("insane") || low.contains("crazy") || low.contains("nuts") {
        if emphatic_q || orig.contains("!!!") || contains_en_word(&low, "bro") || contains_en_word(&low, "dude") {
            s = s.replace("Это безумие", "Это жесть").replace("это безумие", "это жесть");
        }
    }
    if orig.contains("!!!") || emphatic_q || contains_en_word(&low, "wtf") || contains_en_word(&low, "lmao") {
        s = s.replace("Я не могу в это поверить", "Я вообще в шоке");
    }
    s
}

fn apply_angry_unhinged_ru(orig: &str, text: &str, colloquial: bool) -> String {
    let mut s = text.to_string();
    let low = en_lower(orig);
    for &(from, to) in &[
        ("Убирайся отсюда", "Вали отсюда"),
        ("убирайся отсюда", "вали отсюда"),
        ("Что с тобой не так", "Да что с тобой не так"),
        ("Не смей", "Даже не смей"),
        ("Вы сошли с ума", "Ты совсем с ума сошёл"),
        ("вы сошли с ума", "ты совсем с ума сошёл"),
        ("Ты сошёл с ума", "Ты вообще с катушек слетел"),
        ("Прекрати это", "Хватит уже"),
        ("Оставь меня в покое", "Отстань от меня"),
        ("Я ненавижу тебя", "Ненавижу тебя"),
    ] {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }
    if orig.contains('!') && low.contains("don't touch me") {
        s = s.replace("Не трогай меня", "Руки убери");
    }
    if colloquial && (low.contains("batshit") || low.contains("apeshit") || low.contains("fucked in the head")) {
        s = s.replace("совсем сумасшедший", "на всю голову ебанутый");
        s = s.replace("полностью сумасшедший", "на всю голову ебанутый");
    }
    s
}

pub(crate) fn apply_character_flavor_ru(orig: &str, text: &str, mood: LineMood, colloquial: bool) -> String {
    let mut s = text.to_string();
    match mood {
        LineMood::Tsundere => {
            for &(from, to) in &[
                ("Не то чтобы я ", "Не подумай, что я "),
                ("не то чтобы я ", "не подумай, что я "),
                ("Не пойми неправильно", "Только не подумай лишнего"),
                ("не пойми неправильно", "только не подумай лишнего"),
                ("Заткнись, идиот", "Заткнись, придурок"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Quiet => {
            for &(from, to) in &[
                ("Извините, но", "Прости, но"),
                ("Не смотрите на меня", "Не смотри на меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Warm => {
            for &(from, to) in &[
                ("Не волнуйся", "Не переживай"),
                ("не волнуйся", "не переживай"),
                ("Всё будет в порядке", "Всё будет хорошо"),
                ("всё будет в порядке", "всё будет хорошо"),
                ("Я всегда рядом с тобой", "Я всегда рядом"),
                ("Береги себя", "Пожалуйста, береги себя"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Masochist if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Сделай мне больно", ["Делай мне больно", "Сделай мне ещё больнее"][h]),
                ("Используй меня как хочешь", "Пользуйся мной как хочешь"),
                ("Накажи меня", ["Накажи меня как следует", "Накажи меня"][h]),
                ("Не сдерживайся", ["Не жалей меня", "Не сдерживайся"][h]),
                ("Я этого заслуживаю", "Я это заслуживаю"),
                ("Я твоя игрушка", "Делай со мной что хочешь, я твоя игрушка"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Nympho if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Этого недостаточно", ["Мне всё ещё мало", "Мне этого мало"][h]),
                ("этого недостаточно", ["мне всё ещё мало", "мне этого мало"][h]),
                ("Я не могу насытиться", "Мне всё мало и мало"),
                ("Дай мне больше", ["Мне нужно ещё", "Дай мне ещё"][h]),
                ("Я хочу больше", ["Хочу ещё", "Мне нужно ещё"][h]),
                ("Наполни меня", ["Кончи в меня", "Залей меня"][h]),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
            if !["только не останавливайся", "останавливайся, ещё"].iter().any(|d| s.to_lowercase().contains(d)) {
                if s.contains("Не останавливайся") {
                    s = replace_ru_phrase(&s, "Не останавливайся", ["Только не останавливайся", "Не останавливайся, ещё"][h]);
                } else if s.contains("не останавливайся") {
                    s = replace_ru_phrase(&s, "не останавливайся", ["только не останавливайся", "не останавливайся, ещё"][h]);
                }
            }
        }
        LineMood::Yandere => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Ты принадлежишь только мне", ["Ты принадлежишь мне", "Ты никому больше не достанешься"][h]),
                ("Никогда не оставляй меня", ["Никогда меня не бросай", "Ты никуда от меня не уйдёшь"][h]),
                ("Не смотри на других", "Смотри только на меня"),
                ("Мы будем вместе навсегда", "Мы теперь всегда будем вместе"),
                ("Я люблю тебя больше всех", "Никто не полюбит тебя так, как я"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        LineMood::Smart => {
            for &(from, to) in &[
                ("Как и ожидалось", "Вполне предсказуемо"),
                ("как и ожидалось", "вполне предсказуемо"),
                ("Это имеет смысл", "Это вполне логично"),
                ("это имеет смысл", "это вполне логично"),
                ("Это очень интересно", "Любопытно"),
                ("Я так и знал", "Это было очевидно"),
                ("Я так и знала", "Это было очевидно"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::FamilyIntimate if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Старший брат", "Братик"),
                ("старший брат", "братик"),
                ("Младший брат", "Братик"),
                ("младший брат", "братик"),
                ("Младшая сестра", "Сестрёнка"),
                ("младшая сестра", "сестрёнка"),
                ("Сводный брат", "Братик"),
                ("сводный брат", "братик"),
                ("Сводная сестра", "Сестрёнка"),
                ("сводная сестра", "сестрёнка"),
                ("Наш маленький секрет", ["Пусть это останется между нами", "Это наш секрет"][h]),
                ("наш маленький секрет", ["пусть это останется между нами", "это наш секрет"][h]),
                ("Мы не должны этого делать", ["Нам вообще-то нельзя", "Нам нельзя этого делать"][h]),
                ("мы не должны этого делать", ["нам вообще-то нельзя", "нам нельзя этого делать"][h]),
                ("Что, если мама узнает", "А если мама узнает"),
                ("Что если мама узнает", "А если мама узнает"),
                ("Что, если папа узнает", "А если папа узнает"),
                ("Что если папа узнает", "А если папа узнает"),
                ("Мама может услышать", "Тише, мама услышит"),
                ("Папа может услышать", "Тише, папа услышит"),
                ("Они могут услышать", "Тише, нас услышат"),
                ("Не говори маме", "Только маме ни слова"),
                ("Не говори папе", "Только папе ни слова"),
                ("Никому не говори", "Только никому ни слова"),
                ("Мы родственники", ["Мы же родня", "Мы же одна семья"][h]),
                ("Мы не кровные родственники", "Мы же не родные по крови"),
                ("Мы брат и сестра", "Мы же брат и сестра"),
                ("Дверь не заперта", "Дверь ведь не заперта"),
                ("Запри дверь", "Закрой дверь на замок"),
                ("В соседней комнате", "За стенкой"),
                ("в соседней комнате", "за стенкой"),
                ("Что мы делаем", "Что мы вообще творим"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Strict => {
            for &(from, to) in &[
                ("Это неприемлемо", "Это никуда не годится"),
                ("это неприемлемо", "это никуда не годится"),
                ("Никаких оправданий", "Оправдания не принимаются"),
                ("Следи за своими манерами", "Веди себя прилично"),
                ("Хватит бездельничать", "Хватит отлынивать"),
                ("Делай это правильно", "Делай как положено"),
                ("Это приказ", "Это не обсуждается"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
            if !s.contains("Обрати внимание на") {
                s = replace_ru_phrase(&s, "Обрати внимание", "Слушай внимательно");
            }
        }
        LineMood::Sarcastic => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Какая неожиданность", ["Ну надо же, какой сюрприз", "Вот это неожиданность"][h]),
                ("Удачи с этим", "Ну-ну, удачи с этим"),
                ("Поплачь мне реку", "Ой, да ладно, не ной"),
                ("О, блестяще", ["Ну просто блеск", "Гениально"][h]),
                ("Как оригинально", ["Ну очень оригинально", "Вот это оригинальность"][h]),
                ("Да, конечно", ["Ага, конечно", "Ну да, конечно"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Kuudere => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Пустая трата времени", ["Зря время тратим", "Пустая трата времени"][h]),
                ("Как пожелаешь", ["Как хочешь", "Дело твоё"][h]),
                ("Меня это не интересует", "Мне это неинтересно"),
                ("Это не имеет значения", "Неважно"),
                ("Как утомительно", "Какая морока"),
                ("Я понимаю.", "Ясно."),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Gyaru if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("О боже мой", ["Офигеть", "Божечки"][h]),
                ("Это потрясающе", ["Это просто огонь", "Вообще топ"][h]),
                ("Ты такой милый", "Ты такой милашка"),
                ("Расскажи мне всё", "Выкладывай всё"),
                ("Серьёзно?", ["Да ладно?", "Реально?"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Flirty if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Нравится то, что ты видишь", ["Нравится, что видишь", "Любуешься?"][h]),
                ("Ты милый", ["Ты такой милый", "Симпатичный ты"][h]),
                ("Мои глаза здесь наверху", "Глаза повыше"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Scared => {
            for &(from, to) in &[
                ("Не подходи ко мне", "Не подходи"),
                ("Держись подальше от меня", "Отойди от меня"),
                ("Пожалуйста, не делай мне больно", "Прошу, не трогай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Sad => {
            for &(from, to) in &[
                ("Никого это не волнует", "Никому нет дела"),
                ("Мне так одиноко", "Так одиноко"),
                ("Не оставляй меня", "Не бросай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Aroused if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Ты сводишь меня с ума", ["Я от тебя с ума схожу", "Ты меня с ума сводишь"][h]),
                ("Я так хочу тебя", ["Я безумно тебя хочу", "Как же я тебя хочу"][h]),
                ("Прикоснись ко мне", "Трогай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Goth => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Мне всё равно", ["Всё тлен", "Без разницы"][h]),
                ("Как скучно", "Смертная тоска"),
                ("Это бессмысленно", "Всё равно всё бессмысленно"),
                ("Пустота внутри", "Внутри одна пустота"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Tech if colloquial => {
            for &(from, to) in &[
                ("Программная ошибка", "Баг"),
                ("программная ошибка", "баг"),
                ("ошибка в коде", "баг в коде"),
                ("исправить ошибку", "пофиксить баг"),
                ("перезагрузить систему", "ребутнуть систему"),
                ("Он тормозит", "Он лагает"),
                ("Это глюк", "Это баг"),
                ("Слишком легко", "Изи"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Catgirl if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Погладь меня по голове", ["Погладь меня по головке", "Почеши за ушком"][h]),
                ("Не трогай мой хвост", "Эй, не трогай мой хвостик"),
                ("Мурлычет", "Мурчит"),
                ("мурлычет", "мурчит"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Puppy if colloquial => {
            for &(from, to) in &[
                ("Погладь мой живот", "Почеши мне животик"),
                ("Добро пожаловать домой", "С возвращением домой"),
                ("Я буду хорошей", "Я буду послушной"),
                ("Хорошая собака", "Хороший пёсик"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Rich => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Как вульгарно", ["Какая вульгарность", "Фи, какая пошлость"][h]),
                ("Деньги не проблема", "Цена не имеет значения"),
                ("Простолюдин", ["Плебей", "Простолюдин"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Tomboy if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Надеру тебе задницу", ["Я тебе щас наваляю", "Надеру тебе зад"][h]),
                ("Не недооценивай меня", "Не вздумай меня недооценивать"),
                ("Пойдём в спортзал", "Погнали в качалку"),
                ("Давай попробуй", "Ну давай, рискни"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Milf if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Иди к мамочке", "Иди сюда, к мамочке"),
                ("Позволь мне позаботиться о тебе", "Дай-ка я о тебе позабочусь"),
                ("Бедняжка", ["Ах ты бедняжка", "Ну и бедняжка"][h]),
                ("О, ты краснеешь", "Ой, да ты краснеешь"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        LineMood::Dominant => {
            for &(from, to) in &[
                ("Встань на колени", "На колени"),
                ("встань на колени", "на колени"),
                ("Умоляй меня", "Умоляй"),
                ("Посмотри на меня", "Смотри на меня"),
                ("Слушай меня", "Слушай сюда"),
                ("Не двигайся", "Не шевелись"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Playful => {
            s = apply_playful_tone_ru(orig, &s);
        }
        LineMood::Angry | LineMood::Unhinged => {
            s = apply_angry_unhinged_ru(orig, &s, colloquial);
        }
        _ => {}
    }
    s
}

pub(crate) fn apply_mood_ru(orig: &str, text: &str, mood: LineMood, colloquial: bool, force_ty: bool, listener: char) -> String {
    if !colloquial {
        return text.to_string();
    }
    let mut s = text.to_string();
    if force_ty || mood != LineMood::Formal {
        s = fix_dialogue_ty(orig, &s, force_ty, listener);
    }
    apply_character_flavor_ru(orig, &s, mood, colloquial)
}
