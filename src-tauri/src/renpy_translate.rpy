init 998 python hide:
    import io
    import json
    import os
    import re
    import store

    try:
        text_type = unicode
    except NameError:
        text_type = str

    GAME_DIR = os.path.join(config.basedir, "game")
    STRINGS_PATH = os.path.join(GAME_DIR, "zz_pd_translate.strings.json")
    RU_PATH = os.path.join(GAME_DIR, "zz_pd_translate.ru.json")
    STATUS_PATH = os.path.join(GAME_DIR, "zz_pd_translate.status")
    EXTRACT_FLAG = os.path.join(GAME_DIR, "zz_pd_translate.extract")

    RE_LATIN = re.compile(r"[A-Za-z]")
    RE_CYRILLIC = re.compile(u"[\u0410-\u042f\u0430-\u044f\u0401\u0451]")
    RE_TAG = re.compile(r"\{[^{}]*\}")
    RE_INTERP = re.compile(r"\[[^\[\]]*\]")
    RE_PATH = re.compile(
        r"(?:^(?:images|audio|music|sound|sfx|voice|gui|fonts|video|movies|scripts|tl)/"
        r"|\.(?:png|jpe?g|webp|gif|bmp|ogg|mp3|wav|opus|flac|webm|mp4|ogv|ttf|otf|rpy|rpyc|rpa|json|txt|py)$"
        r"|^https?://|^#[0-9a-fA-F]{3,8}$)",
        re.I,
    )
    RE_IDENT = re.compile(r"^[a-z0-9_]+(?:_[a-z0-9_]+)+$")
    RE_CAMEL_IDENT = re.compile(r"^[a-z]+[A-Z][A-Za-z0-9]*$")
    RE_PY_STR = re.compile(
        r'(?:renpy\.notify|Character|DynamicCharacter|Notify|Confirm)\s*\(\s*(?:_\(\s*)?(["\'])((?:\\.|(?!\1).){2,400})\1'
    )
    RE_SL_STR = re.compile(r'^(?:_\(\s*)?(["\'])((?:\\.|(?!\1).)+)\1\s*\)?$')
    RE_STR_VAL = re.compile(r'^(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,40})\1\s*\)?$')
    RE_CHAR_CALL = re.compile(r'(?:Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])(\[?[A-Za-z_][\w \'-]*\]?)\1|([A-Za-z_]\w*))')
    RE_PY_ASSIGN_STR = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(["\'])([A-Za-z][A-Za-z \'-]{1,40})\2\s*$', re.M)
    RE_PY_ASSIGN_CHAR = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(?:Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])(\[?[A-Za-z_][\w \'-]*\]?)\2|([A-Za-z_]\w*))', re.M)

    TL_MAP = {}
    TL_META = {"extracted": 0, "translated": 0}
    ORIG_FONTS = {}

    def _to_text(v):
        if v is None:
            return u""
        if isinstance(v, text_type):
            return v
        try:
            return v.decode("utf-8", "ignore")
        except Exception:
            return text_type(v)

    def _is_translatable(s):
        if not isinstance(s, text_type):
            s = _to_text(s)
        st = s.strip()
        if not st or len(st) > 4000:
            return False
        if RE_CYRILLIC.search(st):
            return False
        if RE_PATH.search(st):
            return False
        plain = RE_TAG.sub(u"", st)
        plain = RE_INTERP.sub(u"", plain).strip()
        if not plain or not RE_LATIN.search(plain):
            return False
        if " " not in plain:
            if RE_IDENT.match(plain) or RE_CAMEL_IDENT.match(plain):
                return False
            if len(plain) == 1 and plain not in (u"I", u"A"):
                return False
        return True

    def _unescape_py(s):
        return (
            s.replace(u"\\n", u"\n")
            .replace(u"\\t", u"\t")
            .replace(u'\\"', u'"')
            .replace(u"\\'", u"'")
            .replace(u"\\\\", u"\\")
        )

    def _extract_sl_expr(expr, out):
        if not isinstance(expr, text_type):
            expr = _to_text(expr)
        m = RE_SL_STR.match(expr.strip())
        if m:
            val = _unescape_py(m.group(2))
            if _is_translatable(val):
                out.append(val)

    def _walk_sl(node, out):
        if node is None:
            return
        cname = node.__class__.__name__
        if cname == "SLDisplayable":
            disp = getattr(node, "displayable", None)
            dname = getattr(disp, "__name__", "") if disp is not None else ""
            if dname in ("_text", "Text", "text", "textbutton", "_textbutton", "label", "_label"):
                for pos in getattr(node, "positional", None) or ():
                    _extract_sl_expr(pos, out)
            for k, v in getattr(node, "keyword", None) or ():
                if k in ("tooltip", "alt", "text"):
                    _extract_sl_expr(v, out)
                elif k == "action" and isinstance(v, (str, text_type)):
                    for m in RE_PY_STR.finditer(_to_text(v)):
                        val = _unescape_py(m.group(2))
                        if _is_translatable(val):
                            out.append(val)
        for attr in ("children", "block"):
            ch = getattr(node, attr, None)
            if isinstance(ch, (list, tuple)):
                for c in ch:
                    _walk_sl(c, out)
            elif ch is not None:
                _walk_sl(ch, out)
        entries = getattr(node, "entries", None)
        if isinstance(entries, (list, tuple)):
            for entry in entries:
                if isinstance(entry, (list, tuple)) and len(entry) >= 2:
                    _walk_sl(entry[1], out)

    def _write_json(path, data):
        tmp = path + ".tmp"
        with io.open(tmp, "w", encoding="utf-8") as f:
            f.write(_to_text(json.dumps(data, ensure_ascii=False)))
        if os.path.exists(path):
            try:
                os.remove(path)
            except Exception:
                pass
        os.rename(tmp, path)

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
        seen = set()
        result = []
        items = []
        char_names = {}
        var_defaults = {}
        raw_char_refs = {}

        ast = renpy.ast
        stmts = getattr(renpy.game.script, "all_stmts", None) or ()
        for stmt in stmts:
            fn = _to_text(getattr(stmt, "filename", "") or "").replace(u"\\", u"/")
            if "zz_pd_" in fn or fn.startswith("renpy/common/") or fn.startswith("game/tl/") or fn.startswith("tl/") or "/tl/" in fn:
                continue
            cname = stmt.__class__.__name__
            if cname in ("Default", "Define"):
                vn = _to_text(getattr(stmt, "varname", "") or "").strip()
                src = _to_text(getattr(getattr(stmt, "code", None), "source", "") or "").strip()
                if vn and src:
                    ms = RE_STR_VAL.match(src)
                    if ms:
                        var_defaults[vn] = ms.group(2).strip()
                    else:
                        mc = RE_CHAR_CALL.search(src)
                        if mc:
                            raw_char_refs[vn] = (mc.group(2) or mc.group(3) or u"").strip()
            elif isinstance(stmt, ast.Python):
                src = _to_text(getattr(getattr(stmt, "code", None), "source", "") or "")
                if src:
                    for ms in RE_PY_ASSIGN_STR.finditer(src):
                        vn = ms.group(1)
                        if vn not in var_defaults:
                            var_defaults[vn] = ms.group(3).strip()
                    for mc in RE_PY_ASSIGN_CHAR.finditer(src):
                        vn = mc.group(1)
                        ref = (mc.group(3) or mc.group(4) or u"").strip()
                        if vn and ref and vn not in raw_char_refs:
                            raw_char_refs[vn] = ref

        def clean_char_ref(ref):
            if not ref or ref == u"None":
                return u""
            r = _to_text(ref).strip()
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
                    tn = clean_char_ref(_to_text(nm).strip())
                    if tn:
                        char_names[_to_text(k)] = tn
        except Exception:
            pass

        def resolve_who(who):
            if not who:
                return u""
            w = _to_text(who).strip()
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
            t = _to_text(s)
            if t not in seen and _is_translatable(t):
                seen.add(t)
                result.append(t)
                entry = {"t": t, "k": kind}
                if who:
                    entry["w"] = who
                items.append(entry)

        for stmt in stmts:
            fn = _to_text(getattr(stmt, "filename", "") or "").replace(u"\\", u"/")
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
                    _walk_sl(getattr(stmt, "screen", None), tmp)
                except Exception:
                    pass
                for s in tmp:
                    add(s, u"", u"ui")
            elif isinstance(stmt, ast.Python):
                src = _to_text(getattr(getattr(stmt, "code", None), "source", "") or "")
                if src:
                    for m in RE_PY_STR.finditer(src):
                        add(_unescape_py(m.group(2)), u"", u"ui")
            elif isinstance(stmt, ast.TranslateString):
                add(getattr(stmt, "old", None), u"", u"ui")

        for nm in char_names.values():
            add(nm, u"", u"name")

        TL_META["extracted"] = len(result)
        try:
            _write_json(STRINGS_PATH, {"version": 2, "total": len(result), "strings": result, "items": items})
        except Exception:
            pass
        if os.path.exists(EXTRACT_FLAG):
            try:
                os.remove(EXTRACT_FLAG)
            except Exception:
                pass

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
                with io.open(RU_PATH, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        if isinstance(v, (str, text_type)) and v:
                            TL_MAP[_to_text(k)] = _to_text(v)
            except Exception:
                pass
        TL_META["translated"] = len(TL_MAP)
        _write_status()

    def _lookup(s):
        if not TL_MAP or not s:
            return s
        t = _to_text(s)
        hit = TL_MAP.get(t)
        if hit is not None:
            return hit
        if u" {size=-" in t:
            head, sep, tail = t.partition(u" {size=-")
            hhit = TL_MAP.get(head)
            if hhit is not None:
                return hhit + sep + tail
        st = t.strip()
        if st != t:
            shit = TL_MAP.get(st)
            if shit is not None:
                lpad = t[: len(t) - len(t.lstrip())]
                rpad = t[len(t.rstrip()) :]
                return lpad + shit + rpad
        return s

    def _apply_font():
        use_cyr = (not getattr(persistent, "pd_tl_off", False)) and (
            not getattr(persistent, "pd_tl_keep_font", False)
        ) and bool(TL_MAP)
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
        if getattr(persistent, "pd_tl_off", False) or not TL_MAP:
            return s
        t = _to_text(s)
        if RE_CYRILLIC.search(t):
            return s
        return _lookup(t)

    config.replace_text = _pd_replace_text

    def _pd_tl_toggle():
        persistent.pd_tl_off = not bool(getattr(persistent, "pd_tl_off", False))
        _apply_font()
        _write_status()
        renpy.notify(u"Перевод RU: ВЫКЛ" if persistent.pd_tl_off else u"Перевод RU: ВКЛ")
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
