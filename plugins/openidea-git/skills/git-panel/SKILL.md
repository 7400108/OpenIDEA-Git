---
name: git-panel
description: 在 Codex 内打开 OpenIDEA Git 中文面板。用于提交、贮藏或回滚文件，查看日志和差异，管理分支、标签及远程仓库，合并、变基、拣选、重置、回退提交或按 F4 打开项目文件。普通命令行 Git 任务无需启动面板。
---

用户要求打开当前目录或指定仓库的面板时，在目标目录运行 `node "<本技能目录>/../../link.mjs"`，将本技能目录替换为 SKILL.md 所在绝对路径。用系统的 Codex 链接处理器打开输出的 codex:// 链接（Windows 用 Start-Process -FilePath，macOS 用 open，Linux 用 xdg-open）。这样可直接使用全局 Git 入口，不依赖旧会话中是否注册了此插件。不要启动网页服务、创建临时网址或运行常驻程序。

默认优先使用侧栏的 Git 全局入口。用户明确要求在会话内打开时可以使用 openidea_git 的 git_thread_panel 工具并传空对象。若会话报 unknown MCP server 或未能显示 Git，使用上面的全局入口。项目链接只会选择已登记的本地项目。未匹配到项目时，告知用户可在 Codex 选择对应目录，再通过全局入口打开。面板底部显示实际工作树路径。

只打开面板。除非用户明确要求，不代替用户暂存、提交、切换分支、拉取或推送。
