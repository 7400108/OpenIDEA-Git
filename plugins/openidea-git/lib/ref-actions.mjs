import { createHmac, randomBytes } from 'node:crypto'
import { checkHash, git } from './git.mjs'
import { reachableCommit } from './revision-actions.mjs'

const remoteKinds = ['listRemotes', 'addRemote', 'setRemoteUrl', 'renameRemote', 'removeRemote']
export const refKinds = [
  'createBranch', 'renameBranch', 'deleteBranch', 'setUpstream', 'unsetUpstream',
  'createTag', 'deleteTag', 'pushTag', 'deleteRemoteTag', 'deleteRemoteBranch', 'restoreRef', ...remoteKinds
]

function requireRef(ok, message = '分支或标签已变化，请刷新后重新确认') {
  if (!ok) throw new Error(message)
}

// Only the most recent local deletion in this worktree can be undone. Keep
// the exact ref and object on the server so the client cannot restore other ids.
const removed = new Map()
function remember(root, ref, object, upstream) {
  const restore = randomBytes(24).toString('hex')
  removed.set(root, {restore, ref, object, upstream})
  return {restore}
}

async function restoreRef(root, s, stamp) {
  const last = removed.get(root)
  requireRef(last && last.restore === stamp, '撤销记录已失效，请确认最近删除的分支或标签')
  const {ref, object, upstream} = last
  const name = ref.slice('refs/heads/'.length)
  if (ref.startsWith('refs/heads/')) {
    requireRef(s.branch !== name && !s.branches.some(b => !b.remote && b.name === name), '同名本地分支已存在，未覆盖')
  } else {
    requireRef(!s.tags.some(t => 'refs/tags/' + t.name === ref), '同名标签已存在，未覆盖')
  }
  await git(root, ['update-ref', '--no-deref', '-m', '撤销删除', ref, object, '0'.repeat(object.length)])
  removed.delete(root)
  if (upstream) {
    try {await git(root, ['branch', '--set-upstream-to=' + upstream, '--', name])}
    catch {return {warning:'已恢复分支，但原跟踪关系无法恢复，请重新设置上游'}}
  }
  return {}
}

// A stamp detects changes to hidden credentials as well as visible settings.
// Never expose a raw URL, Git's config dump or an unsalted password digest.
const sessionKey = randomBytes(32)
function displayUrl(raw) {
  const hidden = '（地址已隐藏）'
  if (!raw || /[\x00-\x1f]|(?:github_pat_|gh[pousr]_|glpat-|access[_-]?token)/i.test(raw)) return hidden
  if (/^git@[\w.-]+:[^@?#\s]+$/.test(raw)) return raw
  try {
    const url = new URL(raw)
    if (!['https:','http:','ssh:','git:'].includes(url.protocol)) return hidden
    url.password = url.search = url.hash = ''
    if (url.protocol !== 'ssh:' || url.username !== 'git') url.username = ''
    return url.href
  } catch {return hidden}
}

function validUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\x00-\x20\\?#]/.test(raw)) return false
  if (/^git@[\w][\w.-]*:[^@:]+$/.test(raw)) return true
  if (!/^(?:https|ssh|git):\/\//.test(raw)) return false
  try {
    const url = new URL(raw)
    return !!url.hostname && !url.hostname.startsWith('-') && url.pathname.length > 1 && !url.password &&
      (!url.username || (url.protocol === 'ssh:' && /^[\w.-]+$/.test(url.username)))
  } catch {return false}
}

// Push can also change local tracking refs. Keep all such changes inside
// one remote namespace, including the targets of symbolic refs.
async function trackingSpecs(root, s, name, fetch) {
  const prefix = 'refs/remotes/' + name + '/'
  const specs = fetch.filter(spec => spec && !spec.startsWith('^'))
  requireRef(!s.remotes.some(other => other.startsWith(name + '/')) &&
    specs.every(spec => spec.split(':')[1]?.startsWith(prefix)), '不支持跨命名空间的远端映射')
  const aliases = await git(root, ['for-each-ref', '--format=%(symref)', prefix])
  requireRef(aliases.split(/\r?\n/).every(target => !target || target.startsWith(prefix)), '远程符号引用指向其他分支')
  return specs
}

async function remoteSettings(root, s, d) {
  const {kind, name, target, url} = d
  if (kind === 'addRemote' || kind === 'renameRemote') {
    const next = kind === 'addRemote' ? name : target
    requireRef(typeof next === 'string' && !next.startsWith('-') && !next.includes('\0'), '远端名称无效')
    try {await git(root, ['check-ref-format', 'refs/remotes/' + next + '/HEAD'])}
    catch {throw new Error('远端名称无效')}
    requireRef(!s.remotes.some(n => n === next || n.startsWith(next + '/') || next.startsWith(n + '/')), '远端名称已存在或路径重叠')
  }
  if (kind === 'addRemote' || kind === 'setRemoteUrl') {
    requireRef(validUrl(url), '请输入 HTTPS、SSH、Git 或 git@主机:路径 格式的仓库地址，请勿内嵌凭据或参数')
    // Check rewrites without opening any connection or invoking a helper.
    const effective = await git(root, ['ls-remote','--get-url','--',url])
    requireRef(validUrl(effective.trim()), 'Git 地址重写指向不支持的地址')
  }
  if (kind !== 'addRemote') {
    const raw = await git(root, ['config','--null','--get-regexp','^remote\\.'], {allow:[0,1]})
    const entries = raw.split('\0').filter(Boolean)
    const configs = s.remotes.map(key => {
      const records = entries.filter(record => {
        const field = record.slice(0,record.indexOf('\n'))
        return field.slice(7,field.lastIndexOf('.')) === key
      })
      const values = field => records.filter(line => line.startsWith('remote.' + key + '.' + field + '\n'))
        .map(line => line.slice(line.indexOf('\n') + 1))
      const urls = values('url')
      const stamp = createHmac('sha256', sessionKey).update(records.join('\0')).digest('hex')
      return {info:{name:key, url:displayUrl(urls[0]), stamp}, urls, fetch:values('fetch')}
    })
    if (kind === 'listRemotes') return {remotes:configs.map(config => config.info)}
    const current = configs.find(config => config.info.name === name)
    requireRef(current && current.info.stamp === d.stamp, '远端配置已变化，请重新打开远端管理')
    requireRef(!name.startsWith('-'), '远端名称无效')
    if (kind === 'setRemoteUrl') requireRef(current.urls.length === 1, '此远端的地址配置不唯一，请先核对')
    else await trackingSpecs(root, s, name, current.fetch)
  }
  if (kind === 'removeRemote') requireRef(d.confirm === name, '删除前请输入完整远端名')
  const args = {
    addRemote:['add', name, url], setRemoteUrl:['set-url', name, url],
    renameRemote:['rename', name, target], removeRemote:['remove', name]
  }
  try {await git(root, ['remote', ...args[kind]])}
  catch {throw new Error('修改远端失败，请检查仓库配置及写入权限')}
  return {}
}

async function checkName(root, name, tag) {
  const message = tag ? '标签名无效' : '分支名无效'
  requireRef(typeof name === 'string' && name && !name.startsWith('-') &&
    name !== 'HEAD' && name !== '@' && !name.includes('\0'), message)
  // Use the full ref, not --branch, which also expands previous-checkout syntax.
  try {
    await git(root, ['check-ref-format', (tag ? 'refs/tags/' : 'refs/heads/') + name])
  } catch (error) {
    if (error.code === 1) throw new Error(message)
    throw error
  }
}

async function create(root, s, d) {
  const {name, hash} = d
  const tag = d.kind === 'createTag'
  await checkName(root, name, tag)
  await reachableCommit(root, hash)
  if (tag) {
    requireRef(!s.tags.some(t => t.name === name), '同名标签已存在')
    const msg = d.message ?? ''
    requireRef(typeof msg === 'string' && msg.length <= 20000 && !msg.includes('\0'), '标签说明无效')
    if (msg.trim()) await git(root, ['tag', '-a', '-F', '-', '--', name, hash], {input:msg})
    else await git(root, ['tag', '--no-sign', '--', name, hash])
  } else {
    requireRef(!s.branches.some(b => !b.remote && b.name === name), '同名本地分支已存在')
    if (d.checkout === true) await git(root, ['switch', '--no-overwrite-ignore', '-c', name, hash])
    else await git(root, ['branch', '--no-track', '--', name, hash])
  }
}

async function localBranch(root, s, d) {
  const {name, target, kind} = d
  const b = s.branches.find(row => !row.remote && row.name === name)
  requireRef(b && b.hash === d.hash)
  requireRef(b.current || !b.inWorktree, '该分支已在其他工作树中使用')
  const actual = await git(root, ['show-ref', '--verify', '--hash', 'refs/heads/' + name], {allow:[0,1]})
  requireRef(actual.trim() === b.hash)
  if (kind === 'renameBranch') {
    await checkName(root, target, false)
    requireRef(!s.branches.some(row => !row.remote && row.name === target), '同名本地分支已存在')
    await git(root, ['branch', '-m', '--', name, target])
  } else if (kind === 'deleteBranch') {
    requireRef(!b.current && name !== s.branch, '不能删除当前分支')
    const unmerged = '该分支尚未合并到当前分支或已配置的上游，请确认是否强制删除'
    if (d.force === true) {
      requireRef(d.confirm === name, '强制删除前请输入完整分支名')
    } else {
      // Git -d uses the upstream in preference to HEAD. Require both checks.
      requireRef(s.head && (await git(root, ['merge-base', b.hash, s.head], {allow:[0,1]})).trim() === b.hash, unmerged)
    }
    try {
      await git(root, ['branch', d.force === true ? '-D' : '-d', '--', name])
    } catch (error) {
      if (/not fully merged/i.test(error.message)) throw new Error(unmerged)
      throw error
    }
    const upstream = b.upstream && (b.upstreamRemote ? 'refs/remotes/' : 'refs/heads/') + b.upstream
    return remember(root, 'refs/heads/' + name, b.hash, upstream)
  } else {
    requireRef(b.upstream === d.upstream, '跟踪关系已变化，请刷新后重试')
    if (kind === 'setUpstream') {
      const upstream = s.branches.find(row => row.remote && row.name === target)
      requireRef(upstream && (!d.targetHash || d.targetHash === upstream.hash), '目标远程分支不存在或已变化')
      await git(root, ['branch', '--set-upstream-to=refs/remotes/' + target, '--', name])
    } else {
      requireRef(b.upstream, '此分支未设置上游')
      await git(root, ['branch', '--unset-upstream', '--', name])
    }
  }
  return {}
}

async function publishRef(root, s, remote, ref, object, remove) {
  requireRef(s.remotes.includes(remote) && !remote.startsWith('-'), '远端无效')
  const [mirror, urls, mapping] = await Promise.all([
    git(root, ['config', '--bool', '--get', 'remote.' + remote + '.mirror'], {allow:[0,1]}),
    git(root, ['remote', 'get-url', '--push', '--all', remote]),
    git(root, ['config', '--get-all', 'remote.' + remote + '.fetch'], {allow:[0,1]})
  ])
  requireRef(mirror.trim() !== 'true', '不支持对镜像远端操作')
  requireRef(urls.trim().split(/\r?\n/).length === 1, '远端有多个推送地址，请先核对目标')
  const prefix = 'refs/remotes/' + remote + '/'
  const specs = await trackingSpecs(root, s, remote, mapping.split(/\r?\n/))
  if (ref.startsWith('refs/heads/')) {
    const branch = ref.slice('refs/heads/'.length)
    requireRef(specs.some(spec => {
      const [src, dst] = spec.replace(/^\+/, '').split(':')
      const mask = dst.slice(prefix.length)
      return src === 'refs/heads/' + mask && (mask === branch ||
        (mask.includes('*') && branch.startsWith(mask.split('*')[0]) && branch.endsWith(mask.split('*')[1])))
    }), '远程跟踪分支与远端分支名称不一致，已停止删除')
  }
  // Explicit leases compare the server ref to the exact reviewed object.
  // A new tag must not replace a different tag (even on the same commit).
  const lease = '--force-with-lease=' + ref + ':' + (remove ? object : '')
  try {
    await git(root, ['push', '--no-follow-tags', '--recurse-submodules=no', lease,
      '--', remote, (remove ? '' : object) + ':' + ref])
  } catch (error) {
    if (/stale info|already exists|remote ref does not exist/i.test(error.message)) {
      throw new Error('远端分支或标签不存在或已变化，未覆盖远端，请刷新后核对')
    }
    throw new Error('操作远端失败，请检查网络、访问权限和远端保护规则')
  }
}

export async function refAction(root, s, d) {
  const {kind, name, hash, remote} = d
  requireRef(refKinds.includes(kind), '不支持的引用操作')
  if (remoteKinds.includes(kind)) return remoteSettings(root, s, d)
  if (kind === 'restoreRef') return restoreRef(root, s, d.stamp)
  checkHash(hash)
  if (kind === 'createBranch' || kind === 'createTag') {
    await create(root, s, d)
  } else if (kind === 'deleteRemoteBranch') {
    const row = s.branches.find(b => b.remote && b.name === name)
    requireRef(row && row.hash === hash && name.startsWith(remote + '/'))
    requireRef(d.confirm === name, '删除远程分支前请输入完整的远程分支名')
    await publishRef(root, s, remote, 'refs/heads/' + name.slice(remote.length + 1), hash, true)
  } else if (kind === 'deleteTag' || kind === 'pushTag' || kind === 'deleteRemoteTag') {
    const tag = s.tags.find(t => t.name === name)
    requireRef(tag && tag.hash === hash && tag.object === checkHash(d.tagObject))
    const ref = 'refs/tags/' + name
    if (kind === 'deleteTag') {
      await git(root, ['update-ref', '--no-deref', '-d', ref, tag.object])
      return remember(root, ref, tag.object)
    } else {
      requireRef(d.confirm === remote + '/' + name, '请确认完整的远端和标签名')
      await publishRef(root, s, remote, ref, tag.object, kind === 'deleteRemoteTag')
    }
  } else {
    return localBranch(root, s, d)
  }
  return {}
}
