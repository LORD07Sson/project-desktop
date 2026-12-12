# Choice hints, installed by project-desktop.
# Appends the effects of each menu option (stat changes summed over the
# branch, thresholds the story checks, rewards, danger, where the branch
# leads) to its caption and shows locked options with what they need. F8
# opens one window: where to go, stats, journal, cheats, settings. Computed
# from the game's own script at runtime, nothing is saved into save files.
# To remove: delete the zz_pd_choice_hints.* files.

init 999 python hide:
    import ast as py_ast
    import re
    import store

    try:
        text_type = unicode
    except NameError:
        text_type = str

    ast = renpy.ast
    script = renpy.game.script

    DELTA = re.compile(r'^\s*\$?\s*([A-Za-z_][\w\.]*)\s*([-+])=\s*(.+?)\s*$')
    ASSIGN = re.compile(r'^\s*\$?\s*([A-Za-z_]\w*)\s*=\s*(.+?)\s*$')
    ASSIGN_ANY = re.compile(r'^\s*\$?\s*([A-Za-z_][\w\.]*)\s*=(?!=)')
    NUM = re.compile(r'^\d+(?:\.\d+)?$')
    NUM_ANY = re.compile(r'^-?\d+(?:\.\d+)?$')
    STR_LIT = re.compile(r'^(["\']).*\1$')
    BAD = re.compile(r'(?:^|_)(dead|death|game_?over|bad_?end|lose|umira\w*|umer\w*|smert\w*|gibel\w*|pogib\w*)(?:_|$)', re.I)
    FIGHT = re.compile(r'(?:^|_)(fight|battle|combat|duel|boj|bitva|srazhenie|draka)(?:_|\d|$)', re.I)
    FIGHT_WORD = u"бой"
    FIGHT_COLOR = u"#f0a35e"
    RNG_WORD = u"шанс"
    RNG_COLOR = u"#7cc4fa"
    DAILY_WORD = u"раз в день"
    DAILY_COLOR = u"#b8a4e8"
    SUBMENU_WORD = u"выбор дальше"
    SUBMENU_COLOR = u"#8fb4e8"
    BRANCH_WORD = u"отдельная ветка"
    BRANCH_COLOR = u"#9eb8e8"
    EXIT_WORD = u"завершит сцену"
    EXIT_COLOR = u"#9a9ab0"
    LOOP_WORD = u"вернёт в меню"
    LOOP_COLOR = u"#9a9ab0"
    DIALOG_WORD = u"только диалог"
    DIALOG_COLOR = u"#7e7e8c"
    EXIT_LBL = re.compile(r'(?:^|_)(?:end|exit|leave|back|return|done|finish|after|out)(?:_|\d|$)', re.I)
    LOOP_LBL = re.compile(r'(?:^|_)(?:loop|menu|hub|repeat)(?:_|\d|$)', re.I)
    NAV_LBL = re.compile(r'^(?:location|loc|room|map|nav|goto|go_to|floor|hall|hallway)_|(?:^|_)(?:location|room|floor|hall|hallway|map)(?:_\d+|\d+)?$', re.I)
    REPLAY_END = re.compile(r'\brenpy\.end_replay\s*\(')
    DAILY_FLAG = re.compile(r'(?:^|_)daily(?:_|$)', re.I)
    RNG_CALL = re.compile(r'\b(?:renpy\.)?random\.(?:randint|randrange|choice|random|uniform)\s*\(', re.I)
    CG_CALL = re.compile(r'\b(?:renpy\.movie_cutscene|unlock_(?:cg|gallery|scene))\s*\(', re.I)
    CG_IMG = re.compile(r'(?:^|[_-])(?:cg|h_?scene|lewd|sex|nsfw|kiss|gallery|anim|video\w*|movie\w*)(?:[_-]|\d|$)', re.I)
    RESTART_CALL = re.compile(r'\b(?:renpy\.full_restart|MainMenu)\s*\(', re.I)
    PY_FLOW = re.compile(r'\brenpy\.(jump|call)\s*\(\s*["\']([A-Za-z_]\w*)["\']\s*\)')
    METHOD_DELTA = re.compile(r'\b([A-Za-z_]\w*)\.([A-Za-z_]\w*)\(\s*([+-]?)\s*(\d+(?:\.\d+)?)\s*\)')
    ITEM_CALL = re.compile(r'\b(add|give|get|gain|remove|take|del|delete|lose|use)_items?\s*\(\s*([A-Za-z_][\w\.]*)\s*(?:,\s*(\d+))?', re.I)
    ITEM_LIST = re.compile(r'\b(?:inventory|inv|backpack|bag)\.(append|add|remove|discard)\(\s*([A-Za-z_][\w\.]*)\s*(?:,\s*(\d+))?', re.I)
    ITEM_WORD = u"предмет"
    QUEST_LIST = re.compile(r'\b(?:\w*quests?\w*|journal\w*)\.(append|insert|add|remove)\s*\((.*)$', re.I)
    QUEST_NAME = re.compile(r'["\'](?:name|title)["\']\s*:\s*(["\'])(.+?)\1')
    QUEST_NEW_WORD = u"новый квест"
    PURE_CALL = re.compile(r'^[A-Za-z_][\w\.]*\.(?:mod\w*|calc\w*|get\w*|scale\w*|adjust\w*)\(\s*-?\d+(?:\.\d+)?\s*\)$')
    NEW_WORD = u"новое"
    NEW_COLOR = u"#ffd23f"
    MONEY = re.compile(r'\b(give|add|gain|take|spend|remove|pay)_?(money|gold|coins?)\s*\(\s*(\d+)', re.I)
    SKIP_NAME = re.compile(r'(time|day_night|counter|rand|^_|^[ijk]$|^mission|^quest|^v\d+s\d+|^ep?\d+|^ch\d+|progress|once$|^profit|\d|count|visited|(?:^|_)days?(?:$|_(?:num|number|idx|index|no))|(?:^|_)weeks?$|amount$|^temp)', re.I)
    # points["alexa"] += 1 / stats.love -= 2
    KEYED = re.compile(r'^\s*\$?\s*[A-Za-z_][\w\.]*\[\s*["\']([^"\']+)["\']\s*\]\s*([-+])=\s*(.+?)\s*$')
    # x = x + 1
    SELF = re.compile(r'^\s*\$?\s*([A-Za-z_][\w\.]*)\s*=\s*\1\s*([-+])\s*(.+?)\s*$')
    # achievement.grant("ID"), achievement.progress("ID", ...), and games' own
    # wrappers: steam_achievement("ach_12"), GrantAchievement("X")
    ACHIEVE = re.compile(r'\b((?:renpy\.)?achievement\.(?:grant|progress)|[A-Za-z_]*achiev\w*)\(\s*["\']([^"\']+)["\']', re.I)
    ACHIEVE_NOT = re.compile(r'^(get|has|check|is|was|show|count|clear|sync|register)', re.I)
    ACH_COLOR = u"#f0c75e"
    # renpy.notify("..."), plus games' own popups: notif(t__("Романтика +1")).
    NOTIFY = re.compile(r'\b(?:renpy\.)?(?:notif\w*|notify\w*|popup\w*|toast\w*|show_\w*notif\w*)\(\s*(?:\w+\(\s*)?(["\'])(.+?)\1', re.I)
    NOTIFY_KEEP = re.compile(u'remember|like|love|hate|trust|angry|upset|happy|impress|disappoint|point|relationship|increased|decreased|gained|lost|запомн|понрав|отношен|подсматр|познаком|общал|разозл|обид|довер|уваж|любов|симпат|ревн|[+\\-−]\\s*\\d', re.I | re.U)
    # rel_add("kelly", 1), lust_sub('mira', 2), change_love("anna", -1)
    CALL_DELTA = re.compile(r'\b([A-Za-z_]\w*)\(\s*["\'](\w+)["\']\s*,\s*([+-]?)\s*(\d+)\s*\)')
    CALL_VERB = re.compile(r'(add|inc|change|mod|give|raise|up|plus|gain|sub|dec|lower|remove|take|minus|down|lose|reduce)', re.I)
    CALL_NEG = re.compile(r'(sub|dec|lower|remove|take|minus|down|lose|reduce)', re.I)
    CALL_STEM_SKIP = ("", "rel", "relation", "relationship", "stat", "stats", "points", "point", "var", "value", "set")
    # mq_z_1.advance(), sq_f_1.go_to_step(3), quest.complete()
    QUEST = re.compile(r'\b((?:mq|sq|quest|mission|task)\w*)\.(advance|go_to_step|complete|finish|next)\(', re.I)
    QUEST_FN = re.compile(r'\b(?:quest_?(?:log|help\w*|add|start|update|advance|complete|finish)|(?:start|add|update|advance|complete|finish)_quest)\s*\(', re.I)
    QUEST_FN_DONE = re.compile(r'complete|finish', re.I)
    QUEST_WORD = u"продвигает квест"
    QUEST_DONE_WORD = u"завершает квест"
    COIN_WORD = u"монет"
    CASH_WORD = u"денег"
    DEV_CODE = re.compile(r'\s*\((?:d|ep?|v|ch|s)\d+[\w ]*\)\s*$', re.I)
    NOTE_DELTA = re.compile(u'^([^+\\-−\\d][^+\\-−]{0,29}?)\\s*([+\\-−])\\s*(\\d+)\\s*$')
    # Where a branch leads, judged by the label names the author used.
    LEWD = re.compile(r'(?:^|_)(lewd|sex|nsfw|h_?scene|xxx|bj|blowjob|fuck)(?:_|\d|$)', re.I)
    # Game endings only: "harem_ending" or "visit_igor_ending" just close a scene.
    ENDING = re.compile(r'^(ending|end_?game|game_?end)|(?:^|_)(good|bad|true|secret|normal|best|worst)_?end(ing)?(?:_|\d|$)|(?:^|_)(finale|epilogue)(?:_|\d|$)', re.I)
    LEWD_WORD = u"сцена"
    END_WORD = u"концовка"
    # A flag set now that the story checks later: jasmine_disappointed = True
    LATER = re.compile(r'^\s*\$?\s*([A-Za-z_]\w*)\s*=\s*(True|False|1)\s*$')
    LATER_STR = re.compile(r'^\s*\$?\s*([A-Za-z_]\w*)\s*=\s*(["\'])(?:[^"\']{1,32})\2\s*$')
    LATER_KEY = re.compile(r'(?:^|_)(?:disappoint|angry|upset|remember|path|route|love|like|trust|hate|kiss|date|refus|accept|betray|saved|rescued|helped|lied|cheat|jealous|mad|forgiv|insult|flirt)', re.I)
    LATER_SKIP = re.compile(r'once|seen|explored|asked|done|daily|visited|shown|unlock|gallery|replay|tutorial|_\d+$', re.I)
    LATER_WORD = u"запомнится"
    AFFECTS_WORD = u"влияет дальше"
    PY_FUNCS = {}
    FLAG_USED = []

    def py_func_index():
        if "ready" in PY_FUNCS:
            return PY_FUNCS["map"]
        PY_FUNCS["ready"] = True
        fmap = {}
        try:
            def scan_py(src):
                if "def " not in src:
                    return
                try:
                    tree = py_ast.parse(src)
                except Exception:
                    return
                slines = src.splitlines()
                for st in tree.body:
                    if isinstance(st, py_ast.FunctionDef) and not st.name.startswith("_") and len(st.body) <= 60:
                        args = getattr(st.args, "args", ()) or ()
                        pnames = [getattr(a, "arg", getattr(a, "id", None)) for a in args]
                        pnames = [p for p in pnames if p]
                        fmap[st.name] = (pnames, st.body, slines)
            for node in script.all_stmts:
                if "zz_pd_choice_hints" in (getattr(node, "filename", "") or ""):
                    continue
                if isinstance(node, (ast.Python, getattr(ast, "EarlyPython", ast.Python))):
                    if not getattr(node, "hide", False):
                        scan_py(getattr(getattr(node, "code", None), "source", "") or "")
                elif isinstance(node, ast.Init):
                    for sub in getattr(node, "block", ()) or ():
                        if isinstance(sub, (ast.Python, getattr(ast, "EarlyPython", ast.Python))) and not getattr(sub, "hide", False):
                            scan_py(getattr(getattr(sub, "code", None), "source", "") or "")
        except Exception:
            pass
        PY_FUNCS["map"] = fmap
        return fmap

    FLAG_ID = re.compile(r'\b([A-Za-z][A-Za-z0-9_]{2,})\b')
    FLAG_KW = set(("and", "not", "True", "False", "None", "for", "len", "int", "str", "abs", "min", "max", "renpy", "store", "persistent", "config", "return", "else", "elif"))

    def flag_uses():
        if FLAG_USED:
            return FLAG_USED[0]
        used = set()
        try:
            for node in script.all_stmts:
                if isinstance(node, ast.If):
                    for cond, _sub in node.entries:
                        if cond and cond != "True":
                            for w in FLAG_ID.findall(cond):
                                if w not in FLAG_KW:
                                    used.add(w)
                elif isinstance(node, ast.Menu):
                    for item in node.items:
                        cond = item[1]
                        if cond and cond != "True":
                            for w in FLAG_ID.findall(cond):
                                if w not in FLAG_KW:
                                    used.add(w)
        except Exception:
            pass
        FLAG_USED.append(used)
        return used
    # Option conditions, for locked choices: anna_rel >= 5 and not met_bob
    COND_CMP = re.compile(r'([A-Za-z_][\w\.]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+)')
    COND_OPS = {">=": u"≥", "<=": u"≤", "==": u"=", "!=": u"≠", ">": u">", "<": u"<"}
    import operator
    COND_TEST = {">=": operator.ge, "<=": operator.le, "==": operator.eq, "!=": operator.ne, ">": operator.gt, "<": operator.lt}
    LOCK_WORD = u"нужно"
    LOCK_ANY = u"недоступно"
    SETTINGS_FILE = "zz_pd_choice_hints"
    SUFFIX = re.compile(r'(_?(relation(ship)?|rel|affection|aff))$', re.I)
    # The same, written in front: aff_mia, rel_anna, rp_sarah
    PREFIX = re.compile(r'^(relation(ship)?|rel|affection|aff|rp|lp|stat|pts|points)_(?=[A-Za-z])', re.I)
    ACHIEVE_WORD = u"достижение"
    PRETTY = {
        u"fairy_h": u"Фейри мягкость", u"fairy_b": u"Фейри жёсткость",
        "hp": u"HP",
        "max_hp": u"макс. HP",
        "skill_points": u"очк. навыка",
        "gold": u"золота",
        "money": u"деньги",
    }
    GOOD = u"#8fd46a"
    BADC = u"#ef7a7a"
    DANGER = u"опасно"
    GOLD_WORD = u"золота"
    MINUS = u"−"
    store_ns = vars(store)

    # Common stat words, used when the game runs in Russian.
    RU_WORDS = {
        "personality": u"характер", "alignment": u"мораль", "karma": u"карма",
        "love": u"любовь", "lust": u"похоть", "corruption": u"развращённость",
        "corrupt": u"развращённость", "trust": u"доверие", "respect": u"уважение",
        "pleasure": u"удовольствие", "dominance": u"доминирование", "dom": u"доминирование",
        "submission": u"покорность", "sub": u"покорность", "confidence": u"уверенность",
        "charisma": u"харизма", "strength": u"сила", "str": u"сила", "intelligence": u"интеллект",
        "int": u"интеллект", "energy": u"энергия", "stress": u"стресс", "mood": u"настроение",
        "grades": u"оценки", "grade": u"оценки", "study": u"учёба", "fitness": u"форма",
        "popularity": u"популярность", "submissive": u"покорность", "dominant": u"доминирование",
        "attraction": u"влечение", "desire": u"желание", "naughty": u"озорство", "pervert": u"извращённость",
        "food": u"еда", "points": u"очки", "point": u"очко", "skill": u"навык",
        "relationship": u"отношения", "relation": u"отношения", "affection": u"симпатия",
        "friendship": u"дружба", "romance": u"романтика", "jealousy": u"ревность",
        "anger": u"злость", "fear": u"страх", "happiness": u"счастье", "health": u"здоровье",
        "reputation": u"репутация", "fame": u"слава", "valor": u"слава", "exp": u"опыт",
        "xp": u"опыт", "level": u"уровень", "drag": u"драг", "driver": u"водитель",
        "sex": u"секс", "arousal": u"возбуждение", "obedience": u"послушание",
        "money": u"деньги", "gold": u"золота", "cash": u"деньги", "coins": u"монеты",
        "morality": u"мораль", "moral": u"мораль", "help": u"помощь", "settlement": u"поселение",
        "self": u"самооценка", "rudeness": u"грубость", "rude": u"грубость", "kind": u"доброта",
        "kindness": u"доброта", "evil": u"зло", "good": u"добро", "slaps": u"пощёчины",
        "max": u"макс.", "hp": u"HP", "stamina": u"выносливость", "luck": u"удача",
        "leafs": u"листья", "leaves": u"листья", "sticks": u"палки", "strings": u"нитки",
        "poison": u"яд", "potion": u"зелье", "potions": u"зелья", "wood": u"дерево",
        "stone": u"камень", "iron": u"железо", "keys": u"ключи", "key": u"ключ",
        "ammo": u"патроны", "beer": u"пиво", "wine": u"вино", "kiss": u"поцелуй",
        "costume": u"костюм", "date": u"свидание", "receptionist": u"администратор",
        "passion": u"страсть", "sympathy": u"симпатия", "devotion": u"преданность",
        "intimacy": u"близость", "loyalty": u"верность", "flirt": u"флирт",
        "lewd": u"пошлость", "lewdness": u"пошлость", "shy": u"стеснительность",
        "shyness": u"стеснительность", "bold": u"смелость", "boldness": u"смелость",
        "courage": u"храбрость", "wisdom": u"мудрость", "agility": u"ловкость",
        "dexterity": u"ловкость", "magic": u"магия", "mana": u"мана",
        "sanity": u"рассудок", "willpower": u"воля", "honor": u"честь",
        "pride": u"гордость", "shame": u"стыд", "guilt": u"вина",
        "purity": u"чистота", "innocence": u"невинность", "bond": u"связь",
        "heart": u"сердце", "hearts": u"сердца", "power": u"мощь",
        "defense": u"защита", "attack": u"атака", "speed": u"скорость",
        "charm": u"обаяние", "seduction": u"соблазнение", "approval": u"одобрение",
        "suspicion": u"подозрение", "tension": u"напряжение", "comfort": u"комфорт",
        "fatigue": u"усталость", "hunger": u"голод", "beauty": u"красота",
        "style": u"стиль", "obsession": u"одержимость", "warmth": u"теплота",
        "closeness": u"близость", "favor": u"благосклонность", "favour": u"благосклонность",
        "stage": u"этап", "tier": u"уровень", "rank": u"ранг",
    }
    MC_TOKENS = ("mc", "player", "pc", "hero", "my")
    char_names = {}

    native_ru = []
    none_tl_ru = []

    CUSTOM_LANG = {}

    def pd_tl_active():
        return bool(getattr(store, "_pd_tl_installed", False)) and not bool(getattr(store.persistent, "pd_tl_off", False))

    def custom_lang_ru():
        fn = getattr(store, "t__", None)
        table = getattr(store, "language_dict", None)
        if not callable(fn) or not hasattr(table, "keys"):
            return None
        if "ru" in CUSTOM_LANG:
            return CUSTOM_LANG["ru"]
        cyr = total = 0
        try:
            for key in list(table.keys())[:400]:
                if not isinstance(key, (text_type, str)) or "_!_" in key or len(key) < 3:
                    continue
                out = fn(key)
                if not isinstance(out, (text_type, str)) or not re.search(u"[A-Za-zА-Яа-яЁё]", out):
                    continue
                total += 1
                if re.search(u"[А-Яа-яЁё]", out):
                    cyr += 1
                if total >= 60:
                    break
        except Exception:
            return None
        if total < 10:
            return None
        CUSTOM_LANG["ru"] = cyr * 2 > total
        return CUSTOM_LANG["ru"]

    def russian():
        if pd_tl_active():
            return True
        try:
            lang = (store._preferences.language or "").lower()
        except Exception:
            return False
        if lang:
            return lang.startswith("ru") or u"рус" in lang
        own = custom_lang_ru()
        if own is not None:
            return own
        if not none_tl_ru:
            cyr = total = 0
            try:
                st = script.translator.strings.get(None)
                if st is not None:
                    for val in list(st.translations.values())[:200]:
                        if isinstance(val, (text_type, str)) and re.search(u"[A-Za-zА-Яа-яЁё]", val):
                            total += 1
                            if re.search(u'[а-яА-ЯёЁ]', val):
                                cyr += 1
            except Exception:
                pass
            if total < 5:
                try:
                    for (_ident, l), node in list(script.translator.language_translates.items()):
                        if l is not None:
                            continue
                        for n in getattr(node, "block", ()):
                            if isinstance(n, ast.Say) and isinstance(n.what, (text_type, str)):
                                total += 1
                                if re.search(u'[а-яА-ЯёЁ]', n.what):
                                    cyr += 1
                                if total >= 200:
                                    break
                        if total >= 200:
                            break
                except Exception:
                    pass
            none_tl_ru.append(total >= 5 and cyr * 2 > total)
        if none_tl_ru[0]:
            return True
        # Default language: is the game itself written in Russian?
        if not native_ru:
            cyr = total = 0
            try:
                for node in script.all_stmts:
                    if isinstance(node, ast.Say) and isinstance(node.what, (text_type, str)):
                        total += 1
                        if re.search(u'[а-яА-ЯёЁ]', node.what):
                            cyr += 1
                        if total >= 400:
                            break
            except Exception:
                pass
            native_ru.append(total > 0 and cyr * 2 > total)
        return native_ru[0]

    def tr(text):
        # The game's own `translate <lang> strings` table first: it holds
        # translated character names and notify lines.
        try:
            lang = store._preferences.language
            if lang:
                found = script.translator.strings[lang].translations.get(text)
                if found:
                    return found
        except Exception:
            pass
        f = getattr(renpy, "translate_string", None)
        res = text
        if f is not None:
            try:
                res = f(text)
            except Exception:
                res = text
        if res == text and pd_tl_active():
            lookup = getattr(store, "_pd_tl_lookup", None)
            if callable(lookup):
                try:
                    res = lookup(text, True)
                except Exception:
                    pass
        return res

    def ensure_char_names():
        if char_names:
            return
        char_names[None] = True
        for v in list(store_ns.values()):
            if not isinstance(v, renpy.character.ADVCharacter):
                continue
            try:
                n = v.name
            except Exception:
                continue
            if isinstance(n, (text_type, str)) and n and "[" not in n:
                char_names.setdefault(re.sub(r'\{[^}]*\}', '', n).lower(), n)

    def character_name(word):
        ensure_char_names()
        n = char_names.get(word.lower())
        if not n:
            return None
        res = tr(n)
        return re.sub(r'\{[^}]*\}', '', res).strip() or res

    def pretty(leaf):
        low = leaf.lower()
        ru = russian()
        if ru and low in PRETTY:
            return PRETTY[low]
        if "money" in low or "cash" in low:
            return PRETTY["money"] if ru else u"Money"
        base = SUFFIX.sub("", PREFIX.sub("", leaf)) or leaf
        words = re.sub(r'([a-z])([A-Z])', r'\1 \2', base).replace("_", " ").split()
        if not words:
            return leaf
        # lust_mia / love_anna: stat word first, name second -> "Миа похоть".
        stat_first = len(words) == 2 and words[0].lower() in RU_WORDS
        if stat_first and words[1].lower() not in RU_WORDS and words[0].lower() not in MC_TOKENS:
            words = [words[1], words[0]]
        if len(words) == 1:
            name = character_name(words[0])
            if name and (not ru or not re.search(u'[A-Za-z]', name)):
                return name
        points = len(words) > 1 and words[-1].lower() in (u"points", u"pts", u"point")
        if points:
            words = words[:-1]
        if not ru:
            if len(words) > 1 and words[0].lower() in MC_TOKENS:
                words = words[1:]
            out = u" ".join(words)
            out = out[:1].upper() + out[1:] if out.islower() else out
            return out + (u" (points)" if points else u"")
        if native_ru and native_ru[0] and all(w.lower() not in RU_WORDS for w in words) and all(w.isalpha() for w in words):
            out = u" ".join(lat_to_ru(w) for w in words)
            return out[:1].upper() + out[1:] + (u" (очки)" if points else u"")
        mc = words[0].lower() in MC_TOKENS and len(words) > 1
        if mc:
            words = words[1:]
        # Dictionary word, else the game's own translation, else transliterate.
        single = len(words) == 1
        ensure_char_names()
        head_is_char = not single and (words[0].lower() in char_names or bool(learned_name(
            words[0].capitalize(), translit(words[0].capitalize()))))
        parts = []
        for i, w in enumerate(words):
            p = RU_WORDS.get(w.lower()) or ru_name(w, single or (i == 0 and head_is_char))
            parts.append(p if i == 0 else p.lower())
        latin = [p for p in parts if re.search(u'[A-Za-z]', p)]
        if not single and latin and not head_is_char:
            # A technical variable like map_buttons_2: leave it readable as is.
            return u" ".join(words) + (u" (ГГ)" if mc else u"")
        out = u" ".join(parts) + (u" ГГ" if mc else u"")
        return out[:1].upper() + out[1:] + (u" (очки)" if points else u"")

    def ru_name(word, guess):
        cap = word[:1].upper() + word[1:].lower()
        found = tr(cap)
        if found != cap and not re.search(u'[A-Za-z]', found):
            return found
        name = character_name(word)
        if name and not re.search(u'[A-Za-z]', name):
            return name
        # Transliterate only what looks like a person's name.
        is_char = word.lower() in char_names
        if (guess or is_char) and word.isalpha() and 2 < len(word) <= 10:
            guess_ru = translit(cap)
            return learned_name(cap, guess_ru) or guess_ru
        return ru_word(word) or word

    # Learn how the game's own translator wrote a name, from translated text:
    # every English line mentioning "Deborah" is paired with its Russian line,
    # and the Russian capitalized word that co-occurs most and sounds closest
    # to the transliteration wins ("Дебора", not "Деборой" or "Привет").
    learned = {}
    pairs_cache = {}
    EN_WORD = re.compile(r'[A-Za-z]+')
    RU_CAP = re.compile(u'[А-ЯЁ][а-яё]+')
    TAGS = re.compile(r'\{[^}]*\}|\[[^\]]*\]')

    def text_pairs(lang):
        if lang in pairs_cache:
            return pairs_cache[lang]
        pairs = []
        tor = script.translator
        try:
            for old, new in tor.strings[lang].translations.items():
                pairs.append((old, new))
        except Exception:
            pass
        # Translated dialogue: tl block Say nodes vs the original Say nodes.
        try:
            for (ident, l), node in list(tor.language_translates.items()):
                if l != lang or len(pairs) > 60000:
                    continue
                orig = tor.default_translates.get(ident)
                a = [n.what for n in getattr(orig, "block", ()) if isinstance(n, ast.Say)]
                b = [n.what for n in getattr(node, "block", ()) if isinstance(n, ast.Say)]
                for x, y in zip(a, b):
                    pairs.append((x, y))
        except Exception:
            pass
        pairs = [(TAGS.sub(u" ", o), TAGS.sub(u" ", n)) for o, n in pairs
                 if isinstance(o, (text_type, str)) and isinstance(n, (text_type, str))]
        pairs_cache[lang] = pairs
        return pairs

    def similar(a, b):
        import difflib
        a = a.lower().replace(u"ё", u"е")
        b = b.lower().replace(u"ё", u"е")
        return difflib.SequenceMatcher(None, a, b).ratio()

    def learned_name(cap, guess_ru):
        try:
            lang = store._preferences.language
        except Exception:
            return None
        if not lang:
            return None
        key = (lang, cap)
        if key in learned:
            return learned[key]
        shared = SHARED.get(lang, {}).get(cap)
        if shared:
            learned[key] = shared
            return shared
        counts = {}
        for old, new in text_pairs(lang):
            if cap not in old or cap not in EN_WORD.findall(old):
                continue
            for w in set(RU_CAP.findall(new)):
                counts[w] = counts.get(w, 0) + 1
        best, best_score = None, 0.0
        for w, c in counts.items():
            sim = similar(guess_ru, w)
            # Must share the opening sound: rules out unrelated frequent words.
            if sim < 0.5 or w[:1].lower() != guess_ru[:1].lower() and sim < 0.75:
                continue
            score = sim * (1 + min(c, 30) / 10.0)
            if score > best_score:
                best, best_score = w, score
        learned[key] = best
        if best:
            remember(lang, cap, best)
        return best

    # ── Shared base ──────────────────────────────────────────────────────
    # What the plugin learns is written next to the mod; project-desktop
    # merges it across games and hands it back as .shared.json, so a name
    # learned in one game is known in the next one.
    import io, os, json
    SHARED = {}
    LEARNED_OUT = {}

    def mod_path(ext):
        return os.path.join(config.gamedir, SETTINGS_FILE + ext)

    try:
        with io.open(mod_path(".shared.json"), encoding="utf-8") as f:
            SHARED.update(json.load(f))
    except Exception:
        pass
    try:
        with io.open(mod_path(".learned.json"), encoding="utf-8") as f:
            LEARNED_OUT.update(json.load(f))
    except Exception:
        pass

    def remember(lang, src, dst):
        bucket = LEARNED_OUT.setdefault(lang, {})
        if bucket.get(src) == dst:
            return
        bucket[src] = dst
        try:
            data = json.dumps(LEARNED_OUT, ensure_ascii=False, indent=1, sort_keys=True)
            with io.open(mod_path(".learned.json"), "w", encoding="utf-8") as f:
                f.write(text_type(data))
        except Exception:
            pass

    # ── Learning words ───────────────────────────────────────────────────
    # Variables are often Russian written in Latin letters (skolko_butilok)
    # or English words. Rebuild the Cyrillic spelling and confirm it against
    # the words the game itself uses in its Russian text.
    LAT_MULTI = [("shch", u"щ"), ("sch", u"щ"), ("zh", u"ж"), ("kh", u"х"), ("ch", u"ч"),
                 ("sh", u"ш"), ("ts", u"ц"), ("yu", u"ю"), ("ya", u"я"), ("yo", u"ё"),
                 ("ye", u"е"), ("iy", u"ий"), ("yi", u"ый")]
    LAT_ONE = {"a": u"а", "b": u"б", "v": u"в", "g": u"г", "d": u"д", "e": u"е", "z": u"з",
               "i": u"и", "j": u"й", "k": u"к", "l": u"л", "m": u"м", "n": u"н", "o": u"о",
               "p": u"п", "r": u"р", "s": u"с", "t": u"т", "u": u"у", "f": u"ф", "h": u"х",
               "c": u"ц", "y": u"ы", "w": u"в", "x": u"кс", "q": u"к"}
    RU_WORD = re.compile(u'[а-яё]{3,}')
    corpus_cache = {}

    def ru_corpus(lang):
        # Lowercase Russian words of the game, bucketed by their first two letters.
        if lang in corpus_cache:
            return corpus_cache[lang]
        words = {}
        texts = [n for o, n in text_pairs(lang)] if lang else []
        try:
            for node in script.all_stmts:
                if isinstance(node, ast.Say) and isinstance(node.what, (text_type, str)):
                    texts.append(node.what)
                if len(texts) > 120000:
                    break
        except Exception:
            pass
        for t in texts:
            for w in RU_WORD.findall(t.lower()):
                words.setdefault(w[:2], {})
                words[w[:2]][w] = words[w[:2]].get(w, 0) + 1
        corpus_cache[lang] = words
        return words

    def lat_to_ru(word):
        w = word.lower()
        out = []
        i = 0
        while i < len(w):
            for src, dst in LAT_MULTI:
                if w.startswith(src, i):
                    out.append(dst)
                    i += len(src)
                    break
            else:
                out.append(LAT_ONE.get(w[i], w[i]))
                i += 1
        return u"".join(out)

    def ru_word(word):
        if not word.isalpha() or len(word) < 3:
            return None
        try:
            lang = store._preferences.language
        except Exception:
            lang = None
        key = lang or u"-"
        hit = SHARED.get(key, {}).get(u"~" + word.lower()) or LEARNED_OUT.get(key, {}).get(u"~" + word.lower())
        if hit:
            return hit
        guess = lat_to_ru(word)
        bucket = ru_corpus(lang).get(guess[:2], {})
        best, best_score = None, 0.0
        for w, c in bucket.items():
            # Strict: a wrong word is worse than the raw variable name.
            if abs(len(w) - len(guess)) > 2:
                continue
            sim = similar(guess, w)
            if sim < 0.85:
                continue
            score = sim + min(c, 50) / 500.0
            if score > best_score:
                best, best_score = w, score
        if best:
            remember(key, u"~" + word.lower(), best)
        return best

    # English -> Russian by sound. Longest rules first; position matters for
    # e/y/c, which change their reading at word start, end or before e/i/y.
    TR_MULTI = [
        ("chr", u"кр"), ("tch", u"ч"), ("sch", u"ш"), ("shch", u"щ"), ("ough", u"о"),
        ("sh", u"ш"), ("ch", u"ч"), ("zh", u"ж"), ("kh", u"х"), ("ph", u"ф"),
        ("th", u"т"), ("ck", u"к"), ("qu", u"кв"), ("ts", u"ц"), ("tz", u"ц"),
        ("ya", u"я"), ("yu", u"ю"), ("yo", u"ё"), ("ye", u"е"), ("ia", u"ия"),
        ("ee", u"и"), ("ea", u"и"), ("oo", u"у"), ("ou", u"у"), ("ay", u"ей"),
        ("ey", u"и"), ("ai", u"ей"), ("ei", u"ей"), ("au", u"о"), ("aw", u"о"),
        ("ie", u"и"), ("oe", u"о"), ("ue", u"ю"),
        ("ll", u"лл"), ("ss", u"сс"), ("nn", u"нн"), ("mm", u"мм"), ("tt", u"тт"),
        ("gg", u"гг"), ("rr", u"рр"), ("ff", u"фф"), ("pp", u"пп"),
    ]
    TR_ONE = {
        "a": u"а", "b": u"б", "d": u"д", "e": u"е", "f": u"ф", "g": u"г",
        "h": u"х", "i": u"и", "j": u"дж", "k": u"к", "l": u"л", "m": u"м",
        "n": u"н", "o": u"о", "p": u"п", "q": u"к", "r": u"р", "s": u"с",
        "t": u"т", "u": u"у", "v": u"в", "w": u"у", "x": u"кс", "z": u"з",
    }
    VOWELS = "aeiouy"

    # Names whose English spelling is too far from how they sound.
    TR_EXCEPT = {
        "george": u"Джордж", "michael": u"Майкл", "charlotte": u"Шарлотта",
        "chloe": u"Хлоя", "zoe": u"Зои", "sophie": u"Софи", "sophia": u"София",
        "steve": u"Стив", "steven": u"Стивен", "stephanie": u"Стефани",
        "joe": u"Джо", "james": u"Джеймс", "jane": u"Джейн", "kate": u"Кейт",
        "grace": u"Грейс", "claire": u"Клэр", "julia": u"Джулия", "eve": u"Ева",
        "eva": u"Ева", "isabelle": u"Изабель", "nicole": u"Николь", "rose": u"Роуз",
        "lucy": u"Люси", "luke": u"Люк", "hugh": u"Хью", "leigh": u"Ли",
        "mia": u"Мия", "noah": u"Ной", "ryan": u"Райан", "brian": u"Брайан",
        "diane": u"Диана", "anne": u"Энн", "paige": u"Пейдж", "sean": u"Шон",
        "ian": u"Иэн", "alice": u"Элис", "adam": u"Адам", "jake": u"Джейк", "drake": u"Дрейк",
        "luke": u"Люк", "mia": u"Мия", "amy": u"Эми", "abby": u"Эбби", "abigail": u"Эбигейл", "maggie": u"Мэгги", "jack": u"Джек", "mike": u"Майк", "william": u"Уильям",
    }
    CONS = "bcdfghjklmnpqrstvwxz"

    def translit(word):
        w = word.lower()
        if not re.match(r'^[a-z]+$', w):
            return word
        if w in TR_EXCEPT:
            return TR_EXCEPT[w]
        n = len(w)
        # Magic e: Kyle, Mike -> "ай"; Kate, Dave -> "ей".
        magic = None
        if 4 <= n <= 5 and w[-1] == "e" and w[-2] in CONS and w[-3] in "aiy" and w[-4] in CONS:
            magic = n - 3
        out = []
        i = 0
        while i < n:
            if i == magic:
                out.append(u"ей" if w[i] == "a" else u"ай")
                i += 1
                continue
            prev = w[i - 1] if i else ""
            # Consonant + ya/yu: Natalya -> Наталья, but Ryan -> Райан.
            if w.startswith(("ya", "yu"), i) and prev and prev in CONS:
                soft = u"я" if prev == "n" else u"ья"  # Tanya -> Таня, Natalya -> Наталья
                out.append(u"ай" if i == 1 else (soft if w[i + 1] == "a" else u"ью"))
                i += 1 if i == 1 else 2
                continue
            if w.startswith("oe", i) and i + 2 == n:
                out.append(u"ои")
                i += 2
                continue
            for src, dst in TR_MULTI:
                if w.startswith(src, i):
                    out.append(dst)
                    i += len(src)
                    break
            else:
                ch = w[i]
                nxt = w[i + 1] if i + 1 < n else ""
                if ch == "l" and nxt and nxt in CONS and nxt != "l":
                    out.append(u"ль")  # Esmeralda -> Эсмеральда
                elif ch == "s" and prev and prev in VOWELS and nxt in ("a", "e"):
                    out.append(u"з")  # Theresa, Lisa, Rosa
                elif ch == "a" and w.startswith("ck", i + 1):
                    out.append(u"э")  # Zack -> Зэк
                elif ch == "c":
                    out.append(u"с" if nxt in "eiy" and nxt else u"к")
                elif ch == "y":
                    if i == 1 and nxt and nxt in CONS:
                        out.append(u"ай")  # Tyler, Myra
                    elif i == 0 or (prev in VOWELS):
                        out.append(u"й")
                    else:
                        out.append(u"и")
                elif ch == "e":
                    if i == n - 1 and n > 3 and prev not in VOWELS:
                        pass  # silent final e: Jasmine -> Джасмин
                    elif i == 0 or prev in VOWELS:
                        out.append(u"э")
                    else:
                        out.append(u"е")
                elif ch == "g" and nxt in ("e", "i", "y") and nxt and i > 0:
                    out.append(u"дж")
                elif ch == "h" and i > 0:
                    pass  # mostly silent inside names: Sarah -> Сара
                else:
                    out.append(TR_ONE.get(ch, ch))
                i += 1
        res = u"".join(out)
        return res[:1].upper() + res[1:]

    LATER_COLOR = u"#c9a8f1"

    def later_text(flag):
        # v3s10e_lana_flirt -> "Лана запомнит": name the character when the
        # flag mentions one, otherwise the plain "запомнится".
        for w in flag.split("_"):
            if not w.isalpha() or len(w) < 3:
                continue
            cap = w[:1].upper() + w[1:].lower()
            if character_name(w) or learned_name(cap, translit(cap)):
                who = pretty(w)
                return who + (u" запомнит" if russian() else u" will remember")
        return LATER_WORD if russian() else u"remembered"

    def add(out, hint):
        if hint not in out:
            out.append(hint)

    def wallet_word(leaf):
        low = leaf.lower()
        ru = russian()
        if "gold" in low:
            return GOLD_WORD if ru else u"Gold"
        if "coin" in low:
            return COIN_WORD if ru else u"Coins"
        return CASH_WORD if ru else u"Money"

    def currency_word(kind):
        if not money_names:
            collect_money()
        for name in money_names[1:]:
            holder, key, val = resolve(name)
            if holder is not None and isinstance(val, (int, float)) and not isinstance(val, bool):
                return wallet_word(name.split(".")[-1])
        return wallet_word(kind)

    def quest_title(obj):
        q = store_ns.get(obj)
        if q is None or isinstance(q, (text_type, str, int, float)):
            return None
        for attr in ("title", "caption", "display_name", "name", "label"):
            try:
                v = getattr(q, attr, None)
            except Exception:
                continue
            if isinstance(v, (text_type, str)) and v.strip() and not re.match(r'^[a-z0-9_]+$', v.strip()):
                v = re.sub(r'\{[^}]*\}', '', tr(v.strip()))
                return v if len(v) <= 40 else v[:38] + u"…"
        return None

    def item_name(var):
        obj = resolve(var)[2]
        if obj is None or isinstance(obj, (int, float, bool)):
            return None
        if isinstance(obj, (text_type, str)):
            cands = [obj]
        else:
            cands = []
            for attr in ("name", "title", "caption", "label", "display_name"):
                try:
                    cands.append(getattr(obj, attr, None))
                except Exception:
                    pass
        for v in cands:
            if isinstance(v, (text_type, str)) and v.strip() and not re.match(r'^[a-z0-9_]+$', v.strip()):
                v = TAGS.sub(u"", tr(v.strip())).strip()
                if v:
                    return v if len(v) <= 32 else v[:30] + u"…"
        return None

    def item_hint(out, var, qty, gain):
        name = item_name(var)
        if name:
            out.num(u"item:" + var, name, qty if gain else -qty)

    def quest_list_hint(verb, rest):
        ru = russian()
        done = verb.lower() == "remove"
        if ru:
            word = QUEST_DONE_WORD if done else QUEST_NEW_WORD
        else:
            word = u"completes a quest" if done else u"new quest"
        m = QUEST_NAME.search(rest)
        if m:
            title = m.group(2)
            try:
                title = renpy.substitute(title)
            except Exception:
                pass
            title = re.sub(r'\s{2,}', u" ", TAGS.sub(u" ", title)).strip(u" :-")
            if title and not re.match(r'^[a-z0-9_]+$', title):
                word = word + u" «" + (title if len(title) <= 40 else title[:38] + u"…") + u"»"
        return (word, u"#7ab8f0")

    def quest_hint(obj, verb):
        ru = russian()
        done = verb in ("complete", "finish")
        if ru:
            word = QUEST_DONE_WORD if done else QUEST_WORD
        else:
            word = u"completes a quest" if done else u"advances a quest"
        title = quest_title(obj)
        if title:
            word = word + u" «" + title + u"»"
        return (word, u"#7ab8f0")

    def fmt_num(v):
        try:
            if v == int(v):
                return u"%d" % int(v)
        except Exception:
            pass
        return u"%g" % v

    class Found(list):
        def __init__(self, marks=True):
            list.__init__(self)
            self.sums = {}
            self.keys = []
            self.marks = marks

        def num(self, key, label, delta, var=None):
            if key not in self.sums:
                self.sums[key] = [0, label, var]
                self.keys.append(key)
            self.sums[key][0] += delta

        def totals(self):
            res = []
            for key in self.keys:
                total, label, var = self.sums[key]
                if not total:
                    continue
                sign = u"+" if total > 0 else MINUS
                res.append((sign + fmt_num(abs(total)) + u" " + label + (crossed(var, total) if self.marks else u""), GOOD if total > 0 else BADC))
            return res

    def literal(rhs):
        rhs = rhs.split("#")[0].strip()
        if rhs in ("True", "False", "None"):
            return True, {"True": True, "False": False, "None": None}[rhs]
        if NUM_ANY.match(rhs):
            return True, float(rhs) if "." in rhs else int(rhs)
        if STR_LIT.match(rhs):
            return True, rhs[1:-1]
        return False, None

    def track(s, env):
        # Remember simple assignments so later `if` conditions see them.
        m = DELTA.match(s)
        if m and "." not in m.group(1):
            ok, val = literal(m.group(3))
            name = m.group(1)
            base = env.get(name, store_ns.get(name))
            numeric = isinstance(base, (int, float)) and not isinstance(base, bool)
            if ok and isinstance(val, (int, float)) and numeric:
                env[name] = base + val if m.group(2) == "+" else base - val
            return
        m = ASSIGN.match(s)
        if m:
            ok, val = literal(m.group(2))
            if ok:
                env[m.group(1)] = val

    def pick_branch(entries, env):
        # Evaluate conditions like Ren'Py would, so only the branch that would
        # actually run contributes hints. Unknown state -> no branch.
        for cond, sub in entries:
            try:
                code = renpy.python.py_compile(cond, "eval")
                if eval(code, store_ns, env):
                    return sub
            except Exception:
                return None
        return None

    SAFE_BUILTINS = {"min": min, "max": max, "abs": abs, "int": int, "float": float, "round": round, "len": len, "bool": bool}
    SAFE_METHOD = re.compile(r'^(?:mod\w*|calc\w*|get\w*|scale\w*|adjust\w*|clamp\w*|count|has_item)$', re.I)

    def ast_const(n):
        if hasattr(py_ast, "Constant") and isinstance(n, py_ast.Constant):
            return True, n.value
        if hasattr(py_ast, "Num") and isinstance(n, py_ast.Num):
            return True, n.n
        if hasattr(py_ast, "Str") and isinstance(n, py_ast.Str):
            return True, n.s
        if hasattr(py_ast, "NameConstant") and isinstance(n, py_ast.NameConstant):
            return True, n.value
        if isinstance(n, py_ast.Name) and n.id in ("True", "False", "None"):
            return True, {"True": True, "False": False, "None": None}[n.id]
        return False, None

    def ast_safe(n):
        if isinstance(n, (py_ast.Name, py_ast.Load)):
            return True
        if ast_const(n)[0]:
            return True
        if isinstance(n, py_ast.Attribute):
            return ast_safe(n.value)
        if isinstance(n, py_ast.Subscript):
            sl = getattr(n.slice, "value", n.slice)
            return ast_safe(n.value) and ast_safe(sl)
        if isinstance(n, (py_ast.BinOp, py_ast.BoolOp, py_ast.Compare, py_ast.UnaryOp, py_ast.IfExp, py_ast.Tuple, py_ast.List)):
            return all(ast_safe(c) for c in py_ast.iter_child_nodes(n) if isinstance(c, py_ast.expr))
        if isinstance(n, py_ast.Call):
            fn = n.func
            ok_fn = (isinstance(fn, py_ast.Name) and fn.id in SAFE_BUILTINS) or (
                isinstance(fn, py_ast.Attribute) and SAFE_METHOD.match(fn.attr) and ast_safe(fn.value)
            )
            if not ok_fn or getattr(n, "starargs", None) or getattr(n, "kwargs", None):
                return False
            return all(ast_safe(a) for a in n.args) and all(ast_safe(k.value) for k in n.keywords)
        return False

    def eval_safe(expr_or_src, env):
        try:
            if isinstance(expr_or_src, (text_type, str)):
                tree = py_ast.parse(expr_or_src.strip(), mode="eval")
            else:
                tree = py_ast.Expression(body=expr_or_src)
                py_ast.fix_missing_locations(tree)
            if not ast_safe(tree.body):
                return False, None
            loc = dict(SAFE_BUILTINS)
            if env:
                loc.update(env)
            return True, eval(compile(tree, "<pd>", "eval"), store_ns, loc)
        except Exception:
            return False, None

    def ast_target_name(t):
        if isinstance(t, py_ast.Name):
            return t.id, False
        if isinstance(t, py_ast.Attribute):
            parts = []
            cur = t
            while isinstance(cur, py_ast.Attribute):
                parts.append(cur.attr)
                cur = cur.value
            if isinstance(cur, py_ast.Name):
                parts.append(cur.id)
                parts.reverse()
                return ".".join(parts), False
        if isinstance(t, py_ast.Subscript):
            sl = getattr(t.slice, "value", t.slice)
            ok, k = ast_const(sl)
            if ok and isinstance(k, (text_type, str)):
                return k, True
        return None, False

    def emit_num_delta(out, name, keyed, delta):
        if not isinstance(delta, (int, float)) or isinstance(delta, bool) or delta == 0:
            return
        leaf = name.split(".")[-1]
        if SKIP_NAME.search(leaf):
            return
        val = int(delta) if float(delta).is_integer() else round(delta, 1)
        label = wallet_word(leaf) if WALLET.match(leaf) else pretty(leaf)
        out.num((u"key:" if keyed else u"var:") + name, label, val, None if keyed else name)

    def read_target_num(t, env):
        ok, cur = eval_safe(t, env)
        if ok and isinstance(cur, (int, float)) and not isinstance(cur, bool):
            return cur
        return None

    def line_hints(source, out, env, jumps=None):
        for line in source.splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            track(s, env)
            if RESTART_CALL.search(s):
                add(out, (DANGER, BADC))
                continue
            if REPLAY_END.search(s):
                add(out, (EXIT_WORD, EXIT_COLOR))
                continue
            if CG_CALL.search(s):
                add(out, (LEWD_WORD, u"#f08ac0"))
            pf = PY_FLOW.search(s)
            if pf and jumps is not None:
                jumps.append((pf.group(1), pf.group(2)))
            mm = MONEY.search(s)
            if mm:
                gain = mm.group(1).lower() in ("give", "add", "gain")
                out.num(u"$money", currency_word(mm.group(2)), int(mm.group(3)) * (1 if gain else -1))
                continue
            mi = ITEM_CALL.search(s)
            if mi:
                gain = mi.group(1).lower() in ("add", "give", "get", "gain")
                item_hint(out, mi.group(2), int(mi.group(3) or 1), gain)
                continue
            mi = ITEM_LIST.search(s)
            if mi:
                item_hint(out, mi.group(2), int(mi.group(3) or 1), mi.group(1).lower() in ("append", "add"))
                continue
            mq = QUEST_LIST.search(s)
            if mq:
                add(out, quest_list_hint(mq.group(1), mq.group(2)))
                continue
            ma = ACHIEVE.search(s)
            if ma and not ACHIEVE_NOT.match(ma.group(1).split(".")[-1]):
                h = ach_hint(ma.group(2), "progress" in ma.group(1).lower())
                if h:
                    add(out, h)
                continue
            mn = NOTIFY.search(s)
            if mn:
                text = mn.group(2)
                if NOTIFY_KEEP.search(text):
                    text = tr(text)
                    md = NOTE_DELTA.match(text)
                    if md:
                        who = md.group(1).strip().rstrip(u":")
                        out.num(u"note:" + who.lower(), who, int(md.group(3)) * (-1 if md.group(2) in u"-−" else 1))
                        continue
                    if re.search(u'[-−]\\s*\\d', text):
                        color = BADC
                    elif re.search(u'\\+\\s*\\d', text):
                        color = GOOD
                    else:
                        color = u"#c9a8f0"
                    add(out, (text if len(text) <= 48 else text[:46] + u"…", color))
                continue
            mq = QUEST.search(s)
            if mq:
                add(out, quest_hint(mq.group(1), mq.group(2).lower()))
                continue
            mqf = QUEST_FN.search(s)
            if mqf:
                done = bool(QUEST_FN_DONE.search(mqf.group(0)))
                add(out, (QUEST_DONE_WORD if done else QUEST_WORD, u"#7fd4b8"))
                continue
            ml = LATER.match(s)
            if ml:
                fname = ml.group(1)
                if not fname.startswith("_"):
                    if DAILY_FLAG.search(fname) and ml.group(2) in ("True", "1"):
                        add(out, (DAILY_WORD, DAILY_COLOR))
                    elif not LATER_SKIP.search(fname):
                        if LATER_KEY.search(fname):
                            add(out, (later_text(fname), LATER_COLOR))
                        elif fname in flag_uses():
                            add(out, (AFFECTS_WORD, LATER_COLOR))
                continue
            mls = LATER_STR.match(s)
            if mls:
                fname = mls.group(1)
                if not fname.startswith("_") and not LATER_SKIP.search(fname) and fname in flag_uses():
                    add(out, (AFFECTS_WORD, LATER_COLOR))
                continue
            mc = CALL_DELTA.search(s)
            if mc and CALL_VERB.search(mc.group(1)) and not SKIP_NAME.search(mc.group(2)):
                func, who, sign, num = mc.groups()
                if int(num) == 0:
                    continue
                neg = (sign == "-") != bool(CALL_NEG.search(func))
                stem = CALL_VERB.sub("", func).strip("_").lower()
                label = pretty(who)
                if stem not in CALL_STEM_SKIP:
                    label = label + u" " + pretty(stem).lower()
                out.num(u"call:%s:%s" % (stem, who), label, -int(num) if neg else int(num))
                continue
            mdm = METHOD_DELTA.search(s)
            if mdm and CALL_VERB.search(mdm.group(2)) and not SKIP_NAME.search(mdm.group(1)):
                obj, func, sign, num = mdm.groups()
                val = float(num) if "." in num else int(num)
                if val == 0:
                    continue
                neg = (sign == "-") != bool(CALL_NEG.search(func))
                stem = CALL_VERB.sub("", func).strip("_").lower()
                who_lbl = pretty(obj)
                if stem and stem not in CALL_STEM_SKIP:
                    label = pretty(stem) if obj.lower() in ("mc", "player", "hero", "protagonist", "self", "game", "stats", "store") else who_lbl + u" " + pretty(stem).lower()
                else:
                    label = who_lbl
                out.num(u"mcall:%s:%s" % (obj, stem), label, -val if neg else val)
                continue
            m = DELTA.match(s) or KEYED.match(s) or SELF.match(s)
            if not m:
                continue
            name, op, rhs = m.group(1), m.group(2), m.group(3).split("#")[0].strip()
            leaf = name.split(".")[-1]
            if SKIP_NAME.search(leaf) or "time" in rhs:
                continue
            value = None
            if NUM.match(rhs):
                value = float(rhs) if "." in rhs else int(rhs)
            elif PURE_CALL.match(rhs):
                try:
                    v = eval(renpy.python.py_compile(rhs, "eval"), store_ns)
                    if isinstance(v, (int, float)) and not isinstance(v, bool):
                        value = int(v) if float(v).is_integer() else round(v, 1)
                except Exception:
                    value = None
            else:
                ok_r, v = eval_safe(rhs, env)
                if ok_r and isinstance(v, (int, float)) and not isinstance(v, bool):
                    value = int(v) if float(v).is_integer() else round(v, 1)
            if value is not None and value == 0:
                continue
            if value is None and not re.search(r'money|gold|cash|hp|food', leaf, re.I):
                continue
            label = wallet_word(leaf) if WALLET.match(leaf) else pretty(leaf)
            if value is not None:
                keyed = m.re is KEYED
                out.num((u"key:" if keyed else u"var:") + name, label, value if op == "+" else -value, None if keyed else name)
            else:
                add(out, ((u"+" if op == "+" else MINUS) + u" " + label, GOOD if op == "+" else BADC))

    def py_stmts_hints(stmts, lines, out, env, jumps, fdepth=0):
        for st in stmts:
            if isinstance(st, py_ast.If):
                ok, cond_val = eval_safe(st.test, env)
                if ok:
                    branch = st.body if cond_val else st.orelse
                    py_stmts_hints(branch, lines, out, env, jumps, fdepth)
                continue
            if isinstance(st, py_ast.AugAssign) and isinstance(st.op, (py_ast.Add, py_ast.Sub)):
                name, keyed = ast_target_name(st.target)
                if name:
                    ok_v, v = eval_safe(st.value, env)
                    if ok_v and isinstance(v, (int, float)) and not isinstance(v, bool):
                        delta = v if isinstance(st.op, py_ast.Add) else -v
                        if not keyed and "." not in name:
                            base = env.get(name, store_ns.get(name))
                            if isinstance(base, (int, float)) and not isinstance(base, bool):
                                env[name] = base + delta
                        emit_num_delta(out, name, keyed, delta)
                        continue
            if isinstance(st, py_ast.Assign) and len(st.targets) == 1:
                t = st.targets[0]
                name, keyed = ast_target_name(t)
                if name and not keyed:
                    ok_v, v = eval_safe(st.value, env)
                    if ok_v:
                        cur = read_target_num(name, env)
                        if "." not in name:
                            env[name] = v
                        if cur is not None and isinstance(v, (int, float)) and not isinstance(v, bool) and v != cur:
                            root_id = name.split(".")[0]
                            if any(isinstance(c, py_ast.Name) and c.id == root_id for c in py_ast.walk(st.value)):
                                emit_num_delta(out, name, False, v - cur)
                                continue
                    if "." not in name and not name.startswith("_") and not LATER_SKIP.search(name) and name in flag_uses():
                        if isinstance(st.value, py_ast.Name) and st.value.id not in ("True", "False", "None"):
                            add(out, (AFFECTS_WORD, LATER_COLOR))
                            continue
            ln = getattr(st, "lineno", 0)
            before = len(out) + len(out.sums)
            if 1 <= ln <= len(lines):
                line_hints(lines[ln - 1], out, env, jumps)
            if fdepth < 1 and len(out) + len(out.sums) == before and isinstance(st, py_ast.Expr) and isinstance(st.value, py_ast.Call):
                fn_node = st.value.func
                if isinstance(fn_node, py_ast.Name):
                    finfo = py_func_index().get(fn_node.id)
                    if finfo:
                        pnames, fbody, flines = finfo
                        cenv = dict(env)
                        for idx_a, a in enumerate(st.value.args):
                            if idx_a < len(pnames):
                                ok_a, va = eval_safe(a, env)
                                if ok_a:
                                    cenv[pnames[idx_a]] = va
                        for kw in st.value.keywords:
                            if kw.arg:
                                ok_a, va = eval_safe(kw.value, env)
                                if ok_a:
                                    cenv[kw.arg] = va
                        py_stmts_hints(fbody, flines, out, cenv, jumps, fdepth + 1)

    def py_block_hints(source, out, env, jumps):
        try:
            tree = py_ast.parse(source)
        except Exception:
            line_hints(source, out, env, jumps)
            return
        lines = source.splitlines()
        py_stmts_hints(tree.body, lines, out, env, jumps)

    def bind_call_args(lab, node, env):
        params = getattr(lab, "parameters", None)
        args = getattr(node, "arguments", None)
        if not params or not args:
            return env
        child = dict(env)
        pnames = [p[0] for p in getattr(params, "parameters", ()) or ()]
        pos = 0
        for kw, expr in getattr(args, "arguments", ()) or ():
            ok, val = eval_safe(expr, env)
            if not ok:
                continue
            if kw:
                child[kw] = val
            elif pos < len(pnames):
                child[pnames[pos]] = val
                pos += 1
        return child

    def follow_target(target, is_jump, depth, seen, out, budget, env, call_node=None):
        if BAD.search(target):
            add(out, (DANGER, BADC))
        elif ENDING.search(target):
            add(out, (END_WORD, u"#f0c75e"))
        elif FIGHT.search(target):
            add(out, (FIGHT_WORD, FIGHT_COLOR))
            if is_jump:
                return True
            return False
        if LEWD.search(target):
            add(out, (LEWD_WORD, u"#f08ac0"))
        elif LOOP_LBL.search(target):
            add(out, (LOOP_WORD, LOOP_COLOR))
        elif EXIT_LBL.search(target):
            add(out, (EXIT_WORD, EXIT_COLOR))
        elif is_jump and not NAV_LBL.search(target):
            add(out, (BRANCH_WORD, BRANCH_COLOR))
        if depth > 0 and target not in seen:
            seen.add(target)
            try:
                lab = script.lookup(target)
            except Exception:
                lab = None
            sub = getattr(lab, "block", None)
            if sub:
                sub_env = bind_call_args(lab, call_node, env) if call_node is not None else env
                walk(sub, depth - 1, seen, out, budget, sub_env)
        return is_jump

    def is_movie_img(names):
        try:
            d = renpy.display.image.images.get(tuple(names))
            if d is not None and type(d).__name__ in ("Movie", "Animation"):
                return True
        except Exception:
            pass
        return False

    def walk(block, depth, seen, out, budget, env):
        for node in block or ():
            if budget[0] <= 0:
                return True
            budget[0] -= 1
            if isinstance(node, ast.Python):
                jumps = []
                try:
                    py_block_hints(node.code.source, out, env, jumps)
                except Exception:
                    pass
                for kind, tgt in jumps:
                    if follow_target(tgt, kind == "jump", depth, seen, out, budget, env):
                        return True
            elif isinstance(node, ast.UserStatement):
                uline = getattr(node, "line", None)
                if isinstance(uline, (text_type, str)) and "notif" in uline.lower():
                    try:
                        line_hints(uline, out, env)
                    except Exception:
                        pass
            elif isinstance(node, ast.If):
                sub = pick_branch(node.entries, env)
                if sub is not None and walk(sub, depth, seen, out, budget, env):
                    return True
            elif isinstance(node, (ast.Scene, ast.Show)):
                imspec = getattr(node, "imspec", None)
                iname = u"_".join(imspec[0]) if imspec and imspec[0] else u""
                if iname and (CG_IMG.search(iname) or is_movie_img(imspec[0])):
                    add(out, (LEWD_WORD, u"#f08ac0"))
            elif isinstance(node, ast.Menu):
                add(out, (SUBMENU_WORD, SUBMENU_COLOR))
                return True
            elif isinstance(node, ast.Return):
                add(out, (EXIT_WORD, EXIT_COLOR))
                return True
            elif isinstance(node, (ast.Jump, ast.Call)):
                target = node.target if isinstance(node, ast.Jump) else node.label
                if node.expression and isinstance(target, (text_type, str)):
                    ok_t, resolved = eval_safe(target, env)
                    target = resolved if ok_t and isinstance(resolved, (text_type, str)) else None
                if not isinstance(target, (text_type, str)):
                    if isinstance(node, ast.Jump):
                        return True
                    continue
                if follow_target(target, isinstance(node, ast.Jump), depth, seen, out, budget, env, node if isinstance(node, ast.Call) else None):
                    return True
        return False

    # ── Achievements ─────────────────────────────────────────────────────
    def ach_earned(name):
        try:
            if renpy.achievement.has(name):
                return True
        except Exception:
            pass
        try:
            return bool((getattr(store.persistent, "achievements", None) or {}).get(name))
        except Exception:
            return False

    def ach_title(name):
        # A readable title from the game's own achievement list, else from the
        # ID: "V2_VERONICA_NIGHT_1" -> "Veronica night". IDs like "ach_12" say
        # nothing, so those stay a plain "достижение".
        for a in ach_objects():
            if a[2] == name and a[1]:
                t = re.sub(r'\s{2,}', u" ", DEV_CODE.sub(u"", tr(a[1]))).strip()
                if t:
                    return t
        t = re.sub(r'^(ach(ievement)?|img|v\d+|ep?\d+|s\d+)_', '', name, flags=re.I)
        t = re.sub(r'(_\d+)+$', '', t).replace("_", " ").strip()
        t = re.sub(r'\s{2,}', u" ", DEV_CODE.sub(u"", t)).strip()
        if not re.search(r'[A-Za-z]{3}', t):
            return None
        return t[:1].upper() + t[1:].lower()

    def ach_hint(name, progress=False):
        if ach_earned(name):
            return None  # already have it: point only at new ones
        title = ach_title(name)
        if not title:
            return None
        ru = russian()
        word = ACHIEVE_WORD if ru else u"achievement"
        text = word + u": " + title
        if progress:
            text += u" (прогресс)" if ru else u" (progress)"
        return (text, ACH_COLOR)

    ach_cache = []

    def ach_objects():
        # Achievement lists with conditions, e.g. Desert Stalker's
        # SteamAchievement(name, title, description, condition).
        if not ach_cache:
            found = []
            for v in list(store_ns.values()):
                try:
                    if isinstance(v, (text_type, str)) or not hasattr(v, "__getitem__") or not v:
                        continue
                    first = v[0]
                    if isinstance(first, (text_type, str, int, float, list, tuple, dict)):
                        continue
                    if not hasattr(first, "condition"):
                        continue
                except Exception:
                    continue
                for a in v:
                    try:
                        found.append((a.condition, getattr(a, "title", None), getattr(a, "name", None)))
                    except Exception:
                        pass
            ach_cache.append(found)
        return ach_cache[0]

    def ach_walk(block, depth, seen, out, budget, env):
        # Achievements are often granted scenes after the choice, so follow
        # the branch further than for stats, but stop at the next menu.
        for node in block or ():
            if budget[0] <= 0:
                return True
            budget[0] -= 1
            if isinstance(node, ast.Python):
                for line in node.code.source.splitlines():
                    s = line.strip()
                    track(s, env)
                    ma = ACHIEVE.search(s)
                    if ma and not ACHIEVE_NOT.match(ma.group(1).split(".")[-1]):
                        h = ach_hint(ma.group(2), "progress" in ma.group(1).lower())
                        if h and h not in out:
                            out.append(h)
            elif isinstance(node, ast.If):
                sub = pick_branch(node.entries, env)
                if sub is not None and ach_walk(sub, depth, seen, out, budget, env):
                    return True
            elif isinstance(node, (ast.Menu, ast.Return)):
                return True
            elif isinstance(node, (ast.Jump, ast.Call)):
                target = node.target if isinstance(node, ast.Jump) else node.label
                if node.expression or not isinstance(target, (text_type, str)):
                    if isinstance(node, ast.Jump):
                        return True
                    continue
                if depth > 0 and target not in seen:
                    seen.add(target)
                    try:
                        sub = getattr(script.lookup(target), "block", None)
                    except Exception:
                        sub = None
                    if sub and ach_walk(sub, depth - 1, seen, out, budget, env) and isinstance(node, ast.Jump):
                        return True
                if isinstance(node, ast.Jump):
                    return True
        return False

    def ach_for(block):
        out = []
        env = {}
        try:
            ach_walk(block, 6, set(), out, [3000], env)
        except Exception:
            pass
        # Condition-based lists: the choice makes a locked achievement's
        # condition true.
        for cond, title, name in ach_objects():
            if not cond or (name and ach_earned(name)):
                continue
            try:
                code = renpy.python.py_compile(cond, "eval")
                if eval(code, store_ns, env) and not eval(code, store_ns, {}):
                    h = ach_hint(name or title)
                    if h and h not in out:
                        out.append(h)
            except Exception:
                pass
        return out

    def hints_for(node, idx, marks=True):
        # Not cached: the branch taken depends on the current game state.
        found = Found(marks)
        try:
            walk(node.items[idx][2], 2, set(), found, [400], {})
        except Exception:
            return []
        out = found.totals() + list(found)
        for h in ach_for(node.items[idx][2]):
            if not any(h[0] == o[0] for o in out):
                out.append(h)
        # Stat changes first, then flags and tags; the "remember" note only
        # when nothing more concrete was found.
        nums = [h for h in out if h[0][:1] in (u"+", MINUS)]
        # Achievements right after the numbers, so the 5-hint cap never drops them.
        low_colors = (LATER_COLOR, SUBMENU_COLOR, BRANCH_COLOR, EXIT_COLOR, LOOP_COLOR, DIALOG_COLOR)
        rest = [h for h in out if h not in nums and h[1] == ACH_COLOR]
        rest += [h for h in out if h not in nums and h[1] not in (ACH_COLOR,) + low_colors]
        later = [h for h in out if h[1] == LATER_COLOR and not nums][:1]
        subm = [h for h in out if h[1] == SUBMENU_COLOR and not nums and not rest and not later][:1]
        flow = [h for h in out if h[1] in (BRANCH_COLOR, EXIT_COLOR, LOOP_COLOR) and not nums and not rest and not later and not subm][:1]
        res = (nums + rest + later + subm + flow)[:5]
        if not res and not opt("pd_hints_neutral_off"):
            res = [(DIALOG_WORD, DIALOG_COLOR)]
        return res

    def opt(name, default=False):
        return bool(getattr(store.persistent, name, None)) if getattr(store.persistent, name, None) is not None else default

    def fmt(hints, locked=None):
        m = markup(hints, locked)
        return (u"  {size=-6}{font=DejaVuSans.ttf}" + m + u"{/font}{/size}") if m else u""

    def markup(hints, locked=None):
        if opt("pd_hints_compact"):
            hints = [h for h in hints if h[0][:1] in (u"+", MINUS) or h[0] in (DANGER, END_WORD, FIGHT_WORD, NEW_WORD, RNG_WORD)]
        if opt("pd_hints_bright"):
            swap = {GOOD: u"#3dff7a", BADC: u"#ff4d4d"}
            hints = [(t, swap.get(c, c)) for t, c in hints]
        if locked:
            hints = list(hints) + [(locked, u"#9a9a9a")]
        if not russian():
            en = {DANGER: u"danger", ACHIEVE_WORD: u"achievement", GOLD_WORD: u"gold", COIN_WORD: u"coins", CASH_WORD: u"money",
                  LEWD_WORD: u"scene", END_WORD: u"ending", LATER_WORD: u"remembered", AFFECTS_WORD: u"affects later",
                  DAILY_WORD: u"daily", SUBMENU_WORD: u"more choices", BRANCH_WORD: u"branch",
                  EXIT_WORD: u"ends scene", LOOP_WORD: u"returns to menu", DIALOG_WORD: u"dialogue only",
                  CHOSEN_WORD: u"chosen before", LOCK_WORD: u"needs", LOCK_ANY: u"locked", FIGHT_WORD: u"fight",
                  NEW_WORD: u"new", ITEM_WORD: u"item", RNG_WORD: u"RNG",
                  u"очк. навыка": u"skill points", u"макс. HP": u"max HP"}
            def to_en(t):
                if t in en:
                    return en[t]
                head, _, rest = t.partition(u" ")
                return head + u" " + en[rest] if rest in en else t
            hints = [(to_en(t), c) for t, c in hints]
        parts = [u"{color=%s}%s{/color}" % (c, t) for t, c in hints]
        return u"  ".join(parts)

    CHOSEN_WORD = u"выбирали"
    CHOSEN_COLOR = u"#8c8c8c"

    LOCK_REASONS = {
        "done": (u"уже было", u"already done"),
        "unlock": (u"ещё не открыто", u"not unlocked yet"),
        "later": (u"позже по сюжету", u"later in the story"),
        "passed": (u"этот момент прошёл", u"this moment has passed"),
        "time": (u"в другое время", u"at another time"),
        "setting": (u"включается в настройках игры", u"turn it on in the game settings"),
        "quest": (u"нужен активный квест", u"needs an active quest"),
        "item": (u"нужен предмет", u"needs an item"),
        "have": (u"уже есть", u"already have"),
    }
    INV_COUNT = re.compile(r'^([A-Za-z_][\w\.]*)\.count\(\s*([A-Za-z_][\w\.]*)\s*\)(?:\s*(>=|>|==|!=|<=|<)\s*(\d+))?$')
    IN_INV = re.compile(r'^([A-Za-z_][\w\.]*)\s+(not\s+in|in)\s+([A-Za-z_][\w\.]*)$')
    HAS_ITEM = re.compile(r'^(?:[A-Za-z_][\w\.]*\.)?has_item\(\s*([A-Za-z_][\w\.]*)\s*\)$')
    PROGRESS_NAME = re.compile(r'mission|quest|kontrakt|contract|stage|chapter|progress|story|plot|episode', re.I)
    NUM_ATOM = re.compile(r'^([A-Za-z_][\w\.]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$')
    KEYED_ATOM = re.compile(r'^([A-Za-z_][\w\.]*)\[\s*["\']([^"\']+)["\']\s*\]\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)$')
    CHAIN_ATOM = re.compile(r'^(-?\d+(?:\.\d+)?)\s*(<=|<)\s*([A-Za-z_][\w\.]*)\s*(<=|<)\s*(-?\d+(?:\.\d+)?)$')
    STR_ATOM = re.compile(r'^([A-Za-z_][\w\.]*)\s*(==|!=)\s*["\']([^"\']+)["\']$')
    FLAG_ON = re.compile(r'^([A-Za-z_][\w\.]*)(?:\s*(?:==|is)\s*True)?$')
    FLAG_OFF = re.compile(r'^(?:not\s+([A-Za-z_][\w\.]*)|([A-Za-z_][\w\.]*)\s*(?:==|is)\s*(?:False|None))$')
    QUEST_ON = re.compile(r'\.(?:is_)?(?:active|started)(?:\(\))?(?:\s*(?:==|is)\s*True)?$', re.I)
    VAR_ATOM = re.compile(r'^([A-Za-z_][\w\.]*)\s*(>=|<=|==|!=|>|<)\s*(?!True$|False$|None$)([A-Za-z_][\w\.]*)$')
    IN_ATOM = re.compile(r'^([A-Za-z_][\w\.]*)\s+in\s+[\(\[]\s*(-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*)\s*,?\s*[\)\]]$')
    TIME_NAME = re.compile(r'time|day_?night|hour|week_?day|^days?$|period', re.I)
    ITEM_NAME = re.compile(r'inventory|has_item|\bitems?\b|backpack', re.I)

    def balanced(s):
        depth = 0
        for ch in s:
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
                if depth < 0:
                    return False
        return depth == 0

    def split_and(cond):
        s = cond.strip()
        while s.startswith("(") and s.endswith(")") and balanced(s[1:-1]):
            s = s[1:-1].strip()
        parts, buf, depth, i = [], [], 0, 0
        while i < len(s):
            ch = s[i]
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            if depth == 0 and s.startswith(" or ", i):
                return None
            if depth == 0 and s.startswith(" and ", i):
                parts.append(u"".join(buf))
                buf = []
                i += 5
                continue
            buf.append(ch)
            i += 1
        parts.append(u"".join(buf))
        if len(parts) == 1:
            one = parts[0].strip()
            mc = CHAIN_ATOM.match(one)
            if mc:
                lo, op1, var, op2, hi = mc.groups()
                inv = {"<=": ">=", "<": ">"}[op1]
                return [u"%s %s %s" % (var, inv, lo), u"%s %s %s" % (var, op2, hi)]
            return [one]
        out = []
        for p in parts:
            sub = split_and(p)
            out.extend(sub if sub is not None else [p.strip()])
        return out

    def atom_ok(atom):
        try:
            return bool(eval(renpy.python.py_compile(atom, "eval"), store_ns))
        except Exception:
            return None

    def readable_stat(leaf):
        return not (SKIP_NAME.search(leaf) or re.search(r'idx|page|stage|step|flag|state', leaf, re.I))

    def item_need(var, need, have, ru):
        name = item_name(var) or (u"предмет" if ru else u"item")
        if need <= 1:
            return name
        return u"%s ×%d (%s %d)" % (name, need, u"есть" if ru else u"have", have)

    def inventory_like(name, val):
        return bool(ITEM_NAME.search(name)) or isinstance(val, (list, tuple, set)) or hasattr(val, "count")

    def item_reason(atom, ru):
        mc = INV_COUNT.match(atom)
        if mc:
            holder = resolve(mc.group(1))[2]
            obj = resolve(mc.group(2))[2]
            if not inventory_like(mc.group(1), holder):
                return None
            try:
                have = int(holder.count(obj))
            except Exception:
                return None
            op, num = mc.group(3), int(mc.group(4) or 0)
            if op is None or op in (">=", ">", "!=") and num == 0:
                return ("item_need", item_need(mc.group(2), 1, have, ru)) if have < 1 else (None, None)
            if op in (">=", ">"):
                need = num + (1 if op == ">" else 0)
                return ("item_need", item_need(mc.group(2), need, have, ru)) if have < need else (None, None)
            if op in ("==", "<=", "<") and num == 0 or op == "<" and num == 1:
                return ("have", None) if have > 0 else (None, None)
            if op == "==" and have < num:
                return ("item_need", item_need(mc.group(2), num, have, ru))
            return (None, None)
        mi = IN_INV.match(atom)
        if mi:
            box = resolve(mi.group(3))[2]
            if not ITEM_NAME.search(mi.group(3)) or not hasattr(box, "__contains__"):
                return None
            try:
                inside = resolve(mi.group(1))[2] in box
            except Exception:
                return None
            if mi.group(2) == "in":
                return ("item_need", item_need(mi.group(1), 1, 0, ru)) if not inside else (None, None)
            return ("have", None) if inside else (None, None)
        mh = HAS_ITEM.match(atom)
        if mh:
            return ("item_need", item_need(mh.group(1), 1, 0, ru))
        return None

    def lock_reason(atom, ru):
        if "persistent." in atom:
            return "setting", None
        found = item_reason(atom, ru)
        if found is not None:
            return found
        if QUEST_ON.search(atom):
            return "quest", None
        if FLAG_OFF.match(atom):
            return "done", None
        if FLAG_ON.match(atom):
            return "unlock", None
        mi = IN_ATOM.match(atom)
        if mi:
            now = stat_value(mi.group(1))
            vals = [float(v) for v in mi.group(2).split(",")]
            if now is None or TIME_NAME.search(mi.group(1).split(".")[-1]):
                return ("time", None) if TIME_NAME.search(mi.group(1).split(".")[-1]) else (None, None)
            if now < min(vals):
                return "later", None
            if now > max(vals):
                return "passed", None
            return None, None
        mk = KEYED_ATOM.match(atom)
        if mk:
            box_name, key, op, num = mk.groups()
            box = resolve(box_name)[2]
            now = None
            if isinstance(box, dict):
                v = box.get(key)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    now = v
            if readable_stat(key):
                have = u"" if now is None else (u" (сейчас %s)" if ru else u" (now %s)") % fmt_num(now)
                return "stat", u"%s %s %s%s" % (pretty(key), COND_OPS[op], num, have)
            return None, None
        ms = STR_ATOM.match(atom)
        if ms:
            leaf = ms.group(1).split(".")[-1]
            if TIME_NAME.search(leaf):
                return "time", None
            return None, None
        m = NUM_ATOM.match(atom) or VAR_ATOM.match(atom)
        if m:
            name, op, num = m.group(1), m.group(2), m.group(3)
            if not NUM_ANY.match(num):
                rhs = stat_value(num)
                if rhs is None:
                    return None, None
                num = fmt_num(rhs)
            leaf = name.split(".")[-1]
            need = float(num)
            now = stat_value(name)
            if TIME_NAME.search(leaf):
                return "time", None
            readable = readable_stat(leaf)
            boolish = now is None or now in (0, 1)
            if boolish and (not readable or (op in ("==", "!=") and need in (0, 1))):
                if need == 0 and op in ("==", "<="):
                    return "done", None
                if (need == 0 and op in (">", "!=")) or (need == 1 and op in ("==", ">=")):
                    return "unlock", None
            if readable:
                have = u"" if now is None else (u" (сейчас %s)" if ru else u" (now %s)") % fmt_num(now)
                what = money_label(name) if WALLET.match(leaf) else pretty(leaf)
                return "stat", u"%s %s %s%s" % (what, COND_OPS[op], num, have)
            if now is None:
                return None, None
            if now < need and op in (">=", ">", "=="):
                return "later", None
            if now > need and op in ("<=", "<", "=="):
                return "passed", None
            return None, None
        if ITEM_NAME.search(atom):
            return "item", None
        return None, None

    def split_or(cond):
        s = cond.strip()
        while s.startswith("(") and s.endswith(")") and balanced(s[1:-1]):
            s = s[1:-1].strip()
        parts, buf, depth, i = [], [], 0, 0
        while i < len(s):
            ch = s[i]
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth -= 1
            if depth == 0 and s.startswith(" or ", i):
                parts.append(u"".join(buf).strip())
                buf = []
                i += 4
                continue
            buf.append(ch)
            i += 1
        parts.append(u"".join(buf).strip())
        return parts if len(parts) > 1 else None

    def lock_text(cond):
        return lock_info(cond)[0]

    def lock_info(cond):
        # "anna_rel >= 5 and money > 100" -> "нужно: Анна ≥ 5, деньги > 100"
        ru = russian()
        atoms = split_and(cond or u"")
        if atoms is None:
            or_parts = split_or(cond or u"")
            if or_parts:
                or_stats, or_reasons, or_items = [], [], []
                for br in or_parts:
                    if atom_ok(br) is True:
                        continue
                    sub_atoms = split_and(br) or [br]
                    for sa in sub_atoms:
                        if atom_ok(sa) is True:
                            continue
                        k, tx = lock_reason(sa, ru)
                        if k == "stat" and tx not in or_stats and len(or_stats) < 2:
                            or_stats.append(tx)
                        elif k == "item_need" and tx not in or_items and len(or_items) < 2:
                            or_items.append(tx)
                        elif k and k not in or_reasons:
                            or_reasons.append(k)
                        break
                if or_stats:
                    return (LOCK_WORD if ru else u"needs") + u": " + (u" или " if ru else u" or ").join(or_stats), False
                if or_items:
                    return (LOCK_WORD if ru else u"needs") + u": " + (u" или " if ru else u" or ").join(or_items), False
                if or_reasons:
                    return LOCK_REASONS[or_reasons[0]][0 if ru else 1], False
            parts = []
            for name, op, num in COND_CMP.findall(cond or ""):
                leaf = name.split(".")[-1]
                if not readable_stat(leaf):
                    continue
                now = stat_value(name)
                if now is not None and COND_TEST[op](now, int(num)):
                    continue
                have = u"" if now is None else (u" (сейчас %s)" if ru else u" (now %s)") % fmt_num(now)
                parts.append(u"%s %s %s%s" % (pretty(leaf), COND_OPS[op], num, have))
                if len(parts) == 2:
                    break
            if not parts:
                return LOCK_ANY if ru else u"locked", False
            return (LOCK_WORD if ru else u"needs") + u": " + (u" или " if ru else u" or ").join(parts), False
        needs, reasons, items = [], [], []
        gone = False
        for atom in atoms:
            if atom_ok(atom) is True:
                continue
            kind, text = lock_reason(atom, ru)
            if kind == "passed" and PROGRESS_NAME.search(atom):
                gone = True
            if kind == "stat":
                if len(needs) < 2:
                    needs.append(text)
            elif kind == "item_need":
                if len(items) < 2:
                    items.append(text)
            elif kind and kind not in reasons:
                reasons.append(kind)
        if needs:
            return (LOCK_WORD if ru else u"needs") + u": " + u", ".join(needs), gone
        if items:
            reasons = [r for r in reasons if r not in ("item", "have")]
        if reasons:
            return LOCK_REASONS[reasons[0]][0 if ru else 1], gone
        if items:
            return (LOCK_WORD if ru else u"needs") + u": " + u", ".join(items), gone
        return LOCK_ANY if ru else u"locked", gone

    game_disabled = [bool(getattr(config, "menu_include_disabled", False))]

    def was_chosen(value):
        try:
            return bool(value.get_chosen())
        except Exception:
            return False

    def choice_cond(node, idx):
        parts = []
        raw = node.items[idx][1]
        if raw and raw != "True":
            parts.append(raw)
        iargs = getattr(node, "item_arguments", None)
        if iargs and idx < len(iargs) and iargs[idx]:
            for kw, expr in getattr(iargs[idx], "arguments", ()) or ():
                if kw == "sensitive" and expr and expr != "True":
                    parts.append(expr)
        return u" and ".join(u"(%s)" % p for p in parts) if len(parts) > 1 else (parts[0] if parts else u"True")

    def sync_menu_disabled():
        if hasattr(config, "menu_include_disabled") and not game_disabled[0]:
            show_locked = not opt("pd_hints_locked_off") or opt("pd_hints_unlock_all")
            config.menu_include_disabled = show_locked and not opt("pd_choice_hints_off")

    def hint_items(items, notes):
        show_locked = not opt("pd_hints_locked_off") or opt("pd_hints_unlock_all")
        sync_menu_disabled()
        if opt("pd_choice_hints_off"):
            return items
        here = renpy.game.context().current
        node = script.lookup(here)
        if not isinstance(node, ast.Menu):
            return items
        fresh = {}
        if not opt("pd_where_off"):
            for label, value in items:
                idx = getattr(value, "value", value)
                if label and isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < len(node.items) and getattr(value, "sensitive", True) is not False:
                    fresh[idx] = bool(option_new(node, idx))
            if all(fresh.values()):
                fresh = {}
        staged = []
        for label, value in items:
            idx = getattr(value, "value", value)
            valid = isinstance(idx, int) and not isinstance(idx, bool)
            kw_sens = (getattr(value, "kwargs", None) or {}).get("sensitive", True)
            insensitive = getattr(value, "sensitive", True) is False or kw_sens is False
            if insensitive and not show_locked:
                continue
            if label and valid and 0 <= idx < len(node.items):
                locked = None
                if insensitive:
                    locked, gone = lock_info(choice_cond(node, idx))
                    if gone and not game_disabled[0] and not opt("pd_hints_passed_show") and not opt("pd_hints_unlock_all"):
                        continue
                    if opt("pd_hints_unlock_all"):
                        try:
                            value.sensitive = True
                            if isinstance(getattr(value, "kwargs", None), dict) and "sensitive" in value.kwargs:
                                value.kwargs["sensitive"] = True
                        except Exception:
                            pass
                h = hints_for(node, idx, locked is None)
                # Translate first: Ren'Py looks the caption up by its exact
                # source text, so an appended hint would otherwise drop the
                # game back to its original language.
                caption = label
                translate = getattr(renpy, "translate_string", None)
                if translate is not None:
                    try:
                        caption = translate(label)
                    except Exception:
                        pass
                notes[idx] = (here, caption, h)
                staged.append((True, idx, caption, h, locked, value))
            else:
                staged.append((False, None, label, None, None, value))
        with_h = [e for e in staged if e[0]]
        drop_subm = len(with_h) > 1 and all(e[3] and all(x[0] == SUBMENU_WORD for x in e[3]) for e in with_h)
        new = []
        for is_opt, idx, caption, h, locked, value in staged:
            if is_opt:
                shown = [x for x in h if not (drop_subm and x[0] == SUBMENU_WORD)]
                if fresh.get(idx) and not was_chosen(value):
                    shown.insert(0, (NEW_WORD, NEW_COLOR))
                if not opt("pd_chosen_off") and was_chosen(value):
                    shown.append((CHOSEN_WORD, CHOSEN_COLOR))
                label = caption + fmt(shown, locked) if (shown or locked) else caption
            else:
                label = caption
            new.append((label, value))
        return new

    JOURNAL = []

    def log_choice(rv, notes, rolled):
        if rv not in notes:
            return
        here, caption, h = notes[rv]
        try:
            caption = renpy.substitute(caption)
        except Exception:
            pass
        if rolled:
            for i, row in enumerate(JOURNAL):
                if row[0][0] == here:
                    del JOURNAL[:i]
                    if JOURNAL[0][3] > 1:
                        JOURNAL[0][3] -= 1
                    else:
                        del JOURNAL[0]
                    break
        meaningful = [x for x in h if x[0] != DIALOG_WORD]
        line = markup(meaningful) if meaningful else u""
        key = (here, rv)
        if JOURNAL and JOURNAL[0][0] == key:
            JOURNAL[0][3] += 1
            return
        JOURNAL.insert(0, [key, caption, line, 1])
        del JOURNAL[60:]

    def journal_rows():
        return [(caption, line, n) for key, caption, line, n in JOURNAL]

    IN_MENU = [0]

    try:
        _Timer = renpy.display.behavior.Timer
        _orig_timer_render = _Timer.render
        _orig_timer_event = _Timer.event
        def _pd_timer_render(self, width, height, st, at):
            if IN_MENU[0] > 0 and opt("pd_hints_no_timer"):
                return renpy.Render(0, 0)
            return _orig_timer_render(self, width, height, st, at)
        def _pd_timer_event(self, ev, x, y, st):
            if IN_MENU[0] > 0 and opt("pd_hints_no_timer"):
                return None
            return _orig_timer_event(self, ev, x, y, st)
        _Timer.render = _pd_timer_render
        _Timer.event = _pd_timer_event
    except Exception:
        pass

    def hinted(fn, name):
        def run(items, *args, **kwargs):
            notes = {}
            try:
                items = hint_items(items, notes)
            except Exception:
                pass
            if opt("pd_hints_no_timer"):
                for tk in ("timeout", "time", "timer"):
                    kwargs.pop(tk, None)
            try:
                rolled = bool(renpy.in_rollback())
            except Exception:
                rolled = False
            IN_MENU[0] += 1
            try:
                rv = fn(items, *args, **kwargs)
            finally:
                IN_MENU[0] = max(0, IN_MENU[0] - 1)
            try:
                log_choice(rv, notes, rolled)
            except Exception:
                pass
            return rv
        try:
            run.__qualname__ = name
        except Exception:
            pass
        try:
            run.__name__ = name
        except Exception:
            try:
                run.__name__ = name.encode("ascii")
            except Exception:
                pass
        return run

    store.menu = hinted(store.menu, "menu")
    if callable(getattr(store, "nvl_menu", None)):
        store.nvl_menu = hinted(store.nvl_menu, "nvl_menu")
    store._pd_choice_hints_for = hints_for
    sync_menu_disabled()

    THRESH = {}
    THRESH_READY = []

    LOWER_MARKS = set()

    def thresholds():
        if THRESH_READY:
            return THRESH
        THRESH_READY.append(True)
        conds = []
        try:
            for node in script.all_stmts:
                if isinstance(node, ast.If):
                    conds.extend(c for c, _b in node.entries if c and c != "True")
                elif isinstance(node, ast.Menu):
                    conds.extend(item[1] for item in node.items if item[1] and item[1] != "True")
        except Exception:
            pass
        found = {}
        for cond in conds:
            for name, op, num in COND_CMP.findall(cond):
                if op in ("==", "!=") or SKIP_NAME.search(name.split(".")[-1]):
                    continue
                n = int(num)
                upper = op in (">", "<=")
                mark = n + 1 if upper else n
                found.setdefault(name, set()).add(mark)
                if not upper:
                    LOWER_MARKS.add((name, mark))
        for name, marks in found.items():
            THRESH[name] = sorted(marks)
        return THRESH

    def stat_value(name):
        val = resolve(name)[2]
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            return None
        return val

    def crossed(var, total):
        if not var:
            return u""
        marks = thresholds().get(var)
        cur = stat_value(var) if marks else None
        if cur is None:
            return u""
        new = cur + total
        ru = russian()
        if total > 0:
            hit = [t for t in marks if cur < t <= new]
            if hit:
                return (u" (порог %s)" if ru else u" (threshold %s)") % fmt_num(max(hit))
        else:
            hit = [t for t in marks if new < t <= cur]
            if hit:
                t = min(hit)
                if (var, t) in LOWER_MARKS or t != int(t):
                    return (u" (ниже %s)" if ru else u" (below %s)") % fmt_num(t)
                return u" (≤ %s)" % fmt_num(t - 1)
        return u""

    def next_mark(name, val):
        for t in thresholds().get(name, ()):
            if t > val:
                return t
        return None

    # ── Stats panel ──────────────────────────────────────────────────────
    # The variables the story changes most often in choices, with their
    # current values: relationship meters, morality, money and the like.
    stat_names = []

    PANEL_SKIP = re.compile(r'idx|page|level|size|clothes|hit|win|fail|minigame|slider|button|buton|log|reduction|score|cups?', re.I)

    def collect_stats():
        # Only what choices change: walk each option's own block (and the
        # branches inside it), not minigames or UI code elsewhere.
        counts = {}
        call_keys = {}

        def scan(block, depth):
            for node in block or ():
                if isinstance(node, ast.Python):
                    for line in node.code.source.splitlines():
                        mc = CALL_DELTA.search(line)
                        if mc and CALL_VERB.search(mc.group(1)):
                            call_keys[mc.group(2)] = call_keys.get(mc.group(2), 0) + 1
                        m = DELTA.match(line) or SELF.match(line)
                        if not m or "." in m.group(1) or SKIP_NAME.search(m.group(1)):
                            continue
                        if PANEL_SKIP.search(m.group(1)):
                            continue
                        if not NUM.match(m.group(3).split("#")[0].strip()):
                            continue
                        counts[m.group(1)] = counts.get(m.group(1), 0) + 1
                elif isinstance(node, ast.If) and depth < 3:
                    for cond, sub in node.entries:
                        scan(sub, depth + 1)

        try:
            for node in script.all_stmts:
                if isinstance(node, ast.Menu):
                    for item in node.items:
                        scan(item[2], 0)
        except Exception:
            pass
        ranked = sorted(counts, key=lambda n: -counts[n])
        del stat_names[:]
        stat_names.extend(ranked)
        # rel_add("kelly", 1) keeps values in a dict: find the store dict whose
        # keys are those names and show its entries.
        if call_keys:
            for var, val in list(store_ns.items()):
                if var.startswith("_"):
                    continue
                try:
                    if isinstance(val, type) or not hasattr(val, "keys"):
                        continue
                    hit = sum(1 for k in call_keys if k in val) * 2 >= len(call_keys)
                except Exception:
                    continue
                if hit:
                    stat_names.extend(u"%s[%s]" % (var, k) for k in sorted(call_keys, key=lambda k: -call_keys[k]))
                    break

    def stats_rows():
        if not stat_names:
            collect_stats()
        rows = []
        for name in stat_names:
            nxt = None
            if MONEY_NAME.search(name.split(".")[-1].split("[")[-1].rstrip("]")):
                continue
            if "[" in name:
                var, key = name[:-1].split("[", 1)
                val = (store_ns.get(var) or {}).get(key)
                name = key
            else:
                val = store_ns.get(name)
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    nxt = next_mark(name, val)
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                continue
            rows.append((pretty(name), fmt_num(val), None if nxt is None else fmt_num(nxt)))
            if len(rows) >= 14:
                break
        rows.sort(key=lambda r: r[0].lower())
        return rows

    def ui_text(ru, en):
        return ru if russian() else en

    def save_pers():
        try:
            renpy.save_persistent()
        except Exception:
            pass

    def toggle(name):
        setattr(store.persistent, name, not opt(name))
        sync_menu_disabled()
        save_pers()
        renpy.restart_interaction()

    # ── Cheats ───────────────────────────────────────────────────────────
    # Everything numeric the story changes: the choice stats first, then
    # the rest of the script's counters (pc.gold, skill_points, ...).
    cheat_names = []
    CHEAT_WORTH = re.compile(r'money|gold|cash|coin|dollar|hp|health|skill|point|exp|xp|level|energy|stamina|love|lust|corrupt|trust|affection|relation|karma|moral|personality|alignment|valor|fame|rep', re.I)

    def resolve(name):
        # "pc.gold" / "rel[kelly]" / "money" -> (holder, key, value)
        try:
            if "[" in name:
                var, key = name[:-1].split("[", 1)
                d = store_ns.get(var)
                return d, key, d.get(key)
            parts = name.split(".")
            holder = store
            for p in parts[:-1]:
                holder = getattr(holder, p)
            return holder, parts[-1], getattr(holder, parts[-1])
        except Exception:
            return None, None, None

    GENERIC_NAME = re.compile(r'^(value|values|val|index|idx|total|count|result|res|tmp|temp|num|number|item|items|data|ret|rv|retry|message|msg|text|col|row|pos|step|steps|shots|tries|attempts|timer|delay|speed)$', re.I)

    def collect_cheats():
        if not stat_names:
            collect_stats()
        names = list(stat_names)
        counts = {}
        try:
            for node in script.all_stmts:
                if not isinstance(node, ast.Python):
                    continue
                for line in node.code.source.splitlines():
                    m = DELTA.match(line) or SELF.match(line)
                    if not m:
                        continue
                    n = m.group(1)
                    leaf = n.split(".")[-1]
                    if SKIP_NAME.search(leaf) or PANEL_SKIP.search(leaf) or n.count(".") > 1:
                        continue
                    counts[n] = counts.get(n, 0) + 1
        except Exception:
            pass
        declared = set()
        try:
            for node in script.all_stmts:
                if isinstance(node, (ast.Default, ast.Define)):
                    declared.add(getattr(node, "varname", None))
        except Exception:
            pass
        for n in sorted(counts, key=lambda k: -counts[k]):
            root = n.split(".")[0].split("[")[0]
            if n not in names and root in declared and not GENERIC_NAME.match(n.split(".")[-1]) and (CHEAT_WORTH.search(n) or counts[n] >= 3):
                names.append(n)
        cheat_names.extend(n for n in names[:40] if n.split(".")[0].split("[")[0] in declared or n in stat_names)

    def cheat_rows():
        if not cheat_names:
            collect_cheats()
        rows = []
        for name in cheat_names:
            if MONEY_NAME.search(name.split(".")[-1]):
                continue
            holder, key, val = resolve(name)
            if holder is None or isinstance(val, bool) or not isinstance(val, (int, float)):
                continue
            leaf = key if "[" in name else name.split(".")[-1]
            nxt = None if "[" in name else next_mark(name, val)
            rows.append((name, pretty(leaf), fmt_num(val), nxt))
        # Same label twice (pc.hp and pc.max_hp both read "HP"): add the variable.
        seen = {}
        for row in rows:
            seen[row[1]] = seen.get(row[1], 0) + 1
        out_rows = [(n, l + (u" (%s)" % n if seen[l] > 1 else u""), v, None if t is None else fmt_num(t), t, was_text(n))
                    for n, l, v, t in rows]
        out_rows.sort(key=lambda r: r[1].lower())
        return out_rows

    MONEY_NAME = re.compile(r"^(money|cash|gold|coins?|dollars?|credits?|funds|wallet)$|_(money|cash|gold|coins)$|^(money|cash|gold)_", re.I)
    WALLET = re.compile(r'^(?:(?:mc|player|pc|hero|my|main|total|current|your|p)_)?(money|cash|gold|coins?|dollars?|credits?|funds|wallet)$', re.I)
    money_names = []

    def collect_money():
        counts = {}
        try:
            for node in script.all_stmts:
                if not isinstance(node, ast.Python):
                    continue
                for line in node.code.source.splitlines():
                    m = DELTA.match(line) or SELF.match(line) or ASSIGN_ANY.match(line)
                    if not m:
                        continue
                    n = m.group(1)
                    if n.startswith("store."):
                        n = n[6:]
                    if n.startswith("self.") or n.count(".") > 1 or not WALLET.match(n.split(".")[-1]):
                        continue
                    counts[n] = counts.get(n, 0) + 1
        except Exception:
            pass
        for name in list(store_ns.keys()):
            if isinstance(name, (text_type, str)) and not name.startswith("_") and WALLET.match(name):
                counts.setdefault(name, 0)
        ranked = sorted(counts, key=lambda n: (-counts[n], len(n), n))
        money_names.append(True)
        money_names.extend(ranked)

    def money_label(name):
        leaf = name.split(".")[-1].lower()
        if "gold" in leaf:
            return ui_text(u"Золото", u"Gold")
        if "coin" in leaf:
            return ui_text(u"Монеты", u"Coins")
        if "credit" in leaf:
            return ui_text(u"Кредиты", u"Credits")
        return ui_text(u"Деньги", u"Money")

    def money_rows():
        if not money_names:
            collect_money()
        rows = []
        for name in money_names[1:]:
            holder, key, val = resolve(name)
            if holder is None or isinstance(val, bool) or not isinstance(val, (int, float)):
                continue
            rows.append((name, money_label(name), (u"%d" % val) if float(val).is_integer() else (u"%.2f" % val), was_text(name)))
            if len(rows) == 3:
                break
        seen = {}
        for row in rows:
            seen[row[1]] = seen.get(row[1], 0) + 1
        return [(n, l + (u" (%s)" % n if seen[l] > 1 else u""), v, w) for n, l, v, w in rows]

    CHEAT_ORIG = {}
    FROZEN = {}
    CHEAT_UI = {"q": u""}

    _BaseInput = getattr(store, "InputValue", object)
    class CheatSearchInput(_BaseInput):
        def __init__(self):
            self.editable = True
            self.default = False
        def get_text(self):
            return CHEAT_UI["q"]
        def set_text(self, s):
            CHEAT_UI["q"] = s
            renpy.restart_interaction()
        def enter(self):
            renpy.run(self.Disable())
            raise renpy.IgnoreEvent()

    CHEAT_SEARCH_INPUT = CheatSearchInput()

    def cheat_query():
        return CHEAT_UI["q"]

    def cheat_clear_q():
        CHEAT_UI["q"] = u""
        renpy.restart_interaction()

    def set_resolved(holder, key, val):
        if hasattr(holder, "keys") and not isinstance(holder, type):
            holder[key] = val
        else:
            setattr(holder, key, val)

    def apply_frozen():
        if not FROZEN:
            return
        for name, val in list(FROZEN.items()):
            holder, key, cur = resolve(name)
            if holder is not None and cur != val:
                try:
                    set_resolved(holder, key, val)
                except Exception:
                    pass

    try:
        saved_frz = getattr(store.persistent, "pd_frozen", None)
        if isinstance(saved_frz, dict):
            FROZEN.update(saved_frz)
    except Exception:
        pass
    if opt("pd_cheat_console"):
        config.console = True

    try:
        config.interact_callbacks.append(apply_frozen)
    except Exception:
        pass

    def save_frozen():
        try:
            store.persistent.pd_frozen = dict(FROZEN)
        except Exception:
            pass
        save_pers()

    def cheat_freeze(name):
        if name in FROZEN:
            del FROZEN[name]
        else:
            holder, key, val = resolve(name)
            if holder is not None and isinstance(val, (int, float, bool)):
                FROZEN[name] = val
        save_frozen()
        renpy.restart_interaction()

    def cheat_frozen(name):
        return name in FROZEN

    def cheat_toggle_bool(name):
        holder, key, val = resolve(name)
        if holder is None or not isinstance(val, bool):
            return
        CHEAT_ORIG.setdefault(name, val)
        nv = not val
        set_resolved(holder, key, nv)
        if name in FROZEN:
            FROZEN[name] = nv
            save_frozen()
        renpy.restart_interaction()

    def cheat_search_rows(query):
        q = (query or u"").strip().lower()
        if len(q) < 2:
            return []
        nums, bools = [], []
        for name, val in sorted(store_ns.items()):
            if not isinstance(name, (text_type, str)) or name.startswith("_"):
                continue
            low = name.lower()
            if isinstance(val, bool):
                if q in low:
                    bools.append((name, name, val, was_text(name)))
            elif isinstance(val, (int, float)):
                if q in low or q in pretty(name).lower():
                    nums.append((name, name, fmt_num(val), was_text(name)))
            elif isinstance(val, dict) and len(val) <= 80:
                for k, dv in val.items():
                    if not isinstance(k, (text_type, str)):
                        continue
                    full = u"%s[%s]" % (name, k)
                    if q in full.lower():
                        if isinstance(dv, bool):
                            bools.append((full, full, dv, was_text(full)))
                        elif isinstance(dv, (int, float)):
                            nums.append((full, full, fmt_num(dv), was_text(full)))
            if len(nums) + len(bools) >= 40:
                break
        return [(u"num", r) for r in nums[:25]] + [(u"bool", r) for r in bools[:25]]

    def was_text(name):
        if name not in CHEAT_ORIG:
            return None
        cur = resolve(name)[2]
        if cur == CHEAT_ORIG[name]:
            return None
        v = CHEAT_ORIG[name]
        return (u"True" if v else u"False") if isinstance(v, bool) else fmt_num(v)

    def cheat_add(name, delta):
        holder, key, val = resolve(name)
        if holder is None or isinstance(val, bool) or not isinstance(val, (int, float)):
            return
        CHEAT_ORIG.setdefault(name, val)
        nv = val + delta
        set_resolved(holder, key, nv)
        if name in FROZEN:
            FROZEN[name] = nv
            save_frozen()
        renpy.restart_interaction()

    def cheat_set(name, target):
        holder, key, val = resolve(name)
        if holder is None or isinstance(val, bool) or not isinstance(val, (int, float)):
            return
        cheat_add(name, target - val)

    def cheat_undo():
        FROZEN.clear()
        save_frozen()
        for name, val in list(CHEAT_ORIG.items()):
            holder, key, cur = resolve(name)
            if holder is None:
                continue
            set_resolved(holder, key, val)
        CHEAT_ORIG.clear()
        renpy.notify(ui_text(u"Значения возвращены", u"Values restored"))
        renpy.restart_interaction()

    def cheat_changed():
        return sum(1 for name in CHEAT_ORIG if was_text(name) is not None)

    try:
        config.after_load_callbacks.append(CHEAT_ORIG.clear)
    except Exception:
        pass

    def cheat_console():
        on = not bool(getattr(config, "console", False))
        config.console = on
        setattr(store.persistent, "pd_cheat_console", on)
        save_pers()
        if on:
            renpy.notify(ui_text(u"Консоль включена: Shift+O", u"Console on: Shift+O"))
        else:
            renpy.notify(ui_text(u"Консоль выключена", u"Console off"))
        renpy.restart_interaction()

    def cheat_skip():
        _preferences.skip_unseen = not _preferences.skip_unseen
        save_pers()
        if _preferences.skip_unseen:
            renpy.notify(ui_text(u"Пропуск непрочитанного включён (Tab / Ctrl)", u"Skip unseen text on (Tab / Ctrl)"))
        else:
            renpy.notify(ui_text(u"Пропуск только прочитанного", u"Skip seen text only"))
        renpy.restart_interaction()

    def cheat_gallery():
        # Galleries and replay rooms check "image seen" and "label seen".
        n = 0
        try:
            for img in renpy.list_images():
                renpy.mark_image_seen(img)
                n += 1
        except Exception:
            pass
        try:
            mark_lbl = getattr(renpy, "mark_label_seen", None)
            seen = renpy.game.persistent._seen_ever
            for name in list(script.namemap.keys()):
                if isinstance(name, (text_type, str)) and not name.startswith("_"):
                    if mark_lbl is not None:
                        mark_lbl(name)
                    else:
                        seen[name] = True
        except Exception:
            pass
        try:
            mark_aud = getattr(renpy, "mark_audio_seen", None)
            if mark_aud is not None:
                for fn in renpy.list_files():
                    if fn.lower().endswith((".ogg", ".mp3", ".opus", ".wav", ".flac")):
                        mark_aud(fn)
        except Exception:
            pass
        renpy.save_persistent()
        renpy.notify(ui_text(u"Галерея и повторы сцен открыты", u"Gallery and replays unlocked"))

    SCREEN_CALL = re.compile(r'\b(call|show)\s+screen\s+(\w+)|renpy\.(call|show)_screen\(\s*["\'](\w+)')
    SCREEN_JUMP = re.compile(r'\b(?:Jump|Call)\(\s*["\']([\w\.]+)["\']')
    STR_CAP = re.compile(r'^\s*(?:_+\s*\(\s*)?[uU]?(["\']).*\1\s*\)?\s*$')
    BACK_CAP = re.compile(u'^(назад|обратно|вернуться|выйти|выход|уйти|back|go back|return|exit|leave)(?:$|\\W)', re.I | re.U)
    NAV = {}
    LAST_HUB = [None]

    def screen_called(block, depth):
        for node in block or ():
            src = None
            if isinstance(node, ast.UserStatement):
                src = getattr(node, "line", None)
            elif isinstance(node, ast.Python):
                src = getattr(node.code, "source", None)
            if isinstance(src, (text_type, str)):
                m = SCREEN_CALL.search(src)
                if m:
                    return (m.group(2) or m.group(4)), (m.group(1) or m.group(3)) == "call"
            if isinstance(node, ast.If) and depth < 4:
                for _c, sub in node.entries:
                    found = screen_called(sub, depth + 1)
                    if found:
                        return found
        return None

    def parse_if_action(act_s):
        idx = act_s.find("If(")
        if idx < 0:
            return None
        if idx > 0 and (act_s[idx - 1].isalnum() or act_s[idx - 1] == "_"):
            return None
        pos = idx + 3
        parts, buf, depth, quote = [], [], 0, None
        while pos < len(act_s):
            ch = act_s[pos]
            if quote:
                buf.append(ch)
                if ch == "\\" and pos + 1 < len(act_s):
                    pos += 1
                    buf.append(act_s[pos])
                elif ch == quote:
                    quote = None
            elif ch in ("'", '"'):
                quote = ch
                buf.append(ch)
            elif ch in "([{":
                depth += 1
                buf.append(ch)
            elif ch in ")]}":
                if depth == 0:
                    parts.append(u"".join(buf).strip())
                    break
                depth -= 1
                buf.append(ch)
            elif ch == "," and depth == 0:
                parts.append(u"".join(buf).strip())
                buf = []
            else:
                buf.append(ch)
            pos += 1
        if len(parts) < 2:
            return None
        icond = parts[0]
        itrue = re.sub(r'^true\s*=\s*', '', parts[1])
        ifalse = re.sub(r'^false\s*=\s*', '', parts[2]) if len(parts) >= 3 else None
        return icond, itrue, ifalse

    def sl_child_text(node, depth=0):
        if depth > 4:
            return None
        dname = getattr(getattr(node, "displayable", None), "__name__", "")
        if dname in ("_text", "Text"):
            pos = getattr(node, "positional", None) or ()
            if pos:
                return text_type(pos[0])
        for ch in getattr(node, "children", None) or ():
            found = sl_child_text(ch, depth + 1)
            if found:
                return found
        return None

    def sl_buttons(node, conds, out, depth=0):
        if depth > 40:
            return
        if type(node).__name__ in ("SLIf", "SLShowIf"):
            prev = []
            for c, sub in node.entries:
                cc = conds + [u"not (%s)" % p for p in prev]
                if c and c != "True":
                    cc = cc + [c]
                sl_buttons(sub, cc, out, depth + 1)
                if c:
                    prev.append(c)
            return
        try:
            kw = dict(getattr(node, "keyword", None) or ())
        except Exception:
            kw = {}
        act = kw.get("action")
        if act:
            act_s = text_type(act)
            cap = kw.get("tooltip") or kw.get("alt")
            dname = getattr(getattr(node, "displayable", None), "__name__", "")
            if not cap and dname == "_textbutton":
                pos = getattr(node, "positional", None) or ()
                cap = pos[0] if pos else None
            if not cap and dname in ("_button", "Button", "_hotspot", "Hotspot"):
                cap = sl_child_text(node)
            cap_s = text_type(cap) if cap else None
            parsed_if = parse_if_action(act_s)
            if parsed_if:
                icond, itrue, ifalse = parsed_if
                mt = SCREEN_JUMP.search(itrue)
                if mt:
                    out.append((tuple(conds + [icond]), cap_s, mt.group(1)))
                if ifalse:
                    mf = SCREEN_JUMP.search(ifalse)
                    if mf:
                        out.append((tuple(conds + [u"not (%s)" % icond]), cap_s, mf.group(1)))
            else:
                m = SCREEN_JUMP.search(act_s)
                if m:
                    out.append((tuple(conds), cap_s, m.group(1)))
        for ch in getattr(node, "children", None) or ():
            sl_buttons(ch, conds, out, depth + 1)

    def nav_data():
        if "ready" in NAV:
            return NAV
        NAV["ready"] = True
        hub = {}
        try:
            for name, node in list(script.namemap.items()):
                if isinstance(name, (text_type, str)) and isinstance(node, ast.Label) and not name.startswith("_"):
                    found = screen_called(node.block, 0)
                    if found:
                        hub[name] = found[0]
        except Exception:
            pass
        screens = {}
        for sname in set(hub.values()):
            if sname.startswith("pd_"):
                continue
            try:
                sl = getattr(renpy.display.screen.get_screen_variant(sname), "ast", None)
            except Exception:
                sl = None
            if sl is None:
                continue
            out = []
            try:
                sl_buttons(sl, [], out)
            except Exception:
                continue
            if out:
                screens[sname] = out
        hub_targets = {}
        for bl in screens.values():
            for conds, cap, tgt in bl:
                if cap and tgt in hub:
                    hub_targets.setdefault(cap, set()).add(tgt)
        generic = set(c for c, t in hub_targets.items() if (len(t) >= 3 and not STR_CAP.match(c)) or BACK_CAP.match(cap_text(c) or u""))
        nav = {}
        for sname, bl in screens.items():
            named = [b for b in bl if b[1] and b[1] not in generic]
            if len([b for b in bl if b[1]]) >= 2 and named:
                nav[sname] = [(c, None if cap in generic else cap, t) for c, cap, t in bl]
        NAV["hub"] = dict((l, sc) for l, sc in hub.items() if sc in nav)
        NAV["screens"] = nav
        title = {}
        for sname, bl in nav.items():
            for c, cap, t in bl:
                sc = NAV["hub"].get(t)
                if cap and sc and sc != sname:
                    title.setdefault(sc, cap)
        NAV["title"] = title
        adj = dict((sc, set()) for sc in nav)
        for sname, bl in nav.items():
            for c, cap, t in bl:
                sc = NAV["hub"].get(t)
                if sc and sc != sname:
                    adj[sname].add(sc)
                    adj[sc].add(sname)
        comp = {}
        for sc in nav:
            if sc in comp:
                continue
            todo = [sc]
            while todo:
                x = todo.pop()
                if x in comp:
                    continue
                comp[x] = sc
                todo.extend(adj[x])
        NAV["comp"] = comp
        return NAV

    def cond_ok(cond, env=None):
        if not cond or cond == "True":
            return True
        try:
            return bool(eval(renpy.python.py_compile(cond, "eval"), store_ns, env or {}))
        except Exception:
            return False

    def nav_buttons(sname, env=None):
        out = []
        for conds, cap, tgt in nav_data().get("screens", {}).get(sname, ()):
            if cap and all(cond_ok(c, env) for c in conds):
                out.append((cap, tgt))
        return out

    def cap_text(expr):
        try:
            v = eval(renpy.python.py_compile(expr, "eval"), store_ns)
        except Exception:
            return None
        if not isinstance(v, (text_type, str)):
            return None
        try:
            v = renpy.substitute(v)
        except Exception:
            pass
        v = re.sub(r'\s{2,}', u" ", TAGS.sub(u" ", v)).strip()
        return v or None

    def block_key(block):
        try:
            return block[0].name
        except Exception:
            return id(block)

    def scan_new(stack, visited, budget, env, keys=None):
        seen = renpy.game.persistent._seen_ever
        hub = nav_data().get("hub", {})
        while stack:
            block, d, menus = stack.pop()
            for node in block:
                budget[0] -= 1
                if budget[0] <= 0:
                    return keys or False
                unseen = None
                if isinstance(node, ast.Say):
                    if node.name not in seen:
                        unseen = node.name
                elif isinstance(node, ast.Translate):
                    for inner in node.block or ():
                        if getattr(inner, "name", None) is not None and inner.name not in seen:
                            unseen = inner.name
                            break
                if unseen is not None:
                    if keys is None:
                        return unseen
                    keys.add(block_key(block))
                    if len(keys) >= 60:
                        return keys
                    break
                if isinstance(node, (ast.Say, ast.Translate)):
                    continue
                if isinstance(node, ast.If):
                    if any("random" in (c or "") for c, _b in node.entries):
                        break
                    sub = pick_branch(node.entries, env or {})
                    if sub:
                        stack.append((sub, d, menus))
                elif isinstance(node, ast.Menu):
                    if menus:
                        for item in reversed(node.items):
                            if item[2] and cond_ok(item[1], env):
                                stack.append((item[2], d, True))
                    break
                elif isinstance(node, (ast.UserStatement, ast.Python)):
                    found = screen_called([node], 4)
                    if not found:
                        continue
                    if found[0] not in nav_data().get("screens", {}):
                        continue
                    if d > 0:
                        for cap, tgt in nav_buttons(found[0], env):
                            if tgt in visited:
                                continue
                            visited.add(tgt)
                            try:
                                sub = getattr(script.lookup(tgt), "block", None)
                            except Exception:
                                sub = None
                            if sub:
                                stack.append((sub, d - 1, True))
                    if found[1]:
                        break
                elif isinstance(node, (ast.Jump, ast.Call)):
                    target = node.target if isinstance(node, ast.Jump) else node.label
                    if not node.expression and isinstance(target, (text_type, str)) and target not in hub and d > 0 and target not in visited:
                        visited.add(target)
                        try:
                            sub = getattr(script.lookup(target), "block", None)
                        except Exception:
                            sub = None
                        if sub:
                            stack.append((sub, d - 1, False))
                    if isinstance(node, ast.Jump):
                        break
                elif isinstance(node, ast.Return):
                    break
        return keys or False

    def label_new(name, budget, depth=3, env=None, keys=None):
        try:
            lab = script.lookup(name)
        except Exception:
            return False
        return scan_new([(getattr(lab, "block", None) or [], depth, True)], set([name]), budget, env, keys)

    def option_new(node, idx):
        try:
            return scan_new([(node.items[idx][2] or [], 2, True)], set(), [400], None)
        except Exception:
            return False

    import time as _pd_time
    NEW_CACHE = {}
    NEW_BUDGET = 1200

    def new_keys(name, obj=None):
        keys = set()
        label_new(name, [NEW_BUDGET], env={"obj_name": obj} if obj else None, keys=keys)
        return frozenset(keys)

    def visited_keys(name):
        done = getattr(renpy.game.persistent, "_pd_visited", None) or {}
        v = done.get(name)
        return set(v) if isinstance(v, (list, set, frozenset)) else set()

    def is_new(name, obj=None):
        key = (name, obj, len(renpy.game.persistent._seen_ever), int(_pd_time.time() // 10))
        if key not in NEW_CACHE:
            if len(NEW_CACHE) > 3000:
                NEW_CACHE.clear()
            NEW_CACHE[key] = new_keys(name, obj)
        found = NEW_CACHE[key]
        if not found:
            return False
        return bool(found - visited_keys(name))

    def drop_new_cache():
        NEW_CACHE.clear()
        WHERE["rows"] = None
        NAV_ROWS["rows"] = None

    def on_after_load():
        drop_new_cache()
        LAST_HUB[0] = None
        FROZEN.clear()
        del JOURNAL[:]

    try:
        config.start_interact_callbacks.append(drop_new_cache)
    except Exception:
        pass
    try:
        config.after_load_callbacks.append(on_after_load)
    except Exception:
        pass

    def remember_visit(name, abnormal=False):
        try:
            if name.startswith("_") or not renpy.has_label(name):
                return
            sc = nav_data().get("hub", {}).get(name)
            if sc:
                LAST_HUB[0] = sc
            found = new_keys(name)
            if not found:
                return
            old = visited_keys(name)
            if found <= old:
                return
            merged = old | found
            if len(merged) > 300:
                merged = set(found)
            p = renpy.game.persistent
            if getattr(p, "_pd_visited", None) is None:
                p._pd_visited = {}
            p._pd_visited[name] = list(merged)
            NEW_CACHE.clear()
        except Exception:
            pass

    if hasattr(config, "label_callbacks"):
        config.label_callbacks.append(remember_visit)
    else:
        prev_cb = config.label_callback
        def chained_cb(name, abnormal):
            remember_visit(name)
            if prev_cb:
                prev_cb(name, abnormal)
        config.label_callback = chained_cb

    def action_label(act):
        if not callable(act) and hasattr(act, "__iter__") and not isinstance(act, (text_type, str)):
            for a in act:
                found = action_label(a)
                if found:
                    return found
            return None
        cls = type(act).__name__
        if cls == "Confirm":
            return action_label(getattr(act, "yes", None))
        if cls in ("Jump", "Call", "ShowMenu") or cls.endswith("Jump"):
            lbl = getattr(act, "label", None) or getattr(act, "screen", None)
            if isinstance(lbl, (text_type, str)) and renpy.has_label(lbl):
                return lbl
        return None

    def hook_ok(h):
        owner = getattr(store, "owner", None)
        if "owner" in h:
            if h["owner"] != owner:
                return False
        elif owner not in (None, "Bardie"):
            return False
        if "act" in h:
            try:
                if getattr(store, "act", None) not in h["act"]:
                    return False
            except Exception:
                return False
        f = h.get("func")
        if f:
            try:
                if store.check_hooks_funcs(h, f) is False:
                    return False
            except Exception:
                return False
        return True

    def room_caption(sd, room):
        cap = room
        try:
            cap = sd["objects"][room]["data"]["caption"] or room
        except Exception:
            pass
        fn = getattr(store, "t__", None)
        if fn:
            try:
                cap = fn(cap)
            except Exception:
                pass
        return text_type(cap).strip() or room

    GAME_NAMES = {}

    def game_names():
        if "ready" in GAME_NAMES:
            return GAME_NAMES
        table = getattr(store, "language_dict", None)
        if not hasattr(table, "items") or len(table) < 50:
            return GAME_NAMES
        GAME_NAMES["ready"] = True
        try:
            for key, vals in table.items():
                if isinstance(vals, (text_type, str)) or not hasattr(vals, "__getitem__") or len(vals) < 3:
                    continue
                en = vals[2]
                if not isinstance(en, (text_type, str)) or not re.match(r"^[A-Za-z][A-Za-z' ]{1,20}$", en):
                    continue
                ru = vals[1] if isinstance(vals[1], (text_type, str)) and vals[1] else key
                if "_!_" in key or not re.search(u"[А-Яа-яЁё]", ru) or len(ru) > 24:
                    continue
                GAME_NAMES.setdefault(en.strip().lower(), ru.strip())
        except Exception:
            pass
        return GAME_NAMES

    TELEPORTS = {}

    def teleports():
        if "ready" in TELEPORTS:
            return TELEPORTS
        TELEPORTS["ready"] = True
        cond_re = re.compile(r'obj_name\s*==\s*["\'](\w+)["\']')
        try:
            labels = [l for l in renpy.get_all_labels() if isinstance(l, (text_type, str)) and l.endswith("_environment")]
        except Exception:
            labels = []
        for lname in labels:
            try:
                block = getattr(script.lookup(lname), "block", None) or []
            except Exception:
                continue
            for node in block:
                if not isinstance(node, ast.If):
                    continue
                for cond, sub in node.entries:
                    m = cond_re.search(cond or "")
                    if not m:
                        continue
                    for inner in sub or ():
                        if isinstance(inner, ast.Call) and inner.label == "change_scene" and getattr(inner, "arguments", None):
                            try:
                                arg = inner.arguments.arguments[0][1]
                                TELEPORTS[(lname[:-12], m.group(1))] = arg.strip("\"' ")
                            except Exception:
                                pass
                            break
        return TELEPORTS

    OBJ_WORDS = {
        u"bath": u"Ванна", u"bathtub": u"Ванна", u"shower": u"Душ", u"toilet": u"Туалет", u"sink": u"Раковина",
        u"bed": u"Кровать", u"sofa": u"Диван", u"couch": u"Диван", u"table": u"Стол", u"desk": u"Стол", u"chair": u"Стул",
        u"computer": u"Компьютер", u"laptop": u"Ноутбук", u"pc": u"Компьютер", u"phone": u"Телефон", u"tv": u"Телевизор",
        u"typewriter": u"Печатная машинка", u"fridge": u"Холодильник", u"stove": u"Плита", u"oven": u"Духовка",
        u"wardrobe": u"Шкаф", u"closet": u"Шкаф", u"mirror": u"Зеркало", u"window": u"Окно", u"door": u"Дверь",
        u"locker": u"Шкафчик", u"backpack": u"Рюкзак", u"bag": u"Сумка", u"bottles": u"Бутылки", u"bottle": u"Бутылка",
        u"books": u"Книги", u"book": u"Книга", u"bookshelf": u"Книжная полка", u"piano": u"Пианино", u"car": u"Машина",
        u"bench": u"Скамейка", u"pool": u"Бассейн", u"bar": u"Бар", u"counter": u"Стойка", u"box": u"Коробка",
        u"camera": u"Камера", u"poster": u"Постер", u"ruler": u"Линейка", u"board": u"Доска", u"blackboard": u"Доска",
        u"punk": u"Панк", u"girl": u"Девушка", u"boy": u"Парень", u"guy": u"Парень", u"man": u"Мужчина", u"woman": u"Женщина",
        u"teacher": u"Учитель", u"student": u"Студент", u"students": u"Студенты", u"classmate": u"Одноклассник",
        u"nerd": u"Ботаник", u"father": u"Отец", u"dad": u"Папа", u"mother": u"Мать", u"mom": u"Мама", u"sister": u"Сестра",
        u"brother": u"Брат", u"friend": u"Друг", u"neighbor": u"Сосед", u"neighbour": u"Сосед", u"whore": u"Девушка с улицы",
        u"bartender": u"Бармен", u"waitress": u"Официантка", u"waiter": u"Официант", u"cashier": u"Кассир",
        u"seller": u"Продавец", u"guard": u"Охранник", u"security": u"Охрана", u"police": u"Полиция", u"cop": u"Полицейский",
        u"coach": u"Тренер", u"principal": u"Директор", u"secretary": u"Секретарь", u"nurse": u"Медсестра", u"doctor": u"Врач",
        u"visitor": u"Посетитель", u"customer": u"Покупатель", u"crowd": u"Толпа", u"young": u"молодой",
    }
    OBJ_PAIRS = {(u"punk", u"girl"): u"Девушка-панк", (u"young", u"harry"): None}

    def obj_words_ru(words):
        low = [w.lower() for w in words]
        if len(low) == 2 and tuple(low) in OBJ_PAIRS and OBJ_PAIRS[tuple(low)]:
            return OBJ_PAIRS[tuple(low)]
        if low and all(w in OBJ_WORDS for w in low):
            out = u" ".join(OBJ_WORDS[w] for w in low)
            return out[:1].upper() + out[1:]
        return None

    def obj_caption(obj, room=None, sd=None):
        if obj.startswith("Teleport_"):
            target = teleports().get((room, obj))
            if target and sd is not None:
                return room_caption(sd, target)
            return obj[9:].replace("_", " ")
        raw = re.sub(r"\d+[a-z]*$", "", obj)
        words = [w for w in re.split(r"[_\s]+|(?<=[a-z])(?=[A-Z])", raw) if w]
        if russian():
            names = game_names()
            whole = names.get(raw.replace("_", " ").lower())
            if whole:
                return whole
            for w in reversed(words):
                if w.lower() in names:
                    return names[w.lower()]
            ru_obj = obj_words_ru(words)
            if ru_obj:
                return ru_obj
        return u" ".join(words) or obj

    def name_stems():
        if "stems" not in GAME_NAMES:
            stems = set()
            for k, v in list(game_names().items()):
                if k not in ("ready", "stems") and isinstance(v, (text_type, str)) and u" " not in v and 3 <= len(v) <= 12:
                    stems.add(v[:max(3, len(v) - 1)].lower())
            if "ready" in GAME_NAMES:
                GAME_NAMES["stems"] = stems
            return stems
        return GAME_NAMES["stems"]

    def nice_title(text):
        text = re.sub(r"(?<=[a-z])(?=[A-Z])", u" ", text_type(text)).strip()
        if not text.isupper():
            return text
        stems = name_stems()
        words = text.lower().split(u" ")
        out = []
        for i, w in enumerate(words):
            if i == 0 or any(w.startswith(st) for st in stems if len(w) >= len(st)):
                w = w[:1].upper() + w[1:]
            out.append(w)
        return u" ".join(out)

    WHERE = {"t": 0, "rows": None, "seen": -1}

    NAV_ROWS = {"t": 0, "rows": None, "seen": -1}

    def screen_title(sname):
        expr = nav_data().get("title", {}).get(sname)
        cap = cap_text(expr) if expr else None
        if cap:
            return cap
        if re.search(r'(?:^|_)(map|karta|world)(?:_|$)', sname, re.I):
            return ui_text(u"Карта", u"Map")
        return sname.replace("_", " ").strip().capitalize()

    def nav_rows():
        nav = nav_data().get("screens")
        if not nav:
            return None
        import time
        seen_n = len(renpy.game.persistent._seen_ever)
        shown = [sc for sc in nav if renpy.get_screen(sc)]
        if NAV_ROWS["rows"] is not None and NAV_ROWS["seen"] == seen_n and NAV_ROWS.get("here") == shown and time.time() - NAV_ROWS["t"] < 5:
            return NAV_ROWS["rows"]
        hub = nav_data()["hub"]
        comp = nav_data()["comp"]
        anchor = shown[0] if shown else LAST_HUB[0]
        if anchor not in comp:
            sizes = {}
            for sc, root in comp.items():
                sizes[root] = sizes.get(root, 0) + 1
            anchor = max(sizes, key=lambda r: sizes[r]) if sizes else None
        part = comp.get(anchor)
        nav = dict((sc, bl) for sc, bl in nav.items() if comp.get(sc) == part)
        links = {}
        incoming = set()
        for sc, bl in nav.items():
            links[sc] = nav_buttons(sc)
            for conds, cap, tgt in bl:
                if cap and hub.get(tgt) and hub[tgt] != sc:
                    incoming.add(hub[tgt])
        reach = [sc for sc in nav if sc not in incoming] + shown
        done = set()
        while reach:
            sc = reach.pop()
            if sc in done:
                continue
            done.add(sc)
            for cap, tgt in links.get(sc, ()):
                if hub.get(tgt) and hub[tgt] not in done:
                    reach.append(hub[tgt])
        people = {}
        for sc in done:
            names = []
            for cap, tgt in links[sc]:
                if tgt in hub or not is_new(tgt):
                    continue
                text = cap_text(cap)
                if text and text not in names:
                    names.append(text)
            if names:
                people[sc] = names
        rows = []
        for sc in done:
            exits = []
            for cap, tgt in links[sc]:
                if hub.get(tgt) in people and hub[tgt] != sc:
                    text = cap_text(cap) or screen_title(hub[tgt])
                    if text not in exits:
                        exits.append(text)
            if sc in people or exits:
                rows.append((sc in shown, screen_title(sc), u", ".join(people.get(sc, ())), u", ".join(exits)))
        rows.sort(key=lambda r: (not r[0], not r[2], r[1]))
        NAV_ROWS.update(t=time.time(), rows=rows, seen=seen_n, here=shown)
        return rows

    def where_rows():
        sd = getattr(store, "scenes_data", None)
        if not hasattr(sd, "get") or not hasattr(sd.get("hooks"), "items"):
            return nav_rows()
        import time
        seen_n = len(renpy.game.persistent._seen_ever)
        here = getattr(store, "api_scene_name", None) or getattr(store, "scene_name", None)
        if WHERE["rows"] is not None and WHERE["seen"] == seen_n and WHERE.get("here") == here and time.time() - WHERE["t"] < 5:
            return WHERE["rows"]
        found = {}
        for room, objs in list(sd["hooks"].items()):
            if room == "menu" or not hasattr(objs, "items") or not hasattr(sd.get("objects"), "get") or room not in sd["objects"]:
                continue
            for obj, hooks in list(objs.items()):
                if not obj[:1].isupper():
                    continue
                for h in list(hooks or ()):
                    if hasattr(h, "get") and hook_ok(h) and h.get("hook_label") and is_new(h["hook_label"], obj):
                        found.setdefault(room, []).append((obj.startswith("Teleport_"), obj_caption(obj, room, sd)))
                        break
        merged = {}
        for room, who in found.items():
            cap = room_caption(sd, room)
            entry = merged.setdefault(cap, [False, set()])
            entry[0] = entry[0] or room == here
            entry[1].update(who)
        rows = []
        for cap in sorted(merged, key=lambda c: (not merged[c][0], c)):
            here_flag, who = merged[cap]
            people = u", ".join(sorted(set(n for t, n in who if not t)))
            exits = u", ".join(sorted(set(nice_title(n) for t, n in who if t)))
            rows.append((here_flag, nice_title(cap), people, exits))
        WHERE.update(t=time.time(), rows=rows, seen=seen_n, here=here)
        return rows

    def screen_alive(sd):
        if sd is None:
            return True
        if getattr(sd, "phase", None) in (3, 4):
            return False
        try:
            return renpy.get_screen(sd.tag or sd.screen_name[0], layer=sd.layer) is sd
        except Exception:
            return True

    BOX_CACHE = {}

    def opaque_box(widget):
        kids = getattr(widget, "state_children", None)
        img = kids.get("idle_") if hasattr(kids, "get") else None
        for _i in range(3):
            if isinstance(img, renpy.display.image.ImageReference):
                img = renpy.display.image.images.get(img.name)
            else:
                break
        fn = getattr(img, "filename", None)
        if not isinstance(fn, (text_type, str)) or not hasattr(img, "load"):
            return None
        if fn not in BOX_CACHE:
            BOX_CACHE[fn] = None
            try:
                surf = img.load()
                sw, sh = surf.get_size()
                sx, sy = max(1, sw // 48), max(1, sh // 48)
                cols = {}
                for y in range(0, sh, sy):
                    for x in range(0, sw, sx):
                        if surf.get_at((x, y))[3] > 40:
                            cols.setdefault(x, []).append(y)
                if cols:
                    n = sum(len(v) for v in cols.values())
                    cx = sum(x * len(v) for x, v in cols.items()) / float(n)
                    near = [y for x, v in cols.items() if abs(x - cx) <= sw * 0.12 for y in v]
                    ty = min(near) if near else min(min(v) for v in cols.values())
                    cy = sum(y for v in cols.values() for y in v) / float(n)
                    BOX_CACHE[fn] = (sw, sh, cx, ty + (cy - ty) * 0.3)
            except Exception:
                BOX_CACHE[fn] = None
        return BOX_CACHE[fn]

    def mark_pos(f):
        x, y = f.x + f.w - 22, f.y + 2
        box = opaque_box(f.widget)
        if box:
            sw, sh, cx, ty = box
            x = f.x + cx * float(f.w) / sw - 11
            y = f.y + ty * float(f.h) / sh - 11
            x = max(f.x, min(x, f.x + f.w - 22))
            y = max(f.y, min(y, f.y + f.h - 22))
        return int(x), int(y)

    class NewMarks(renpy.Displayable):
        def __init__(self):
            super(NewMarks, self).__init__()
            self.dot = Fixed(Solid("#ffd23f"), Text(u"!", size=18, bold=True, color="#000000", xalign=0.5, yalign=0.5), xysize=(22, 22))

        def __reduce__(self):
            return (renpy.display.layout.Null, ())

        def render(self, width, height, st, at):
            r = renpy.Render(width, height)
            if opt("pd_where_off"):
                return r
            renpy.redraw(self, 0.1)
            try:
                iface = renpy.game.interface
                if getattr(iface, "ongoing_transition", None) or getattr(iface, "transition", None):
                    return r
            except Exception:
                pass
            try:
                fl = renpy.display.focus.focus_list
            except Exception:
                fl = []
            dot = None
            for f in fl:
                try:
                    if f.x is None or f.w is None or not screen_alive(getattr(f, "screen", None)):
                        continue
                    lbl = action_label(getattr(f.widget, "action", None))
                    if lbl and is_new(lbl):
                        if dot is None:
                            dot = renpy.render(self.dot, width, height, st, at)
                        r.blit(dot, mark_pos(f))
                except Exception:
                    continue
            return r

    store._pd_new_marks = NewMarks()
    def where_rows_safe():
        try:
            return where_rows()
        except Exception:
            return []

    store._pd_where_rows = where_rows_safe

    store._pd_money_rows = money_rows
    store._pd_cheat_rows = cheat_rows
    store._pd_cheat_add = cheat_add
    store._pd_cheat_set = cheat_set
    store._pd_cheat_undo = cheat_undo
    store._pd_cheat_changed = cheat_changed
    store._pd_cheat_freeze = cheat_freeze
    store._pd_cheat_frozen = cheat_frozen
    store._pd_cheat_bool = cheat_toggle_bool
    store._pd_cheat_search = cheat_search_rows
    store._pd_cheat_q = cheat_query
    store._pd_cheat_q_clear = cheat_clear_q
    store._pd_cheat_q_input = CHEAT_SEARCH_INPUT
    store._pd_journal_rows = journal_rows
    store._pd_cheat_console = cheat_console
    store._pd_cheat_skip = cheat_skip
    store._pd_cheat_gallery = cheat_gallery

    store._pd_stats_rows = stats_rows
    store._pd_ui = ui_text
    store._pd_opt = opt
    store._pd_toggle = toggle
    store._pd_lock_text = lock_text
    store._pd_ach_objs = ach_objects

    if "pd_stats_panel" not in config.overlay_screens:
        config.overlay_screens.append("pd_stats_panel")
    if "pd_where" not in config.overlay_screens:
        config.overlay_screens.append("pd_where")


    # Report to project-desktop that the mod loaded and on which engine.
    menus = choices = places = 0
    try:
        places = len(nav_data().get("screens", {}))
    except Exception:
        pass
    try:
        for node in script.all_stmts:
            if isinstance(node, ast.Menu):
                menus += 1
                choices += sum(1 for item in node.items if item[2] is not None)
    except Exception:
        pass
    try:
        with io.open(mod_path(".status"), "w", encoding="utf-8") as f:
            f.write(u"ok %s menus=%d choices=%d places=%d" % (getattr(renpy, "version_only", ""), menus, choices, places))
    except Exception:
        pass

init -5 python hide:
    import math, os, struct, zlib, store

    try:
        text_type = unicode
    except NameError:
        text_type = str

    def _pd_png(w, h, rows):
        raw = b"".join(b"\x00" + bytes(r) for r in rows)
        def _ch(tag, data):
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
        return (
            b"\x89PNG\r\n\x1a\n"
            + _ch(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + _ch(b"IDAT", zlib.compress(raw, 6))
            + _ch(b"IEND", b"")
        )

    def _pd_rrect_data(w, h, rad, fill, border=None, bw=1.0):
        fr, fg, fb, fa = fill
        br, bg, bb, ba = border if border else fill
        rows = []
        cx0, cy0 = rad - 0.5, rad - 0.5
        cx1, cy1 = w - rad - 0.5, h - rad - 0.5
        for y in range(h):
            row = bytearray(w * 4)
            for x in range(w):
                dx = 0.0 if cx0 <= x <= cx1 else (cx0 - x if x < cx0 else x - cx1)
                dy = 0.0 if cy0 <= y <= cy1 else (cy0 - y if y < cy0 else y - cy1)
                dist = math.hypot(dx, dy) - rad
                if dist >= 0.5:
                    continue
                cov = 1.0 if dist <= -0.5 else (0.5 - dist)
                if border and dist > -bw - 0.5:
                    bt = 1.0 if dist >= -bw + 0.5 else (dist + bw + 0.5)
                    r = int(fr * (1.0 - bt) + br * bt)
                    g = int(fg * (1.0 - bt) + bg * bt)
                    b = int(fb * (1.0 - bt) + bb * bt)
                    a = int((fa * (1.0 - bt) + ba * bt) * cov)
                else:
                    r, g, b, a = fr, fg, fb, int(fa * cov)
                o = x * 4
                row[o] = r
                row[o + 1] = g
                row[o + 2] = b
                row[o + 3] = a
            rows.append(row)
        return _pd_png(w, h, rows)

    def _pd_grad_data(w, h, c0, c1, c2):
        row = bytearray(w * 4)
        half = max(1.0, (w - 1) / 2.0)
        for x in range(w):
            if x <= half:
                t = x / half
                a, b = c0, c1
            else:
                t = (x - half) / half
                a, b = c1, c2
            o = x * 4
            row[o] = int(a[0] + (b[0] - a[0]) * t)
            row[o + 1] = int(a[1] + (b[1] - a[1]) * t)
            row[o + 2] = int(a[2] + (b[2] - a[2]) * t)
            row[o + 3] = int(a[3] + (b[3] - a[3]) * t)
        return _pd_png(w, h, [row for _ in range(h)])

    def _pd_box(name, rad, fill, border=None):
        sz = rad * 2 + 6
        return Frame(renpy.display.im.Data(_pd_rrect_data(sz, sz, rad, fill, border), name), rad, rad)

    def _pd_fixed(name, w, h, rad, fill, border=None):
        return renpy.display.im.Data(_pd_rrect_data(w, h, rad, fill, border), name)

    _pd_ui_d = {}
    try:
        _pd_ui_d["win"] = _pd_box("_pd_win.png", 14, (14, 11, 24, 246), (74, 57, 122, 255))
        _pd_ui_d["hud_stats"] = _pd_box("_pd_huds.png", 10, (13, 10, 23, 236), (68, 52, 114, 255))
        _pd_ui_d["hud_where"] = _pd_box("_pd_hudw.png", 10, (13, 10, 23, 236), (112, 88, 42, 255))
        _pd_ui_d["seg"] = _pd_box("_pd_seg.png", 10, (10, 8, 18, 255), (42, 34, 68, 255))
        _pd_ui_d["card"] = _pd_box("_pd_card.png", 10, (22, 18, 38, 255), (46, 37, 74, 255))
        _pd_ui_d["card_hover"] = _pd_box("_pd_cardh.png", 10, (31, 25, 52, 255), (76, 58, 124, 255))
        _pd_ui_d["card_on"] = _pd_box("_pd_cardon.png", 10, (28, 22, 48, 255), (96, 70, 162, 255))
        _pd_ui_d["card_here"] = _pd_box("_pd_cardgr.png", 10, (18, 33, 30, 255), (56, 134, 102, 255))
        _pd_ui_d["card_gold"] = _pd_box("_pd_cardgd.png", 10, (28, 23, 34, 255), (104, 82, 40, 255))
        _pd_ui_d["card_frz"] = _pd_box("_pd_cardfz.png", 10, (18, 28, 44, 255), (54, 108, 168, 255))
        _pd_ui_d["card_tl"] = _pd_box("_pd_cardtl.png", 10, (26, 20, 48, 255), (104, 74, 178, 255))
        _pd_ui_d["btn"] = _pd_box("_pd_btn.png", 8, (30, 24, 50, 255), (56, 45, 92, 255))
        _pd_ui_d["btn_h"] = _pd_box("_pd_btnh.png", 8, (46, 36, 78, 255), (112, 84, 186, 255))
        _pd_ui_d["btn_s"] = _pd_box("_pd_btns.png", 8, (139, 92, 246, 255), (186, 156, 255, 255))
        _pd_ui_d["btn_sh"] = _pd_box("_pd_btnsh.png", 8, (156, 112, 255, 255), (206, 182, 255, 255))
        _pd_ui_d["tab_h"] = _pd_box("_pd_tabh.png", 8, (32, 26, 54, 255), (52, 42, 86, 255))
        _pd_ui_d["close_h"] = _pd_box("_pd_clh.png", 8, (124, 38, 48, 255), (220, 88, 98, 255))
        _pd_ui_d["pill"] = _pd_box("_pd_pill.png", 6, (36, 29, 60, 255), (66, 53, 108, 255))
        _pd_ui_d["pill_g"] = _pd_box("_pd_pillg.png", 6, (22, 48, 38, 255), (52, 134, 98, 255))
        _pd_ui_d["pill_gh"] = _pd_box("_pd_pillgh.png", 6, (32, 82, 60, 255), (94, 224, 168, 255))
        _pd_ui_d["pill_r"] = _pd_box("_pd_pillr.png", 6, (50, 24, 34, 255), (130, 52, 68, 255))
        _pd_ui_d["pill_rh"] = _pd_box("_pd_pillrh.png", 6, (92, 34, 48, 255), (242, 139, 139, 255))
        _pd_ui_d["pill_a"] = _pd_box("_pd_pilla.png", 6, (52, 40, 22, 255), (138, 104, 42, 255))
        _pd_ui_d["pill_ah"] = _pd_box("_pd_pillah.png", 6, (88, 66, 30, 255), (245, 196, 81, 255))
        _pd_ui_d["pill_b"] = _pd_box("_pd_pillb.png", 6, (37, 99, 235, 255), (96, 165, 250, 255))
        _pd_ui_d["pill_bh"] = _pd_box("_pd_pillbh.png", 6, (59, 130, 246, 255), (147, 197, 253, 255))
        _pd_ui_d["input"] = _pd_box("_pd_inp.png", 8, (11, 9, 20, 255), (52, 42, 84, 255))
        _pd_ui_d["input_h"] = _pd_box("_pd_inph.png", 8, (18, 14, 32, 255), (112, 84, 186, 255))
        _pd_ui_d["sw_on"] = _pd_fixed("_pd_swon.png", 44, 24, 12, (139, 92, 246, 255), (186, 156, 255, 255))
        _pd_ui_d["sw_off"] = _pd_fixed("_pd_swoff.png", 44, 24, 12, (24, 20, 40, 255), (64, 52, 98, 255))
        _pd_ui_d["knob_on"] = _pd_fixed("_pd_kbon.png", 16, 16, 8, (255, 255, 255, 255))
        _pd_ui_d["knob_off"] = _pd_fixed("_pd_kboff.png", 16, 16, 8, (156, 146, 184, 255))
        _pd_ui_d["bar_bg"] = _pd_box("_pd_barbg.png", 3, (34, 27, 56, 255))
        _pd_ui_d["bar_em"] = _pd_box("_pd_barem.png", 3, (94, 224, 168, 255))
        _pd_ui_d["bar_vi"] = _pd_box("_pd_barvi.png", 3, (167, 123, 255, 255))
        _pd_ui_d["neon"] = renpy.display.im.Data(_pd_grad_data(256, 3, (99, 102, 241, 255), (168, 85, 247, 255), (56, 189, 248, 255)), "_pd_neon.png")
    except Exception:
        pass

    def _pd_surf(key, fallback):
        return _pd_ui_d.get(key, fallback)

    def _pd_bar_w(val_s, next_s, max_w):
        try:
            v = float(text_type(val_s).replace(u" ", u"").replace(u"−", u"-"))
            n = float(text_type(next_s).replace(u" ", u"").replace(u"−", u"-"))
            if n <= 0:
                return 0
            ratio = max(0.0, min(1.0, v / n))
            w = int(round(ratio * max_w))
            return max(6, w) if v > 0 else 0
        except Exception:
            return 0

    _pd_f_reg = "zz_pd_translate.font.ttf" if os.path.exists(os.path.join(config.gamedir, "zz_pd_translate.font.ttf")) else "DejaVuSans.ttf"
    _pd_f_bold = "zz_pd_translate.font.bold.ttf" if os.path.exists(os.path.join(config.gamedir, "zz_pd_translate.font.bold.ttf")) else "DejaVuSans-Bold.ttf"
    store._pd_surf = _pd_surf
    store._pd_bar_w = _pd_bar_w
    store._pd_f_reg = _pd_f_reg
    store._pd_f_bold = _pd_f_bold

style pd_text is default:
    font store._pd_f_reg
    size 15
    color "#ede9f8"
    outlines []
    line_spacing 3

style pd_dim is pd_text:
    size 13
    color "#988eb3"

style pd_head is pd_text:
    font store._pd_f_bold
    size 17
    color "#ffffff"

style pd_accent is pd_text:
    size 14
    color "#cbb6ff"

style pd_button is default:
    padding (13, 6)
    background _pd_surf("btn", "#1d1730")
    hover_background _pd_surf("btn_h", "#2d234a")
    selected_background _pd_surf("btn_s", "#8b5cf6")
    selected_hover_background _pd_surf("btn_sh", "#9d74ff")

style pd_button_text is pd_text:
    size 14
    color "#d2c9eb"
    hover_color "#ffffff"
    selected_color "#ffffff"

style pd_tab_btn is default:
    padding (14, 7)
    background None
    hover_background _pd_surf("tab_h", "#ffffff12")
    selected_background _pd_surf("btn_s", "#8b5cf6")
    selected_hover_background _pd_surf("btn_sh", "#9d74ff")

style pd_tab_btn_text is pd_text:
    size 14
    color "#b2a7d2"
    hover_color "#ffffff"
    selected_color "#ffffff"

style pd_close_btn is default:
    padding (12, 7)
    background _pd_surf("btn", "#1d1730")
    hover_background _pd_surf("close_h", "#ef535066")

style pd_close_btn_text is pd_text:
    size 14
    color "#cfc6e8"
    hover_color "#ffffff"

style pd_vscrollbar is default:
    xsize 5
    base_bar Solid("#ffffff0c")
    thumb _pd_surf("bar_vi", Solid("#8b5cf6"))
    unscrollable "hide"

style pd_card is default:
    background _pd_surf("card", "#161224")
    padding (16, 12)

screen pd_stats_panel():
    zorder 190
    if _pd_opt("pd_stats_panel") and not _pd_opt("pd_choice_hints_off") and not renpy.get_screen("pd_menu"):
        $ pd_rows = _pd_stats_rows()
        $ pd_money = _pd_money_rows()
        if pd_rows or pd_money:
            frame:
                background _pd_surf("hud_stats", "#0e0b18eb")
                padding (14, 11)
                xalign 1.0
                yalign 0.0
                xoffset -14
                yoffset 14
                vbox:
                    spacing 6
                    hbox:
                        spacing 12
                        xfill True
                        text _pd_ui("Параметры", "Stats") style "pd_head" size 13 color "#c8b5ff" yalign 0.5
                        frame:
                            background _pd_surf("pill", "#241d3a")
                            padding (6, 1)
                            xalign 1.0
                            yalign 0.5
                            text "F8" style "pd_dim" size 10 color "#b8add6"
                    add Solid("#ffffff16", ysize=1)
                    for pd_name, pd_label, pd_val, pd_was in pd_money:
                        hbox:
                            spacing 12
                            text pd_label style "pd_text" size 13 xminimum 142 color "#d8d0ec"
                            text pd_val style "pd_head" size 13 color "#f5c451"
                    for pd_label, pd_val, pd_next in pd_rows:
                        hbox:
                            spacing 12
                            text pd_label style "pd_text" size 13 xminimum 142 color "#d8d0ec"
                            text pd_val style "pd_head" size 13 color "#5ee0a8"

screen pd_where():
    zorder 189
    key "K_F8" action ToggleScreen("pd_menu")
    if not _pd_opt("pd_where_off"):
        add _pd_new_marks
    if _pd_opt("pd_where_panel") and not _pd_opt("pd_where_off") and not renpy.get_screen("pd_menu"):
        $ pd_where = _pd_where_rows()
        if pd_where:
            frame:
                background _pd_surf("hud_where", "#0e0b18eb")
                padding (14, 11)
                xalign 0.0
                yalign 1.0
                xoffset 14
                yoffset -14
                xmaximum 560
                vbox:
                    spacing 6
                    hbox:
                        spacing 12
                        xfill True
                        text _pd_ui("Новые сцены", "New scenes") style "pd_head" size 13 color "#f5c451" yalign 0.5
                        frame:
                            background _pd_surf("pill", "#241d3a")
                            padding (6, 1)
                            xalign 1.0
                            yalign 0.5
                            text "F8" style "pd_dim" size 10 color "#b8add6"
                    add Solid("#ffffff16", ysize=1)
                    for pd_here, pd_room, pd_people, pd_exits in pd_where[:7]:
                        if pd_people:
                            text "[pd_room!q]: [pd_people!q]" style "pd_text" size 13 color ("#5ee0a8" if pd_here else "#e5dff5")

screen pd_toggle_row(pd_key, pd_ru, pd_en, pd_inverted=False, pd_hint_ru="", pd_hint_en=""):
    $ pd_on = _pd_opt(pd_key) != pd_inverted
    button:
        background (_pd_surf("card_on", "#1c1630") if pd_on else _pd_surf("card", "#151123"))
        hover_background _pd_surf("card_hover", "#231c3c")
        padding (14, 10)
        xfill True
        action Function(_pd_toggle, pd_key)
        hbox:
            spacing 14
            yalign 0.5
            frame:
                xysize (44, 24)
                yalign 0.5
                padding (0, 0)
                background (_pd_surf("sw_on", "#8b5cf6") if pd_on else _pd_surf("sw_off", "#1c172c"))
                add (_pd_surf("knob_on", Solid("#ffffff", xsize=16, ysize=16)) if pd_on else _pd_surf("knob_off", Solid("#988eb3", xsize=16, ysize=16))):
                    xalign (1.0 if pd_on else 0.0)
                    yalign 0.5
                    xoffset (-4 if pd_on else 4)
            vbox:
                yalign 0.5
                spacing 2
                text _pd_ui(pd_ru, pd_en) style "pd_text" size 15 color ("#ffffff" if pd_on else "#d8d0ec")
                if pd_hint_ru:
                    text _pd_ui(pd_hint_ru, pd_hint_en) style "pd_dim" size 12

screen pd_menu():
    zorder 200
    modal True
    style_prefix "pd"
    default pd_tab = ("where" if _pd_where_rows() is not None else "stats")
    key "K_ESCAPE" action Hide("pd_menu")
    key "mouseup_3" action Hide("pd_menu")
    add Solid("#06040cb2")
    frame:
        xalign 0.5
        yalign 0.5
        xsize 1044
        ysize 664
        padding (0, 0)
        background _pd_surf("win", "#0f0c1af5")
        vbox:
            xfill True
            yfill True
            frame:
                background None
                padding (16, 1, 16, 0)
                xfill True
                add _pd_surf("neon", Solid("#a77bff", ysize=3)) xfill True ysize 3
            frame:
                background None
                padding (24, 14, 24, 12)
                xfill True
                hbox:
                    xfill True
                    yalign 0.5
                    vbox:
                        spacing 2
                        hbox:
                            spacing 10
                            yalign 0.5
                            text _pd_ui("Помощник", "Helper") style "pd_head" size 21 yalign 0.5
                            frame:
                                background _pd_surf("pill", "#241d3a")
                                padding (8, 2)
                                yalign 0.5
                                text "F8" style "pd_dim" size 11 color "#cbb6ff"
                        text _pd_ui("Project Desktop · Esc или ПКМ — закрыть", "Project Desktop · Esc or RMB to close") style "pd_dim" size 12
                    hbox:
                        xalign 1.0
                        yalign 0.5
                        spacing 8
                        frame:
                            background _pd_surf("seg", "#0d0a16")
                            padding (4, 4)
                            hbox:
                                spacing 4
                                for pd_id, pd_ru, pd_en in [("where", "Куда идти", "Where to go"), ("stats", "Параметры", "Stats"), ("journal", "Журнал", "Journal"), ("cheats", "Читы", "Cheats"), ("settings", "Настройки", "Settings")]:
                                    textbutton _pd_ui(pd_ru, pd_en):
                                        style "pd_tab_btn"
                                        action SetScreenVariable("pd_tab", pd_id)
                                        selected pd_tab == pd_id
                        textbutton u"✕":
                            style "pd_close_btn"
                            yalign 0.5
                            action Hide("pd_menu")
            frame:
                background None
                padding (24, 0, 24, 0)
                xfill True
                add Solid("#ffffff14", ysize=1)
            frame:
                background None
                padding (24, 14, 24, 18)
                xfill True
                yfill True
                vbox:
                    spacing 12
                    if pd_tab == "where":
                        use pd_tab_where
                    elif pd_tab == "stats":
                        use pd_tab_stats
                    elif pd_tab == "journal":
                        use pd_tab_journal
                    elif pd_tab == "cheats":
                        use pd_tab_cheats
                    else:
                        use pd_tab_settings

screen pd_tab_where():
    $ pd_rows = _pd_where_rows()
    if pd_rows is None:
        frame:
            style "pd_card"
            xfill True
            vbox:
                spacing 4
                text _pd_ui("Карты событий нет", "No event map") style "pd_head" size 16
                text _pd_ui("В этой игре нет карты событий. Кнопки, за которыми новая сцена, отмечены жёлтым значком «!».", "This game has no event map. Buttons that lead to a new scene get a yellow «!» badge.") style "pd_dim" size 13
    elif not pd_rows:
        frame:
            style "pd_card"
            xfill True
            vbox:
                spacing 4
                text _pd_ui("Новых сцен сейчас нет", "No new scenes right now") style "pd_head" size 16
                text _pd_ui("Попробуйте другое время суток или следующий день — события в игре открываются по расписанию.", "Try another time of day or the next day: events unlock on a schedule.") style "pd_dim" size 13
    else:
        text _pd_ui("Сцены, которые вы ещё не видели, есть в %d местах. «Сцены» — к кому подойти, «Переходы» — куда пройти дальше." % len(pd_rows), "Unseen scenes in %d places. «Scenes» is who to talk to, «Exits» is where to go next." % len(pd_rows)) style "pd_dim" size 13
        vpgrid:
            cols 2
            spacing 10
            ysize 445
            draggable True
            mousewheel True
            scrollbars "vertical"
            side_spacing 8
            for pd_here, pd_room, pd_people, pd_exits in pd_rows:
                frame:
                    background (_pd_surf("card_here", "#14211e") if pd_here else _pd_surf("card", "#161224"))
                    padding (15, 12)
                    xsize 486
                    vbox:
                        spacing 6
                        hbox:
                            spacing 10
                            text pd_room style "pd_head" size 16
                            if pd_here:
                                frame:
                                    background _pd_surf("pill_g", "#5ee0a82a")
                                    padding (8, 2)
                                    yalign 0.5
                                    text _pd_ui("вы здесь", "you are here") style "pd_text" size 11 color "#5ee0a8"
                        if pd_people:
                            hbox:
                                spacing 8
                                text _pd_ui("Сцены", "Scenes") style "pd_dim" size 12 min_width 68 yalign 0.1
                                text pd_people style "pd_accent" size 14 xmaximum 378
                        if pd_exits:
                            hbox:
                                spacing 8
                                text _pd_ui("Переходы", "Exits") style "pd_dim" size 12 min_width 68 yalign 0.1
                                text pd_exits style "pd_text" size 13 color "#b7add0" xmaximum 378
    if pd_rows is not None:
        use pd_toggle_row("pd_where_panel", "Показывать короткий список поверх игры", "Show a short list over the game", False, "Внизу слева, пока окно закрыто", "Bottom left while this window is closed")

screen pd_tab_stats():
    $ pd_rows = _pd_stats_rows()
    $ pd_money = _pd_money_rows()
    if not pd_rows and not pd_money:
        frame:
            style "pd_card"
            xfill True
            vbox:
                spacing 4
                text _pd_ui("Параметров не нашлось", "No stats found") style "pd_head" size 16
                text _pd_ui("Игра не меняет отношения и характеристики в выборах — подсказкам тут нечего показать.", "The game does not change relationships or stats in its choices.") style "pd_dim" size 13
    else:
        text _pd_ui("То, что меняется от ваших выборов. Подсказки у вариантов ответа показывают, как именно.", "What your choices change. Hints on the options show how.") style "pd_dim" size 13
        vpgrid:
            cols 3
            spacing 10
            ysize 445
            mousewheel True
            scrollbars "vertical"
            side_spacing 8
            for pd_name, pd_label, pd_val, pd_was in pd_money:
                frame:
                    background _pd_surf("card_gold", "#181424")
                    padding (15, 12)
                    xsize 320
                    vbox:
                        spacing 6
                        text pd_label style "pd_dim" size 13 color "#e8d29d"
                        text pd_val style "pd_head" size 24 color "#f5c451"
            for pd_label, pd_val, pd_next in pd_rows:
                frame:
                    background _pd_surf("card", "#161224")
                    padding (15, 12)
                    xsize 320
                    vbox:
                        spacing 6
                        hbox:
                            xfill True
                            text pd_label style "pd_dim" size 13 color "#c2b8dc" yalign 0.5
                            if pd_next is not None:
                                frame:
                                    background _pd_surf("pill", "#241d3a")
                                    padding (8, 2)
                                    xalign 1.0
                                    yalign 0.5
                                    text (_pd_ui("порог ", "next ") + pd_next) style "pd_dim" size 11 color "#cbb6ff"
                        text pd_val style "pd_head" size 24 color "#5ee0a8"
                        if pd_next is not None:
                            $ pd_bw = _pd_bar_w(pd_val, pd_next, 290)
                            frame:
                                background _pd_surf("bar_bg", "#241d3a")
                                xysize (290, 5)
                                padding (0, 0)
                                if pd_bw > 0:
                                    frame:
                                        background (_pd_surf("bar_vi", "#a77bff") if pd_bw >= 290 else _pd_surf("bar_em", "#5ee0a8"))
                                        xysize (pd_bw, 5)
                                        padding (0, 0)
                        else:
                            null height 5
    use pd_toggle_row("pd_stats_panel", "Показывать параметры поверх игры", "Show stats over the game", False, "В правом верхнем углу", "Top right corner")

screen pd_tab_journal():
    $ pd_rows = _pd_journal_rows()
    if not pd_rows:
        frame:
            style "pd_card"
            xfill True
            vbox:
                spacing 4
                text _pd_ui("Выборов пока не было", "No choices yet") style "pd_head" size 16
                text _pd_ui("Здесь появятся ваши ответы за эту игровую сессию и то, к чему они вели.", "Your answers in this session and what they led to show up here.") style "pd_dim" size 13
    else:
        text _pd_ui("Последние выборы за эту сессию, новые сверху. В сейвы журнал не попадает.", "Recent choices this session, newest first. The journal is not saved.") style "pd_dim" size 13
        viewport:
            ysize 515
            mousewheel True
            draggable True
            scrollbars "vertical"
            side_spacing 8
            vbox:
                spacing 8
                for pd_cap, pd_line, pd_n in pd_rows:
                    frame:
                        background _pd_surf("card", "#161224")
                        xfill True
                        padding (15, 10)
                        vbox:
                            spacing 3
                            hbox:
                                spacing 10
                                text pd_cap style "pd_text" size 15 color "#ffffff" substitute False
                                if pd_n > 1:
                                    frame:
                                        background _pd_surf("pill", "#271f40")
                                        padding (7, 1)
                                        yalign 0.5
                                        text ("×%d" % pd_n) style "pd_dim" size 11 color "#cbb6ff"
                            if pd_line:
                                text pd_line style "pd_text" size 13 substitute False
                            else:
                                text _pd_ui("без заметных последствий", "no visible effect") style "pd_dim" size 12

screen pd_cheat_row(pd_name, pd_label, pd_val, pd_steps, pd_color, pd_next=None, pd_target=None, pd_was=None):
    $ pd_frz = _pd_cheat_frozen(pd_name)
    frame:
        background (_pd_surf("card_frz", "#141c2b") if pd_frz else _pd_surf("card", "#161224"))
        xfill True
        padding (14, 9)
        side "l r":
          xfill True
          hbox:
            spacing 10
            yalign 0.5
            text pd_label style "pd_text" size 15 min_width 220 yalign 0.5 color "#e8e2f8" substitute False
            text pd_val style "pd_head" size 17 color pd_color min_width 58 yalign 0.5 substitute False
            if pd_was is not None:
                frame:
                    background _pd_surf("pill", "#ffffff0c")
                    padding (8, 2)
                    yalign 0.5
                    text (_pd_ui("было ", "was ") + pd_was) style "pd_dim" size 11 yalign 0.5 substitute False
          hbox:
            spacing 6
            yalign 0.5
            if pd_next is not None:
                textbutton (_pd_ui("до порога ", "to ") + pd_next):
                    style "pd_button"
                    padding (10, 5)
                    background _pd_surf("pill_a", "#2c2419")
                    hover_background _pd_surf("pill_ah", "#4d3c1f")
                    action Function(_pd_cheat_set, pd_name, pd_target)
                    text_color "#f5c451"
                    text_hover_color "#ffffff"
                    yalign 0.5
            for pd_d in pd_steps:
                textbutton ("%+d" % pd_d):
                    style "pd_button"
                    padding (9, 5)
                    background (_pd_surf("pill_r", "#281822") if pd_d < 0 else _pd_surf("pill_g", "#162922"))
                    hover_background (_pd_surf("pill_rh", "#592530") if pd_d < 0 else _pd_surf("pill_gh", "#22543d"))
                    action Function(_pd_cheat_add, pd_name, pd_d)
                    text_color ("#f28b8b" if pd_d < 0 else "#5ee0a8")
                    text_hover_color "#ffffff"
                    yalign 0.5
            textbutton _pd_ui("Заморозить", "Freeze"):
                style "pd_button"
                padding (10, 5)
                background _pd_surf("btn", "#1d1830")
                hover_background _pd_surf("pill_b", "#283d59")
                selected_background _pd_surf("pill_b", "#2563eb")
                selected_hover_background _pd_surf("pill_bh", "#3b82f6")
                action Function(_pd_cheat_freeze, pd_name)
                selected pd_frz
                text_color ("#ffffff" if pd_frz else "#a89ec2")
                text_hover_color "#ffffff"
                yalign 0.5

screen pd_tab_cheats():
    $ pd_rows = _pd_cheat_rows()
    $ pd_money = _pd_money_rows()
    $ pd_changed = _pd_cheat_changed()
    $ pd_q = _pd_cheat_q()
    $ pd_found = _pd_cheat_search(pd_q)
    text _pd_ui("Меняют значения прямо в текущей игре. Перед этим лучше сохраниться.", "Change values in the current game. Save first.") style "pd_dim" size 13
    hbox:
        spacing 8
        textbutton _pd_ui("Открыть галерею и повторы", "Unlock gallery and replays") style "pd_button" action Function(_pd_cheat_gallery)
        textbutton _pd_ui("Пропуск непрочитанного", "Skip unread text") style "pd_button" action Function(_pd_cheat_skip) selected _preferences.skip_unseen
        textbutton _pd_ui("Консоль разработчика", "Developer console") style "pd_button" action Function(_pd_cheat_console) selected config.console
        if pd_changed:
            textbutton (_pd_ui("Вернуть как было (%d)", "Undo changes (%d)") % pd_changed) style "pd_button" background _pd_surf("pill_a", "#332818") hover_background _pd_surf("pill_ah", "#523f1e") action Function(_pd_cheat_undo) text_color "#f5c451"
    frame:
        background _pd_surf("card", "#141022")
        xfill True
        padding (14, 8)
        hbox:
            spacing 10
            xfill True
            yalign 0.5
            text _pd_ui("Поиск переменной:", "Search variable:") style "pd_dim" size 13 yalign 0.5
            button:
                background _pd_surf("input", "#0d0a16")
                hover_background _pd_surf("input_h", "#1b1530")
                padding (11, 5)
                xfill True
                action _pd_cheat_q_input.Toggle()
                hbox:
                    yalign 0.5
                    input value _pd_cheat_q_input length 40 style "pd_text" size 14 yalign 0.5
                    if not pd_q:
                        text _pd_ui("введите имя (от 2 букв)...", "type variable name...") style "pd_dim" size 13 color "#6b6285" yalign 0.5
            if pd_q:
                textbutton u"×" style "pd_button" padding (9, 3) action Function(_pd_cheat_q_clear) yalign 0.5
    viewport:
        ysize 415
        mousewheel True
        draggable True
        scrollbars "vertical"
        side_spacing 8
        vbox:
            spacing 7
            if pd_q and len(pd_q.strip()) >= 2:
                for pd_kind, pd_item in pd_found:
                    if pd_kind == u"num":
                        $ pd_n, pd_l, pd_v, pd_w = pd_item
                        use pd_cheat_row(pd_n, pd_l, pd_v, (-10, -1, 1, 10), "#5ee0a8", None, None, pd_w)
                    else:
                        $ pd_n, pd_l, pd_v, pd_w = pd_item
                        $ pd_frz = _pd_cheat_frozen(pd_n)
                        frame:
                            background (_pd_surf("card_frz", "#141c2b") if pd_frz else _pd_surf("card", "#161224"))
                            xfill True
                            padding (14, 9)
                            side "l r":
                              xfill True
                              hbox:
                                spacing 10
                                yalign 0.5
                                text pd_l style "pd_text" size 15 min_width 340 yalign 0.5 substitute False
                                frame:
                                    background (_pd_surf("pill_g", "#162922") if pd_v else _pd_surf("pill_r", "#281822"))
                                    padding (8, 2)
                                    yalign 0.5
                                    text ("True" if pd_v else "False") style "pd_head" size 12 color ("#5ee0a8" if pd_v else "#f28b8b") substitute False
                              hbox:
                                spacing 6
                                yalign 0.5
                                textbutton _pd_ui("Переключить", "Toggle"):
                                    style "pd_button"
                                    padding (10, 5)
                                    action Function(_pd_cheat_bool, pd_n)
                                    yalign 0.5
                                textbutton _pd_ui("Заморозить", "Freeze"):
                                    style "pd_button"
                                    padding (10, 5)
                                    background _pd_surf("btn", "#1d1830")
                                    hover_background _pd_surf("pill_b", "#283d59")
                                    selected_background _pd_surf("pill_b", "#2563eb")
                                    selected_hover_background _pd_surf("pill_bh", "#3b82f6")
                                    action Function(_pd_cheat_freeze, pd_n)
                                    selected pd_frz
                                    text_color ("#ffffff" if pd_frz else "#a89ec2")
                                    yalign 0.5
                if not pd_found:
                    text _pd_ui("Ничего не найдено.", "Nothing found.") style "pd_dim"
            else:
                for pd_name, pd_label, pd_val, pd_was in pd_money:
                    use pd_cheat_row(pd_name, pd_label, pd_val, (-1000, -100, 100, 1000, 10000), "#f5c451", None, None, pd_was)
                for pd_name, pd_label, pd_val, pd_next, pd_target, pd_was in pd_rows:
                    use pd_cheat_row(pd_name, pd_label, pd_val, (-10, -1, 1, 10), "#5ee0a8", pd_next, pd_target, pd_was)
                if not pd_rows and not pd_money:
                    text _pd_ui("Изменяемых параметров не нашлось — введите имя в поиске выше или откройте консоль.", "No auto-detected values — search above or use the console.") style "pd_dim"

screen pd_tab_settings():
    viewport:
        ysize 545
        mousewheel True
        scrollbars "vertical"
        side_spacing 8
        vbox:
            spacing 8
            if getattr(store, "_pd_tl_installed", False):
                $ pd_tl_tr, pd_tl_ex = store._pd_tl_stats()
                $ pd_tl_on = not bool(getattr(persistent, "pd_tl_off", False))
                $ pd_tl_cyr = not bool(getattr(persistent, "pd_tl_keep_font", False))
                frame:
                    background _pd_surf("card_tl", "#18132b")
                    xfill True
                    padding (15, 12)
                    side "l r":
                        xfill True
                        hbox:
                            spacing 10
                            yalign 0.5
                            text _pd_ui("Автоперевод (EN → RU)", "Auto-translate (EN → RU)") style "pd_head" size 15 yalign 0.5
                            frame:
                                background _pd_surf("pill", "#261e40")
                                padding (9, 3)
                                yalign 0.5
                                text ("%d / %d" % (pd_tl_tr, pd_tl_ex)) style "pd_dim" size 12 color "#cbb6ff"
                        hbox:
                            spacing 6
                            yalign 0.5
                            textbutton (_pd_ui("Вкл (F9)", "On (F9)") if pd_tl_on else _pd_ui("Выкл (F9)", "Off (F9)")) style "pd_button" action Function(store._pd_tl_toggle) selected pd_tl_on
                            textbutton (_pd_ui("Шрифт: кириллица", "Font: Cyrillic") if pd_tl_cyr else _pd_ui("Шрифт игры", "Game font")) style "pd_button" action Function(store._pd_tl_toggle_font) selected pd_tl_cyr
                            textbutton _pd_ui("Обновить словарь", "Reload dict") style "pd_button" action Function(store._pd_tl_reload)
            use pd_toggle_row("pd_choice_hints_off", "Подсказки у вариантов ответа", "Hints on choices", True, "+1 персонаж, −1 мораль, деньги, достижения, сцены", "+1 character, −1 morality, money, achievements, scenes")
            use pd_toggle_row("pd_hints_compact", "Коротко: только цифры", "Compact: numbers only", False, "Без названий параметров", "Without stat names")
            use pd_toggle_row("pd_hints_neutral_off", "Отмечать нейтральные варианты", "Mark neutral choices", True, "Показывать «только диалог», если выбор не меняет статы и сюжет", "Show «dialogue only» when a choice has no stat or story effect")
            use pd_toggle_row("pd_hints_locked_off", "Показывать закрытые варианты", "Show locked choices", True, "Серым, с тем, чего не хватает", "Greyed out, with what is missing")
            use pd_toggle_row("pd_hints_unlock_all", "Разблокировать закрытые варианты", "Unlock locked choices", False, "Делает серые варианты кликабельными (чит)", "Makes greyed-out choices clickable (cheat)")
            use pd_toggle_row("pd_hints_no_timer", "Останавливать таймер в выборах", "Pause timers during choices", False, "Чтобы успевать читать подсказки на выборах с таймером", "Gives you time to read hints on timed choices")
            use pd_toggle_row("pd_chosen_off", "Отмечать варианты, которые уже выбирали", "Mark options chosen before", True, "Серой пометкой «выбирали» — из прошлых прохождений", "A grey «chosen before» note from earlier playthroughs")
            use pd_toggle_row("pd_where_off", "Отмечать новые сцены", "Mark new scenes", True, "Значок «!» на кнопках и «новое» у вариантов ответа, за которыми то, что вы не видели", "A «!» badge on buttons and «new» on choices that lead to something you have not seen")
