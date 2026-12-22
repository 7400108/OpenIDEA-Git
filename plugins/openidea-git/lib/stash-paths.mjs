import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkHash, checkPath, git } from './git.mjs'

const pathInput = ['--pathspec-from-file=-', '--pathspec-file-nul']
const stdin = paths => paths.join('\0') + '\0'
const changed = '所选更改已变化，请刷新后重新确认'

// A path-limited stash push still records the entire index as parent 2. Build
// Git's normal stash trees in private indexes so no other staged path leaks in.
export async function stashPaths(root, {head, paths, message}) {
  if (!head) throw new Error('仓库尚无提交，无法贮藏')
  checkHash(head)
  if (!Array.isArray(paths) || !paths.length) throw new Error('请选择要贮藏的文件')
  if (typeof message !== 'string' || !message.trim() || message.includes('\0')) throw new Error('请填写贮藏说明')
  const selected = new Set(paths.map(checkPath))
  const run = (args, opts) => git(root, args, opts)
  const tree = async indexFile => (await run(['write-tree'], {indexFile})).trim()
  const commit = async (id, parents, label) => (await run([
    'commit-tree', id, ...parents.flatMap(p => ['-p', p]), '-F', '-'
  ], {input:label+'\n'})).trim()
  const [changes, branch] = await Promise.all([
    run(['status', '--porcelain=v1', '--no-renames', '-uall', '-z']),
    run(['branch', '--show-current'])
  ])
  const tracked = [], staged = [], fresh = []
  for (const entry of changes.split('\0')) {
    const path = entry.slice(3)
    if (!selected.has(path)) continue
    if (entry.startsWith('?? ')) fresh.push(path)
    else {
      tracked.push(path)
      if (entry[0] !== ' ') staged.push(path)
    }
  }
  if (selected.size !== tracked.length + fresh.length) throw new Error(changed)
  const dir = await mkdtemp(join(tmpdir(), 'openidea-stash-'))
  const workIndex = join(dir, 'tracked'), newIndex = join(dir, 'untracked')
  async function snapshot(indexFile, files) {
    if (files.length) await run(['update-index', '--add', '--remove', '-z', '--stdin'], {indexFile, input:stdin(files)})
    return tree(indexFile)
  }
  try {
    const before = await tree()
    await run(['read-tree',head], {indexFile:workIndex})
    if (staged.length) await run(['restore','--source='+before,'--staged',...pathInput],
      {indexFile:workIndex,input:stdin(staged)})
    const base = branch.trim() || head.slice(0,8)
    const parents = [head, await commit(await tree(workIndex), [head], '暂存区 · '+base)]
    const work = await snapshot(workIndex, tracked)
    let untracked
    if (fresh.length) {
      await run(['read-tree','--empty'], {indexFile:newIndex})
      untracked = await snapshot(newIndex, fresh)
      parents.push(await commit(untracked, [], '未跟踪文件 · '+base))
    }
    const label = 'On '+base+': '+message.trim()
    const hash = await commit(work, parents, label)
    // No checkout or index update until the saved version matches the selection.
    if (await snapshot(workIndex, tracked) !== work ||
        (fresh.length && await snapshot(newIndex, fresh) !== untracked) ||
        await tree() !== before || (await run(['rev-parse','HEAD'])).trim() !== head) throw new Error(changed)
    await run(['stash','store','-m',label,hash])
    try {
      const restore = ['restore','--source='+head,'--staged','--worktree',...pathInput]
      if (tracked.length) await run(restore, {input:stdin(tracked)})
      // These files are tracked only in newIndex. Git removes just the exact
      // saved paths, without a directory-wide clean or an intermediate git add.
      if (fresh.length) await run(restore, {indexFile:newIndex,input:stdin(fresh)})
    } catch (error) {
      throw new Error('已保存贮藏 '+hash.slice(0,8)+'，但未能完整还原所选路径，请刷新检查。'+error.message)
    }
    return {hash}
  } finally {
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
}
