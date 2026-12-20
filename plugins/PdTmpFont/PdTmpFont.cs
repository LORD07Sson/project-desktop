using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using BepInEx;
using UnityEngine;

namespace PdTmpFont
{
    [BepInPlugin("pd.tmpfont", "PD TMP Font", "1.0.0")]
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

        void Awake()
        {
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
                if (fontType == null)
                {
                    if (scans > 60) failed = true;
                    return;
                }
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
