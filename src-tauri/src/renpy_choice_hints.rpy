# Choice hints, installed by project-desktop.
# Appends the effects of each menu option (stat changes, rewards, danger) to
# its caption. Computed from the game's own script at runtime, nothing is
# saved into save files. To remove: delete this file and its .rpyc.

init 999 python hide:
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
    NUM = re.compile(r'^\d+(?:\.\d+)?$')
    NUM_ANY = re.compile(r'^-?\d+(?:\.\d+)?$')
    STR_LIT = re.compile(r'^(["\']).*\1$')
    BAD = re.compile(r'(?:^|_)(dead|death|game_?over|bad_?end|lose)(?:_|$)', re.I)
    MONEY = re.compile(r'\b(give|add|gain|take|spend|remove|pay)_?(money|gold|coins?)\s*\(\s*(\d+)', re.I)
    SKIP_NAME = re.compile(r'(time|day_night|counter|rand|^_|^[ijk]$|^mission|^quest|^v\d+s\d+|^ep?\d+|^ch\d+|progress|once$|^profit|\d|count|visited|^days?$|meter_?value|amount$|^temp)', re.I)
    # points["alexa"] += 1 / stats.love -= 2
    KEYED = re.compile(r'^\s*\$?\s*[A-Za-z_][\w\.]*\[\s*["\']([^"\']+)["\']\s*\]\s*([-+])=\s*(.+?)\s*$')
    # x = x + 1
    SELF = re.compile(r'^\s*\$?\s*([A-Za-z_][\w\.]*)\s*=\s*\1\s*([-+])\s*(.+?)\s*$')
    ACHIEVE = re.compile(r'achievement\.grant\(|renpy\.achievement\.grant\(')
    # renpy.notify("..."), plus games' own popups: notif(t__("Романтика +1")).
    NOTIFY = re.compile(r'\b(?:renpy\.)?(?:notif\w*|notify\w*|popup\w*|toast\w*|show_\w*notif\w*)\(\s*(?:\w+\(\s*)?(["\'])(.+?)\1', re.I)
    NOTIFY_KEEP = re.compile(u'remember|like|love|hate|trust|angry|upset|happy|impress|disappoint|point|relationship|unlock|[+\\-−]\\s*\\d', re.I)
    # rel_add("kelly", 1), lust_sub('mira', 2), change_love("anna", -1)
    CALL_DELTA = re.compile(r'\b([A-Za-z_]\w*)\(\s*["\'](\w+)["\']\s*,\s*([+-]?)\s*(\d+)\s*\)')
    CALL_VERB = re.compile(r'(add|inc|change|mod|give|raise|up|plus|gain|sub|dec|lower|remove|take|minus|down|lose|reduce)', re.I)
    CALL_NEG = re.compile(r'(sub|dec|lower|remove|take|minus|down|lose|reduce)', re.I)
    CALL_STEM_SKIP = ("", "rel", "relation", "relationship", "stat", "stats", "points", "point", "var", "value", "set")
    # mq_z_1.advance(), sq_f_1.go_to_step(3), quest.complete()
    QUEST = re.compile(r'\b(?:mq|sq|quest|mission|task)\w*\.(?:advance|go_to_step|complete|finish|next)\(', re.I)
    QUEST_WORD = u"квест ▸"
    SUFFIX = re.compile(r'(_?(relation(ship)?|rel|affection|aff))$', re.I)
    ACHIEVE_WORD = u"достижение"
    PRETTY = {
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
    }
    MC_TOKENS = ("mc", "player", "pc", "hero", "my")
    char_names = {}

    def russian():
        try:
            lang = (store._preferences.language or "").lower()
        except Exception:
            return False
        return lang.startswith("ru") or u"рус" in lang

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
        if f is None:
            return text
        try:
            return f(text)
        except Exception:
            return text

    def character_name(word):
        # Map a stat named after a character ("alexa") to the name the game
        # shows on screen, so it follows the game's own translation.
        if not char_names:
            char_names[None] = True
            for v in list(store_ns.values()):
                n = getattr(v, "name", None)
                is_char = isinstance(v, renpy.character.ADVCharacter)
                if is_char and isinstance(n, (text_type, str)) and n and "[" not in n:
                    char_names.setdefault(re.sub(r'\{[^}]*\}', '', n).lower(), n)
        n = char_names.get(word.lower())
        return tr(n) if n else None

    def pretty(leaf):
        low = leaf.lower()
        ru = russian()
        if ru and low in PRETTY:
            return PRETTY[low]
        if "money" in low or "cash" in low:
            return PRETTY["money"] if ru else u"money"
        base = SUFFIX.sub("", leaf) or leaf
        words = re.sub(r'([a-z])([A-Z])', r'\1 \2', base).replace("_", " ").split()
        if not words:
            return leaf
        if len(words) == 1:
            name = character_name(words[0])
            if name and (not ru or not re.search(u'[A-Za-z]', name)):
                return name
        if not ru:
            out = u" ".join(words)
            return out.capitalize() if len(words) == 1 and out.islower() else out
        mc = words[0].lower() in MC_TOKENS and len(words) > 1
        if mc:
            words = words[1:]
        # Dictionary word, else the game's own translation, else transliterate.
        single = len(words) == 1
        # The first word of "fairy_b" / "emilia_love" is usually a character.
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
        return u" ".join(parts) + (u" ГГ" if mc else u"")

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
        return word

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
        "ian": u"Иэн", "maggie": u"Мэгги", "jack": u"Джек", "mike": u"Майк", "william": u"Уильям",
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

    def add(out, hint):
        if hint not in out:
            out.append(hint)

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

    def line_hints(source, out, env):
        for line in source.splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            track(s, env)
            mm = MONEY.search(s)
            if mm:
                gain = mm.group(1).lower() in ("give", "add", "gain")
                add(out, ((u"+" if gain else MINUS) + mm.group(3) + u" " + GOLD_WORD,
                          GOOD if gain else BADC))
                continue
            if ACHIEVE.search(s):
                add(out, (ACHIEVE_WORD, u"#f0c75e"))
                continue
            mn = NOTIFY.search(s)
            if mn:
                text = mn.group(2)
                if NOTIFY_KEEP.search(text):
                    text = tr(text)
                    if re.search(u'[-−]\\s*\\d', text):
                        color = BADC
                    elif re.search(u'\\+\\s*\\d', text):
                        color = GOOD
                    else:
                        color = u"#c9a8f0"
                    add(out, (text if len(text) <= 48 else text[:46] + u"…", color))
                continue
            if QUEST.search(s):
                add(out, (QUEST_WORD, u"#7ab8f0"))
                continue
            mc = CALL_DELTA.search(s)
            if mc and CALL_VERB.search(mc.group(1)) and not SKIP_NAME.search(mc.group(2)):
                func, who, sign, num = mc.groups()
                neg = (sign == "-") != bool(CALL_NEG.search(func))
                stem = CALL_VERB.sub("", func).strip("_").lower()
                label = pretty(who)
                if stem not in CALL_STEM_SKIP:
                    label = label + u" " + pretty(stem).lower()
                add(out, ((MINUS if neg else u"+") + num + u" " + label, BADC if neg else GOOD))
                continue
            m = DELTA.match(s) or KEYED.match(s) or SELF.match(s)
            if not m:
                continue
            name, op, rhs = m.group(1), m.group(2), m.group(3).split("#")[0].strip()
            leaf = name.split(".")[-1]
            if SKIP_NAME.search(leaf) or "time" in rhs:
                continue
            amount = rhs if NUM.match(rhs) else u""
            if not amount and not re.search(r'money|gold|cash|hp|food', leaf, re.I):
                continue  # "x += amount" says nothing useful
            label = pretty(leaf)
            sign = u"+" if op == "+" else MINUS
            add(out, (sign + amount + u" " + label, GOOD if op == "+" else BADC))

    def walk(block, depth, seen, out, budget, env):
        for node in block or ():
            if budget[0] <= 0:
                return True
            budget[0] -= 1
            if isinstance(node, ast.Python):
                try:
                    line_hints(node.code.source, out, env)
                except Exception:
                    pass
            elif isinstance(node, ast.If):
                sub = pick_branch(node.entries, env)
                if sub is not None and walk(sub, depth, seen, out, budget, env):
                    return True
            elif isinstance(node, (ast.Menu, ast.Return)):
                return True
            elif isinstance(node, (ast.Jump, ast.Call)):
                target = node.target if isinstance(node, ast.Jump) else node.label
                if node.expression or not isinstance(target, (text_type, str)):
                    if isinstance(node, ast.Jump):
                        return True
                    continue
                if BAD.search(target):
                    add(out, (DANGER, BADC))
                if depth > 0 and target not in seen:
                    seen.add(target)
                    try:
                        lab = script.lookup(target)
                    except Exception:
                        lab = None
                    sub = getattr(lab, "block", None)
                    if sub:
                        walk(sub, depth - 1, seen, out, budget, env)
                if isinstance(node, ast.Jump):
                    return True
        return False

    def hints_for(node, idx):
        # Not cached: the branch taken depends on the current game state.
        out = []
        try:
            walk(node.items[idx][2], 2, set(), out, [400], {})
        except Exception:
            return []
        return out[:5]

    def fmt(hints):
        if not russian():
            en = {DANGER: u"danger", ACHIEVE_WORD: u"achievement", GOLD_WORD: u"gold", QUEST_WORD: u"quest ▸",
                  u"очк. навыка": u"skill points", u"макс. HP": u"max HP"}
            def to_en(t):
                if t in en:
                    return en[t]
                head, _, rest = t.partition(u" ")
                return head + u" " + en[rest] if rest in en else t
            hints = [(to_en(t), c) for t, c in hints]
        parts = [u"{color=%s}%s{/color}" % (c, t) for t, c in hints]
        return u"  {size=-6}" + u"  ".join(parts) + u"{/size}"

    orig = store.menu

    def hinted_menu(items, *args, **kwargs):
        try:
            if not getattr(store.persistent, "pd_choice_hints_off", False):
                node = script.lookup(renpy.game.context().current)
                if isinstance(node, ast.Menu):
                    new = []
                    for label, value in items:
                        idx = getattr(value, "value", value)
                        valid = isinstance(idx, int) and not isinstance(idx, bool)
                        if label and valid and 0 <= idx < len(node.items):
                            h = hints_for(node, idx)
                            if h:
                                # Translate first: Ren'Py looks the caption up by its
                                # exact source text, so an appended hint would
                                # otherwise drop the game back to its original language.
                                tr = getattr(renpy, "translate_string", None)
                                if tr is not None:
                                    try:
                                        label = tr(label)
                                    except Exception:
                                        pass
                                label = label + fmt(h)
                        new.append((label, value))
                    items = new
        except Exception:
            pass
        return orig(items, *args, **kwargs)

    store.menu = hinted_menu
    store._pd_choice_hints_for = hints_for

    # Report to project-desktop that the mod loaded and on which engine.
    try:
        import io, os
        with io.open(os.path.join(config.gamedir, "zz_pd_choice_hints.status"), "w", encoding="utf-8") as f:
            f.write(u"ok %s" % getattr(renpy, "version_only", ""))
    except Exception:
        pass
