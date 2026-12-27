using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using UnityEngine;

namespace PdHelper
{
    abstract class Slot
    {
        public abstract object Get();
        public abstract void Set(object value);
        public abstract bool Same(Slot other);
    }

    class FieldSlot : Slot
    {
        readonly object owner;
        readonly Slot box;
        readonly FieldInfo field;
        readonly PropertyInfo setter;

        public FieldSlot(object owner, Slot box, FieldInfo field, PropertyInfo setter)
        {
            this.owner = owner;
            this.box = box;
            this.field = field;
            this.setter = setter;
        }

        public override object Get()
        {
            return field.GetValue(box != null ? box.Get() : owner);
        }

        public override void Set(object value)
        {
            if (box != null)
            {
                var copy = box.Get();
                field.SetValue(copy, value);
                box.Set(copy);
                return;
            }
            if (setter != null)
            {
                try { setter.SetValue(owner, value, null); } catch { }
                if (Equals(field.GetValue(owner), value)) return;
            }
            field.SetValue(owner, value);
        }

        public override bool Same(Slot other)
        {
            var o = other as FieldSlot;
            return o != null && o.field == field && (box != null ? o.box != null && box.Same(o.box) : ReferenceEquals(o.owner, owner));
        }
    }

    class WrapperSlot : Slot
    {
        readonly object owner;
        readonly PropertyInfo value;

        public WrapperSlot(object owner, PropertyInfo value)
        {
            this.owner = owner;
            this.value = value;
        }

        public override object Get() { return value.GetValue(owner, null); }
        public override void Set(object v) { value.SetValue(owner, v, null); }
        public override bool Same(Slot other) { var o = other as WrapperSlot; return o != null && ReferenceEquals(o.owner, owner); }
    }

    class ListSlot : Slot
    {
        readonly IList list;
        readonly int index;

        public ListSlot(IList list, int index)
        {
            this.list = list;
            this.index = index;
        }

        public override object Get() { return list[index]; }
        public override void Set(object v) { list[index] = v; }
        public override bool Same(Slot other) { var o = other as ListSlot; return o != null && ReferenceEquals(o.list, list) && o.index == index; }
    }

    class DictSlot : Slot
    {
        readonly IDictionary dict;
        readonly object key;

        public DictSlot(IDictionary dict, object key)
        {
            this.dict = dict;
            this.key = key;
        }

        public override object Get() { return dict[key]; }
        public override void Set(object v) { dict[key] = v; }
        public override bool Same(Slot other) { var o = other as DictSlot; return o != null && ReferenceEquals(o.dict, dict) && Equals(o.key, key); }
    }

    class Cell
    {
        public Slot Slot;
        public Type Type;
        public string Name;
        public string Title;
        public string Owner;
        public UnityEngine.Object Alive;
        public bool HasAlive;
        public int Score;
        public bool Pinned;
        public object Want;

        public bool Dead { get { return HasAlive && Alive == null; } }

        public object Read()
        {
            if (Dead) return null;
            try { return Slot.Get(); } catch { return null; }
        }

        public bool Write(double value)
        {
            if (Dead) return false;
            try
            {
                var v = Scanner.Fit(value, Type);
                Slot.Set(v);
                if (Pinned) Want = v;
                return true;
            }
            catch
            {
                return false;
            }
        }
    }

    class Scanner
    {
        const BindingFlags Own = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        const int MaxObjects = 400000;
        const int MaxCells = 60000;

        static readonly string[] Libraries =
        {
            "UnityEngine", "UnityEditor", "Unity.", "System", "mscorlib", "netstandard", "Mono.", "MonoMod", "Microsoft", "BepInEx", "0Harmony", "HarmonyX",
            "XUnity", "ExIni", "PdTmpFont", "PdHelper", "Newtonsoft", "DOTween", "DemiLib", "Sirenix", "FMOD", "Rewired", "Cinemachine", "AstarPath", "UniRx",
            "UniTask", "VContainer", "Zenject", "R3", "ObservableCollections", "MagicaCloth", "uLipSync", "Febucci", "spine-", "Steamworks", "com.rlabrecque",
            "Facepunch", "Mirror", "Photon", "AK.Wwise", "Live2D", "I18N", "ICSharp", "protobuf", "MessagePack", "Accessibility"
        };

        static readonly Regex Main = new Regex(
            @"\b(money|cash|gold|coins?|credits?|gems?|diamonds?|currency|wallet|bucks|dollars|tokens?|souls|funds|balance|followers|subscribers|fame|reputation|karma|"
            + @"hp|health|lives|life|mp|mana|sp|stamina|energy|vigor|hunger|thirst|sanity|mood|happiness|stress|armor|shield|ammo|"
            + @"xp|exp|experience|level|lvl|score|points?|skill|strength|intelligence|charisma|charm|luck|agility|dexterity|vitality|wisdom|courage|guts|kindness|"
            + @"proficiency|knowledge|fitness|affection|love|lust|corruption|excitement|arousal|desire|trust|relationship|friendship|intimacy|affinity|attraction|"
            + @"obedience|submission|embarrassment|favor|hearts?|attributes?|stats?|consumables?)\b", RegexOptions.IgnoreCase);
        static readonly Regex Holder = new Regex(@"(Player|Hero|Char|Save|Inventory|Wallet|Stat|Model|Profile|Progress|Variable|Resource|GameManager|GameData|GameState)", RegexOptions.IgnoreCase);
        static readonly Regex Noise = new Regex(
            @"(View|Screen|Widget|Animation|Animator|Camera|Shader|Render|Audio|Sound|Particle|Tween|Mesh|Texture|Settings|Config|Def$|Definition|Preset|Editor|Debug|Example|Prototype|Demo|Tooltip|Layout|Button|Collider|Physics)");
        static readonly HashSet<string> Generic = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "value", "current", "currentvalue", "amount", "val", "data", "state", "model", "instance", "item", "entry", "runtimevalue", "source", "target"
        };
        static readonly HashSet<string> Part = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "level", "experience", "exp", "xp", "max", "maximum", "min", "minimum", "count", "base", "bonus", "points"
        };

        class Node
        {
            public object Obj;
            public Slot Box;
            public string Name = "";
            public string Owner = "";
            public UnityEngine.Object Alive;
            public bool Config;
        }

        class Plan
        {
            public PropertyInfo Wrapper;
            public Type WrapperType;
            public readonly List<FieldInfo> Numbers = new List<FieldInfo>();
            public readonly List<PropertyInfo> Setters = new List<PropertyInfo>();
            public readonly List<FieldInfo> Links = new List<FieldInfo>();
        }

        class ByReference : IEqualityComparer<object>
        {
            bool IEqualityComparer<object>.Equals(object a, object b) { return ReferenceEquals(a, b); }
            int IEqualityComparer<object>.GetHashCode(object o) { return RuntimeHelpers.GetHashCode(o); }
        }

        readonly Dictionary<Type, Plan> plans = new Dictionary<Type, Plan>();
        readonly Dictionary<Assembly, bool> gameAssemblies = new Dictionary<Assembly, bool>();
        readonly Func<string, string> title;
        HashSet<object> visited;
        Queue<Node> queue;
        List<Cell> found;
        IEnumerator work;

        public List<Cell> Cells = new List<Cell>();
        public bool Busy { get { return work != null; } }
        public int Seen { get { return visited == null ? 0 : visited.Count; } }
        public string LastError;

        public Scanner(Func<string, string> title)
        {
            this.title = title;
        }

        public void Start()
        {
            if (Busy) return;
            visited = new HashSet<object>(new ByReference());
            queue = new Queue<Node>();
            found = new List<Cell>();
            work = Walk();
        }

        public void Step(double milliseconds)
        {
            if (work == null) return;
            var clock = Stopwatch.StartNew();
            try
            {
                while (clock.Elapsed.TotalMilliseconds < milliseconds)
                {
                    if (work.MoveNext()) continue;
                    found.Sort((a, b) => b.Score != a.Score ? b.Score.CompareTo(a.Score) : string.CompareOrdinal(a.Owner + a.Name, b.Owner + b.Name));
                    Cells = found;
                    Finish();
                    return;
                }
            }
            catch (Exception e)
            {
                LastError = e.ToString();
                Cells = found;
                Finish();
            }
        }

        void Finish()
        {
            work = null;
            queue = null;
            found = null;
            visited = null;
        }

        IEnumerator Walk()
        {
            foreach (var o in Resources.FindObjectsOfTypeAll(typeof(MonoBehaviour))) Root(o, false);
            yield return null;
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (!IsGame(asm)) continue;
                Type[] types;
                try { types = asm.GetTypes(); }
                catch (ReflectionTypeLoadException e) { types = e.Types; }
                catch { continue; }
                foreach (var t in types)
                {
                    if (t == null || t.ContainsGenericParameters || t.IsEnum || t.IsInterface || t.Name.StartsWith("<", StringComparison.Ordinal)) continue;
                    Statics(t);
                    yield return null;
                }
            }
            foreach (var o in Resources.FindObjectsOfTypeAll(typeof(ScriptableObject))) Root(o, true);
            yield return null;
            while (queue.Count > 0 && visited.Count < MaxObjects && found.Count < MaxCells)
            {
                var node = queue.Dequeue();
                try { Visit(node); } catch { }
                yield return null;
            }
        }

        void Root(UnityEngine.Object o, bool config)
        {
            if (o == null || !IsGame(o.GetType().Assembly) && !Passes(o.GetType())) return;
            if (visited.Add(o)) queue.Enqueue(new Node { Obj = o, Alive = o, Config = config });
        }

        void Statics(Type t)
        {
            foreach (var f in t.GetFields(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
            {
                if (f.IsLiteral) continue;
                try
                {
                    if (IsNumber(f.FieldType))
                    {
                        if (!f.IsInitOnly) Add(new FieldSlot(null, null, f, SetterFor(t, f)), f.FieldType, Clean(f.Name), t.Name, null, false, false);
                    }
                    else if (CanFollow(f.FieldType))
                    {
                        Push(f.GetValue(null), new FieldSlot(null, null, f, null), Clean(f.Name), t.Name, null, false);
                    }
                }
                catch
                {
                }
            }
        }

        void Push(object o, Slot box, string name, string owner, UnityEngine.Object alive, bool config)
        {
            if (o == null) return;
            var t = o.GetType();
            if (t.IsPrimitive || t.IsEnum || o is string || !CanFollow(t)) return;
            if (t.IsValueType)
            {
                queue.Enqueue(new Node { Obj = o, Box = box, Name = name, Owner = owner, Alive = alive, Config = config });
                return;
            }
            var u = o as UnityEngine.Object;
            if (!ReferenceEquals(u, null))
            {
                if (u == null) return;
                alive = u;
                config |= u is ScriptableObject;
            }
            else
            {
                alive = null;
            }
            if (visited.Add(o)) queue.Enqueue(new Node { Obj = o, Name = name, Owner = owner, Alive = alive, Config = config });
        }

        void Visit(Node n)
        {
            var t = n.Obj.GetType();
            var call = n.Obj as Delegate;
            if (call != null)
            {
                foreach (var d in call.GetInvocationList()) Push(d.Target, null, "", "", n.Alive, n.Config);
                return;
            }
            if (IsSystem(t) && Collection(n)) return;
            var plan = PlanOf(t);
            if (plan.Wrapper != null)
            {
                Add(new WrapperSlot(n.Obj, plan.Wrapper), plan.WrapperType, n.Name, n.Owner, n.Alive, n.Config, true);
                return;
            }
            string label = null;
            var game = IsGame(t.Assembly);
            for (var i = 0; i < plan.Numbers.Count; i++)
            {
                var f = plan.Numbers[i];
                if (!IsGame(f.DeclaringType.Assembly)) continue;
                string owner;
                var name = NameFor(n, f, ref label, out owner);
                Add(new FieldSlot(n.Obj, n.Box, f, plan.Setters[i]), f.FieldType, name, owner, n.Alive, n.Config, false);
            }
            foreach (var f in plan.Links)
            {
                object v;
                try { v = f.GetValue(n.Obj); } catch { continue; }
                if (v == null) continue;
                string name = n.Name, owner = n.Owner;
                if (game) name = NameFor(n, f, ref label, out owner);
                Push(v, new FieldSlot(n.Obj, n.Box, f, null), name, owner, n.Alive, n.Config);
            }
        }

        static string NameFor(Node n, FieldInfo f, ref string label, out string owner)
        {
            var name = Clean(f.Name);
            if (n.Name.Length > 0 && Generic.Contains(name))
            {
                owner = n.Owner;
                return n.Name;
            }
            if (n.Name.Length > 0 && Part.Contains(name) && !Generic.Contains(n.Name))
            {
                owner = n.Owner;
                return n.Name + " " + name;
            }
            owner = label ?? (label = Label(n.Obj));
            return name;
        }

        bool Collection(Node n)
        {
            var dict = n.Obj as IDictionary;
            if (dict != null)
            {
                var left = 4000;
                foreach (DictionaryEntry e in dict)
                {
                    if (left-- == 0) break;
                    if (e.Value == null) continue;
                    var simple = e.Key is string || e.Key.GetType().IsPrimitive || e.Key.GetType().IsEnum;
                    var slot = new DictSlot(dict, e.Key);
                    if (IsNumber(e.Value.GetType()))
                    {
                        if (simple && n.Name.Length > 0) Add(slot, e.Value.GetType(), e.Key.ToString(), Join(n.Owner, n.Name), n.Alive, n.Config, false);
                        continue;
                    }
                    if (!simple) Push(e.Key, null, "", "", n.Alive, n.Config);
                    Push(e.Value, slot, simple ? e.Key.ToString() : n.Name, Join(n.Owner, n.Name), n.Alive, n.Config);
                }
                return true;
            }
            var list = n.Obj as IList;
            if (list != null)
            {
                var count = Math.Min(list.Count, 4000);
                for (var i = 0; i < count; i++)
                {
                    var v = list[i];
                    if (v == null) continue;
                    var slot = new ListSlot(list, i);
                    if (IsNumber(v.GetType()))
                    {
                        if (count > 64 || n.Name.Length == 0) return true;
                        Add(slot, v.GetType(), n.Name + " " + (i + 1), n.Owner, n.Alive, n.Config, false);
                        continue;
                    }
                    if (v.GetType().IsPrimitive || v.GetType().IsValueType && count > 500) return true;
                    Push(v, slot, n.Name, n.Owner, n.Alive, n.Config);
                }
                return true;
            }
            var many = n.Obj as ICollection;
            if (many == null && !(n.Obj.GetType().IsGenericType && n.Obj is IEnumerable && n.Obj.GetType().Name.StartsWith("HashSet", StringComparison.Ordinal))) return false;
            var rest = 4000;
            foreach (var v in (IEnumerable)n.Obj)
            {
                if (rest-- == 0) break;
                if (v != null && !v.GetType().IsValueType) Push(v, null, n.Name, n.Owner, n.Alive, n.Config);
            }
            return true;
        }

        void Add(Slot slot, Type type, string name, string owner, UnityEngine.Object alive, bool config, bool wrapper)
        {
            if (string.IsNullOrEmpty(name)) return;
            var words = Words(name);
            var score = 0;
            if (Main.IsMatch(words))
            {
                score = 10;
                if (wrapper) score += 5;
                if (Holder.IsMatch(owner)) score += 5;
                if (Noise.IsMatch(owner)) score -= 8;
                if (config) score -= 12;
                if (words.IndexOf(' ') > 0 && words.Split(' ').Length > 3) score -= 5;
            }
            found.Add(new Cell { Slot = slot, Type = type, Name = words, Title = title(words), Owner = owner, Alive = alive, HasAlive = !ReferenceEquals(alive, null), Score = score });
        }

        Plan PlanOf(Type type)
        {
            Plan plan;
            if (plans.TryGetValue(type, out plan)) return plan;
            plan = new Plan();
            plans[type] = plan;
            var value = type.IsValueType || IsSystem(type) ? null : FindValue(type);
            if (value != null)
            {
                plan.Wrapper = value;
                plan.WrapperType = value.PropertyType;
                return plan;
            }
            for (var t = type; t != null && t != typeof(object) && t != typeof(ValueType) && !IsEngine(t); t = t.BaseType)
            {
                foreach (var f in t.GetFields(Own))
                {
                    if (IsNumber(f.FieldType))
                    {
                        if (f.IsInitOnly) continue;
                        plan.Numbers.Add(f);
                        plan.Setters.Add(type.IsValueType ? null : SetterFor(t, f));
                    }
                    else if (CanFollow(f.FieldType))
                    {
                        plan.Links.Add(f);
                    }
                }
            }
            return plan;
        }

        static PropertyInfo FindValue(Type type)
        {
            for (var t = type; t != null && t != typeof(object); t = t.BaseType)
            {
                var p = t.GetProperty("Value", BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly);
                if (p != null && IsNumber(p.PropertyType) && p.GetIndexParameters().Length == 0 && p.GetGetMethod() != null && p.GetSetMethod() != null) return p;
            }
            return null;
        }

        static PropertyInfo SetterFor(Type t, FieldInfo f)
        {
            var name = Clean(f.Name);
            if (name.Length == 0) return null;
            var flags = (f.IsStatic ? BindingFlags.Static : BindingFlags.Instance) | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
            PropertyInfo p = null;
            try { p = t.GetProperty(char.ToUpperInvariant(name[0]) + name.Substring(1), flags) ?? t.GetProperty(name, flags); } catch { }
            return p != null && p.PropertyType == f.FieldType && p.GetIndexParameters().Length == 0 && p.GetSetMethod(true) != null ? p : null;
        }

        static bool IsEngine(Type t)
        {
            var name = t.Assembly.GetName().Name;
            return name.StartsWith("UnityEngine", StringComparison.Ordinal);
        }

        static bool IsSystem(Type t)
        {
            if (t.IsArray) return true;
            var ns = t.Namespace;
            return ns != null && (ns == "System" || ns.StartsWith("System.", StringComparison.Ordinal));
        }

        static bool CanFollow(Type t)
        {
            if (t.IsPrimitive || t.IsEnum || t.IsPointer || t == typeof(string) || t == typeof(decimal)) return false;
            if (t.IsArray) return !t.GetElementType().IsPrimitive || IsNumber(t.GetElementType());
            if (typeof(Delegate).IsAssignableFrom(t)) return true;
            if (t == typeof(object) || t.IsInterface) return true;
            if (IsSystem(t))
            {
                if (typeof(IDictionary).IsAssignableFrom(t) || typeof(ICollection).IsAssignableFrom(t)) return true;
                return t.Name.StartsWith("Lazy", StringComparison.Ordinal) || t.Name.StartsWith("Tuple", StringComparison.Ordinal)
                    || t.Name.StartsWith("ValueTuple", StringComparison.Ordinal) || t.Name.StartsWith("KeyValuePair", StringComparison.Ordinal)
                    || t.Name.StartsWith("HashSet", StringComparison.Ordinal);
            }
            return !IsEngine(t) && Passes(t);
        }

        static bool Passes(Type t)
        {
            var name = t.Assembly.GetName().Name;
            foreach (var skip in new[] { "UnityEngine", "Unity.", "BepInEx", "0Harmony", "HarmonyX", "Mono", "XUnity", "PdTmpFont", "PdHelper", "mscorlib", "System", "Newtonsoft" })
            {
                if (name.StartsWith(skip, StringComparison.Ordinal)) return false;
            }
            return true;
        }

        bool IsGame(Assembly asm)
        {
            bool game;
            if (gameAssemblies.TryGetValue(asm, out game)) return game;
            var name = asm.GetName().Name;
            game = true;
            foreach (var lib in Libraries)
            {
                if (name.StartsWith(lib, StringComparison.OrdinalIgnoreCase)) game = false;
            }
            gameAssemblies[asm] = game;
            return game;
        }

        public static bool IsNumber(Type t)
        {
            return t == typeof(int) || t == typeof(float) || t == typeof(long) || t == typeof(double) || t == typeof(short) || t == typeof(byte)
                || t == typeof(uint) || t == typeof(ulong) || t == typeof(ushort) || t == typeof(sbyte) || t == typeof(decimal);
        }

        public static bool IsWhole(Type t)
        {
            return t != typeof(float) && t != typeof(double) && t != typeof(decimal);
        }

        public static object Fit(double value, Type t)
        {
            if (IsWhole(t))
            {
                value = Math.Round(value);
                var min = Convert.ToDouble(t.GetField("MinValue").GetValue(null));
                var max = Convert.ToDouble(t.GetField("MaxValue").GetValue(null));
                if (value <= min) return t.GetField("MinValue").GetValue(null);
                if (value >= max) return t.GetField("MaxValue").GetValue(null);
            }
            return Convert.ChangeType(value, t);
        }

        static string Clean(string name)
        {
            var end = name.IndexOf(">k__BackingField", StringComparison.Ordinal);
            if (end > 1) return name.Substring(1, end - 1);
            if (name.Length > 2 && name[1] == '_') name = name.Substring(2);
            return name.TrimStart('_');
        }

        static string Words(string name)
        {
            var s = Regex.Replace(name.Replace('_', ' '), "([a-z0-9])([A-Z])", "$1 $2");
            s = Regex.Replace(s, "([A-Z]+)([A-Z][a-z])", "$1 $2").Trim();
            return s.Length == 0 ? name : char.ToUpperInvariant(s[0]) + s.Substring(1);
        }

        static string Join(string owner, string name)
        {
            return string.IsNullOrEmpty(owner) ? name : string.IsNullOrEmpty(name) ? owner : owner + "." + name;
        }

        static string Label(object o)
        {
            var t = o.GetType();
            var name = t.IsNested && Generic.Contains(t.Name) ? t.DeclaringType.Name : t.Name;
            var tick = name.IndexOf('`');
            if (tick > 0) name = name.Substring(0, tick);
            var u = o as UnityEngine.Object;
            if (!ReferenceEquals(u, null)) return u == null || u.name == name ? name : name + " · " + u.name;
            for (var b = t; b != null && b != typeof(object); b = b.BaseType)
            {
                foreach (var f in b.GetFields(Own))
                {
                    if (f.FieldType != typeof(string)) continue;
                    var clean = Clean(f.Name).ToLowerInvariant();
                    if (clean != "name" && clean != "id" && clean != "displayname" && clean != "key") continue;
                    var s = f.GetValue(o) as string;
                    if (!string.IsNullOrEmpty(s) && s.Length <= 30) return name + " · " + s;
                }
            }
            return name;
        }
    }
}
