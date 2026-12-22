import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// git.mjs 在加载时读取环境。只允许本地文件协议，隔离机器上的 Git 配置和身份。
const tmp = mkdtempSync(join(resolve(tmpdir()), 'openidea-actions-'))
assert.equal(dirname(tmp), resolve(tmpdir()))
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
const initialEnv = process.env
after(() => { process.env = initialEnv })
process.env = {
  ...Object.fromEntries(Object.entries(initialEnv).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_CONFIG_GLOBAL: join(tmp, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
  GIT_AUTHOR_NAME: 'Tester', GIT_COMMITTER_NAME: 'Tester',
  GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
const { git } = await import('../plugins/openidea-git/lib/git.mjs')
const { status } = await import('../plugins/openidea-git/lib/read.mjs')
const { action, compare } = await import('../plugins/openidea-git/lib/actions.mjs')

async function repo() {
  const root = mkdtempSync(join(tmp, 'repo-'))
  const run = (...args) => git(root, args)
  await run('init', '-q', '-b', 'main')
  const act = async (kind, data = {}) => {
    const { head, branch } = await status(root)
    return action(root, { kind, head, branch, ...data })
  }
  return { root, run, act }
}

test('首次提交和暂存只操作选中的字面路径，拒绝越界、过期 HEAD 和已变更的暂存区', async () => {
  const { root, run, act } = await repo()
  const file = '--文件 [1].txt', other = '--文件 1.txt'
  writeFileSync(join(root, file), '已选中\n')
  writeFileSync(join(root, other), '未选中\n')
  const paths = [file]
  for (const bad of ['../outside', '.git/config', join(root, file)]) {
    await assert.rejects(act('stage', { paths: [bad] }))
  }
  await act('stage', { paths })
  assert.equal(await run('ls-files', '-z'), file + '\0')
  await act('unstage', { paths })
  assert.equal(await run('ls-files', '-z'), file + '\0')
  assert.equal(await run('diff', '--cached', '--name-only'), '')
  assert.equal(await run('status', '--porcelain','-z','--',file), ' A '+file+'\0')
  await act('stage', { paths })
  const tree = (await run('write-tree')).trim()
  const message = '新增选中的文件'
  await run('add', '--', other)
  await assert.rejects(act('commit', { tree, message }))
  await act('unstage', { paths: [other] })
  writeFileSync(join(root, file), '暂存后又做了修改\n')
  await act('commit', { tree, message })
  assert.equal((await run('log', '-1', '--format=%s')).trim(), message)
  assert.equal(await run('ls-tree', '-z', '--name-only', 'HEAD'), file + '\0')
  assert.equal(await run('show', 'HEAD:' + file), '已选中\n')
  assert.equal(readFileSync(join(root, file), 'utf8'), '暂存后又做了修改\n')
  await assert.rejects(act('stage', { paths: [other], head: '' }))
  assert.equal(await run('diff', '--cached', '--name-only'), '')
})

test('单个新增文件取消暂存保留版本控制，已删除的新增文件保留暂存内容',async()=>{
  const {root,run,act}=await repo()
  await run('commit','--allow-empty','-qm','初始化新文件测试')
  const file='文件.txt', paths=[file]
  writeFileSync(join(root,file),'新增内容')
  await act('stage',{paths})
  await act('unstage',{paths})
  assert.equal(await run('status','--porcelain','-z'),' A '+file+'\0')
  assert.equal(readFileSync(join(root,file),'utf8'),'新增内容')
  await act('stage',{paths})
  unlinkSync(join(root,file))
  await assert.rejects(act('unstage',{paths}),/核对暂存内容/)
  assert.equal(await run('show',':'+file),'新增内容')
})

test('创建与切换分支，储藏含未跟踪文件的改动，按哈希校验后应用并保留储藏', async () => {
  const { root, run, act } = await repo()
  await run('commit', '--allow-empty', '-m', '初始化分支')
  await act('create', { name: 'codex/test' })
  assert.equal((await status(root)).branch, 'codex/test')
  const file = join(root, '草稿.txt')
  writeFileSync(file, '未提交的内容')
  await act('stash', { message: '暂停编辑', includeUntracked: true })
  const { files, stashes } = await status(root)
  assert.equal(files.length, 0)
  const [{ ref, hash }] = stashes
  await act('switch', { name: 'main' })
  assert.equal((await status(root)).branch, 'main')
  await assert.rejects(act('apply', { ref, hash: (await run('rev-parse', 'HEAD')).trim() }))
  await act('apply', { ref, hash })
  assert.equal(readFileSync(file, 'utf8'), '未提交的内容')
  assert.equal((await status(root)).stashes[0].hash, hash)
})

async function stashPair() {
  const { root, run } = await repo()
  const write = (path, value) => writeFileSync(join(root, path), value)
  const read = path => readFileSync(join(root, path), 'utf8')
  write('a', '原版甲\n')
  write('b', '原版乙\n')
  await run('add', '--', 'a', 'b')
  await run('commit', '-qm', '初始化贮藏测试')
  const head = (await run('rev-parse', 'HEAD')).trim()
  async function save(path, text) {
    write(path, text)
    await run('stash', 'push', '-qm', '保存' + path)
    return (await run('rev-parse', 'refs/stash')).trim()
  }
  const first = await save('a', '更改甲\n')
  const second = await save('b', '更改乙\n')
  const perform = (kind, ref, hash) => action(root, { kind, head, branch: 'main', ref, hash })
  return { root, run, write, read, perform, first, second }
}

test('贮藏序号变化后三个操作均拒绝旧选择，删除非顶部记录不影响暂存区和工作区', async () => {
  const { run, write, read, perform, first, second } = await stashPair()
  for (const kind of ['apply', 'pop', 'drop']) {
    await assert.rejects(perform(kind, 'stash@{0}', first), /贮藏记录已变化/)
  }
  await assert.rejects(perform('drop', 'refs/stash@{0}', second), /贮藏记录已变化/)
  await assert.rejects(perform('drop', 'stash@{0}'), /贮藏记录已变化/)
  assert.equal(await run('status', '--porcelain'), '')
  assert.equal(await run('stash', 'list', '--format=%H'), second + '\n' + first + '\n')
  write('a', '暂存版')
  await run('add', '--', 'a')
  write('a', '工作版')
  write('c', '未跟踪')
  await perform('drop', 'stash@{1}', first)
  assert.equal(await run('stash', 'list', '--format=%H'), second + '\n')
  assert.equal(await run('show', ':a'), '暂存版')
  assert.equal(read('a'), '工作版')
  assert.equal(read('c'), '未跟踪')
})

test('弹出指定贮藏只删除已成功应用的记录，冲突时保留记录和实际错误', async () => {
  const { root, run, write, read, perform, first, second } = await stashPair()
  await perform('pop', 'stash@{1}', first)
  assert.equal(read('a'), '更改甲\n')
  assert.equal(read('b'), '原版乙\n')
  assert.equal(await run('stash', 'list', '--format=%H'), second + '\n')
  write('b', '分支上的冲突改动\n')
  await run('commit', '-qm', '制造贮藏冲突', '--', 'b')
  const head = (await run('rev-parse', 'HEAD')).trim()
  const entry = {head, branch:'main', ref:'stash@{0}', hash:second}
  await assert.rejects(action(root, {kind:'pop', ...entry}), /记录已保留[\s\S]*CONFLICT/)
  assert.match(await run('ls-files', '--unmerged'), /\tb\n/)
  await assert.rejects(action(root, {kind:'drop', ...entry}), /解决冲突/)
  assert.equal(await run('stash', 'list', '--format=%H'), second + '\n')
})

test('弹出过程中贮藏序号发生变化，保留原记录和新增记录', async () => {
  const { run, write, read, perform, first, second } = await stashPair()
  // 在 Git 写入工作文件时模拟另一个进程新增贮藏，避免用定时器猜测操作时机。
  write('.gitattributes', 'b filter=shiftstash\n')
  await run('config', 'filter.shiftstash.smudge', 'git update-ref refs/stash ' + first + ' && cat')
  await assert.rejects(perform('pop', 'stash@{0}', second), /贮藏已应用.*请勿重复应用[\s\S]+记录已变化/)
  assert.equal(read('b'), '更改乙\n')
  assert.equal(await run('stash', 'list', '--format=%H'), first + '\n' + second + '\n' + first + '\n')
})

test('弹出后删除失败提示已应用并保留 Git 原因', async () => {
  const { root, run, read, perform, first, second } = await stashPair()
  const lock = join(root, '.git', 'refs', 'stash.lock')
  writeFileSync(lock, '', { flag:'wx' })
  try {
    await assert.rejects(perform('pop', 'stash@{0}', second), /贮藏已应用.*请勿重复应用[\s\S]+lock/)
  } finally {
    unlinkSync(lock)
  }
  assert.equal(read('b'), '更改乙\n')
  assert.equal(await run('stash', 'list', '--format=%H'), second + '\n' + first + '\n')
})

test('向临时裸库推送和快进拉取，分叉时不强推也不自动合并', async () => {
  const { run, act } = await repo()
  const bare = join(tmp, 'remote.git'), peer = join(tmp, 'peer')
  const remote = 'origin'
  await run('init', '--bare', '-b', 'main', bare)
  await run('remote', 'add', remote, bare)
  await run('commit', '--allow-empty', '-m', '初始化远端')
  assert.equal((await act('previewPush', { remote })).total, 1)
  await act('push', { remote })
  assert.equal((await act('previewPush', { remote })).total, 0)
  await run('clone', '-q', bare, peer)
  async function advance(message) {
    await git(peer, ['commit', '--allow-empty', '-m', message])
    await git(peer, ['push', 'origin', 'main'])
    return git(peer, ['rev-parse', 'HEAD'])
  }
  const first = await advance('同步新提交')
  await act('fetch', { remote })
  await act('track', { name: 'codex/local', target: 'origin/main', hash: first.trim() })
  assert.equal((await run('rev-parse', '--abbrev-ref', '@{u}')).trim(), 'origin/main')
  await act('switch', { name: 'main' })
  await act('pull', { remote })
  assert.equal(await run('rev-parse', 'HEAD'), first)
  const second = await advance('远端独立提交')
  await run('commit', '--allow-empty', '-m', '本地独立提交')
  const local = await run('rev-parse', 'HEAD')
  await assert.rejects(act('pull', { remote }))
  await assert.rejects(act('push', { remote }))
  assert.equal(await run('rev-parse', 'HEAD'), local)
  assert.equal(await git(bare, ['rev-parse', 'HEAD']), second)
})

test('分支比较、快进合并、受保护的本地分支删除', async () => {
  const { root, run, act } = await repo()
  await run('commit', '--allow-empty', '-m', '建立主分支')
  await act('create', { name: 'codex/feature' })
  await run('commit', '--allow-empty', '-m', '完成功能')
  const target = { name: 'codex/feature', hash: (await run('rev-parse', 'HEAD')).trim() }
  await act('switch', { name: 'main' })
  const {left, right} = await compare(root, target)
  assert.deepEqual([left,right], [0,1])
  await assert.rejects(act('delete', target))
  await act('ff', target)
  assert.equal((await status(root)).head, target.hash)
  await act('delete', target)
  assert.deepEqual((await status(root)).branches.map(b=>b.name), ['main'])
})
