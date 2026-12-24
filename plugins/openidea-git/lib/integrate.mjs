import {checkHash, git} from './git.mjs'
import {status} from './read.mjs'

export const integrateKinds = ['mergeRef', 'rebaseRef', 'previewBranchPush', 'pushBranch','switchRebase']

function ensure(ok, message = '仓库或目标引用已变化，请刷新后重试') {
  if (!ok) throw new Error(message)
}

function selectedRef(s, ref) {
  return s.branches.find(b => (b.remote ? 'refs/remotes/' : 'refs/heads/') + b.name === ref) ||
    s.tags.find(t => 'refs/tags/' + t.name === ref)
}

function clean(s) {
  ensure(s.branch && s.head, '请先切换到有提交的本地分支')
  ensure(!s.operation && !s.files.some(f => f.x !== '?'), '请先完成当前操作，提交或贮藏工作区改动')
}

async function pullTarget(root, s, d, row) {
  ensure(row.remote, '仅远程分支支持拉取')
  const remote = d.remote || s.remotes.filter(r => row.name.startsWith(r + '/')).sort((a,b) => b.length - a.length)[0]
  ensure(remote && !remote.startsWith('-') && s.remotes.includes(remote) && row.name.startsWith(remote + '/'), '远端无效')
  const source = 'refs/heads/' + row.name.slice(remote.length + 1)
  const specs = (await git(root, ['config','--get-all','remote.' + remote + '.fetch'], {allow:[0,1]})).split(/\r?\n/)
  ensure(specs.includes('+' + source + ':' + d.ref) || specs.includes(source + ':' + d.ref) ||
    specs.some(spec => spec.replace(/^\+/, '') === 'refs/heads/*:refs/remotes/' + remote + '/*') &&
    !specs.some(spec => spec.startsWith('^')), '该远端使用自定义映射，请先获取远程更新再选择合并或变基')
  const {fetchRemote} = await import('./actions.mjs')
  await fetchRemote((args, options) => git(root, args, options), s, remote, {upstream:row.name, upstreamSource:source})
  const fresh = await status(root)
  clean(fresh)
  ensure(fresh.head === s.head && fresh.branch === s.branch)
  const target = selectedRef(fresh, d.ref)
  ensure(target?.remote, '该远程分支已不存在')
  return target
}

// Rebase checks out its base and intermediate trees. Protect ignored files as
// well as untracked files, including paths that only appear during a replay.
async function protectLocalFiles(root, head, hash, rebase) {
  const raw = await git(root, ['ls-files','--others','--directory','--no-empty-directory','-z'])
  if (!raw) return
  const key = p => process.platform === 'linux' ? p : p.toLowerCase()
  const others = new Set(raw.split('\0').filter(Boolean).map(p => key(p.replace(/\/$/,''))))
  const flags = ['--no-ext-diff','--no-textconv','--no-renames','--diff-filter=AT','--name-only','-z']
  const added = await git(root, ['diff', ...flags, head, hash, '--'])
  const replay = rebase ? await git(root, ['log','--no-show-signature','--format=', ...flags, hash + '..' + head, '--']) : ''
  for (const path of (added + replay).split('\0').filter(Boolean)) {
    let p = key(path)
    while (p) {
      ensure(!others.has(p), '操作可能覆盖未跟踪或忽略的文件，请先移走同名文件。\n' + path)
      p = p.slice(0, Math.max(0,p.lastIndexOf('/')))
    }
  }
}

async function integrateRef(root, s, d) {
  clean(s)
  const rebase = d.kind === 'rebaseRef'
  const mode = d.mode ?? (rebase ? 'rebase' : 'merge')
  ensure(rebase ? mode === 'rebase' : ['merge','no-ff','ff-only','squash'].includes(mode), '合并或变基方式无效')
  let target = selectedRef(s, d.ref)
  ensure(target && target.hash === checkHash(d.hash) && !target.current)
  if (d.fetch === true) target = await pullTarget(root, s, d, target)
  const hash = checkHash(target.hash)
  if (hash === s.head) return {updated:false}
  const message = d.message || '合并 ' + target.name + ' 到 ' + s.branch
  ensure(typeof message === 'string' && message.trim() && message.length <= 20000 && !message.includes('\0'), '合并说明无效')
  await protectLocalFiles(root, s.head, hash, rebase)
  try {
    if (rebase) {
      await git(root, ['-c','rebase.updateRefs=false','-c','rebase.autoSquash=false','rebase',
        '--no-fork-point','--no-autostash','--no-rebase-merges', hash])
    } else {
      const strategy = mode === 'squash' ? ['--squash'] : [mode === 'merge' ? '--ff' : '--' + mode, '-m', message]
      await git(root, ['merge','--no-edit','--no-autostash','--no-overwrite-ignore', ...strategy, hash])
    }
  } catch (error) {
    const now = await status(root)
    if (now.files.some(f => f.conflict)) {
      throw new Error((rebase ? '变基' : '合并') + '遇到冲突，请解决后暂存文件，再' +
        (mode === 'squash' ? '提交合并结果。' : '继续或中止操作。'))
    }
    if (/not possible to fast-forward/i.test(error.message)) throw new Error('分支已分叉，无法仅通过快进合并')
    throw new Error((rebase ? '变基' : '合并') + '失败。\n' + error.message)
  }
  const head = (await git(root, ['rev-parse','HEAD'])).trim()
  return {updated:head !== s.head, squashed:mode === 'squash'}
}

async function pushBranch(root, s, d) {
  const {name, hash, remote, target} = d
  const local = s.branches.find(b => !b.remote && b.name === name)
  ensure(local && local.hash === checkHash(hash) && local.upstream === d.upstream)
  const source = d.until === undefined ? hash : checkHash(d.until)
  if (d.until !== undefined) {
    ensure(local.current && local.hash === s.head && !d.track, '推送到此提交仅支持当前分支，且不能设置跟踪关系')
    const base = await git(root, ['merge-base', source, s.head], {allow:[0,1]})
    ensure(base.trim() === source, '所选提交不属于当前分支，无法推送')
  }
  ensure(typeof remote === 'string' && s.remotes.includes(remote) && !remote.startsWith('-'), '推送远端无效')
  ensure(typeof target === 'string' && target !== 'HEAD' && !target.startsWith('-') && !target.includes('\0'), '目标分支名无效')
  const dest = 'refs/heads/' + target
  try { await git(root, ['check-ref-format',dest]) } catch { throw new Error('目标分支名无效') }
  const [mirror, urls, mappings] = await Promise.all([
    git(root, ['config','--bool','--get','remote.' + remote + '.mirror'], {allow:[0,1]}),
    git(root, ['remote','get-url','--push','--all',remote]),
    git(root, ['config','--get-all','remote.' + remote + '.fetch'], {allow:[0,1]})
  ])
  ensure(mirror.trim() !== 'true', '面板不支持镜像推送')
  ensure(urls.trimEnd().split(/\r?\n/).length === 1, '远端配置了多个推送地址，请使用单一地址的远端')
  ensure(mappings.split(/\r?\n/).every(line => !line || line.startsWith('^') ||
    line.split(':')[1]?.startsWith('refs/remotes/' + remote + '/')), '推送会更新其他命名空间的引用，请检查远端配置')
  const full = remote + '/' + target
  const targetHash = s.branches.find(b => b.remote && b.name === full)?.hash ?? ''
  if (d.kind === 'previewBranchPush') {
    const range = targetHash ? targetHash + '..' + source : source
    const [log, total] = await Promise.all([
      git(root, ['log','--no-show-signature','-20','--format=%h %s',range,'--']),
      git(root, ['rev-list','--count',range,'--'])
    ])
    return {total:Number(total), log, tracked:!!targetHash, targetHash}
  }
  ensure(d.confirm === full, '请确认推送目标')
  ensure(d.targetHash === undefined || d.targetHash === targetHash)
  // Push the reviewed object, not a name that may have moved during the network operation.
  try {
    await git(root, ['push','--no-force','--no-follow-tags','--recurse-submodules=no',remote,source + ':' + dest])
  } catch (error) {
    if (/non-fast-forward|fetch first|\[rejected\]/i.test(error.message)) {
      throw new Error('远端拒绝推送，请先拉取远程分支并核对提交。未执行强制推送。')
    }
    throw new Error('推送失败，请检查远端及权限。\n' + error.message)
  }
  if (d.track === true && local.upstream !== full) {
    const fresh = await status(root)
    const branch = fresh.branches.find(b => !b.remote && b.name === name)
    ensure(branch?.hash === hash && branch.upstream === d.upstream &&
      fresh.branches.some(b => b.remote && b.name === full && b.hash === hash),
      '已推送，但本地分支或跟踪引用已变化，请手动设置上游')
    try {
      await git(root, ['branch','--set-upstream-to=refs/remotes/' + full,'--',name])
    } catch (error) {
      throw new Error('已推送，但未能设置上游。\n' + error.message)
    }
  }
  return {remote, target}
}

export async function integrate(root, s, d) {
  ensure(integrateKinds.includes(d.kind), '不支持的整合操作')
  ensure(!s.operation && !s.files.some(f => f.conflict), '请先完成当前操作并解决冲突')
  if(d.kind==='switchRebase'){
    clean(s)
    const branch=selectedRef(s,d.ref)
    ensure(d.ref.startsWith('refs/heads/') && branch && !branch.current &&
      branch.hash===checkHash(d.hash) && d.confirm===branch.name)
    await git(root,['switch','--no-guess','--no-overwrite-ignore','--',branch.name])
    const after=await status(root)
    ensure(after.head===d.hash && after.branch===branch.name,'切换后的分支已变化，未执行变基')
    return integrateRef(root,after,{kind:'rebaseRef',ref:'refs/heads/'+s.branch,hash:s.head})
  }
  return d.kind === 'mergeRef' || d.kind === 'rebaseRef' ? integrateRef(root,s,d) : pushBranch(root,s,d)
}
