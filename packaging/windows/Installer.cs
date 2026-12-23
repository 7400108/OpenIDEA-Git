using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("OpenIDEA Git 安装程序")]
[assembly: AssemblyProduct("OpenIDEA Git for Codex")]
[assembly: AssemblyVersion("1.1.0.11")]
[assembly: AssemblyInformationalVersion("1.1.0-preview.11")]

internal static class Installer
{
    const string Market = "openidea-local";
    const string Plugin = "openidea-git";
    const string Id = Plugin + "@" + Market;
    const string Marker = ".openidea-git-setup";
    const string Manifest = "plugins/openidea-git/plugin.json";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
    static string home, cli, version, log;

    [STAThread]
    public static int Main(string[] args)
    {
        bool quiet = false, uninstall = false;
        try
        {
            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i].ToLowerInvariant())
                {
                    case "/quiet": quiet = true; break;
                    case "/uninstall": uninstall = true; break;
                    case "/log": log = Path.GetFullPath(args[++i]); break;
                    default: throw new ArgumentException("不支持的安装选项。");
                }
            }
            home = Environment.GetEnvironmentVariable("CODEX_HOME");
            if (String.IsNullOrWhiteSpace(home))
                home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codex");
            if (home.Length < 4 || !Char.IsLetter(home[0]) || home[1] != ':' || (home[2] != '\\' && home[2] != '/'))
                throw new InvalidOperationException("请将 CODEX_HOME 设置为本机绝对路径。");
            home = Path.GetFullPath(home);
            using (var archive = Payload())
            using (var reader = new StreamReader(archive.GetEntry(Manifest).Open(), Utf8))
                version = Json.Deserialize<PluginRecord>(reader.ReadToEnd()).version;
            if (quiet) Run(uninstall, Log);
            else
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupForm(version, home, uninstall));
            }
            return 0;
        }
        catch (Exception ex)
        {
            if (!quiet) MessageBox.Show(ex.Message, "OpenIDEA Git", MessageBoxButtons.OK, MessageBoxIcon.Error);
            if (log != null) try { Log(ex.Message); } catch (IOException) { }
            return 1;
        }
    }

    static void Log(string message)
    {
        if (log != null) File.AppendAllText(log, message + Environment.NewLine, Utf8);
    }

    static ZipArchive Payload()
    {
        return new ZipArchive(Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"), ZipArchiveMode.Read);
    }

    // Always use the target profile as the CLI working directory. The folder
    // containing the downloaded installer may have unrelated project settings.
    internal static string Exec(string exe, params string[] args)
    {
        var start = new ProcessStartInfo {
            FileName = exe, WorkingDirectory = home, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Utf8, StandardErrorEncoding = Utf8,
            Arguments = String.Join(" ", args.Select(s => "\"" + s.Replace("\"", "\\\"") + "\""))
        };
        start.EnvironmentVariables["CODEX_HOME"] = home;
        using (var process = Process.Start(start))
        {
            process.StandardInput.Close();
            var output = process.StandardOutput.ReadToEndAsync();
            var error = process.StandardError.ReadToEndAsync();
            if (!process.WaitForExit(45000))
            {
                process.Kill();
                throw new TimeoutException(Path.GetFileName(exe) + " 响应超时，请关闭正在运行的安装任务后重试。");
            }
            if (process.ExitCode != 0)
            {
                string reason = error.Result.Trim().Split('\n').Last().Trim();
                if (reason.Length > 350) reason = reason.Substring(0, 350);
                throw new InvalidOperationException(Path.GetFileName(exe) + " 操作失败（" + process.ExitCode + "）\n" + reason);
            }
            return output.Result;
        }
    }

    class SourceList { public Source[] marketplaces { get; set; } }
    class Source { public string name { get; set; } public string root { get; set; } }
    class PluginList { public PluginRecord[] installed { get; set; } }
    class PluginRecord
    {
        public string pluginId { get; set; }
        public string version { get; set; }
        public string installedPath { get; set; }
        public bool enabled { get; set; }
    }
    class Server { public string name { get; set; } public bool enabled { get; set; } public Transport transport { get; set; } }
    class Transport { public string command { get; set; } public string[] args { get; set; } public string cwd { get; set; } }

    static PluginRecord Installed()
    {
        var plugins = Json.Deserialize<PluginList>(Exec(cli, "plugin", "list", "--marketplace", Market, "--json"));
        return plugins.installed.SingleOrDefault(p => p.pluginId == Id);
    }

    static bool Same(string a, string b)
    {
        return !String.IsNullOrEmpty(a) && !String.IsNullOrEmpty(b)
            && String.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
    }

    static void Activate()
    {
        var added = Json.Deserialize<PluginRecord>(Exec(cli, "plugin", "add", Id, "--json"));
        var current = Installed();
        if (added.pluginId != Id || current == null || !current.enabled || current.version != added.version)
            throw new InvalidOperationException("插件未启用，请检查 Codex 的插件设置。");
        // Check the actual stdio registration, not just the marketplace listing.
        var servers = Json.Deserialize<Server[]>(Exec(cli, "mcp", "list", "--json"));
        var server = servers.SingleOrDefault(s => s.name == "openidea_git" && s.enabled);
        var transport = server == null ? null : server.transport;
        if (transport == null || transport.command != "node" || !Same(transport.cwd, added.installedPath)
            || transport.args == null || transport.args.Length != 1
            || !Same(transport.args[0], Path.Combine(added.installedPath, "server.mjs")) || !File.Exists(transport.args[0]))
            throw new InvalidOperationException("Codex 未加载 Git 面板入口。请更新 Codex，并检查是否已有同名的 openidea_git 配置。");
    }

    static void Prepare(string folder, string node, string git)
    {
        using (var archive = Payload()) archive.ExtractToDirectory(folder);
        // Codex accepts a bare node command. Give only the plugin process the
        // target machine's paths, including runtimes outside the system PATH.
        var path = String.Join(";", new[] {
            Path.GetDirectoryName(node), Path.GetDirectoryName(git),
            Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine),
            Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User)
        }.Where(s => !String.IsNullOrWhiteSpace(s)));
        var manifest = Path.Combine(folder, "plugins", Plugin, "mcp.json");
        var mcp = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(manifest));
        var servers = (Dictionary<string, object>)mcp["mcpServers"];
        var server = (Dictionary<string, object>)servers["openidea_git"];
        server["env"] = new { PATH = path };
        File.WriteAllText(manifest, Json.Serialize(mcp), Utf8);
        File.WriteAllText(Path.Combine(folder, Marker), Id, Utf8);
    }

    static void CheckManagedFolder(string target)
    {
        // Never replace a user's checkout or recursively erase extra content.
        var known = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { Path.Combine(target, Marker) };
        using (var archive = Payload())
            foreach (var file in archive.Entries)
            {
                string item = Path.GetFullPath(Path.Combine(target, file.FullName));
                while (!String.IsNullOrEmpty(item) && !Same(item, target) && known.Add(item))
                    item = Path.GetDirectoryName(item);
            }
        var pending = new Stack<string>();
        pending.Push(target);
        while (pending.Count > 0)
        {
            string item = pending.Pop();
            var attrs = File.GetAttributes(item);
            if ((attrs & FileAttributes.ReparsePoint) != 0 || (item != target && !known.Contains(item)))
                throw new InvalidOperationException("插件目录含其他文件或链接。已保留原内容，请核对后重试。\n" + item);
            if ((attrs & FileAttributes.Directory) != 0)
                foreach (string child in Directory.GetFileSystemEntries(item)) pending.Push(child);
        }
        if (!File.Exists(Path.Combine(target, Marker)) || File.ReadAllText(Path.Combine(target, Marker)) != Id)
            throw new InvalidOperationException("安装目录已被占用，已保留原内容。\n" + target);
    }

    public static void Run(bool uninstall, Action<string> progress)
    {
        using (var mutex = new Mutex(false, @"Local\OpenIDEA-Git-Installer"))
        {
            try
            {
                if (!mutex.WaitOne(0)) throw new InvalidOperationException("安装程序已在运行，请稍后重试。");
            }
            catch (AbandonedMutexException) { }
            try { Configure(uninstall, progress); }
            finally { mutex.ReleaseMutex(); }
        }
    }

    static void Configure(bool uninstall, Action<string> progress)
    {
        progress("正在检查 Codex 和安装位置…");
        Directory.CreateDirectory(home);
        cli = Prerequisites.FindCodex();
        string parent = Path.Combine(home, "local-marketplaces");
        string target = Path.Combine(parent, Plugin);
        var list = Json.Deserialize<SourceList>(Exec(cli, "plugin", "marketplace", "list", "--json"));
        var existing = list.marketplaces.SingleOrDefault(m => m.name == Market);
        if (existing != null && !Same(existing.root, target))
            throw new InvalidOperationException("此电脑已从其他位置注册 openidea-local。原有插件和目录已保留。\n" + existing.root);
        bool owned = Directory.Exists(target);
        if (owned) CheckManagedFolder(target);

        var previous = existing == null ? null : Installed();
        if (uninstall)
        {
            progress("正在从 Codex 移除 OpenIDEA Git…");
            if (previous != null) Exec(cli, "plugin", "remove", Id, "--json");
            if (existing != null) Exec(cli, "plugin", "marketplace", "remove", Market, "--json");
            if (owned) Directory.Delete(target, true);
            return;
        }
        progress("正在查找 Node.js 和 Git…");
        string node = Prerequisites.FindNode(), git = Prerequisites.FindGit();
        Directory.CreateDirectory(parent);
        string stage = Path.Combine(parent, Path.GetRandomFileName());
        string backup = Path.Combine(parent, Path.GetRandomFileName());
        bool moved = false, added = false;
        try
        {
            Prepare(stage, node, git);
            progress("正在注册本地插件源…");
            if (owned) Directory.Move(target, backup);
            Directory.Move(stage, target);
            moved = true;
            if (existing == null)
            {
                Exec(cli, "plugin", "marketplace", "add", target, "--json");
                added = true;
            }
            progress("正在安装并检查 Git 面板入口…");
            Activate();
        }
        catch (Exception error)
        {
            try
            {
                if (moved && previous == null && (added || existing != null) && Installed() != null)
                    Exec(cli, "plugin", "remove", Id, "--json");
                if (added) Exec(cli, "plugin", "marketplace", "remove", Market, "--json");
                if (moved) Directory.Delete(target, true);
                if (Directory.Exists(backup)) Directory.Move(backup, target);
                if (moved && previous != null && owned) Activate();
            }
            catch (Exception restore)
            {
                throw new InvalidOperationException(error.Message + "\n还原时遇到问题，请检查 Codex 插件列表。\n" + restore.Message);
            }
            throw;
        }
        finally
        {
            if (Directory.Exists(stage)) Directory.Delete(stage, true);
        }
        if (owned) Directory.Delete(backup, true);
    }
}
