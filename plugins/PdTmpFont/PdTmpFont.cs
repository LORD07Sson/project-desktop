using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using BepInEx;
using HarmonyLib;
using UnityEngine;

namespace PdTmpFont
{
    [BepInPlugin("pd.tmpfont", "PD TMP Font", "1.4.13")]
    public class Plugin : BaseUnityPlugin
    {
        const string Probe = "АБВЖЯабвжщыя";
        const BindingFlags All = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

        Type fontType;
        Type textType;
        UnityEngine.Object ours;
        string bundlePath;
        bool failed;
        float nextScan;
        int scans;
        readonly HashSet<int> seen = new HashSet<int>();
        bool patched;
        float nextFlush;

        const long LogLimit = 32L * 1024 * 1024;
        static string logPath;
        static readonly Dictionary<int, string> paths = new Dictionary<int, string>();
        static readonly Dictionary<int, KeyValuePair<int, string>> pending = new Dictionary<int, KeyValuePair<int, string>>();
        static readonly Dictionary<int, string> last = new Dictionary<int, string>();
        static readonly StringBuilder buffer = new StringBuilder();
        static bool logFull;
        static bool seenFull;
        static string mapPath;
        static string seenPath;
        static DateTime mapTime;
        static Dictionary<string, string> map = new Dictionary<string, string>();
        static List<KeyValuePair<Regex, string>> templates = new List<KeyValuePair<Regex, string>>();
        static readonly Regex Placeholder = new Regex(@"\{([A-Za-z_][A-Za-z0-9_.:]{0,39})\}");
        static readonly HashSet<string> unknown = new HashSet<string>();
        static readonly StringBuilder seenBuffer = new StringBuilder();
        Type uguiType;
        float nextApply;
        float nextMapCheck;
        float nextPatchTry;

        void Awake()
        {
            var tlDir = Path.Combine(Path.Combine(Path.Combine(Paths.BepInExRootPath, "Translation"), "ru"), "pd");
            try
            {
                Directory.CreateDirectory(tlDir);
                logPath = Path.Combine(tlDir, "script.log");
                mapPath = Path.Combine(tlDir, "ru.tsv");
                seenPath = Path.Combine(tlDir, "seen.log");
                LoadMap();
                logFull = File.Exists(logPath) && new FileInfo(logPath).Length > LogLimit;
                seenFull = File.Exists(seenPath) && new FileInfo(seenPath).Length > LogLimit;
            }
            catch
            {
                logFull = true;
            }
            var dir = Path.GetDirectoryName(Info.Location);
            var cfg = Path.Combine(dir, "PdTmpFont.txt");
            var name = File.Exists(cfg) ? File.ReadAllText(cfg).Trim() : "";
            bundlePath = Path.Combine(Paths.GameRootPath, name);
        }

        void Update()
        {
            if (Time.realtimeSinceStartup >= nextFlush)
            {
                nextFlush = Time.realtimeSinceStartup + 1f;
                Flush(false);
            }
            if (!patched && Time.realtimeSinceStartup >= nextPatchTry)
            {
                nextPatchTry = Time.realtimeSinceStartup + 1f;
                if (textType == null) textType = FindType("TMPro.TMP_Text");
                if (textType != null || Time.realtimeSinceStartup > 20f)
                {
                    patched = true;
                    PatchSetters();
                }
            }
            if (Time.realtimeSinceStartup >= nextMapCheck)
            {
                nextMapCheck = Time.realtimeSinceStartup + 3f;
                LoadMap();
            }
            if (Time.realtimeSinceStartup >= nextApply)
            {
                nextApply = Time.realtimeSinceStartup + 0.5f;
                try { ApplyAll(); } catch (Exception e) { Logger.LogWarning(e.Message); nextApply += 30f; }
            }
            if (failed || Time.realtimeSinceStartup < nextScan) return;
            scans++;
            nextScan = Time.realtimeSinceStartup + (scans < 30 ? 0.5f : 2f);
            try
            {
                Scan();
            }
            catch (Exception e)
            {
                Logger.LogError(e);
                failed = true;
            }
        }

        static Type FindType(string fullName)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = null;
                try { t = asm.GetType(fullName, false); } catch { }
                if (t != null) return t;
            }
            return null;
        }

        void Scan()
        {
            if (fontType == null)
            {
                fontType = FindType("TMPro.TMP_FontAsset");
                textType = FindType("TMPro.TMP_Text");
            }
            if (fontType == null)
            {
                if (scans > 60) failed = true;
                return;
            }
            if (ours == null && (Resources.FindObjectsOfTypeAll(fontType).Length == 0 || !LoadOurs())) return;

            var changed = false;
            foreach (var f in Resources.FindObjectsOfTypeAll(fontType))
            {
                if (f == null || f == ours || !seen.Add(f.GetInstanceID())) continue;
                string why;
                if (!NeedsHelp(f, out why))
                {
                    Logger.LogInfo("Keep font " + f.name);
                    continue;
                }
                if (why.StartsWith("wide", StringComparison.Ordinal) && FitCyrillic(f))
                {
                    Logger.LogInfo("Fitted Cyrillic of " + f.name);
                    changed = true;
                    continue;
                }
                if (AddFallback(f))
                {
                    Logger.LogInfo("Cyrillic fallback for " + f.name + " (" + why + ")");
                    changed = true;
                }
            }
            if (changed && textType != null) Refresh();
        }

        static readonly string[] OsFonts = { "Segoe UI", "Arial", "Tahoma", "Verdana", "Calibri" };

        bool Usable(UnityEngine.Object f, string from)
        {
            if (f == null) return false;
            string why;
            if (NeedsHelp(f, out why))
            {
                Logger.LogInfo("Skip font " + f.name + " from " + from + " (" + why + ")");
                return false;
            }
            ours = f;
            ours.hideFlags |= HideFlags.DontUnloadUnusedAsset;
            Logger.LogInfo("Loaded font " + f.name + " from " + from);
            return true;
        }

        bool FromBundle()
        {
            if (string.IsNullOrEmpty(bundlePath) || !File.Exists(bundlePath)) return false;
            AssetBundle bundle = null;
            try { bundle = AssetBundle.LoadFromFile(bundlePath); } catch { }
            if (bundle == null) return false;
            foreach (var a in bundle.LoadAllAssets())
            {
                if (a != null && fontType.IsInstanceOfType(a) && Usable(a, "bundle")) return true;
            }
            return false;
        }

        static readonly string[] OsFiles = { "segoeui.ttf", "arial.ttf", "tahoma.ttf", "verdana.ttf", "calibri.ttf" };

        bool FromFile(MethodInfo byPath)
        {
            var ps = byPath.GetParameters();
            var dir = Path.Combine(Environment.GetEnvironmentVariable("WINDIR") ?? @"C:\Windows", "Fonts");
            foreach (var file in OsFiles)
            {
                var path = Path.Combine(dir, file);
                if (!File.Exists(path)) continue;
                try
                {
                    var args = new object[ps.Length];
                    args[0] = path;
                    args[1] = 0;
                    args[2] = 90;
                    args[3] = 9;
                    object mode;
                    try { mode = Enum.Parse(ps[4].ParameterType, "SDFAA"); } catch { mode = Enum.ToObject(ps[4].ParameterType, 4165); }
                    args[4] = mode;
                    args[5] = 1024;
                    args[6] = 1024;
                    for (var i = 7; i < ps.Length; i++) args[i] = ps[i].IsOptional ? ps[i].DefaultValue : null;
                    var f = byPath.Invoke(null, args) as UnityEngine.Object;
                    if (f != null && string.IsNullOrEmpty(f.name)) f.name = Path.GetFileNameWithoutExtension(file) + " SDF (PD)";
                    if (Usable(f, "file " + file)) return true;
                }
                catch (Exception e)
                {
                    Logger.LogInfo("CreateFontAsset(" + file + ") failed: " + (e.InnerException ?? e).Message);
                }
            }
            return false;
        }

        bool FromOs()
        {
            MethodInfo byName = null, byFont = null, byPath = null;
            foreach (var m in fontType.GetMethods(BindingFlags.Static | BindingFlags.Public))
            {
                if (m.Name != "CreateFontAsset") continue;
                var ps = m.GetParameters();
                if (ps.Length >= 2 && ps[0].ParameterType == typeof(string) && ps[1].ParameterType == typeof(string)) byName = m;
                else if (ps.Length >= 7 && ps[0].ParameterType == typeof(string) && ps[1].ParameterType == typeof(int) && ps[4].ParameterType.IsEnum) byPath = m;
                else if (ps.Length >= 1 && ps[0].ParameterType.Name == "Font" && byFont == null) byFont = m;
            }
            Logger.LogInfo("CreateFontAsset variants: file=" + (byPath != null) + " family=" + (byName != null) + " font=" + (byFont != null));
            if (byPath != null && FromFile(byPath)) return true;
            foreach (var family in OsFonts)
            {
                if (byName != null)
                {
                    try
                    {
                        var args = new object[byName.GetParameters().Length];
                        args[0] = family;
                        args[1] = "Regular";
                        for (var i = 2; i < args.Length; i++)
                        {
                            var p = byName.GetParameters()[i];
                            args[i] = p.IsOptional ? p.DefaultValue : (p.ParameterType == typeof(int) ? (object)90 : null);
                        }
                        if (Usable(byName.Invoke(null, args) as UnityEngine.Object, "OS " + family)) return true;
                    }
                    catch (Exception e)
                    {
                        Logger.LogInfo("CreateFontAsset(" + family + ") failed: " + (e.InnerException ?? e).Message);
                    }
                }
                if (byFont != null)
                {
                    try
                    {
                        var font = Font.CreateDynamicFontFromOSFont(family, 90);
                        var ps = byFont.GetParameters();
                        var args = new object[ps.Length];
                        args[0] = font;
                        for (var i = 1; i < args.Length; i++) args[i] = ps[i].IsOptional ? ps[i].DefaultValue : null;
                        if (Usable(byFont.Invoke(null, args) as UnityEngine.Object, "OS font " + family)) return true;
                    }
                    catch (Exception e)
                    {
                        Logger.LogInfo("CreateFontAsset(Font " + family + ") failed: " + (e.InnerException ?? e).Message);
                    }
                }
            }
            return false;
        }

        bool LoadOurs()
        {
            if (FromBundle() || FromOs()) return true;
            Logger.LogWarning("No TMP font with Cyrillic found");
            failed = true;
            return false;
        }

        bool NeedsHelp(UnityEngine.Object f, out string why)
        {
            foreach (var c in Probe)
            {
                if (!HasChar(f, c))
                {
                    why = "no '" + c + "'";
                    return true;
                }
            }
            HasChar(f, 'o');
            var lat = Advance(f, 'o');
            var cyr = Advance(f, 'о');
            if (lat > 0f && cyr > lat * 1.5f)
            {
                why = "wide Cyrillic " + cyr + " vs " + lat;
                return true;
            }
            why = null;
            return false;
        }

        MethodInfo hasCharacter;

        bool HasChar(UnityEngine.Object f, char c)
        {
            if (hasCharacter == null)
            {
                foreach (var m in fontType.GetMethods(BindingFlags.Instance | BindingFlags.Public))
                {
                    if (m.Name != "HasCharacter") continue;
                    var ps = m.GetParameters();
                    if (ps.Length == 0 || ps[0].ParameterType != typeof(int) && ps[0].ParameterType != typeof(char)) continue;
                    var flags = true;
                    for (var i = 1; i < ps.Length; i++) flags &= ps[i].ParameterType == typeof(bool);
                    if (flags && (hasCharacter == null || ps.Length > hasCharacter.GetParameters().Length)) hasCharacter = m;
                }
                if (hasCharacter == null) return false;
            }
            var pars = hasCharacter.GetParameters();
            var args = new object[pars.Length];
            args[0] = pars[0].ParameterType == typeof(int) ? (object)(int)c : c;
            for (var i = 1; i < pars.Length; i++) args[i] = i == pars.Length - 1 && pars.Length >= 3;
            try { return (bool)hasCharacter.Invoke(f, args); } catch { return false; }
        }

        bool FitCyrillic(UnityEngine.Object f)
        {
            for (var c = 0x400; c <= 0x45F; c++) HasChar(f, (char)c);
            var lookup = Member(f, "characterLookupTable") as IDictionary;
            if (lookup == null || !lookup.Contains((uint)'o')) return false;
            var latin = Member(Member(lookup[(uint)'o'], "glyph"), "metrics");
            var gap = Number(latin, "horizontalAdvance") - Number(latin, "width");
            if (gap <= 0f) gap = Number(latin, "horizontalAdvance") * 0.1f;
            var changed = 0;
            for (var c = 0x400; c <= 0x45F; c++)
            {
                if (!lookup.Contains((uint)c)) continue;
                var glyph = Member(lookup[(uint)c], "glyph");
                var metrics = Member(glyph, "metrics");
                var width = Number(metrics, "width");
                if (width <= 0f || Number(metrics, "horizontalAdvance") <= width + gap * 1.5f) continue;
                Assign(metrics, "horizontalBearingX", gap / 2f);
                Assign(metrics, "horizontalAdvance", width + gap);
                Assign(glyph, "metrics", metrics);
                changed++;
            }
            return changed > 0;
        }

        static float Number(object o, string name)
        {
            var v = Member(o, name);
            return v is float n ? n : 0f;
        }

        static void Assign(object o, string name, object value)
        {
            var p = o.GetType().GetProperty(name, All);
            if (p != null && p.CanWrite) p.SetValue(o, value, null);
        }

        static object Member(object o, string name)
        {
            if (o == null) return null;
            var t = o.GetType();
            var p = t.GetProperty(name, All);
            if (p != null && p.GetIndexParameters().Length == 0)
            {
                try { return p.GetValue(o, null); } catch { }
            }
            var fi = t.GetField(name, All);
            return fi != null ? fi.GetValue(o) : null;
        }

        static float Advance(UnityEngine.Object f, char c)
        {
            var table = Member(f, "characterLookupTable") as IDictionary;
            if (table != null)
            {
                var key = (uint)c;
                if (!table.Contains(key)) return 0f;
                var metrics = Member(Member(table[key], "glyph"), "metrics");
                var adv = Member(metrics, "horizontalAdvance");
                return adv is float v ? v : 0f;
            }
            var old = Member(f, "characterDictionary") as IDictionary;
            if (old != null)
            {
                var key = (int)c;
                if (!old.Contains(key)) return 0f;
                var adv = Member(old[key], "xAdvance");
                return adv is float v ? v : 0f;
            }
            return 0f;
        }

        bool AddFallback(UnityEngine.Object f)
        {
            foreach (var name in new[] { "fallbackFontAssetTable", "m_FallbackFontAssetTable", "fallbackFontAssets" })
            {
                var t = fontType;
                var p = t.GetProperty(name, All);
                var fi = p == null ? t.GetField(name, All) : null;
                if (p == null && fi == null) continue;
                var listType = p != null ? p.PropertyType : fi.FieldType;
                var list = (p != null ? p.GetValue(f, null) : fi.GetValue(f)) as IList;
                if (list == null)
                {
                    list = Activator.CreateInstance(listType) as IList;
                    if (list == null) continue;
                    if (p != null && p.CanWrite) p.SetValue(f, list, null);
                    else if (fi != null) fi.SetValue(f, list);
                    else continue;
                }
                if (list.Contains(ours)) return false;
                list.Insert(0, ours);
                return true;
            }
            Logger.LogWarning("No fallback list on " + f.name);
            return false;
        }

        void OnApplicationQuit()
        {
            Flush(true);
        }

        void PatchSetters()
        {
            var harmony = new Harmony("pd.tmpfont");
            var prefix = new HarmonyMethod(typeof(Plugin).GetMethod("TextPrefix", BindingFlags.Static | BindingFlags.NonPublic)) { priority = Priority.First };
            var targets = new List<MethodBase>();
            foreach (var t in new[] { textType, FindType("UnityEngine.UI.Text") })
            {
                if (t == null) continue;
                var setter = t.GetProperty("text", BindingFlags.Instance | BindingFlags.Public)?.GetSetMethod();
                if (setter != null) targets.Add(setter);
                if (t == textType)
                {
                    var m = t.GetMethod("SetText", BindingFlags.Instance | BindingFlags.Public, null, new[] { typeof(string) }, null);
                    if (m != null) targets.Add(m);
                }
            }
            foreach (var m in targets)
            {
                try
                {
                    harmony.Patch(m, prefix: prefix);
                }
                catch (Exception e)
                {
                    Logger.LogWarning("Cannot hook " + m.DeclaringType + "." + m.Name + ": " + e.Message);
                }
            }
            Logger.LogInfo("Script capture hooks: " + targets.Count);
            Hook(harmony, "UnityEngine.UIElements.TextElement", "SetValueWithoutNotify", "ElementPrefix", null);
            Hook(harmony, "UnityEngine.Localization.Tables.StringTableEntry", "GetLocalizedString", null, "LocalePostfix");
        }

        void Hook(Harmony harmony, string typeName, string method, string prefix, string postfix)
        {
            var type = FindType(typeName);
            if (type == null) return;
            var count = 0;
            foreach (var m in type.GetMethods(All | BindingFlags.DeclaredOnly))
            {
                if (m.Name != method && !m.Name.EndsWith("." + method, StringComparison.Ordinal)) continue;
                try
                {
                    harmony.Patch(m, prefix: Own(prefix), postfix: Own(postfix));
                    count++;
                }
                catch (Exception e)
                {
                    Logger.LogWarning("Cannot hook " + typeName + "." + method + ": " + e.Message);
                }
            }
            Logger.LogInfo("Hooks on " + type.Name + "." + method + ": " + count);
        }

        static HarmonyMethod Own(string name)
        {
            return name == null ? null : new HarmonyMethod(typeof(Plugin).GetMethod(name, BindingFlags.Static | BindingFlags.NonPublic));
        }

        static string Translate(string text)
        {
            if (string.IsNullOrEmpty(text) || HasCyrillic(text)) return text;
            var tr = Lookup(text);
            if (tr == null) NoteUnknown(text);
            return tr ?? text;
        }

        static void LocalePostfix(ref string __result)
        {
            try { __result = Translate(__result); } catch { }
        }

        static void ElementPrefix(object __instance, ref string __0)
        {
            try
            {
                var parent = Member(__instance, "parent");
                if (parent != null && parent.GetType().Name.EndsWith("Input", StringComparison.Ordinal)) return;
                __0 = Translate(__0);
            }
            catch
            {
            }
        }

        static bool HasCyrillic(string s)
        {
            foreach (var c in s)
            {
                if (c >= '\u0400' && c <= '\u04FF') return true;
            }
            return false;
        }

        static string PathOf(Component c)
        {
            var id = c.GetInstanceID();
            string p;
            if (paths.TryGetValue(id, out p)) return p;
            var parts = new List<string>();
            for (var t = c.transform; t != null && parts.Count < 8; t = t.parent) parts.Add(t.name);
            parts.Reverse();
            p = string.Join("/", parts.ToArray());
            paths[id] = p;
            return p;
        }

        static void LoadMap()
        {
            try
            {
                if (mapPath == null || !File.Exists(mapPath)) return;
                var t = File.GetLastWriteTime(mapPath);
                if (t == mapTime) return;
                mapTime = t;
                var next = new Dictionary<string, string>();
                foreach (var line in File.ReadAllLines(mapPath, Encoding.UTF8))
                {
                    var tab = line.IndexOf('\t');
                    if (tab <= 0) continue;
                    var k = Unescape(line.Substring(0, tab));
                    var v = Unescape(line.Substring(tab + 1));
                    if (v.Length > 0) next[k] = v;
                }
                var tpl = new List<KeyValuePair<Regex, string>>();
                foreach (var kv in next)
                {
                    if (kv.Key.IndexOf('{') < 0 || !Placeholder.IsMatch(kv.Key)) continue;
                    var sb = new StringBuilder("^");
                    var pos = 0;
                    foreach (Match m in Placeholder.Matches(kv.Key))
                    {
                        sb.Append(Regex.Escape(kv.Key.Substring(pos, m.Index - pos)));
                        sb.Append("(?<").Append(m.Groups[1].Value.Replace('.', '_').Replace(':', '_')).Append(">.+?)");
                        pos = m.Index + m.Length;
                    }
                    sb.Append(Regex.Escape(kv.Key.Substring(pos))).Append('$');
                    try { tpl.Add(new KeyValuePair<Regex, string>(new Regex(sb.ToString(), RegexOptions.Singleline), kv.Value)); } catch { }
                }
                map = next;
                templates = tpl;
                unknown.Clear();
            }
            catch
            {
            }
        }

        static string Unescape(string s)
        {
            if (s.IndexOf('\\') < 0) return s;
            var sb = new StringBuilder(s.Length);
            for (var i = 0; i < s.Length; i++)
            {
                var c = s[i];
                if (c == '\\' && i + 1 < s.Length)
                {
                    var n = s[++i];
                    sb.Append(n == 'n' ? '\n' : n == 't' ? '\t' : n == 'r' ? '\r' : n);
                }
                else
                {
                    sb.Append(c);
                }
            }
            return sb.ToString();
        }

        static string Lookup(string text)
        {
            if (string.IsNullOrEmpty(text) || map.Count == 0) return null;
            string v;
            if (map.TryGetValue(text, out v)) return v;
            if (templates.Count > 0 && !unknown.Contains(text))
            {
                foreach (var t in templates)
                {
                    var m = t.Key.Match(text);
                    if (!m.Success) continue;
                    return Placeholder.Replace(t.Value, ph =>
                    {
                        var g = m.Groups[ph.Groups[1].Value.Replace('.', '_').Replace(':', '_')];
                        return g.Success ? g.Value : ph.Value;
                    });
                }
            }
            var trimmed = text.Trim();
            if (trimmed.Length == 0 || trimmed.Length == text.Length && text.IndexOf('\r') < 0) return null;
            var clean = trimmed.Replace("\r", "");
            if (!map.TryGetValue(clean, out v)) return null;
            var lead = text.Substring(0, text.IndexOf(trimmed, StringComparison.Ordinal));
            return lead + v + text.Substring(lead.Length + trimmed.Length);
        }

        static void NoteUnknown(string text)
        {
            if (seenPath == null || seenFull || text.Length < 2 || text.Length > 2000 || HasCyrillic(text) || unknown.Count > 20000) return;
            int letters = 0, other = 0, depth = 0;
            foreach (var ch in text)
            {
                if (ch == '<') depth++;
                else if (ch == '>' && depth > 0) depth--;
                else if (depth == 0 && char.IsLetter(ch))
                {
                    if (ch < 128) letters++;
                    else other++;
                }
            }
            if (letters < 2 || other * 10 > letters || !unknown.Add(text)) return;
            seenBuffer.Append(text.Replace("\\", "\\\\").Replace("\r", "").Replace("\n", "\\n")).Append('\n');
        }

        void ApplyAll()
        {
            if (map.Count == 0 && seenPath == null) return;
            if (uguiType == null) uguiType = FindType("UnityEngine.UI.Text");
            foreach (var t in new[] { textType, uguiType })
            {
                if (t == null) continue;
                var prop = t.GetProperty("text", BindingFlags.Instance | BindingFlags.Public);
                if (prop == null) continue;
                foreach (var o in UnityEngine.Object.FindObjectsOfType(t))
                {
                    string cur;
                    try { cur = prop.GetValue(o, null) as string; } catch { continue; }
                    if (string.IsNullOrEmpty(cur)) continue;
                    var tr = Lookup(cur);
                    var component = o as Component;
                    if (component != null && !HasCyrillic(cur)) originals[component.GetInstanceID()] = cur;
                    if (IsSingleRussianWord(tr ?? cur)) FitWord(o, (tr ?? cur).Trim());
                    else
                    {
                        Rewrap(o);
                        if (HasCyrillic(tr ?? cur)) Fit(o, tr ?? cur);
                    }
                    if (tr != null)
                    {
                        if (tr != cur) try { prop.SetValue(o, tr, null); } catch { }
                    }
                    else
                    {
                        NoteUnknown(cur);
                    }
                }
            }
            if (seenBuffer.Length > 0)
            {
                try
                {
                    File.AppendAllText(seenPath, seenBuffer.ToString(), new UTF8Encoding(false));
                    seenBuffer.Length = 0;
                    if (new FileInfo(seenPath).Length > LogLimit) seenFull = true;
                }
                catch
                {
                }
            }
        }

        static bool IsSingleRussianWord(string s)
        {
            s = s.Trim();
            if (s.Length == 0 || s.Length > 32 || !HasCyrillic(s)) return false;
            foreach (var c in s)
            {
                if (char.IsWhiteSpace(c)) return false;
            }
            return true;
        }

        static readonly Dictionary<int, object[]> unwrapped = new Dictionary<int, object[]>();

        static void Rewrap(object o)
        {
            var c = o as Component;
            object[] saved;
            if (c == null || !unwrapped.TryGetValue(c.GetInstanceID(), out saved)) return;
            unwrapped.Remove(c.GetInstanceID());
            if (saved[0] != null) Assign(o, "textWrappingMode", saved[0]);
            else if (saved[1] != null) Assign(o, "enableWordWrapping", saved[1]);
            if (saved[2] != null) Assign(o, "overflowMode", saved[2]);
            if (saved[3] != null) Assign(o, "horizontalOverflow", saved[3]);
        }

        static void NoWrap(object o)
        {
            var c = o as Component;
            if (c != null && !unwrapped.ContainsKey(c.GetInstanceID()))
            {
                unwrapped[c.GetInstanceID()] = new[] { Member(o, "textWrappingMode"), Member(o, "enableWordWrapping"), Member(o, "overflowMode"), Member(o, "horizontalOverflow") };
            }
            var t = o.GetType();
            var mode = t.GetProperty("textWrappingMode", All);
            if (mode != null)
            {
                Assign(o, "textWrappingMode", Enum.ToObject(mode.PropertyType, 0));
                return;
            }
            Assign(o, "enableWordWrapping", false);
            var overflow = t.GetProperty("horizontalOverflow", All);
            if (overflow != null) Assign(o, "horizontalOverflow", Enum.ToObject(overflow.PropertyType, 1));
        }

        readonly Dictionary<int, KeyValuePair<string, bool>> fits = new Dictionary<int, KeyValuePair<string, bool>>();
        static readonly Dictionary<int, string> originals = new Dictionary<int, string>();
        readonly Dictionary<int, float> sizes = new Dictionary<int, float>();
        readonly HashSet<int> autoSized = new HashSet<int>();
        int checks;
        MethodInfo rebuild;

        void Fit(UnityEngine.Object o, string text)
        {
            var c = o as Component;
            if (c == null) return;
            var rect = c.transform as RectTransform;
            if (rect == null) return;
            var id = c.GetInstanceID();
            KeyValuePair<string, bool> state;
            if (!fits.TryGetValue(id, out state) || state.Key != text)
            {
                fits[id] = new KeyValuePair<string, bool>(text, false);
                float original;
                if (sizes.TryGetValue(id, out original))
                {
                    Assign(o, "fontSize", original);
                    if (autoSized.Remove(id)) Assign(o, "enableAutoSizing", true);
                    sizes.Remove(id);
                }
                Rebuild(rect);
                return;
            }
            if (state.Value) return;
            fits[id] = new KeyValuePair<string, bool>(text, true);
            var width = rect.rect.width;
            var height = rect.rect.height;
            var size = Member(o, "fontSize");
            if (size == null || width < 1f) return;
            var points = Convert.ToSingle(size);
            if (Member(o, "enableAutoSizing") is bool auto)
            {
                var type = o.GetType();
                var measure = type.GetMethod("GetPreferredValues", new[] { typeof(string), typeof(float), typeof(float) });
                var single = type.GetMethod("GetPreferredValues", new[] { typeof(string) });
                if (measure == null || single == null) return;
                if (auto)
                {
                    var max = Number(o, "fontSizeMax");
                    if (max > 0f) points = Math.Min(max, Math.Max(points, Number(o, "fontSizeMin")));
                    Assign(o, "enableAutoSizing", false);
                    Assign(o, "fontSize", points);
                }
                string original;
                originals.TryGetValue(id, out original);
                var room = Math.Max(height, 0f);
                var overflow = Member(o, "overflowMode");
                var cut = overflow != null && (Convert.ToInt32(overflow) == 1 || Convert.ToInt32(overflow) == 3);
                if (original != null && !auto && !cut) room = Math.Max(room, Measure(measure, o, original, width).y);
                var longest = "";
                foreach (var word in Regex.Replace(text, "<[^<>]*>", " ").Split(' ', '\n', '\r', '\t'))
                {
                    if (word.Length > longest.Length) longest = word;
                }
                var next = points;
                var wordWidth = 0f;
                while (next > points * 0.55f)
                {
                    wordWidth = longest.Length > 1 ? ((Vector2)single.Invoke(o, new object[] { longest })).x : 0f;
                    var wide = wordWidth > width * 1.02f;
                    var tall = room >= points && Measure(measure, o, text, width).y > room * (auto || cut ? 1.005f : 1.05f);
                    if (!wide && !tall) break;
                    next -= points * 0.05f;
                    Assign(o, "fontSize", next);
                }
                if (checks++ < 300) Logger.LogInfo("Check " + PathOf(c) + " box " + width + "x" + height + " room " + room + " word " + wordWidth + " auto " + auto + " size " + points + " -> " + next);
                if (next >= points)
                {
                    if (auto) Assign(o, "enableAutoSizing", true);
                    return;
                }
                sizes[id] = points;
                if (auto) autoSized.Add(id);
                return;
            }
            else if (Member(o, "resizeTextForBestFit") is bool best)
            {
                if (best || height < points || Number(o, "preferredHeight") <= height * 1.02f) return;
                Assign(o, "resizeTextMaxSize", (int)points);
                Assign(o, "resizeTextMinSize", (int)(points * 0.55f));
                Assign(o, "resizeTextForBestFit", true);
            }
            else return;
            Logger.LogInfo("Fit " + PathOf(c) + " box " + width + "x" + height + " size " + points + " -> " + Member(o, "fontSize"));
        }

        static Vector2 Measure(MethodInfo measure, object o, string text, float width)
        {
            return (Vector2)measure.Invoke(o, new object[] { text, width, 0f });
        }

        void FitWord(UnityEngine.Object o, string word)
        {
            NoWrap(o);
            var c = o as Component;
            var rect = c == null ? null : c.transform as RectTransform;
            var size = Member(o, "fontSize");
            if (rect == null || size == null || !(Member(o, "enableAutoSizing") is bool auto)) return;
            var id = c.GetInstanceID();
            KeyValuePair<string, bool> state;
            if (fits.TryGetValue(id, out state) && state.Key == word) return;
            var width = rect.rect.width;
            var single = o.GetType().GetMethod("GetPreferredValues", new[] { typeof(string) });
            if (width < 1f || single == null) return;
            fits[id] = new KeyValuePair<string, bool>(word, true);
            var points = Convert.ToSingle(size);
            float before;
            if (sizes.TryGetValue(id, out before))
            {
                points = before;
                Assign(o, "fontSize", before);
                if (autoSized.Remove(id)) { Assign(o, "enableAutoSizing", true); auto = true; }
                sizes.Remove(id);
            }
            var full = points;
            if (auto)
            {
                full = Math.Max(points, Math.Min(Number(o, "fontSizeMax"), points * 1.35f));
                Assign(o, "enableAutoSizing", false);
                Assign(o, "fontSize", full);
                autoSized.Add(id);
            }
            var overflow = o.GetType().GetProperty("overflowMode", All);
            if (overflow != null) Assign(o, "overflowMode", Enum.ToObject(overflow.PropertyType, 0));
            var words = SiblingWords(c, o.GetType());
            var group = words.Count > 1;
            if (!group) words.Add(word);
            var longest = 0f;
            foreach (var w in words) longest = Math.Max(longest, ((Vector2)single.Invoke(o, new object[] { w })).x);
            var limit = width * (group ? 1.05f : auto ? 1.1f : 1.6f);
            var next = longest > limit ? full * Math.Max(0.6f, limit / longest) : full;
            Assign(o, "fontSize", next);
            sizes[id] = points;
            if (checks++ < 300) Logger.LogInfo("Word " + PathOf(c) + " " + word + " box " + width + " auto " + auto + " size " + points + " -> " + next);
        }

        static List<string> SiblingWords(Component c, Type type)
        {
            var words = new List<string>();
            var parent = c.transform.parent;
            var grand = parent == null ? null : parent.parent;
            if (grand == null) return words;
            for (var i = 0; i < grand.childCount; i++)
            {
                var child = grand.GetChild(i);
                if (!child.gameObject.activeInHierarchy) continue;
                var label = child.Find(c.name);
                if (label == null) continue;
                var other = label.GetComponent(c.GetType());
                var text = other == null ? null : Member(other, "text") as string;
                if (string.IsNullOrEmpty(text)) continue;
                text = (Lookup(text) ?? text).Trim();
                if (IsSingleRussianWord(text)) words.Add(text);
            }
            return words;
        }

        void Rebuild(RectTransform rect)
        {
            if (rebuild == null)
            {
                var t = FindType("UnityEngine.UI.LayoutRebuilder");
                if (t != null) rebuild = t.GetMethod("MarkLayoutForRebuild", BindingFlags.Static | BindingFlags.Public);
                if (rebuild == null) return;
            }
            var depth = 0;
            for (var r = rect; r != null && depth < 4; r = r.parent as RectTransform, depth++)
            {
                try { rebuild.Invoke(null, new object[] { r }); } catch { }
            }
        }

        static void TextPrefix(object __instance, ref string __0)
        {
            try
            {
                var c = __instance as Component;
                if (c == null) return;
                var text = __0 ?? "";
                if (unwrapped.ContainsKey(c.GetInstanceID()) && !IsSingleRussianWord(Lookup(text) ?? text)) Rewrap(c);
                if (HasCyrillic(text)) return;
                if (text.Length > 0) originals[c.GetInstanceID()] = text;
                var tr = Lookup(text);
                if (tr != null) __0 = tr;
                else NoteUnknown(text);
                if (logFull) return;
                var id = c.GetInstanceID();
                string prev;
                if (last.TryGetValue(id, out prev) && prev == text) return;
                last[id] = text;
                KeyValuePair<int, string> pend;
                if (pending.TryGetValue(id, out pend))
                {
                    if (text.Length > pend.Value.Length && text.StartsWith(pend.Value, StringComparison.Ordinal))
                    {
                        pending[id] = new KeyValuePair<int, string>(pend.Key, text);
                        return;
                    }
                    Write(pend.Key, PathOf(c), pend.Value);
                }
                pending[id] = new KeyValuePair<int, string>(Time.frameCount, text);
            }
            catch
            {
            }
        }

        static void Write(int frame, string path, string text)
        {
            buffer.Append(frame).Append('\t').Append(path.Replace('\t', ' ')).Append('\t')
                .Append(text.Replace("\r", "").Replace("\\", "\\\\").Replace("\n", "\\n").Replace('\t', ' ')).Append('\n');
        }

        static void Flush(bool all)
        {
            if (logFull || logPath == null) return;
            var now = Time.frameCount;
            var done = new List<int>();
            foreach (var kv in pending)
            {
                if (all || now - kv.Value.Key > 90)
                {
                    string p;
                    if (paths.TryGetValue(kv.Key, out p)) Write(kv.Value.Key, p, kv.Value.Value);
                    done.Add(kv.Key);
                }
            }
            foreach (var id in done) pending.Remove(id);
            if (buffer.Length == 0) return;
            try
            {
                File.AppendAllText(logPath, buffer.ToString(), new UTF8Encoding(false));
                buffer.Length = 0;
                if (new FileInfo(logPath).Length > LogLimit) logFull = true;
            }
            catch
            {
            }
        }

        void Refresh()
        {
            var dirty = textType.GetMethod("SetAllDirty", BindingFlags.Instance | BindingFlags.Public, null, Type.EmptyTypes, null);
            if (dirty == null) return;
            foreach (var t in Resources.FindObjectsOfTypeAll(textType))
            {
                try { dirty.Invoke(t, null); } catch { }
            }
        }
    }
}
