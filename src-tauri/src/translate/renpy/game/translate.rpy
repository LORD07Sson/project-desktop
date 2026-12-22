init -1999 python:
    def _pd_tl_run_extract(early_exit):
        import ast as pyast
        import io
        import json
        import os
        import re
        import store
        import tokenize

        try:
            text_type = unicode
        except NameError:
            text_type = str

        game_dir = os.path.join(config.basedir, "game")
        strings_path = os.path.join(game_dir, "zz_pd_translate.strings.json")
        extract_flag = os.path.join(game_dir, "zz_pd_translate.extract")

        re_latin = re.compile(r"[A-Za-z]")
        re_two_latin = re.compile(r"[A-Za-z]{2}")
        re_not_text = re.compile(r"[/\\_]|\.(?:png|jpe?g|webp|gif|ogg|opus|mp3|wav|webm|mp4|avi|mkv|rpyc?|rpa|txt|json|ttf|otf|ttc|save)\b", re.I)
        re_cyrillic = re.compile(u"[\u0410-\u042f\u0430-\u044f\u0401\u0451]")
        # Русская буква внутри английского слова («Оh?») — опечатка автора, а не готовый перевод.
        re_lookalike = re.compile(u"(?<![\u0400-\u04ff])[\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0430\u0435\u043e\u0440\u0441\u0443\u0445]+(?=[A-Za-z])|(?<=[A-Za-z])[\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0430\u0435\u043e\u0440\u0441\u0443\u0445]+(?![\u0400-\u04ff])")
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
            r'(?:renpy\.notify|renpy\.input|renpy\.confirm|Character|DynamicCharacter|Notify|Confirm)\s*\(\s*(?:(?:prompt|message|name)\s*=\s*)?(?:_\(\s*)?(["\'])((?:\\.|(?!\1).){2,400})\1'
        )
        re_py_input_def = re.compile(
            r'renpy\.input\s*\([^)]*\bdefault\s*=\s*(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,30})\1'
        )
        re_sl_str = re.compile(r'^(?:_\(\s*)?(["\'])((?:\\.|(?!\1).)+)\1\s*\)?$')
        re_str_val = re.compile(r'^(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,40})\1\s*\)?$')
        re_char_call = re.compile(r'(Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])((?:\\.|(?!\2)[^\\])*)\2|([A-Za-z_]\w*))')
        re_char_image = re.compile(r'\bimage\s*=\s*(["\'])([^"\']+)\1')
        re_char_dyn = re.compile(r'\bdynamic\s*=\s*True\b')
        re_char_paren = re.compile(r'\bwhat_prefix\s*=\s*(["\'])\s*\(')
        re_py_assign_str = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,40})\2\s*\)?\s*$', re.M)
        re_py_assign_char = re.compile(r'^\s*([A-Za-z_]\w*)\s*=\s*(Dynamic)?Character\s*\(\s*(?:_\(\s*)?(?:(["\'])((?:\\.|(?!\3)[^\\])*)\3|([A-Za-z_]\w*))', re.M)
        re_py_char_rename = re.compile(r'^\s*([A-Za-z_]\w*)\.name\s*=\s*(?:_\(\s*)?(["\'])([A-Za-z][A-Za-z \'-]{1,40})\2\s*\)?\s*$', re.M)
        re_class = re.compile(r"^\s*class\s+(\w+)", re.M)
        re_class_label = re.compile(r"\b([A-Z]\w*)\s*\(\s*([\"'])([A-Z][a-z]{2,})\2\s*,")
        re_interp_name = re.compile(r'\[([A-Za-z_]\w*)\]')
        placeholder_names = set((
            u"?", u"??", u"???", u"????", u"unknown", u"stranger", u"voice",
            u"mysterious", u"mysterious voice", u"mysterious girl", u"mysterious woman",
            u"mysterious man", u"someone", u"nobody", u"woman", u"man", u"girl", u"boy", u"guy",
            u"student", u"person",
        ))
        def is_placeholder_name(name):
            if not name:
                return True
            t = to_text(name).strip()
            if not t:
                return True
            low = t.lower()
            if low in placeholder_names:
                return True
            return all(c in u"?._-* " for c in t)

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
            if re_cyrillic.search(re_lookalike.sub(u"", st)):
                return False
            if re_path.search(st):
                return False
            plain = st
            while True:
                next_plain = re_tag.sub(u"", plain)
                next_plain = re_interp.sub(u"", next_plain)
                if next_plain == plain:
                    break
                plain = next_plain
            plain = plain.strip()
            if not plain or not re_latin.search(plain):
                return False
            if " " not in plain:
                if re_ident.match(plain) or re_camel.match(plain):
                    return False
                if len(plain) == 1 and plain not in (u"I", u"A"):
                    return False
            return True

        def unescape_py(s):
            return re.sub(
                r'\\([nt"\'\\])',
                lambda m: {u"n": u"\n", u"t": u"\t", u'"': u'"', u"'": u"'", u"\\": u"\\"}[m.group(1)],
                s,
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
        script = []
        char_names = {}
        char_images = {}
        char_is_dyn = {}
        char_is_thought = {}
        var_defaults = {}
        raw_char_refs = {}

        def fmt_node_id(name):
            if name is None:
                return u""
            if isinstance(name, tuple):
                return u"|".join(to_text(x) for x in name)
            return to_text(name)

        def is_thought_text(s):
            plain = re_tag.sub(u"", to_text(s)).strip()
            if len(plain) >= 3 and plain.startswith(u"(") and plain.endswith(u")"):
                depth = 0
                for idx, ch in enumerate(plain):
                    if ch == u"(":
                        depth += 1
                    elif ch == u")":
                        depth -= 1
                        if depth == 0 and idx < len(plain) - 1:
                            return False
                return depth == 0
            return False

        ast = renpy.ast
        stmts = getattr(renpy.game.script, "all_stmts", None) or ()
        filtered_stmts = []
        for idx, stmt in enumerate(stmts):
            fn = to_text(getattr(stmt, "filename", "") or "").replace(u"\\", u"/")
            if "zz_pd_" in fn or fn.startswith("renpy/common/") or fn.startswith("game/tl/") or fn.startswith("tl/") or "/tl/" in fn:
                continue
            filtered_stmts.append((idx, fn, stmt))
            cname = stmt.__class__.__name__
            if cname in ("Default", "Define"):
                vn = to_text(getattr(stmt, "varname", "") or "").strip()
                src = to_text(getattr(getattr(stmt, "code", None), "source", "") or "").strip()
                if vn and src:
                    ms = re_str_val.match(src)
                    if ms:
                        val = ms.group(2).strip()
                        if (cname == "Default" or vn not in var_defaults or is_placeholder_name(var_defaults.get(vn))) and not is_placeholder_name(val):
                            var_defaults[vn] = val
                        elif vn not in var_defaults:
                            var_defaults[vn] = val
                    else:
                        mc = re_char_call.search(src)
                        if mc:
                            is_d = bool(mc.group(1)) or bool(re_char_dyn.search(src))
                            ref = (unescape_py(mc.group(3)) if mc.group(3) is not None else (mc.group(4) or u"")).strip()
                            if u"[" in ref and u"]" in ref:
                                is_d = True
                            raw_char_refs[vn] = ref
                            if is_d:
                                char_is_dyn[vn] = True
                            mi = re_char_image.search(src)
                            if mi:
                                char_images[vn] = mi.group(2).strip().lower()
                            if re_char_paren.search(src):
                                char_is_thought[vn] = True
            elif isinstance(stmt, ast.Python):
                src = to_text(getattr(getattr(stmt, "code", None), "source", "") or "")
                if src:
                    for ms in re_py_assign_str.finditer(src):
                        vn = ms.group(1)
                        val = ms.group(3).strip()
                        if val not in (u"Me", u"me") and (vn not in var_defaults or (is_placeholder_name(var_defaults[vn]) and not is_placeholder_name(val))):
                            var_defaults[vn] = val
                    for mc in re_py_assign_char.finditer(src):
                        vn = mc.group(1)
                        is_d = bool(mc.group(2)) or bool(re_char_dyn.search(src))
                        ref = (unescape_py(mc.group(4)) if mc.group(4) is not None else (mc.group(5) or u"")).strip()
                        if u"[" in ref and u"]" in ref:
                            is_d = True
                        if vn and ref and (vn not in raw_char_refs or (is_placeholder_name(raw_char_refs[vn]) and not is_placeholder_name(ref))):
                            raw_char_refs[vn] = ref
                            if is_d:
                                char_is_dyn[vn] = True
                            mi = re_char_image.search(src)
                            if mi:
                                char_images[vn] = mi.group(2).strip().lower()
                            if re_char_paren.search(src):
                                char_is_thought[vn] = True
                    for mr in re_py_char_rename.finditer(src):
                        vn = mr.group(1)
                        val = mr.group(3).strip()
                        if vn and val and not is_placeholder_name(val) and (vn not in raw_char_refs or is_placeholder_name(raw_char_refs[vn])):
                            raw_char_refs[vn] = val

        def clean_char_ref(ref):
            if not ref or ref == u"None":
                return u""
            r = to_text(ref).strip()
            if u"[" in r and u"]" in r:
                def _repl_var(m):
                    inner = m.group(1).strip()
                    if inner in var_defaults:
                        return var_defaults[inner]
                    try:
                        sv = getattr(store, inner, None)
                        if isinstance(sv, (str, text_type)) and sv.strip():
                            return to_text(sv).strip()
                    except Exception:
                        pass
                    return inner[:1].upper() + inner[1:] if inner else u""
                return re_interp_name.sub(_repl_var, r).strip()
            if r in var_defaults:
                return var_defaults[r]
            return r

        for k, ref in raw_char_refs.items():
            resolved = clean_char_ref(ref)
            if resolved:
                char_names[k] = resolved
                if u"thought" in resolved.lower():
                    char_is_thought[k] = True

        char_colors = {}
        try:
            for k, v in list(store.__dict__.items()):
                if k.startswith("_"):
                    continue
                nm = getattr(v, "name", None)
                if isinstance(nm, (str, text_type)) and (getattr(v, "kind", None) is not None or hasattr(v, "who_args")):
                    tk = to_text(k)
                    raw_nm = to_text(nm).strip()
                    if getattr(v, "dynamic", False) or (u"[" in raw_nm and u"]" in raw_nm):
                        char_is_dyn[tk] = True
                    img_tag = getattr(v, "image_tag", None)
                    if isinstance(img_tag, (str, text_type)) and img_tag.strip():
                        char_images[tk] = to_text(img_tag).strip().lower()
                    wp = getattr(v, "what_prefix", None)
                    if isinstance(wp, (str, text_type)) and wp.strip().startswith(u"("):
                        char_is_thought[tk] = True
                    wa = getattr(v, "who_args", None)
                    if isinstance(wa, dict):
                        col = wa.get("color")
                        if isinstance(col, (str, text_type)):
                            c_norm = to_text(col).strip().lower()
                            if c_norm and c_norm not in (u"#fff", u"#ffffff", u"#000", u"#000000", u"white", u"black"):
                                char_colors[tk] = c_norm
                    tn = clean_char_ref(raw_nm)
                    if tn and not (tk in char_names and not is_placeholder_name(char_names[tk]) and is_placeholder_name(tn)):
                        char_names[tk] = tn
                        if u"thought" in tn.lower():
                            char_is_thought[tk] = True
        except Exception:
            pass

        color_to_real = {}
        for tk, col in char_colors.items():
            nm = char_names.get(tk)
            if nm and not is_placeholder_name(nm):
                color_to_real.setdefault(col, set()).add(nm)
        real_by_low = {}
        for tk, nm in char_names.items():
            if not is_placeholder_name(nm):
                real_by_low[tk.lower()] = nm
                real_by_low[nm.lower()] = nm
        for tk, nm in list(char_names.items()):
            if not is_placeholder_name(nm):
                continue
            col = char_colors.get(tk)
            if col and len(color_to_real.get(col, ())) == 1:
                char_names[tk] = next(iter(color_to_real[col]))
                continue
            base_k = re.sub(r'(?:_?(?:unk|unknown|mystery|q|hidden|anon|stranger|\?))$', '', tk, flags=re.I)
            if base_k and base_k != tk and base_k.lower() in real_by_low:
                char_names[tk] = real_by_low[base_k.lower()]
                continue
            parts = [re.sub(r'\d+$', '', p).lower() for p in tk.split(u"_") if p]
            matched_nm = None
            for p in parts:
                if len(p) >= 3 and p in real_by_low:
                    matched_nm = real_by_low[p]
                    break
            if matched_nm:
                char_names[tk] = matched_nm
                continue
            if any(p in (u"woman", u"girl", u"lady", u"female") for p in parts):
                char_names[tk] = u"Woman"
            elif any(p in (u"man", u"boy", u"guy", u"male") for p in parts):
                char_names[tk] = u"Man"

        img_tag_to_name = {}
        for tk, tag in char_images.items():
            nm = char_names.get(tk)
            if tag and nm and not is_placeholder_name(nm):
                img_tag_to_name.setdefault(tag, nm)
        for tk, nm in char_names.items():
            if not is_placeholder_name(nm):
                if len(tk) >= 3:
                    img_tag_to_name.setdefault(tk.lower(), nm)
                if len(nm) >= 3:
                    img_tag_to_name.setdefault(nm.lower(), nm)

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

        def add(s, who=u"", kind=u"ui", emo=u"", ctx=u""):
            if not s:
                return
            t = to_text(s)
            if t not in seen and is_translatable(t):
                seen.add(t)
                result.append(t)
                entry = {"t": t, "k": kind}
                if who:
                    entry["w"] = who
                if emo:
                    entry["e"] = emo
                if ctx:
                    entry["c"] = ctx
                items.append(entry)

        def imspec_parts(stmt_obj):
            imspec = getattr(stmt_obj, "imspec", None)
            if not imspec or not imspec[0]:
                return ()
            return tuple(to_text(x).strip().lower() for x in imspec[0] if x)

        child_ids = set()
        for _, _, stmt in filtered_stmts:
            if isinstance(stmt, ast.Menu):
                for item in getattr(stmt, "items", None) or ():
                    if len(item) >= 3 and item[2]:
                        for c in item[2]:
                            child_ids.add(id(c))
            elif isinstance(stmt, ast.If):
                for entry in getattr(stmt, "entries", None) or ():
                    if len(entry) >= 2 and entry[1]:
                        for c in entry[1]:
                            child_ids.add(id(c))
            else:
                blk = getattr(stmt, "block", None)
                if isinstance(blk, tuple) or hasattr(blk, "append"):
                    for c in blk:
                        child_ids.add(id(c))

        by_file = {}
        for idx, fn, stmt in filtered_stmts:
            if id(stmt) not in child_ids:
                by_file.setdefault(fn, []).append((idx, stmt))

        visited = set()
        walk_state = {
            "label": u"",
            "label_low": u"",
            "scene": u"",
            "sprites": {},
            "menu_id": 0,
            "branch_id": 0,
        }

        def walk_block(block_stmts, fn, cur_b, parent_b):
            if not block_stmts:
                return
            for stmt in block_stmts:
                sid = id(stmt)
                if sid in visited:
                    continue
                visited.add(sid)
                if isinstance(stmt, ast.Label):
                    lbl = to_text(getattr(stmt, "name", "") or "").strip()
                    walk_state["label"] = lbl
                    walk_state["label_low"] = lbl.lower()
                    walk_state["sprites"] = {}
                    walk_block(getattr(stmt, "block", None), fn, 0, 0)
                elif isinstance(stmt, ast.Scene):
                    parts = imspec_parts(stmt)
                    walk_state["sprites"] = {}
                    walk_state["scene"] = u" ".join(parts)
                elif isinstance(stmt, ast.Show):
                    spec = (getattr(stmt, "imspec", None) or ((),))[0] or ()
                    if len(spec) > 1 and to_text(spec[0]) == u"text":
                        shown = []
                        extract_sl_expr(u" ".join(to_text(x) for x in spec[1:]), shown)
                        for s in shown:
                            add(s, u"", u"say")
                    parts = imspec_parts(stmt)
                    if parts:
                        walk_state["sprites"][parts[0]] = u" ".join(parts[1:])
                elif isinstance(stmt, ast.Hide):
                    parts = imspec_parts(stmt)
                    if parts and parts[0] in walk_state["sprites"]:
                        del walk_state["sprites"][parts[0]]
                elif isinstance(stmt, ast.Say):
                    raw_who = to_text(getattr(stmt, "who", None) or "").strip()
                    who = resolve_who(raw_who)
                    if is_placeholder_name(who):
                        if len(walk_state["sprites"]) == 1:
                            only_tag = next(iter(walk_state["sprites"].keys()))
                            mapped = img_tag_to_name.get(only_tag)
                            if mapped:
                                who = mapped
                        elif walk_state["scene"]:
                            sc_hits = set()
                            for tok in re.split(r"[^a-z]+", walk_state["scene"]):
                                if len(tok) >= 3 and tok in img_tag_to_name:
                                    sc_hits.add(img_tag_to_name[tok])
                            if len(sc_hits) == 1:
                                who = next(iter(sc_hits))
                    what = to_text(getattr(stmt, "what", None) or "")
                    if not what:
                        continue
                    say_attrs = getattr(stmt, "attributes", None) or ()
                    emo_parts = [to_text(a).strip().lower() for a in say_attrs if a]
                    img_tag = char_images.get(raw_who) or u""
                    sp = (
                        (walk_state["sprites"].get(img_tag) if img_tag else u"")
                        or walk_state["sprites"].get(raw_who.lower())
                        or walk_state["sprites"].get(who.lower())
                        or u""
                    )
                    if sp:
                        emo_parts.append(sp)
                    emo = u" ".join(emo_parts).strip()
                    ctx = (walk_state["scene"] + u" " + walk_state["label_low"]).strip()
                    add(what, who, u"say", emo, ctx)
                    skind = u"say" if raw_who else u"narr"
                    sentry = {
                        "id": fmt_node_id(getattr(stmt, "name", None)),
                        "f": fn,
                        "l": int(getattr(stmt, "linenumber", 0) or 0),
                        "s": walk_state["label"],
                        "k": skind,
                        "w": who,
                        "v": raw_who,
                        "t": what,
                        "e": emo,
                        "m": 0,
                        "n": 0,
                        "b": cur_b,
                        "pb": parent_b,
                    }
                    if not is_translatable(what):
                        sentry["x"] = 1
                    if char_is_dyn.get(raw_who):
                        sentry["dyn"] = 1
                    if char_is_thought.get(raw_who) or is_thought_text(what):
                        sentry["th"] = 1
                    script.append(sentry)
                elif isinstance(stmt, ast.Menu):
                    walk_state["menu_id"] += 1
                    my_m = walk_state["menu_id"]
                    mitems = getattr(stmt, "items", None) or ()
                    has_caption = False
                    for item in mitems:
                        if item and item[0] and (len(item) < 3 or item[2] is None):
                            has_caption = True
                            break
                    if not has_caption and script:
                        prev_s = script[-1]
                        if (
                            prev_s["f"] == fn
                            and prev_s["s"] == walk_state["label"]
                            and prev_s["b"] == cur_b
                            and prev_s["m"] == 0
                            and prev_s["k"] in (u"say", u"narr")
                        ):
                            prev_s["m"] = my_m
                    choice_n = 0
                    base_sprites = dict(walk_state["sprites"])
                    menu_id_str = fmt_node_id(getattr(stmt, "name", None))
                    menu_line = int(getattr(stmt, "linenumber", 0) or 0)
                    for item in mitems:
                        if not item:
                            continue
                        ctext = to_text(item[0] or "") if item[0] else u""
                        cblock = item[2] if len(item) >= 3 else None
                        if cblock is None:
                            if ctext:
                                add(ctext, u"", u"menu")
                                sentry = {
                                    "id": menu_id_str,
                                    "f": fn,
                                    "l": menu_line,
                                    "s": walk_state["label"],
                                    "k": u"menu",
                                    "w": u"",
                                    "v": u"",
                                    "t": ctext,
                                    "e": u"",
                                    "m": my_m,
                                    "n": 0,
                                    "b": cur_b,
                                    "pb": parent_b,
                                }
                                if not is_translatable(ctext):
                                    sentry["x"] = 1
                                script.append(sentry)
                        else:
                            choice_n += 1
                            if ctext:
                                add(ctext, u"", u"menu")
                                sentry = {
                                    "id": menu_id_str,
                                    "f": fn,
                                    "l": menu_line,
                                    "s": walk_state["label"],
                                    "k": u"menu",
                                    "w": u"",
                                    "v": u"",
                                    "t": ctext,
                                    "e": u"",
                                    "m": my_m,
                                    "n": choice_n,
                                    "b": cur_b,
                                    "pb": parent_b,
                                }
                                if not is_translatable(ctext):
                                    sentry["x"] = 1
                                script.append(sentry)
                            walk_state["branch_id"] += 1
                            cb = walk_state["branch_id"]
                            walk_state["sprites"] = dict(base_sprites)
                            walk_block(cblock, fn, cb, cur_b)
                    walk_state["sprites"] = base_sprites
                elif isinstance(stmt, ast.If):
                    base_sprites = dict(walk_state["sprites"])
                    for entry in getattr(stmt, "entries", None) or ():
                        if len(entry) >= 2 and entry[1]:
                            walk_state["branch_id"] += 1
                            cb = walk_state["branch_id"]
                            walk_state["sprites"] = dict(base_sprites)
                            walk_block(entry[1], fn, cb, cur_b)
                    walk_state["sprites"] = base_sprites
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
                        for md in re_py_input_def.finditer(src):
                            add(unescape_py(md.group(2)).strip(), u"", u"name")
                elif isinstance(stmt, ast.TranslateString):
                    add(getattr(stmt, "old", None), u"", u"ui")
                else:
                    blk = getattr(stmt, "block", None)
                    if isinstance(blk, tuple) or hasattr(blk, "append"):
                        walk_block(blk, fn, cur_b, parent_b)

        for fn in sorted(by_file.keys()):
            roots = [x[1] for x in by_file[fn]]
            walk_block(roots, fn, 0, 0)

        def code_literals(src):
            try:
                before = key_open = u""
                for tok in tokenize.generate_tokens(io.StringIO(to_text(src)).readline):
                    if tok[0] != tokenize.STRING:
                        if tok[0] == tokenize.NAME:
                            key_open, before = to_text(tok[1]), u""
                        elif tok[1] in (u":", u"="):
                            key_open, before = u"", key_open.lower()
                        elif tok[0] == tokenize.OP:
                            key_open = before = u""
                        continue
                    quoted = tok[1]
                    body = quoted.lstrip("rRuUfFbB")
                    prefix = quoted[:len(quoted) - len(body)].lower()
                    if "f" in prefix:
                        if "{" in body:
                            continue
                        quoted = prefix.replace("f", "") + body
                    try:
                        val = pyast.literal_eval(quoted)
                    except Exception:
                        continue
                    if not isinstance(val, (str, text_type)):
                        continue
                    val = to_text(val)
                    plain = re_interp.sub(u"", re_tag.sub(u" ", val)).strip()
                    keyed = before in (u"text", u"title", u"label", u"message", u"prompt", u"description", u"desc", u"caption", u"tooltip", u"hint", u"question", u"answer", u"reply")
                    before, key_open = u"", val
                    if (u" " in plain or keyed and not re.match(r"^[a-z0-9]+$", plain)) and re_two_latin.search(plain) and not plain.startswith(u"<") and not re_not_text.search(plain):
                        add(val, u"", u"ui")
            except Exception:
                pass

        def class_labels(src):
            for m in re_class_label.finditer(to_text(src)):
                if m.group(1) in own_classes:
                    add(m.group(3), u"", u"ui")

        def node_values(node):
            for cls in type(node).__mro__:
                slots = cls.__dict__.get("__slots__", ())
                names = [slots] if isinstance(slots, str) else list(slots)
                names.extend(getattr(cls, "__annotations__", None) or ())
                for name in names:
                    if name not in ("__dict__", "__weakref__", "next", "parent"):
                        yield getattr(node, name, None)
            for val in list(getattr(node, "__dict__", {}).values()):
                yield val

        sources = []
        scanned = set()
        pending = [x[2] for x in filtered_stmts]
        while pending:
            node = pending.pop()
            if node is None or id(node) in scanned:
                continue
            scanned.add(id(node))
            kind = type(node).__name__
            if kind == "PyExpr":
                code_literals(node)
                sources.append(to_text(node))
            elif kind == "PyCode":
                code_literals(getattr(node, "source", u""))
                sources.append(to_text(getattr(node, "source", u"") or u""))
            elif (type(node).__module__ or "").startswith(("renpy.ast", "renpy.sl2", "renpy.atl", "renpy.parameter")):
                pending.extend(node_values(node))
            elif isinstance(node, tuple) or hasattr(node, "append"):
                pending.extend(node)
            elif hasattr(node, "keys") and hasattr(node, "values"):
                pending.extend(node.values())

        for nm in char_names.values():
            add(nm, u"", u"name")
            if u"{" in nm and u"}" in nm:
                plain_nm = re_tag.sub(u"", nm).strip()
                if plain_nm and plain_nm != nm:
                    add(plain_nm, u"", u"name")
        if var_defaults:
            used_vars = set()
            for s in result:
                if u"[" in s:
                    for vn in re_interp_name.findall(s):
                        if vn in var_defaults:
                            used_vars.add(vn)
            for vn in used_vars:
                add(var_defaults[vn], u"", u"name")
        own_classes = set()
        for src in sources:
            own_classes.update(re_class.findall(src))
        for src in sources:
            class_labels(src)

        try:
            tmp_path = strings_path + ".tmp"
            with io.open(tmp_path, "w", encoding="utf-8") as f:
                f.write(to_text(json.dumps({"version": 9, "total": len(result), "strings": result, "items": items, "script": script}, ensure_ascii=False)))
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
    AT_PATH = os.path.join(GAME_DIR, "zz_pd_translate.at.json")
    STATUS_PATH = os.path.join(GAME_DIR, "zz_pd_translate.status")
    EXTRACT_FLAG = os.path.join(GAME_DIR, "zz_pd_translate.extract")

    RE_CYRILLIC = re.compile(u"[\u0410-\u042f\u0430-\u044f\u0401\u0451]")
    RE_INTERP_EXPR = re.compile(r"\[([A-Za-z_][\w\.]*)(?:![^\]:\]]+)?(?::[^\]]+)?\]")
    RE_ASCII_WORD = re.compile(r"[A-Za-z]{2,}")
    RE_NAME_VAL = re.compile(r"^[A-Za-z][A-Za-z'\-]{1,24}(?: [A-Za-z][A-Za-z'\-]{1,24})?$")
    RE_TAG_SPLIT = re.compile(r"(\{[^{}]*\}|\[[^\[\]]*\])")
    RE_NAME_VAR_HINT = re.compile(r"(?:^|_|\.)(mc|pc|hero|player|protag|name|fname|lname|nick|surname|first|last|char|girl|boy|mom|dad|sis|bro|friend|wife|gf|bf|pet)(?:$|_|\d)", re.I)
    NAME_STOP = set((
        u"ok", u"hp", u"mp", u"xp", u"sp", u"ap", u"vip", u"gps", u"sms", u"tv", u"pc", u"ai",
        u"am", u"pm", u"id", u"ui", u"vr", u"dj", u"ceo", u"fbi", u"cia", u"pdf", u"usb", u"rng",
        u"true", u"false", u"none", u"null", u"yes", u"no", u"on", u"off", u"save", u"load",
        u"back", u"menu", u"start", u"quit", u"skip", u"auto", u"page", u"slot", u"day", u"night",
        u"morning", u"evening", u"afternoon", u"monday", u"tuesday", u"wednesday", u"thursday",
        u"friday", u"saturday", u"sunday", u"english", u"russian", u"discord", u"patreon",
        u"steam", u"google", u"youtube", u"windows", u"android", u"linux", u"mac", u"iphone", u"renpy",
    ))
    SEEN_INTERP_EXPRS = set()
    CHAR_INTERP_EXPRS = set()
    CHAR_NAME_VALS = set()
    TR_MULTI = (
        (u"sch", u"ш"), (u"tch", u"тч"), (u"igh", u"ай"), (u"ough", u"о"), (u"tion", u"шн"),
        (u"ck", u"к"), (u"ch", u"ч"), (u"sh", u"ш"), (u"th", u"т"), (u"ph", u"ф"),
        (u"wh", u"у"), (u"kn", u"н"), (u"wr", u"р"), (u"qu", u"кв"), (u"gh", u""),
        (u"ee", u"и"), (u"oo", u"у"), (u"ea", u"и"), (u"ou", u"ау"), (u"ow", u"оу"),
        (u"ai", u"ей"), (u"ay", u"ей"), (u"ey", u"ей"), (u"ie", u"и"), (u"au", u"о"),
        (u"aw", u"о"), (u"eu", u"ю"), (u"ew", u"ью"), (u"oi", u"ой"), (u"oy", u"ой"),
    )
    TR_SINGLE = {
        u"a": u"а", u"b": u"б", u"d": u"д", u"e": u"е", u"f": u"ф", u"h": u"х",
        u"i": u"и", u"j": u"дж", u"k": u"к", u"l": u"л", u"m": u"м", u"n": u"н",
        u"o": u"о", u"p": u"п", u"q": u"к", u"r": u"р", u"s": u"с", u"t": u"т",
        u"u": u"у", u"v": u"в", u"w": u"в", u"x": u"кс", u"z": u"з",
    }
    TR_CONS = u"bcdfghjklmnpqrstvwxz"
    RE_PAGE = re.compile(r"^Page\s+(\d+|[AQ])$", re.I)
    RE_SLOT = re.compile(r"^Slot\s+(\d+)$", re.I)
    RE_HUD_SEP = re.compile(r"(\s*,\s*|\s+[-|/·]\s+)")
    RE_HUD_NUM = re.compile(r"^[#№]?\d+(?:[:./]\d+)*$")
    RE_INTERP_TOKEN = re.compile(r"(\[[^\[\]]+\])")
    RE_DYNAMIC_NUM = (
        (re.compile(r"^Day\s+(\d+)$", re.I), u"День", u"ДЕНЬ", u"день"),
        (re.compile(r"^Week\s+(\d+)$", re.I), u"Неделя", u"НЕДЕЛЯ", u"неделя"),
        (re.compile(r"^Chapter\s+(\d+)$", re.I), u"Глава", u"ГЛАВА", u"глава"),
        (re.compile(r"^Episode\s+(\d+)$", re.I), u"Эпизод", u"ЭПИЗОД", u"эпизод"),
        (re.compile(r"^Part\s+(\d+)$", re.I), u"Часть", u"ЧАСТЬ", u"часть"),
        (re.compile(r"^Act\s+(\d+)$", re.I), u"Акт", u"АКТ", u"акт"),
        (re.compile(r"^Scene\s+(\d+)$", re.I), u"Сцена", u"СЦЕНА", u"сцена"),
        (re.compile(r"^Level\s+(\d+)$", re.I), u"Уровень", u"УРОВЕНЬ", u"уровень"),
        (re.compile(r"^Lv\.?\s*(\d+)$", re.I), u"Ур.", u"УР.", u"ур."),
        (re.compile(r"^Stage\s+(\d+)$", re.I), u"Этап", u"ЭТАП", u"этап"),
        (re.compile(r"^Round\s+(\d+)$", re.I), u"Раунд", u"РАУНД", u"раунд"),
        (re.compile(r"^Turn\s+(\d+)$", re.I), u"Ход", u"ХОД", u"ход"),
        (re.compile(r"^Floor\s+(\d+)$", re.I), u"Этаж", u"ЭТАЖ", u"этаж"),
        (re.compile(r"^Rank\s+(\d+)$", re.I), u"Ранг", u"РАНГ", u"ранг"),
        (re.compile(r"^Save\s+(\d+)$", re.I), u"Сохранение", u"СОХРАНЕНИЕ", u"сохранение"),
        (re.compile(r"^Quest\s+(\d+)$", re.I), u"Задание", u"ЗАДАНИЕ", u"задание"),
        (re.compile(r"^Sympathy:\s*(-?\d+(?:\.\d+)?(?:\s*/\s*-?\d+(?:\.\d+)?)?)$", re.I), u"Симпатия:", u"СИМПАТИЯ:", u"симпатия:"),
    )
    RE_GAINED = re.compile(r"^You\s+(gained|received)\s+(\+?\d+)\s+(.+)$", re.I)
    RE_LOST = re.compile(r"^You\s+lost\s+(\d+)\s+(.+)$", re.I)

    BUILTIN_UI = {
        u"Back": u"Назад",
        u"History": u"История",
        u"Skip": u"Пропуск",
        u"Skipping": u"Пропуск",
        u"Auto": u"Авто",
        u"Save": u"Сохранить",
        u"Q.Save": u"Б.Сохр",
        u"Q.Load": u"Б.Загр",
        u"Prefs": u"Настройки",
        u"Preferences": u"Настройки",
        u"Options": u"Настройки",
        u"Settings": u"Настройки",
        u"Load": u"Загрузить",
        u"Start": u"Начать",
        u"New Game": u"Новая игра",
        u"Continue": u"Продолжить",
        u"Main Menu": u"Главное меню",
        u"Return": u"Назад",
        u"Gallery": u"Галерея",
        u"Music": u"Музыка",
        u"Music Room": u"Музыка",
        u"Replay": u"Повтор",
        u"End Replay": u"Завершить повтор",
        u"Extras": u"Дополнительно",
        u"Credits": u"Титры",
        u"Help": u"Помощь",
        u"About": u"Об игре",
        u"Quit": u"Выход",
        u"Exit": u"Выход",
        u"Yes": u"Да",
        u"No": u"Нет",
        u"Cancel": u"Отмена",
        u"Confirm": u"Подтвердить",
        u"Close": u"Закрыть",
        u"Hide": u"Скрыть",
        u"Show": u"Показать",
        u"Apply": u"Применить",
        u"Reset": u"Сбросить",
        u"Default": u"По умолчанию",
        u"Defaults": u"По умолчанию",
        u"On": u"Вкл.",
        u"Off": u"Выкл.",
        u"Enabled": u"Включено",
        u"Disabled": u"Отключено",
        u"Disable": u"Отключить",
        u"Empty Slot": u"Пустой слот",
        u"empty slot": u"пустой слот",
        u"Download Sync": u"Скачать из облака",
        u"Upload Sync": u"Загрузить в облако",
        u"Automatic saves": u"Автосохранения",
        u"Auto saves": u"Автосохранения",
        u"Quick saves": u"Быстрые сохранения",
        u"Page {}": u"Страница {}",
        u"Display": u"Экран",
        u"Window": u"В окне",
        u"Fullscreen": u"Полный экран",
        u"Rollback Side": u"Сторона отката",
        u"Left": u"Слева",
        u"Right": u"Справа",
        u"Unseen Text": u"Непрочитанный текст",
        u"After Choices": u"После выборов",
        u"Transitions": u"Переходы",
        u"Text Speed": u"Скорость текста",
        u"Auto-Forward Time": u"Авточтение",
        u"Music Volume": u"Громкость музыки",
        u"Sound Volume": u"Громкость звуков",
        u"Voice Volume": u"Громкость голоса",
        u"Test": u"Тест",
        u"Mute All": u"Без звука",
        u"Mute": u"Без звука",
        u"Unmute": u"Вкл. звук",
        u"Language": u"Язык",
        u"Accessibility": u"Спецвозможности",
        u"Self-Voicing": u"Озвучка текста",
        u"Clipboard Voicing": u"Озвучка буфера",
        u"Debug Voicing": u"Отладка озвучки",
        u"Font Override": u"Замена шрифта",
        u"Text Size Scaling": u"Размер текста",
        u"Line Spacing Scaling": u"Межстрочный интервал",
        u"Audio when minimized": u"Звук в свёрнутом окне",
        u"Audio when unfocused": u"Звук в фоне",
        u"Keyboard": u"Клавиатура",
        u"Mouse": u"Мышь",
        u"Gamepad": u"Геймпад",
        u"Calibrate": u"Калибровка",
        u"Enter": u"Enter",
        u"Space": u"Пробел",
        u"Arrow Keys": u"Стрелки",
        u"Escape": u"Escape",
        u"Ctrl": u"Ctrl",
        u"Tab": u"Tab",
        u"Page Up": u"Page Up",
        u"Page Down": u"Page Down",
        u"Left Click": u"Левая кнопка мыши",
        u"Middle Click": u"Средняя кнопка мыши",
        u"Right Click": u"Правая кнопка мыши",
        u"Mouse Wheel Up": u"Колесо мыши вверх",
        u"Mouse Wheel Down": u"Колесо мыши вниз",
        u"Right Trigger\nA/Bottom Button": u"Правый триггер\nA / Нижняя кнопка",
        u"Left Trigger\nLeft Shoulder": u"Левый триггер\nЛевый бампер",
        u"Right Shoulder": u"Правый бампер",
        u"D-Pad, Sticks": u"Крестовина, стики",
        u"Start, Guide": u"Start, Guide",
        u"Y/Top Button": u"Y / Верхняя кнопка",
        u"Advances dialogue and activates the interface.": u"Листает диалог и активирует интерфейс.",
        u"Advances dialogue without selecting choices.": u"Листает диалог без выбора вариантов.",
        u"Navigate the interface.": u"Навигация по интерфейсу.",
        u"Accesses the game menu.": u"Открывает игровое меню.",
        u"Skips dialogue while held down.": u"Пропускает диалог при удержании.",
        u"Toggles dialogue skipping.": u"Включает/выключает пропуск диалогов.",
        u"Rolls back to earlier dialogue.": u"Откат к предыдущему диалогу.",
        u"Rolls forward to later dialogue.": u"Переход вперёд к более позднему диалогу.",
        u"Hides the user interface.": u"Скрывает интерфейс.",
        u"Takes a screenshot.": u"Делает скриншот.",
        u"Toggles assistive {a=https://www.renpy.org/l/voicing}self-voicing{/a}.": u"Включает/выключает {a=https://www.renpy.org/l/voicing}озвучку текста{/a}.",
        u"Opens the accessibility menu.": u"Открывает меню спецвозможностей.",
        u"The dialogue history is empty.": u"История диалогов пуста.",
        u"Are you sure?": u"Вы уверены?",
        u"Are you sure you want to quit?": u"Вы уверены, что хотите выйти?",
        u"Are you sure you want to overwrite your save?": u"Перезаписать сохранение?",
        u"Are you sure you want to delete this save?": u"Удалить это сохранение?",
        u"Loading will lose unsaved progress.\nAre you sure you want to do this?": u"Несохранённый прогресс будет потерян.\nПродолжить загрузку?",
        u"Are you sure you want to return to the main menu?\nThis will lose unsaved progress.": u"Вернуться в главное меню?\nНесохранённый прогресс будет потерян.",
        u"Are you sure you want to end the replay?": u"Завершить повтор?",
        u"Are you sure you want to begin skipping?": u"Начать пропуск?",
        u"Are you sure you want to skip to the next choice?": u"Пропустить до следующего выбора?",
        u"Are you sure you want to skip unseen dialogue to the next choice?": u"Пропустить непрочитанный диалог до следующего выбора?",
        u"Saved.": u"Сохранено.",
        u"Quick save complete.": u"Быстрое сохранение выполнено.",
        u"Cannot save.": u"Невозможно сохранить.",
        u"Cannot quick save.": u"Невозможно сделать быстрое сохранение.",
        u"Saving...": u"Сохранение...",
        u"Syncing...": u"Синхронизация...",
        u"Synchronization complete.": u"Синхронизация завершена.",
        u"Morning": u"Утро",
        u"Afternoon": u"День",
        u"Evening": u"Вечер",
        u"Night": u"Ночь",
        u"Midnight": u"Полночь",
        u"Monday": u"Понедельник",
        u"Tuesday": u"Вторник",
        u"Wednesday": u"Среда",
        u"Thursday": u"Четверг",
        u"Friday": u"Пятница",
        u"Saturday": u"Суббота",
        u"Sunday": u"Воскресенье",
    }

    TL_MAP = json.loads("{}")
    AT_MAP = json.loads("{}")
    TL_TEMPLATES = []
    TPL_CACHE = json.loads("{}")
    TPL_RX = json.loads("{}")
    TL_META = json.loads('{"extracted": 0, "translated": 0, "mtime": 0.0, "at_mtime": 0.0, "checked": 0.0}')
    ORIG_FONTS = json.loads("{}")
    ORIG_STYLE_FONTS = json.loads("{}")
    ORIG_SIZES = json.loads("{}")
    ORIG_GUI_SIZES = json.loads("{}")
    CYR_FONT_CACHE = json.loads("{}")
    ORIG_FONT_MAP = []
    FALLBACK_FONT = "zz_pd_translate.font.ttf" if os.path.exists(os.path.join(GAME_DIR, "zz_pd_translate.font.ttf")) else "DejaVuSans.ttf"
    store._pd_tl_font = FALLBACK_FONT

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

    SCRIPT_NAMES = set()

    def _load_meta_count():
        if os.path.exists(STRINGS_PATH):
            try:
                with io.open(STRINGS_PATH, "r", encoding="utf-8") as f:
                    d = json.load(f)
                TL_META["extracted"] = int(d.get("total", len(d.get("strings", ()))))
                for item in d.get("items", ()):
                    if item.get("k") == "name":
                        SCRIPT_NAMES.add(item.get("t"))
            except Exception:
                pass

    def _fmt_node_id(name):
        if name is None:
            return u""
        if isinstance(name, tuple):
            return u"|".join(_to_text(x) for x in name)
        return _to_text(name)

    def _load_tl():
        TL_MAP.clear()
        AT_MAP.clear()
        raw_count = 0
        if os.path.exists(RU_PATH):
            try:
                TL_META["mtime"] = float(os.path.getmtime(RU_PATH))
                with io.open(RU_PATH, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if hasattr(raw, "items"):
                    for k, v in raw.items():
                        if v and isinstance(v, (str, text_type)):
                            tk = _to_text(k)
                            tv = _to_text(v)
                            TL_MAP[tk] = tv
                    raw_count = len(TL_MAP)
                    for tk, tv in list(TL_MAP.items()):
                        if tk.startswith(u"{") and tk.endswith(u"}"):
                            kp = RE_TAG_SPLIT.sub(u"", tk).strip()
                            vp = RE_TAG_SPLIT.sub(u"", tv).strip()
                            if kp and kp != tk and kp not in TL_MAP and vp and RE_CYRILLIC.search(vp):
                                TL_MAP[kp] = vp
            except Exception:
                pass
        if os.path.exists(AT_PATH):
            try:
                TL_META["at_mtime"] = float(os.path.getmtime(AT_PATH))
                with io.open(AT_PATH, "r", encoding="utf-8") as f:
                    araw = json.load(f)
                if hasattr(araw, "items"):
                    for k, v in araw.items():
                        if hasattr(v, "get"):
                            vt = v.get("t")
                            vr = v.get("ru")
                            if vt and vr and isinstance(vt, (str, text_type)) and isinstance(vr, (str, text_type)):
                                AT_MAP[_to_text(k)] = (_to_text(vt), _to_text(vr))
            except Exception:
                pass
        TL_META["checked"] = time.time()
        TL_META["translated"] = raw_count
        for k in TL_MAP:
            if u"[" in k:
                for expr in RE_INTERP_EXPR.findall(k):
                    if len(SEEN_INTERP_EXPRS) < 200:
                        SEEN_INTERP_EXPRS.add(expr)
        _build_templates()
        _seed_store_names()
        _write_status()

    def _build_templates():
        del TL_TEMPLATES[:]
        TPL_CACHE.clear()
        seen_tpl = set()
        with_vars = [(len(tk), tk, tv) for tk, tv in TL_MAP.items() if u"[" in tk and u"]" in tk and u"\n" not in tk and len(tk) <= 100 and tk != tv]
        for _size, tk, tv in sorted(with_vars):
            if len(TL_TEMPLATES) >= 1500:
                break
            if not RE_CYRILLIC.search(tv):
                continue
            ck = RE_TAG_SPLIT.sub(u"", tk).strip() if (tk.startswith(u"{") and tk.endswith(u"}")) else tk
            cv = RE_TAG_SPLIT.sub(u"", tv).strip() if (tk.startswith(u"{") and tk.endswith(u"}")) else tv
            if u"[" not in ck or u"[" not in cv:
                continue
            kparts = RE_INTERP_TOKEN.split(ck)
            if len(kparts) < 3 or len(kparts) > 7:
                continue
            klits = kparts[0::2]
            kphs = kparts[1::2]
            if len(set(kphs)) != len(kphs):
                continue
            if not any(RE_ASCII_WORD.search(p) for p in klits):
                continue
            if not all(ph in cv for ph in kphs):
                continue
            anchor_prefix = klits[0] if klits[0] else u""
            anchor_sub = u""
            if not anchor_prefix:
                for lit in klits[1:]:
                    if lit and len(lit) > len(anchor_sub):
                        anchor_sub = lit
                if not anchor_sub:
                    continue
            ph_idx = {}
            for pi, ph in enumerate(kphs):
                ph_idx[ph] = pi + 1
            vparts = RE_INTERP_TOKEN.split(cv)
            out_parts = []
            for vp in vparts:
                if vp in ph_idx:
                    out_parts.append((True, ph_idx[vp]))
                elif vp:
                    out_parts.append((False, vp))
            sig = (tuple(klits), tuple(out_parts))
            if sig in seen_tpl:
                continue
            seen_tpl.add(sig)
            pat = [u"^"]
            last_i = len(kparts) - 1
            for pi, kp in enumerate(kparts):
                if pi % 2 == 0:
                    pat.append(re.escape(kp))
                else:
                    pat.append(u"(.+)" if (pi == last_i - 1 and not kparts[last_i]) else u"(.+?)")
            pat.append(u"$")
            TL_TEMPLATES.append((anchor_prefix, anchor_sub, u"".join(pat), out_parts))

    def _lookup_template(t):
        if not TL_TEMPLATES or not t or len(t) > 140 or u"\n" in t:
            return None
        if t in TPL_CACHE:
            return TPL_CACHE[t]
        res = None
        for anchor_prefix, anchor_sub, pat, out_parts in TL_TEMPLATES:
            if anchor_prefix and not t.startswith(anchor_prefix):
                continue
            if anchor_sub and anchor_sub not in t:
                continue
            rx = TPL_RX.get(pat)
            if rx is None:
                rx = TPL_RX[pat] = re.compile(pat)
            m = rx.match(t)
            if not m:
                continue
            groups = m.groups()
            if any(len(g) > 40 or u"\n" in g for g in groups):
                continue
            tr_groups = []
            for g in groups:
                tg = g
                if RE_ASCII_WORD.search(g) and not RE_CYRILLIC.search(g):
                    hit = _lookup_one(g, True)
                    if hit is not None:
                        tg = hit
                    elif RE_NAME_VAL.match(g) and g.lower() not in NAME_STOP:
                        for en_val, ru_val in _collect_live_names():
                            if en_val == g:
                                tg = ru_val
                                break
                tr_groups.append(tg)
            out = []
            for is_idx, val in out_parts:
                out.append(tr_groups[val - 1] if is_idx else val)
            res = u"".join(out)
            break
        if len(TPL_CACHE) > 2048:
            TPL_CACHE.clear()
        TPL_CACHE[t] = res
        return res

    def _maybe_reload_tl():
        now = time.time()
        if now - TL_META["checked"] < 2.0:
            return
        TL_META["checked"] = now
        try:
            need = False
            if os.path.exists(RU_PATH):
                mt = float(os.path.getmtime(RU_PATH))
                if mt != TL_META["mtime"] or not TL_MAP:
                    need = True
            if os.path.exists(AT_PATH):
                amt = float(os.path.getmtime(AT_PATH))
                if amt != TL_META.get("at_mtime", 0.0):
                    need = True
            if need:
                _load_tl()
        except Exception:
            pass

    def _lookup_at(s):
        if not s or not AT_MAP:
            return None
        try:
            ctx = renpy.game.context()
            cur = getattr(ctx, "current", None) if ctx is not None else None
            if cur is None:
                return None
            cid = _fmt_node_id(cur)
            if not cid:
                return None
            t = _to_text(s)
            hint_tail = u""
            if u" {size=-" in t:
                head, sep, tail = t.partition(u" {size=-")
                head_clean = head.rstrip()
                hint_tail = head[len(head_clean) :] + sep + tail
                t = head_clean
            rec = AT_MAP.get(cid)
            if rec is not None and rec[0] == t:
                return rec[1] + hint_tail
            mrec = AT_MAP.get(cid + u"\t" + t)
            if mrec is not None and mrec[0] == t:
                return mrec[1] + hint_tail
            st = t.strip()
            if st != t:
                if rec is not None and rec[0] == st:
                    lpad = t[: len(t) - len(t.lstrip())]
                    rpad = t[len(t.rstrip()) :]
                    return lpad + rec[1] + rpad + hint_tail
                smrec = AT_MAP.get(cid + u"\t" + st)
                if smrec is not None and smrec[0] == st:
                    lpad = t[: len(t) - len(t.lstrip())]
                    rpad = t[len(t.rstrip()) :]
                    return lpad + smrec[1] + rpad + hint_tail
        except Exception:
            pass
        return None

    def _lookup_builtin_single(t):
        hit = BUILTIN_UI.get(t)
        if hit is not None:
            return hit
        m = RE_PAGE.match(t)
        if m:
            if t.isupper():
                return u"СТРАНИЦА " + m.group(1)
            if t[0].isupper():
                return u"Страница " + m.group(1)
            return u"страница " + m.group(1)
        m = RE_SLOT.match(t)
        if m:
            if t.isupper():
                return u"СЛОТ " + m.group(1)
            if t[0].isupper():
                return u"Слот " + m.group(1)
            return u"слот " + m.group(1)
        for rx, cap, up, low in RE_DYNAMIC_NUM:
            m = rx.match(t)
            if m:
                if t.isupper():
                    return up + u" " + m.group(1)
                if t[0].isupper():
                    return cap + u" " + m.group(1)
                return low + u" " + m.group(1)
        m = RE_GAINED.match(t)
        if m:
            tail = m.group(3)
            tail_tr = TL_MAP.get(tail) or BUILTIN_UI.get(tail) or tail
            return u"Вы получили " + m.group(2) + u" " + tail_tr
        m = RE_LOST.match(t)
        if m:
            tail = m.group(2)
            tail_tr = TL_MAP.get(tail) or BUILTIN_UI.get(tail) or tail
            return u"Вы потеряли " + m.group(1) + u" " + tail_tr
        return None

    def _lookup_builtin(t):
        hit = _lookup_builtin_single(t)
        if hit is not None:
            return hit
        if len(t) <= 64 and RE_HUD_SEP.search(t):
            segs = RE_HUD_SEP.split(t)
            if len(segs) >= 3:
                out = []
                changed = False
                ok = True
                for idx, seg in enumerate(segs):
                    if idx % 2 == 1:
                        out.append(seg)
                        continue
                    if not seg or RE_HUD_NUM.match(seg):
                        out.append(seg)
                        continue
                    sub = _lookup_builtin_single(seg)
                    if sub is None:
                        ok = False
                        break
                    if sub != seg:
                        changed = True
                    out.append(sub)
                if ok and changed:
                    return u"".join(out)
        return None

    def _lookup_one(t, ui_first):
        if ui_first:
            hit = _lookup_builtin(t)
            if hit is not None:
                return hit
            return TL_MAP.get(t)
        hit = TL_MAP.get(t)
        if hit is not None:
            return hit
        return _lookup_builtin(t)

    def _lookup(s, ui_first=False):
        if not s:
            return s
        _maybe_reload_tl()
        t = _to_text(s)
        hit = _lookup_one(t, ui_first)
        if hit is not None:
            return hit
        if u" {size=-" in t:
            head, sep, tail = t.partition(u" {size=-")
            head_clean = head.rstrip()
            pad = head[len(head_clean) :]
            hhit = _lookup_one(head_clean, ui_first)
            if hhit is not None:
                return hhit + pad + sep + tail
            hstrip = head_clean.strip()
            if hstrip and hstrip != head_clean:
                shit = _lookup_one(hstrip, ui_first)
                if shit is not None:
                    lpad = head_clean[: len(head_clean) - len(head_clean.lstrip())]
                    return lpad + shit + pad + sep + tail
        st = t.strip()
        if st != t:
            shit = _lookup_one(st, ui_first)
            if shit is not None:
                lpad = t[: len(t) - len(t.lstrip())]
                rpad = t[len(t.rstrip()) :]
                return lpad + shit + rpad
        return s

    def _inspect_font(font_name):
        if not font_name or not isinstance(font_name, (str, text_type)):
            return (False, "sans", None)
        key = _to_text(font_name)
        if key in CYR_FONT_CACHE:
            return CYR_FONT_CACHE[key]
        low = key.lower()
        has_cyr = low.endswith("dejavusans.ttf") or low.startswith("zz_pd_translate.font")
        kind = "sans"
        weight = 400
        fam_cls = 0
        is_fixed = False
        is_italic = False
        avg_ratio = None
        try:
            import re
            import struct
            f = renpy.loader.load(key)
            try:
                data = f.read()
            finally:
                try:
                    f.close()
                except Exception:
                    pass
            if len(data) >= 12:
                num_tables = struct.unpack(">H", data[4:6])[0]
                cmap_off = None
                os2_off = None
                post_off = None
                head_off = None
                for ti in range(num_tables):
                    rec = 12 + ti * 16
                    if rec + 16 > len(data):
                        break
                    tag = data[rec : rec + 4]
                    toff = struct.unpack(">I", data[rec + 8 : rec + 12])[0]
                    if tag == b"cmap":
                        cmap_off = toff
                    elif tag == b"OS/2":
                        os2_off = toff
                    elif tag == b"post":
                        post_off = toff
                    elif tag == b"head":
                        head_off = toff
                upm = None
                avg_w = None
                if head_off is not None and head_off + 20 <= len(data):
                    upm = struct.unpack(">H", data[head_off + 18 : head_off + 20])[0]
                if os2_off is not None and os2_off + 64 <= len(data):
                    avg_w = struct.unpack(">h", data[os2_off + 2 : os2_off + 4])[0]
                    weight = struct.unpack(">H", data[os2_off + 4 : os2_off + 6])[0]
                    fam_cls = struct.unpack(">H", data[os2_off + 30 : os2_off + 32])[0] >> 8
                    if data[os2_off + 35] == 9 or data[os2_off + 35] == b"\x09":
                        is_fixed = True
                    if (struct.unpack(">H", data[os2_off + 62 : os2_off + 64])[0] & 1) != 0:
                        is_italic = True
                if upm and avg_w and upm > 0 and avg_w > 0:
                    avg_ratio = float(avg_w) / float(upm)
                if post_off is not None and post_off + 16 <= len(data):
                    if struct.unpack(">I", data[post_off + 12 : post_off + 16])[0] != 0:
                        is_fixed = True
                if not has_cyr and cmap_off is not None and cmap_off + 4 <= len(data):
                    num_sub = struct.unpack(">H", data[cmap_off + 2 : cmap_off + 4])[0]
                    samples = (0x0401, 0x0410, 0x042F, 0x0430, 0x044F, 0x0434, 0x0436, 0x0451)
                    for si in range(num_sub):
                        srec = cmap_off + 4 + si * 8
                        if srec + 8 > len(data):
                            break
                        sub_off = cmap_off + struct.unpack(">I", data[srec + 4 : srec + 8])[0]
                        if sub_off + 2 > len(data):
                            continue
                        fmt = struct.unpack(">H", data[sub_off : sub_off + 2])[0]
                        if fmt == 4 and sub_off + 14 <= len(data):
                            seg_cnt = struct.unpack(">H", data[sub_off + 6 : sub_off + 8])[0] // 2
                            end_b = sub_off + 14
                            start_b = end_b + seg_cnt * 2 + 2
                            delta_b = start_b + seg_cnt * 2
                            range_b = delta_b + seg_cnt * 2
                            if range_b + seg_cnt * 2 > len(data):
                                continue
                            hits = 0
                            for cp in samples:
                                for idx in range(seg_cnt):
                                    ec = struct.unpack(">H", data[end_b + idx * 2 : end_b + idx * 2 + 2])[0]
                                    if cp > ec:
                                        continue
                                    sc = struct.unpack(">H", data[start_b + idx * 2 : start_b + idx * 2 + 2])[0]
                                    if cp < sc:
                                        break
                                    ro = struct.unpack(">H", data[range_b + idx * 2 : range_b + idx * 2 + 2])[0]
                                    if ro == 0:
                                        dl = struct.unpack(">h", data[delta_b + idx * 2 : delta_b + idx * 2 + 2])[0]
                                        gid = (cp + dl) & 0xFFFF
                                    else:
                                        goff = range_b + idx * 2 + ro + (cp - sc) * 2
                                        gid = struct.unpack(">H", data[goff : goff + 2])[0] if goff + 2 <= len(data) else 0
                                    if gid != 0:
                                        hits += 1
                                    break
                            if hits == len(samples):
                                has_cyr = True
                                break
                        elif fmt == 12 and sub_off + 16 <= len(data):
                            ng = struct.unpack(">I", data[sub_off + 12 : sub_off + 16])[0]
                            hits = 0
                            for cp in samples:
                                for gi in range(ng):
                                    goff = sub_off + 16 + gi * 12
                                    if goff + 12 > len(data):
                                        break
                                    sc, ec, gid = struct.unpack(">III", data[goff : goff + 12])
                                    if sc <= cp <= ec and (gid + (cp - sc)) != 0:
                                        hits += 1
                                        break
                            if hits == len(samples):
                                has_cyr = True
                                break
        except Exception:
            pass
        want_italic = is_italic or any(w in low for w in ("italic", "oblique", "slant"))
        want_bold = weight >= 600 or any(w in low for w in ("bold", "heavy", "black", "extra", "thick", "display", "title"))
        if is_fixed or any(w in low for w in ("mono", "code", "console", "courier", "pixel", "8bit", "retro", "term")):
            kind = "mono"
        elif any(w in low for w in ("comic", "hand", "script", "brush", "cursive", "marker", "crayon", "bubble", "cartoon", "anime", "summer", "doodle", "pencil", "chalk", "crafty", "sketch", "school", "kid", "child", "patrick", "gochi", "scrawl", "notebook")):
            kind = "comic"
        elif fam_cls in (1, 2, 3, 4, 5, 7) or any(w in low for w in ("serif", "times", "garamond", "georgia", "playfair", "merriweather", "lora", "crimson", "cinzel", "baskerville", "palatino", "roman")) or re.search(r"(^|[^a-z])book", low):
            kind = "serif"
        elif want_bold and want_italic:
            kind = "bolditalic"
        elif want_italic:
            kind = "italic"
        elif fam_cls == 10 or any(w in low for w in ("round", "fredoka", "quicksand", "nunito", "comfortaa", "varela", "baloo", "rubik", "poppins", "cute", "soft", "sweet")):
            kind = "soft"
        elif want_bold:
            kind = "bold"
        CYR_FONT_CACHE[key] = (has_cyr, kind, avg_ratio)
        return (has_cyr, kind, avg_ratio)

    def _match_cyr_font(orig_font):
        name = os.path.basename(_to_text(orig_font)).lower()
        if any(w in name for w in ("emoji", "symbol", "icon", "awesome", "material", "dingbat", "wingding", "webding", "glyph")):
            return orig_font
        has_cyr, kind, _ = _inspect_font(orig_font)
        if has_cyr:
            return orig_font
        if kind != "sans":
            cand = "zz_pd_translate.font." + kind + ".ttf"
            if os.path.exists(os.path.join(GAME_DIR, cand)):
                return cand
        return FALLBACK_FONT

    def _measure_px(text, font_name, sz):
        if not text or not font_name or not sz:
            return None
        try:
            f = renpy.text.font.get_font(font_name, int(sz), False, False, 0, True, False, "auto", 1.0)
            gs = f.glyphs(text)
            return float(sum(g.advance for g in gs))
        except Exception:
            try:
                f = renpy.text.font.get_font(font_name, int(sz), False, False, 0, True, False, "auto")
                gs = f.glyphs(text)
                return float(sum(g.advance for g in gs))
            except Exception:
                return None

    def _calibrate_scale(pairs, orig_font, repl_font, base_sz, lo, hi, fallback):
        if not orig_font or not repl_font or not base_sz:
            return fallback
        en_sum = 0.0
        ru_sum = 0.0
        cnt = 0
        for en, ru in pairs:
            we = _measure_px(en, orig_font, base_sz)
            wr = _measure_px(ru, repl_font, base_sz)
            if we and wr and we > 1.0 and wr > 1.0:
                en_sum += we
                ru_sum += wr
                cnt += 1
        if cnt == 0 or ru_sum <= 0.0:
            return fallback
        ratio = en_sum / ru_sum
        if ratio < lo:
            return lo
        if ratio > hi:
            return hi
        return ratio

    def _scale_nav_xoffsets(scale_k):
        if scale_k >= 0.88:
            return
        try:
            factor = max(0.35, scale_k * 0.65)
            stack = []
            for nm in ("navigation", "main_menu"):
                sc = renpy.display.screen.get_screen_variant(nm)
                ast_n = getattr(getattr(sc, "function", None), "ast", None) or getattr(sc, "ast", None)
                if ast_n is not None:
                    stack.append(ast_n)
            while stack:
                node = stack.pop()
                if node is None:
                    continue
                if node.__class__.__name__ == "SLDisplayable":
                    disp = getattr(node, "displayable", None)
                    dname = getattr(disp, "__name__", "").lower() if disp is not None else ""
                    if dname in ("_textbutton", "textbutton"):
                        kws = getattr(node, "keyword", None)
                        if hasattr(kws, "__setitem__"):
                            for idx, pair in enumerate(kws):
                                if pair[0] == "xoffset":
                                    raw = str(pair[1]).strip()
                                    if raw.lstrip("-").isdigit():
                                        val = int(raw)
                                        if abs(val) >= 40:
                                            kws[idx] = ("xoffset", str(int(round(val * factor))))
                for attr in ("children", "block"):
                    ch = getattr(node, attr, None)
                    if hasattr(ch, "__iter__") and not isinstance(ch, (str, text_type)):
                        for c in ch:
                            stack.append(c)
                    elif ch is not None:
                        stack.append(ch)
                ent = getattr(node, "entries", None)
                if ent:
                    for e in ent:
                        if len(e) >= 2:
                            stack.append(e[1])
        except Exception:
            pass

    def _scaled_px(base_sz, factor):
        if not isinstance(base_sz, (int, float)) or base_sz <= 16:
            return base_sz
        return max(14, int(round(float(base_sz) * factor)))

    def _font_attrs(gui_ns):
        names = [
            "text_font",
            "name_text_font",
            "interface_text_font",
            "button_text_font",
            "choice_button_text_font",
            "navigation_text_font",
            "label_text_font",
            "title_text_font",
        ]
        try:
            for name in dir(gui_ns):
                if name in names or "font" not in name.lower():
                    continue
                val = getattr(gui_ns, name, None)
                if isinstance(val, (str, text_type)) and _to_text(val).lower().endswith((".ttf", ".otf", ".ttc")):
                    names.append(name)
        except Exception:
            pass
        return names

    def _apply_font():
        use_tl = not getattr(persistent, "pd_tl_off", False)
        use_cyr = use_tl and (not getattr(persistent, "pd_tl_keep_font", False))
        use_scale = use_tl and bool(getattr(persistent, "pd_tl_scale_font", False))
        try:
            if "default" not in ORIG_FONTS:
                ORIG_FONTS["default"] = getattr(style.default, "font", None)
            def_size = getattr(style.default, "size", 22)
            gui_ns = getattr(store, "gui", None)
            if gui_ns is not None:
                for attr in _font_attrs(gui_ns):
                    if hasattr(gui_ns, attr):
                        if attr not in ORIG_FONTS:
                            ORIG_FONTS[attr] = getattr(gui_ns, attr)
                for gattr in (
                    "navigation_text_size",
                    "button_text_size",
                    "quick_button_text_size",
                    "choice_button_text_size",
                    "text_size",
                    "interface_text_size",
                    "label_text_size",
                ):
                    if hasattr(gui_ns, gattr) and gattr not in ORIG_GUI_SIZES:
                        ORIG_GUI_SIZES[gattr] = getattr(gui_ns, gattr)

            orig_btn_font = ORIG_FONTS.get("button_text_font") or ORIG_FONTS.get("interface_text_font") or ORIG_FONTS.get("text_font") or ORIG_FONTS["default"]
            repl_btn_font = _match_cyr_font(orig_btn_font) if use_cyr else orig_btn_font
            orig_dlg_font = ORIG_FONTS.get("text_font") or orig_btn_font
            repl_dlg_font = _match_cyr_font(orig_dlg_font) if use_cyr else orig_dlg_font

            gui_btn_base = ORIG_GUI_SIZES.get("button_text_size") or ORIG_GUI_SIZES.get("interface_text_size") or 36
            gui_nav_base = ORIG_GUI_SIZES.get("navigation_text_size") or gui_btn_base
            gui_dlg_base = ORIG_GUI_SIZES.get("text_size") or 32
            gui_ch_base = ORIG_GUI_SIZES.get("choice_button_text_size") or gui_dlg_base
            gui_lbl_base = ORIG_GUI_SIZES.get("label_text_size") or gui_btn_base
            gui_q_base = ORIG_GUI_SIZES.get("quick_button_text_size")

            nav_pairs = (
                (u"Start", u"Начать"),
                (u"Load", u"Загрузить"),
                (u"Preferences", u"Настройки"),
                (u"Gallery", u"Галерея"),
                (u"Help", u"Помощь"),
                (u"Quit", u"Выход"),
            )
            pref_pairs = (
                (u"Display", u"Экран"),
                (u"Window", u"В окне"),
                (u"Fullscreen", u"Полный экран"),
                (u"Unseen Text", u"Непрочитанный текст"),
                (u"After Choices", u"После выборов"),
                (u"Transitions", u"Переходы"),
            )
            dlg_pairs = []
            for k, v in list(TL_MAP.items()):
                if len(dlg_pairs) >= 16:
                    break
                if 20 <= len(k) <= 90 and u"{" not in k and u"[" not in k and u"\n" not in k:
                    dlg_pairs.append((k, v))
            if not dlg_pairs:
                dlg_pairs = [
                    (u"Are you sure you want to quit?", u"Вы уверены, что хотите выйти?"),
                    (u"The dialogue history is empty.", u"История диалогов пуста."),
                ]

            nav_factor = _calibrate_scale(nav_pairs, orig_btn_font, repl_btn_font, gui_nav_base, 0.56, 0.92, 0.78)
            btn_factor = _calibrate_scale(pref_pairs, orig_btn_font, repl_btn_font, gui_btn_base, 0.54, 0.92, 0.78)
            lbl_factor = _calibrate_scale(pref_pairs, orig_btn_font, repl_btn_font, gui_lbl_base, 0.62, 0.94, 0.84)
            dlg_factor = _calibrate_scale(dlg_pairs, orig_dlg_font, repl_dlg_font, gui_dlg_base, 0.64, 0.96, 0.86)

            if use_scale and not TL_META.get("xoff_scaled"):
                _scale_nav_xoffsets(nav_factor)
                TL_META["xoff_scaled"] = 1

            if use_cyr:
                style.default.font = repl_dlg_font if _to_text(ORIG_FONTS["default"]).lower().endswith("dejavusans.ttf") else _match_cyr_font(ORIG_FONTS["default"])
            else:
                style.default.font = ORIG_FONTS["default"]
            if gui_ns is not None:
                for attr in _font_attrs(gui_ns):
                    if attr in ORIG_FONTS:
                        orig_f = ORIG_FONTS[attr]
                        setattr(gui_ns, attr, _match_cyr_font(orig_f) if use_cyr else orig_f)
                for gattr, factor in (
                    ("navigation_text_size", nav_factor),
                    ("button_text_size", btn_factor),
                    ("quick_button_text_size", btn_factor),
                    ("choice_button_text_size", dlg_factor),
                    ("text_size", dlg_factor),
                    ("interface_text_size", lbl_factor),
                    ("label_text_size", lbl_factor),
                ):
                    if gattr in ORIG_GUI_SIZES:
                        og = ORIG_GUI_SIZES[gattr]
                        if use_scale and isinstance(og, (int, float)) and og > 16:
                            setattr(gui_ns, gattr, _scaled_px(og, factor))
                        else:
                            setattr(gui_ns, gattr, og)

            all_styles = getattr(renpy.style, "styles", None)
            if hasattr(all_styles, "items"):
                style_items = []
                for sname, sobj in list(all_styles.items()):
                    if isinstance(sname, (str, text_type)):
                        style_items.append((_to_text(sname), sobj))
                    elif isinstance(sname, tuple) and len(sname) > 0 and isinstance(sname[0], (str, text_type)):
                        style_items.append((u":".join([_to_text(x) for x in sname]), sobj))
                for sn, sobj in style_items:
                    if sn not in ORIG_STYLE_FONTS:
                        try:
                            sf = getattr(sobj, "font", None)
                        except Exception:
                            continue
                        if isinstance(sf, (str, text_type)) and sf and sf != ORIG_FONTS.get("default"):
                            ORIG_STYLE_FONTS[sn] = sf
                for sn, sobj in style_items:
                    if sn in ORIG_STYLE_FONTS:
                        of = ORIG_STYLE_FONTS[sn]
                        try:
                            sobj.font = _match_cyr_font(of) if use_cyr else of
                        except Exception:
                            pass

            try:
                fmap = getattr(config, "font_replacement_map", None)
                if hasattr(fmap, "items"):
                    for k in list(ORIG_FONT_MAP):
                        if k in fmap:
                            del fmap[k]
                    del ORIG_FONT_MAP[:]
                    if use_cyr:
                        cand_fonts = set()
                        for v in list(ORIG_FONTS.values()) + list(ORIG_STYLE_FONTS.values()):
                            if isinstance(v, (str, text_type)) and v:
                                cand_fonts.add(_to_text(v))
                        try:
                            for fn in renpy.list_files():
                                fl = _to_text(fn).lower()
                                if (fl.endswith(".ttf") or fl.endswith(".otf")) and not fl.startswith("zz_pd_translate.font") and not fl.startswith("tl/"):
                                    cand_fonts.add(_to_text(fn))
                        except Exception:
                            pass
                        for cf in cand_fonts:
                            repl = _match_cyr_font(cf)
                            if repl and repl != cf:
                                base_cf = os.path.basename(cf)
                                for variant in set([cf, base_cf, cf.lower(), base_cf.lower()]):
                                    for b in (False, True):
                                        for it in (False, True):
                                            fk = (variant, b, it)
                                            if fk not in fmap:
                                                fmap[fk] = (repl, b, it)
                                                ORIG_FONT_MAP.append(fk)
            except Exception:
                pass

            try:
                for st_name, gui_base, factor in (
                    ("say_dialogue", ORIG_GUI_SIZES.get("text_size"), dlg_factor),
                    ("choice_button_text", ORIG_GUI_SIZES.get("choice_button_text_size") or ORIG_GUI_SIZES.get("text_size"), dlg_factor),
                    ("navigation_button_text", ORIG_GUI_SIZES.get("navigation_text_size") or ORIG_GUI_SIZES.get("button_text_size"), nav_factor),
                    ("main_menu_button_text", ORIG_GUI_SIZES.get("navigation_text_size") or ORIG_GUI_SIZES.get("button_text_size"), nav_factor),
                    ("game_menu_button_text", ORIG_GUI_SIZES.get("navigation_text_size") or ORIG_GUI_SIZES.get("button_text_size"), nav_factor),
                    ("radio_button_text", ORIG_GUI_SIZES.get("button_text_size"), btn_factor),
                    ("check_button_text", ORIG_GUI_SIZES.get("button_text_size"), btn_factor),
                    ("pref_button_text", ORIG_GUI_SIZES.get("button_text_size"), btn_factor),
                    ("button_text", ORIG_GUI_SIZES.get("button_text_size"), btn_factor),
                    ("quick_button_text", gui_q_base, btn_factor),
                    ("pref_label_text", ORIG_GUI_SIZES.get("label_text_size"), lbl_factor),
                ):
                    st_obj = getattr(style, st_name, None)
                    if st_obj is not None:
                        if st_name not in ORIG_SIZES:
                            ORIG_SIZES[st_name] = getattr(st_obj, "size", None)
                        orig_sz = ORIG_SIZES[st_name]
                        base_sz = gui_base if (gui_base is not None and (orig_sz is None or orig_sz == def_size)) else orig_sz
                        if use_scale and isinstance(base_sz, (int, float)) and base_sz > 16:
                            st_obj.size = _scaled_px(base_sz, factor)
                        else:
                            st_obj.size = orig_sz
            except Exception:
                pass
            try:
                style.rebuild()
            except Exception:
                pass
        except Exception:
            pass

    def _seed_store_names():
        try:
            for k, v in list(store.__dict__.items()):
                if k.startswith("_"):
                    continue
                nm = getattr(v, "name", None)
                if isinstance(nm, (str, text_type)) and (getattr(v, "kind", None) is not None or hasattr(v, "who_args")):
                    tn = _to_text(nm).strip()
                    if u"[" in tn:
                        for expr in RE_INTERP_EXPR.findall(tn):
                            CHAR_INTERP_EXPRS.add(expr)
                            if len(SEEN_INTERP_EXPRS) < 200:
                                SEEN_INTERP_EXPRS.add(expr)
                    else:
                        plain_tn = RE_TAG_SPLIT.sub(u"", tn).strip()
                        if RE_NAME_VAL.match(plain_tn) and plain_tn.lower() not in NAME_STOP:
                            CHAR_NAME_VALS.add(plain_tn)
        except Exception:
            pass

    def _record_interps(s):
        if not s:
            return
        t = _to_text(s)
        if u"[" not in t or len(SEEN_INTERP_EXPRS) >= 200:
            return
        for expr in RE_INTERP_EXPR.findall(t):
            SEEN_INTERP_EXPRS.add(expr)
            if len(SEEN_INTERP_EXPRS) >= 200:
                break

    def _resolve_interp_expr(expr):
        try:
            obj = store
            for part in expr.split(u"."):
                if isinstance(obj, dict):
                    if part not in obj:
                        return None
                    obj = obj[part]
                else:
                    obj = getattr(obj, part)
            if isinstance(obj, (str, text_type)):
                val = _to_text(obj).strip()
                if RE_NAME_VAL.match(val):
                    return val
        except Exception:
            pass
        return None

    def _translit_word_ru(word):
        w = word.lower()
        if not re.match(r"^[a-z]+$", w):
            return word
        n = len(w)
        magic = None
        if 4 <= n <= 5 and w[-1] == u"e" and w[-2] in TR_CONS and w[-3] in u"aiy" and w[-4] in TR_CONS:
            magic = n - 3
        out = []
        i = 0
        while i < n:
            if i == magic:
                out.append(u"ей" if w[i] == u"a" else u"ай")
                i += 1
                continue
            if i == n - 1 and w[i] == u"e" and magic is not None:
                i += 1
                continue
            matched = False
            for src, dst in TR_MULTI:
                if w.startswith(src, i):
                    out.append(dst)
                    i += len(src)
                    matched = True
                    break
            if matched:
                continue
            ch = w[i]
            nxt = w[i + 1] if i + 1 < n else u""
            if ch == u"c":
                out.append(u"с" if nxt in u"eiy" else u"к")
            elif ch == u"g":
                out.append(u"дж" if nxt in u"eiy" else u"г")
            elif ch == u"y":
                out.append(u"й" if (i == 0 or (i > 0 and w[i - 1] not in TR_CONS)) else u"и")
            else:
                out.append(TR_SINGLE.get(ch, ch))
            i += 1
        res = u"".join(out)
        if word.isupper():
            return res.upper()
        if word[:1].isupper():
            return res[:1].upper() + res[1:]
        return res

    def _translate_name_val(val, allow_translit):
        if allow_translit and SCRIPT_NAMES and val not in SCRIPT_NAMES:
            return None
        hit = TL_MAP.get(val)
        if not hit:
            hit = TL_MAP.get(val.title())
        if hit and RE_CYRILLIC.search(hit) and u" " not in hit.strip() or (hit and RE_CYRILLIC.search(hit) and u" " in val):
            r = hit.strip()
            return r.upper() if val.isupper() else r
        if not allow_translit or not val[:1].isupper():
            return None
        parts = []
        for w in val.split(u" "):
            parts.append(u"-".join(_translit_word_ru(p) for p in w.split(u"-")))
        ru = u" ".join(parts)
        return ru if RE_CYRILLIC.search(ru) else None

    def _collect_live_names():
        pairs = {}
        for expr in SEEN_INTERP_EXPRS:
            val = _resolve_interp_expr(expr)
            if not val or val.lower() in NAME_STOP or val in pairs:
                continue
            is_name_var = (expr in CHAR_INTERP_EXPRS) or bool(RE_NAME_VAR_HINT.search(expr))
            ru = _translate_name_val(val, is_name_var)
            if ru and ru != val:
                pairs[val] = ru
        for val in CHAR_NAME_VALS:
            if val in pairs or val.lower() in NAME_STOP:
                continue
            ru = _translate_name_val(val, True)
            if ru and ru != val:
                pairs[val] = ru
        if not pairs:
            return ()
        return sorted(pairs.items(), key=lambda kv: len(kv[0]), reverse=True)

    def _replace_names_in_cyr(text):
        pairs = _collect_live_names()
        if not pairs:
            return text
        segs = RE_TAG_SPLIT.split(text)
        changed = False
        for i in range(0, len(segs), 2):
            seg = segs[i]
            if not seg or not RE_ASCII_WORD.search(seg):
                continue
            new_seg = seg
            for en_val, ru_val in pairs:
                if en_val in new_seg:
                    new_seg = re.sub(
                        u"(?<![A-Za-z])" + re.escape(en_val) + u"(?![A-Za-z])",
                        lambda _m, r=ru_val: r,
                        new_seg,
                    )
            if new_seg != seg:
                segs[i] = new_seg
                changed = True
        return u"".join(segs) if changed else text

    if os.path.exists(EXTRACT_FLAG) or not os.path.exists(STRINGS_PATH):
        _extract_strings()
    _load_meta_count()
    _load_tl()
    _apply_font()

    RE_LETTER_FX = re.compile(u"\\{(?:sc|bt|fi|move|chaos|rotat|swap|omega|glitch|gradient2?)(?=[=}])")
    FX_LINE = 48

    def _pd_wrap_fx(t):
        if not RE_LETTER_FX.search(t) or len(RE_TAG_SPLIT.sub(u"", t)) <= FX_LINE + 4:
            return t
        segs = RE_TAG_SPLIT.split(t)
        width = 0
        for i in range(0, len(segs), 2):
            out = u""
            for piece in re.split(u"( |\n)", segs[i]):
                if piece == u"\n":
                    width = 0
                elif piece == u" ":
                    width += 1
                elif piece:
                    if width + len(piece) > FX_LINE and out.endswith(u" "):
                        out = out[:-1] + u"\n"
                        width = 0
                    width += len(piece)
                out += piece
            segs[i] = out
        return u"".join(segs)

    _prev_say_filter = getattr(config, "say_menu_text_filter", None)

    def _pd_prev_filter(s):
        if callable(_prev_say_filter):
            try:
                return _prev_say_filter(s)
            except Exception:
                pass
        return s

    def _pd_font_wrap(t):
        try:
            pct = int(getattr(persistent, "pd_tl_font_pct", 100) or 100)
        except Exception:
            pct = 100
        if pct == 100 or not t or not _size_star:
            return t
        tt = _to_text(t)
        if not RE_CYRILLIC.search(tt):
            return t
        return u"{size=*%s}%s{/size}" % (("%.2f" % (pct / 100.0)).rstrip("0").rstrip("."), tt)

    def _pd_say_filter(s):
        if getattr(persistent, "pd_tl_off", False):
            return _pd_prev_filter(s)
        return _pd_font_wrap(_pd_say_filter_base(s))

    def _pd_say_filter_base(s):
        _maybe_reload_tl()
        at_hit = _lookup_at(s)
        out = at_hit if at_hit is not None else _lookup(s)
        if out == s:
            s = _pd_prev_filter(s)
            at_hit = _lookup_at(s)
            out = at_hit if at_hit is not None else _lookup(s)
            _record_interps(out)
            return out if out == s else _pd_wrap_fx(out)
        _record_interps(out)
        return _pd_wrap_fx(_pd_prev_filter(out))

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
        head, sep, tail = t.partition(u" {size=-") if u" {size=-" in t else (t, u"", u"")
        if RE_CYRILLIC.search(head):
            if RE_ASCII_WORD.search(head):
                nh = _replace_names_in_cyr(head)
                if nh != head:
                    return nh + sep + tail
            return s
        res = _lookup(t, True)
        if res == t:
            thit = _lookup_template(t)
            if thit is not None:
                return thit
            st = t.strip()
            if st != t:
                thit = _lookup_template(st)
                if thit is not None:
                    lpad = t[: len(t) - len(t.lstrip())]
                    rpad = t[len(t.rstrip()) :]
                    return lpad + thit + rpad
        if res == t and RE_ASCII_WORD.search(t):
            plain = RE_TAG_SPLIT.sub(u"", t).strip(u" \t\r\n.,!?…—–\"'()")
            if RE_NAME_VAL.match(plain) and plain.lower() not in NAME_STOP:
                for en_val, _ru_val in _collect_live_names():
                    if en_val == plain:
                        return _replace_names_in_cyr(t)
        return res

    config.replace_text = _pd_replace_text

    _text_cls = renpy.text.text.Text
    _orig_set_text = getattr(_text_cls, "_pd_orig_set_text", None) or getattr(_text_cls, "set_text", None)
    if _orig_set_text is not None:
        _text_cls._pd_orig_set_text = _orig_set_text

    def _pd_whole_text(v):
        if not isinstance(v, (str, text_type)):
            return v
        t = _to_text(v)
        if u"{" not in t and u"[" not in t and u"\n" not in t:
            return v
        hit = TL_MAP.get(t)
        return v if hit is None else hit

    def _pd_set_text(self, text, *args, **kwargs):
        if not getattr(persistent, "pd_tl_off", False) and not isinstance(self, renpy.display.behavior.Input):
            try:
                _maybe_reload_tl()
                if hasattr(text, "append"):
                    text = [_pd_whole_text(x) for x in text]
                else:
                    text = _pd_whole_text(text)
            except Exception:
                pass
        return _orig_set_text(self, text, *args, **kwargs)

    if _orig_set_text is not None:
        _text_cls.set_text = _pd_set_text

    def _pd_abs_size(kind, value, base):
        if kind == renpy.text.text.TAG and value.startswith(u"size=*"):
            try:
                return (kind, u"size=%d" % max(1, int(base * float(value[6:]))))
            except Exception:
                pass
        return (kind, value)

    _size_star = False
    _layout_cls = getattr(renpy.text.text, "Layout", None)
    if _layout_cls is not None and hasattr(_layout_cls, "segment"):
        _orig_segment = getattr(_layout_cls, "_pd_orig_segment", None) or _layout_cls.segment
        def _pd_segment(self, tokens, style, *args, **kwargs):
            try:
                return _orig_segment(self, tokens, style, *args, **kwargs)
            except ValueError:
                fixed = [_pd_abs_size(k, v, style.size) for k, v in tokens]
                if fixed == list(tokens):
                    raise
                return _orig_segment(self, fixed, style, *args, **kwargs)

        _layout_cls._pd_orig_segment = _orig_segment
        _layout_cls.segment = _pd_segment
        _size_star = True

    _tags_static = any(isinstance(c.__dict__.get("apply_custom_tags"), staticmethod) for c in _text_cls.__mro__)
    _orig_apply_tags = getattr(_text_cls, "_pd_orig_apply_tags", None) or (getattr(_text_cls, "apply_custom_tags", None) if _tags_static else None)
    if _orig_apply_tags is not None:
        _text_cls._pd_orig_apply_tags = staticmethod(_orig_apply_tags)

    def _pd_fit_scale(src, out):
        a = _to_text(src).strip()
        b = _to_text(out).strip()
        if not a or a == b or len(a) > 28 or u"\n" in a or RE_CYRILLIC.search(a) or not RE_CYRILLIC.search(b):
            return None
        scale = max(len(a) * 1.1, 13.0) / len(b)
        return max(0.6, scale) if scale < 0.95 else None

    def _pd_apply_tags(tokens):
        kinds = renpy.text.text
        src = [v for k, v in tokens if k == kinds.TEXT]
        single = len(src) == 1 and not any(k == kinds.PARAGRAPH for k, v in tokens)
        rv = _orig_apply_tags(tokens)
        if not single or not _size_star or getattr(persistent, "pd_tl_off", False):
            return rv
        try:
            at = [i for i, (k, v) in enumerate(rv) if k == kinds.TEXT]
            if len(at) == 1:
                i = at[0]
                scale = _pd_fit_scale(src[0], rv[i][1])
                if scale is not None:
                    rv[i:i + 1] = [(kinds.TAG, u"size=*%.2f" % scale), rv[i], (kinds.TAG, u"/size")]
        except Exception:
            pass
        return rv

    if _orig_apply_tags is not None:
        _text_cls.apply_custom_tags = staticmethod(_pd_apply_tags)

    _orig_update = getattr(_text_cls, "_pd_orig_update", None) or getattr(_text_cls, "update", None)

    def _pd_update(self, *args, **kwargs):
        rv = _orig_update(self, *args, **kwargs)
        fit = getattr(self, "_pd_fit", None)
        if fit and not self.tokenized and self.tokens:
            tag = renpy.text.text.TAG
            self.tokens = [(tag, u"size=*%.2f" % fit)] + list(self.tokens) + [(tag, u"/size")]
        return rv

    if _orig_update is not None and _size_star:
        _text_cls._pd_orig_update = _orig_update
        _text_cls.update = _pd_update

    _grid_cls = getattr(renpy.display.layout, "Grid", None)
    _orig_grid = getattr(_grid_cls, "_pd_orig_render", None) or getattr(_grid_cls, "render", None)

    def _pd_shrink(cell, scale):
        found = []
        cell.visit_all(found.append)
        for d in found:
            if isinstance(d, _text_cls):
                d._pd_fit = max(0.5, (getattr(d, "_pd_fit", None) or 1.0) * scale)
                d.dirty = True
        for d in found:
            renpy.display.render.invalidate(d)

    def _pd_has_cyr(cell):
        found = []
        cell.visit_all(found.append)
        for d in found:
            if isinstance(d, _text_cls):
                for k, v in getattr(d, "tokens", None) or ():
                    if k == renpy.text.text.TEXT and RE_CYRILLIC.search(_to_text(v)):
                        return True
        return False

    def _pd_grid_render(self, width, height, st, at):
        rv = _orig_grid(self, width, height, st, at)
        if getattr(persistent, "pd_tl_off", False) or self.transpose or self.style.xfill:
            return rv
        try:
            for _step in range(3):
                over = rv.width - width
                if over <= 1:
                    break
                sizes = [renpy.display.render.render(c, width, height, st, at).width for c in self.children]
                room = max(sizes) - float(over) / self.cols
                if room <= 0:
                    break
                done = False
                every = [w for c, w in zip(self.children, sizes) if w > room and _pd_has_cyr(c)]
                span = len(sizes) if every and room / max(every) >= 0.7 else self.cols
                for row in range(0, len(sizes), span):
                    cells = list(zip(self.children, sizes))[row:row + span]
                    wide = [w for c, w in cells if w > room and _pd_has_cyr(c)]
                    if wide:
                        done = True
                        for c, _w in cells:
                            _pd_shrink(c, room / max(wide) * 0.98)
                if not done:
                    break
                rv = _orig_grid(self, width, height, st, at)
        except Exception:
            pass
        return rv

    if _orig_grid is not None and _orig_update is not None and _size_star and hasattr(_text_cls, "visit_all"):
        _grid_cls._pd_orig_render = _orig_grid
        _grid_cls.render = _pd_grid_render

    def _pd_notify(ru, latin):
        game_font = getattr(persistent, "pd_tl_off", False) or getattr(persistent, "pd_tl_keep_font", False)
        renpy.notify(latin if game_font else ru)

    def _pd_tl_toggle():
        persistent.pd_tl_off = not bool(getattr(persistent, "pd_tl_off", False))
        if not persistent.pd_tl_off:
            _load_tl()
        _apply_font()
        _write_status()
        try:
            renpy.save_persistent()
        except Exception:
            pass
        _pd_notify(u"\u041f\u0435\u0440\u0435\u0432\u043e\u0434 RU: \u0412\u041a\u041b (%d)" % TL_META["translated"], u"RU: OFF" if persistent.pd_tl_off else u"RU: ON (%d)" % TL_META["translated"])
        renpy.restart_interaction()

    def _pd_tl_reload():
        _load_meta_count()
        _load_tl()
        _apply_font()
        _pd_notify(u"Словарь обновлён: %d строк" % TL_META["translated"], u"RU reload: %d" % TL_META["translated"])
        renpy.restart_interaction()

    def _pd_tl_toggle_font():
        persistent.pd_tl_keep_font = not bool(getattr(persistent, "pd_tl_keep_font", False))
        _apply_font()
        try:
            renpy.save_persistent()
        except Exception:
            pass
        _pd_notify(u"Шрифт: авто-кириллица", u"Font: game")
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

    IMG_BTN_HINTS = {
        "start": u"Начать",
        "new": u"Новая игра",
        "newgame": u"Новая игра",
        "continue": u"Продолжить",
        "load": u"Загрузить",
        "save": u"Сохранить",
        "back": u"Назад",
        "return": u"Назад",
        "quit": u"Выход",
        "exit": u"Выход",
        "options": u"Настройки",
        "prefs": u"Настройки",
        "preferences": u"Настройки",
        "settings": u"Настройки",
        "gallery": u"Галерея",
        "music": u"Музыка",
        "history": u"История",
        "help": u"Помощь",
        "about": u"Об игре",
        "skip": u"Пропуск",
        "auto": u"Авто",
        "qsave": u"Б.Сохр",
        "quicksave": u"Б.Сохр",
        "qload": u"Б.Загр",
        "quickload": u"Б.Загр",
        "mainmenu": u"Главное меню",
        "menu": u"Меню",
        "unlock": u"Открыть",
        "lock": u"Закрыть",
        "map": u"Карта",
        "phone": u"Телефон",
        "inventory": u"Инвентарь",
        "bag": u"Инвентарь",
        "stats": u"Параметры",
        "profile": u"Профиль",
        "quest": u"Задания",
        "quests": u"Задания",
        "replay": u"Повтор",
        "credits": u"Титры",
        "extras": u"Дополнительно",
        "close": u"Закрыть",
        "cancel": u"Отмена",
        "confirm": u"Подтвердить",
        "yes": u"Да",
        "no": u"Нет",
        "mute": u"Без звука",
        "hide": u"Скрыть интерфейс",
        "next": u"Далее",
        "prev": u"Назад",
    }

    def _infer_imgbtn_label(kws):
        act = u""
        img = u""
        for k, v in kws:
            if k == "tooltip":
                return None
            if k == "action":
                act = _to_text(v)
            elif k in ("idle", "auto", "hover") and not img:
                img = _to_text(v)
        alow = act.lower()
        for pat, ru in (
            ("showmenu('save')", u"Сохранить"),
            ('showmenu("save")', u"Сохранить"),
            ("showmenu('load')", u"Загрузить"),
            ('showmenu("load")', u"Загрузить"),
            ("showmenu('preferences')", u"Настройки"),
            ('showmenu("preferences")', u"Настройки"),
            ("showmenu('history')", u"История"),
            ('showmenu("history")', u"История"),
            ("showmenu('help')", u"Помощь"),
            ('showmenu("help")', u"Помощь"),
            ("showmenu('about')", u"Об игре"),
            ('showmenu("about")', u"Об игре"),
            ("showmenu('gallery')", u"Галерея"),
            ('showmenu("gallery")', u"Галерея"),
            ("start()", u"Начать"),
            ("return()", u"Назад"),
            ("rollback()", u"Назад"),
            ("quit(", u"Выход"),
            ("mainmenu(", u"Главное меню"),
            ("quicksave(", u"Б.Сохр"),
            ("quickload(", u"Б.Загр"),
            ("skip(", u"Пропуск"),
            ("auto-forward", u"Авто"),
            ("hideinterface(", u"Скрыть интерфейс"),
        ):
            if pat in alow:
                return ru
        if img:
            m = re.search(r"([A-Za-z][A-Za-z0-9_-]{1,30})(?:_[a-z]+)?\.(?:png|webp|jpe?g)", img, re.I)
            if m:
                stem = re.sub(r"[^a-z]", "", m.group(1).lower())
                if stem in IMG_BTN_HINTS:
                    return IMG_BTN_HINTS[stem]
                for part in re.split(r"[_\-\d]+", m.group(1).lower()):
                    if part in IMG_BTN_HINTS:
                        return IMG_BTN_HINTS[part]
        return None

    def _patch_imgbtn_sl(node):
        if node is None:
            return
        if node.__class__.__name__ == "SLDisplayable":
            disp = getattr(node, "displayable", None)
            dname = getattr(disp, "__name__", "").lower() if disp is not None else ""
            if dname in ("imagebutton", "sl2imagebutton"):
                kws = getattr(node, "keyword", None)
                if hasattr(kws, "append"):
                    ru = _infer_imgbtn_label(kws)
                    if ru:
                        kws.append(("tooltip", repr(u"PD_IMG:" + ru)))
        for attr in ("children", "block"):
            ch = getattr(node, attr, None)
            if isinstance(ch, tuple) or hasattr(ch, "append"):
                for c in ch:
                    _patch_imgbtn_sl(c)
            elif ch is not None:
                _patch_imgbtn_sl(ch)
        entries = getattr(node, "entries", None)
        if isinstance(entries, tuple) or hasattr(entries, "append"):
            for entry in entries:
                if (isinstance(entry, tuple) or hasattr(entry, "append")) and len(entry) >= 2:
                    _patch_imgbtn_sl(entry[1])

    try:
        for _stmt in getattr(renpy.game.script, "all_stmts", None) or ():
            if isinstance(_stmt, renpy.ast.Screen):
                _patch_imgbtn_sl(getattr(_stmt, "screen", None))
    except Exception:
        pass

    try:
        if "_pd_tl_img_tooltip" not in config.overlay_screens:
            config.overlay_screens.append("_pd_tl_img_tooltip")
    except Exception:
        pass

    try:
        config.underlay.append(renpy.Keymap(K_F9=_pd_tl_toggle, shift_K_F9=_pd_tl_reload))
    except Exception:
        pass

screen _pd_tl_img_tooltip():
    zorder 950
    if not getattr(persistent, "pd_tl_off", False):
        $ _pd_tt = GetTooltip()
        if _pd_tt and hasattr(_pd_tt, "startswith") and _pd_tt.startswith("PD_IMG:"):
            frame:
                xalign 0.5
                yalign 0.992
                padding (14, 5)
                background Solid("#11131aee")
                text _pd_tt[7:] size 18 color "#f4f6fb" font _pd_tl_font
