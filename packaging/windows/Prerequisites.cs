using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Microsoft.Win32;

internal static class Prerequisites
{
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Runtime = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
        @".cache\codex-runtimes\codex-primary-runtime\dependencies");

    // Ignore empty and relative PATH entries, including the unpack / download directory.
    static IEnumerable<string> OnPath(string file)
    {
        foreach (string part in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            string dir = Environment.ExpandEnvironmentVariables(part.Trim().Trim('"'));
            if (Regex.IsMatch(dir, @"^[a-zA-Z]:[\\/]") && dir.IndexOfAny(Path.GetInvalidPathChars()) < 0)
                yield return Path.Combine(dir, file);
        }
    }

    // Both the Electron app and CLI are named Codex.exe. Only probe console executables.
    static bool ConsoleProgram(string path)
    {
        using (var reader = new BinaryReader(File.OpenRead(path)))
        {
            if (reader.ReadUInt16() != 0x5A4D) return false;
            reader.BaseStream.Position = 0x3C;
            reader.BaseStream.Position = reader.ReadUInt32();
            if (reader.ReadUInt32() != 0x4550) return false;
            reader.BaseStream.Seek(20 + 68, SeekOrigin.Current); // COFF header, optional header up to Subsystem
            return reader.ReadUInt16() == 3; // IMAGE_SUBSYSTEM_WINDOWS_CUI
        }
    }

    static string Find(IEnumerable<string> candidates, Func<string, bool> supports, string message)
    {
        foreach (string path in candidates.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                if (Regex.IsMatch(path, @"^[a-zA-Z]:[\\/]") && File.Exists(path) && ConsoleProgram(path) && supports(path))
                    return Path.GetFullPath(path);
            }
            catch (Exception) { /* A broken or inaccessible installation must not hide a working one. */ }
        }
        throw new InvalidOperationException(message);
    }

    static string StoreCli()
    {
        try
        {
            using (var packages = Registry.CurrentUser.OpenSubKey(
                @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages"))
            {
                if (packages == null) return "";
                foreach (string id in packages.GetSubKeyNames().Where(s => s.StartsWith("OpenAI.Codex_", StringComparison.OrdinalIgnoreCase)))
                using (var app = packages.OpenSubKey(id))
                {
                    string root = app == null ? null : app.GetValue("PackageRootFolder") as string;
                    if (!String.IsNullOrEmpty(root)) return Path.Combine(root, @"app\resources\codex.exe");
                }
            }
        }
        catch (Exception) { /* Store registration is optional. */ }
        return "";
    }

    static IEnumerable<string> CodexCandidates()
    {
        string bin = Path.Combine(Local, @"OpenAI\Codex\bin");
        string[] versions = {};
        try { if (Directory.Exists(bin)) versions = Directory.GetDirectories(bin); }
        catch (Exception) { /* Continue with PATH and Store locations. */ }
        foreach (string dir in versions.OrderByDescending(Directory.GetLastWriteTimeUtc))
            yield return Path.Combine(dir, "codex.exe");
        yield return Path.Combine(bin, "codex.exe");
        foreach (string path in OnPath("codex.exe")) yield return path;
        yield return StoreCli();
        yield return Path.Combine(Local, @"Programs\Codex\resources\codex.exe");
        yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Codex\resources\codex.exe");

        // npm's codex.cmd is a wrapper. Locate the native CLI directly, without launching a shell.
        var npm = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"npm\codex.cmd");
        foreach (string shim in OnPath("codex.cmd").Concat(new[] {npm}).Where(File.Exists))
        {
            string package = Path.Combine(Path.GetDirectoryName(shim), @"node_modules\@openai\codex");
            foreach (string arch in new[] {"x64", "arm64"})
            {
                string platform = (arch == "x64" ? "x86_64" : "aarch64") + "-pc-windows-msvc";
                string native = Path.Combine(package, @"node_modules\@openai\codex-win32-" + arch);
                foreach (string root in new[] {native, package})
                {
                    yield return Path.Combine(root, "vendor", platform, @"bin\codex.exe");
                    yield return Path.Combine(root, "vendor", platform, @"codex\codex.exe");
                }
            }
        }
    }

    public static string FindCodex()
    {
        return Find(CodexCandidates(), path => Installer.Exec(path, "plugin", "marketplace", "--help")
            .Contains("plugin marketplace"), "未找到支持插件市场的 Codex 命令行。请更新 Codex 桌面版，至少启动一次后再试。");
    }

    public static string FindNode()
    {
        var candidates = new[] { Path.Combine(Runtime, @"node\bin\node.exe") }.Concat(OnPath("node.exe"))
            .Concat(new[] { @"%ProgramFiles%\nodejs\node.exe", @"%LOCALAPPDATA%\Programs\nodejs\node.exe" }.Select(Environment.ExpandEnvironmentVariables));
        return Find(candidates, path => {
            Version version;
            return Version.TryParse(Installer.Exec(path, "--version").Trim().TrimStart('v'), out version)
                && version >= new Version(22, 13);
        }, "未找到可用的 Node.js。请安装 Node.js 22.13 或更高版本后重试。");
    }

    public static string FindGit()
    {
        var candidates = OnPath("git.exe").Concat(new[] {
            @"%ProgramFiles%\Git\cmd\git.exe", @"%LOCALAPPDATA%\Programs\Git\cmd\git.exe",
            Path.Combine(Runtime, @"native\git\cmd\git.exe")
        }.Select(Environment.ExpandEnvironmentVariables));
        return Find(candidates, path => Installer.Exec(path, "--version").StartsWith("git version "),
            "未找到可用的 Git。请安装 Git for Windows 后重试。");
    }
}
