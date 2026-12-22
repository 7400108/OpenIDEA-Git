import { git, checkPath } from './git.mjs'
import { diff } from './read.mjs'

export async function stageHunk(root, data) {
  const {path, staged, patchId, hunk} = data
  checkPath(path)
  if (typeof staged !== 'boolean' || !Number.isSafeInteger(hunk) || hunk < 0 ||
      typeof patchId !== 'string' || !/^[0-9a-f]{64}$/.test(patchId) ||
      'patch' in data || data.hash || data.oldPath) throw new Error('分块操作参数无效')

  // Always regenerate the patch locally. The client can only choose an existing hunk.
  const current = await diff(root, {path, staged})
  if (patchId !== current.patchId) throw new Error('差异已改变或不支持分块，请刷新后重试')
  const patch = current.patch
  const heads = [...patch.matchAll(/\n@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@/g)]
  if (hunk >= heads.length) throw new Error('差异块不存在')
  const chunk = heads[hunk]
  const start = chunk.index + 1
  const end = heads[hunk + 1] ? heads[hunk + 1].index + 1 : patch.length
  let body = patch.slice(start, end)
  // Earlier insertions/deletions are not part of this operation. Rebase both
  // coordinates onto the actual index to avoid matching repeated context elsewhere.
  if (hunk > 0) {
    const line = staged ? chunk[3] : chunk[1]
    body = '@@ -' + line + (chunk[2] || '') + ' +' + line + (chunk[4] || '') + ' @@' + body.slice(chunk[0].length - 1)
  }
  const input = patch.slice(0, heads[0].index + 1) + body
  await git(root, ['-c', 'apply.ignoreWhitespace=no', 'apply', '--cached', '--whitespace=nowarn',
    ...(staged ? ['--reverse'] : []), '-'], {input})
  return {}
}
