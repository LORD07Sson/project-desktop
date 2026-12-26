extends Translation

var core = null


func _get_message(src: StringName, _context: StringName) -> StringName:
	if core == null:
		return StringName()
	return StringName(core.translate(String(src), String(locale)))
