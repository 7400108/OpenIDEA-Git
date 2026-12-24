import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { checkHash, checkPath, git, reachableCommit } from './git.mjs'

const plain = ['--no-show-signature', '--no-notes']
const patchOptions = ['--no-ext-diff', '--no-textconv', '--find-renames', '--submodule=short']
// Limit both path-based history simplification and patch generation to parent 1.
// A staged stash change can otherwise be hidden by its identical index parent.
const show = ['show', ...plain, '--root', '--format=', '--first-parent', '--diff-merges=first-parent', ...patchOptions]
const lines = text => text.split(/\r?\n/).filter(Boolean)

function operation(dir) {
  // Git keeps these markers in the individual worktree's Git directory.
  const markers = [
    ['rebase-apply/applying', 'am'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'],
    ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'],
    ['BISECT_START', 'bisect']
  ]
  const active=markers.find(([marker]) => existsSync(join(dir, marker)))?.[1]
  if(active)return active
  const todo=join(dir,'sequencer','todo')
  if(existsSync(todo)){
    try{
      const next=readFileSync(todo,'utf8').trimStart()
      if(next.startsWith('pick '))return 'cherry-pick'
      if(next.startsWith('revert '))return 'revert'
    }catch(e){if(e.code!=='ENOENT')throw e}
  }
  return ''
}

function porcelain(text) {
  const data = {branch: '', head: '', upstream: '', ahead: 0, behind: 0, files: []}
  const records = text.split('\0')
  for (let i = 0; i < records.length - 1; i++) {
    const row = records[i]
    if (row.startsWith('# ')) {
      const [, key, value, behind] = row.split(' ')
      if (key === 'branch.oid' && value !== '(initial)') data.head = value
      if (key === 'branch.head' && value !== '(detached)' && value !== '(unknown)') data.branch = value
      if (key === 'branch.upstream') data.upstream = value
      if (key === 'branch.ab') {
        data.ahead = Number(value) || 0
        data.behind = -Number(behind) || 0
      }
    } else if (row[0] === '?') {
      data.files.push({path: row.slice(2), x: '?', y: '?', conflict: false})
    } else {
      // Porcelain v2 has a different fixed prefix for normal, moved and unmerged files.
      const fields = {'1': 8, '2': 9, u: 10}[row[0]]
      if (!fields) continue
      const [x, y] = row.slice(2, 4).replaceAll('.', ' ')
      const path = row.split(' ').slice(fields).join(' ')
      const file = {path, x, y, conflict: row[0] === 'u'}
      if (row[0] === '2') file.oldPath = records[++i]
      data.files.push(file)
    }
  }
  return data
}

async function listStashes(root) {
  const list = await git(root, ['stash', 'list', ...plain, '--format=%gd%x00%H%x00%gs%x00%aI'])
  return lines(list).map(line => {
    const [ref, hash, subject, date] = line.split('\0')
    return {ref, hash, subject, date}
  })
}

// Git computes all local branches' tracking counts in one pass (LC_ALL=C).
const refFormat = ['%(refname)', '%(HEAD)', '%(upstream)', '%(objectname)', '%(subject)', '%(symref)',
  '%(*objectname)', '%(upstream:track,nobracket)', '%(upstream:remotename)', '%(upstream:remoteref)',
  '%(if)%(worktreepath)%(then)1%(end)'].join('%00')

export async function status(root) {
  const [state, refs, remotes, stashes, gitDir] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '-z', '--branch', '--ahead-behind', '--renames', '-uall']),
    git(root, ['for-each-ref', '--format=' + refFormat, 'refs/heads', 'refs/remotes', 'refs/tags']),
    git(root, ['remote']),
    listStashes(root),
    git(root, ['rev-parse', '--absolute-git-dir'])
  ])
  const branches = [], tags = []
  for (const line of lines(refs)) {
    const [ref, head, upstreamRef, hash, subject, symref, target, track, remoteName, source, occupied] = line.split('\0')
    if (symref) continue
    if (ref.startsWith('refs/tags/')) {
      tags.push({name: ref.slice('refs/tags/'.length), hash: target || hash, object:hash, subject})
      continue
    }
    const name = ref.replace(/^refs\/(heads|remotes)\//, '')
    const remote = ref.startsWith('refs/remotes/')
    const upstream = upstreamRef.replace(/^refs\/(heads|remotes)\//, '')
    const branch = {name, current: head === '*', remote, upstream, hash, subject}
    if (!remote) Object.assign(branch, {
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] || 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] || 0),
      upstreamRemote: upstreamRef.startsWith('refs/remotes/') ? remoteName : '',
      upstreamSource: source, upstreamMissing: track === 'gone', inWorktree: occupied === '1'
    })
    branches.push(branch)
  }
  return {...porcelain(state), branches, tags, remotes: lines(remotes), stashes, operation: operation(gitDir.trimEnd())}
}

async function revisions(root, branch, all) {
  if (branch !== '') {
    const refs = lines(await git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']))
    const ref = [branch, 'refs/heads/' + branch, 'refs/remotes/' + branch, 'refs/tags/' + branch].find(r => refs.includes(r))
    if (!ref) throw new Error('分支或标签不存在')
    return [ref]
  }
  // An unborn branch has no HEAD. Avoid --all, which includes stash bookkeeping commits.
  const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], {allow: [0, 1]})
  const args = all ? ['--branches', '--remotes', '--tags'] : []
  if (head) args.push(head.trim())
  return args
}

function validDay(value) {
  if (value === '') return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const day = new Date(value + 'T00:00:00Z')
  return Number.isFinite(day.valueOf()) && day.toISOString().startsWith(value)
}

function logPatterns(search, author, icase, regex) {
  // Git shares pattern flags between --author and --grep. Always match a literal
  // author, including when the commit message is a case-sensitive expression.
  const extended = regex || (author && !icase)
  const escape = text => extended ? text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') : text
  const flags = [extended ? '--extended-regexp' : '--fixed-strings']
  if (icase) flags.push('--regexp-ignore-case')
  if (author) {
    const literal = escape(author)
    flags.push('--author=' + (icase ? literal : literal.replace(/[A-Za-z]/g, c => '[' + c.toLowerCase() + c.toUpperCase() + ']')))
  }
  if (search) flags.push('--grep=' + (regex ? search : escape(search)))
  return flags
}

async function commitPrefix(root, search, refs) {
  if (!/^[a-f0-9]{4,64}$/i.test(search)) return ''
  const hash = (await git(root, ['rev-parse', '--verify', '--quiet', search + '^{commit}'], {allow: [0, 1]})).trim()
  if (!hash || !hash.startsWith(search.toLowerCase())) return ''
  // Resolving an object by id must never bypass the current branch or tag filter.
  const tip = refs.at(-1)
  if (!tip.startsWith('--')) {
    try {
      await git(root, ['merge-base', '--is-ancestor', hash, tip])
      return hash
    } catch (error) { if (error.code !== 1) throw error }
  }
  if (refs.includes('--branches') && await git(root, ['for-each-ref', '--count=1', '--contains=' + hash, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'])) return hash
  return ''
}

export async function history(root, {
  search = '', skip = 0, all = false, branch = '', path = '',
  author = '', since = '', until = '', icase = true, regex = false
} = {}) {
  if (!Number.isSafeInteger(skip) || skip < 0 || typeof all !== 'boolean' || typeof branch !== 'string' ||
      typeof icase !== 'boolean' || typeof regex !== 'boolean' ||
      typeof author !== 'string' || /[\0\r\n]/.test(author) || author.length > 512 ||
      typeof search !== 'string' || search.includes('\0') || search.length > (regex ? 512 : 2048)) throw new Error('历史查询参数无效')
  if (!validDay(since) || !validDay(until) || (since && until && since > until)) throw new Error('日期范围无效')
  if (path !== '') {
    if (typeof path === 'string') path = path.replace(/\/$/, '')
    checkPath(path)
  }
  const refs = await revisions(root, branch, all)
  if (!refs.length) return []
  const exact = regex ? '' : await commitPrefix(root, search, refs)
  if (exact && skip) return []
  const log = await git(root, [
    'log', ...plain, '--topo-order', '--decorate=short', '--max-count=' + (exact ? 1 : 100), '--skip=' + skip,
    '--format=%H%x00%P%x00%D%x00%an%x00%aI%x00%s',
    ...logPatterns(exact ? '' : search, author, icase, regex),
    ...(since ? ['--since=' + since + 'T00:00:00'] : []),
    ...(until ? ['--until=' + until + 'T23:59:59'] : []),
    ...(path && !all ? ['--follow'] : []), ...(exact ? [exact] : refs), '--', ...(path ? [path] : [])
  ])
  if (exact && !log.startsWith(exact + '\0')) return []
  return lines(log).map(line => {
    const [hash, parents, refs, author, date, subject] = line.split('\0')
    return {hash, parents: parents ? parents.split(' ') : [], refs, author, date, subject}
  })
}

async function changedFiles(root, commit) {
  const changes = await git(root, [...show, '--name-status', '-z', commit, '--'])
  return parseChanges(changes)
}

function parseChanges(changes) {
  const records = changes.split('\0')
  const files = []
  for (let i = 0; i < records.length - 1;) {
    const status = records[i++][0]
    const oldPath = status === 'R' || status === 'C' ? records[i++] : undefined
    files.push({path: records[i++], status, ...(oldPath ? {oldPath} : {})})
  }
  return files
}

async function checkComparison(root,base,hash){
  await Promise.all([reachableCommit(root,base),hash&&hash!==base&&reachableCommit(root,hash)])
}

export async function filesBetween(root, base, hash) {
  await checkComparison(root,base,hash)
  const revisions = [checkHash(base), ...(hash ? [checkHash(hash)] : [])]
  return parseChanges(await git(root, ['diff', ...patchOptions, '--name-status', '-z', ...revisions, '--']))
}

export async function detail(root, {hash}) {
  const commit = checkHash(hash) + '^{commit}'
  const [info, files] = await Promise.all([
    git(root, ['show', ...plain, '--no-patch', '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%B', commit, '--']),
    changedFiles(root, commit)
  ])
  const [id, parents, author, email, date, message] = info.split('\0')
  return {hash: id, parents: parents ? parents.split(' ') : [], author, email, date, message: message.trimEnd(), files}
}

export async function stashDetail(root, {hash}) {
  checkHash(hash)
  if (!(await listStashes(root)).some(entry => entry.hash === hash)) throw new Error('贮藏记录已变化，请刷新后重试')
  const entry = await detail(root, {hash})
  // The stash commit compares tracked files against its first parent. Git stores
  // untracked files from stash -u/-a in a separate root commit (third parent).
  if (entry.parents[2]) {
    const extra = await changedFiles(root, entry.parents[2])
    entry.files = entry.files.concat(extra.map(f => ({...f, untracked:true})))
  }
  return entry
}

async function stashFile(root, {hash, path, untracked}) {
  checkPath(path)
  const entry = await stashDetail(root, {hash})
  const file = entry.files.find(f => f.path === path && (untracked === undefined || !!f.untracked === untracked))
  if (!file) throw new Error('该文件不属于所选贮藏的改动')
  return {...file, hash:file.untracked ? entry.parents[2] : entry.hash}
}

export async function stashDiff(root, data) {
  const file = await stashFile(root, data)
  return diff(root, {...file, whitespace:data.whitespace, context:data.context})
}

export async function checkWorkFile(root, path) {
  // Git for Windows follows directory junctions even for paths already tracked in the index.
  const name = checkPath(path)
  let current = root
  let info
  for (const part of name.split(process.platform === 'win32' ? /[\\/]/ : '/')) {
    current = join(current, part)
    try {
      info = await lstat(current)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false // Deleted file.
      throw error
    }
    if (info.isSymbolicLink()) throw new Error('不支持符号链接或目录联接点')
  }
  if (!info.isFile()) throw new Error('请选择单个普通文件')
  return true
}

export async function source(root, {path, hash = '', base = '', stash = false, untracked}, workspace = root) {
  const name = checkPath(path)
  if (process.platform === 'win32' && name.split('/').some(part =>
    /[\\:]|[ .]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('文件路径无效')
  }
  if (stash) {
    const file = await stashFile(root, {hash, path, untracked})
    if (file.status === 'D') throw new Error('该文件已在所选贮藏中删除')
  } else if (hash !== '' || base !== '') {
    const files = base ? await filesBetween(root,base,hash) : await changedFiles(root, checkHash(hash) + '^{commit}')
    const change = files.find(file => file.path === name)
    if (!change) throw new Error('该文件不属于所选提交的改动')
    if (change.status === 'D') throw new Error('该文件已在所选提交中删除')
  } else {
    const state = await git(root, ['status', '--porcelain=v2', '-z', '-uall', '--', name])
    if (!porcelain(state).files.some(file => file.path === name)) throw new Error('该文件不属于本地更改，请刷新后重试')
  }
  // The registered project can be a subdirectory of the repository.
  const [repo, project] = await Promise.all([realpath(root), realpath(workspace)])
  const expected = join(repo, name)
  checkPath(relative(project, expected))
  if (!await checkWorkFile(repo, name)) throw new Error('当前项目中找不到此文件，可能已改名或删除')
  const file = await realpath(expected)
  if (relative(expected, file)) throw new Error('文件实际路径发生变化，请刷新后重试')
  return {path: file}
}

async function localFile(root, path) {
  const raw = await git(root, ['ls-files', '--eol', '--stage', '--others', '--exclude-standard', '-z', '--', path])
  // Only untracked files lack the stage column. Never pass ignored or ambiguous paths to --no-index.
  const [record, end, extra] = raw.split('\0', 3)
  if (end !== '' || extra !== undefined || !record.endsWith('\t' + path)) return {}
  const eol = record.match(/^(?:100(?:644|755) [0-9a-f]+ 0\t)?i\/(\S*) +w\/(\S*) /)
  const names = {lf:'LF', crlf:'CRLF', mixed:'混合'}
  return {untracked: record.startsWith('i/'), index: names[eol?.[1]], work: names[eol?.[2]]}
}

async function headEol(root, path) {
  // ls-files reports index and worktree. The staged view compares HEAD with the index.
  const blob = await git(root, ['cat-file', 'blob', 'HEAD:' + path], {maxBuffer: 512 * 1024}).catch(() => '')
  if (!blob.includes('\n') || blob.includes('\0')) return ''
  return !blob.includes('\r\n') ? 'LF' : /(^|[^\r])\n/.test(blob) ? '混合' : 'CRLF'
}

async function hunkId(root, path, staged, patch) {
  // Refuse non-UTF-8, quoted paths, mode changes, multi-file, binary and combined diffs.
  if (/[\0\uFFFD]/.test(patch) || patch.includes('\ndiff --') || !patch.endsWith('\n')) return ''
  const [header, index, left, right, first] = patch.split('\n', 5)
  const ids = index?.match(/^index ([0-9a-f]{40,64})\.\.([0-9a-f]{40,64}) 100(?:644|755)$/)
  if (header !== 'diff --git a/' + path + ' b/' + path ||
      !ids ||
      left?.replace(/\t$/, '') !== '--- a/' + path || right?.replace(/\t$/, '') !== '+++ b/' + path ||
      !first?.startsWith('@@ -')) return ''
  // A path-limited diff can hide the fact that a file was staged as added or renamed.
  const state = await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--', path])
  const fields = state.split(' ')
  if (!/^1 (?:M\.|\.M|MM) N\.\.\. /.test(state) || fields.slice(8).join(' ') !== path + '\0' ||
      fields[1][staged ? 0 : 1] !== 'M' || fields[7] !== ids[staged ? 2 : 1] ||
      (staged && fields[6] !== ids[1])) return ''
  return createHash('sha256').update([root,path,staged,patch].join('\0')).digest('hex')
}

const spaces = new Map([['none', []], ['space', ['-b']], ['all', ['-w']], ['eol', ['--ignore-space-at-eol']]])

export async function diff(root, {path, staged = false, hash = '', base = '', oldPath = '', whitespace = 'none', context = 3}) {
  checkPath(path)
  if (typeof staged !== 'boolean') throw new Error('暂存区参数无效')
  if (!spaces.has(whitespace) || ![3, 100000].includes(context)) throw new Error('差异显示参数无效')
  const options = ['--unified=' + context, ...spaces.get(whitespace)]
  const paths = oldPath !== '' ? [checkPath(oldPath), path] : [path]
  let args, allow = [0]
  let leftEol = '', rightEol = '', canStage = false
  if (base !== '') {
    await checkComparison(root,base,hash)
    if (!hash) for (const name of paths) await checkWorkFile(root,name)
    args = ['diff', ...patchOptions, ...options, checkHash(base), ...(hash ? [checkHash(hash)] : []), '--', ...paths]
  } else if (hash !== '') {
    args = [...show, ...options, checkHash(hash) + '^{commit}', '--', ...paths]
  } else {
    if (oldPath && !staged) await checkWorkFile(root, oldPath)
    // An index-only view may still be shown when the worktree is unsafe to inspect.
    const regular = staged ? await checkWorkFile(root, path).catch(() => null) : await checkWorkFile(root, path)
    const [file, head] = await Promise.all([
      regular === null ? {} : localFile(root, path),
      staged ? headEol(root, oldPath || path) : ''
    ])
    leftEol = staged ? head : file.index || ''
    rightEol = (staged ? file.index : file.work) || ''
    if (!staged && regular && file.untracked) {
      args = ['diff', '--no-index', '--no-ext-diff', '--no-textconv', ...options, '--', '/dev/null', './' + path]
      allow = [0, 1]
    } else {
      canStage = regular && !oldPath && whitespace === 'none' && context === 3
      args = ['diff', ...patchOptions, '--full-index', '--src-prefix=a/', '--dst-prefix=b/', ...options,
        ...(staged ? ['--cached'] : []), '--', ...paths]
    }
  }
  try {
    const raw = await git(root, ['-c', 'core.bigFileThreshold=8m', ...args], {allow, maxBuffer: 4 * 1024 * 1024})
    let patch = raw.slice(0, 512 * 1024)
    const rows = patch.split('\n', 5001)
    if (rows.length > 5000) patch = rows.slice(0, 5000).join('\n') + '\n'
    const truncated = raw.length > patch.length
    const patchId = canStage && !truncated ? await hunkId(root, path, staged, patch) : ''
    return {patch, truncated, leftEol, rightEol, patchId}
  } catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
    return {patch: '差异过大，无法完整预览。', truncated: true, leftEol, rightEol, patchId: ''}
  }
}
