extends Node

const PANEL_SIZE := Vector2i(620, 560)
const GOOD := Color(0.55, 0.85, 0.6)
const BAD := Color(0.93, 0.55, 0.5)
const INFO := Color(0.8, 0.82, 0.86)
const MUTED := Color(0.62, 0.64, 0.68)
const GOLD := Color(0.93, 0.78, 0.45)
const HOT := ["money", "cash", "gold", "coin", "coins", "credit", "credits", "gem", "gems", "love", "affection", "heat", "lust", "arousal", "trust", "health", "hp", "stamina", "energy", "vigor", "focus", "mana", "obedience", "patience", "points", "skillpoints", "level", "xp", "exp", "experience", "strength", "charisma", "luck", "karma", "corruption", "notoriety", "reputation", "happiness", "relationship", "friendship"]
const GATHER := ["json", "remap", "translation", "scn", "res", "tscn", "tres", "gdc", "dtl"]
const CODES := ["es", "de", "fr", "it", "ja", "jp", "ko", "pl", "pt", "tr", "uk", "zh", "ar", "hi", "id", "sv", "nl", "cs", "hu", "ro", "th", "vi", "fi", "da", "no", "el", "bg", "he"]

var dir := ""
var cfg := {}
var opts := {"hints": true, "tl": true}

var ru := {}
var ru_low := {}
var native := {}
var swap := {}
var edited := {}
var ru_stamp := 0
var templates := []
var cache := {}
var seen := {}
var seen_dirty := false
var originals := []
var wrappers := []
var keys := {}
var patched := []
var patch_queue := []

var trees := {}
var terms := {}
var by_text := {}
var by_ru := {}
var buttons := {}
var current := []
var log_rows := []
var taken := {}

var layer: CanvasLayer
var tags := {}
var tag_rows := 4
var tag_titles := false
var tag_room := 0.0
var window: Window
var tabs: TabContainer
var now_box: VBoxContainer
var cheat_box: VBoxContainer
var log_box: VBoxContainer
var cheat_query: LineEdit
var undo_stack := []
var frozen := {}
var clock := 0.0
var slow_clock := 0.0
var re_tag := RegEx.new()
var re_space := RegEx.new()
var re_latin := RegEx.new()
var re_cyr := RegEx.new()
var re_slot := RegEx.new()
var re_wrap := RegEx.new()
var re_digit := RegEx.new()


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	dir = String(get_script().resource_path).get_base_dir()
	re_tag.compile("\\[/?[a-zA-Z][^\\]]*\\]")
	re_space.compile("\\s+")
	re_digit.compile("[0-9]")
	re_latin.compile("[A-Za-z]{2}")
	re_cyr.compile("[\\x{0400}-\\x{04FF}]")
	re_slot.compile("<<[^>]*>>|\\{[^{}]*\\}|%[-+0-9.]*[sdifxc]")
	re_wrap.compile("^((?:\\s|\\[/?[a-zA-Z][^\\]]*\\])*)([\\s\\S]*?)((?:\\s|\\[/?[a-zA-Z][^\\]]*\\])*)$")
	if OS.get_environment("PD_GODOT_DUMP") == "1":
		_dump.call_deferred()
		return
	cfg = _read(dir + "/config.json", {})
	var saved = _read("user://pd_godot.json", {})
	for k in opts:
		opts[k] = bool(saved.get(k, true))
	taken = saved.get("taken", {})
	layer = CanvasLayer.new()
	layer.layer = 120
	add_child(layer)
	var data = _read(dir + "/hints.json", {})
	terms = data.get("terms", {})
	if cfg.get("hints", false):
		_load_hints(data.get("trees", {}))
	if cfg.get("tl", false):
		_setup_translation.call_deferred()
	get_tree().node_added.connect(_on_node_added)
	_collect(get_tree().root)
	_gather.call_deferred(3000)
	var total := 0
	for t in trees:
		total += trees[t].size()
	_write(dir + "/status.json", {"ok": true, "trees": trees.size(), "choices": total, "engine": Engine.get_version_info().get("string", "")})


func _read(path: String, fallback):
	if not FileAccess.file_exists(path):
		return fallback
	var f = FileAccess.open(path, FileAccess.READ)
	if f == null:
		return fallback
	var v = JSON.parse_string(f.get_as_text())
	return v if typeof(v) == typeof(fallback) else fallback


func _write(path: String, value) -> void:
	var f = FileAccess.open(path, FileAccess.WRITE)
	if f:
		f.store_string(JSON.stringify(value))


func _save_opts() -> void:
	_write("user://pd_godot.json", {"hints": opts.hints, "tl": opts.tl, "taken": taken})


func _dump() -> void:
	await get_tree().create_timer(2.0).timeout
	await _gather(200000)
	var out := {}
	for loc in TranslationServer.get_loaded_locales():
		if not String(loc).begins_with("en"):
			continue
		var t = TranslationServer.get_translation_object(loc)
		if t == null:
			continue
		if t.has_method("get_translated_message_list"):
			for m in t.get_translated_message_list():
				out[String(m)] = true
		for k in t.get_message_list():
			out[String(t.get_message(k))] = true
	_write(dir + "/dump.json", out.keys())
	get_tree().quit()


func _gather(budget: int) -> void:
	if not FileAccess.file_exists(dir + "/gather"):
		return
	var part := dir + "/texts.part"
	var out = FileAccess.open(part, FileAccess.WRITE)
	if out == null:
		return
	out.store_buffer("GDPC".to_ascii_buffer())
	for n in [3, Engine.get_version_info().major, Engine.get_version_info().minor, 0, 0]:
		out.store_32(n)
	out.store_64(112)
	out.store_64(0)
	while out.get_position() < 112:
		out.store_8(0)
	var rows := []
	var folders := ["res://"]
	var until := Time.get_ticks_usec() + budget
	while not folders.is_empty():
		var folder: String = folders.pop_back()
		var d = DirAccess.open(folder)
		if d == null:
			continue
		d.include_hidden = true
		for sub in d.get_directories():
			folders.append(folder.path_join(sub))
		for name in d.get_files():
			if not GATHER.has(name.get_extension().to_lower()):
				continue
			var path := folder.path_join(name)
			var f = FileAccess.open(path, FileAccess.READ)
			if f == null or f.get_length() > 25165824:
				continue
			rows.append([path.to_utf8_buffer(), out.get_position() - 112, f.get_length()])
			out.store_buffer(f.get_buffer(f.get_length()))
			if Time.get_ticks_usec() > until:
				await get_tree().process_frame
				until = Time.get_ticks_usec() + budget
	var start: int = out.get_position()
	out.store_32(rows.size())
	for r in rows:
		out.store_32(r[0].size())
		out.store_buffer(r[0])
		out.store_64(r[1])
		out.store_64(r[2])
		for i in 5:
			out.store_32(0)
	out.seek(32)
	out.store_64(start)
	out.close()
	if rows.is_empty():
		return
	DirAccess.rename_absolute(part, dir + "/texts.pck")
	DirAccess.remove_absolute(dir + "/gather")


func _process(delta: float) -> void:
	if dir == "" or layer == null:
		return
	if not patch_queue.is_empty():
		_patch_step()
	clock += delta
	slow_clock += delta
	if clock >= 0.2:
		clock = 0.0
		_apply_frozen()
		if cfg.get("hints", false):
			_scan_choices()
	if slow_clock >= 2.0:
		slow_clock = 0.0
		if cfg.get("tl", false):
			_reload_ru()
			_flush_seen()
	_place_tags()


func _input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		if event.keycode == KEY_F8 and layer:
			get_viewport().set_input_as_handled()
			_toggle_window()
		elif event.keycode == KEY_F9 and cfg.get("tl", false):
			get_viewport().set_input_as_handled()
			_set_tl(not opts.tl)


func _setup_translation() -> void:
	for k in _read(dir + "/keys.json", []):
		keys[String(k)] = true
	native = _read(dir + "/native.json", {})
	var locales := {"en": true, TranslationServer.get_locale(): true}
	for loc in TranslationServer.get_loaded_locales():
		locales[String(loc)] = true
		for i in 64:
			var t = TranslationServer.get_translation_object(loc)
			if t == null or originals.has(t):
				break
			originals.append(t)
			TranslationServer.remove_translation(t)
	var script = load(dir + "/tr.gd")
	for loc in locales:
		var w = script.new()
		w.locale = loc
		w.core = self
		wrappers.append(w)
		TranslationServer.add_translation(w)
	var root = get_tree().root
	if "auto_translate_mode" in root and root.auto_translate_mode == 2:
		root.auto_translate_mode = 1
	_reload_ru()
	for delay in [1.0, 6.0, 25.0]:
		get_tree().create_timer(delay).timeout.connect(_patch_start)


func _exit_tree() -> void:
	_unpatch()
	for w in wrappers:
		TranslationServer.remove_translation(w)
		w.core = null
	wrappers = []
	for t in originals:
		TranslationServer.add_translation(t)
	originals = []


func _reload_ru() -> void:
	var path := dir + "/zz_pd_translate.ru.json"
	var stamp := FileAccess.get_modified_time(path) if FileAccess.file_exists(path) else 0
	if stamp == ru_stamp:
		return
	ru_stamp = stamp
	ru = _read(path, {})
	ru_low = {}
	by_ru = {}
	templates = []
	cache = {}
	for k in ru:
		if ru[k] == k:
			continue
		ru_low[k.to_lower()] = k
		var plain := _norm(k)
		if by_text.has(plain):
			by_ru[_norm(ru[k])] = by_text[plain]
		if re_slot.search(k):
			var t = _make_template(k, ru[k])
			if t:
				templates.append(t)
	_unpatch()
	swap = {}
	edited = {}
	var shared := {}
	for kind in ["good", "bad"]:
		var own: Dictionary = native.get(kind, {})
		for en in own:
			var fresh: bool = ru.has(en) and not own[en].has(ru[en])
			for old in own[en]:
				var to: String = ru[en] if fresh else old
				if swap.get(old, to) != to:
					shared[old] = true
				swap[old] = to
				if fresh:
					edited[en + "|" + old] = to
	for old in shared:
		swap.erase(old)
	if opts.tl:
		_patch_start()
	_refresh_texts()


func _make_template(en: String, tr_ru: String):
	var names := []
	var pattern := "^"
	var pos := 0
	var plain := 0
	for m in re_slot.search_all(en):
		var part := en.substr(pos, m.get_start() - pos)
		plain += part.strip_edges().length()
		pattern += _escape(part) + "([\\s\\S]*?)"
		names.append(m.get_string())
		pos = m.get_end()
	var tail := en.substr(pos)
	plain += tail.strip_edges().length()
	if plain < 4 or not re_latin.search(re_slot.sub(en, "", true)):
		return null
	var re := RegEx.new()
	if re.compile(pattern + _escape(tail) + "$") != OK:
		return null
	return {"re": re, "names": names, "ru": tr_ru, "head": en.substr(0, re_slot.search(en).get_start())}


func _escape(s: String) -> String:
	var out := ""
	for c in s:
		if c in "\\^$.|?*+()[]{}":
			out += "\\"
		out += c
	return out


func _fill(t: Dictionary, m: RegExMatch) -> String:
	var out := ""
	var pos := 0
	var used := {}
	for slot in re_slot.search_all(t.ru):
		out += t.ru.substr(pos, slot.get_start() - pos)
		pos = slot.get_end()
		var name := slot.get_string()
		var idx := -1
		for i in t.names.size():
			if t.names[i] == name and not used.has(i):
				idx = i
				break
		if idx < 0:
			idx = t.names.find(name)
		if idx < 0:
			out += name
			continue
		used[idx] = true
		var got := m.get_string(idx + 1)
		out += ru.get(got, got)
	return out + t.ru.substr(pos)


func _lookup(s: String) -> String:
	if ru.has(s):
		return ru[s]
	var parts = re_wrap.search(s)
	var core := s
	if parts:
		core = parts.get_string(2)
		if core != s and ru.has(core):
			return parts.get_string(1) + ru[core] + parts.get_string(3)
	var low := core.to_lower()
	if core.length() > 1 and core == core.to_upper() and ru_low.has(low):
		var up: String = ru[ru_low[low]]
		return (parts.get_string(1) if parts else "") + up.to_upper() + (parts.get_string(3) if parts else "")
	for t in templates:
		if t.head != "" and not core.begins_with(t.head):
			continue
		var m = t.re.search(core)
		if m:
			return (parts.get_string(1) if parts else "") + _fill(t, m) + (parts.get_string(3) if parts else "")
	if s.contains("\n"):
		var lines := s.split("\n")
		var hit := false
		for i in lines.size():
			if ru.has(lines[i]):
				lines[i] = ru[lines[i]]
				hit = true
		if hit:
			return "\n".join(lines)
	return ""


func translate(src: String, loc: String) -> String:
	if src == "":
		return ""
	var key := loc + "|" + src
	if cache.has(key):
		return cache[key]
	var text := src
	var own := _original(src, loc)
	if own != "":
		text = own
	var res := own
	if opts.tl and swap.has(text):
		res = swap[text]
	elif opts.tl and re_latin.search(text) and not re_cyr.search(text):
		var hit := _lookup(text)
		if hit != "":
			res = hit
		elif seen.size() < 5000 and text.length() < 2000 and not text.contains("res://") and not re_digit.search(text):
			if not seen.has(text):
				seen[text] = true
				seen_dirty = true
	if cache.size() > 20000:
		cache = {}
	cache[key] = res
	return res


func _original(src: String, loc: String) -> String:
	var lang := loc.get_slice("_", 0)
	for want in [loc, lang, "en"]:
		for t in originals:
			var tl := String(t.locale)
			if tl == want or tl.get_slice("_", 0) == want:
				var got := String(t.get_message(StringName(src)))
				if got != "":
					return got
	return ""


func _flush_seen() -> void:
	if not seen_dirty:
		return
	seen_dirty = false
	var all := {}
	for s in _read(dir + "/seen.json", []):
		all[s] = true
	for s in seen:
		all[s] = true
	_write(dir + "/seen.json", all.keys())


func _set_tl(on: bool) -> void:
	opts.tl = on
	cache = {}
	if on:
		_patch_start()
	else:
		_unpatch()
	_refresh_texts()
	_save_opts()


func _refresh_texts() -> void:
	get_tree().root.propagate_notification(NOTIFICATION_TRANSLATION_CHANGED)


func _patch_start() -> void:
	if not opts.tl or ru.is_empty():
		return
	patch_queue = []
	for n in get_tree().root.get_children():
		if n == self or n == get_tree().current_scene:
			continue
		for p in n.get_property_list():
			if int(p.usage) & PROPERTY_USAGE_SCRIPT_VARIABLE and p.type in [TYPE_DICTIONARY, TYPE_NIL, TYPE_ARRAY]:
				var v = n.get(p.name)
				if typeof(v) == TYPE_DICTIONARY or typeof(v) == TYPE_ARRAY:
					patch_queue.append([v, false, 0, null])


func _patch_step() -> void:
	var until := Time.get_ticks_usec() + 4000
	while not patch_queue.is_empty() and Time.get_ticks_usec() < until:
		var job = patch_queue.pop_back()
		var box = job[0]
		var depth: int = job[2]
		var twin = job[3]
		if depth > 12 or box.is_read_only():
			continue
		if typeof(box) == TYPE_ARRAY:
			if box.is_typed():
				continue
			for i in box.size():
				_patch_value(box, i, box[i], job[1], depth, twin[i] if typeof(twin) == TYPE_ARRAY and i < twin.size() else null)
			continue
		var english: bool = job[1]
		var has_en: bool = box.has("en")
		if has_en and typeof(box.en) == TYPE_DICTIONARY and typeof(box.get("ru")) == TYPE_DICTIONARY:
			patch_queue.append([box.en, true, depth + 1, null])
			patch_queue.append([box.ru, true, depth + 1, box.en])
			continue
		for k in box.keys():
			if has_en and typeof(k) == TYPE_STRING and CODES.has(k.get_slice("_", 0)):
				continue
			_patch_value(box, k, box[k], english or (has_en and str(k).get_slice("_", 0) in ["en", "ru"]), depth, twin.get(k) if typeof(twin) == TYPE_DICTIONARY else null)


func _patch_value(box, k, v, english: bool, depth: int, twin) -> void:
	match typeof(v):
		TYPE_DICTIONARY, TYPE_ARRAY:
			if not v.is_empty():
				patch_queue.append([v, english, depth + 1, twin])
		TYPE_STRING:
			var to = ru.get(v, swap.get(v, v))
			if typeof(twin) == TYPE_STRING and not ru.has(v) and (ru.has(twin) or native.get("good", {}).has(twin)):
				to = edited.get(twin + "|" + v, v)
			if to == v:
				return
			if english or (typeof(box) == TYPE_ARRAY and v.contains(" ")) or (keys.has(str(k)) and (v.contains(" ") or str(k).to_lower() != "name")):
				patched.append([box, k, v])
				box[k] = to


func _unpatch() -> void:
	patch_queue = []
	for p in patched:
		p[0][p[1]] = p[2]
	patched = []


func _on_node_added(n: Node) -> void:
	if n is BaseButton and not (window and window.is_ancestor_of(n)):
		buttons[n.get_instance_id()] = n


func _collect(n: Node) -> void:
	_on_node_added(n)
	for c in n.get_children():
		_collect(c)


func _norm(s: String) -> String:
	return re_space.sub(re_tag.sub(s, "", true), " ", true).strip_edges().to_lower()


func _load_hints(src: Dictionary) -> void:
	trees = src
	for t in trees:
		for id in trees[t]:
			var c = trees[t][id]
			c["tree"] = t
			c["id"] = id
			var k := _norm(c.t)
			if k == "":
				continue
			if not by_text.has(k):
				by_text[k] = []
			by_text[k].append(c)


func _facts(b: BaseButton) -> Dictionary:
	var texts := []
	var arrays := []
	if b is Button and b.text != "":
		texts.append(b.text)
	var n: Node = b
	for up in 3:
		if n == null or n == get_tree().root or n == get_tree().current_scene:
			break
		if n.get_script():
			for p in n.get_property_list():
				if int(p.usage) & PROPERTY_USAGE_SCRIPT_VARIABLE:
					var v = n.get(p.name)
					if typeof(v) == TYPE_STRING and v != "":
						texts.append(v)
					elif typeof(v) == TYPE_ARRAY and v.size() >= 2:
						arrays.append(v)
		if up > 0 or not (b is Button) or b.text == "":
			for c in n.get_children():
				if c is RichTextLabel:
					texts.append(c.get_parsed_text())
				elif c is Label:
					texts.append(c.text)
				elif c is Container:
					for g in c.get_children():
						if g is RichTextLabel:
							texts.append(g.get_parsed_text())
						elif g is Label:
							texts.append(g.text)
		n = n.get_parent()
	return {"texts": texts, "arrays": arrays}


func _same_go(c: Dictionary, target) -> bool:
	if typeof(target) == TYPE_ARRAY:
		if target.size() != c.go.size():
			return false
		for i in target.size():
			if str(target[i]) != str(c.go[i]):
				return false
		return true
	return str(target) == str(c.id) or (c.go.size() > 0 and str(target) == str(c.go[0]))


func _text_fits(c: Dictionary, texts: Array) -> bool:
	var own := [_norm(c.t)]
	if ru.has(c.t):
		own.append(_norm(ru[c.t]))
	for t in texts:
		var x := _norm(t)
		for o in own:
			if o != "" and (x == o or x.begins_with(o)):
				return true
	return false


func _candidates(b: BaseButton) -> Array:
	var f := _facts(b)
	for a in f.arrays:
		if typeof(a[0]) == TYPE_STRING and trees.has(a[0]):
			var fit := []
			for id in trees[a[0]]:
				if _same_go(trees[a[0]][id], a[1]):
					fit.append(trees[a[0]][id])
			if fit.size() > 1:
				var close := fit.filter(func(c): return _text_fits(c, f.texts))
				if not close.is_empty():
					fit = close
			if not fit.is_empty():
				b.set_meta("pd_sure", true)
				return fit
	b.set_meta("pd_sure", false)
	for t in f.texts:
		var k := _norm(t)
		if by_text.has(k):
			return by_text[k]
		if by_ru.has(k):
			return by_ru[k]
	return []


func _scan_choices() -> void:
	var live := []
	for id in buttons.keys():
		var b = buttons[id]
		if not is_instance_valid(b):
			buttons.erase(id)
			continue
		if not b.is_inside_tree() or not b.is_visible_in_tree() or b.get_viewport() != get_viewport():
			continue
		var mark := "%s|%s" % [b.text if b is Button else "", b.get_parent().get_child_count()]
		var old = b.get_meta("pd_mark") if b.has_meta("pd_mark") else ""
		if old != mark or not b.has_meta("pd_fit") or (b.get_meta("pd_fit").is_empty() and b.get_meta("pd_tries") < 5):
			b.set_meta("pd_tries", 0 if old != mark else int(b.get_meta("pd_tries")) + 1)
			b.set_meta("pd_mark", mark)
			b.set_meta("pd_fit", _candidates(b))
		var fit: Array = b.get_meta("pd_fit")
		if not fit.is_empty():
			live.append([b, fit])
	var sure := live.filter(func(l): return l[0].get_meta("pd_sure"))
	if not sure.is_empty():
		live = sure
	var votes := {}
	for l in live:
		var once := {}
		for c in l[1]:
			once[c.tree] = true
		for t in once:
			votes[t] = votes.get(t, 0) + 1
	var next := []
	for l in live:
		var best := 0
		for c in l[1]:
			best = maxi(best, votes[c.tree])
		var top: Array = l[1].filter(func(c): return votes[c.tree] == best)
		var same := true
		for c in top:
			same = same and str(c.h) == str(top[0].h)
		if same and not l[0].get_meta("pd_sure") and best < 2 and not _norm(top[0].t).contains(" "):
			same = false
		if same:
			next.append([l[0], top[0]])
			if not l[0].has_meta("pd_hook"):
				l[0].set_meta("pd_hook", true)
				l[0].pressed.connect(_on_choice.bind(l[0]))
			l[0].set_meta("pd_now", top[0])
	var changed := next.size() != current.size()
	for i in next.size():
		changed = changed or next[i][0] != current[i][0] or next[i][1] != current[i][1]
	current = next
	if changed:
		tag_rows = 4
		tag_titles = false
		_draw_tags()
		if window and window.visible:
			_fill_now()


func _on_choice(b: BaseButton) -> void:
	if not b.has_meta("pd_now"):
		return
	var c = b.get_meta("pd_now")
	taken[c.tree + ":" + c.id] = true
	log_rows.push_front(c)
	log_rows.resize(mini(log_rows.size(), 100))
	_save_opts()
	if window and window.visible:
		_fill_log()


func _shown(s: String) -> String:
	return re_tag.sub(ru.get(s, s) if opts.tl else s, "", true)


func _color(kind: String) -> Color:
	return GOOD if kind == "good" else BAD if kind == "bad" else INFO


func _draw_tags() -> void:
	for b in tags:
		tags[b].queue_free()
	tags = {}
	if not opts.hints:
		return
	for pair in current:
		var c = pair[1]
		var rows: Array = c.h.slice(0, tag_rows)
		var was: bool = taken.has(c.tree + ":" + c.id) and c.h.any(func(x): return x[0] != "info")
		if rows.is_empty():
			continue
		var box := PanelContainer.new()
		var style := StyleBoxFlat.new()
		style.bg_color = Color(0.07, 0.07, 0.09, 0.86)
		style.set_corner_radius_all(6)
		style.content_margin_left = 8
		style.content_margin_right = 8
		style.content_margin_top = 3
		style.content_margin_bottom = 3
		box.add_theme_stylebox_override("panel", style)
		box.mouse_filter = Control.MOUSE_FILTER_IGNORE
		box.visible = false
		var list := VBoxContainer.new()
		list.add_theme_constant_override("separation", 0)
		list.mouse_filter = Control.MOUSE_FILTER_IGNORE
		box.add_child(list)
		if tag_titles:
			var title := _shown(c.t)
			list.add_child(_text(title if title.length() < 42 else title.left(40) + "…", GOLD, 13))
		for r in rows:
			list.add_child(_text(r[1], _color(r[0]), 13))
		if c.h.size() > tag_rows:
			list.add_child(_text("ещё %d, F8" % (c.h.size() - tag_rows), MUTED, 12))
		if was:
			list.add_child(_text("выбирали", MUTED, 12))
		layer.add_child(box)
		tags[pair[0]] = box
		if tag_room >= 160.0:
			for l in list.get_children():
				l.text = _fold(l, tag_room - 16.0)


func _fold(l: Label, width: float) -> String:
	var font := l.get_theme_font("font")
	var size := l.get_theme_font_size("font_size")
	var out := ""
	var line := ""
	for word in l.text.split(" "):
		var longer := word if line == "" else line + " " + word
		if line != "" and font.get_string_size(longer, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x > width:
			out += line + "\n"
			line = "   " + word
		else:
			line = longer
	return out + line


func _place_tags() -> void:
	var screen := get_viewport().get_visible_rect().size
	var room := INF
	for b in tags:
		if is_instance_valid(b) and b.is_inside_tree() and b.is_visible_in_tree():
			var at: Rect2 = b.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, b.size)
			room = minf(room, maxf(screen.x - at.end.x, at.position.x) - 12)
	if room != INF and absf(room - tag_room) > 2:
		tag_room = room
		_draw_tags()
	var spots := []
	for b in tags:
		var box = tags[b]
		if not is_instance_valid(b) or not b.is_inside_tree() or not b.is_visible_in_tree():
			box.visible = false
			continue
		var r: Rect2 = b.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, b.size)
		var s: Vector2 = box.get_combined_minimum_size()
		var x := r.end.x + 8
		if x + s.x > screen.x:
			x = r.position.x - s.x - 8
		if x < 0:
			x = maxf(0.0, minf(r.end.x, screen.x) - s.x - 6)
		spots.append([box, Rect2(Vector2(x, maxf(0.0, r.get_center().y - s.y / 2)), s), r.get_center().y])
	spots.sort_custom(func(a, b): return a[2] < b[2])
	var crowded := false
	for i in spots.size():
		for j in i:
			if _beside(spots[i][1], spots[j][1]) and spots[i][1].position.y < spots[j][1].end.y + 4:
				spots[i][1].position.y = spots[j][1].end.y + 4
				crowded = true
	for i in range(spots.size() - 1, -1, -1):
		var low := screen.y
		for j in range(i + 1, spots.size()):
			if _beside(spots[i][1], spots[j][1]):
				low = minf(low, spots[j][1].position.y - 4)
		spots[i][1].position.y = minf(spots[i][1].position.y, low - spots[i][1].size.y)
	if crowded and not tag_titles:
		tag_titles = true
		_draw_tags()
		_place_tags()
		return
	if tag_rows > 1 and spots.any(func(x): return x[1].position.y < 0):
		tag_rows -= 1
		_draw_tags()
		_place_tags()
		return
	for x in spots:
		x[0].position = x[1].position
		x[0].size = x[1].size
		x[0].visible = x[1].position.y >= 0


func _beside(a: Rect2, b: Rect2) -> bool:
	return a.position.x < b.end.x and b.position.x < a.end.x


func _own(n: Node) -> void:
	if "auto_translate_mode" in n:
		n.auto_translate_mode = 2


func _text(s: String, color := INFO, size := 14) -> Label:
	var l := Label.new()
	_own(l)
	l.text = s
	l.add_theme_color_override("font_color", color)
	l.add_theme_font_size_override("font_size", size)
	l.mouse_filter = Control.MOUSE_FILTER_IGNORE
	return l


func _wrapped(s: String, color := INFO, size := 14) -> Label:
	var l := _text(s, color, size)
	l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	l.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	return l


func _button(s: String, action: Callable) -> Button:
	var b := Button.new()
	_own(b)
	b.text = s
	b.focus_mode = Control.FOCUS_NONE
	b.pressed.connect(action)
	return b


func _page(title: String) -> VBoxContainer:
	var page := VBoxContainer.new()
	page.name = title
	tabs.add_child(page)
	return page


func _scroller(page: VBoxContainer) -> VBoxContainer:
	var scroll := ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	page.add_child(scroll)
	var box := VBoxContainer.new()
	box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(box)
	return box


func _build_window() -> void:
	window = Window.new()
	window.title = "Помощник"
	window.visible = false
	window.transient = true
	window.theme = Theme.new()
	window.theme.default_font_size = 14
	window.close_requested.connect(_toggle_window)
	window.window_input.connect(_on_window_input)
	_own(window)
	add_child(window)
	var back := Panel.new()
	back.set_anchors_preset(Control.PRESET_FULL_RECT)
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.1, 0.1, 0.12)
	back.add_theme_stylebox_override("panel", style)
	window.add_child(back)
	tabs = TabContainer.new()
	tabs.set_anchors_preset(Control.PRESET_FULL_RECT)
	window.add_child(tabs)
	if cfg.get("hints", false):
		now_box = _scroller(_page("Выбор"))
	var cheats := _page("Читы")
	var top := HBoxContainer.new()
	cheats.add_child(top)
	cheat_query = LineEdit.new()
	cheat_query.placeholder_text = "Найти: деньги, love, level…"
	cheat_query.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	cheat_query.text_changed.connect(func(_t): _fill_cheats())
	top.add_child(cheat_query)
	top.add_child(_button("Обновить", _fill_cheats))
	top.add_child(_button("Отменить", _undo))
	cheat_box = _scroller(cheats)
	if cfg.get("hints", false):
		log_box = _scroller(_page("Журнал"))
	var settings := _page("Настройки")
	if cfg.get("hints", false):
		var h := CheckButton.new()
		h.text = "Подсказки рядом с вариантами"
		h.button_pressed = opts.hints
		h.toggled.connect(_set_hints)
		settings.add_child(h)
	if cfg.get("tl", false):
		var t := CheckButton.new()
		t.text = "Русский перевод (F9)"
		t.button_pressed = opts.tl
		t.toggled.connect(_set_tl)
		settings.add_child(t)
	settings.add_child(_wrapped("F8 открывает и закрывает помощник. Сохранения мод сам не меняет, но значения из читов попадут в сейв, когда вы сохранитесь.", MUTED, 13))


func _set_hints(on: bool) -> void:
	opts.hints = on
	_save_opts()
	_draw_tags()


func _on_window_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo and event.keycode in [KEY_F8, KEY_ESCAPE]:
		window.set_input_as_handled()
		_toggle_window()


func _toggle_window() -> void:
	if window == null:
		_build_window()
	if window.visible:
		window.hide()
		return
	var screen := Vector2i(get_viewport().get_visible_rect().size)
	window.popup_centered(Vector2i(mini(PANEL_SIZE.x, screen.x - 40), mini(PANEL_SIZE.y, screen.y - 60)))
	_fill_now()
	_fill_cheats()
	_fill_log()


func _clear(box: Node) -> void:
	for c in box.get_children():
		box.remove_child(c)
		c.queue_free()


func _choice_card(box: VBoxContainer, c: Dictionary, sub := "") -> void:
	box.add_child(_wrapped(_shown(c.t), GOLD, 15))
	if sub != "":
		box.add_child(_wrapped(sub, MUTED, 13))
	for r in c.h:
		box.add_child(_wrapped("   " + r[1], _color(r[0]), 13))
	if c.h.is_empty() and sub == "":
		box.add_child(_wrapped("   ни на что заметное не влияет", MUTED, 13))
	box.add_child(HSeparator.new())


func _fill_now() -> void:
	if now_box == null:
		return
	_clear(now_box)
	if current.is_empty():
		now_box.add_child(_wrapped("Сейчас на экране нет выбора, который мод узнал.", MUTED))
		return
	var shown := {}
	var groups := {}
	for pair in current:
		var c = pair[1]
		shown[c.tree + ":" + c.id] = true
		if c.g != null:
			groups[c.tree + ":" + str(c.g)] = c
		_choice_card(now_box, c, "выбирали раньше" if taken.has(c.tree + ":" + c.id) else "")
	var title := false
	for g in groups:
		var tree: String = groups[g].tree
		for id in trees[tree]:
			var c = trees[tree][id]
			if c.g == groups[g].g and c.n != "" and not shown.has(tree + ":" + id):
				if not title:
					title = true
					now_box.add_child(_text("Сейчас закрыто", MUTED, 15))
				_choice_card(now_box, c, "нужно: " + c.n)


func _fill_log() -> void:
	if log_box == null:
		return
	_clear(log_box)
	if log_rows.is_empty():
		log_box.add_child(_wrapped("Здесь появятся варианты, которые вы выберете.", MUTED))
	for c in log_rows:
		_choice_card(log_box, c)


func _label_of(key: String) -> String:
	var name: String = terms.get(key.to_lower(), "")
	return "%s (%s)" % [name, key] if name != "" else key.replace("_", " ")


func _score(key: String, path: String) -> int:
	var low := key.to_lower()
	for word in ["override", "balance", "const", "config", "default", "starting", "static", "threshold", "database"]:
		if low.contains(word) or path.to_lower().contains(word):
			return 0
	if HOT.has(low):
		return 3
	for part in low.split("_"):
		if HOT.has(part):
			return 1 if low.begins_with("max") or low.contains("mult") or low.contains("cap") or low.contains("threshold") else 2
	return 0


func _variables(query: String) -> Array:
	var out := []
	var visited := {}
	var queue := []
	for n in get_tree().root.get_children():
		if n != self:
			queue.append([n, String(n.name), 0])
	var budget := 60000
	var at := 0
	while at < queue.size() and budget > 0:
		var box = queue[at][0]
		var path: String = queue[at][1]
		var depth: int = queue[at][2]
		at += 1
		if typeof(box) == TYPE_DICTIONARY:
			if box.size() > 300:
				continue
			for k in box:
				budget -= 1
				_look(out, queue, box, k, box[k], path, depth, query)
			continue
		if not is_instance_valid(box) or visited.has(box.get_instance_id()):
			continue
		visited[box.get_instance_id()] = true
		if box.get_script():
			for p in box.get_property_list():
				if int(p.usage) & PROPERTY_USAGE_SCRIPT_VARIABLE:
					budget -= 1
					_look(out, queue, box, p.name, box.get(p.name), path, depth, query)
		if box is Node and depth < 6 and box != window:
			for c in box.get_children():
				if c.get_script() or c.get_child_count() > 0:
					queue.append([c, path if not c.get_script() else String(c.name), depth + 1])
	out.sort_custom(func(a, b): return a.score > b.score if a.score != b.score else a.path + a.name < b.path + b.name)
	return out


func _look(out: Array, queue: Array, box, k, v, path: String, depth: int, query: String) -> void:
	match typeof(v):
		TYPE_INT, TYPE_FLOAT, TYPE_BOOL:
			var name := str(k)
			var score := _score(name, path)
			if typeof(v) == TYPE_BOOL:
				score = 0
			if query == "" and score < 2:
				return
			if query != "" and not (path + " " + name + " " + _label_of(name)).to_lower().contains(query):
				return
			out.append({"box": box, "key": k, "name": name, "path": path, "score": score, "id": "%s|%s" % [path, name]})
		TYPE_DICTIONARY:
			if depth < 5 and not v.is_empty():
				queue.append([v, path + " / " + str(k), depth + 1])
		TYPE_OBJECT:
			if v is Resource and v.get_script() and depth < 5:
				queue.append([v, path + " / " + str(k), depth + 1])


func _value(e: Dictionary):
	if typeof(e.box) == TYPE_DICTIONARY:
		return e.box.get(e.key)
	return e.box.get(e.key) if is_instance_valid(e.box) else null


func _set_value(e: Dictionary, v) -> void:
	if typeof(e.box) == TYPE_DICTIONARY:
		e.box[e.key] = v
	elif is_instance_valid(e.box):
		e.box.set(e.key, v)


func _change(e: Dictionary, v, refresh: Callable) -> void:
	var old = _value(e)
	if old == null:
		return
	undo_stack.append([e, old])
	_set_value(e, int(v) if typeof(old) == TYPE_INT else float(v) if typeof(old) == TYPE_FLOAT else bool(v))
	if frozen.has(e.id):
		frozen[e.id][1] = _value(e)
	refresh.call()


func _undo() -> void:
	if undo_stack.is_empty():
		return
	var last = undo_stack.pop_back()
	_set_value(last[0], last[1])
	frozen.erase(last[0].id)
	_fill_cheats()


func _apply_frozen() -> void:
	for id in frozen.keys():
		var f = frozen[id]
		var now = _value(f[0])
		if now == null:
			frozen.erase(id)
		elif now != f[1]:
			_set_value(f[0], f[1])


func _fill_cheats() -> void:
	_clear(cheat_box)
	var rows := _variables(cheat_query.text.strip_edges().to_lower())
	if rows.is_empty():
		cheat_box.add_child(_wrapped("Ничего не нашлось. Попробуйте английское название из игры.", MUTED))
	var last := ""
	for e in rows.slice(0, 120):
		if e.path != last:
			last = e.path
			cheat_box.add_child(_wrapped(last, MUTED, 12))
		cheat_box.add_child(_cheat_row(e))
	if rows.size() > 120:
		cheat_box.add_child(_wrapped("Показаны первые 120 из %d, уточните поиск." % rows.size(), MUTED, 13))


func _cheat_row(e: Dictionary) -> HBoxContainer:
	var row := HBoxContainer.new()
	var name := _text(_label_of(e.name))
	name.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	name.clip_text = true
	row.add_child(name)
	var v = _value(e)
	if typeof(v) == TYPE_BOOL:
		var sw := CheckButton.new()
		sw.button_pressed = v
		sw.focus_mode = Control.FOCUS_NONE
		sw.toggled.connect(func(on): _change(e, on, func(): pass))
		row.add_child(sw)
		return row
	var edit := LineEdit.new()
	edit.custom_minimum_size = Vector2(90, 0)
	edit.text = str(v)
	var refresh := func(): edit.text = str(_value(e))
	edit.text_submitted.connect(func(t):
		if t.is_valid_float():
			_change(e, t.to_float(), refresh)
		else:
			refresh.call())
	for step in [-10, -1]:
		row.add_child(_button(str(step), func(): _change(e, _value(e) + step, refresh)))
	row.add_child(edit)
	for step in [1, 10, 100]:
		row.add_child(_button("+" + str(step), func(): _change(e, _value(e) + step, refresh)))
	var lock := CheckBox.new()
	lock.text = "держать"
	lock.focus_mode = Control.FOCUS_NONE
	lock.button_pressed = frozen.has(e.id)
	lock.toggled.connect(func(on):
		if on:
			frozen[e.id] = [e, _value(e)]
		else:
			frozen.erase(e.id))
	row.add_child(lock)
	return row
