import { copyFile, lstat, open, rename, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkHash, checkPath, git } from './git.mjs'

// git commit --only preserves the staged state of all other files, but requires
// new files to be in the index first. Register them on a locked copy so a
// rejected commit (including a failed hook) cannot alter the user's selection.
export async function commitPaths(root, {head, paths, message}) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('请选择要提交的文件')
  if (typeof message !== 'string' || !message.trim() || message.length > 20000 || message.includes('\0')) {
    throw new Error('请填写有效的提交说明')
  }
  if (head !== '') checkHash(head)
  const selected = [...new Set(paths.map(checkPath))]
  const input = selected.join('\0') + '\0'
  // Resolve the worktree's own index, including linked worktrees with a .git file.
  const index = resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'])).trimEnd())
  const indexFile = index + '.lock'
  const run = (args, options) => git(root, args, {indexFile, ...options})
  const lock = await open(indexFile, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('暂存区已锁定，请等其他 Git 操作完成后重试')
    throw error
  })
  let installed = false
  try {
    await lock.close()
    const info = await lstat(index).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!info) await run(['read-tree', '--empty'])
    else if (info.isFile()) await copyFile(index, indexFile)
    else throw new Error('暂存区路径不是普通文件')

    await run(['update-index', '--add', '--remove', '-z', '--stdin'], {input})
    const changes = await run(['diff', '--cached', '--name-only', '--no-renames', '-z', '--'])
    const changed = new Set(changes.split('\0'))
    // An added-then-deleted file, for example, exists only in the real index.
    // Never replace those staged bytes with an absent or unchanged worktree file.
    const missing = selected.find(path => !changed.has(path))
    if (missing) throw new Error('工作区没有可提交的差异，请先核对暂存内容：' + missing)
    const current = await run(['rev-parse', '--verify', '--quiet', 'HEAD'], {allow:[0, 1]})
    if (head !== current.trim()) throw new Error('当前提交已变化，请刷新后重试')

    await run(['commit', '--only', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'], {input})
    try {
      await rename(indexFile, index)
      installed = true
    } catch {
      throw new Error('提交已创建，但暂存区未能同步。请刷新并核对暂存内容，避免重复提交。')
    }
    return {hash: (await git(root, ['rev-parse', 'HEAD'])).trim()}
  } finally {
    if (!installed) await rm(indexFile, {force:true})
  }
}
