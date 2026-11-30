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
    SKIP_NAME = re.compile(r'(time|day_night|counter|rand|^_|^[ijk]$|^mission|^quest|^v\d+s\d+|^ep?\d+|^ch\d+|progress|once$|^profit)', re.I)
    # points["alexa"] += 1 / stats.love -= 2
    KEYED = re.compile(r'^\s*\$?\s*[A-Za-z_][\w\.]*\[\s*["\']([^"\']+)["\']\s*\]\s*([-+])=\s*(.+?)\s*$')
    # x = x + 1
    SELF = re.compile(r'^\s*\$?\s*([A-Za-z_][\w\.]*)\s*=\s*\1\s*([-+])\s*(.+?)\s*$')
    ACHIEVE = re.compile(r'achievement\.grant\(|renpy\.achievement\.grant\(')
    NOTIFY = re.compile(r'renpy\.notify\(\s*_?\(?\s*(["\'])(.+?)\1')
    NOTIFY_KEEP = re.compile(r'remember|like|love|hate|trust|angry|upset|happy|impress|disappoint|point|relationship|unlock', re.I)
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

    def pretty(leaf):
        low = leaf.lower()
        if low in PRETTY:
            return PRETTY[low]
        if "money" in low or "cash" in low:
            return PRETTY["money"]
        base = SUFFIX.sub("", leaf) or leaf
        base = re.sub(r'([a-z])([A-Z])', r'\1 \2', base).replace("_", " ").strip()
        # A lone name like "deborah" reads as a character: capitalize it.
        if " " not in base and base.islower():
            base = base.capitalize()
        return base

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
                    add(out, (text if len(text) <= 48 else text[:46] + u"…", u"#c9a8f0"))
                continue
            m = DELTA.match(s) or KEYED.match(s) or SELF.match(s)
            if not m:
                continue
            name, op, rhs = m.group(1), m.group(2), m.group(3).split("#")[0].strip()
            leaf = name.split(".")[-1]
            if SKIP_NAME.search(leaf) or "time" in rhs:
                continue
            label = pretty(leaf)
            amount = rhs if NUM.match(rhs) else u""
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
