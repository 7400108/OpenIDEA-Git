#requires -Version 5.1
param([Parameter(Mandatory)][string]$Installer, [switch]$MinimalPath)

$ErrorActionPreference = 'Stop'
$Installer = (Get-Item -LiteralPath $Installer).FullName
$codex = (Get-Command codex.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$codex) {
    $codex = (Get-ChildItem -Path "$env:LOCALAPPDATA\OpenAI\Codex\bin\*\codex.exe" -File |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
if (!$codex) { throw '未找到 Codex CLI' }
$version = '1.1.0-preview.15'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$parent = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
$testRoot = Join-Path $parent ('Git 试装 ' + [guid]::NewGuid().ToString('N'))
$profileDir = Join-Path $testRoot '新用户\.codex'
$repo = Join-Path $testRoot '示例 项目'
$config = Join-Path $profileDir 'config.toml'
$state = Join-Path $profileDir '.codex-global-state.json'

function Read-CodexJson {
    $json = & $codex @args
    if ($LASTEXITCODE) { throw "Codex CLI 调用失败 $args" }
    ($json -join [Environment]::NewLine) | ConvertFrom-Json
}

function Get-GitPanelServer {
    (Read-CodexJson mcp list --json) | Where-Object name -eq 'openidea_git'
}

function Invoke-TestSetup([string]$Mode) {
    if ($env:CODEX_HOME -ne $profileDir) { throw '测试配置未隔离' }
    $originalPath = $env:Path
    try {
        if ($MinimalPath) { $env:Path = "$env:WINDIR\System32;$env:WINDIR" }
        $process = Start-Process -FilePath $Installer -ArgumentList $Mode -WorkingDirectory $testRoot -WindowStyle Hidden -Wait -PassThru
    } finally { $env:Path = $originalPath }
    if ($process.ExitCode -ne 0) { throw "安装程序失败 $Mode (exit $($process.ExitCode))" }
    if ([IO.File]::ReadAllText($config) -notmatch 'model_reasoning_effort\s*=\s*"high"' -or
        [IO.File]::ReadAllText($state) -ne $selection) { throw '安装程序改动了无关配置或项目记录' }
}

function Test-GitPanel {
    $plugins = (Read-CodexJson plugin list --marketplace openidea-local --json).installed
    $installed = @($plugins | Where-Object pluginId -eq 'openidea-git@openidea-local')
    if ($installed.Count -ne 1 -or !$installed[0].enabled -or $installed[0].version -ne $version) {
        throw '插件未正确安装或启用'
    }
    $servers = @(Get-GitPanelServer)
    if ($servers.Count -ne 1 -or !$servers[0].enabled) { throw 'Git 面板服务未正确启用' }
    $transport = $servers[0].transport
    $entry = [IO.Path]::GetFullPath($transport.args[-1])
    if ($transport.command -ne 'node' -or [IO.Path]::GetDirectoryName($entry) -ne $transport.cwd -or
        !$entry.StartsWith($profileDir + '\',[StringComparison]::OrdinalIgnoreCase) -or
        !(Test-Path -LiteralPath $entry -PathType Leaf)) { throw '服务入口未指向独立配置下的实际文件' }

    # 所有查询相互独立。服务可异步返回，按请求编号匹配结果。
    $requests = @(
        @{id=1; method='initialize'; params=@{protocolVersion='2025-06-18';capabilities=@{};clientInfo=@{name='installer-test';version='1'}}}
        @{method='notifications/initialized'}
        @{id=2; method='tools/list'}
        @{id=3; method='resources/read'; params=@{uri='ui://openidea-git/panel-v15.html'}}
        @{id=4; method='tools/call'; params=@{name='git_read';arguments=@{op='projects'}}}
        @{id=5; method='tools/call'; params=@{name='git_read';arguments=@{op='status';workspace=$repo}}}
    ) | ForEach-Object { $_.jsonrpc='2.0'; $_ | ConvertTo-Json -Depth 8 -Compress }
    $results = @{}
    $savedPath = $env:Path
    Push-Location -LiteralPath $transport.cwd
    try {
        # 只用插件登记的搜索路径，桌面端可能没有继承终端环境。
        if (!$transport.env.PATH) { throw '插件没有登记 Node 和 Git 搜索路径' }
        $env:Path = $transport.env.PATH
        foreach ($exe in @('node.exe','git.exe')) {
            $resolved = (Get-Command $exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
            if (!(Test-Path -LiteralPath $resolved -PathType Leaf) -or
                ($env:Path -split ';') -notcontains [IO.Path]::GetDirectoryName($resolved)) {
                throw "服务搜索路径不能定位 $exe"
            }
        }
        $arguments = @($transport.args)
        $responses = $requests | & $transport.command @arguments
        if ($LASTEXITCODE) { throw '无法启动已安装的 MCP 服务' }
        foreach ($line in $responses) {
            $reply = $line | ConvertFrom-Json
            if ($reply.error -or $reply.result.isError) { throw "面板请求 $($reply.id) 失败" }
            $results[[int]$reply.id] = $reply.result
        }
    } finally {
        $env:Path = $savedPath
        Pop-Location
    }
    $sidebar = $results[2].tools | Where-Object name -eq 'git_panel'
    $page = $results[3].contents[0]
    if ($results[1].serverInfo.version -ne $version -or $sidebar._meta.'openai/ui'.entrypoints[0].type -ne 'global' -or
        $sidebar._meta.ui.resourceUri -ne $page.uri -or $page.mimeType -ne 'text/html;profile=mcp-app' -or
        $page.text -notmatch '本地更改' -or $page.text -notmatch '弹出并保留' -or $page.text -notmatch '日志') {
        throw '中文侧栏资源检查失败'
    }
    $status = $results[5].structuredContent
    if ($results[4].structuredContent.selected -ne $repo -or $status.workspace -ne $repo -or
        $status.branch -ne 'main' -or $status.changedCount -ne 1 -or $status.files[0].path -ne '中文 新文件.txt') {
        throw '未正确识别当前项目或文件状态'
    }
}

$savedEncoding = [Console]::OutputEncoding
$envBackup = @{}
foreach ($key in @('CODEX_HOME','GIT_CONFIG_NOSYSTEM','GIT_CONFIG_GLOBAL','GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR')) {
    $envBackup[$key] = [Environment]::GetEnvironmentVariable($key)
}
$null = New-Item -ItemType Directory -Path $testRoot
Push-Location -LiteralPath $testRoot
try {
    [Console]::OutputEncoding = $OutputEncoding = $utf8
    $null = New-Item -ItemType Directory -Path $profileDir,$repo
    foreach ($key in $envBackup.Keys) { [Environment]::SetEnvironmentVariable($key,$null) }
    $env:CODEX_HOME = $profileDir
    $env:GIT_CONFIG_NOSYSTEM = '1'
    $env:GIT_CONFIG_GLOBAL = Join-Path $testRoot 'empty.gitconfig'
    & git.exe -C $repo init -q -b main
    if ($LASTEXITCODE) { throw '无法创建测试仓库' }
    [IO.File]::WriteAllText((Join-Path $repo '中文 新文件.txt'),'临时工作内容',$utf8)
    $selection = @{
        'selected-project'=@{type='local';projectId='test'}
        'local-projects'=@{test=@{name='示例项目';rootPaths=@($repo)}}
    } | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText($state,$selection,$utf8)
    [IO.File]::WriteAllText($config,'model_reasoning_effort = "high"',$utf8)
    if (Get-GitPanelServer) { throw '初始配置中已有插件，停止测试' }
    foreach ($step in @('首次安装','重复安装')) {
        Invoke-TestSetup '/quiet'
        Test-GitPanel
        Write-Output "$step、中文侧栏和项目状态通过"
    }
    Invoke-TestSetup '/quiet /uninstall'
    $sources = (Read-CodexJson plugin marketplace list --json).marketplaces
    if ((Get-GitPanelServer) -or ($sources | Where-Object name -eq 'openidea-local') -or
        (Test-Path -LiteralPath (Join-Path $profileDir 'local-marketplaces\openidea-git')) -or
        [IO.File]::ReadAllText($config).Contains('openidea-git@openidea-local')) { throw '卸载后仍有插件注册' }
    Write-Output '卸载和无关设置保留检查通过'
} finally {
    Pop-Location
    foreach ($key in $envBackup.Keys) { [Environment]::SetEnvironmentVariable($key,$envBackup[$key]) }
    [Console]::OutputEncoding = $savedEncoding
    $created = Get-Item -LiteralPath $testRoot
    if ($created.FullName -ne $testRoot -or $created.Parent.FullName -ne $parent -or
        ($created.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '临时目录异常，未执行清理' }
    Remove-Item -LiteralPath $created.FullName -Recurse -Force
}
