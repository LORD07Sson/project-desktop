using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using BepInEx;
using UnityEngine;

namespace PdHelper
{
    [BepInPlugin("pd.helper", "PD Helper", "1.0.0")]
    public class Plugin : BaseUnityPlugin
    {
        Panel panel;

        void Awake()
        {
            panel = gameObject.AddComponent<Panel>();
            panel.Log = Logger;
            panel.Titles = LoadTitles();
            panel.enabled = false;
            Logger.LogInfo("F8 opens the cheat panel");
        }

        void Update()
        {
            Native.Poll(panel.IsOpen);
            if (Native.Hit(Panel.KeyF8)) panel.Toggle();
            panel.Tick();
        }

        void OnDestroy()
        {
            if (panel != null) panel.Close();
        }

        static Dictionary<string, string> LoadTitles()
        {
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var pair in BuiltIn.Split('|'))
            {
                var eq = pair.IndexOf('=');
                map[pair.Substring(0, eq)] = pair.Substring(eq + 1);
            }
            try
            {
                var path = Path.Combine(Path.Combine(Path.Combine(Path.Combine(Paths.BepInExRootPath, "Translation"), "ru"), "pd"), "ru.tsv");
                if (File.Exists(path))
                {
                    foreach (var line in File.ReadAllLines(path, Encoding.UTF8))
                    {
                        var tab = line.IndexOf('\t');
                        if (tab <= 1 || tab > 24 || line.Length - tab > 32 || line.IndexOf('\\') >= 0) continue;
                        map[line.Substring(0, tab)] = line.Substring(tab + 1);
                    }
                }
            }
            catch
            {
            }
            return map;
        }

        const string BuiltIn = "Money=Деньги|Cash=Деньги|Gold=Золото|Coin=Монеты|Coins=Монеты|Credits=Кредиты|Gems=Самоцветы|Health=Здоровье|Hp=Здоровье|Lives=Жизни|Mana=Мана|"
            + "Mp=Мана|Stamina=Выносливость|Energy=Энергия|Hunger=Голод|Thirst=Жажда|Sanity=Рассудок|Mood=Настроение|Happiness=Счастье|Stress=Стресс|Armor=Броня|Ammo=Патроны|"
            + "Xp=Опыт|Exp=Опыт|Experience=Опыт|Level=Уровень|Score=Счёт|Points=Очки|Strength=Сила|Intelligence=Интеллект|Charisma=Харизма|Charm=Обаяние|Luck=Удача|"
            + "Agility=Ловкость|Dexterity=Ловкость|Wisdom=Мудрость|Courage=Храбрость|Guts=Смелость|Kindness=Доброта|Affection=Симпатия|Love=Любовь|Lust=Похоть|Corruption=Разврат|"
            + "Excitement=Возбуждение|Arousal=Возбуждение|Desire=Желание|Trust=Доверие|Relationship=Отношения|Friendship=Дружба|Reputation=Репутация|Fame=Слава|Followers=Подписчики|"
            + "Embarrassment=Смущение|Max=максимум|Maximum=максимум|Min=минимум|Minimum=минимум|Count=количество|Base=основа|Bonus=бонус";
    }

    public class Panel : MonoBehaviour
    {
        public const int KeyF8 = 0x77;
        const int KeyLeft = 0x01, KeyBack = 0x08, KeyEnter = 0x0D, KeyShift = 0x10, KeyEsc = 0x1B, KeySpace = 0x20, KeyPageUp = 0x21, KeyPageDown = 0x22,
            KeyEnd = 0x23, KeyHome = 0x24, KeyUp = 0x26, KeyDown = 0x28;

        static readonly Color Back = new Color(0.075f, 0.066f, 0.11f, 0.97f);
        static readonly Color Line = new Color(1f, 1f, 1f, 0.08f);
        static readonly Color Soft = new Color(1f, 1f, 1f, 0.06f);
        static readonly Color Over = new Color(1f, 1f, 1f, 0.12f);
        static readonly Color Accent = new Color(0.545f, 0.36f, 0.965f, 1f);
        static readonly Color Ink = new Color(0.93f, 0.92f, 0.97f, 1f);
        static readonly Color Dim = new Color(0.93f, 0.92f, 0.97f, 0.62f);

        const float Width = 640f, Row = 50f, Top = 158f, Bottom = 44f, Pad = 18f;

        internal BepInEx.Logging.ManualLogSource Log;
        internal Dictionary<string, string> Titles;

        Scanner scanner;
        readonly List<Cell> pins = new List<Cell>();
        List<Cell> shown = new List<Cell>();
        List<Cell> within;
        List<Cell> source;
        int tab;
        int scroll;
        string query = "";
        bool typing;
        Cell editing;
        string draft = "";
        bool click;
        bool dragging;
        float nextFilter;
        float nextRepeat;
        float scannedAt = -100f;
        float rescanAt;
        bool broken;
        bool oldInput = true;

        Texture2D white;
        Font font;
        GUIStyle style;
        float k = 1f;

        CursorLockMode oldLock;
        bool oldVisible;
        Behaviour events;
        readonly List<object> devices = new List<object>();
        Type inputSystem;
        bool open;

        internal bool IsOpen { get { return open; } }
        internal IList<Cell> Shown { get { return shown; } }

        internal void Toggle()
        {
            if (open) Close();
            else Open();
        }

        internal void Open()
        {
            if (open || broken) return;
            open = true;
            enabled = true;
            useGUILayout = false;
            oldLock = Cursor.lockState;
            oldVisible = Cursor.visible;
            if (scanner == null)
            {
                scanner = new Scanner(TitleOf);
                UnityEngine.SceneManagement.SceneManager.sceneLoaded += OnSceneLoaded;
            }
            if (within == null && Time.realtimeSinceStartup - scannedAt > 3f) Rescan();
            HoldInput(true);
            Native.WatchWheel(true);
        }

        internal void Close()
        {
            if (!open) return;
            open = false;
            enabled = false;
            typing = false;
            editing = null;
            dragging = false;
            Native.WatchWheel(false);
            HoldInput(false);
            Cursor.lockState = oldLock;
            Cursor.visible = oldVisible;
        }

        void OnSceneLoaded(UnityEngine.SceneManagement.Scene scene, UnityEngine.SceneManagement.LoadSceneMode mode)
        {
            if (pins.Count > 0 && within == null) rescanAt = Time.realtimeSinceStartup + 2f;
        }

        void Relink()
        {
            for (var i = pins.Count - 1; i >= 0; i--)
            {
                var old = pins[i];
                Cell match = null;
                var alike = 0;
                foreach (var c in scanner.Cells)
                {
                    if (c.Type != old.Type || c.Name != old.Name || c.Owner != old.Owner) continue;
                    if (c.Slot.Same(old.Slot))
                    {
                        match = c;
                        alike = 1;
                        break;
                    }
                    alike++;
                    match = c;
                }
                if (alike == 1 && !match.Pinned)
                {
                    match.Pinned = true;
                    match.Want = old.Want;
                    pins[i] = match;
                }
                else if (alike == 1 || old.Dead)
                {
                    pins.RemoveAt(i);
                }
            }
        }

        void Rescan()
        {
            scannedAt = Time.realtimeSinceStartup;
            scanner.Start();
        }

        string TitleOf(string words)
        {
            string ru;
            if (Titles.TryGetValue(words, out ru)) return ru;
            var cut = words.LastIndexOf(' ');
            string tail;
            if (cut <= 0 || !Titles.TryGetValue(words.Substring(0, cut), out ru)) return words;
            var last = words.Substring(cut + 1);
            return ru + ": " + (Titles.TryGetValue(last, out tail) ? tail.ToLowerInvariant() : last);
        }

        static Type FindType(string name)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = null;
                try { t = asm.GetType(name, false); } catch { }
                if (t != null) return t;
            }
            return null;
        }

        void HoldInput(bool hold)
        {
            try
            {
                if (hold)
                {
                    var es = FindType("UnityEngine.EventSystems.EventSystem");
                    var current = es == null ? null : es.GetProperty("current", BindingFlags.Static | BindingFlags.Public);
                    events = current == null ? null : current.GetValue(null, null) as Behaviour;
                    if (events != null) events.enabled = false;
                    if (inputSystem == null) inputSystem = FindType("UnityEngine.InputSystem.InputSystem");
                    if (inputSystem == null) return;
                    foreach (var name in new[] { "Mouse", "Keyboard" })
                    {
                        var type = FindType("UnityEngine.InputSystem." + name);
                        var p = type == null ? null : type.GetProperty("current", BindingFlags.Static | BindingFlags.Public);
                        var device = p == null ? null : p.GetValue(null, null);
                        if (device != null && Device("DisableDevice", device)) devices.Add(device);
                    }
                }
                else
                {
                    if (events != null) events.enabled = true;
                    events = null;
                    foreach (var d in devices) Device("EnableDevice", d);
                    devices.Clear();
                }
            }
            catch (Exception e)
            {
                Log.LogWarning("Input hold: " + e.Message);
            }
        }

        bool Device(string method, object device)
        {
            foreach (var m in inputSystem.GetMethods(BindingFlags.Static | BindingFlags.Public))
            {
                if (m.Name != method) continue;
                var ps = m.GetParameters();
                if (ps.Length == 0 || !ps[0].ParameterType.IsInstanceOfType(device)) continue;
                var args = new object[ps.Length];
                args[0] = device;
                for (var i = 1; i < ps.Length; i++) args[i] = ps[i].ParameterType == typeof(bool) ? (object)false : null;
                m.Invoke(null, args);
                return true;
            }
            return false;
        }

        internal void Tick()
        {
            foreach (var c in pins)
            {
                var now = c.Read();
                if (now != null && !now.Equals(c.Want)) try { c.Slot.Set(c.Want); } catch { }
            }
            if (rescanAt > 0f && Time.realtimeSinceStartup >= rescanAt)
            {
                rescanAt = 0f;
                Rescan();
            }
            if (scanner != null && scanner.Busy)
            {
                scanner.Step(open ? 6 : 2);
                if (!scanner.Busy)
                {
                    if (scanner.LastError != null) Log.LogWarning("Scan: " + scanner.LastError);
                    Log.LogInfo("Numbers found: " + scanner.Cells.Count);
                    Relink();
                    within = null;
                    nextFilter = 0f;
                }
            }
            if (!open) return;
            scroll -= Native.TakeWheel() * 3;
            if (oldInput) try { Input.ResetInputAxes(); } catch { oldInput = false; }
            Cursor.lockState = CursorLockMode.None;
            Cursor.visible = true;
            if (Native.Hit(KeyLeft)) click = true;
            Keys();
            if (Time.realtimeSinceStartup >= nextFilter)
            {
                nextFilter = Time.realtimeSinceStartup + 0.5f;
                Filter();
            }
        }

        void Keys()
        {
            if (Native.Hit(KeyPageDown)) scroll += 10;
            if (Native.Hit(KeyPageUp)) scroll -= 10;
            if (Native.Hit(KeyDown)) scroll++;
            if (Native.Hit(KeyUp)) scroll--;
            if (Native.Hit(KeyHome)) scroll = 0;
            if (Native.Hit(KeyEnd)) scroll = int.MaxValue / 2;
            if (editing == null && !typing) return;
            var text = editing != null ? draft : query;
            var before = text;
            if (Native.Hit(KeyBack) && text.Length > 0) text = text.Substring(0, text.Length - 1);
            for (var d = 0; d < 10; d++)
            {
                if (Native.Hit(0x30 + d) || Native.Hit(0x60 + d)) text += (char)('0' + d);
            }
            if (Native.Hit(0xBD) || Native.Hit(0x6D)) text += "-";
            if (Native.Hit(0xBE) || Native.Hit(0xBC) || Native.Hit(0x6E)) text += ".";
            if (editing == null)
            {
                for (var c = 'A'; c <= 'Z'; c++) if (Native.Hit(c)) text += char.ToLowerInvariant(c);
                if (Native.Hit(KeySpace) && text.Length > 0) text += " ";
            }
            if (text.Length > 24) text = text.Substring(0, 24);
            if (editing != null)
            {
                draft = text;
                if (Native.Hit(KeyEnter)) Commit();
                else if (Native.Hit(KeyEsc)) editing = null;
                return;
            }
            if (Native.Hit(KeyEnter) || Native.Hit(KeyEsc)) typing = false;
            if (text == before) return;
            query = text;
            scroll = 0;
            nextFilter = 0f;
        }

        void Commit()
        {
            double v;
            if (editing != null && Number(draft, out v) && !editing.Write(v)) Log.LogWarning("Cannot write " + editing.Owner + "." + editing.Name);
            editing = null;
        }

        static bool Number(string s, out double v)
        {
            return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v);
        }

        void Filter()
        {
            var next = new List<Cell>();
            source = tab == 2 ? pins : within ?? scanner.Cells;
            var q = query.Trim();
            double want;
            var byValue = Number(q, out want);
            foreach (var c in source)
            {
                if (c.Dead) continue;
                if (tab == 0 && c.Score < 5) continue;
                if (q.Length > 0)
                {
                    if (byValue)
                    {
                        var v = c.Read();
                        if (v == null) continue;
                        var d = Convert.ToDouble(v);
                        if (d != want && (q.IndexOf('.') >= 0 || Math.Floor(d) != want && Math.Round(d) != want)) continue;
                    }
                    else if (c.Name.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0 && c.Owner.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0) continue;
                }
                next.Add(c);
            }
            shown = next;
        }

        void OnGUI()
        {
            if (!open || Event.current == null || Event.current.type != EventType.Repaint) return;
            try
            {
                Draw(Screen.width, Screen.height);
            }
            catch (Exception e)
            {
                broken = true;
                Log.LogError(e);
                Close();
            }
            click = false;
        }

        void Prepare(float height)
        {
            k = Mathf.Clamp(height / 1080f, 0.7f, 3f);
            if (white == null)
            {
                white = new Texture2D(1, 1) { hideFlags = HideFlags.HideAndDontSave };
                white.SetPixel(0, 0, Color.white);
                white.Apply();
            }
            if (font == null)
            {
                font = Font.CreateDynamicFontFromOSFont(new[] { "Segoe UI", "Arial", "Tahoma" }, 16);
                if (font != null) font.hideFlags = HideFlags.HideAndDontSave;
            }
            if (style == null) style = new GUIStyle { clipping = TextClipping.Clip, wordWrap = false, richText = false };
            style.font = font;
        }

        Rect At(float x, float y, float w, float h)
        {
            return new Rect(Mathf.Round(x * k), Mathf.Round(y * k), Mathf.Round(w * k), Mathf.Round(h * k));
        }

        void Fill(Rect r, Color c)
        {
            GUI.color = c;
            GUI.DrawTexture(r, white);
            GUI.color = Color.white;
        }

        void Text(Rect r, string s, int size, Color c, TextAnchor anchor, bool bold)
        {
            style.fontSize = Mathf.RoundToInt(size * k);
            style.fontStyle = bold ? FontStyle.Bold : FontStyle.Normal;
            style.alignment = anchor;
            style.normal.textColor = c;
            GUI.Label(r, s, style);
        }

        bool Button(Rect r, string s, bool on)
        {
            var over = r.Contains(Native.Mouse) && !dragging;
            Fill(r, on ? Accent : over ? Over : Soft);
            Text(r, s, 15, Ink, TextAnchor.MiddleCenter, on);
            if (!over || !click) return false;
            click = false;
            return true;
        }

        bool Repeat(Rect r, string s)
        {
            if (Button(r, s, false))
            {
                nextRepeat = Time.realtimeSinceStartup + 0.4f;
                return true;
            }
            if (!Native.Held(KeyLeft) || !r.Contains(Native.Mouse) || Time.realtimeSinceStartup < nextRepeat || nextRepeat == 0f) return false;
            nextRepeat = Time.realtimeSinceStartup + 0.05f;
            return true;
        }

        internal void Draw(float screenWidth, float screenHeight)
        {
            Prepare(screenHeight);
            if (!Native.Held(KeyLeft))
            {
                dragging = false;
                nextRepeat = 0f;
            }
            var x = screenWidth / k - Width - 24f;
            var h = screenHeight / k - 48f;
            const float y = 24f;
            Fill(At(x, y, Width, h), Back);
            Fill(At(x, y, 3f, h), Accent);

            Text(At(x + Pad, y + 12f, 300f, 34f), "Помощник", 21, Ink, TextAnchor.MiddleLeft, true);
            if (Button(At(x + Width - Pad - 120f, y + 12f, 120f, 34f), "Закрыть · F8", false))
            {
                Close();
                return;
            }
            if (Button(At(x + Width - Pad - 250f, y + 12f, 122f, 34f), scanner.Busy ? "Ищу…" : "Обновить", false)) Rescan();

            var names = new[] { "Главное", "Все числа", pins.Count > 0 ? "Закреплено: " + pins.Count : "Закреплено" };
            var tw = (Width - Pad * 2f - 16f) / 3f;
            for (var i = 0; i < 3; i++)
            {
                if (!Button(At(x + Pad + i * (tw + 8f), y + 58f, tw, 34f), names[i], tab == i)) continue;
                tab = i;
                scroll = 0;
                editing = null;
                Filter();
            }

            var narrow = query.Length > 0 && tab != 2;
            var sw = Width - Pad * 2f - (narrow || within != null ? 168f : 0f);
            var search = At(x + Pad, y + 104f, sw, 38f);
            Fill(search, typing ? Over : Soft);
            if (typing) Fill(new Rect(search.x, search.yMax - 2f, search.width, 2f), Accent);
            var caret = typing && Time.realtimeSinceStartup % 1f < 0.5f ? "|" : "";
            var empty = query.Length == 0 && !typing;
            Text(At(x + Pad + 12f, y + 104f, sw - 24f, 38f), empty ? "Число с экрана или имя латиницей" : query + caret, 16, empty ? Dim : Ink, TextAnchor.MiddleLeft, false);
            if (click)
            {
                typing = search.Contains(Native.Mouse);
                if (typing) { editing = null; click = false; }
            }
            if (narrow || within != null)
            {
                var side = At(x + Width - Pad - 160f, y + 104f, 160f, 38f);
                if (narrow && shown.Count > 0)
                {
                    if (Button(side, "Искать в этих", false))
                    {
                        within = shown;
                        tab = 1;
                        query = "";
                        typing = true;
                        Filter();
                    }
                }
                else if (Button(side, "Сбросить поиск", false))
                {
                    within = null;
                    query = "";
                    Filter();
                }
            }

            List(x, y + Top, h - Top - Bottom);

            var note = scanner.Busy ? "Просматриваю игру: " + scanner.Seen.ToString("N0", CultureInfo.InvariantCulture).Replace(',', ' ') + " объектов"
                : within != null ? "Осталось после отсева: " + within.Count
                : "Показано " + shown.Count + " · Shift: шаг ×10 · нажмите на число, чтобы ввести своё";
            Text(At(x + Pad, y + h - 38f, Width - Pad * 2f, 30f), note, 14, Dim, TextAnchor.MiddleLeft, false);
        }

        void List(float x, float y, float h)
        {
            var rows = Mathf.Max(1, Mathf.FloorToInt(h / Row));
            var last = Mathf.Max(0, shown.Count - rows);
            scroll = Mathf.Clamp(scroll, 0, last);
            if (shown.Count == 0)
            {
                var text = scanner.Busy ? "Ищу числа в игре…"
                    : tab == 2 ? "Закрепите число кнопкой справа, и игра не сможет его изменить"
                    : query.Length > 0 ? "Ничего не нашлось"
                    : tab == 0 ? "Знакомых названий нет. Загрузите сохранение и нажмите «Обновить» или ищите по числу во вкладке «Все числа»"
                    : "Чисел нет. Загрузите сохранение и нажмите «Обновить»";
                style.wordWrap = true;
                Text(At(x + 60f, y + 60f, Width - 120f, 90f), text, 16, Dim, TextAnchor.UpperCenter, false);
                style.wordWrap = false;
                return;
            }
            for (var i = 0; i < rows && scroll + i < shown.Count; i++) Item(shown[scroll + i], x + Pad, y + i * Row, Width - Pad * 2f - 16f);
            if (last == 0) return;
            var track = At(x + Width - Pad - 8f, y, 8f, rows * Row);
            Fill(track, Soft);
            var size = Mathf.Max(30f * k, track.height * rows / shown.Count);
            var free = track.height - size;
            Fill(new Rect(track.x, track.y + free * scroll / last, track.width, size), dragging ? Accent : Over);
            var grab = new Rect(track.x - 8f * k, track.y, track.width + 16f * k, track.height);
            if (click && grab.Contains(Native.Mouse)) { dragging = true; click = false; }
            if (dragging) scroll = Mathf.RoundToInt(Mathf.Clamp01((Native.Mouse.y - track.y - size / 2f) / Mathf.Max(1f, free)) * last);
        }

        void Item(Cell c, float x, float y, float w)
        {
            Fill(At(x, y + Row - 1f, w, 1f), Line);
            const float controls = 330f;
            Text(At(x, y + 4f, w - controls, 24f), c.Title, 16, Ink, TextAnchor.MiddleLeft, false);
            Text(At(x, y + 26f, w - controls, 19f), c.Owner, 13, Dim, TextAnchor.MiddleLeft, false);
            var value = c.Read();
            var left = x + w - controls + 8f;
            if (value == null)
            {
                Text(At(left, y + 9f, controls - 8f, 32f), "уже нет в игре", 14, Dim, TextAnchor.MiddleRight, false);
                return;
            }
            var number = Convert.ToDouble(value);
            var step = Native.Held(KeyShift) ? 10 : 1;
            if (Repeat(At(left, y + 9f, 34f, 32f), "−")) c.Write(number - step);
            var box = At(left + 40f, y + 9f, 126f, 32f);
            var edit = editing == c;
            Fill(box, edit ? Over : Soft);
            if (edit) Fill(new Rect(box.x, box.yMax - 2f, box.width, 2f), Accent);
            var text = edit ? draft + (Time.realtimeSinceStartup % 1f < 0.5f ? "|" : "")
                : Scanner.IsWhole(c.Type) ? Convert.ToString(value, CultureInfo.InvariantCulture) : number.ToString("0.##", CultureInfo.InvariantCulture);
            Text(box, text, 16, Ink, TextAnchor.MiddleCenter, true);
            if (click && box.Contains(Native.Mouse))
            {
                click = false;
                typing = false;
                if (!edit) { editing = c; draft = ""; }
            }
            else if (click && edit)
            {
                if (draft.Length > 0) Commit();
                editing = null;
            }
            if (Repeat(At(left + 172f, y + 9f, 34f, 32f), "+")) c.Write(number + step);
            if (!Button(At(left + 214f, y + 9f, controls - 222f, 32f), c.Pinned ? "Закреплено" : "Закрепить", c.Pinned)) return;
            c.Pinned = !c.Pinned;
            if (c.Pinned)
            {
                c.Want = value;
                pins.Add(c);
            }
            else
            {
                pins.Remove(c);
            }
        }
    }
}
