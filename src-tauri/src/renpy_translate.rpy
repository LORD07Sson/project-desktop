init -1999 python:
    def _pd_tl_run_extract(early_exit):
        import io
        import json
        import os
        import re
        import store

        try:
            text_type = unicode
        except NameError:
            text_type = str

        game_dir = os.path.join(config.basedir, "game")
        strings_path = os.path.join(game_dir, "zz_pd_translate.strings.json")
        extract_flag = os.path.join(game_dir, "zz_pd_translate.extract")

        re_latin = re.compile(r"[A-Za-z]")
        re_cyrillic = re.compile(u"[\u0410-\u042f\u0430-\u044f\u0401\u0451]")
        re_tag = re.compile(r"\{[^{}]*\}")
        re_interp = re.compile(r"\[[^\[\]]*\]")
        re_path = re.compile(
            r"(?:^(?:images|audio|music|sound|sfx|voice|gui|fonts|video|movies|scripts|tl)/"
            r"|\.(?:png|jpe?g|webp|gif|bmp|ogg|mp3|wav|opus|flac|webm|mp4|ogv|ttf|otf|rpy|rpyc|rpa|json|txt|py)$"
            r"|^https?://|^#[0-9a-fA-F]{3,8}$)",
            re.I,
        )
        re_ident = re.compile(r"^[a-z0-9_]+(?:_[a-z0-9_]+)+$")
        re_camel = re.compile(r"^[a-z]+[A-Z][A-Za-z0-9]*$")
        re_py_str = re.compile(
            r'(?:renpy\.notify|Character|DynamicCharacter|Notify|Confirm)\s*\(\s*(?:_\(\s*)?(["\'])((?:\\.|(?!\1).){2,400})\1'
        )
        re_sl_str = re.compile(r'^(?:_\(\s*)?(["\'])((?:\\.|(?!\1).)+)\1\s*\)?$')
        re_str_val = re.compile(r'^(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,40})\1\s*\)?$')
        re_char_call = re.compile(r'(?:Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])(\[?[A-Za-z_][\w \'-]*\]?)\1|([A-Za-z_]\w*))')
        re_py_assign_str = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(["\'])([A-Za-z][A-Za-z \'-]{1,40})\2\s*$', re.M)
        re_py_assign_char = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(?:Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])(\[?[A-Za-z_][\w \'-]*\]?)\2|([A-Za-z_]\w*))', re.M)

        def to_text(v):
            if v is None:
                return u""
            if isinstance(v, text_type):
                return v
            try:
                return v.decode("utf-8", "ignore")
            except Exception:
                return text_type(v)

        def is_translatable(s):
            if not isinstance(s, text_type):
                s = to_text(s)
            st = s.strip()
            if not st or len(st) > 4000:
                return False
            if re_cyrillic.search(st):
                return False
            if re_path.search(st):
                return False
            plain = re_tag.sub(u"", st)
            plain = re_interp.sub(u"", plain).strip()
            if not plain or not re_latin.search(plain):
                return False
            if " " not in plain:
                if re_ident.match(plain) or re_camel.match(plain):
                    return False
                if len(plain) == 1 and plain not in (u"I", u"A"):
                    return False
            return True

        def unescape_py(s):
            return (
                s.replace(u"\\n", u"\n")
                .replace(u"\\t", u"\t")
                .replace(u'\\"', u'"')
                .replace(u"\\'", u"'")
                .replace(u"\\\\", u"\\")
            )

        def extract_sl_expr(expr, out):
            if not isinstance(expr, text_type):
                expr = to_text(expr)
            m = re_sl_str.match(expr.strip())
            if m:
                val = unescape_py(m.group(2))
                if is_translatable(val):
                    out.append(val)

        def walk_sl(node, out):
            if node is None:
                return
            cname = node.__class__.__name__
            if cname == "SLDisplayable":
                disp = getattr(node, "displayable", None)
                dname = getattr(disp, "__name__", "") if disp is not None else ""
                dlow = dname.lower()
                if dlow not in (
                    "add",
                    "sl2add",
                    "imagebutton",
                    "sl2imagebutton",
                    "imagemap",
                    "sl2imagemap",
                    "hotspot",
                    "hotbar",
                    "bar",
                    "vbar",
                    "sl2bar",
                    "sl2vbar",
                    "timer",
                    "key",
                ):
                    for pos in getattr(node, "positional", None) or ():
                        extract_sl_expr(pos, out)
                for k, v in getattr(node, "keyword", None) or ():
                    if k in ("tooltip", "alt", "text"):
                        extract_sl_expr(v, out)
                    elif k == "action" and isinstance(v, (str, text_type)):
                        for m in re_py_str.finditer(to_text(v)):
                            val = unescape_py(m.group(2))
                            if is_translatable(val):
                                out.append(val)
            for attr in ("children", "block"):
                ch = getattr(node, attr, None)
                if isinstance(ch, tuple) or hasattr(ch, "append"):
                    for c in ch:
                        walk_sl(c, out)
                elif ch is not None:
                    walk_sl(ch, out)
            entries = getattr(node, "entries", None)
            if isinstance(entries, tuple) or hasattr(entries, "append"):
                for entry in entries:
                    if (isinstance(entry, tuple) or hasattr(entry, "append")) and len(entry) >= 2:
                        walk_sl(entry[1], out)

        seen = set()
        result = []
        items = []
        char_names = {}
        var_defaults = {}
        raw_char_refs = {}

        ast = renpy.ast
        stmts = getattr(renpy.game.script, "all_stmts", None) or ()
        for stmt in stmts:
            fn = to_text(getattr(stmt, "filename", "") or "").replace(u"\\", u"/")
            if "zz_pd_" in fn or fn.startswith("renpy/common/") or fn.startswith("game/tl/") or fn.startswith("tl/") or "/tl/" in fn:
                continue
            cname = stmt.__class__.__name__
            if cname in ("Default", "Define"):
                vn = to_text(getattr(stmt, "varname", "") or "").strip()
                src = to_text(getattr(getattr(stmt, "code", None), "source", "") or "").strip()
                if vn and src:
                    ms = re_str_val.match(src)
                    if ms:
                        var_defaults[vn] = ms.group(2).strip()
                    else:
                        mc = re_char_call.search(src)
                        if mc:
                            raw_char_refs[vn] = (mc.group(2) or mc.group(3) or u"").strip()
            elif isinstance(stmt, ast.Python):
                src = to_text(getattr(getattr(stmt, "code", None), "source", "") or "")
                if src:
                    for ms in re_py_assign_str.finditer(src):
                        vn = ms.group(1)
                        if vn not in var_defaults:
                            var_defaults[vn] = ms.group(3).strip()
                    for mc in re_py_assign_char.finditer(src):
                        vn = mc.group(1)
                        ref = (mc.group(3) or mc.group(4) or u"").strip()
                        if vn and ref and vn not in raw_char_refs:
                            raw_char_refs[vn] = ref

        def clean_char_ref(ref):
            if not ref or ref == u"None":
                return u""
            r = to_text(ref).strip()
            if r.startswith(u"[") and r.endswith(u"]"):
                inner = r[1:-1].strip()
                if inner in var_defaults:
                    return var_defaults[inner]
                return inner[:1].upper() + inner[1:] if inner else u""
            if r in var_defaults:
                return var_defaults[r]
            return r

        for k, ref in raw_char_refs.items():
            resolved = clean_char_ref(ref)
            if resolved:
                char_names[k] = resolved

        try:
            for k, v in list(store.__dict__.items()):
                if k.startswith("_"):
                    continue
                nm = getattr(v, "name", None)
                if isinstance(nm, (str, text_type)) and (getattr(v, "kind", None) is not None or hasattr(v, "who_args")):
                    tn = clean_char_ref(to_text(nm).strip())
                    if tn:
                        char_names[to_text(k)] = tn
        except Exception:
            pass

        def resolve_who(who):
            if not who:
                return u""
            w = to_text(who).strip()
            if w in char_names:
                return char_names[w]
            if w in var_defaults:
                return var_defaults[w]
            if len(w) >= 2 and w[0] in (u'"', u"'") and w[-1] == w[0]:
                return clean_char_ref(w[1:-1].strip())
            return w

        def add(s, who=u"", kind=u"ui"):
            if not s:
                return
            t = to_text(s)
            if t not in seen and is_translatable(t):
                seen.add(t)
                result.append(t)
                entry = {"t": t, "k": kind}
                if who:
                    entry["w"] = who
                items.append(entry)

        for stmt in stmts:
            fn = to_text(getattr(stmt, "filename", "") or "").replace(u"\\", u"/")
            if "zz_pd_" in fn or fn.startswith("renpy/common/") or fn.startswith("game/tl/") or fn.startswith("tl/") or "/tl/" in fn:
                continue
            if isinstance(stmt, ast.Say):
                add(getattr(stmt, "what", None), resolve_who(getattr(stmt, "who", None)), u"say")
            elif isinstance(stmt, ast.Menu):
                for item in getattr(stmt, "items", None) or ():
                    if item and item[0]:
                        add(item[0], u"", u"menu")
            elif isinstance(stmt, ast.Screen):
                tmp = []
                try:
                    walk_sl(getattr(stmt, "screen", None), tmp)
                except Exception:
                    pass
                for s in tmp:
                    add(s, u"", u"ui")
            elif isinstance(stmt, ast.Python):
                src = to_text(getattr(getattr(stmt, "code", None), "source", "") or "")
                if src:
                    for m in re_py_str.finditer(src):
                        add(unescape_py(m.group(2)), u"", u"ui")
            elif isinstance(stmt, ast.TranslateString):
                add(getattr(stmt, "old", None), u"", u"ui")

        for nm in char_names.values():
            add(nm, u"", u"name")

        try:
            tmp_path = strings_path + ".tmp"
            with io.open(tmp_path, "w", encoding="utf-8") as f:
                f.write(to_text(json.dumps({"version": 2, "total": len(result), "strings": result, "items": items}, ensure_ascii=False)))
            if os.path.exists(strings_path):
                try:
                    os.remove(strings_path)
                except Exception:
                    pass
            os.rename(tmp_path, strings_path)
        except Exception:
            pass
        if os.path.exists(extract_flag):
            try:
                os.remove(extract_flag)
            except Exception:
                pass
        if early_exit:
            os._exit(0)
        return len(result)

    if os.path.exists(os.path.join(config.basedir, "game", "zz_pd_translate.extract")):
        _pd_tl_run_extract(True)

init 998 python hide:
    import io
    import json
    import os
    import re
    import store
    import time

    try:
        text_type = unicode
    except NameError:
        text_type = str

    GAME_DIR = os.path.join(config.basedir, "game")
    STRINGS_PATH = os.path.join(GAME_DIR, "zz_pd_translate.strings.json")
    RU_PATH = os.path.join(GAME_DIR, "zz_pd_translate.ru.json")
    STATUS_PATH = os.path.join(GAME_DIR, "zz_pd_translate.status")
    EXTRACT_FLAG = os.path.join(GAME_DIR, "zz_pd_translate.extract")

    RE_CYRILLIC = re.compile(u"[\u0410-\u042f\u0430-\u044f\u0401\u0451]")

    BUILTIN_UI = {
        u"Back": u"\u041d\u0430\u0437\u0430\u0434",
        u"History": u"\u0418\u0441\u0442\u043e\u0440\u0438\u044f",
        u"Skip": u"\u041f\u0440\u043e\u043f\u0443\u0441\u043a",
        u"Skipping": u"\u041f\u0440\u043e\u043f\u0443\u0441\u043a",
        u"Auto": u"\u0410\u0432\u0442\u043e",
        u"Save": u"\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c",
        u"Q.Save": u"\u0411.\u0421\u043e\u0445\u0440",
        u"Q.Load": u"\u0411.\u0417\u0430\u0433\u0440",
        u"Prefs": u"\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438",
        u"Preferences": u"\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438",
        u"Options": u"\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438",
        u"Load": u"\u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c",
        u"Start": u"\u041d\u0430\u0447\u0430\u0442\u044c",
        u"New Game": u"\u041d\u043e\u0432\u0430\u044f \u0438\u0433\u0440\u0430",
        u"Continue": u"\u041f\u0440\u043e\u0434\u043e\u043b\u0436\u0438\u0442\u044c",
        u"Main Menu": u"\u0413\u043b\u0430\u0432\u043d\u043e\u0435 \u043c\u0435\u043d\u044e",
        u"Return": u"\u041d\u0430\u0437\u0430\u0434",
        u"Gallery": u"\u0413\u0430\u043b\u0435\u0440\u0435\u044f",
        u"Music": u"\u041c\u0443\u0437\u044b\u043a\u0430",
        u"Help": u"\u041f\u043e\u043c\u043e\u0449\u044c",
        u"About": u"\u041e\u0431 \u0438\u0433\u0440\u0435",
        u"Quit": u"\u0412\u044b\u0445\u043e\u0434",
        u"Yes": u"\u0414\u0430",
        u"No": u"\u041d\u0435\u0442",
        u"Empty Slot": u"\u041f\u0443\u0441\u0442\u043e\u0439 \u0441\u043b\u043e\u0442",
        u"empty slot": u"\u043f\u0443\u0441\u0442\u043e\u0439 \u0441\u043b\u043e\u0442",
        u"Display": u"\u042d\u043a\u0440\u0430\u043d",
        u"Window": u"\u0412 \u043e\u043a\u043d\u0435",
        u"Fullscreen": u"\u041f\u043e\u043b\u043d\u044b\u0439 \u044d\u043a\u0440\u0430\u043d",
        u"Unseen Text": u"\u041d\u0435\u043f\u0440\u043e\u0447\u0438\u0442\u0430\u043d\u043d\u044b\u0439 \u0442\u0435\u043a\u0441\u0442",
        u"After Choices": u"\u041f\u043e\u0441\u043b\u0435 \u0432\u044b\u0431\u043e\u0440\u043e\u0432",
        u"Transitions": u"\u041f\u0435\u0440\u0435\u0445\u043e\u0434\u044b",
        u"Text Speed": u"\u0421\u043a\u043e\u0440\u043e\u0441\u0442\u044c \u0442\u0435\u043a\u0441\u0442\u0430",
        u"Auto-Forward Time": u"\u0410\u0432\u0442\u043e\u0447\u0442\u0435\u043d\u0438\u0435",
        u"Music Volume": u"\u0413\u0440\u043e\u043c\u043a\u043e\u0441\u0442\u044c \u043c\u0443\u0437\u044b\u043a\u0438",
        u"Sound Volume": u"\u0413\u0440\u043e\u043c\u043a\u043e\u0441\u0442\u044c \u0437\u0432\u0443\u043a\u043e\u0432",
        u"Voice Volume": u"\u0413\u0440\u043e\u043c\u043a\u043e\u0441\u0442\u044c \u0433\u043e\u043b\u043e\u0441\u0430",
        u"Mute All": u"\u0411\u0435\u0437 \u0437\u0432\u0443\u043a\u0430",
        u"Are you sure you want to quit?": u"\u0412\u044b \u0443\u0432\u0435\u0440\u0435\u043d\u044b, \u0447\u0442\u043e \u0445\u043e\u0442\u0438\u0442\u0435 \u0432\u044b\u0439\u0442\u0438?",
        u"Are you sure you want to overwrite your save?": u"\u041f\u0435\u0440\u0435\u0437\u0430\u043f\u0438\u0441\u0430\u0442\u044c \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u0435?",
        u"Are you sure you want to delete this save?": u"\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u044d\u0442\u043e \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u0435?",
        u"Loading will lose unsaved progress.\nAre you sure you want to do this?": u"\u041d\u0435\u0441\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u044b\u0439 \u043f\u0440\u043e\u0433\u0440\u0435\u0441\u0441 \u0431\u0443\u0434\u0435\u0442 \u043f\u043e\u0442\u0435\u0440\u044f\u043d.\n\u041f\u0440\u043e\u0434\u043e\u043b\u0436\u0438\u0442\u044c \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0443?",
    }

    TL_MAP = json.loads("{}")
    TL_META = json.loads('{"extracted": 0, "translated": 0, "mtime": 0.0, "checked": 0.0}')
    ORIG_FONTS = json.loads("{}")

    def _to_text(v):
        if v is None:
            return u""
        if isinstance(v, text_type):
            return v
        try:
            return v.decode("utf-8", "ignore")
        except Exception:
            return text_type(v)

    def _write_status():
        try:
            active = 0 if getattr(persistent, "pd_tl_off", False) else 1
            line = u"extracted=%d translated=%d active=%d\n" % (
                TL_META["extracted"],
                TL_META["translated"],
                active,
            )
            with io.open(STATUS_PATH, "w", encoding="utf-8") as f:
                f.write(line)
        except Exception:
            pass

    def _extract_strings():
        TL_META["extracted"] = _pd_tl_run_extract(False)

    def _load_meta_count():
        if os.path.exists(STRINGS_PATH):
            try:
                with io.open(STRINGS_PATH, "r", encoding="utf-8") as f:
                    d = json.load(f)
                TL_META["extracted"] = int(d.get("total", len(d.get("strings", ()))))
            except Exception:
                pass

    def _load_tl():
        TL_MAP.clear()
        if os.path.exists(RU_PATH):
            try:
                TL_META["mtime"] = float(os.path.getmtime(RU_PATH))
                with io.open(RU_PATH, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if hasattr(raw, "items"):
                    for k, v in raw.items():
                        if v and isinstance(v, (str, text_type)):
                            TL_MAP[_to_text(k)] = _to_text(v)
            except Exception:
                pass
        TL_META["checked"] = time.time()
        TL_META["translated"] = len(TL_MAP)
        _write_status()

    def _maybe_reload_tl():
        now = time.time()
        if now - TL_META["checked"] < 2.0:
            return
        TL_META["checked"] = now
        try:
            if os.path.exists(RU_PATH):
                mt = float(os.path.getmtime(RU_PATH))
                if mt != TL_META["mtime"] or not TL_MAP:
                    _load_tl()
        except Exception:
            pass

    def _lookup(s):
        if not s:
            return s
        _maybe_reload_tl()
        t = _to_text(s)
        hit = TL_MAP.get(t)
        if hit is None:
            hit = BUILTIN_UI.get(t)
        if hit is not None:
            return hit
        if u" {size=-" in t:
            head, sep, tail = t.partition(u" {size=-")
            hhit = TL_MAP.get(head) or BUILTIN_UI.get(head)
            if hhit is not None:
                return hhit + sep + tail
        st = t.strip()
        if st != t:
            shit = TL_MAP.get(st) or BUILTIN_UI.get(st)
            if shit is not None:
                lpad = t[: len(t) - len(t.lstrip())]
                rpad = t[len(t.rstrip()) :]
                return lpad + shit + rpad
        return s

    def _apply_font():
        use_cyr = (not getattr(persistent, "pd_tl_off", False)) and (
            not getattr(persistent, "pd_tl_keep_font", False)
        )
        try:
            if "default" not in ORIG_FONTS:
                ORIG_FONTS["default"] = getattr(style.default, "font", None)
            style.default.font = "DejaVuSans.ttf" if use_cyr else ORIG_FONTS["default"]
            gui_ns = getattr(store, "gui", None)
            if gui_ns is not None:
                for attr in (
                    "text_font",
                    "name_text_font",
                    "interface_text_font",
                    "button_text_font",
                    "choice_button_text_font",
                ):
                    if hasattr(gui_ns, attr):
                        if attr not in ORIG_FONTS:
                            ORIG_FONTS[attr] = getattr(gui_ns, attr)
                        setattr(gui_ns, attr, "DejaVuSans.ttf" if use_cyr else ORIG_FONTS[attr])
            try:
                style.rebuild()
            except Exception:
                pass
        except Exception:
            pass

    if os.path.exists(EXTRACT_FLAG) or not os.path.exists(STRINGS_PATH):
        _extract_strings()
    else:
        _load_meta_count()
    _load_tl()
    _apply_font()

    _prev_say_filter = getattr(config, "say_menu_text_filter", None)

    def _pd_say_filter(s):
        if callable(_prev_say_filter):
            try:
                s = _prev_say_filter(s)
            except Exception:
                pass
        if getattr(persistent, "pd_tl_off", False):
            return s
        return _lookup(s)

    config.say_menu_text_filter = _pd_say_filter

    _prev_replace_text = getattr(config, "replace_text", None)

    def _pd_replace_text(s):
        if callable(_prev_replace_text):
            try:
                s = _prev_replace_text(s)
            except Exception:
                pass
        if getattr(persistent, "pd_tl_off", False):
            return s
        t = _to_text(s)
        if RE_CYRILLIC.search(t):
            return s
        return _lookup(t)

    config.replace_text = _pd_replace_text

    def _pd_tl_toggle():
        persistent.pd_tl_off = not bool(getattr(persistent, "pd_tl_off", False))
        if not persistent.pd_tl_off:
            _load_tl()
        _apply_font()
        _write_status()
        renpy.notify(u"\u041f\u0435\u0440\u0435\u0432\u043e\u0434 RU: \u0412\u042b\u041a\u041b" if persistent.pd_tl_off else (u"\u041f\u0435\u0440\u0435\u0432\u043e\u0434 RU: \u0412\u041a\u041b (%d)" % TL_META["translated"]))
        renpy.restart_interaction()

    def _pd_tl_reload():
        _load_meta_count()
        _load_tl()
        _apply_font()
        renpy.notify(u"Словарь обновлён: %d строк" % TL_META["translated"])
        renpy.restart_interaction()

    def _pd_tl_toggle_font():
        persistent.pd_tl_keep_font = not bool(getattr(persistent, "pd_tl_keep_font", False))
        _apply_font()
        renpy.restart_interaction()

    def _pd_tl_stats():
        return (TL_META["translated"], TL_META["extracted"])

    store._pd_tl_installed = True
    store._pd_tl_toggle = _pd_tl_toggle
    store._pd_tl_toggle_font = _pd_tl_toggle_font
    store._pd_tl_reload = _pd_tl_reload
    store._pd_tl_stats = _pd_tl_stats
    store._pd_tl_apply_font = _apply_font
    store._pd_tl_lookup = _lookup

    try:
        config.underlay.append(renpy.Keymap(K_F9=_pd_tl_toggle))
    except Exception:
        pass
