// A separate owned tool window keeps the sprite's saved coordinates and alpha hit area intact.
export const petCardsSource = String.raw`
        sealed class ActivityPanel : Form {
            readonly Button badge = new Button();
            readonly FlowLayoutPanel list = new FlowLayoutPanel();
            readonly Font bodyFont = new Font("Microsoft YaHei UI", 9.5f);
            readonly Font titleFont = new Font("Microsoft YaHei UI", 10f, System.Drawing.FontStyle.Bold);
            readonly Font commandFont = new Font("Consolas", 9.5f);
            readonly ToolTip tips = new ToolTip();
            readonly PetWindow pet;
            string[][] cards = new string[0][];
            bool expanded, hot;
            int scaleDpi;
            System.Drawing.Color surface, ink, muted, accent, outline;
            static readonly System.Drawing.Color keyColor = System.Drawing.Color.Fuchsia;

            public ActivityPanel(PetWindow owner) {
                pet = owner;
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                AutoScaleMode = AutoScaleMode.None;
                StartPosition = FormStartPosition.Manual;
                Text = "CodexBun 会话动态";
                BackColor = TransparencyKey = keyColor;
                list.BackColor = keyColor;
                list.WrapContents = false;
                list.FlowDirection = System.Windows.Forms.FlowDirection.TopDown;
                list.AutoScroll = true;
                Controls.Add(list);
                Controls.Add(badge);
                StyleButton(badge);
                badge.Paint += delegate(object sender, PaintEventArgs e) {
                    if (!expanded) return;
                    var center = new PointF(badge.Width / 2f, badge.Height / 2f);
                    float unit = scaleDpi / 96f;
                    e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    using (var pen = new System.Drawing.Pen(badge.ForeColor, 1.7f * unit)) {
                        pen.StartCap = pen.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                        pen.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
                        e.Graphics.DrawLines(pen, new[] {
                            new PointF(center.X - 5 * unit, center.Y + 2 * unit),
                            new PointF(center.X, center.Y - 3 * unit),
                            new PointF(center.X + 5 * unit, center.Y + 2 * unit)
                        });
                    }
                };
                badge.MouseEnter += delegate { hot = true; PaintBadge(); };
                badge.MouseLeave += delegate { hot = false; PaintBadge(); };
                badge.Click += delegate { Toggle(); };
            }
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override CreateParams CreateParams {
                get { var p = base.CreateParams; p.ExStyle |= 0x80 | 0x8000000; return p; }
            }
            static void StyleButton(Button b) {
                b.FlatStyle = FlatStyle.Flat;
                b.FlatAppearance.BorderSize = 0;
                b.UseVisualStyleBackColor = false;
                b.Cursor = Cursors.Hand;
                b.AutoEllipsis = true;
            }
            static System.Drawing.Drawing2D.GraphicsPath Pill(float x, float y, float width, float height) {
                var path = new System.Drawing.Drawing2D.GraphicsPath();
                float d = Math.Min(width,height);
                path.AddArc(x,y,d,d,180,90);
                path.AddArc(x+width-d,y,d,d,270,90);
                path.AddArc(x+width-d,y+height-d,d,d,0,90);
                path.AddArc(x,y+height-d,d,d,90,90);
                path.CloseFigure();
                return path;
            }
            static void Rounded(Control control) {
                using (var path = Pill(0,0,control.Width,control.Height)) {
                    var old = control.Region;
                    control.Region = new Region(path);
                    if (old != null) old.Dispose();
                }
            }
            int S(int n) { return PetWindow.Scale(n,(uint)scaleDpi); }
            void Colors() {
                bool light = WindowsLightTheme();
                bool contrast = SystemInformation.HighContrast;
                surface = contrast ? SystemColors.Window : light ? System.Drawing.Color.FromArgb(244,244,244) : System.Drawing.Color.FromArgb(31,31,31);
                ink = contrast ? SystemColors.WindowText : light ? System.Drawing.Color.FromArgb(32,32,32) : System.Drawing.Color.FromArgb(223,223,223);
                muted = contrast ? ink : light ? System.Drawing.Color.DimGray : System.Drawing.Color.FromArgb(156,156,156);
                outline = contrast ? ink : light ? System.Drawing.Color.FromArgb(200,200,200) : System.Drawing.Color.FromArgb(74,74,74);
                accent = contrast ? SystemColors.Highlight : System.Drawing.Color.FromArgb(12,181,97);
            }
            static string DecodeText(string text) { return Encoding.UTF8.GetString(Convert.FromBase64String(text)); }
            public void UpdateCards(string[] fields) {
                var rows = new System.Collections.Generic.List<string[]>();
                for (int i=2; i<fields.Length; i++) {
                    if (fields[i].Length == 0) continue;
                    var f = fields[i].Split(',');
                    if (f.Length >= 4) rows.Add(new[] { f[0], f[1], DecodeText(f[2]), DecodeText(f[3]), f.Length > 4 ? f[4] : "status" });
                }
                bool sameRows = rows.Count == cards.Length && rows.Count > 0;
                for (int i = 0; sameRows && i < rows.Count; i++) sameRows = rows[i][0] == cards[i][0];
                bool badgeChanged = rows.Count == 1 && cards.Length == 1 && rows[0][1] != cards[0][1];
                if (cards.Length == 0 && rows.Exists(card => card[1] == "working" || card[1] == "review"))
                    expanded = true;
                cards = rows.ToArray();
                if (sameRows && Visible) {
                    if (expanded) {
                        for (int i = 0; i < cards.Length; i++) {
                            var row = (Button)list.Controls[i];
                            string[] old = (string[])row.Tag;
                            var data = cards[i];
                            if (old[1] != data[1] || old[2] != data[2] || old[3] != data[3] || old[4] != data[4])
                                UpdateRow(row,data);
                        }
                    }
                    if (!expanded && badgeChanged) PaintBadge();
                    return;
                }
                if (cards.Length == 0) { expanded = false; hot = false; Hide(); return; }
                LayoutCards();
            }
            public void Reposition() {
                if (!Visible || !pet.Visible) return;
                if (scaleDpi != (int)GetDpiForWindow(pet.Handle)) { LayoutCards(); return; }
                PlacePanel();
            }
            void PlacePanel() {
                var area = Screen.FromHandle(pet.Handle).WorkingArea;
                int half = badge.Width / 2;
                var bounds = pet.SpriteBounds();
                int clearance = S(5);
                int center = bounds.Left + (bounds.Width * 7) / 10;
                int badgeTop = bounds.Bottom + clearance;
                if (badgeTop + badge.Height > area.Bottom) {
                    // Keep the badge beside the pet when there is no space underneath.
                    center = bounds.Right + clearance + half;
                    if (center + half > area.Right) center = bounds.Left - clearance - half;
                    badgeTop = Math.Max(area.Top, Math.Min(bounds.Bottom,area.Bottom) - badge.Height);
                }
                center = Math.Max(area.Left + half, Math.Min(center, area.Right - half));
                int gap = S(16);
                bool below = !expanded || badgeTop + badge.Height + gap + list.Height <= area.Bottom;
                int listTop = below ? badgeTop + badge.Height + gap : Math.Max(area.Top, bounds.Top - gap - list.Height);
                int top = expanded ? Math.Min(badgeTop, listTop) : badgeTop;
                int bottom = expanded ? Math.Max(badgeTop + badge.Height, listTop + list.Height) : badgeTop + badge.Height;
                int width = expanded ? list.Width : badge.Width;
                int left = Math.Max(area.Left, Math.Min(center - width/2, area.Right - width));
                SetBounds(left,top,width,bottom-top);
                badge.Location = new Point(center-left-half,badgeTop-top);
                list.Top = listTop-top;
            }
            public void Toggle() { if (cards.Length > 0) { expanded = !expanded; LayoutCards(); } }
            void PaintBadge() {
                if (cards.Length == 0 || scaleDpi == 0) return;
                bool compact = !expanded && !hot && cards.Length == 1 && cards[0][1] == "working";
                badge.BackColor = expanded ? surface : accent;
                badge.ForeColor = expanded ? ink : SystemInformation.HighContrast ? SystemColors.HighlightText : System.Drawing.Color.Black;
                badge.Text = expanded || compact ? "" : cards.Length.ToString();
                badge.AccessibleName = expanded ? "收起会话动态" : "展开会话动态，" + cards.Length + " 个会话";
                tips.SetToolTip(badge,badge.AccessibleName);
                if (compact) {
                    int diameter = S(9);
                    var old = badge.Region;
                    using (var path = new System.Drawing.Drawing2D.GraphicsPath()) {
                        path.AddEllipse((badge.Width-diameter)/2, (badge.Height-diameter)/2, diameter, diameter);
                        badge.Region = new Region(path);
                    }
                    if (old != null) old.Dispose();
                } else Rounded(badge);
            }
            void DrawCompletionIcon(Graphics graphics, Rectangle bounds) {
                var saved = graphics.Save();
                try {
                    graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    using (var brush = new SolidBrush(accent)) graphics.FillEllipse(brush,bounds);
                    graphics.TranslateTransform(bounds.X, bounds.Y);
                    graphics.ScaleTransform(bounds.Width / 16f, bounds.Height / 16f);
                    var color = SystemInformation.HighContrast ? SystemColors.HighlightText : System.Drawing.Color.Black;
                    using (var pen = new System.Drawing.Pen(color, 2.1f)) {
                        pen.StartCap = pen.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                        pen.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
                        graphics.DrawLines(pen, new[] { new PointF(3.1f,8.2f), new PointF(6.6f,11.7f), new PointF(12.9f,4.3f) });
                    }
                } finally { graphics.Restore(saved); }
            }
            void UpdateRow(Button row, string[] data) {
                row.Tag = data;
                row.AccessibleName = data[2] + "，" + data[3];
                tips.SetToolTip(row,row.AccessibleName);
                row.Invalidate();
            }
            static string LiveTail(Graphics g, string text, Font font, int width, TextFormatFlags flags) {
                var size = new System.Drawing.Size(int.MaxValue,int.MaxValue);
                if (TextRenderer.MeasureText(g,text,font,size,flags).Width <= width) return text;
                var starts = System.Globalization.StringInfo.ParseCombiningCharacters(text);
                int lo = 0, hi = starts.Length;
                while (lo < hi) {
                    int mid = lo + (hi-lo)/2;
                    if (TextRenderer.MeasureText(g,"…" + text.Substring(starts[mid]),font,size,flags).Width > width) lo = mid+1;
                    else hi = mid;
                }
                return lo == starts.Length ? "…" : "…" + text.Substring(starts[lo]);
            }
            void LayoutCards() {
                if (!pet.Visible || cards.Length == 0) return;
                scaleDpi=(int)GetDpiForWindow(pet.Handle);
                Colors();
                var area=Screen.FromHandle(pet.Handle).WorkingArea;
                int width=Math.Min(S(330),area.Width);
                badge.Size=new System.Drawing.Size(S(24),S(24));
                PaintBadge();
                list.SuspendLayout();
                while(list.Controls.Count > 0) list.Controls[0].Dispose();
                list.Visible = expanded;
                int cardHeight=S(56), gap=S(8);
                int contentHeight=cards.Length*cardHeight+(cards.Length-1)*gap;
                var bounds = pet.SpriteBounds();
                int room=Math.Max(area.Bottom-bounds.Bottom,bounds.Top-area.Top)-badge.Height-S(16);
                int height=expanded ? Math.Min(contentHeight,Math.Max(cardHeight,Math.Min(room,S(220)))) : 0;
                list.Size=new System.Drawing.Size(width,height);
                int rowWidth=width-(height < contentHeight ? SystemInformation.VerticalScrollBarWidth : 0);
                if (expanded) foreach (var card in cards) {
                    var row = new Button { Size = new System.Drawing.Size(rowWidth,cardHeight), Margin=new Padding(0,list.Controls.Count == 0 ? 0 : gap,0,0), BackColor=surface, ForeColor=ink, Font=bodyFont };
                    StyleButton(row);
                    UpdateRow(row,card);
                    row.Click += delegate { expanded=false; LayoutCards(); Console.WriteLine("open "+card[0]); };
                    row.MouseUp += delegate(object sender, MouseEventArgs e) {
                        if (e.Button != MouseButtons.Right || !row.ClientRectangle.Contains(e.Location)) return;
                        string key = ((string[])row.Tag)[0];
                        var mute = new ToolStripMenuItem("静音此会话的桌宠通知");
                        mute.Click += delegate { Console.WriteLine("mute "+key); };
                        pet.ShowMenu(row, e.Location, mute);
                    };
                    row.Paint += delegate(object sender, PaintEventArgs e) {
                        var data = (string[])row.Tag;
                        float stroke = scaleDpi / 96f;
                        using (var border = Pill(stroke/2,stroke/2,row.ClientSize.Width-stroke,row.ClientSize.Height-stroke))
                        using (var pen = new System.Drawing.Pen(outline,stroke)) {
                            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                            e.Graphics.DrawPath(pen,border);
                        }
                        int inset = S(16), textLeft = inset;
                        if (data[1] == "completed") {
                            int size = S(19);
                            var icon = new Rectangle(inset, (row.ClientSize.Height - size) / 2, size, size);
                            DrawCompletionIcon(e.Graphics, icon);
                            textLeft = icon.Right + S(9);
                        }
                        int textWidth = Math.Max(1, row.ClientSize.Width - inset - textLeft);
                        int titleHeight = S(18), detailHeight = S(17);
                        int textTop = (row.ClientSize.Height - titleHeight - detailHeight) / 2;
                        var titleBounds = new Rectangle(textLeft, textTop, textWidth, titleHeight);
                        var detailBounds = new Rectangle(textLeft, titleBounds.Bottom, textWidth, detailHeight);
                        var flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine |
                            TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter;
                        TextRenderer.DrawText(e.Graphics,data[2],titleFont,titleBounds,ink,flags);
                        Font font = data[4] == "command" ? commandFont : bodyFont;
                        string detail = data[1] == "working" && (data[4] == "command" || data[4] == "reply")
                            ? LiveTail(e.Graphics,data[3],font,detailBounds.Width,flags) : data[3];
                        TextRenderer.DrawText(e.Graphics,detail,font,detailBounds,muted,flags);
                    };
                    Rounded(row);
                    list.Controls.Add(row);
                }
                list.ResumeLayout();
                PlacePanel();
                if (!Visible) Show(pet);
            }
            protected override void Dispose(bool disposing) { if (disposing) { tips.Dispose(); commandFont.Dispose(); titleFont.Dispose(); bodyFont.Dispose(); } base.Dispose(disposing); }
        }
`;
