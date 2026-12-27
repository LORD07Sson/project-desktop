using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using UnityEngine;

namespace PdHelper
{
    // Окно, мышь и клавиши берутся у Windows: в играх только с новой Input System OnGUI событий ввода не получает.
    static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Point { public int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        struct Box { public int Left, Top, Right, Bottom; }

        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref Point point);
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Box box);

        delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int kind, HookProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

        const int GetMessageHook = 3, WheelMessage = 0x020A;
        static readonly HookProc OnMessage = Message;
        static IntPtr hook;
        static int wheel;

        static readonly uint Me = (uint)Process.GetCurrentProcess().Id;
        static readonly bool[] held = new bool[256];
        static readonly bool[] hit = new bool[256];

        static bool primed;

        public static bool Focused;
        public static Vector2 Mouse;

        public static void Poll(bool all)
        {
            var window = GetForegroundWindow();
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            Focused = owner == Me;
            for (var k = 1; k < 256; k++)
            {
                if (!all && k != Panel.KeyF8) continue;
                var state = GetAsyncKeyState(k);
                var down = Focused && (state & 0x8000) != 0;
                hit[k] = Focused && (primed || k == Panel.KeyF8) && !held[k] && (down || (state & 1) != 0);
                held[k] = down;
            }
            primed = all;
            if (!all) return;
            Point p;
            Box box;
            if (!Focused || !GetCursorPos(out p) || !ScreenToClient(window, ref p) || !GetClientRect(window, out box) || box.Right <= 0 || box.Bottom <= 0) return;
            Mouse = new Vector2(p.X * (float)Screen.width / box.Right, p.Y * (float)Screen.height / box.Bottom);
        }

        static IntPtr Message(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0 && wParam.ToInt64() == 1 && Marshal.ReadInt32(lParam, IntPtr.Size) == WheelMessage)
            {
                wheel += (short)(Marshal.ReadIntPtr(lParam, IntPtr.Size * 2).ToInt64() >> 16);
            }
            return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
        }

        public static void WatchWheel(bool on)
        {
            wheel = 0;
            if (on && hook == IntPtr.Zero) hook = SetWindowsHookEx(GetMessageHook, OnMessage, IntPtr.Zero, GetCurrentThreadId());
            if (on || hook == IntPtr.Zero) return;
            UnhookWindowsHookEx(hook);
            hook = IntPtr.Zero;
        }

        public static int TakeWheel()
        {
            var notches = wheel / 120;
            wheel -= notches * 120;
            return notches;
        }

        public static bool Hit(int key) { return hit[key]; }
        public static bool Held(int key) { return held[key]; }
    }
}
