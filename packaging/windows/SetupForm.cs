using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class SetupForm : Form
{
    static readonly Color Green = Color.FromArgb(17, 118, 102);
    static readonly Color Red = Color.FromArgb(176, 45, 48);
    static readonly Color Ink = Color.FromArgb(25, 40, 46);
    static readonly Color Muted = Color.FromArgb(92, 108, 117);
    static readonly Color Line = Color.FromArgb(221, 228, 232);

    readonly Label heading;
    readonly Label summary;
    readonly Label directoryTitle, directoryPath;
    readonly TextBox error;
    readonly ProgressBar progress;
    readonly Button changeMode;
    readonly Button cancel;
    readonly Button primary;
    bool removing, running, finished;

    public SetupForm(string version, string codexHome, bool uninstall)
    {
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(492, 306);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        BackColor = Color.White;
        ForeColor = Ink;
        Font = new Font("Microsoft YaHei UI", 10);
        Text = "OpenIDEA Git 安装程序";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

        Controls.Add(new PictureBox {
            Image = Icon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom,
            Bounds = new Rectangle(26, 23, 44, 44)
        });
        Caption("OpenIDEA Git", 84, 16, 200, 31, 16, Ink, true);
        Caption("Codex 桌面插件  ·  仅当前用户", 85, 47, 300, 22, 9, Muted);
        Caption("v" + version, 282, 22, 183, 25, 9, Muted).TextAlign = ContentAlignment.MiddleRight;
        Controls.Add(new Panel { BackColor = Line, Bounds = new Rectangle(26, 88, 440, 1) });

        heading = Caption("", 25, 104, 442, 29, 12, Ink, true);
        summary = Caption("", 26, 137, 440, 48, 10, Ink);
        summary.TextAlign = ContentAlignment.TopLeft;
        directoryTitle = Caption("Codex 配置目录", 26, 182, 440, 21, 9, Muted);
        directoryPath = Caption(codexHome, 26, 203, 440, 23, 9, Ink);
        directoryPath.AutoEllipsis = true;
        progress = new ProgressBar {
            Bounds = new Rectangle(28, 203, 436, 6), Style = ProgressBarStyle.Marquee, Visible = false
        };
        error = new TextBox {
            Bounds = new Rectangle(27, 139, 440, 90), BorderStyle = BorderStyle.None,
            ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical,
            BackColor = BackColor, ForeColor = Ink, Visible = false
        };
        Controls.AddRange(new Control[] { progress, error });

        changeMode = ActionButton("", 19, 102);
        changeMode.ForeColor = Muted;
        changeMode.TextAlign = ContentAlignment.MiddleLeft;
        changeMode.FlatAppearance.BorderSize = 0;
        cancel = ActionButton("取消", 272, 78);
        primary = ActionButton("", 360, 106);
        primary.ForeColor = Color.White;
        primary.FlatAppearance.BorderSize = 0;
        changeMode.Click += delegate { SetMode(!removing); };
        cancel.Click += delegate { Close(); };
        primary.Click += Start;
        CancelButton = cancel;
        SetMode(uninstall);
        ResumeLayout(true);
    }

    Label Caption(string text, int x, int y, int width, int height, float size, Color color, bool bold = false)
    {
        var label = new Label {
            Text = text, Bounds = new Rectangle(x, y, width, height), UseMnemonic = false,
            TextAlign = ContentAlignment.MiddleLeft, ForeColor = color,
            Font = new Font(Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular)
        };
        Controls.Add(label);
        return label;
    }

    Button ActionButton(string text, int left, int width)
    {
        var button = new Button {
            Text = text, Bounds = new Rectangle(left, 248, width, 36), FlatStyle = FlatStyle.Flat
        };
        button.FlatAppearance.BorderColor = Line;
        Controls.Add(button);
        return button;
    }

    void SetMode(bool uninstall)
    {
        removing = uninstall;
        heading.Text = uninstall ? "要卸载 OpenIDEA Git 吗？" : "安装 Git 面板";
        heading.ForeColor = uninstall ? Red : Ink;
        summary.Text = uninstall
            ? "仅移除插件，项目文件、提交历史和贮藏都会保留。"
            : "在 Codex 侧栏管理更改、贮藏和分支，查看日志与差异。";
        directoryTitle.Visible = directoryPath.Visible = summary.Visible = true;
        error.Visible = false;
        changeMode.Text = uninstall ? "返回安装" : "卸载插件";
        primary.Text = uninstall ? "确认卸载" : "安装";
        primary.BackColor = uninstall ? Red : Green;
        ActiveControl = uninstall ? cancel : primary;
        AcceptButton = uninstall ? cancel : primary;
    }

    async void Start(object sender, EventArgs e)
    {
        if (finished) { Close(); return; }
        if (running) return;
        running = true;
        changeMode.Enabled = primary.Enabled = cancel.Enabled = false;
        directoryTitle.Visible = directoryPath.Visible = error.Visible = false;
        progress.Visible = summary.Visible = true;
        string action = removing ? "卸载" : "安装";
        heading.Text = "正在" + action + "…";
        summary.Text = "";
        IProgress<string> report = new Progress<string>(text => summary.Text = text);
        try {
            await Task.Run(() => Installer.Run(removing, report.Report));
            heading.Text = action + "完成";
            heading.ForeColor = Green;
            summary.Text = removing
                ? "请从系统托盘完全退出 Codex，再重新打开。"
                : "请从系统托盘完全退出 Codex，再重新打开。\r\n选择项目后，点击左侧的 Git 即可使用。";
            finished = true;
            changeMode.Visible = cancel.Visible = false;
            directoryTitle.Visible = directoryPath.Visible = true;
            primary.Text = "完成";
            primary.BackColor = Green;
            AcceptButton = CancelButton = primary;
        } catch (Exception ex) {
            heading.Text = action + "未完成";
            heading.ForeColor = Red;
            summary.Visible = false;
            error.Text = ex.Message.Replace("\r\n", "\n").Replace("\n", "\r\n");
            error.Visible = true;
            primary.Text = "重试" + action;
        } finally {
            running = false;
            progress.Visible = false;
            changeMode.Enabled = primary.Enabled = cancel.Enabled = true;
            ActiveControl = removing && !finished ? cancel : primary;
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (running && e.CloseReason == CloseReason.UserClosing) e.Cancel = true;
        base.OnFormClosing(e);
    }
}
