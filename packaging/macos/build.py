"""Build the Finder installer with Python 3.7+ from any working directory."""

import hashlib
import json
import re
import stat
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
PLUGIN = "plugins/openidea-git/"
MAC = "packaging/macos/"
SHARED = (".agents/plugins/marketplace.json", "README.md", "OPENIDEA-COMPARISON.md")
PLUGIN_PATH = re.compile(r"(?:\.codex-plugin/)?(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")


def check_path(path):
    info = path.lstat()
    attrs = getattr(info, "st_file_attributes", 0)
    if stat.S_ISLNK(info.st_mode) or (attrs and attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError("Refusing linked path: " + str(path))
    return info


def read(relative):
    path = ROOT
    for part in relative.split("/"):
        path = path / part
        info = check_path(path)
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Not a regular file: " + relative)
    return path.read_bytes()


def contents():
    names = read("packaging/plugin-files.txt").decode("utf-8-sig").splitlines()
    files = {name: read(name) for name in SHARED}
    seen = set()
    for name in names:
        if not PLUGIN_PATH.fullmatch(name) or name.lower() in seen:
            raise ValueError("Invalid or duplicate plugin file: " + name)
        seen.add(name.lower())
        files[PLUGIN + name] = read(PLUGIN + name)
    version = json.loads(files[PLUGIN + "plugin.json"])["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(-[0-9a-z.-]+)?", version):
        raise ValueError("Invalid plugin version")

    entries = {}
    for name in ("Install.command", "Uninstall.command"):
        script = read(MAC + name).replace(b"\r\n", b"\n")
        if not script.startswith(b"#!") or b"\r" in script:
            raise ValueError("Invalid macOS script: " + name)
        entries[name] = script
    entries["安装说明.txt"] = read(MAC + "安装说明.txt")
    entries[".installer/install.mjs"] = read(MAC + "install.mjs")
    entries.update((".installer/payload/" + name, data) for name, data in files.items())
    return "OpenIDEA-Git-" + version + "-macOS", entries


def main():
    folder, entries = contents()
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    check_path(dist)
    archive = dist / (folder + ".zip")
    checksum = dist / (archive.name + ".sha256")
    for path in (archive, checksum):
        if path.exists() or path.is_symlink():
            check_path(path)
    with tempfile.TemporaryDirectory(dir=str(dist)) as temp:
        output = Path(temp) / archive.name
        with zipfile.ZipFile(output, "w") as bundle:
            for name, data in entries.items():
                # Fixed timestamps and Unix mode bits, even when building on Windows.
                entry = zipfile.ZipInfo(folder + "/" + name, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                mode = 0o755 if name in ("Install.command", "Uninstall.command") else 0o644
                entry.external_attr = (stat.S_IFREG | mode) << 16
                bundle.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        stamp = Path(temp) / checksum.name
        stamp.write_bytes((digest + "  " + archive.name + "\n").encode("ascii"))
        output.replace(archive)
        stamp.replace(checksum)
    print(digest + "  " + str(archive))


if __name__ == "__main__":
    main()
