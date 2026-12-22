import { git, checkPath, checkHash } from './git.mjs'
import { status, checkWorkFile } from './read.mjs'
import { stageHunk } from './hunks.mjs'
import { pathActions, selectedAction } from './selection.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const stale = '仓库已发生变化，请刷新后重试'
function requireState(ok, message = stale) {
  if (!ok) throw new Error(message)
}
const validName = name => typeof name === 'string' && name.length > 0 && !name.startsWith('-') && !name.includes('\0')
const messageOk = s => typeof s === 'string' && s.trim() && s.length <= 20000 && !s.includes('\0')

function existingBranch(s, d) {
  const row = s.branches.find(b => b.name === d.name && b.remote === !!d.isRemote)
  requireState(row && validName(row.name) && (!d.hash || row.hash === d.hash))
  return row
}

export async function compare(root, d) {
  const s = await status(root)
  const row = existingBranch(s, d)
  const range = checkHash(s.head) + '...' + checkHash(row.hash)
  const [counts, stat, log] = await Promise.all([
    git(root, ['rev-list', '--left-right', '--count', range, '--']),
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '--stat=88,52,50', s.head, row.hash, '--']),
    git(root, ['log', '--no-show-signature', '--left-right', '--format=%m %h %s', '-40', range, '--'])
  ])
  const [left, right] = counts.trim().split(/\s+/).map(Number)
  return {left, right, stat, log}
}

export async function action(root, d) {
  const run = (args, opts) => git(root, args, opts)
  const s = await status(root)
  requireState(s.head === d.head && s.branch === d.branch)
  const conflicts = s.files.some(f => f.conflict)
  const {kind, name, remote, message} = d
  if (kind === 'stage' || kind === 'unstage') {
    requireState(Array.isArray(d.paths) && d.paths.length, '请选择文件')
    const files = new Map(s.files.map(f => [f.path, f]))
    const stage = kind === 'stage'
    const paths = new Set()
    for (const path of d.paths) {
      const f = files.get(checkPath(path))
      requireState(f && (stage ? f.y !== ' ' || f.conflict : !f.conflict && ![' ', '?'].includes(f.x)))
      requireState(!f.conflict || d.resolve === true, '请先检查冲突是否已解决')
      if (stage) await checkWorkFile(root, path)
      else if (f.x === 'A') requireState(await checkWorkFile(root, path), '新增文件已从磁盘删除，请先核对暂存内容')
      paths.add(path)
      if ((stage ? f.y : f.x) === 'R') paths.add(checkPath(f.oldPath))
    }
    await run([...(stage ? ['add', '-A'] : ['reset', '-q', '-N']), '--pathspec-from-file=-', '--pathspec-file-nul'],
      {input: [...paths].join('\0') + '\0'})
    return {}
  }
  requireState(!s.operation && !conflicts, '请在仓库中完成当前 Git 操作并解决冲突后继续')
  if (kind === 'previewPaths' || pathActions.includes(kind)) return selectedAction(root,s,d)
  if (kind === 'hunk') return stageHunk(root,d)
  if (kind === 'previewCommit' || kind === 'commit') {
    const files = s.files.filter(f => ![' ', '?'].includes(f.x)).map(f => f.path)
    requireState(files.length, '暂存区没有可提交的文件')
    const tree = (await run(['write-tree'])).trim()
    if (kind === 'previewCommit') return {tree, files}
    requireState(tree === d.tree, '暂存区已发生变化，请重新确认')
    requireState(messageOk(message), '请填写提交说明')
    await run(['commit', '-F', '-'], {input: message})
    return {}
  }
  if (kind === 'create' || kind === 'track') {
    requireState(validName(name) && name !== 'HEAD', '分支名无效')
    await run(['check-ref-format', 'refs/heads/' + name])
    const args = ['switch', '--no-overwrite-ignore', '-c', name]
    if (kind === 'track') {
      const target = existingBranch(s, {name: d.target, isRemote: true, hash:d.hash})
      args.push('--track', 'refs/remotes/' + target.name)
    }
    await run(args)
  } else if (['switch', 'delete', 'ff'].includes(kind)) {
    const b = existingBranch(s, d)
    requireState(!b.current && (kind === 'ff' || !b.remote), '请选择其他本地分支')
    if (kind === 'switch') await run(['switch', '--no-guess', '--no-overwrite-ignore', name])
    if (kind === 'delete') {
      requireState(d.hash === b.hash, '请核对待删除分支')
      const base = await run(['merge-base', b.hash, 'HEAD'], {allow:[0,1]})
      requireState(base.trim() === b.hash, '该分支尚未完整合并到当前分支，已保留')
      await run(['branch', '-d', '--', name])
    }
    if (kind === 'ff') {
      requireState(s.branch && !s.files.length && b.hash === d.hash, '快进合并需要干净的工作区和本地分支')
      await run(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', checkHash(b.hash)])
    }
  } else if (kind === 'shelve') {
    requireState(messageOk(message) && Array.isArray(d.paths) && d.paths.length,'请选择要搁置的文件并填写说明')
    const files = new Map(s.files.map(f => [f.path,f]))
    const paths = [...new Set(d.paths)]
    for(const path of paths) {
      const f=files.get(checkPath(path))
      requireState(f && f.x===' ' && f.y==='M' && !f.oldPath,'只能搁置未暂存且已跟踪的普通修改，请检查所选文件')
      await checkWorkFile(root,path)
    }
    // Stash also records the index. Isolate it so unrelated staged files never enter this shelf.
    const dir=await mkdtemp(join(tmpdir(),'openidea-shelf-'))
    const indexFile=join(dir,'index')
    try {
      await run(['read-tree',checkHash(s.head)],{indexFile})
      const input=paths.map(path=>':(literal)'+path+'\0').join('')
      await run(['stash','push','-m','[OpenIDEA Shelf] '+message,'--pathspec-from-file=-','--pathspec-file-nul'],{indexFile,input})
    } finally {await rm(dir,{recursive:true,force:true,maxRetries:3})}
  } else if (kind === 'stash') {
    requireState(messageOk(message), '请填写储藏说明')
    requireState(s.files.some(f => f.x !== '?' || d.includeUntracked === true), '没有可储藏的改动')
    await run(['stash', 'push', ...(d.includeUntracked === true ? ['-u'] : []), '-m', message])
  } else if (['apply', 'pop', 'drop'].includes(kind)) {
    const {ref, hash} = d
    const changed = '贮藏记录已变化，请刷新后重新选择'
    requireState(typeof ref === 'string' && /^stash@\{(0|[1-9]\d*)\}$/.test(ref) &&
      s.stashes.some(x => x.ref === ref && x.hash === hash), changed)
    if (kind !== 'drop') {
      try {
        await run(['stash', 'apply', checkHash(hash)])
      } catch (error) {
        throw new Error('贮藏未完整应用，记录已保留。请先检查工作区，避免重复应用。\n' + error.message)
      }
    }
    if (kind !== 'apply') {
      try {
        // Stash indices can shift while apply runs. Never drop by a stale index.
        const current = await run(['rev-parse', '--verify', '--quiet', 'refs/' + ref], {allow:[0,1]})
        requireState(current.trim() === hash, changed)
        await run(['stash', 'drop', ref])
      } catch (error) {
        if (kind === 'drop') throw error
        throw new Error('贮藏已应用，但未能删除记录，请勿重复应用。\n' + error.message)
      }
    }
  } else if (['fetch', 'pull', 'previewPush', 'push'].includes(kind)) {
    requireState(validName(remote) && s.remotes.includes(remote), '远端无效')
    if (kind === 'fetch') {
      await run(['fetch', '--no-prune', '--no-recurse-submodules', remote])
      return {}
    }
    requireState(s.head && validName(s.branch), '请先切换到有提交的本地分支')
    const tracking = remote + '/' + s.branch
    requireState(!s.upstream || s.upstream === tracking, '仅支持同步同名上游分支，请检查跟踪关系')
    const ref = 'refs/heads/' + s.branch
    if (kind === 'pull') {
      await run(['pull', '--ff-only', '--no-rebase', '--no-autostash', '--no-recurse-submodules', remote, ref])
    } else {
      const mirror = await run(['config', '--bool', '--get', 'remote.' + remote + '.mirror'], {allow:[0,1]})
      requireState(mirror.trim() !== 'true', '面板不支持镜像推送')
      if (kind === 'previewPush') {
        const target = s.branches.find(b => b.remote && b.name === tracking)
        const range = target ? target.hash + '..' + s.head : s.head
        const [log, total] = await Promise.all([
          run(['log', '--no-show-signature', '-20', '--format=%h %s', range, '--']),
          run(['rev-list', '--count', range, '--'])
        ])
        return {log, total:Number(total), tracked:!!target}
      }
      await run(['push', '--no-follow-tags', '--recurse-submodules=no', ...(!s.upstream ? ['-u'] : []),
        remote, ref + ':' + ref])
    }
  } else throw new Error('不支持的操作')
  return {}
}
