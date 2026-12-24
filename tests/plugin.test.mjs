import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { projectLink } from '../plugins/openidea-git/link.mjs'
import { projectReader } from '../plugins/openidea-git/lib/projects.mjs'

const server = fileURLToPath(new URL('../plugins/openidea-git/server.mjs', import.meta.url))

test('真实 MCP 允许暂存、提交、管理贮藏与切换分支，拒绝已移除的操作和旧项目写入', {timeout: 90000}, async t => {
  const tmp = mkdtempSync(join(resolve(tmpdir()), 'openidea-plugin-'))
  assert.equal(dirname(tmp), resolve(tmpdir()))
  const home = join(tmp, 'codex')
  const a = join(tmp, '项目 甲'), b = join(tmp, '项目 乙')
  const file = '草稿.txt'
  mkdirSync(home)
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|pathext|systemroot|comspec|tmp|temp|lang)$/i.test(k))),
    CODEX_HOME: home, HOME: home, USERPROFILE: home,
    GIT_CONFIG_GLOBAL: join(home, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 'test@example.invalid'
  }
  const git = (cwd, ...args) => execFileSync('git', args, {cwd, env, windowsHide: true, encoding: 'utf8'})
  const current = cwd => git(cwd, 'branch', '--show-current').trim()
  const state = value => writeFileSync(join(home, '.codex-global-state.json'), JSON.stringify(value))
  const select = projectId => state({
    'local-projects': {a: {name: '甲', rootPaths: [a]}, second: {name: '乙', rootPaths: [b]}},
    'electron-owner-value:selected-project:test': {type: 'local', projectId}
  })
  const child = spawn(process.execPath, [server], {cwd: dirname(server), env, windowsHide: true})
  const closed = once(child, 'close')
  t.after(async () => {
    child.stdin.end()
    const kill = setTimeout(() => child.kill(), 1500)
    try { await closed } finally {
      clearTimeout(kill)
      rmSync(tmp, {recursive: true, force: true, maxRetries: 3})
    }
  })
  let stderr = '', id = 0
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const replies = createInterface({input: child.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]()
  const send = packet => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...packet}) + '\n')
  async function rpc(method, params = {}) {
    send({method, params, id: ++id})
    const {value, done} = await replies.next()
    assert.equal(done, false, stderr || '插件提前退出')
    const reply = JSON.parse(value)
    assert.equal(reply.jsonrpc, '2.0')
    assert.equal(reply.id, id)
    assert.equal(reply.error, undefined)
    return reply.result
  }
  async function call(name, args, _meta) {
    const result = await rpc('tools/call', {name, arguments: args, _meta})
    if (result.isError) throw new Error(result.content[0].text)
    return result.structuredContent
  }
  const read = (op, args = {}) => call('git_read', {op, ...args})
  for (const root of [a, b]) {
    mkdirSync(root)
    git(root, 'init', '-q', '-b', 'main')
    writeFileSync(join(root, '说明.txt'), '提交的版本\n')
    git(root, 'add', '--', '说明.txt')
    git(root, 'commit', '-q', '-m', root === a ? '初始化甲' : '初始化乙')
    git(root, 'branch', 'codex/切换')
    writeFileSync(join(root, file), '仅在临时仓库内测试\n')
  }
  git(a,'remote','add','origin',b)
  git(a,'update-ref','refs/remotes/origin/功能','HEAD')
  select('a')
  const protocolVersion = '2025-06-18'
  const init = await rpc('initialize', {protocolVersion, capabilities: {}, clientInfo: {name: 'test', version: '1'}})
  assert.equal(init.protocolVersion, protocolVersion)
  assert.equal(init.serverInfo.version,'1.1.0-preview.15')
  assert.ok(init.capabilities.tools && init.capabilities.resources)
  send({method: 'notifications/initialized'})
  const {tools} = await rpc('tools/list')
  const sidebar = tools.find(tool => tool.name === 'git_panel')
  const thread = tools.find(tool => tool.name === 'git_thread_panel')
  const meta = sidebar._meta
  assert.notEqual(sidebar.title, thread.title)
  assert.deepEqual(meta['openai/ui'].entrypoints, [{type:'global'}])
  assert.deepEqual(meta.ui.visibility, ['app'])
  assert.deepEqual(thread._meta['openai/ui'].entrypoints, [{type:'thread'}])
  assert.notEqual(thread._meta.ui.resourceUri, meta.ui.resourceUri)
  for (const name of ['git_read', 'git_action']) {
    assert.deepEqual(tools.find(tool => tool.name === name)._meta.ui.visibility, ['app'])
  }
  assert.deepEqual(tools.find(t=>t.name==='git_read').inputSchema.properties.op.enum,['projects','status','history','detail','diff','source','stashDetail','stashDiff','comparison','revisionText','patchText','repositoryFiles','lineHistory'])
  const actionSchema=tools.find(t=>t.name==='git_action').inputSchema.properties.data.properties
  assert.deepEqual(actionSchema.kind.enum.slice(0,19),['switch','track','stage','unstage','hunk','previewCommit','commit','previewPaths','addPaths','unstagePaths','commitPaths','stashPaths','trackPaths','untrackPaths','apply','pop','drop','fetch','updateBranch'])
  for(const kind of ['deleteBranch','createTag','deleteTag','resetCommit','revertCommit','cherryPick','interactiveRebase','mergeRef','pushBranch','applyFile','logPreference'])assert.ok(actionSchema.kind.enum.includes(kind), kind)
  assert.equal(tools.find(t=>t.name==='git_action').annotations.openWorldHint,true)
  assert.deepEqual(actionSchema.group.enum,['tracked','untracked'])
  assert.equal(actionSchema.filter.type,'string')
  const uri = meta.ui.resourceUri
  assert.equal(uri,'ui://openidea-git/panel-v15.html')
  assert.equal(thread._meta.ui.resourceUri,'ui://openidea-git/thread-v12.html')
  const {contents: [page]} = await rpc('resources/read', {uri})
  assert.equal(page.uri, uri)
  assert.equal(page.mimeType, 'text/html;profile=mcp-app')
  assert.match(page.text, /ui\/initialize/)
  for (const oldUri of [2,3,4,5,6,7,8,9,10,11,12,13,14].map(v=>`ui://openidea-git/panel-v${v}.html`)) {
    const {contents:[restored]} = await rpc('resources/read', {uri:oldUri})
    assert.equal(restored.uri, oldUri)
    assert.equal(restored.text, page.text)
  }
  const {contents:[threadPage]} = await rpc('resources/read', {uri:thread._meta.ui.resourceUri})
  for (const oldUri of [1,2,3,4,5,6,7,8,9,10,11].map(v=>`ui://openidea-git/thread-v${v}.html`)) {
    const {contents:[restoredThread]} = await rpc('resources/read', {uri:oldUri})
    assert.equal(restoredThread.text,threadPage.text)
  }
  assert.match(threadPage.text, /<html data-entry="thread"/)
  assert.doesNotMatch(page.text, /<html data-entry="thread"/)
  assert.equal((await call('git_panel', {})).opened, true)
  assert.equal((await call('git_thread_panel', {})).opened, true)

  const list = await read('projects')
  assert.equal(list.selected, a)
  const threadId='01234567-89ab-cdef-0123-456789abcdef'
  const openThread = id=>call('git_read',{op:'projects',data:{entry:'thread'}},{threadId:id})
  assert.equal((await openThread(threadId)).initialKey,undefined)
  const db=new DatabaseSync(join(home,'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY,cwd TEXT)')
    const insert=db.prepare('INSERT INTO threads VALUES(?,?)')
    insert.run(threadId,process.platform==='win32'?'\\\\?\\'+b:b)
    insert.run('00000000-0000-0000-0000-000000000001',tmp)
  } finally {db.close()}
  const selection=await openThread(threadId)
  assert.equal(selection.initialKey,list.projects.find(p=>p.path===b).key)
  assert.equal(selection.selected,a)
  assert.equal((await openThread('00000000-0000-0000-0000-000000000001')).initialKey,undefined)
  assert.equal((await call('git_read',{op:'projects'},{threadId})).initialKey,undefined)
  assert.equal((await read('projects',{data:{entry:'thread',threadId}})).initialKey,undefined)
  const link = new URL(await projectLink(b, projectReader(home)))
  assert.equal(link.protocol,'codex:')
  assert.equal(link.searchParams.get('path'),'/project/'+list.projects.find(p=>p.path===b).key)
  assert.ok(!link.href.includes(encodeURIComponent(b)))
  const linked = await read('status',{workspace:b,followFrom:a})
  assert.equal(linked.workspace,b)
  await assert.rejects(read('status',{workspace:b}), /项目.*变化/)
  assert.deepEqual(list.projects.map(p => p.path).sort(), [a, b].sort())
  const snapshot=await read('status', {workspace: a})
  const {root, head, branch} = snapshot
  assert.equal(branch, 'main')
  assert.equal(snapshot.changedCount,1)
  assert.equal(snapshot.conflictCount,0)
  assert.deepEqual(snapshot.files,[{path:file,x:'?',y:'?',conflict:false}])
  assert.deepEqual(snapshot.stashes,[])
  assert.deepEqual(snapshot.remotes,['origin'])
  const panel = {workspace: a, root}
  const {commits} = await read('history', panel)
  assert.equal(commits[0].subject, '初始化甲')
  assert.equal(commits[0].hash, head)
  const detail=await read('detail',{...panel,data:{hash:head}})
  const path=detail.files[0].path
  assert.equal(path,'说明.txt')
  assert.match((await read('diff',{...panel,data:{hash:head,path}})).patch,/提交的版本/)
  const source = (path,hash=head) => read('source',{...panel,data:{path,hash}})
  assert.deepEqual(await source(path),{path:realpathSync.native(join(a,path))})
  await assert.rejects(source(file),/不属于所选提交/)
  await assert.rejects(source(path,'HEAD'),/提交 ID/)
  for(const invalid of ['../说明.txt','.git/config','子目录\\.git\\config',join(a,path)])await assert.rejects(source(invalid),/文件路径无效/)
  await assert.rejects(read('source',{...panel,root:b,data:{path,hash:head}}),/工作树.*变化/)
  await assert.rejects(read('diff',{...panel,data:{path:file,hash:'HEAD'}}),/提交 ID/)
  const inspect=(op,data)=>read(op,{...panel,data})
  assert.match((await inspect('diff',{path:file})).patch,/仅在临时仓库内测试/)
  assert.deepEqual(await inspect('source',{path:file}),{path:realpathSync.native(join(a,file))})
  await assert.rejects(inspect('source',{path}),/本地更改/)
  for(const op of ['worktrees','compare','action'])await assert.rejects(read(op,panel),/不支持/)
  const change = (overrides = {}, args={}) => call('git_action', {
    op: 'action', ...panel, ...args, data: {kind:'switch',name:'codex/切换',hash:head,head,branch,...overrides}
  })
  await assert.rejects(change({kind:'fetch',remote:'不存在'}),/远端|远程/)
  await assert.rejects(change({kind:'updateBranch',hash:''}),/提交 ID/)
  for (const kind of ['create','delete','ff','pull','push','shelve','stash']) {
    await assert.rejects(change({kind,paths:[file]}),/不支持/)
  }
  assert.equal(git(a,'diff','--cached','--name-only'),'')
  await assert.rejects(change({hash:''}),/提交 ID/)
  await assert.rejects(change({hash:linked.head}),/变化/)
  await assert.rejects(change({head:linked.head}),/变化/)
  await assert.rejects(change({branch:'已过期'}),/变化/)
  await assert.rejects(change({name:'origin/功能',isRemote:true}),/本地分支/)
  assert.equal(current(a),'main')

  select('second')
  await assert.rejects(read('status',{workspace:b,followFrom:a}), /项目.*变化/)
  await assert.rejects(source(path), /项目.*变化/)
  await assert.rejects(change(), /项目.*变化/)
  await assert.rejects(change({kind:'stage',paths:[file]}), /项目.*变化/)
  assert.equal(git(a,'diff','--cached','--name-only'),'')
  assert.equal(current(a),'main')
  assert.equal(current(b),'main')
  assert.equal((await read('projects')).selected, b)
  assert.notEqual((await read('status', {workspace: b})).head, head)
  await assert.rejects(change({}, {manual: true, root: b}), /工作树.*变化/)
  // 这是甲的有效 Git 子目录，不能仅凭 manual 让它成为一个获准的项目。
  const unknown = join(a, '未登记')
  mkdirSync(unknown)
  await assert.rejects(read('status', {workspace: unknown, manual: true}), /项目/)
  await assert.rejects(change({}, {workspace: unknown, manual: true}), /项目/)
  assert.equal(current(a),'main')
  assert.equal((await read('status', {workspace: a, manual: true})).head, head)
  await change({}, {manual: true})
  assert.equal(current(a),'codex/切换')
  assert.equal(current(b),'main')
  select('a')
  const track={kind:'track',branch:'codex/切换',name:'codex/功能',target:'origin/功能'}
  await assert.rejects(change({...track,hash:linked.head}),/变化/)
  await assert.rejects(change({...track,target:'main'}),/变化/)
  assert.equal(current(a),'codex/切换')
  await change(track)
  assert.equal(current(a),'codex/功能')
  assert.equal(git(a,'rev-parse','--abbrev-ref','@{upstream}').trim(),'origin/功能')
  assert.equal(git(a,'diff','--cached','--name-only'),'')

  writeFileSync(join(a,path),'未提交的修改\n')
  git(a,'stash','push','-q','-u','-m','包含未跟踪文件')
  const [{hash,ref,subject,date}] = (await read('status',panel)).stashes
  assert.equal(ref,'stash@{0}')
  assert.match(subject,/包含未跟踪文件/)
  assert.ok(Number.isFinite(Date.parse(date)))
  const stash = await inspect('stashDetail',{hash})
  assert.deepEqual(stash.files,[{path,status:'M'},{path:file,status:'A',untracked:true}])
  assert.equal(stash.parents[0],head)
  assert.match((await inspect('stashDiff',{hash,path})).patch,/未提交的修改/)
  assert.match((await inspect('stashDiff',{hash,path:file})).patch,/仅在临时仓库内测试/)
  assert.deepEqual(await inspect('source',{hash,path,stash:true}),{path:realpathSync.native(join(a,path))})
  await assert.rejects(inspect('source',{hash,path:file,stash:true}),/找不到此文件/)
  assert.equal(git(a,'status','--porcelain'),'')
  assert.equal(git(a,'rev-parse','refs/stash').trim(),hash)

  const edit=(kind,extra={})=>call('git_action',{op:'action',...panel,data:{kind,head,branch:track.name,...extra}})
  await assert.rejects(edit('apply',{hash,ref:'stash@{8}'}), /变化/)
  for (const invalid of [{ref},{hash},{hash,ref:'refs/stash'}]) {
    await assert.rejects(edit('drop',invalid),/贮藏记录已变化/)
  }
  const untracked={path:'',folder:true,group:'untracked'}
  await assert.rejects(edit('previewPaths',{mode:'addPaths',folder:true,path:''}),/路径无效/)
  await assert.rejects(edit('previewPaths',{mode:'addPaths',...untracked,folder:false}),/路径无效/)
  await assert.rejects(edit('previewPaths',{mode:'addPaths',...untracked,group:'all'}),/分组无效/)
  const scope={folder:true,path:'组件'}
  const previewFolder=()=>edit('previewPaths',{...scope,mode:'commitPaths'})
  await assert.rejects(edit('previewPaths',{...scope,path:'../越界',mode:'commitPaths'}),/路径无效/)
  await assert.rejects(previewFolder(),/没有更改/)
  mkdirSync(join(a,scope.path))
  const nested='组件/文件.js'
  writeFileSync(join(a,nested),'第一次修改\n')
  const tracked={...untracked,group:'tracked'}
  const mark=await edit('previewPaths',{mode:'trackPaths',...untracked})
  await edit('trackPaths',{...untracked,stamp:mark.stamp})
  const trackedNew=async()=>{
    assert.equal(git(a,'diff','--cached','--name-only'),'')
    const file=(await inspect('status')).files.find(f=>f.path===nested)
    assert.equal(file.x+file.y,' A')
    assert.match((await inspect('diff',{path:nested})).patch,/第一次修改/)
    await assert.rejects(edit('previewCommit'),/没有可提交/)
  }
  await trackedNew()
  const revert=await edit('previewPaths',{mode:'untrackPaths',...tracked})
  await edit('untrackPaths',{...tracked,stamp:revert.stamp})
  assert.equal(git(a,'ls-files','--others','-z'),nested+'\0')
  const add=await edit('previewPaths',{mode:'addPaths',...untracked})
  assert.deepEqual(add.files,[nested])
  await assert.rejects(edit('addPaths',{...untracked,stamp:add.stamp,filter:'文件'}),/已变化/)
  await edit('addPaths',{...untracked,stamp:add.stamp})
  assert.equal(git(a,'diff','--cached','--name-only','-z'),nested+'\0')
  const undo=await edit('previewPaths',{mode:'unstagePaths',...tracked})
  assert.deepEqual(undo.files,[nested])
  await edit('unstagePaths',{...tracked,stamp:undo.stamp})
  await trackedNew()
  const folderPreview=await previewFolder()
  assert.deepEqual(folderPreview.files,[nested])
  const confirmed={...scope,stamp:folderPreview.stamp,message:'仅提交该目录'}
  await assert.rejects(edit('stashPaths',confirmed),/已变化/)
  writeFileSync(join(a,nested),'确认时文件内容又有了变化\n')
  await assert.rejects(edit('commitPaths',confirmed),/已变化/)
  assert.equal(git(a,'rev-parse','HEAD').trim(),head)
  assert.equal(git(a,'diff','--cached','--name-only'),'')
  assert.equal(git(a,'rev-parse','refs/stash').trim(),hash)
  const again=await edit('previewPaths',{...scope,mode:'stashPaths'})
  const saved=await edit('stashPaths',{...scope,stamp:again.stamp,message:'保存组件修改'})
  assert.equal(git(a,'rev-parse','refs/stash').trim(),saved.hash)
  // 新贮藏使旧记录从第 0 条移到第 1 条，旧菜单不能再操作第 0 条。
  const stashHashes=()=>git(a,'stash','list','--format=%H').trim().split(/\r?\n/)
  for (const kind of ['pop','drop']) {
    await assert.rejects(edit(kind,{ref,hash}),/贮藏记录已变化/)
  }
  assert.deepEqual(stashHashes(),[saved.hash,hash])
  assert.equal(git(a,'status','--porcelain'),'')
  writeFileSync(join(a,path),'仅用于删除测试\n')
  git(a,'stash','push','-q','-m','待删除的贮藏')
  await edit('drop',{ref:'stash@{0}',hash:git(a,'rev-parse','refs/stash').trim()})
  assert.deepEqual(stashHashes(),[saved.hash,hash])
  assert.equal(git(a,'status','--porcelain'),'')
  await edit('pop',{ref:'stash@{1}',hash})
  assert.deepEqual(stashHashes(),[saved.hash])
  assert.match(git(a,'diff','--',path),/未提交的修改/)
  assert.equal(git(a,'ls-files','--others','-z'),file+'\0')

  writeFileSync(join(a,path),'分块暂存\n')
  writeFileSync(join(a,file),'只提交此文件\n')
  const {patchId}=await inspect('diff',{path})
  await edit('hunk',{path,staged:false,patchId,hunk:0})
  assert.match((await inspect('diff',{path,staged:true})).patch,/分块暂存/)
  const prior=await edit('previewCommit')
  assert.deepEqual(prior.files,[path])
  await edit('unstage',{paths:[path]})
  await edit('stage',{paths:[file]})
  const message='仅提交已核对的暂存文件'
  await assert.rejects(edit('commit',{tree:prior.tree,message}),/暂存区已发生变化/)
  const ready=await edit('previewCommit')
  assert.deepEqual(ready.files,[file])
  await edit('commit',{tree:ready.tree,message})
  assert.equal(git(a,'log','-1','--format=%s').trim(),message)
  assert.equal(git(a,'diff','--name-only','-z','HEAD^','HEAD'),file+'\0')
  assert.equal(git(a,'diff','--name-only','-z'),path+'\0')
  assert.equal(git(a,'rev-parse','refs/stash').trim(),saved.hash)
  await assert.rejects(edit('stage',{paths:[path]}),/变化/)

  state({})
  await call('git_thread_panel', {}, {'x-codex-turn-metadata': {workspaces: {[b]: {}}}})
  assert.equal((await read('projects')).selected, b)
})
