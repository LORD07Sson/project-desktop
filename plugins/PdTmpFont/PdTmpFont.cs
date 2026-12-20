using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using BepInEx;
using HarmonyLib;
using UnityEngine;

namespace PdTmpFont
{
    [BepInPlugin("pd.tmpfont", "PD TMP Font", "1.1.0")]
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

        void Awake()
        {
            var tlDir = Path.Combine(Path.Combine(Path.Combine(Paths.BepInExRootPath, "Translation"), "ru"), "pd");
            try
            {
                Directory.CreateDirectory(tlDir);
                logPath = Path.Combine(tlDir, "script.log");
                logFull = File.Exists(logPath) && new FileInfo(logPath).Length > LogLimit;
            }
            catch
            {
                logFull = true;
            }
            var dir = Path.GetDirectoryName(Info.Location);
            var cfg = Path.Combine(dir, "PdTmpFont.txt");
            var name = File.Exists(cfg) ? File.ReadAllText(cfg).Trim() : "";
            if (name.Length == 0)
            {
                failed = true;
                return;
            }
            bundlePath = Path.Combine(Paths.GameRootPath, name);
            if (!File.Exists(bundlePath))
            {
                Logger.LogWarning("Font bundle not found: " + bundlePath);
                failed = true;
            }
        }

        void Update()
        {
            if (Time.realtimeSinceStartup >= nextFlush)
            {
                nextFlush = Time.realtimeSinceStartup + 1f;
                Flush(false);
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
            if (!patched)
            {
                patched = true;
                PatchSetters();
            }
            if (fontType == null)
            {
                if (scans > 60) failed = true;
                return;
            }
            if (ours == null && !LoadOurs()) return;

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
                if (AddFallback(f))
                {
                    Logger.LogInfo("Cyrillic fallback for " + f.name + " (" + why + ")");
                    changed = true;
                }
            }
            if (changed && textType != null) Refresh();
        }

        bool LoadOurs()
        {
            var bundle = AssetBundle.LoadFromFile(bundlePath);
            if (bundle == null)
            {
                Logger.LogWarning("Cannot load font bundle " + bundlePath);
                failed = true;
                return false;
            }
            foreach (var a in bundle.LoadAllAssets())
            {
                if (a != null && fontType.IsInstanceOfType(a))
                {
                    ours = a;
                    UnityEngine.Object.DontDestroyOnLoad(ours);
                    Logger.LogInfo("Loaded font " + ours.name);
                    return true;
                }
            }
            Logger.LogWarning("No TMP font in bundle " + bundlePath);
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

        bool HasChar(UnityEngine.Object f, char c)
        {
            foreach (var m in fontType.GetMethods(BindingFlags.Instance | BindingFlags.Public))
            {
                if (m.Name != "HasCharacter") continue;
                var ps = m.GetParameters();
                if (ps.Length == 0) continue;
                object first;
                if (ps[0].ParameterType == typeof(int)) first = (int)c;
                else if (ps[0].ParameterType == typeof(char)) first = c;
                else continue;
                var args = new object[ps.Length];
                args[0] = first;
                for (var i = 1; i < ps.Length; i++)
                {
                    if (ps[i].ParameterType != typeof(bool)) { args = null; break; }
                    args[i] = i == ps.Length - 1 && ps.Length >= 3;
                }
                if (args == null) continue;
                try { return (bool)m.Invoke(f, args); } catch { return false; }
            }
            return false;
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
            if (logFull) return;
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

        static void TextPrefix(object __instance, string __0)
        {
            try
            {
                if (logFull) return;
                var c = __instance as Component;
                if (c == null) return;
                var text = __0 ?? "";
                if (HasCyrillic(text)) return;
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
