import { git, checkPath, checkHash } from './git.mjs'
import { revisionAction, revisionKinds } from './revision-actions.mjs'
import { refAction, refKinds } from './ref-actions.mjs'
import { integrate, integrateKinds } from './integrate.mjs'
import { fileKinds, fileAction } from './file-actions.mjs'
import { batchKinds, batchAction } from './batch.mjs'
import { setPreference, changeList } from './preferences.mjs'
import { status, checkWorkFile } from './read.mjs'
import { stageHunk } from './hunks.mjs'
import { pathActions, selectedAction } from './selection.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const stale = '仓库已发生变化，请刷新后重试'
export const logKinds = [...refKinds, ...revisionKinds, ...integrateKinds, ...fileKinds, ...batchKinds, 'logPreference','changeList']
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

// Limit both manual and background fetches to this remote's tracking namespace.
// Passing explicit refspecs plus an empty refmap prevents opportunistic writes
// to other destinations (e.g. a configured mirror's local branches).
export async function fetchRemote(run, s, remote, branch) {
  requireState(validName(remote) && s.remotes.includes(remote), '远端无效')
  const prefix = 'refs/remotes/' + remote + '/'
  const [mapping, mirror, symbolic] = await Promise.all([
    run(['config', '--get-all', 'remote.' + remote + '.fetch'], {allow:[0,1]}),
    run(['config', '--bool', '--get', 'remote.' + remote + '.mirror'], {allow:[0,1]}),
    run(['for-each-ref', '--format=%(symref)', prefix])
  ])
  requireState(mirror.trim() !== 'true', '面板不支持抓取镜像仓库')
  requireState(symbolic.split(/\r?\n/).every(ref => !ref || ref.startsWith(prefix)), '远程符号引用指向其他命名空间，已停止抓取')
  let specs = mapping.split(/\r?\n/).filter(Boolean)
  requireState(specs.some(spec => !spec.startsWith('^')) && specs.every(spec =>
    spec.startsWith('^') || (/^\+?refs\/heads\//.test(spec) && spec.split(':')[1]?.startsWith(prefix))
  ), '远端的抓取配置不受支持，仅允许抓取到该远端的跟踪分支')
  if (branch) {
    const ref = 'refs/remotes/' + branch.upstream
    requireState(ref.startsWith(prefix) && branch.upstreamSource.startsWith('refs/heads/'), '不支持此上游分支的跟踪配置')
    // Asking for this exact ref fails if it was deleted, even with stale cached tracking refs.
    specs = ['+' + branch.upstreamSource + ':' + ref]
  }
  try {
    await run(['fetch', '--no-prune', '--no-prune-tags', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
      '--refmap=', remote, ...specs])
  } catch (error) {
    if (branch && /couldn't find remote ref/i.test(error.message)) throw new Error('远程分支不存在或已删除，未更新本地分支')
    throw new Error('抓取远端失败，请检查网络、远端和访问权限。\n' + error.message)
  }
  return {}
}

async function updateBranch(root, run, s, d) {
  function selected(state) {
    const b = existingBranch(state, {name:d.name, hash:d.hash})
    requireState(b.hash === d.hash && b.upstream === d.upstream)
    requireState(b.upstreamRemote && b.upstream, '该分支尚未跟踪远程分支')
    requireState(b.current || !b.inWorktree, '该分支正在其他工作树中使用，请在对应工作树中更新')
    return b
  }
  const b = selected(s)
  await fetchRemote(run, s, b.upstreamRemote, b)
  // The network operation may take a while. Revalidate both HEAD and the
  // selected (possibly non-current) branch before advancing either one.
  const fresh = await status(root)
  requireState(fresh.head === s.head && fresh.branch === s.branch && !fresh.operation && !fresh.files.some(f => f.conflict))
  const local = selected(fresh)
  requireState(local.upstreamRemote === b.upstreamRemote && local.upstreamSource === b.upstreamSource)
  const target = fresh.branches.find(row => row.remote && row.name === local.upstream)
  requireState(target && !local.upstreamMissing, '未找到远程跟踪分支，请检查上游设置')
  if (!local.behind) return {updated:false, count:0}
  requireState(!local.ahead, '本地与远程分支已分叉，无法快进更新，请手动合并或变基')
  const hash = checkHash(target.hash)
  if (local.current) {
    requireState(!fresh.files.some(f => f.x !== '?'), '当前分支有未提交的改动，请先提交或贮藏')
    try {
      await run(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', hash])
    } catch (error) {
      if (/would be overwritten|would be removed/i.test(error.message)) {
        throw new Error('更新会覆盖本地文件，请先备份或移走同名文件。\n' + error.message)
      }
      throw new Error('快进更新失败，请检查仓库状态。\n' + error.message)
    }
  } else {
    await run(['update-ref', '--no-deref', '-m', '快进更新自 ' + local.upstream,
      'refs/heads/' + local.name, hash, checkHash(local.hash)])
  }
  return {updated:true, count:local.behind}
}

export async function action(root, d) {
  const run = (args, opts) => git(root, args, opts)
  const s = await status(root)
  requireState(s.head === d.head && s.branch === d.branch)
  if (d.kind === 'logPreference') return setPreference(root, d)
  if (d.kind === 'changeList') return changeList(root,s,d)
  if (fileKinds.includes(d.kind)) return fileAction(root, s, d)
  if (batchKinds.includes(d.kind)) return batchAction(root, s, d)
  if (revisionKinds.includes(d.kind)) return revisionAction(root, s, d)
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
  if (kind === 'fetch') return fetchRemote(run, s, remote)
  requireState(!s.operation && !conflicts, '请在仓库中完成当前 Git 操作并解决冲突后继续')
  if (refKinds.includes(kind)) return refAction(root, s, d)
  if (integrateKinds.includes(kind)) return integrate(root, s, d)
  if (kind === 'updateBranch') return updateBranch(root, run, s, d)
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
  } else if (['pull', 'previewPush', 'push'].includes(kind)) {
    requireState(validName(remote) && s.remotes.includes(remote), '远端无效')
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
