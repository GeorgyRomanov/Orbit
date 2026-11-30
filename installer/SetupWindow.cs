using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Brand
{
    internal static readonly Color Panel = Color.FromArgb(24, 24, 27);
    internal static readonly Color Text = Color.FromArgb(245, 245, 247);
    internal static readonly Color Subtle = Color.FromArgb(161, 161, 166);
    internal static readonly Color Caption = Color.FromArgb(132, 132, 138);
    internal static readonly Color Pink = Color.FromArgb(255, 173, 166);
    internal static readonly Color Footer = Color.FromArgb(20, 20, 23);
    internal static readonly Color Divider = Color.FromArgb(45, 45, 50);
    internal static readonly Color Toggle = Color.FromArgb(29, 29, 31);
    internal static readonly Color ToggleBorder = Color.FromArgb(65, 65, 68);
    internal static readonly Color Link = Color.FromArgb(117, 187, 255);
    internal static readonly Color Accent = Color.FromArgb(0, 113, 227);
    internal static readonly Color AccentHover = Color.FromArgb(0, 102, 206);
    private static readonly PrivateFontCollection Fonts = new PrivateFontCollection();
    private static readonly FontFamily Medium = LoadFont("inter.ttf", "Inter");
    private static readonly FontFamily Semibold = LoadFont("inter-semibold.ttf", "Inter Appsis Semibold");

    [DllImport("gdi32.dll")]
    private static extern IntPtr AddFontMemResourceEx(IntPtr data, uint length, IntPtr reserved, ref uint count);

    internal static Font Font(float pixels, FontStyle style)
    {
        return new Font(style == FontStyle.Bold ? Semibold : Medium, pixels, FontStyle.Regular, GraphicsUnit.Pixel);
    }

    private static FontFamily LoadFont(string resource, string family)
    {
        using (var font = InstallEngine.Resource(resource))
        using (var buffer = new MemoryStream())
        {
            font.CopyTo(buffer);
            var bytes = buffer.ToArray();
            // GDI+ needs the memory font to stay alive for the lifetime of the installer.
            var memory = Marshal.AllocCoTaskMem(bytes.Length);
            Marshal.Copy(bytes, 0, memory, bytes.Length);
            uint registered = 0;
            AddFontMemResourceEx(memory, (uint)bytes.Length, IntPtr.Zero, ref registered);
            Fonts.AddMemoryFont(memory, bytes.Length);
        }
        return Fonts.Families.First(item => item.Name == family);
    }

    internal static void DrawText(Graphics graphics, string text, RectangleF area, Font font, Color color,
        StringAlignment horizontal = StringAlignment.Center)
    {
        if (String.IsNullOrEmpty(text)) return;
        using (var letters = TextOutline(text, font))
        using (var offset = new Matrix())
        using (var ink = new SolidBrush(color))
        {
            var bounds = letters.GetBounds();
            var spare = area.Width - bounds.Width;
            var left = horizontal == StringAlignment.Center ? spare / 2 : horizontal == StringAlignment.Far ? spare : 0;
            offset.Translate(area.X + left - bounds.X,
                area.Y + (area.Height - bounds.Height) / 2 - bounds.Y);
            letters.Transform(offset);
            graphics.FillPath(ink, letters);
        }
    }

    internal static GraphicsPath TextOutline(string text, Font font)
    {
        var letters = new GraphicsPath();
        using (var alignment = StringFormat.GenericTypographic)
            letters.AddString(text, font.FontFamily, (int)FontStyle.Regular, font.Size, PointF.Empty, alignment);
        return letters;
    }

    internal static GraphicsPath Round(RectangleF area, float radius)
    {
        var path = new GraphicsPath();
        var diameter = Math.Min(radius * 2, Math.Min(area.Width, area.Height));
        path.AddArc(area.X, area.Y, diameter, diameter, 180, 90);
        path.AddArc(area.Right - diameter, area.Y, diameter, diameter, 270, 90);
        path.AddArc(area.Right - diameter, area.Bottom - diameter, diameter, diameter, 0, 90);
        path.AddArc(area.X, area.Bottom - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        return path;
    }
}

internal sealed class ChipButton : Button
{
    private const float TextSize = 15;
    private const float HorizontalPadding = 24;
    private const float VerticalPadding = 16;
    private float renderScale = 1;
    private bool hovered;
    private bool pressed;

    internal ChipButton(string text)
    {
        Text = AccessibleName = text;
        Font = Brand.Font(TextSize, FontStyle.Bold);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        Cursor = Cursors.Hand;
    }

    internal void Place(string label, int right, float centerY, float scale)
    {
        renderScale = scale;
        Text = AccessibleName = label;
        using (var font = Brand.Font(TextSize * scale, FontStyle.Bold))
        using (var letters = Brand.TextOutline(label, font))
        {
            var ink = letters.GetBounds();
            var width = (int)Math.Ceiling(ink.Width + 2 * HorizontalPadding * scale);
            var height = (int)Math.Ceiling(ink.Height + 2 * VerticalPadding * scale);
            var top = (int)Math.Round(centerY - height / 2f, MidpointRounding.AwayFromZero);
            Bounds = new Rectangle(right - width, top, width, height);
        }
    }

    protected override void ScaleControl(SizeF factor, BoundsSpecified specified)
    {
        renderScale *= factor.Height;
        base.ScaleControl(factor, specified);
    }

    protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hovered = pressed = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { pressed = true; Invalidate(); base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.Clear(Brand.Footer);
        var scale = renderScale;
        var rect = new RectangleF(scale, scale, Width - 2 * scale, Height - 2 * scale);
        var active = Enabled && (hovered || pressed || (Focused && ShowFocusCues));
        var color = Enabled && !active ? Brand.Accent : Brand.AccentHover;
        using (var path = Brand.Round(rect, 13 * scale))
        using (var paint = new SolidBrush(color))
        using (var label = Brand.Font(TextSize * scale, FontStyle.Bold))
        {
            graphics.FillPath(paint, path);
            var ink = Enabled ? Color.White : Brand.Subtle;
            Brand.DrawText(graphics, Text, rect, label, ink);
        }
    }
}

internal sealed class InstallerLabel : Label
{
    private float textSize;
    private readonly int lines;

    internal InstallerLabel(float textSize = 14, int lines = 1)
    {
        this.textSize = textSize;
        this.lines = lines;
    }

    protected override void ScaleControl(SizeF factor, BoundsSpecified specified)
    {
        textSize *= factor.Height;
        base.ScaleControl(factor, specified);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        using (var font = Brand.Font(textSize, FontStyle.Regular))
        {
            var row = new RectangleF(0, 0, Width, Height / (float)lines);
            var remaining = Text;
            for (var index = 0; index < lines && remaining.Length > 0; index++, row.Y += row.Height)
            {
                var length = FitLength(remaining, "", font);
                if (length == remaining.Length)
                {
                    Brand.DrawText(e.Graphics, remaining, row, font, ForeColor, StringAlignment.Near);
                    break;
                }
                if (index == lines - 1)
                {
                    var tail = remaining.Substring(0, FitLength(remaining, "…", font)) + "…";
                    Brand.DrawText(e.Graphics, tail, row, font, ForeColor, StringAlignment.Near);
                    break;
                }
                if (length == 0) break;
                var separator = remaining.LastIndexOfAny(new[] { '\\', '/', ' ' }, length - 1, length);
                var split = separator < 0 ? length : separator + 1;
                Brand.DrawText(e.Graphics, remaining.Substring(0, split).TrimEnd(), row, font, ForeColor, StringAlignment.Near);
                remaining = remaining.Substring(split).TrimStart();
            }
        }
    }

    private int FitLength(string text, string suffix, Font font)
    {
        using (var full = Brand.TextOutline(text + suffix, font))
            if (full.GetBounds().Width <= Width) return text.Length;
        var characters = StringInfo.ParseCombiningCharacters(text);
        var low = 0;
        var high = characters.Length - 1;
        while (low < high)
        {
            var middle = (low + high + 1) / 2;
            using (var outline = Brand.TextOutline(text.Substring(0, characters[middle]) + suffix, font))
            {
                if (outline.GetBounds().Width <= Width) low = middle;
                else high = middle - 1;
            }
        }
        return characters[low];
    }
}

internal sealed class FolderAction : Button
{
    private float scale = 1;
    private bool hovered;

    internal FolderAction()
    {
        Text = "Изменить папку";
        AccessibleRole = AccessibleRole.Link;
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        Cursor = Cursors.Hand;
    }

    protected override void ScaleControl(SizeF factor, BoundsSpecified specified)
    {
        scale *= factor.Height;
        base.ScaleControl(factor, specified);
    }

    protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hovered = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.Clear(Brand.Panel);
        var active = hovered || (Focused && ShowFocusCues);
        using (var font = Brand.Font(14 * scale, FontStyle.Regular))
            Brand.DrawText(graphics, Text, ClientRectangle, font, active ? Brand.Text : Brand.Link, StringAlignment.Far);
    }
}

internal sealed class ShortcutCheckBox : CheckBox
{
    private float scale = 1;
    private bool hovered;

    internal ShortcutCheckBox()
    {
        FlatStyle = FlatStyle.Flat;
        Cursor = Cursors.Hand;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
    }

    protected override void ScaleControl(SizeF factor, BoundsSpecified specified)
    {
        scale *= factor.Height;
        base.ScaleControl(factor, specified);
    }

    protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hovered = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnCheckedChanged(EventArgs e) { Invalidate(); base.OnCheckedChanged(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.Clear(Brand.Panel);
        var active = hovered || (Focused && ShowFocusCues);
        using (var font = Brand.Font(14 * scale, FontStyle.Regular))
        using (var letters = Brand.TextOutline(Text, font))
        {
            // Lift the entire indicator slightly to align it optically with the label.
            var centerY = Height / 2f - 2 * scale;
            var size = (int)Math.Round(18 * scale) | 1;
            var box = new RectangleF(Width - letters.GetBounds().Width - 10 * scale - size,
                centerY - (size - 1) / 2f, size, size);
            using (var outline = Brand.Round(box, 5 * scale))
            using (var surface = new SolidBrush(Checked ? (active ? Brand.AccentHover : Brand.Accent) : Brand.Toggle))
            {
                graphics.FillPath(surface, outline);
                if (!Checked || (Focused && ShowFocusCues))
                {
                    using (var border = new Pen(active ? Brand.Link : Brand.ToggleBorder, scale))
                        graphics.DrawPath(border, outline);
                }
            }
            if (Checked)
            {
                var centerX = box.X + box.Width / 2;
                using (var pen = new Pen(Color.White, 1.7f * scale) { StartCap = LineCap.Round,
                    EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                    graphics.DrawLines(pen, new[] { new PointF(centerX - 4.5f * scale, centerY),
                        new PointF(centerX - 1.5f * scale, centerY + 3 * scale),
                        new PointF(centerX + 4.5f * scale, centerY - 3 * scale) });
            }
            Brand.DrawText(graphics, Text, ClientRectangle, font, Brand.Text, StringAlignment.Far);
        }
    }
}

internal sealed class MotionScene : Control
{
    internal const int LayoutWidth = 440;
    internal const int ProgressHeight = 281;

    [DllImport("user32.dll")]
    private static extern bool SystemParametersInfo(int action, int param, out bool value, int flags);

    private readonly Bitmap star;
    private readonly System.Windows.Forms.Timer frames;
    private readonly Stopwatch clock = new Stopwatch();
    private readonly bool animate;
    private readonly Font title = Brand.Font(24, FontStyle.Bold);
    private readonly Font regular = Brand.Font(13, FontStyle.Regular);
    private bool running;
    private bool done;
    private int progress;
    private string stage = "";

    internal MotionScene()
    {
        using (var input = InstallEngine.Resource("mascot.png"))
        using (var image = Image.FromStream(input)) star = new Bitmap(image);
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
            ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = Brand.Panel;
        AccessibleRole = AccessibleRole.Grouping;
        AccessibleName = "Состояние установки";
        bool systemAnimation;
        animate = !SystemParametersInfo(0x1042, 0, out systemAnimation, 0) || systemAnimation;
        frames = new System.Windows.Forms.Timer { Interval = 16 };
        frames.Tick += delegate
        {
            if (!running && (!done || clock.ElapsedMilliseconds >= 460)) frames.Stop();
            Invalidate();
        };
    }

    internal void SetState(bool working, bool complete, int percent, string text)
    {
        if (working != running || complete != done)
        {
            clock.Restart();
            if (animate && (working || complete)) frames.Start();
            else frames.Stop();
        }
        running = working;
        done = complete;
        progress = percent;
        stage = text;
        AccessibleDescription = text + (working || complete ? " " + percent + "%" : "");
        Invalidate();
    }

    // The same short anticipation, lift, landing, and settle beats as the animation preview.
    private static readonly float[,] Hop = {
        {0,0,1,1,0}, {10,0,1,1,0}, {15,1,1.09f,.93f,0}, {21,-13,.98f,1.05f,-4},
        {27,-15,1,1.02f,-2}, {36,1,1.08f,.94f,0}, {44,-2,.99f,1.015f,0}, {52,0,1,1,0},
        {77,-2,1,1,2}, {100,0,1,1,0}
    };
    private static readonly float[,] Ready = {
        {0,0,1,1,0}, {15,0,1.08f,.94f,0}, {48,-9,.99f,1.04f,0}, {78,0,1.03f,.98f,0}, {100,0,1,1,0}
    };

    private static float Pose(float[,] states, float time, int column)
    {
        for (var i = 1; i < states.GetLength(0); i++)
        {
            if (time > states[i, 0]) continue;
            var t = (time - states[i - 1, 0]) / (states[i, 0] - states[i - 1, 0]);
            return states[i - 1, column] + (states[i, column] - states[i - 1, column]) * t;
        }
        return states[states.GetLength(0) - 1, column];
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        var scale = Width / (float)LayoutWidth;
        graphics.ScaleTransform(scale, scale);
        var elapsed = clock.ElapsedMilliseconds;
        PaintStar(graphics, elapsed);
        Brand.DrawText(graphics, done ? "appsis установлен" : "Установка appsis",
            new RectangleF(0, 169, LayoutWidth, 38), title, Brand.Text);
        if ((!running && !done) || stage.Length == 0) return;
        using (var ink = new SolidBrush(Brand.Subtle)) graphics.DrawString(stage, regular, ink, 0, 225);
        var percent = progress + "%";
        using (var ink = new SolidBrush(Brand.Text)) graphics.DrawString(percent, regular, ink,
            LayoutWidth - graphics.MeasureString(percent, regular).Width, 225);
        PaintTrack(graphics, elapsed);
    }

    private void PaintStar(Graphics graphics, long elapsed)
    {
        const float size = 146;
        var state = graphics.Save();
        var time = running ? (elapsed % 4600) / 46f : Math.Min(elapsed / 4.6f, 100);
        var poses = running ? Hop : Ready;
        var moving = animate && (running || done);
        graphics.TranslateTransform(LayoutWidth / 2f, 15 + size * .87f + (moving ? Pose(poses, time, 1) : 0));
        if (moving)
        {
            graphics.RotateTransform(Pose(poses, time, 4));
            graphics.ScaleTransform(Pose(poses, time, 2), Pose(poses, time, 3));
        }
        graphics.TranslateTransform(-size / 2f, -size * .87f);
        graphics.DrawImage(star, 0, 0, size, size);
        var gaze = animate && running ? (float)(Math.Sin(time * .105) * -2.8) : 0;
        var blink = animate && running ? Math.Min(Math.Abs(time - 36), Math.Abs(time - 86)) : 10;
        var eyeHeight = size * .17f * Math.Min(1, .08f + blink / 3);
        var eyeY = size * (.58f + .085f) - eyeHeight / 2;
        using (var eyes = new SolidBrush(Color.White))
            foreach (var x in new[] { .38f, .529f }) graphics.FillEllipse(eyes, size * x + gaze, eyeY, size * .0912f, eyeHeight);
        graphics.Restore(state);
    }

    private void PaintTrack(Graphics graphics, long elapsed)
    {
        var track = new RectangleF(0, 252, LayoutWidth, 7);
        using (var path = Brand.Round(track, 3.5f))
        {
            using (var gray = new SolidBrush(Color.FromArgb(52, 52, 57))) graphics.FillPath(gray, path);
            var state = graphics.Save();
            graphics.SetClip(path);
            using (var purple = new SolidBrush(Color.FromArgb(120, 84, 230)))
                graphics.FillRectangle(purple, 0, track.Top, track.Width * progress / 100, track.Height);
            if (animate && running)
            {
                const float highlight = 112;
                var x = (track.Width + highlight) * (elapsed % 1800) / 1800 - highlight;
                var area = new RectangleF(x, track.Top, highlight, track.Height);
                using (var gleam = new LinearGradientBrush(area, Color.Transparent, Color.Transparent, LinearGradientMode.Horizontal))
                {
                    gleam.InterpolationColors = new ColorBlend
                    {
                        Colors = new[] { Color.Transparent, Color.FromArgb(70, 181, 168, 255),
                            Color.FromArgb(235, 233, 228, 255), Color.Transparent },
                        Positions = new[] { 0f, .41f, .79f, 1f }
                    };
                    graphics.FillRectangle(gleam, area);
                }
            }
            graphics.Restore(state);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { frames.Dispose(); star.Dispose(); title.Dispose(); regular.Dispose(); }
        base.Dispose(disposing);
    }
}

internal sealed class SetupWindow : Form
{
    private const int LayoutWidth = 576;
    private const int SideInset = 36;
    private const int BodyHeight = 405;
    private const int FooterHeight = 98;
    private const int RowHeight = 28;
    private const int PathRowTop = BodyHeight - FooterHeight / 2 - RowHeight / 2;
    private const int FolderRowTop = PathRowTop - RowHeight - 5;
    private const int PathRows = 2;
    private const int NoticeHeight = 34;
    private const int ReadyNoticeTop = FolderRowTop - NoticeHeight - 8;
    private const int WorkingNoticeTop = BodyHeight - NoticeHeight - 5;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    private readonly object transition = new object();
    private readonly MotionScene scene;
    private readonly Label destination;
    private readonly Label destinationLabel;
    private readonly Label notice;
    private readonly Label requiredSpace;
    private readonly FolderAction select;
    private readonly CheckBox shortcut;
    private readonly ChipButton primary;
    private readonly Panel footer;
    private readonly bool integrate;
    private readonly bool filesOnly;
    private readonly bool restartAfterUpdate;
    private readonly string restartProfile;
    private CancellationTokenSource cancellation;
    private string installedFolder;
    private bool committing;
    private bool closeAfterCancel;
    internal int ResultCode { get; private set; }

    internal SetupWindow(string folder, bool integrate) : this(folder, integrate, false) { }

    internal SetupWindow(string folder, bool integrate, bool filesOnly, bool restartAfterUpdate = false,
        string restartProfile = null)
    {
        const int contentWidth = LayoutWidth - 2 * SideInset;
        const int actionWidth = 164;
        const int pathWidth = contentWidth - actionWidth - 16;
        const int actionLeft = LayoutWidth - SideInset - actionWidth;
        this.integrate = integrate;
        this.filesOnly = filesOnly;
        this.restartAfterUpdate = restartAfterUpdate;
        this.restartProfile = restartProfile;
        ResultCode = filesOnly || restartAfterUpdate ? 1 : 0;
        Text = "Установка appsis";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        MaximizeBox = false;
        KeyPreview = true;
        ClientSize = new Size(LayoutWidth, BodyHeight + FooterHeight);
        BackColor = Brand.Panel;
        ForeColor = Brand.Text;
        Font = Brand.Font(14, FontStyle.Regular);

        var beta = new InstallerLabel { Text = "Beta", Location = new Point(SideInset, 23),
            Size = new Size(108, 23), ForeColor = Brand.Subtle };
        scene = new MotionScene { Location = new Point((LayoutWidth - MotionScene.LayoutWidth) / 2, 48),
            Size = new Size(MotionScene.LayoutWidth, MotionScene.ProgressHeight) };
        destinationLabel = new InstallerLabel { Text = "Путь установки", Location = new Point(SideInset, FolderRowTop),
            Size = new Size(pathWidth, RowHeight), ForeColor = Brand.Caption };
        destination = new InstallerLabel(16, PathRows) { Text = folder, UseMnemonic = false, AutoEllipsis = true,
            Location = new Point(SideInset, PathRowTop), Size = new Size(pathWidth, RowHeight * PathRows),
            ForeColor = Brand.Subtle };
        select = new FolderAction { Location = new Point(actionLeft, PathRowTop), Size = new Size(actionWidth, RowHeight) };
        shortcut = new ShortcutCheckBox { Text = "Создать ярлык", Checked = true,
            Location = new Point(actionLeft, FolderRowTop), Size = new Size(actionWidth, RowHeight) };
        requiredSpace = new InstallerLabel { Text = "Требуется " + Math.Ceiling(InstallEngine.RequiredInstallBytes() / 1048576d) + " МБ",
            ForeColor = Brand.Subtle, BackColor = Brand.Footer };
        primary = new ChipButton("Начать установку");
        notice = new Label { Location = new Point(SideInset, ReadyNoticeTop), Size = new Size(contentWidth, NoticeHeight), ForeColor = Brand.Pink,
            Text = "", UseCompatibleTextRendering = true };
        footer = new Panel { Dock = DockStyle.Bottom, Height = FooterHeight, BackColor = Brand.Footer };
        footer.Paint += (sender, e) =>
        {
            using (var edge = new Pen(Brand.Divider))
                e.Graphics.DrawLine(edge, 0, 0, footer.ClientSize.Width, 0);
        };
        footer.Controls.AddRange(new Control[] { requiredSpace, primary });
        Controls.AddRange(new Control[] { beta, scene, destinationLabel, destination, shortcut, select, notice, footer });
        SetStage(filesOnly || restartAfterUpdate, false);
        select.Click += (sender, eventArgs) => BrowseFolder();
        primary.Click += (sender, eventArgs) => { if (installedFolder == null) StartInstall(); else OpenApp(); };
        AcceptButton = primary;
        ActiveControl = primary;
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (filesOnly || restartAfterUpdate) BeginInvoke((Action)StartInstall);
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (footer != null && footer.Parent == this) LayoutFooter();
    }

    private void LayoutFooter()
    {
        var size = footer.ClientSize;
        var scale = size.Width / (float)LayoutWidth;
        if (scale <= 0 || size.Height <= 1) return;
        var side = (int)Math.Round(SideInset * scale);
        var center = (1 + size.Height) / 2f;
        primary.Place(primary.Text, size.Width - side, center, scale);
        requiredSpace.Bounds = new Rectangle(side, 1, primary.Left - side - (int)Math.Round(16 * scale), size.Height - 1);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        var dark = 1;
        try { DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int)); } catch (DllNotFoundException) { }
    }

    private void SetStage(bool working, bool complete)
    {
        var scale = scene.Width / (float)MotionScene.LayoutWidth;
        var ready = !filesOnly && !restartAfterUpdate && !working && !complete;
        notice.Top = (int)Math.Round((ready ? ReadyNoticeTop : WorkingNoticeTop) * scale);
        scene.Height = working || complete ? (int)Math.Round(MotionScene.ProgressHeight * scale)
            : Math.Max(1, notice.Top - scene.Top - (int)Math.Round(4 * scale));
        destinationLabel.Visible = select.Visible = destination.Visible = shortcut.Visible = requiredSpace.Visible = ready;
        primary.Visible = !working;
        primary.Text = complete ? "Открыть appsis" : restartAfterUpdate ? "Повторить обновление" : "Начать установку";
        LayoutFooter();
        scene.SetState(working, complete, complete ? 100 : 0, complete ? "Готово" : working ? "Подготовка к установке" : "");
    }

    private void BrowseFolder()
    {
        using (var dialog = new FolderBrowserDialog
        {
            Description = "Выберите диск или папку, где будет создана папка appsis",
            ShowNewFolderButton = true
        })
        {
            string parent = null;
            try { parent = Path.GetDirectoryName(InstallEngine.FullFolder(destination.Text)); }
            catch (IOException) { }
            catch (ArgumentException) { }
            if (Directory.Exists(parent)) dialog.SelectedPath = parent;
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try
            {
                destination.Text = InstallEngine.FullFolder(Path.Combine(dialog.SelectedPath, InstallEngine.AppFolderName));
                notice.Text = "";
            }
            catch (IOException error) { notice.Text = error.Message; }
            catch (ArgumentException error) { notice.Text = error.Message; }
        }
    }

    private async void StartInstall()
    {
        if (cancellation != null) return;
        string folder;
        try { folder = InstallEngine.FullFolder(destination.Text); }
        catch (Exception error) { notice.Text = error.Message; return; }
        cancellation = new CancellationTokenSource();
        notice.Text = "";
        SetStage(true, false);
        var progress = new Progress<KeyValuePair<int, string>>(step =>
        {
            if (cancellation == null || cancellation.IsCancellationRequested) return;
            scene.SetState(true, false, step.Key, step.Value);
        });
        try
        {
            var token = cancellation.Token;
            if (InstallEngine.IsProtectedInstallFolder(folder) && !InstallEngine.IsAdministrator())
                await InstallProtectedFolder(folder);
            else
                await Task.Run(() => InstallEngine.Install(folder, token,
                    (percent, phase) => ((IProgress<KeyValuePair<int, string>>)progress).Report(new KeyValuePair<int, string>(percent, phase)),
                    () =>
                    {
                        lock (transition)
                        {
                            token.ThrowIfCancellationRequested();
                            committing = true;
                        }
                    }));
            installedFolder = folder;
            if (filesOnly)
            {
                ResultCode = 0;
                closeAfterCancel = true;
                return;
            }
            if (integrate)
            {
                try { InstallEngine.Register(folder, !restartAfterUpdate && shortcut.Checked); }
                catch (Exception) { notice.Text = "Приложение установлено. Не удалось создать ярлык или запись Windows."; }
            }
            ResultCode = 0;
            SetStage(false, true);
            if (restartAfterUpdate) BeginInvoke((Action)OpenApp);
        }
        catch (OperationCanceledException)
        {
            if (filesOnly) { ResultCode = 2; closeAfterCancel = true; }
            SetStage(false, false);
            notice.Text = "Установка отменена.";
        }
        catch (Exception error)
        {
            if (filesOnly)
            {
                MessageBox.Show(this, error.Message, "Установка appsis", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                closeAfterCancel = true;
            }
            SetStage(false, false);
            notice.Text = error.Message;
        }
        finally
        {
            lock (transition)
            {
                cancellation.Dispose();
                cancellation = null;
                committing = false;
            }
            if (closeAfterCancel) Close();
        }
    }

    private async Task InstallProtectedFolder(string folder)
    {
        var elevated = new ProcessStartInfo(Application.ExecutablePath, "--install-files \"" + folder + "\"")
        {
            Verb = "runas",
            UseShellExecute = true,
            WorkingDirectory = Environment.SystemDirectory
        };
        Process worker;
        try { worker = Process.Start(elevated); }
        catch (Win32Exception error)
        {
            if (error.NativeErrorCode == 1223) throw new OperationCanceledException();
            throw;
        }
        if (worker == null) throw new IOException("Не удалось открыть установщик с правами администратора.");
        using (worker)
        {
            Hide();
            try { await Task.Run(() => worker.WaitForExit()); }
            finally { Show(); }
            if (worker.ExitCode == 2) throw new OperationCanceledException();
            if (worker.ExitCode != 0) throw new IOException("Не удалось установить appsis в выбранную папку.");
        }
    }

    private void Cancel()
    {
        lock (transition)
        {
            if (cancellation != null)
            {
                if (committing) return;
                cancellation.Cancel();
                notice.Text = "Отмена установки…";
                return;
            }
        }
        Close();
    }

    private void OpenApp()
    {
        try
        {
            var start = new ProcessStartInfo(Path.Combine(installedFolder, InstallEngine.AppExe)) { WorkingDirectory = installedFolder };
            if (!String.IsNullOrEmpty(restartProfile))
            {
                var trimmed = restartProfile.TrimEnd('\\');
                start.Arguments = "--user-data-dir=\"" + trimmed + new String('\\', 2 * (restartProfile.Length - trimmed.Length)) + "\"";
            }
            Process.Start(start);
            Close();
        }
        catch (Exception error) { notice.Text = error.Message; }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (cancellation != null)
        {
            e.Cancel = true;
            lock (transition) { closeAfterCancel = !committing; }
            Cancel();
        }
        base.OnFormClosing(e);
    }

    protected override bool ProcessCmdKey(ref Message message, Keys keyData)
    {
        if (keyData == Keys.Escape) { Cancel(); return true; }
        return base.ProcessCmdKey(ref message, keyData);
    }
}

internal static class Setup
{
    [STAThread]
    private static int Main(string[] arguments)
    {
        if (arguments.Length > 0 && arguments[0] == "--apply-update")
        {
            try
            {
                var options = arguments.Skip(1).Where(argument => argument != "--no-integration").ToArray();
                if (options.Length < 2 || options.Length > 3) throw new ArgumentException("Нет пути или процесса для обновления.");
                var target = InstallEngine.FullFolder(options[0]);
                InstallEngine.ReadManifest(target);
                var originalId = Int32.Parse(options[1]);
                try
                {
                    using (var original = Process.GetProcessById(originalId))
                    {
                        if (!original.WaitForExit(30000)) throw new IOException("Закройте appsis перед обновлением.");
                    }
                }
                catch (ArgumentException) { }
                return RunWindow(target, !arguments.Contains("--no-integration"), false, true, options.Length == 3 ? options[2] : null);
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "Обновление appsis", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }
        }
        if (arguments.Length == 2 && arguments[0] == "--install-files")
        {
            if (!InstallEngine.IsAdministrator()) return 1;
            var protectedFolder = InstallEngine.FullFolder(arguments[1]);
            if (!InstallEngine.IsProtectedInstallFolder(protectedFolder)) return 1;
            return RunWindow(protectedFolder, false, true);
        }
        var folder = InstallEngine.DefaultFolder();
        var integrate = !arguments.Contains("--no-integration");
        var position = Array.IndexOf(arguments, "--directory");
        if (position >= 0 && position + 1 < arguments.Length) folder = arguments[position + 1];
        if (arguments.Contains("--silent"))
        {
            try
            {
                folder = InstallEngine.FullFolder(folder);
                InstallEngine.Install(folder, CancellationToken.None, delegate { }, delegate { });
                if (integrate) InstallEngine.Register(folder, !arguments.Contains("--no-desktop-shortcut"));
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
        }
        return RunWindow(folder, integrate, false);
    }

    private static int RunWindow(string folder, bool integrate, bool filesOnly, bool restartAfterUpdate = false,
        string restartProfile = null)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new SetupWindow(folder, integrate, filesOnly, restartAfterUpdate, restartProfile))
        {
            Application.Run(window);
            return window.ResultCode;
        }
    }
}
