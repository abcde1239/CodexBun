import { petCardsSource } from "./windowCards.ts";
// Bundled with the Bun entry point and compiled by Windows PowerShell on first use.
export const windowsPetSource = String.raw`
using System;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Forms;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Application = System.Windows.Forms.Application;
using Point = System.Drawing.Point;
using Timer = System.Windows.Forms.Timer;

namespace CodexBun {
    public sealed class PetWindow : Form {
        const int CellWidth = 192;
        const int CellHeight = 208;
        int scalePercent = 100;
        int LogicalWidth { get { return 96 * scalePercent / 100; } }
        int LogicalHeight { get { return 104 * scalePercent / 100; } }
        const int Idle = 0, Rightward = 1, Leftward = 2, Failed = 5, Working = 7, Review = 8;
        const int NoActivate = 0x10, NoZOrder = 0x4, NoSize = 0x1, NoMove = 0x2;
        const int WmSettingChange = 0x1a, WmDpiChanged = 0x2e0;
        static readonly IntPtr Topmost = new IntPtr(-1);

        // Rows shared by both Petdex atlas sizes. The v2 extra rows have no host activity.
        static readonly int[][] Durations = {
            new[] { 280, 110, 110, 140, 140, 320 },
            new[] { 120, 120, 120, 120, 120, 120, 120, 220 },
            new[] { 120, 120, 120, 120, 120, 120, 120, 220 },
            new[] { 140, 140, 140, 280 },
            new[] { 140, 140, 140, 140, 280 },
            new[] { 140, 140, 140, 140, 140, 140, 140, 240 },
            new[] { 150, 150, 150, 150, 150, 260 },
            new[] { 120, 120, 120, 120, 120, 220 },
            new[] { 150, 150, 150, 150, 150, 280 }
        };

        readonly ActivityPanel panel;
        readonly Timer timer = new Timer();
        ContextMenuStrip petMenu;
        BitmapSource atlas;
        bool mirrored;
        Layer surface;
        int activity, row, frame, direction;
        bool animate, dragging, moved;
        Point dragOffset, dragStart, lastPointer;

        readonly uint hostProcessId;

        PetWindow(uint hostProcessId) {
            this.hostProcessId = hostProcessId;
            Text = "CodexBun Pet";
            FormBorderStyle = FormBorderStyle.None;
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            Size = new System.Drawing.Size(LogicalWidth, LogicalHeight);
            panel = new ActivityPanel(this);
            LocationChanged += delegate { panel.Reposition(); };
            timer.Tick += delegate {
                frame = (frame + 1) % Durations[row].Length;
                DrawFrame();
                timer.Interval = Durations[row][frame];
            };
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {
                CreateParams parameters = base.CreateParams;
                parameters.ExStyle |= 0x80000 | 0x80 | 0x8000000; // Layered, tool window, no activation.
                return parameters;
            }
        }

        public static void Run(uint hostProcessId) {
            SetThreadDpiAwarenessContext(new IntPtr(-4)); // Per-monitor v2 on this UI thread.
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            using (var window = new PetWindow(hostProcessId)) {
                if (window.Handle == IntPtr.Zero) throw new Win32Exception();
                var reader = new Thread(window.ReadCommands) { IsBackground = true };
                reader.Start();
                Application.Run();
            }
        }

        void ReadCommands() {
            try {
                string line;
                while ((line = Console.ReadLine()) != null) {
                    var command = line;
                    Invoke(new Action(delegate { Receive(command); }));
                }
                BeginInvoke(new Action(Application.ExitThread));
            } catch (InvalidOperationException) {
                // The window was destroyed while the pipe reader was waiting.
            } catch (IOException) {
                BeginInvoke(new Action(Application.ExitThread));
            }
        }

        void Receive(string line) {
            string[] fields = line.Split(' ');
            string id = fields[0];
            try {
                switch (fields[1]) {
                    case "show":
                        Point? saved = fields[3] == "default" ? (Point?)null :
                            new Point(int.Parse(fields[3]), int.Parse(fields[4]));
                        int imageIndex = saved.HasValue ? 6 : 5;
                        var sprite = Decode(fields[imageIndex]);
                        string name = Encoding.UTF8.GetString(Convert.FromBase64String(fields[imageIndex - 1]));
                        mirrored = fields.Length > imageIndex + 1 && fields[imageIndex + 1] == "mirror";
                        scalePercent = fields.Length > imageIndex+1 && fields[fields.Length-1] != "mirror" ? int.Parse(fields[fields.Length-1]) : 100;
                        Present(sprite, name, ParseActivity(fields[2]), saved);
                        break;
                    case "resize":
                        scalePercent = int.Parse(fields[2]);
                        MoveTo(Fit(Location, Screen.FromHandle(Handle).WorkingArea));
                        DrawFrame();
                        panel.Reposition();
                        break;
                    case "hide":
                        HidePet();
                        break;
                    case "cards":
                        panel.UpdateCards(fields);
                        return;
                    case "activity":
                        activity = ParseActivity(fields[2]);
                        if (Visible) SelectAnimation(false);
                        return;
                }
                Console.WriteLine("ok " + id);
            } catch (Exception error) {
                if (id == "0") throw;
                Console.WriteLine("error " + id + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(error.Message)));
            }
        }

        static BitmapSource Decode(string image) {
            var bytes = Convert.FromBase64String(image);
            try {
                using (var stream = new MemoryStream(bytes, false)) {
                    var bitmap = BitmapDecoder.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
                    if (bitmap.PixelWidth != 8 * CellWidth ||
                        (bitmap.PixelHeight != 9 * CellHeight && bitmap.PixelHeight != 11 * CellHeight))
                        throw new InvalidDataException("Invalid desktop pet atlas dimensions");
                    return bitmap;
                }
            } catch (NotSupportedException) {
                if (bytes[0] == 'R') throw new InvalidDataException("Windows WebP Image Extensions are required for this desktop pet");
                throw;
            }
        }

        static int ParseActivity(string value) {
            switch (value) {
                case "working": return Working;
                case "review": return Review;
                case "failed": return Failed;
                default: return Idle;
            }
        }

        void Present(BitmapSource sprite, string name, int nextActivity, Point? saved) {
            FinishDrag();
            timer.Stop();
            if (!Visible) Place(saved);
            else MoveTo(Fit(Location, Screen.FromHandle(Handle).WorkingArea));
            Text = "CodexBun Pet · " + name;
            activity = nextActivity;
            atlas = sprite;
            SelectAnimation(true);
            if (!Visible) Show();
            panel.Reposition();
            Check(SetWindowPos(Handle, Topmost, 0, 0, 0, 0, NoActivate | NoSize | NoMove));
            Marshal.ThrowExceptionForHR(DwmFlush());
        }

        void HidePet() {
            FinishDrag();
            timer.Stop();
            if (petMenu != null) petMenu.Close();
            panel.UpdateCards(new string[0]);
            Hide();
        }

        void Dismiss() {
            HidePet();
            Console.WriteLine("dismissed");
        }

        void ShowMenu(Control origin, Point location, params ToolStripItem[] items) {
            if (petMenu != null) petMenu.Close();
            var menu = new ContextMenuStrip { ShowImageMargin = false, ShowCheckMargin = false };
            if (!SystemInformation.HighContrast && !WindowsLightTheme()) {
                menu.Renderer = new ToolStripProfessionalRenderer(new DarkMenuColors()) { RoundedEdges = false };
                foreach (var item in items) item.ForeColor = System.Drawing.Color.FromArgb(223,223,223);
            }
            menu.Items.AddRange(items);
            menu.Closed += delegate {
                if (petMenu == menu) petMenu = null;
                BeginInvoke(new MethodInvoker(menu.Dispose));
            };
            petMenu = menu;
            menu.Show(origin, location);
        }

        void ShowPetMenu(Point location) {
            var settings = new ToolStripMenuItem("宠物设置");
            settings.Click += delegate { Console.WriteLine("settings"); };
            var hide = new ToolStripMenuItem("隐藏宠物");
            hide.Click += delegate { Dismiss(); };
            ShowMenu(this, location, settings, hide);
        }

        static bool WindowsLightTheme() {
            return !object.Equals(Microsoft.Win32.Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme",1),0);
        }

        sealed class DarkMenuColors : ProfessionalColorTable {
            public override System.Drawing.Color ToolStripDropDownBackground {
                get { return System.Drawing.Color.FromArgb(43,43,43); }
            }
            public override System.Drawing.Color MenuItemSelected {
                get { return System.Drawing.Color.FromArgb(58,58,58); }
            }
            public override System.Drawing.Color MenuItemBorder { get { return MenuItemSelected; } }
            public override System.Drawing.Color MenuBorder {
                get { return System.Drawing.Color.FromArgb(72,72,72); }
            }
        }

        static int Scale(int value, uint dpi) { return (int)((value * dpi + 48) / 96); }

        void Place(Point? saved) {
            Rectangle area = (saved.HasValue ? Screen.FromPoint(saved.Value) : Screen.PrimaryScreen).WorkingArea;
            // Move to the target monitor before reading its DPI.
            MoveTo(area.Location);
            uint dpi = GetDpiForWindow(Handle);
            int margin = Scale(24, dpi);
            Point target = saved ?? new Point(area.Right - Scale(LogicalWidth, dpi) - margin,
                                             area.Bottom - Scale(LogicalHeight, dpi) - margin);
            MoveTo(Fit(target, area));
        }

        Point Fit(Point point, Rectangle area) {
            uint dpi = GetDpiForWindow(Handle);
            return new Point(
                Math.Max(area.Left, Math.Min(point.X, area.Right - Scale(LogicalWidth, dpi))),
                Math.Max(area.Top, Math.Min(point.Y, area.Bottom - Scale(LogicalHeight, dpi))));
        }

        void MoveTo(Point position) {
            Check(SetWindowPos(Handle, IntPtr.Zero, position.X, position.Y, 0, 0, NoActivate | NoZOrder | NoSize));
        }

        void SelectAnimation(bool reset) {
            int enabled;
            bool motion = SystemParametersInfo(0x1042, 0, out enabled, 0) && enabled != 0;
            int next = motion && direction != 0 ? direction : activity;
            if (!reset && row == next && animate == motion) return;
            timer.Stop();
            animate = motion;
            row = next;
            frame = 0;
            DrawFrame();
            if (animate) {
                timer.Interval = Durations[row][frame];
                timer.Start();
            }
        }

        void DrawFrame() {
            uint dpi = GetDpiForWindow(Handle);
            int width = Scale(LogicalWidth, dpi), height = Scale(LogicalHeight, dpi);
            if (surface == null || surface.Width != width || surface.Height != height) {
                var next = new Layer(width, height);
                if (surface != null) surface.Dispose();
                surface = next;
            }
            int atlasRow = mirrored && row == Rightward ? Leftward : mirrored && row == Leftward ? Rightward : row;
            BitmapSource cropped = new CroppedBitmap(atlas,
                new Int32Rect(frame * CellWidth, atlasRow * CellHeight, CellWidth, CellHeight));
            BitmapSource scaled = new TransformedBitmap(cropped,
                new ScaleTransform((mirrored ? -1d : 1d) * width / CellWidth, (double)height / CellHeight));
            var pixels = new FormatConvertedBitmap(scaled, PixelFormats.Pbgra32, null, 0);
            surface.Draw(Handle, pixels);
        }

        protected override void WndProc(ref Message message) {
            if (message.Msg == WmDpiChanged && atlas != null) {
                // Our layer owns the client size. Redraw once the monitor move has completed.
                BeginInvoke(new Action(delegate { if (Visible) { DrawFrame(); panel.Reposition(); } }));
                return;
            }
            base.WndProc(ref message);
            if (message.Msg == WmSettingChange && Visible) SelectAnimation(false);
        }

        protected override void OnMouseDown(MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) {
                dragStart = Location;
                lastPointer = MousePosition;
                dragOffset = new Point(lastPointer.X - dragStart.X, lastPointer.Y - dragStart.Y);
                moved = false;
                dragging = true;
                Capture = true;
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseMove(MouseEventArgs e) {
            if (dragging) {
                Point pointer = MousePosition;
                var threshold = SystemInformation.DragSize;
                if (!moved && Math.Abs(pointer.X-lastPointer.X) < threshold.Width/2 && Math.Abs(pointer.Y-lastPointer.Y) < threshold.Height/2) return;
                moved = true;
                MoveTo(new Point(pointer.X - dragOffset.X, pointer.Y - dragOffset.Y));
                if (pointer.X != lastPointer.X) {
                    direction = pointer.X > lastPointer.X ? Rightward : Leftward;
                    SelectAnimation(false);
                }
                lastPointer = pointer;
            }
            base.OnMouseMove(e);
        }

        protected override void OnMouseUp(MouseEventArgs e) {
            if (e.Button == MouseButtons.Left) {
                bool click = dragging && !moved && ClientRectangle.Contains(e.Location);
                FinishDrag();
                if (click) {
                    AllowSetForegroundWindow(hostProcessId);
                    Console.WriteLine("activate");
                }
            }
            if (e.Button == MouseButtons.Right && ClientRectangle.Contains(e.Location)) ShowPetMenu(e.Location);
            base.OnMouseUp(e);
        }

        protected override void OnMouseCaptureChanged(EventArgs e) {
            if (!Capture) FinishDrag();
            base.OnMouseCaptureChanged(e);
        }

        protected override void OnFormClosing(FormClosingEventArgs e) {
            if (e.CloseReason == CloseReason.UserClosing) {
                e.Cancel = true;
                if (Visible) Dismiss();
            }
            base.OnFormClosing(e);
        }

        void FinishDrag() {
            if (!dragging) return;
            dragging = false;
            Capture = false;
            direction = 0;
            if (Location != dragStart) {
                Point point = Fit(Location, Screen.FromHandle(Handle).WorkingArea);
                MoveTo(point);
                Console.WriteLine("position " + point.X + " " + point.Y);
            }
            if (Visible) SelectAnimation(false);
        }

        protected override void Dispose(bool disposing) {
            if (disposing) {
                if (petMenu != null) petMenu.Dispose();
                panel.Dispose();
                timer.Dispose();
                if (surface != null) surface.Dispose();
            }
            base.Dispose(disposing);
        }

        static void Check(bool success) { if (!success) throw new Win32Exception(); }

        // UpdateLayeredWindow resizes the actual HWND independently of WinForms' cached Size.
        Rectangle SpriteBounds() {
            NativeRect bounds;
            Check(GetWindowRect(Handle,out bounds));
            return Rectangle.FromLTRB(bounds.Left,bounds.Top,bounds.Right,bounds.Bottom);
        }
        [StructLayout(LayoutKind.Sequential)] struct NativeRect { public int Left, Top, Right, Bottom; }
        [DllImport("user32.dll", SetLastError = true)] static extern bool GetWindowRect(IntPtr hwnd,out NativeRect bounds);
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint processId);
        [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, out int value, uint flags);
        [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, int flags);
        [DllImport("dwmapi.dll")] static extern int DwmFlush();

${petCardsSource}
        sealed class Layer : IDisposable {
            readonly IntPtr dc, bitmap, previous, buffer;
            readonly int stride;
            public readonly int Width, Height;

            public Layer(int width, int height) {
                Width = width;
                Height = height;
                stride = width * 4;
                dc = CreateCompatibleDC(IntPtr.Zero);
                Check(dc != IntPtr.Zero);
                var info = new BitmapHeader { Size = 40, Width = width, Height = -height, Planes = 1, Depth = 32 };
                bitmap = CreateDIBSection(dc, ref info, 0, out buffer, IntPtr.Zero, 0);
                if (bitmap == IntPtr.Zero) {
                    var error = new Win32Exception();
                    DeleteDC(dc);
                    throw error;
                }
                previous = SelectObject(dc, bitmap);
            }

            public void Draw(IntPtr hwnd, BitmapSource source) {
                source.CopyPixels(Int32Rect.Empty, buffer, stride * Height, stride);
                var size = new System.Drawing.Size(Width, Height);
                var origin = new Point();
                var blend = new Blend { Opacity = 255, Alpha = 1 };
                // Win32 uses the same alpha surface for composition and input hit testing.
                Check(UpdateLayeredWindow(hwnd, IntPtr.Zero, IntPtr.Zero, ref size, dc, ref origin, 0, ref blend, 2));
            }

            public void Dispose() {
                SelectObject(dc, previous);
                DeleteObject(bitmap);
                DeleteDC(dc);
            }

            [StructLayout(LayoutKind.Sequential)] struct BitmapHeader {
                public int Size, Width, Height;
                public short Planes, Depth;
                public int Compression, ImageSize, XPelsPerMeter, YPelsPerMeter, ColorsUsed, ColorsImportant;
            }
            [StructLayout(LayoutKind.Sequential)] struct Blend {
                public byte Operation, Flags, Opacity, Alpha;
            }
            [DllImport("gdi32.dll", SetLastError = true)] static extern IntPtr CreateCompatibleDC(IntPtr dc);
            [DllImport("gdi32.dll", SetLastError = true)] static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapHeader info, uint usage, out IntPtr bits, IntPtr section, uint offset);
            [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr bitmap);
            [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr bitmap);
            [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
            [DllImport("user32.dll", SetLastError = true)] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr destinationDc, IntPtr destination, ref System.Drawing.Size size, IntPtr sourceDc, ref Point source, int key, ref Blend blend, int flags);
        }
    }
}
`;
